import type { ApprovalQueue } from "./approval-queue.js";

export interface EmergencyControllerOptions {
  approvals?: ApprovalQueue;
  now?: () => Date;
}

export class EmergencyController {
  private triggered = false;
  private triggeredAt: Date | undefined;
  private readonly controllers = new Set<AbortController>();
  private readonly approvals?: ApprovalQueue;
  private readonly now: () => Date;

  constructor(options: EmergencyControllerOptions = {}) {
    this.approvals = options.approvals;
    this.now = options.now ?? (() => new Date());
  }

  get isTriggered(): boolean {
    return this.triggered;
  }

  get since(): Date | undefined {
    return this.triggeredAt;
  }

  createScope(): AbortController {
    const controller = new AbortController();
    if (this.triggered) {
      controller.abort("emergency_stop");
      return controller;
    }
    this.controllers.add(controller);
    controller.signal.addEventListener(
      "abort",
      () => {
        this.controllers.delete(controller);
      },
      { once: true },
    );
    return controller;
  }

  releaseScope(controller: AbortController): void {
    this.controllers.delete(controller);
  }

  trigger(reason = "全局急停"): { aborted: number; rejected: number } {
    if (this.triggered) {
      return { aborted: 0, rejected: 0 };
    }
    this.triggered = true;
    this.triggeredAt = this.now();
    // 先结算挂起审批：审批等待同时监听 scope signal，先 abort 会被当作普通中断结算成 timeout
    const rejected = this.approvals?.rejectAll("emergency_stop", reason) ?? 0;
    let aborted = 0;
    for (const controller of [...this.controllers]) {
      if (!controller.signal.aborted) {
        controller.abort(reason);
        aborted += 1;
      }
    }
    this.controllers.clear();
    return { aborted, rejected };
  }

  reset(): void {
    this.triggered = false;
    this.triggeredAt = undefined;
  }
}
