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

  trigger(reason = "全局急停"): { aborted: number; rejected: number } {
    if (this.triggered) {
      return { aborted: 0, rejected: 0 };
    }
    this.triggered = true;
    this.triggeredAt = this.now();
    let aborted = 0;
    for (const controller of [...this.controllers]) {
      if (!controller.signal.aborted) {
        controller.abort(reason);
        aborted += 1;
      }
    }
    this.controllers.clear();
    const rejected = this.approvals?.rejectAll("emergency_stop", reason) ?? 0;
    return { aborted, rejected };
  }

  reset(): void {
    this.triggered = false;
    this.triggeredAt = undefined;
  }
}
