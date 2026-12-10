import type {
  ApprovalRequest,
  PermissionMode,
  StepStatus,
} from "@ai-pc-bridge/shared";
import type { ApprovalDecisionKind, ApprovalDecider } from "../policy/approval-queue.js";
import type { ClientRole } from "./auth.js";

export type TaskStepStatus = StepStatus | "skipped";

export interface TaskStepUpdateEvent {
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

export type GatewayEvent =
  | { type: "approval_pending"; approval: ApprovalRequest }
  | {
      type: "approval_resolved";
      approvalId: string;
      callId: string;
      stepId?: string;
      tool: string;
      decision: ApprovalDecisionKind;
      decidedBy: ApprovalDecider;
      reason?: string;
    }
  | TaskStepUpdateEvent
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
      role: ClientRole;
      connected: boolean;
      online: { desktop: number; extension: number };
    };

export type GatewayEventListener = (event: GatewayEvent) => void;

export class GatewayEventBus {
  private readonly listeners = new Set<GatewayEventListener>();

  subscribe(listener: GatewayEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit(event: GatewayEvent): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch {
        // 单个订阅者异常不得影响事件分发
      }
    }
  }
}
