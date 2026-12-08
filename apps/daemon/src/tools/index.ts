import { randomUUID } from "node:crypto";
import type { ApprovalActionType, RiskLevel } from "@ai-pc-bridge/shared";
import { z } from "zod";
import { BridgeError } from "../errors.js";
import { PathGuard } from "../fs/path-guard.js";
import { isRecord } from "../policy/engine.js";
import type { PolicyVerdict, ToolPolicyInfo } from "../policy/engine.js";
import { SnapshotStore } from "../storage/snapshots.js";
import {
  CsvAggregateArgs,
  csvAggregate,
} from "./csv.js";
import {
  FsListDirArgs,
  FsReadTextArgs,
  FsSearchFilesArgs,
  FsWriteTextArgs,
  fsListDir,
  fsReadText,
  fsSearchFiles,
  fsWriteText,
} from "./fs.js";
import {
  OfficeReadExcelArgs,
  OfficeReadPdfTextArgs,
  OfficeWriteExcelArgs,
  officeReadExcel,
  officeReadPdfText,
  officeWriteExcel,
} from "./office.js";
import { ShellRunArgs, shellRun } from "./shell.js";
import type { ToolContext, ToolEnforcement, ToolSuccess } from "./types.js";

export interface ToolDescriptor {
  name: string;
  description: string;
  riskLevel: RiskLevel;
  schema: z.ZodTypeAny;
  readOnly?: boolean;
  actionType?: ApprovalActionType;
  tags?: readonly string[];
}

export const TOOL_DEFINITIONS: readonly ToolDescriptor[] = [
  {
    name: "fs_list_dir",
    description: "列出授权目录内的文件与子目录（支持深度与扩展名过滤）；不传 path 时列出全部授权根目录。",
    riskLevel: "low",
    schema: FsListDirArgs,
    readOnly: true,
  },
  {
    name: "fs_search_files",
    description: "在授权目录内按文件名或文本内容关键字搜索文件。",
    riskLevel: "low",
    schema: FsSearchFilesArgs,
    readOnly: true,
  },
  {
    name: "fs_read_text",
    description: "读取文本 / Markdown / JSON / CSV 文件内容（自动截断，拒绝二进制文件）。",
    riskLevel: "low",
    schema: FsReadTextArgs,
    readOnly: true,
  },
  {
    name: "fs_write_text",
    description: "写入文本文件；覆盖已有文件前会自动备份到快照目录，并返回快照路径。",
    riskLevel: "medium",
    schema: FsWriteTextArgs,
    actionType: "fs.overwrite",
  },
  {
    name: "office_read_excel",
    description: "读取 Excel 工作表（支持指定工作表、单元格范围、表头行）。",
    riskLevel: "low",
    schema: OfficeReadExcelArgs,
    readOnly: true,
  },
  {
    name: "office_write_excel",
    description: "生成 / 覆盖 Excel 文件；覆盖前自动备份原文件并返回快照路径。",
    riskLevel: "medium",
    schema: OfficeWriteExcelArgs,
    actionType: "office.write",
  },
  {
    name: "office_read_pdf_text",
    description: "提取本地 PDF 文本内容（纯 JS 解析，支持页数与字符数截断）。",
    riskLevel: "low",
    schema: OfficeReadPdfTextArgs,
    readOnly: true,
  },
  {
    name: "shell_run",
    description:
      "在授权目录内执行终端命令（默认 30s 超时、输出截断）；返回值带独立风险评估结果（低/中/高/危急 + 命中规则）。",
    riskLevel: "medium",
    schema: ShellRunArgs,
    actionType: "shell.command",
  },
  {
    name: "csv_aggregate",
    description: "汇总多个 CSV 文件的指定数值列，返回逐个文件的行数/合计与可写入 Excel 的结果行。",
    riskLevel: "low",
    schema: CsvAggregateArgs,
    readOnly: true,
  },
];

type ToolHandler = (rawArgs: unknown, ctx: ToolContext) => Promise<ToolSuccess>;

const HANDLERS: Record<string, ToolHandler> = {
  fs_list_dir: (rawArgs, ctx) => fsListDir(FsListDirArgs.parse(rawArgs), ctx),
  fs_search_files: (rawArgs, ctx) => fsSearchFiles(FsSearchFilesArgs.parse(rawArgs), ctx),
  fs_read_text: (rawArgs, ctx) => fsReadText(FsReadTextArgs.parse(rawArgs), ctx),
  fs_write_text: (rawArgs, ctx) => fsWriteText(FsWriteTextArgs.parse(rawArgs), ctx),
  office_read_excel: (rawArgs, ctx) => officeReadExcel(OfficeReadExcelArgs.parse(rawArgs), ctx),
  office_write_excel: (rawArgs, ctx) =>
    officeWriteExcel(OfficeWriteExcelArgs.parse(rawArgs), ctx),
  office_read_pdf_text: (rawArgs, ctx) =>
    officeReadPdfText(OfficeReadPdfTextArgs.parse(rawArgs), ctx),
  shell_run: (rawArgs, ctx) => shellRun(ShellRunArgs.parse(rawArgs), ctx),
  csv_aggregate: (rawArgs, ctx) => csvAggregate(CsvAggregateArgs.parse(rawArgs), ctx),
};

export function listTools(): readonly ToolDescriptor[] {
  return TOOL_DEFINITIONS;
}

function toPolicyInfo(tool: string, descriptor: ToolDescriptor | undefined): ToolPolicyInfo {
  return {
    name: tool,
    riskLevel: descriptor?.riskLevel ?? "medium",
    readOnly: descriptor?.readOnly ?? false,
    actionType: descriptor?.actionType,
    tags: descriptor?.tags,
  };
}

async function enforcePolicy(
  name: string,
  rawArgs: unknown,
  ctx: ToolContext,
  enforcement: ToolEnforcement,
): Promise<{ verdict: PolicyVerdict; argsRecord: Record<string, unknown> }> {
  const argsRecord = isRecord(rawArgs) ? rawArgs : {};
  const descriptor = TOOL_DEFINITIONS.find((definition) => definition.name === name);
  const auditBase = {
    callId: enforcement.callId,
    chainId: enforcement.chainId,
    stepId: enforcement.stepId,
    tool: name,
  };

  if (enforcement.emergency?.isTriggered) {
    throw new BridgeError("EMERGENCY_STOP", "全局急停已触发，拒绝执行任何工具调用");
  }

  const verdict = await enforcement.policy.evaluate({
    tool: name,
    descriptor: toPolicyInfo(name, descriptor),
    args: argsRecord,
    guard: ctx.guard,
  });
  await enforcement.audit?.log({
    ...auditBase,
    type: "decision",
    mode: verdict.mode,
    action: verdict.action,
    riskLevel: verdict.riskLevel,
    summary: verdict.reason,
    args: argsRecord,
  });

  if (verdict.action === "deny") {
    throw new BridgeError("PERMISSION_DENIED", `策略拒绝：${verdict.reason}`);
  }

  if (verdict.action === "approval") {
    const spec = verdict.approval;
    if (!spec) {
      throw new BridgeError("IO_ERROR", `策略判定需要审批但未提供审批详情: ${name}`);
    }
    if (enforcement.emergency?.isTriggered) {
      throw new BridgeError("EMERGENCY_STOP", "全局急停已触发，审批请求被拒绝");
    }
    const outcome = await enforcement.approvals.request(
      {
        callId: enforcement.callId ?? `call-${randomUUID().slice(0, 8)}`,
        stepId: enforcement.stepId,
        tool: name,
        actionType: spec.actionType,
        summary: spec.summary,
        impact: spec.impact,
        riskLevel: spec.riskLevel,
      },
      { signal: ctx.signal },
    );
    await enforcement.audit?.log({
      ...auditBase,
      type: "approval_decision",
      mode: verdict.mode,
      action: outcome.decision,
      riskLevel: spec.riskLevel,
      summary: `审批结果 ${outcome.decision}（${outcome.decidedBy}）: ${spec.summary}`,
      detail: { approvalId: outcome.approvalId, reason: outcome.reason },
    });
    if (outcome.decision === "deny") {
      if (outcome.decidedBy === "emergency_stop") {
        throw new BridgeError("EMERGENCY_STOP", "全局急停，挂起审批已拒绝");
      }
      const reason = outcome.decidedBy === "timeout" ? "审批超时" : "用户拒绝";
      throw new BridgeError("PERMISSION_DENIED", `${reason}：${spec.summary}`);
    }
    if (outcome.decision === "takeover") {
      throw new BridgeError("TAKEN_OVER", "用户已人工接管该操作，AI 执行中止");
    }
    if (enforcement.emergency?.isTriggered) {
      throw new BridgeError("EMERGENCY_STOP", "全局急停已触发，工具调用中止");
    }
  }

  return { verdict, argsRecord };
}

export async function executeTool(
  name: string,
  rawArgs: unknown,
  ctx: ToolContext,
): Promise<ToolSuccess> {
  const handler = HANDLERS[name];
  if (!handler) {
    throw new BridgeError("UNKNOWN_TOOL", `未知工具: ${name}`);
  }
  const enforcement = ctx.enforcement;
  const startedAt = Date.now();
  try {
    if (enforcement) {
      await enforcePolicy(name, rawArgs, ctx, enforcement);
    }
    const result = await handler(rawArgs, ctx);
    await enforcement?.audit?.log({
      type: "result",
      callId: enforcement.callId,
      chainId: enforcement.chainId,
      stepId: enforcement.stepId,
      tool: name,
      ok: true,
      durationMs: Date.now() - startedAt,
      summary: result.summary,
      detail: {
        artifacts: result.artifacts?.map((artifact) => artifact.path),
        truncated: result.truncated ?? false,
      },
    });
    return result;
  } catch (error) {
    const normalized = normalizeToolError(error, name);
    await enforcement?.audit?.log({
      type: "result",
      callId: enforcement.callId,
      chainId: enforcement.chainId,
      stepId: enforcement.stepId,
      tool: name,
      ok: false,
      durationMs: Date.now() - startedAt,
      error: { code: normalized.code, message: normalized.message },
    });
    throw normalized;
  }
}

function normalizeToolError(error: unknown, tool: string): BridgeError {
  if (error instanceof BridgeError) {
    return error;
  }
  if (error instanceof z.ZodError) {
    const issues = error.issues
      .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("; ");
    return new BridgeError("INVALID_ARGUMENT", `${tool} 参数校验失败: ${issues}`);
  }
  const nodeError = error as NodeJS.ErrnoException;
  if (nodeError?.code === "ENOENT") {
    return new BridgeError("NOT_FOUND", `${tool} 目标路径不存在`);
  }
  if (nodeError?.code === "EACCES" || nodeError?.code === "EPERM") {
    return new BridgeError("PERMISSION_DENIED", `${tool} 无权限访问目标路径`);
  }
  if (nodeError?.code === "EISDIR") {
    return new BridgeError("NOT_A_FILE", `${tool} 目标是目录`);
  }
  const message = error instanceof Error ? error.message : String(error);
  return new BridgeError("IO_ERROR", `${tool} 执行失败: ${message}`);
}

export function createToolContext(
  whitelist: string[],
  options?: {
    snapshotDir?: string;
    deniedPaths?: string[];
    signal?: AbortSignal;
    enforcement?: ToolEnforcement;
  },
): ToolContext {
  return {
    guard: new PathGuard({ whitelist, deniedPaths: options?.deniedPaths }),
    snapshots: new SnapshotStore(options?.snapshotDir),
    signal: options?.signal,
    enforcement: options?.enforcement,
  };
}
