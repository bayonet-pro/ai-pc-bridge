import type { AutomationAction, AutomationResponse } from "../automation/protocol.js";
import { TAKEOVER_TTL_MS } from "../automation/protocol.js";
import { WebFault } from "../shared/errors.js";
import type { ManagedTabInfo, TabLike, TabRegistry } from "./tabs.js";

export interface TakeoverNotification {
  type: "web_takeover";
  tabId: number;
  url?: string;
  action: "takeover" | "abort" | "resume";
}

export interface WebControllerOptions {
  tabs: TabRegistry;
  send: (tabId: number, action: AutomationAction, payload?: Record<string, unknown>) => Promise<unknown>;
  notify: (event: TakeoverNotification) => void;
  now?: () => number;
}

const SENSITIVE_LABELS: Record<string, string> = {
  payment: "支付/结算区域",
  password: "密码输入框",
  captcha: "验证码",
};

function asNumber(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw new WebFault("INVALID_ARGUMENT", `${label} 必须是正整数`);
  }
  return value;
}

function asCoordinate(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100_000) {
    throw new WebFault("INVALID_ARGUMENT", `${label} 必须是非负数字`);
  }
  return Math.trunc(value);
}

function asString(value: unknown, label: string, max = 4000): string {
  if (typeof value !== "string" || value === "" || value.length > max) {
    throw new WebFault("INVALID_ARGUMENT", `${label} 必须是非空字符串（≤${max} 字符）`);
  }
  return value;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function normalizeTags(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return [...new Set(value.filter((item): item is string => typeof item === "string" && item !== ""))];
}

function assertHttpUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new WebFault("INVALID_ARGUMENT", `URL 无效：${url}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new WebFault("INVALID_ARGUMENT", `仅支持 http/https 页面，收到 ${parsed.protocol}`);
  }
  return parsed.toString();
}

export class WebController {
  private readonly tabs: TabRegistry;
  private readonly send: WebControllerOptions["send"];
  private readonly notify: WebControllerOptions["notify"];
  private readonly now: () => number;
  private readonly takeover = new Map<number, { until: number; url?: string }>();

  constructor(options: WebControllerOptions) {
    this.tabs = options.tabs;
    this.send = options.send;
    this.notify = options.notify;
    this.now = options.now ?? (() => Date.now());
  }

  markTakeover(tabId: number, action: "takeover" | "abort" | "resume", url?: string): void {
    if (action === "resume") {
      this.takeover.delete(tabId);
    } else {
      this.takeover.set(tabId, { until: this.now() + TAKEOVER_TTL_MS, url });
    }
    this.notify({ type: "web_takeover", tabId, url, action });
  }

  forget(tabId: number): void {
    this.takeover.delete(tabId);
  }

  isTakenOver(tabId: number): boolean {
    const entry = this.takeover.get(tabId);
    if (entry === undefined) {
      return false;
    }
    if (this.now() > entry.until) {
      this.takeover.delete(tabId);
      return false;
    }
    return true;
  }

  async handle(method: string, params: unknown): Promise<unknown> {
    const input = asRecord(params);
    switch (method) {
      case "open_tab": {
        const url = assertHttpUrl(asString(input.url, "url", 2048));
        const active = input.active !== false;
        return this.tabs.openTab(url, active);
      }
      case "list_tabs": {
        const tabs: ManagedTabInfo[] = await this.tabs.list();
        return { tabs };
      }
      case "snapshot": {
        const tabId = asNumber(input.tabId, "tabId");
        await this.prepare(tabId);
        const maxElements = Math.min(Math.max(asNumber(input.maxElements ?? 80, "maxElements"), 1), 300);
        return this.call(tabId, "snapshot", { maxElements });
      }
      case "inspect": {
        const tabId = asNumber(input.tabId, "tabId");
        await this.prepare(tabId);
        return this.call(tabId, "inspect", {});
      }
      case "click": {
        return this.mutate("click", input, { handle: asString(input.handle, "handle", 8) });
      }
      case "click_at": {
        return this.mutate("click_at", input, {
          x: asCoordinate(input.x, "x"),
          y: asCoordinate(input.y, "y"),
        });
      }
      case "fill": {
        return this.mutate("fill", input, {
          handle: asString(input.handle, "handle", 8),
          text: typeof input.text === "string" ? input.text.slice(0, 8000) : "",
        });
      }
      case "select": {
        return this.mutate("select", input, {
          handle: asString(input.handle, "handle", 8),
          value: asString(input.value, "value", 500),
        });
      }
      case "scroll": {
        const tabId = asNumber(input.tabId, "tabId");
        await this.prepare(tabId);
        const direction =
          input.direction === "up" || input.direction === "top" || input.direction === "bottom"
            ? input.direction
            : "down";
        const amount = Math.min(Math.max(asNumber(input.amount ?? 1, "amount"), 1), 20);
        const handle = typeof input.handle === "string" ? input.handle : undefined;
        return this.call(tabId, "scroll", { direction, amount, handle });
      }
      case "upload": {
        return this.mutate("upload", input, {
          handle: asString(input.handle, "handle", 8),
          file: this.parseFile(input.file),
        });
      }
      case "screenshot": {
        const tabId = asNumber(input.tabId, "tabId");
        const tab = await this.prepare(tabId);
        const shot = await this.tabs.captureScreenshot(tabId);
        const info = asRecord(await this.call(tabId, "ping", {}));
        const viewport = asRecord(info.viewport);
        return {
          tabId,
          url: typeof tab.url === "string" ? tab.url : "",
          title: typeof tab.title === "string" ? tab.title : "",
          mimeType: shot.mimeType,
          base64: shot.base64,
          viewport: {
            width: typeof viewport.width === "number" ? viewport.width : 0,
            height: typeof viewport.height === "number" ? viewport.height : 0,
            dpr: typeof viewport.dpr === "number" ? viewport.dpr : 1,
          },
        };
      }
      default:
        throw new WebFault("UNKNOWN_TOOL", `未实现的网页方法：${method}`);
    }
  }

  private async mutate(
    action: "click" | "click_at" | "fill" | "select" | "upload",
    input: Record<string, unknown>,
    payload: Record<string, unknown>,
  ): Promise<unknown> {
    const tabId = asNumber(input.tabId, "tabId");
    await this.prepare(tabId);
    const allowSensitive = input.allowSensitive === true;
    const tags = await this.inspectTags(tabId);
    if (tags.length > 0 && !allowSensitive) {
      const labels = tags.map((tag) => SENSITIVE_LABELS[tag] ?? tag).join("、");
      throw new WebFault(
        "SENSITIVE_PAGE",
        `页面包含敏感特征（${labels}），未携带人工审批标记，扩展已强制拦截 ${action}`,
      );
    }
    return this.call(tabId, action, { ...payload, allowSensitive });
  }

  private async prepare(tabId: number): Promise<TabLike> {
    const tab = await this.tabs.assertManaged(tabId);
    if (this.isTakenOver(tabId)) {
      throw new WebFault(
        "TAKEN_OVER",
        `标签页 #${tabId} 已被用户接管（${tab.url ?? "当前页面"}），AI 操作已暂停；请在页面顶部状态条点击「恢复 AI」`,
      );
    }
    return tab;
  }

  private async inspectTags(tabId: number): Promise<string[]> {
    const data = await this.call(tabId, "inspect", {});
    const record = asRecord(data);
    return normalizeTags(record.sensitive);
  }

  private parseFile(value: unknown): { name: string; mimeType: string; size: number; base64: string } {
    const file = asRecord(value);
    const name = asString(file.name, "file.name", 255);
    const mimeType =
      typeof file.mimeType === "string" && file.mimeType !== ""
        ? file.mimeType.slice(0, 128)
        : "application/octet-stream";
    const size = asNumber(file.size, "file.size");
    if (size > 8 * 1024 * 1024) {
      throw new WebFault("LIMIT_EXCEEDED", `扩展侧单文件上限 8MB，收到 ${size} 字节`);
    }
    const base64 = asString(file.base64, "file.base64", 12 * 1024 * 1024);
    return { name, mimeType, size, base64 };
  }

  private async call(
    tabId: number,
    action: AutomationAction,
    payload: Record<string, unknown>,
  ): Promise<unknown> {
    let raw: unknown;
    try {
      raw = await this.send(tabId, action, payload);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new WebFault("WEB_PAGE_ERROR", `页面无法接收自动化指令：${message}`);
    }
    const response = raw as AutomationResponse | undefined;
    if (typeof response !== "object" || response === null) {
      throw new WebFault("WEB_PAGE_ERROR", "页面没有响应自动化指令（脚本可能未注入）");
    }
    if (response.ok !== true) {
      const code = response.error?.code ?? "WEB_PAGE_ERROR";
      throw new WebFault(code, response.error?.message ?? "页面执行失败");
    }
    return response.data;
  }
}
