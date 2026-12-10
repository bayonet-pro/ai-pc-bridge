import type { PermissionMode } from "@ai-pc-bridge/shared";
import { AuditLogger } from "../audit/logger.js";
import type { ApprovalQueueOptions } from "./approval-queue.js";
import { ApprovalQueue } from "./approval-queue.js";
import { EmergencyController } from "./emergency.js";
import { PolicyEngine } from "./engine.js";

export * from "./approval-queue.js";
export * from "./emergency.js";
export * from "./engine.js";

export interface SafetyRuntimeOptions {
  mode?: PermissionMode;
  approvalCountdownSeconds?: number;
  auditDir?: string;
  onPending?: ApprovalQueueOptions["onPending"];
  onResolved?: ApprovalQueueOptions["onResolved"];
  now?: () => Date;
}

export interface SafetyRuntime {
  policy: PolicyEngine;
  approvals: ApprovalQueue;
  emergency: EmergencyController;
  audit: AuditLogger;
  getMode: () => PermissionMode;
  setMode: (mode: PermissionMode) => void;
  getHighRiskBypass: () => boolean;
  setHighRiskBypass: (enabled: boolean) => void;
  stop: (reason?: string) => { aborted: number; rejected: number };
  reset: () => void;
}

export function createSafetyRuntime(options: SafetyRuntimeOptions = {}): SafetyRuntime {
  const audit = new AuditLogger({ directory: options.auditDir, now: options.now });
  const approvals = new ApprovalQueue({
    defaultCountdownSeconds: options.approvalCountdownSeconds,
    onPending: options.onPending,
    onResolved: options.onResolved,
    now: options.now,
  });
  const emergency = new EmergencyController({ approvals, now: options.now });
  const policy = new PolicyEngine({ mode: options.mode ?? "readonly" });
  return {
    policy,
    approvals,
    emergency,
    audit,
    getMode: () => policy.mode,
    setMode: (mode) => {
      policy.setMode(mode);
    },
    getHighRiskBypass: () => approvals.isHighRiskBypassEnabled,
    setHighRiskBypass: (enabled) => {
      approvals.setHighRiskBypass(enabled);
    },
    stop: (reason) => emergency.trigger(reason),
    reset: () => {
      emergency.reset();
    },
  };
}
