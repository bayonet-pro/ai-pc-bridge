import { randomUUID } from "node:crypto";
import type { ApprovalActionType, RiskLevel } from "@ai-pc-bridge/shared";
import { BridgeError } from "../errors.js";
import { isRecord } from "../policy/engine.js";
import type { PolicyVerdict, ToolPolicyInfo } from "../policy/engine.js";
import type { ToolContext, ToolEnforcement } from "./types.js";

export interface DescriptorLike {
  riskLevel: RiskLevel;
  readOnly?: boolean;
  actionType?: ApprovalActionType;
  tags?: readonly string[];
}

export function toPolicyInfo(tool: string, descriptor: DescriptorLike | undefined): ToolPolicyInfo {
  return {
    name: tool,
    riskLevel: descriptor?.riskLevel ?? "medium",
    readOnly: descriptor?.readOnly ?? false,
    actionType: descriptor?.actionType,
    tags: descriptor?.tags,
  };
}

export interface PolicyOverride {
  tags?: readonly string[];
  actionType?: ApprovalActionType;
  riskLevel?: RiskLevel;
}

export async function enforceToolPolicy(
  name: string,
  info: ToolPolicyInfo,
  rawArgs: unknown,
  ctx: ToolContext,
  enforcement: ToolEnforcement,
  override?: PolicyOverride,
): Promise<{ verdict: PolicyVerdict; argsRecord: Record<string, unknown> }> {
  const argsRecord = isRecord(rawArgs) ? rawArgs : {};
  const descriptor: ToolPolicyInfo = {
    ...info,
    ...(override?.actionType !== undefined ? { actionType: override.actionType } : {}),
    ...(override?.riskLevel !== undefined ? { riskLevel: override.riskLevel } : {}),
  };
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
    descriptor,
    args: argsRecord,
    guard: ctx.guard,
    extraTags: override?.tags,
  });
  await enforcement.audit?.log({
    ...auditBase,
    type: "decision",
    mode: verdict.mode,
    action: verdict.action,
    riskLevel: verdict.riskLevel,
    summary: verdict.reason,
    args: argsRecord,
    detail:
      override?.tags !== undefined && override.tags.length > 0
        ? { dynamicTags: [...override.tags] }
        : undefined,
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
