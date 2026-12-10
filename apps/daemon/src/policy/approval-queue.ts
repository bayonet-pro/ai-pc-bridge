import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type {
  ApprovalActionType,
  ApprovalRequest,
  ApprovalScope,
  RiskLevel,
} from "@ai-pc-bridge/shared";
import { tr } from "../i18n.js";

export type ApprovalDecisionKind = "approve_once" | "deny" | "takeover";
export type ApprovalDecider = "user" | "timeout" | "emergency_stop" | "auto_bypass";

export interface ApprovalOutcome {
  approvalId: string;
  decision: ApprovalDecisionKind;
  decidedBy: ApprovalDecider;
  reason?: string;
}

export interface ApprovalRequestInput {
  callId: string;
  stepId?: string;
  tool: string;
  actionType: ApprovalActionType;
  summary: string;
  impact: { scope: ApprovalScope; targets: string[]; detail?: string };
  riskLevel: RiskLevel;
  countdownSeconds?: number;
}

export interface ApprovalQueueOptions {
  defaultCountdownSeconds?: number;
  onPending?: (request: ApprovalRequest) => void;
  onResolved?: (request: ApprovalRequest, outcome: ApprovalOutcome) => void;
  now?: () => Date;
}

export interface ApprovalRequestOptions {
  signal?: AbortSignal;
  autoApproveOnTimeout?: boolean;
}

interface PendingEntry {
  request: ApprovalRequest;
  resolve: (outcome: ApprovalOutcome) => void;
  timer: NodeJS.Timeout;
  detachAbort?: () => void;
}

const DEFAULT_COUNTDOWN_SECONDS = 60;

export class ApprovalQueue {
  private readonly entries = new Map<string, PendingEntry>();
  private readonly events = new EventEmitter();
  private readonly defaultCountdownSeconds: number;
  private readonly onPending?: (request: ApprovalRequest) => void;
  private readonly onResolved?: (request: ApprovalRequest, outcome: ApprovalOutcome) => void;
  private readonly now: () => Date;
  private highRiskBypass = false;

  constructor(options: ApprovalQueueOptions = {}) {
    const countdown = options.defaultCountdownSeconds ?? DEFAULT_COUNTDOWN_SECONDS;
    this.defaultCountdownSeconds =
      Number.isInteger(countdown) && countdown > 0 ? countdown : DEFAULT_COUNTDOWN_SECONDS;
    this.onPending = options.onPending;
    this.onResolved = options.onResolved;
    this.now = options.now ?? (() => new Date());
    this.events.setMaxListeners(50);
  }

  get size(): number {
    return this.entries.size;
  }

  get isHighRiskBypassEnabled(): boolean {
    return this.highRiskBypass;
  }

  setHighRiskBypass(enabled: boolean): void {
    this.highRiskBypass = enabled;
  }

  pending(): ApprovalRequest[] {
    return [...this.entries.values()].map((entry) => entry.request);
  }

  find(approvalId: string): ApprovalRequest | undefined {
    return this.entries.get(approvalId)?.request;
  }

  on(event: "pending" | "resolved", listener: (...args: unknown[]) => void): this {
    this.events.on(event, listener);
    return this;
  }

  request(
    input: ApprovalRequestInput,
    options: ApprovalRequestOptions = {},
  ): Promise<ApprovalOutcome> {
    if (options.signal?.aborted) {
      return Promise.resolve({
        approvalId: "none",
        decision: "deny",
        decidedBy: "timeout",
        reason: tr("任务已中断，未进入审批", "Task interrupted before approval"),
      });
    }
    const countdown =
      input.countdownSeconds !== undefined &&
      Number.isInteger(input.countdownSeconds) &&
      input.countdownSeconds > 0
        ? input.countdownSeconds
        : this.defaultCountdownSeconds;
    const request: ApprovalRequest = {
      id: `apr-${randomUUID().slice(0, 8)}`,
      callId: input.callId,
      stepId: input.stepId,
      actionType: input.actionType,
      tool: input.tool,
      summary: input.summary,
      impact: input.impact,
      riskLevel: input.riskLevel,
      countdownSeconds: countdown,
      ...(options.autoApproveOnTimeout === true ? { autoApproveOnTimeout: true } : {}),
      createdAt: this.now(),
    };

    if (this.highRiskBypass && (input.riskLevel === "high" || input.riskLevel === "critical")) {
      const outcome: ApprovalOutcome = {
        approvalId: request.id,
        decision: "approve_once",
        decidedBy: "auto_bypass",
        reason: tr(
          "高危自动通过开关已开启，直接放行",
          "High-risk auto-approve is on; approved automatically",
        ),
      };
      this.onResolved?.(request, outcome);
      this.events.emit("resolved", request, outcome);
      return Promise.resolve(outcome);
    }

    return new Promise<ApprovalOutcome>((resolve) => {
      const timer = setTimeout(() => {
        if (options.autoApproveOnTimeout === true) {
          this.settle(
            request.id,
            "approve_once",
            "timeout",
            tr(
              `倒计时（${countdown}s）结束，用户未拒绝，已自动批准执行`,
              `Countdown (${countdown}s) elapsed without denial; auto-approved`,
            ),
          );
          return;
        }
        this.settle(request.id, "deny", "timeout", tr(`审批超时（${countdown}s）未响应`, `Approval timed out after ${countdown}s`),);
      }, countdown * 1000);
      timer.unref();

      const onAbort = (): void => {
        this.settle(request.id, "deny", "timeout", tr("任务已中断，审批自动拒绝", "Task interrupted; approval auto-denied"));
      };
      options.signal?.addEventListener("abort", onAbort, { once: true });

      this.entries.set(request.id, {
        request,
        resolve,
        timer,
        detachAbort: () => options.signal?.removeEventListener("abort", onAbort),
      });
      this.onPending?.(request);
      this.events.emit("pending", request);
    });
  }

  resolve(
    approvalId: string,
    decision: ApprovalDecisionKind,
    decidedBy: ApprovalDecider = "user",
    reason?: string,
  ): boolean {
    return this.settle(approvalId, decision, decidedBy, reason);
  }

  rejectAll(
    decidedBy: ApprovalDecider = "emergency_stop",
    reason = tr("所有挂起审批已自动拒绝", "All pending approvals were auto-denied"),
  ): number {
    const ids = [...this.entries.keys()];
    let rejected = 0;
    for (const id of ids) {
      if (this.settle(id, "deny", decidedBy, reason)) {
        rejected += 1;
      }
    }
    return rejected;
  }

  private settle(
    approvalId: string,
    decision: ApprovalDecisionKind,
    decidedBy: ApprovalDecider,
    reason?: string,
  ): boolean {
    const entry = this.entries.get(approvalId);
    if (!entry) {
      return false;
    }
    this.entries.delete(approvalId);
    clearTimeout(entry.timer);
    entry.detachAbort?.();
    const outcome: ApprovalOutcome = { approvalId, decision, decidedBy, reason };
    entry.resolve(outcome);
    this.onResolved?.(entry.request, outcome);
    this.events.emit("resolved", entry.request, outcome);
    return true;
  }
}
