import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { describe, expect, it, vi } from "vitest";
import type { AuditLogger } from "../audit/logger.js";
import { ApprovalQueue } from "../policy/approval-queue.js";
import { EmergencyController } from "../policy/emergency.js";
import { PolicyEngine } from "../policy/engine.js";
import { createToolContext, executeTool } from "./index.js";
import type { DesktopBridge, ToolContext, ToolEnforcement } from "./types.js";

interface FakeWindow {
  hwnd: number;
  title: string;
  className: string;
  processId: number;
  processName: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface FakeControl {
  handle: string;
  name: string;
  automationId: string;
  className: string;
  controlType: string;
  patterns: string[];
  enabled: boolean;
  offscreen: boolean;
  rect: { x: number; y: number; width: number; height: number };
  value?: string;
}

const defaultWindow: FakeWindow = {
  hwnd: 4321,
  title: "无标题 - 记事本",
  className: "Notepad",
  processId: 99,
  processName: "notepad.exe",
  x: 10,
  y: 20,
  width: 800,
  height: 600,
};

const defaultControl: FakeControl = {
  handle: "c2",
  name: "文本编辑器",
  automationId: "edit",
  className: "Edit",
  controlType: "EditControl",
  patterns: ["Value"],
  enabled: true,
  offscreen: false,
  rect: { x: 0, y: 40, width: 800, height: 500 },
  value: "",
};

class FakeDesktop implements DesktopBridge {
  readonly calls: Array<{ method: string; params?: Record<string, unknown> }> = [];
  window: FakeWindow;
  control: FakeControl;

  constructor(options: { window?: Partial<FakeWindow>; control?: Partial<FakeControl> } = {}) {
    this.window = { ...defaultWindow, ...options.window };
    this.control = { ...defaultControl, ...options.control };
  }

  async call<T>(
    method: string,
    params?: Record<string, unknown>,
    _options?: { timeoutMs?: number },
  ): Promise<T> {
    this.calls.push({ method, params });
    switch (method) {
      case "describe_control":
        return { window: this.window, control: this.control } as T;
      case "describe_window":
        return this.window as T;
      case "list_windows":
        return { windows: [this.window] } as T;
      case "inspect_controls":
        return { window: this.window, controls: [this.control], count: 1, truncated: false } as T;
      case "invoke_control":
        return {
          window: this.window,
          control: { ...this.control, value: params?.value ?? this.control.value },
          action: params?.action ?? "invoke",
          usedRealMouse: false,
        } as T;
      case "click_at":
        return {
          window: this.window,
          x: params?.x ?? 0,
          y: params?.y ?? 0,
          screenX: 0,
          screenY: 0,
          usedRealMouse: true,
        } as T;
      case "screenshot": {
        const output = String(params?.path ?? "");
        await writeFile(output, "fake-png", "utf8");
        return {
          window: this.window,
          path: output,
          bytes: 8,
          width: 320,
          height: 240,
          usedRealMouse: false,
        } as T;
      }
      default:
        return {} as T;
    }
  }
}

interface Harness {
  ctx: ToolContext;
  approvals: ApprovalQueue;
  emergency: EmergencyController;
  policy: PolicyEngine;
  auditLog: ReturnType<typeof vi.fn>;
}

function createHarness(
  mode: "readonly" | "assist" | "auto",
  desktop: FakeDesktop,
): Harness {
  const policy = new PolicyEngine({ mode });
  const approvals = new ApprovalQueue();
  const emergency = new EmergencyController({ approvals });
  const auditLog = vi.fn(async () => undefined);
  const audit = { log: auditLog } as unknown as AuditLogger;
  const enforcement: ToolEnforcement = {
    policy,
    approvals,
    emergency,
    audit,
    callId: "call-desktop-test",
  };
  const ctx = createToolContext([tmpdir()], {
    enforcement,
    desktop: desktop as unknown as DesktopBridge,
  });
  return { ctx, approvals, emergency, policy, auditLog };
}

async function waitForPending(approvals: ApprovalQueue): Promise<string> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const [request] = approvals.pending();
    if (request) {
      return request.id;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("审批请求未进入挂起队列");
}

describe("desktop_* 工具", () => {
  it("desktop_list_windows 过滤进程名并返回窗口坐标", async () => {
    const desktop = new FakeDesktop();
    const { ctx } = createHarness("assist", desktop);
    const result = await executeTool("desktop_list_windows", { processName: "note" }, ctx);
    expect(desktop.calls[0]?.method).toBe("list_windows");
    expect(result.data).toMatchObject({
      windows: [{ hwnd: 4321, processName: "notepad.exe", width: 800 }],
    });
  });

  it("desktop_inspect_controls 返回 c1/c2 句柄", async () => {
    const desktop = new FakeDesktop();
    const { ctx } = createHarness("assist", desktop);
    const result = await executeTool("desktop_inspect_controls", { hwnd: 4321 }, ctx);
    expect(desktop.calls[0]?.params).toMatchObject({ hwnd: 4321, maxDepth: 4, maxNodes: 120 });
    expect(result.summary).toContain("c1…c2");
  });

  it("desktop_screenshot 返回 PNG 产物与图片载荷", async () => {
    const desktop = new FakeDesktop();
    const { ctx } = createHarness("assist", desktop);
    const result = await executeTool("desktop_screenshot", { hwnd: 4321 }, ctx);
    expect(result.artifacts).toHaveLength(1);
    expect(result.artifacts?.[0]).toMatchObject({ mimeType: "image/png", bytes: 8 });
    expect(result.artifacts?.[0]?.path).toMatch(/window-4321-\d+\.png$/);
    const expected = Buffer.from("fake-png", "utf8").toString("base64");
    expect(result.data).toMatchObject({
      image: { mimeType: "image/png", base64: expected, sizeBytes: 8 },
    });
    expect(result.images).toHaveLength(1);
    expect(result.images?.[0]).toMatchObject({ fileName: expect.stringMatching(/window-4321-\d+\.png$/) });
    expect(result.summary).not.toContain(expected);
  });

  it("desktop_screenshot 拒绝浏览器窗口并指向 web_screenshot", async () => {
    const desktop = new FakeDesktop({
      window: { processName: "chrome.exe", title: "环境说明确认 - DeepSeek - Google Chrome" },
    });
    const { ctx } = createHarness("assist", desktop);
    await expect(executeTool("desktop_screenshot", { hwnd: 4321 }, ctx)).rejects.toMatchObject({
      code: "BROWSER_WINDOW",
      message: expect.stringContaining("web_screenshot"),
    });
    expect(desktop.calls.some((call) => call.method === "screenshot")).toBe(false);
  });

  it("desktop_click_at 拒绝浏览器窗口，不触发审批", async () => {
    const desktop = new FakeDesktop({
      window: { processName: "msedge.exe", title: "AI 格子 - 生火间" },
    });
    const { ctx, approvals } = createHarness("auto", desktop);
    await expect(
      executeTool("desktop_click_at", { hwnd: 4321, x: 100, y: 20 }, ctx),
    ).rejects.toMatchObject({
      code: "BROWSER_WINDOW",
      message: expect.stringContaining("web_click_at"),
    });
    expect(approvals.pending()).toHaveLength(0);
    expect(desktop.calls.some((call) => call.method === "click_at")).toBe(false);
  });

  it("desktop_invoke_control 普通控件直接走 UIA，不移动鼠标", async () => {
    const desktop = new FakeDesktop();
    const { ctx, approvals } = createHarness("assist", desktop);
    const result = await executeTool(
      "desktop_invoke_control",
      { hwnd: 4321, handle: "c2", action: "set_value", value: "hello" },
      ctx,
    );
    expect(approvals.size).toBe(0);
    expect(result.data).toMatchObject({ usedRealMouse: false, redLine: false });
    expect(desktop.calls.some((call) => call.method === "invoke_control")).toBe(true);
  });

  it("聊天软件「发送」控件在 assist 档强制审批，拒绝后不执行", async () => {
    const desktop = new FakeDesktop({
      window: { title: "微信", processName: "WeChat.exe" },
      control: { name: "发送", automationId: "sendButton", patterns: ["Invoke"] },
    });
    const { ctx, approvals } = createHarness("assist", desktop);
    const pending = executeTool("desktop_invoke_control", { hwnd: 4321, handle: "c2" }, ctx);
    const id = await waitForPending(approvals);
    expect(approvals.find(id)).toMatchObject({
      actionType: "external.message",
      riskLevel: "high",
      tool: "desktop_invoke_control",
    });
    approvals.resolve(id, "deny");
    await expect(pending).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(desktop.calls.some((call) => call.method === "invoke_control")).toBe(false);
  });

  it("聊天软件发送控件审批通过后执行 UIA Invoke", async () => {
    const desktop = new FakeDesktop({
      window: { title: "钉钉", processName: "DingTalk.exe" },
      control: { name: "发送", automationId: "sendButton", patterns: ["Invoke"] },
    });
    const { ctx, approvals } = createHarness("assist", desktop);
    const pending = executeTool("desktop_invoke_control", { hwnd: 4321, handle: "c2" }, ctx);
    const id = await waitForPending(approvals);
    approvals.resolve(id, "approve_once");
    const result = await pending;
    expect(result.data).toMatchObject({ redLine: true, usedRealMouse: false });
    expect(desktop.calls.some((call) => call.method === "invoke_control")).toBe(true);
  });

  it("desktop_click_at 在 assist 档弹出 3 秒审批，拒绝后不移动鼠标", async () => {
    const desktop = new FakeDesktop();
    const { ctx, approvals } = createHarness("assist", desktop);
    const pending = executeTool("desktop_click_at", { hwnd: 4321, x: 12, y: 34 }, ctx);
    const id = await waitForPending(approvals);
    const request = approvals.find(id);
    expect(request).toMatchObject({ actionType: "desktop.input", countdownSeconds: 3 });
    expect(request?.autoApproveOnTimeout).toBeUndefined();
    approvals.resolve(id, "deny");
    await expect(pending).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(desktop.calls.some((call) => call.method === "click_at")).toBe(false);
  });

  it(
    "desktop_click_at 在 auto 档 3 秒内未拒绝则自动执行",
    async () => {
      const desktop = new FakeDesktop();
      const { ctx, approvals } = createHarness("auto", desktop);
      const pending = executeTool("desktop_click_at", { hwnd: 4321, x: 12, y: 34 }, ctx);
      const id = await waitForPending(approvals);
      expect(approvals.find(id)?.autoApproveOnTimeout).toBe(true);
      const result = await pending;
      expect(result.data).toMatchObject({ usedRealMouse: true, autoApproved: true });
      expect(desktop.calls.some((call) => call.method === "click_at")).toBe(true);
    },
    10_000,
  );

  it("急停状态下 desktop_click_at 直接拒绝", async () => {
    const desktop = new FakeDesktop();
    const { ctx, approvals, emergency } = createHarness("auto", desktop);
    emergency.trigger("测试急停");
    await expect(
      executeTool("desktop_click_at", { hwnd: 4321, x: 1, y: 2 }, ctx),
    ).rejects.toMatchObject({ code: "EMERGENCY_STOP" });
    expect(approvals.size).toBe(0);
    expect(desktop.calls.some((call) => call.method === "click_at")).toBe(false);
  });
});
