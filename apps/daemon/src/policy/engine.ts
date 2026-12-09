import { lstat } from "node:fs/promises";
import type {
  ApprovalActionType,
  ApprovalScope,
  PermissionMode,
  RiskLevel,
} from "@ai-pc-bridge/shared";
import { BridgeError } from "../errors.js";
import type { PathGuard } from "../fs/path-guard.js";
import { tr } from "../i18n.js";
import { assessCommandRisk } from "../shell/risk.js";

export const RED_LINE_TAGS = ["payment", "password", "captcha", "external_send"] as const;
export type RedLineTag = (typeof RED_LINE_TAGS)[number];

const RED_LINE_ACTION_TYPES: readonly ApprovalActionType[] = [
  "web.payment",
  "web.upload",
  "external.message",
];
const ASSIST_APPROVAL_ACTION_TYPES: readonly ApprovalActionType[] = [
  "web.submit",
  "web.payment",
  "web.upload",
  "external.message",
  "credential.access",
];

const RISK_ORDER: Record<RiskLevel, number> = { low: 0, medium: 1, high: 2, critical: 3 };

function maxRisk(a: RiskLevel, b: RiskLevel): RiskLevel {
  return RISK_ORDER[a] >= RISK_ORDER[b] ? a : b;
}

export interface ToolPolicyInfo {
  name: string;
  riskLevel: RiskLevel;
  readOnly?: boolean;
  actionType?: ApprovalActionType;
  tags?: readonly string[];
}

export interface PolicyEvaluationInput {
  tool: string;
  descriptor: ToolPolicyInfo;
  args: Record<string, unknown>;
  guard?: PathGuard;
  extraTags?: readonly string[];
}

export interface PolicyApprovalSpec {
  actionType: ApprovalActionType;
  summary: string;
  impact: { scope: ApprovalScope; targets: string[]; detail?: string };
  riskLevel: RiskLevel;
}

export interface PolicyVerdict {
  action: "allow" | "deny" | "approval";
  reason: string;
  mode: PermissionMode;
  riskLevel: RiskLevel;
  highRisk: boolean;
  tags: string[];
  approval?: PolicyApprovalSpec;
}

export interface PolicyEngineOptions {
  mode?: PermissionMode;
}

const MODES: readonly PermissionMode[] = ["readonly", "assist", "auto"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function truncate(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}…`;
}

export class PolicyEngine {
  private currentMode: PermissionMode;

  constructor(options: PolicyEngineOptions = {}) {
    this.currentMode = options.mode ?? "readonly";
    if (!MODES.includes(this.currentMode)) {
      throw new BridgeError("INVALID_ARGUMENT", `无效权限档位: ${String(this.currentMode)}`);
    }
  }

  get mode(): PermissionMode {
    return this.currentMode;
  }

  setMode(mode: PermissionMode): void {
    if (!MODES.includes(mode)) {
      throw new BridgeError("INVALID_ARGUMENT", `无效权限档位: ${String(mode)}`);
    }
    this.currentMode = mode;
  }

  async evaluate(input: PolicyEvaluationInput): Promise<PolicyVerdict> {
    const mode = this.currentMode;
    const { descriptor, args } = input;
    const tags = [
      ...new Set([...(descriptor.tags ?? []), ...(input.extraTags ?? [])]),
    ];
    let riskLevel = descriptor.riskLevel;
    let highRisk = false;
    let commandDetail = "";

    const dynamicRedLine = input.extraTags?.some((tag) =>
      (RED_LINE_TAGS as readonly string[]).includes(tag),
    );
    if (dynamicRedLine) {
      riskLevel = maxRisk(riskLevel, "high");
    }

    if (descriptor.name === "shell_run" && typeof args.command === "string") {
      const commandRisk = assessCommandRisk(args.command);
      riskLevel = maxRisk(riskLevel, commandRisk.riskLevel);
      if (commandRisk.highRisk) {
        highRisk = true;
        if (!tags.includes("destructive")) {
          tags.push("destructive");
        }
        commandDetail = commandRisk.matches
          .slice(0, 3)
          .map((match) => `${match.id}（${match.description}）`)
          .join("；");
      }
    }

    const redLineTags = tags.filter((tag): tag is RedLineTag =>
      (RED_LINE_TAGS as readonly string[]).includes(tag),
    );
    const redLineAction =
      descriptor.actionType !== undefined && RED_LINE_ACTION_TYPES.includes(descriptor.actionType);
    const redLine = redLineTags.length > 0 || redLineAction;

    const overwrite = await this.detectOverwrite(descriptor, args, input.guard);
    const base = { mode, riskLevel, highRisk, tags };

    if (mode === "readonly") {
      if (descriptor.readOnly) {
        return {
          ...base,
          action: "allow",
          reason: tr(`只看模式放行只读工具 ${descriptor.name}`, `View-only mode allowed read-only tool ${descriptor.name}`),
        };
      }
      return {
        ...base,
        action: "deny",
        reason: tr(
          `只看模式仅允许只读工具，已拒绝 ${descriptor.name}`,
          `View-only mode only allows read-only tools; denied ${descriptor.name}`,
        ),
      };
    }

    if (mode === "assist") {
      if (redLine) {
        const tagsText = redLineTags.join(", ") || descriptor.actionType;
        return {
          ...base,
          action: "approval",
          reason: tr(
            `红线操作（${tagsText}）必须人工审批`,
            `Red-line operation (${tagsText}) requires manual approval`,
          ),
          approval: this.buildApproval(
            descriptor,
            args,
            riskLevel,
            overwrite,
            tr(`红线操作：${tagsText}`, `Red-line operation: ${tagsText}`),
          ),
        };
      }
      if (descriptor.readOnly) {
        return {
          ...base,
          action: "allow",
          reason: tr(`帮我干活模式放行只读工具 ${descriptor.name}`, `Assist mode allowed read-only tool ${descriptor.name}`),
        };
      }
      if (descriptor.name === "shell_run") {
        return {
          ...base,
          action: "approval",
          reason: tr("终端命令在帮我干活模式下必须人工审批", "Shell commands require manual approval in assist mode"),
          approval: this.buildApproval(
            descriptor,
            args,
            riskLevel,
            overwrite,
            tr("终端命令需人工审批", "Shell command requires manual approval"),
            commandDetail,
          ),
        };
      }
      if (overwrite) {
        return {
          ...base,
          action: "approval",
          reason: tr("覆盖已有文件必须人工审批", "Overwriting an existing file requires manual approval"),
          approval: this.buildApproval(
            descriptor,
            args,
            riskLevel,
            overwrite,
            tr("将覆盖已有文件", "Will overwrite an existing file"),
          ),
        };
      }
      if (
        descriptor.actionType !== undefined &&
        ASSIST_APPROVAL_ACTION_TYPES.includes(descriptor.actionType)
      ) {
        return {
          ...base,
          action: "approval",
          reason: tr(
            `${descriptor.actionType} 类操作必须人工审批`,
            `${descriptor.actionType} operations require manual approval`,
          ),
          approval: this.buildApproval(
            descriptor,
            args,
            riskLevel,
            overwrite,
            tr(`${descriptor.name} 需要人工确认`, `${descriptor.name} requires manual confirmation`),
          ),
        };
      }
      return {
        ...base,
        action: "allow",
        reason: tr(`帮我干活模式放行常规操作 ${descriptor.name}`, `Assist mode allowed routine operation ${descriptor.name}`),
      };
    }

    if (redLine || highRisk) {
      const reason = highRisk
        ? tr(
            `高危命令/操作触发红线（风险等级 ${riskLevel}），完全放手模式下仍强制审批`,
            `High-risk command/operation hits a red line (risk: ${riskLevel}); approval is still required in full-auto mode`,
          )
        : tr(
            `红线操作（${redLineTags.join(", ") || descriptor.actionType}）强制审批`,
            `Red-line operation (${redLineTags.join(", ") || descriptor.actionType}) requires approval`,
          );
      return {
        ...base,
        action: "approval",
        reason,
        approval: this.buildApproval(descriptor, args, riskLevel, overwrite, reason, commandDetail),
      };
    }

    return {
      ...base,
      action: "allow",
      reason: tr(`完全放手模式放行常规操作 ${descriptor.name}`, `Full-auto mode allowed routine operation ${descriptor.name}`),
    };
  }

  private async detectOverwrite(
    descriptor: ToolPolicyInfo,
    args: Record<string, unknown>,
    guard?: PathGuard,
  ): Promise<boolean> {
    const applies = descriptor.actionType === "fs.overwrite" || descriptor.actionType === "office.write";
    if (!applies || !guard || typeof args.path !== "string" || args.path.trim() === "") {
      return false;
    }
    try {
      const resolved = await guard.resolveForWrite(args.path);
      const stats = await lstat(resolved);
      return stats.isFile();
    } catch {
      return false;
    }
  }

  private buildApproval(
    descriptor: ToolPolicyInfo,
    args: Record<string, unknown>,
    riskLevel: RiskLevel,
    overwrite: boolean,
    reason: string,
    extraDetail?: string,
  ): PolicyApprovalSpec {
    const actionType = descriptor.actionType ?? "credential.access";
    const targets: string[] = [];
    let scope: ApprovalScope = "system";
    let summary = tr(`${descriptor.name} 操作`, `${descriptor.name} operation`);

    if (descriptor.name === "shell_run" && typeof args.command === "string") {
      scope = "command";
      targets.push(typeof args.cwd === "string" ? args.cwd : tr("默认授权目录", "Default authorized directory"));
      summary = tr(`执行终端命令: ${truncate(args.command, 200)}`, `Run shell command: ${truncate(args.command, 200)}`);
    } else if (typeof args.tabId === "number") {
      scope = "webpage";
      targets.push(tr(`AI 格子标签页 #${args.tabId}`, `AI pane tab #${args.tabId}`));
      if (typeof args.path === "string") {
        targets.push(args.path);
        summary = tr(
          `上传文件 ${truncate(args.path, 160)} 到标签页 #${args.tabId}`,
          `Upload file ${truncate(args.path, 160)} to tab #${args.tabId}`,
        );
      } else {
        summary = tr(
          `${descriptor.name} 操作标签页 #${args.tabId}`,
          `${descriptor.name} on tab #${args.tabId}`,
        );
      }
    } else if (typeof args.path === "string") {
      scope = "file";
      targets.push(args.path);
      const suffix = overwrite ? tr("（覆盖已有文件）", " (overwrites existing file)") : "";
      summary =
        descriptor.actionType === "office.write"
          ? tr(`写入 Excel ${truncate(args.path, 200)}${suffix}`, `Write Excel ${truncate(args.path, 200)}${suffix}`)
          : tr(`写入文件 ${truncate(args.path, 200)}${suffix}`, `Write file ${truncate(args.path, 200)}${suffix}`);
    } else {
      targets.push(descriptor.name);
    }

    const detailParts = [reason];
    if (extraDetail) {
      detailParts.push(tr(`命中规则: ${extraDetail}`, `Matched rule: ${extraDetail}`));
    }
    return {
      actionType,
      summary,
      impact: { scope, targets, detail: detailParts.join(tr("；", "; ")) },
      riskLevel,
    };
  }
}

export { isRecord };
