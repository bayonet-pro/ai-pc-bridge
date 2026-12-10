import type { PermissionMode } from "@ai-pc-bridge/shared";
import type {
  ApprovalView,
  AuditEntry,
  DesktopSnapshot,
  DesktopStatus,
  GatewayEventPayload,
  TaskStepEntry,
} from "../shared/ipc.js";
import { remainingSeconds } from "../shared/ipc.js";
import type { Locale } from "../shared/locale.js";
import type { HotkeyState } from "./hotkey.js";

export { remainingSeconds };

export const MAX_STEPS = 200;
export const MAX_AUDIT = 100;

export interface StoreInit {
  mode: PermissionMode;
  whitelist: string[];
  hotkey: HotkeyState;
  locale?: Locale;
  autoLaunch?: boolean;
  autoApproveHighRisk?: boolean;
}

interface StoreState {
  locale: Locale;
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
  approvals: ApprovalView[];
  steps: TaskStepEntry[];
  audit: AuditEntry[];
}

export function appendStep(steps: TaskStepEntry[], entry: TaskStepEntry): TaskStepEntry[] {
  const next = [...steps, entry];
  return next.length > MAX_STEPS ? next.slice(next.length - MAX_STEPS) : next;
}

export function upsertApproval(list: ApprovalView[], approval: ApprovalView): ApprovalView[] {
  const index = list.findIndex((item) => item.id === approval.id);
  if (index < 0) {
    return [...list, approval];
  }
  const next = [...list];
  next[index] = approval;
  return next;
}

export function removeApproval(list: ApprovalView[], approvalId: string): ApprovalView[] {
  return list.filter((item) => item.id !== approvalId);
}

export class DesktopStore {
  private state: StoreState;
  private stepSeq = 0;

  constructor(init: StoreInit) {
    this.state = {
      locale: init.locale ?? "zh",
      status: "starting",
      mode: init.mode,
      whitelist: [...init.whitelist],
      emergency: { triggered: false },
      extensionOnline: false,
      desktopClients: 0,
      runtime: null,
      token: null,
      hotkey: init.hotkey,
      autoLaunch: init.autoLaunch === true,
      autoApproveHighRisk: init.autoApproveHighRisk === true,
      approvals: [],
      steps: [],
      audit: [],
    };
  }

  patch(patch: Partial<StoreState>): void {
    this.state = { ...this.state, ...patch };
  }

  setAudit(entries: AuditEntry[]): void {
    this.state.audit = entries.slice(0, MAX_AUDIT);
  }

  applyEvent(event: GatewayEventPayload, now: Date = new Date()): void {
    switch (event.type) {
      case "approval_pending":
        this.state.approvals = upsertApproval(this.state.approvals, event.approval);
        return;
      case "approval_resolved":
        this.state.approvals = removeApproval(this.state.approvals, event.approvalId);
        return;
      case "task_step_update": {
        this.stepSeq += 1;
        this.state.steps = appendStep(this.state.steps, {
          id: `step-${this.stepSeq}`,
          taskId: event.taskId,
          chainId: event.chainId,
          stepId: event.stepId,
          tool: event.tool,
          status: event.status,
          index: event.index,
          total: event.total,
          durationMs: event.durationMs,
          summary: event.summary,
          error: event.error,
          at: now.toISOString(),
        });
        return;
      }
      case "permission_changed":
        this.state.mode = event.mode;
        return;
      case "emergency_state_changed":
        this.state.emergency = event.triggered
          ? { triggered: true, since: event.at }
          : { triggered: false };
        if (event.triggered) {
          this.state.approvals = [];
        }
        return;
      case "whitelist_changed":
        this.state.whitelist = [...event.paths];
        return;
      case "client_status":
        this.state.extensionOnline = event.online.extension > 0;
        this.state.desktopClients = event.online.desktop;
        return;
      default:
        return;
    }
  }

  snapshot(): DesktopSnapshot {
    const state = this.state;
    return {
      locale: state.locale,
      status: state.status,
      statusMessage: state.statusMessage,
      mode: state.mode,
      whitelist: [...state.whitelist],
      emergency: { ...state.emergency },
      extensionOnline: state.extensionOnline,
      desktopClients: state.desktopClients,
      runtime: state.runtime ? { ...state.runtime } : null,
      token: state.token,
      hotkey: { ...state.hotkey },
      autoLaunch: state.autoLaunch,
      autoApproveHighRisk: state.autoApproveHighRisk,
      pendingApprovals: state.approvals.map((approval) => ({ ...approval })),
      steps: state.steps.slice(-MAX_STEPS),
      audit: state.audit.slice(0, MAX_AUDIT),
    };
  }
}
