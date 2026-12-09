import { describe, expect, it } from "vitest";
import { ApprovalQueue } from "./approval-queue.js";
import { EmergencyController } from "./emergency.js";

const waitForPending = async (queue: ApprovalQueue): Promise<void> => {
  for (let attempt = 0; attempt < 100 && queue.size === 0; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

describe("EmergencyController 全局急停", () => {
  it("触发后中止所有已注册的 AbortController", () => {
    const controller = new EmergencyController();
    const scopeA = controller.createScope();
    const scopeB = controller.createScope();
    expect(scopeA.signal.aborted).toBe(false);
    const result = controller.trigger("测试急停");
    expect(result.aborted).toBe(2);
    expect(scopeA.signal.aborted).toBe(true);
    expect(scopeB.signal.aborted).toBe(true);
    expect(controller.isTriggered).toBe(true);
    expect(controller.since).toBeInstanceOf(Date);
  });

  it("触发同时清空并拒绝所有挂起审批", async () => {
    const approvals = new ApprovalQueue();
    const controller = new EmergencyController({ approvals });
    const outcomePromise = approvals.request({
      callId: "call-1",
      tool: "shell_run",
      actionType: "shell.command",
      summary: "执行终端命令",
      impact: { scope: "command", targets: ["C:\\work"] },
      riskLevel: "high",
    });
    await waitForPending(approvals);
    const result = controller.trigger("急停");
    expect(result.rejected).toBe(1);
    await expect(outcomePromise).resolves.toMatchObject({
      decision: "deny",
      decidedBy: "emergency_stop",
    });
    expect(approvals.size).toBe(0);
  });

  it("急停状态下新 scope 立即中止，reset 后恢复", () => {
    const controller = new EmergencyController();
    controller.trigger();
    const abortedScope = controller.createScope();
    expect(abortedScope.signal.aborted).toBe(true);
    controller.reset();
    expect(controller.isTriggered).toBe(false);
    const fresh = controller.createScope();
    expect(fresh.signal.aborted).toBe(false);
    controller.trigger();
    expect(fresh.signal.aborted).toBe(true);
  });

  it("重复触发保持幂等", () => {
    const controller = new EmergencyController();
    const scope = controller.createScope();
    const first = controller.trigger();
    const second = controller.trigger();
    expect(first.aborted).toBe(1);
    expect(second.aborted).toBe(0);
    expect(scope.signal.aborted).toBe(true);
  });

  it("releaseScope 释放正常结束的作用域避免残留", () => {
    const controller = new EmergencyController();
    const scope = controller.createScope();
    controller.releaseScope(scope);
    const result = controller.trigger();
    expect(result.aborted).toBe(0);
    expect(scope.signal.aborted).toBe(false);
  });
});
