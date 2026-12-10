import { describe, expect, it } from "vitest";
import type { ApprovalView, GatewayEventPayload } from "../shared/ipc.js";
import { DesktopStore, MAX_STEPS, remainingSeconds } from "./state.js";

const hotkey = { accelerator: "CommandOrControl+Shift+X", registered: true };

const approval = (id: string, createdAt = "2026-01-01T00:00:00.000Z"): ApprovalView => ({
  id,
  callId: `call-${id}`,
  tool: "shell_run",
  actionType: "shell.command",
  summary: "执行终端命令",
  impact: { scope: "command", targets: ["Remove-Item -Recurse"] },
  riskLevel: "high",
  countdownSeconds: 60,
  createdAt,
});

const createStore = (): DesktopStore =>
  new DesktopStore({ mode: "assist", whitelist: ["D:\\work"], hotkey });

describe("DesktopStore", () => {
  it("审批事件维护挂起列表并在解决后移除", () => {
    const store = createStore();
    store.applyEvent({ type: "approval_pending", approval: approval("a1") });
    store.applyEvent({ type: "approval_pending", approval: approval("a2") });
    expect(store.snapshot().pendingApprovals.map((item) => item.id)).toEqual(["a1", "a2"]);

    store.applyEvent({
      type: "approval_resolved",
      approvalId: "a1",
      callId: "call-a1",
      tool: "shell_run",
      decision: "deny",
      decidedBy: "user",
    });
    expect(store.snapshot().pendingApprovals.map((item) => item.id)).toEqual(["a2"]);
  });

  it("急停事件清空挂起审批并记录触发时间", () => {
    const store = createStore();
    store.applyEvent({ type: "approval_pending", approval: approval("a1") });
    store.applyEvent({
      type: "emergency_state_changed",
      triggered: true,
      reason: "快捷键",
      at: "2026-01-01T00:00:10.000Z",
    });
    const snapshot = store.snapshot();
    expect(snapshot.pendingApprovals).toHaveLength(0);
    expect(snapshot.emergency).toEqual({ triggered: true, since: "2026-01-01T00:00:10.000Z" });

    store.applyEvent({ type: "emergency_state_changed", triggered: false, at: "2026-01-01T00:00:20.000Z" });
    expect(store.snapshot().emergency.triggered).toBe(false);
  });

  it("任务步骤按顺序进入时间轴并限制长度", () => {
    const store = createStore();
    for (let index = 0; index < MAX_STEPS + 10; index += 1) {
      store.applyEvent({
        type: "task_step_update",
        taskId: "task-1",
        stepId: `s${index}`,
        tool: "fs_read_text",
        status: "running",
      });
    }
    const steps = store.snapshot().steps;
    expect(steps).toHaveLength(MAX_STEPS);
    expect(steps[0]?.stepId).toBe("s10");
    expect(steps.at(-1)?.stepId).toBe(`s${MAX_STEPS + 9}`);
  });

  it("权限、白名单与扩展在线状态随事件更新", () => {
    const store = createStore();
    store.applyEvent({ type: "permission_changed", mode: "readonly", updatedAt: "2026-01-01T00:00:00.000Z" });
    store.applyEvent({ type: "whitelist_changed", paths: ["D:\\work", "D:\\docs"] });
    store.applyEvent({
      type: "client_status",
      clientId: "client-1",
      role: "extension",
      connected: true,
      online: { desktop: 1, extension: 1 },
    });
    const snapshot = store.snapshot();
    expect(snapshot.mode).toBe("readonly");
    expect(snapshot.whitelist).toEqual(["D:\\work", "D:\\docs"]);
    expect(snapshot.extensionOnline).toBe(true);
    expect(snapshot.desktopClients).toBe(1);
  });

  it("快照为副本，外部修改不影响内部状态", () => {
    const store = createStore();
    const snapshot = store.snapshot();
    snapshot.whitelist.push("D:\\evil");
    expect(store.snapshot().whitelist).toEqual(["D:\\work"]);
  });

  it("开机启动与高危自动通过默认关闭，可初始化并更新", () => {
    const store = createStore();
    expect(store.snapshot().autoLaunch).toBe(false);
    expect(store.snapshot().autoApproveHighRisk).toBe(false);

    const enabled = new DesktopStore({
      mode: "assist",
      whitelist: ["D:\\work"],
      hotkey,
      autoLaunch: true,
      autoApproveHighRisk: true,
    });
    expect(enabled.snapshot().autoLaunch).toBe(true);
    expect(enabled.snapshot().autoApproveHighRisk).toBe(true);

    enabled.patch({ autoApproveHighRisk: false });
    expect(enabled.snapshot().autoApproveHighRisk).toBe(false);
  });

  it("倒计时按创建时间与时长计算", () => {
    const item = approval("a1", "2026-01-01T00:00:00.000Z");
    expect(remainingSeconds(item, Date.parse("2026-01-01T00:00:10.000Z"))).toBe(50);
    expect(remainingSeconds(item, Date.parse("2026-01-01T00:02:00.000Z"))).toBe(0);
  });

  it("审计记录写入后按上限裁剪", () => {
    const store = createStore();
    const entries = Array.from({ length: 150 }, (_unused, index) => ({
      ts: `2026-01-01T00:00:${String(index % 60).padStart(2, "0")}.000Z`,
      type: "result",
      tool: "fs_read_text",
      ok: true,
    }));
    store.setAudit(entries);
    expect(store.snapshot().audit).toHaveLength(100);
  });

  it("未知事件类型被忽略", () => {
    const store = createStore();
    const before = store.snapshot();
    store.applyEvent({ type: "unknown" } as unknown as GatewayEventPayload);
    expect(store.snapshot()).toEqual(before);
  });
});
