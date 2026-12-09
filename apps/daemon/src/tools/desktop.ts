import { randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { BridgeError } from "../errors.js";
import { tr } from "../i18n.js";
import { isExternalSendTarget } from "../desktop/send-detect.js";
import { enforceToolPolicy } from "./policy-gate.js";
import type { ToolContext, ToolSuccess } from "./types.js";

const Hwnd = z.number().int().positive().max(4_294_967_295);
const Handle = z.string().regex(/^c\d{1,4}$/i, "句柄形如 c1");

export const DesktopListWindowsArgs = z.object({
  processName: z.string().trim().max(200).optional(),
});

export const DesktopInspectControlsArgs = z.object({
  hwnd: Hwnd,
  maxDepth: z.number().int().min(1).max(8).default(4),
  maxNodes: z.number().int().min(1).max(400).default(120),
});

export const DesktopInvokeControlArgs = z.object({
  hwnd: Hwnd,
  handle: Handle,
  action: z.enum(["invoke", "set_value", "toggle"]).default("invoke"),
  value: z.string().max(8_000).optional(),
});

export const DesktopScreenshotArgs = z.object({
  hwnd: Hwnd,
  maxWidth: z.number().int().min(200).max(1_920).default(1_024),
});

export const DesktopClickAtArgs = z.object({
  hwnd: Hwnd,
  x: z.number().int().min(0).max(100_000),
  y: z.number().int().min(0).max(100_000),
});

export type DesktopListWindowsArgsType = z.infer<typeof DesktopListWindowsArgs>;
export type DesktopInspectControlsArgsType = z.infer<typeof DesktopInspectControlsArgs>;
export type DesktopInvokeControlArgsType = z.infer<typeof DesktopInvokeControlArgs>;
export type DesktopScreenshotArgsType = z.infer<typeof DesktopScreenshotArgs>;
export type DesktopClickAtArgsType = z.infer<typeof DesktopClickAtArgs>;

interface WindowInfo {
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

interface WindowListResult {
  windows: WindowInfo[];
}

interface ControlInfo {
  handle: string;
  name: string;
  automationId: string;
  className: string;
  controlType: string;
  patterns: string[];
  enabled: boolean | null;
  offscreen: boolean | null;
  rect: { x: number; y: number; width: number; height: number } | null;
  value?: string;
}

interface InspectResult {
  window: WindowInfo;
  controls: ControlInfo[];
  count: number;
  truncated: boolean;
}

interface DescribeControlResult {
  window: WindowInfo;
  control: ControlInfo;
}

interface InvokeResult {
  window: WindowInfo;
  control: ControlInfo;
  action: string;
  usedRealMouse: false;
}

interface ScreenshotResult {
  window: WindowInfo;
  path: string;
  bytes: number;
  width: number;
  height: number;
  usedRealMouse: false;
}

interface ClickResult {
  window: WindowInfo;
  x: number;
  y: number;
  screenX: number;
  screenY: number;
  usedRealMouse: true;
}

const ACTION_TEXT: Record<DesktopInvokeControlArgsType["action"], string> = {
  invoke: "Invoke",
  set_value: "SetValue",
  toggle: "Toggle",
};

const BROWSER_PROCESS =
  /^(chrome|msedge|firefox|brave|opera|vivaldi|chromium|360se|360chrome|qqbrowser|sogouexplorer|arc|yandex|iexplore)(\.exe)?$/i;

function isBrowserProcess(name: string | undefined): boolean {
  return name !== undefined && BROWSER_PROCESS.test(name.trim());
}

async function browserTabHint(ctx: ToolContext): Promise<string> {
  const bridge = ctx.extension;
  if (bridge === undefined) {
    return "";
  }
  try {
    const data = (await bridge.call("web.list_tabs", {}, { timeoutMs: 3_000 })) as {
      tabs?: Array<{ tabId?: number; title?: string; url?: string }>;
    };
    const tabs = Array.isArray(data?.tabs) ? data.tabs.slice(0, 5) : [];
    if (tabs.length === 0) {
      return "";
    }
    const shown = tabs
      .map((tab) => `#${tab.tabId ?? "?"} ${clip(tab.title ?? "", 30)} ${tab.url ?? ""}`)
      .join("；");
    return tr(`当前「AI 格子」标签：${shown}。`, `Current AI slots tabs: ${shown}.`);
  } catch {
    return "";
  }
}

async function assertNotBrowserWindow(
  tool: "desktop_screenshot" | "desktop_click_at",
  window: WindowInfo | undefined,
  ctx: ToolContext,
): Promise<void> {
  if (!isBrowserProcess(window?.processName)) {
    return;
  }
  const webTool = tool === "desktop_screenshot" ? "web_screenshot" : "web_click_at";
  const hint = await browserTabHint(ctx);
  throw new BridgeError(
    "BROWSER_WINDOW",
    tr(
      `目标「${clip(window?.title ?? "", 40)}」是浏览器窗口（${window?.processName ?? "浏览器"}）。` +
        `浏览器里的网页必须用 ${webTool}：先 web_screenshot 看画面，再用 web_click_at 按坐标点击；${tool} 只能用于桌面应用窗口。${hint}`,
      `The target "${clip(window?.title ?? "", 40)}" is a browser window (${window?.processName ?? "browser"}). ` +
        `Use ${webTool} for web pages: capture with web_screenshot, then click by coordinates with web_click_at; ${tool} is only for desktop app windows. ${hint}`,
    ),
  );
}

async function callDesktop<T>(
  ctx: ToolContext,
  method: string,
  params: Record<string, unknown>,
  timeoutMs = 30_000,
): Promise<T> {
  const bridge = ctx.desktop;
  if (bridge === undefined) {
    throw new BridgeError(
      "SIDECAR_UNAVAILABLE",
      "桌面侧车未接入：desktop_* 工具需要经由本地网关或 MCP 调用",
    );
  }
  try {
    return await bridge.call<T>(method, params, { timeoutMs });
  } catch (error) {
    if (error instanceof BridgeError) {
      throw error;
    }
    throw new BridgeError(
      "IO_ERROR",
      `桌面操作失败（${method}）：${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function clip(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}…`;
}

export async function desktopListWindows(
  args: DesktopListWindowsArgsType,
  ctx: ToolContext,
): Promise<ToolSuccess> {
  const data = await callDesktop<WindowListResult>(ctx, "list_windows", {}, 30_000);
  const all = Array.isArray(data?.windows) ? data.windows : [];
  const keyword = args.processName?.toLowerCase();
  const filtered =
    keyword === undefined || keyword === ""
      ? all
      : all.filter((item) => (item.processName ?? "").toLowerCase().includes(keyword));
  const windows = filtered.map((item) => ({ ...item, browser: isBrowserProcess(item.processName) }));
  return {
    ok: true,
    summary:
      keyword === undefined || keyword === ""
        ? tr(`检测到 ${windows.length} 个可见桌面窗口`, `Detected ${windows.length} visible desktop window(s)`)
        : tr(
            `检测到 ${windows.length} 个进程名包含「${args.processName}」的可见窗口`,
            `Detected ${windows.length} visible window(s) whose process name contains "${args.processName}"`,
          ),
    data: { windows },
  };
}

export async function desktopInspectControls(
  args: DesktopInspectControlsArgsType,
  ctx: ToolContext,
): Promise<ToolSuccess> {
  const data = await callDesktop<InspectResult>(
    ctx,
    "inspect_controls",
    { hwnd: args.hwnd, maxDepth: args.maxDepth, maxNodes: args.maxNodes },
    45_000,
  );
  const controls = Array.isArray(data?.controls) ? data.controls : [];
  const last = controls.length > 0 ? controls[controls.length - 1]?.handle : undefined;
  return {
    ok: true,
    summary: tr(
      `窗口「${clip(data?.window?.title ?? "", 60)}」共 ${controls.length} 个 UIA 控件（句柄 c1…${
        last ?? "c0"
      }）${data?.truncated === true ? "，已达到节点上限被截断" : ""}`,
      `Window "${clip(data?.window?.title ?? "", 60)}" has ${controls.length} UIA control(s) (handles c1…${
        last ?? "c0"
      })${data?.truncated === true ? ", truncated at node limit" : ""}`,
    ),
    data: {
      window: data?.window,
      controls,
      count: controls.length,
      truncated: data?.truncated === true,
    },
    truncated: data?.truncated === true,
  };
}

export async function desktopInvokeControl(
  args: DesktopInvokeControlArgsType,
  ctx: ToolContext,
): Promise<ToolSuccess> {
  const handle = args.handle.toLowerCase();
  const described = await callDesktop<DescribeControlResult>(
    ctx,
    "describe_control",
    { hwnd: args.hwnd, handle },
    20_000,
  );
  const window = described?.window;
  const control = described?.control;
  const redLine = isExternalSendTarget({
    controlName: control?.name,
    automationId: control?.automationId,
    processName: window?.processName,
    windowTitle: window?.title,
  });

  if (redLine) {
    const enforcement = ctx.enforcement;
    if (enforcement === undefined) {
      throw new BridgeError(
        "PERMISSION_DENIED",
        tr(
          "检测到聊天/办公软件中的「发送」类控件（external_send 红线），缺少审批通道，已强制拦截",
          "Detected a Send-type control in a chat/office app (external_send red line); no approval channel available, blocked",
        ),
      );
    }
    await enforceToolPolicy(
      "desktop_invoke_control",
      {
        name: "desktop_invoke_control",
        riskLevel: "high",
        readOnly: false,
        actionType: "external.message",
      },
      { hwnd: args.hwnd, handle, action: args.action, valueLength: args.value?.length ?? 0 },
      ctx,
      enforcement,
      { tags: ["external_send"], actionType: "external.message", riskLevel: "high" },
    );
  }

  if (ctx.enforcement?.emergency?.isTriggered) {
    throw new BridgeError(
      "EMERGENCY_STOP",
      tr("全局急停已触发，取消桌面控件操作", "Emergency stop is active; desktop control operation cancelled"),
    );
  }

  const result = await callDesktop<InvokeResult>(
    ctx,
    "invoke_control",
    {
      hwnd: args.hwnd,
      handle,
      action: args.action,
      ...(args.value !== undefined ? { value: args.value } : {}),
    },
    45_000,
  );
  const controlName = result?.control?.name ?? control?.name ?? "";
  return {
    ok: true,
    summary: tr(
      `已在「${clip(result?.window?.title ?? "", 60)}」通过 UIA ${ACTION_TEXT[args.action]} 控件 ${handle}${
        controlName === "" ? "" : `（${clip(controlName, 40)}）`
      }${redLine ? "，发送红线已人工审批" : ""}；未移动鼠标（usedRealMouse: false）`,
      `Invoked control ${handle}${controlName === "" ? "" : ` (${clip(controlName, 40)})`} via UIA ${ACTION_TEXT[args.action]} in "${clip(result?.window?.title ?? "", 60)}"${
        redLine ? "; external-send red line approved" : ""
      }; real mouse not moved (usedRealMouse: false)`,
    ),
    data: {
      window: result?.window ?? window,
      control: result?.control ?? control,
      action: args.action,
      usedRealMouse: false,
      redLine,
    },
  };
}

export async function desktopScreenshot(
  args: DesktopScreenshotArgsType,
  ctx: ToolContext,
): Promise<ToolSuccess> {
  const described = await callDesktop<WindowInfo>(ctx, "describe_window", { hwnd: args.hwnd }, 15_000);
  await assertNotBrowserWindow("desktop_screenshot", described, ctx);
  const outputDir = path.join(tmpdir(), "ai-pc-bridge-desktop");
  await mkdir(outputDir, { recursive: true });
  const outputPath = path.join(outputDir, `window-${args.hwnd}-${Date.now()}.png`);
  const result = await callDesktop<ScreenshotResult>(
    ctx,
    "screenshot",
    { hwnd: args.hwnd, maxWidth: args.maxWidth, path: outputPath },
    45_000,
  );
  const imagePath = result?.path ?? outputPath;
  const raw = await readFile(imagePath).catch(() => null);
  const image =
    raw !== null && raw.length > 0
      ? {
          fileName: path.basename(imagePath),
          mimeType: "image/png",
          base64: raw.toString("base64"),
          sizeBytes: raw.length,
        }
      : null;
  return {
    ok: true,
    summary: tr(
      `已截取窗口「${clip(result?.window?.title ?? "", 60)}」（${result?.width ?? 0}x${result?.height ?? 0}）`,
      `Captured window "${clip(result?.window?.title ?? "", 60)}" (${result?.width ?? 0}x${result?.height ?? 0})`,
    ),
    data: {
      window: result?.window,
      width: result?.width,
      height: result?.height,
      usedRealMouse: false,
      image,
    },
    images: image === null ? undefined : [image],
    artifacts: [
      { path: imagePath, bytes: result?.bytes ?? raw?.length, mimeType: "image/png" },
    ],
  };
}

export async function desktopClickAt(
  args: DesktopClickAtArgsType,
  ctx: ToolContext,
): Promise<ToolSuccess> {
  const enforcement = ctx.enforcement;
  if (enforcement === undefined) {
    throw new BridgeError(
      "PERMISSION_DENIED",
      tr("desktop_click_at 需要审批通道，当前上下文不可用", "desktop_click_at requires an approval channel; not available in this context"),
    );
  }
  const window = await callDesktop<WindowInfo>(
    ctx,
    "describe_window",
    { hwnd: args.hwnd },
    15_000,
  );
  await assertNotBrowserWindow("desktop_click_at", window, ctx);
  const auto = enforcement.policy.mode === "auto";
  const outcome = await enforcement.approvals.request(
    {
      callId: enforcement.callId ?? `call-${randomUUID().slice(0, 8)}`,
      stepId: enforcement.stepId,
      tool: "desktop_click_at",
      actionType: "desktop.input",
      summary: tr(
        `对「${clip(window?.title ?? `窗口 #${args.hwnd}`, 60)}」执行真实鼠标点击 (${args.x}, ${args.y})`,
        `Perform a real mouse click at (${args.x}, ${args.y}) on "${clip(window?.title ?? `window #${args.hwnd}`, 60)}"`,
      ),
      impact: {
        scope: "desktop_app",
        targets: [
          `${window?.processName ?? tr("未知进程", "Unknown process")} · ${window?.title ?? `#${args.hwnd}`}`,
        ],
        detail: auto
          ? tr(
              "真鼠标兜底操作：3 秒倒计时内未拒绝将自动执行；可随时点「现在不行」或触发急停",
              "Real-mouse fallback: runs automatically after the 3-second countdown unless denied; use “Not now” or emergency stop at any time",
            )
          : tr(
              "真鼠标兜底操作：需要人工允许后才会移动鼠标点击",
              "Real-mouse fallback: the mouse is only moved after manual approval",
            ),
      },
      riskLevel: "high",
      countdownSeconds: 3,
    },
    { signal: ctx.signal, autoApproveOnTimeout: auto },
  );
  await enforcement.audit?.log({
    callId: enforcement.callId,
    stepId: enforcement.stepId,
    tool: "desktop_click_at",
    type: "approval_decision",
    mode: enforcement.policy.mode,
    action: outcome.decision,
    riskLevel: "high",
    summary: `审批结果 ${outcome.decision}（${outcome.decidedBy}）：真实鼠标点击「${window?.title ?? args.hwnd}」`,
    detail: { approvalId: outcome.approvalId, reason: outcome.reason },
  });

  if (outcome.decision === "deny") {
    const reason =
      outcome.decidedBy === "emergency_stop"
        ? "全局急停，真实鼠标操作已取消"
        : outcome.decidedBy === "timeout"
          ? "3 秒倒计时结束仍无响应，已取消真实鼠标操作"
          : "用户拒绝真实鼠标操作";
    throw new BridgeError(
      outcome.decidedBy === "emergency_stop" ? "EMERGENCY_STOP" : "PERMISSION_DENIED",
      reason,
    );
  }
  if (outcome.decision === "takeover") {
    throw new BridgeError("TAKEN_OVER", "用户已选择人工接管，真实鼠标操作已取消");
  }
  if (enforcement.emergency?.isTriggered) {
    throw new BridgeError("EMERGENCY_STOP", "全局急停已触发，取消真实鼠标操作");
  }

  const result = await callDesktop<ClickResult>(
    ctx,
    "click_at",
    { hwnd: args.hwnd, x: args.x, y: args.y },
    45_000,
  );
  return {
    ok: true,
    summary: `已在「${clip(result?.window?.title ?? "", 60)}」真实鼠标点击 (${args.x}, ${args.y})（usedRealMouse: true${
      auto ? "，3 秒倒计时内未拒绝" : ""
    }）`,
    data: {
      window: result?.window ?? window,
      x: args.x,
      y: args.y,
      screenX: result?.screenX,
      screenY: result?.screenY,
      usedRealMouse: true,
      autoApproved: auto && outcome.decidedBy === "timeout",
    },
  };
}
