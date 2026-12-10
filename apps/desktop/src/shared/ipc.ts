import type {
  ApprovalActionType,
  ApprovalScope,
  PermissionMode,
  RiskLevel,
  StepStatus,
} from "@ai-pc-bridge/shared";
import type { Locale } from "./locale.js";

export type TaskStepStatus = StepStatus | "skipped";

export type DesktopStatus =
  | "starting"
  | "unconfigured"
  | "connecting"
  | "connected"
  | "disconnected"
  | "stopped";

export interface ApprovalView {
  id: string;
  callId: string;
  stepId?: string;
  tool: string;
  actionType: ApprovalActionType;
  summary: string;
  impact: { scope: ApprovalScope; targets: string[]; detail?: string };
  riskLevel: RiskLevel;
  countdownSeconds: number;
  autoApproveOnTimeout?: boolean;
  createdAt: string;
}

export interface TaskStepEntry {
  id: string;
  taskId: string;
  chainId?: string;
  stepId: string;
  tool: string;
  status: TaskStepStatus;
  index?: number;
  total?: number;
  durationMs?: number;
  summary?: string;
  error?: { code: string; message: string };
  at: string;
}

export interface AuditEntry {
  ts: string;
  type: string;
  tool?: string;
  action?: string;
  mode?: PermissionMode;
  riskLevel?: RiskLevel;
  ok?: boolean;
  durationMs?: number;
  summary?: string;
  error?: { code: string; message: string };
}

export interface HotkeyState {
  accelerator: string;
  registered: boolean;
  message?: string;
}

export interface DesktopSnapshot {
  locale?: Locale;
  status: DesktopStatus;
  statusMessage?: string;
  mode: PermissionMode;
  whitelist: string[];
  emergency: { triggered: boolean; since?: string };
  extensionOnline: boolean;
  desktopClients: number;
  runtime: { port: number; pid: number } | null;
  token: string | null;
  hotkey: HotkeyState;
  autoLaunch: boolean;
  autoApproveHighRisk: boolean;
  pendingApprovals: ApprovalView[];
  steps: TaskStepEntry[];
  audit: AuditEntry[];
}

export type GatewayEventPayload =
  | { type: "approval_pending"; approval: ApprovalView }
  | {
      type: "approval_resolved";
      approvalId: string;
      callId: string;
      stepId?: string;
      tool: string;
      decision: string;
      decidedBy: string;
      reason?: string;
    }
  | {
      type: "task_step_update";
      taskId: string;
      chainId?: string;
      stepId: string;
      tool: string;
      status: TaskStepStatus;
      index?: number;
      total?: number;
      durationMs?: number;
      summary?: string;
      error?: { code: string; message: string };
    }
  | { type: "permission_changed"; mode: PermissionMode; updatedAt: string }
  | { type: "emergency_state_changed"; triggered: boolean; reason?: string; at: string }
  | { type: "whitelist_changed"; paths: string[] }
  | {
      type: "web_takeover";
      tabId: number;
      url?: string;
      action: "takeover" | "abort" | "pause" | "resume";
      at: string;
    }
  | {
      type: "client_status";
      clientId: string;
      role: "desktop" | "extension";
      connected: boolean;
      online: { desktop: number; extension: number };
    };

export interface ActionResult {
  ok: boolean;
  message?: string;
}

export function remainingSeconds(approval: ApprovalView, nowMs: number): number {
  const deadline = Date.parse(approval.createdAt) + approval.countdownSeconds * 1000;
  if (Number.isNaN(deadline)) {
    return approval.countdownSeconds;
  }
  return Math.max(0, Math.ceil((deadline - nowMs) / 1000));
}

export const IPC_CHANNELS = {
  getSnapshot: "desktop:get-snapshot",
  setMode: "desktop:set-mode",
  pickDirectory: "desktop:pick-directory",
  addWhitelist: "desktop:add-whitelist",
  removeWhitelist: "desktop:remove-whitelist",
  resolveApproval: "desktop:resolve-approval",
  emergencyStop: "desktop:emergency-stop",
  emergencyReset: "desktop:emergency-reset",
  copyToken: "desktop:copy-token",
  startPairing: "desktop:start-pairing",
  simulateApproval: "desktop:simulate-approval",
  refreshAudit: "desktop:refresh-audit",
  setAutoLaunch: "desktop:set-auto-launch",
  setAutoApproveHighRisk: "desktop:set-auto-approve-high-risk",
  snapshot: "desktop:snapshot",
} as const;

export interface DesktopApi {
  getSnapshot: () => Promise<DesktopSnapshot>;
  onSnapshot: (listener: (snapshot: DesktopSnapshot) => void) => () => void;
  setMode: (mode: PermissionMode) => Promise<ActionResult>;
  pickDirectory: () => Promise<string | null>;
  addWhitelist: (dir: string) => Promise<ActionResult>;
  removeWhitelist: (dir: string) => Promise<ActionResult>;
  resolveApproval: (
    approvalId: string,
    decision: "approve_once" | "deny" | "takeover",
  ) => Promise<ActionResult>;
  emergencyStop: () => Promise<ActionResult>;
  emergencyReset: () => Promise<ActionResult>;
  copyToken: () => Promise<ActionResult>;
  startPairing: () => Promise<ActionResult>;
  simulateApproval: () => Promise<ActionResult>;
  refreshAudit: () => Promise<ActionResult>;
  setAutoLaunch: (enabled: boolean) => Promise<ActionResult>;
  setAutoApproveHighRisk: (enabled: boolean) => Promise<ActionResult>;
}
