import { describe, expect, it, vi } from "vitest";
import { ApprovalQueue } from "./approval-queue.js";
import type { ApprovalRequestInput } from "./approval-queue.js";

const sampleInput: ApprovalRequestInput = {
  callId: "call-1",
  stepId: "step-1",
  tool: "shell_run",
  actionType: "shell.command",
  summary: "执行终端命令: echo hi",
  impact: { scope: "command", targets: ["C:\\work"] },
  riskLevel: "medium",
};

const waitForPending = async (queue: ApprovalQueue): Promise<string> => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const [request] = queue.pending();
    if (request) {
      return request.id;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("审批请求未进入挂起队列");
};

describe("ApprovalQueue", () => {
  it("approve_once 恢复执行并清空挂起项", async () => {
    const queue = new ApprovalQueue();
    const pending = queue.request(sampleInput);
    const id = await waitForPending(queue);
    expect(queue.size).toBe(1);
    expect(queue.find(id)?.tool).toBe("shell_run");
    expect(queue.resolve(id, "approve_once")).toBe(true);
    const outcome = await pending;
    expect(outcome).toMatchObject({ approvalId: id, decision: "approve_once", decidedBy: "user" });
    expect(queue.size).toBe(0);
  });

  it("deny 与 takeover 返回对应决策", async () => {
    const queue = new ApprovalQueue();
    const denied = queue.request(sampleInput);
    const denyId = await waitForPending(queue);
    queue.resolve(denyId, "deny", "user", "用户拒绝");
    await expect(denied).resolves.toMatchObject({ decision: "deny", decidedBy: "user" });

    const takeover = queue.request(sampleInput);
    const takeoverId = await waitForPending(queue);
    queue.resolve(takeoverId, "takeover");
    await expect(takeover).resolves.toMatchObject({ decision: "takeover" });
  });

  it("超时后自动拒绝", async () => {
    const queue = new ApprovalQueue();
    const pending = queue.request({ ...sampleInput, countdownSeconds: 1 });
    const outcome = await pending;
    expect(outcome).toMatchObject({ decision: "deny", decidedBy: "timeout" });
    expect(queue.size).toBe(0);
  });

  it("autoApproveOnTimeout 时倒计时结束自动批准（真鼠标 3 秒保护）", async () => {
    const queue = new ApprovalQueue();
    const pending = queue.request(
      { ...sampleInput, actionType: "desktop.input", countdownSeconds: 1 },
      { autoApproveOnTimeout: true },
    );
    const id = await waitForPending(queue);
    expect(queue.find(id)).toMatchObject({
      actionType: "desktop.input",
      autoApproveOnTimeout: true,
      countdownSeconds: 1,
    });
    const outcome = await pending;
    expect(outcome).toMatchObject({ decision: "approve_once", decidedBy: "timeout" });
    expect(queue.size).toBe(0);
  });

  it("AbortSignal 中断时立即拒绝挂起审批", async () => {
    const queue = new ApprovalQueue();
    const controller = new AbortController();
    const pending = queue.request(sampleInput, { signal: controller.signal });
    await waitForPending(queue);
    controller.abort();
    const outcome = await pending;
    expect(outcome).toMatchObject({ decision: "deny", decidedBy: "timeout" });
  });

  it("rejectAll 清空全部挂起审批（急停场景）", async () => {
    const queue = new ApprovalQueue();
    const first = queue.request(sampleInput);
    const second = queue.request({ ...sampleInput, callId: "call-2" });
    for (let attempt = 0; attempt < 100 && queue.size < 2; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(queue.size).toBe(2);
    expect(queue.rejectAll("emergency_stop", "全局急停")).toBe(2);
    await expect(first).resolves.toMatchObject({ decision: "deny", decidedBy: "emergency_stop" });
    await expect(second).resolves.toMatchObject({ decision: "deny", decidedBy: "emergency_stop" });
    expect(queue.size).toBe(0);
  });

  it("触发 onPending / onResolved 回调", async () => {
    const onPending = vi.fn();
    const onResolved = vi.fn();
    const queue = new ApprovalQueue({ onPending, onResolved });
    const pending = queue.request(sampleInput);
    const id = await waitForPending(queue);
    queue.resolve(id, "approve_once");
    await pending;
    expect(onPending).toHaveBeenCalledTimes(1);
    expect(onResolved).toHaveBeenCalledTimes(1);
    expect(onResolved.mock.calls[0]?.[1]).toMatchObject({ decision: "approve_once" });
  });

  it("高危自动通过开启时高风险审批直接放行，不进挂起队列", async () => {
    const onPending = vi.fn();
    const onResolved = vi.fn();
    const queue = new ApprovalQueue({ onPending, onResolved });
    queue.setHighRiskBypass(true);
    expect(queue.isHighRiskBypassEnabled).toBe(true);
    const outcome = await queue.request({ ...sampleInput, riskLevel: "high" });
    expect(outcome).toMatchObject({ decision: "approve_once", decidedBy: "auto_bypass" });
    const critical = await queue.request({ ...sampleInput, riskLevel: "critical" });
    expect(critical).toMatchObject({ decision: "approve_once", decidedBy: "auto_bypass" });
    expect(queue.size).toBe(0);
    expect(onPending).not.toHaveBeenCalled();
    expect(onResolved).toHaveBeenCalledTimes(2);
    expect(onResolved.mock.calls[0]?.[1]).toMatchObject({ decidedBy: "auto_bypass" });
  });

  it("高危自动通过只影响 high 及以上风险，中风险仍正常挂起", async () => {
    const queue = new ApprovalQueue();
    queue.setHighRiskBypass(true);
    const pending = queue.request(sampleInput);
    const id = await waitForPending(queue);
    expect(queue.find(id)?.riskLevel).toBe("medium");
    queue.resolve(id, "deny");
    await expect(pending).resolves.toMatchObject({ decision: "deny" });
  });

  it("关闭高危自动通过后高风险审批恢复挂起", async () => {
    const queue = new ApprovalQueue();
    queue.setHighRiskBypass(true);
    queue.setHighRiskBypass(false);
    const pending = queue.request({ ...sampleInput, riskLevel: "high" });
    const id = await waitForPending(queue);
    queue.resolve(id, "approve_once");
    await expect(pending).resolves.toMatchObject({ decision: "approve_once", decidedBy: "user" });
  });
});
