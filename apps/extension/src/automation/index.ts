import { WebFault } from "../shared/errors.js";
import {
  clickAt,
  clickElement,
  fillElement,
  scrollPage,
  selectElement,
  uploadElement,
} from "./actions.js";
import { createBar } from "./bar.js";
import {
  AUTOMATION_EVENT,
  AUTOMATION_MESSAGE,
} from "./protocol.js";
import type {
  AutomationEventName,
  AutomationFilePayload,
  AutomationRequest,
  AutomationResponse,
} from "./protocol.js";
import { detectSensitive } from "./sensitive.js";
import { buildSnapshot } from "./snapshot.js";

declare global {
  interface Window {
    __pcBridgeAutomation?: boolean;
  }
}

let handles = new Map<string, Element>();
let takenOver = false;
// 「终止」是显式叫停：不会被新一轮指令自动恢复，只能手动点「恢复 AI」
let aborted = false;
// 「暂停」同样是显式叫停：只能手动点「继续」，避免 AI 下一轮悄悄接着干
let paused = false;
let busy = 0;

function sendEvent(event: AutomationEventName): void {
  try {
    void chrome.runtime
      .sendMessage({ type: AUTOMATION_EVENT, event, url: location.href })
      .catch(() => undefined);
  } catch {
    // 扩展上下文失效（如扩展被重载）时忽略
  }
}

function ok(data: unknown): AutomationResponse {
  return { ok: true, data };
}

function fail(code: string, message: string): never {
  throw new WebFault(code, message);
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function install(): void {
  const bar = createBar({
    onTakeover: () => {
      takenOver = true;
      aborted = false;
      bar.setTakenOver(true);
      sendEvent("takeover");
    },
    onAbort: () => {
      takenOver = true;
      aborted = true;
      bar.setTakenOver(true);
      sendEvent("abort");
    },
    onPause: () => {
      takenOver = true;
      paused = true;
      bar.setTakenOver(true);
      bar.setPaused(true);
      sendEvent("pause");
    },
    onContinue: () => {
      takenOver = false;
      aborted = false;
      paused = false;
      bar.setPaused(false);
      bar.setTakenOver(false);
      sendEvent("resume");
    },
    onResume: () => {
      takenOver = false;
      aborted = false;
      paused = false;
      bar.setPaused(false);
      bar.setTakenOver(false);
      sendEvent("resume");
    },
  });

  function onUserEvent(event: Event): void {
    if (event.isTrusted !== true || takenOver) {
      return;
    }
    const path = typeof event.composedPath === "function" ? event.composedPath() : [];
    if (bar.ownsEventPath(path)) {
      return;
    }
    takenOver = true;
    aborted = false;
    bar.setTakenOver(true);
    sendEvent("takeover");
  }

  window.addEventListener("pointerdown", onUserEvent, true);
  window.addEventListener("keydown", onUserEvent, true);

  function assertNotTakenOver(): void {
    if (!takenOver) {
      return;
    }
    fail(
      "TAKEN_OVER",
      aborted
        ? "用户已终止 AI 操作；如需继续请在页面顶部状态条点击「恢复 AI」"
        : paused
          ? "工具已暂停；如需继续请在页面顶部状态条点击「继续」"
          : "用户已接管此页面，AI 操作已暂停；AI 发起新一轮指令时会自动恢复，也可点击「恢复 AI」",
    );
  }

  function assertSensitiveAllowed(payload: Record<string, unknown>): void {
    if (payload.allowSensitive === true) {
      return;
    }
    const tags = detectSensitive(document, location.href);
    if (tags.length > 0) {
      fail(
        "SENSITIVE_PAGE",
        `页面包含敏感特征（${tags.join("、")}），未携带人工审批标记，扩展已强制拦截`,
      );
    }
  }

  function elementFor(handle: unknown): Element {
    if (typeof handle !== "string") {
      fail("INVALID_ARGUMENT", "缺少元素句柄");
    }
    const element = handles.get(handle);
    if (element === undefined || !element.isConnected) {
      fail("INVALID_ARGUMENT", `句柄 ${handle} 已失效，请重新调用 web_get_dom_snapshot`);
    }
    return element;
  }

  function begin(): void {
    busy += 1;
    bar.show();
  }

  function end(): void {
    busy = Math.max(0, busy - 1);
    if (busy === 0) {
      bar.hideSoon();
    }
  }

  async function handle(request: AutomationRequest): Promise<AutomationResponse> {
    const payload = asRecord(request.payload);
    switch (request.action) {
      case "ping":
        return ok({
          ready: true,
          takenOver,
          aborted,
          paused,
          viewport: {
            width: window.innerWidth,
            height: window.innerHeight,
            dpr: window.devicePixelRatio || 1,
          },
        });
      case "resume": {
        if (aborted || paused) {
          return ok({ takenOver, resumed: false });
        }
        takenOver = false;
        bar.setTakenOver(false);
        return ok({ takenOver: false, resumed: true });
      }
      case "inspect":
        return ok({
          url: location.href,
          title: document.title,
          sensitive: detectSensitive(document, location.href),
        });
      case "snapshot": {
        const maxRaw = payload.maxElements;
        const max = typeof maxRaw === "number" && Number.isInteger(maxRaw) ? Math.min(Math.max(maxRaw, 1), 300) : 80;
        const build = buildSnapshot(document, max);
        handles = build.handles;
        return ok({ ...build.result, sensitive: detectSensitive(document, location.href) });
      }
      case "scroll": {
        assertNotTakenOver();
        begin();
        try {
          const direction =
            payload.direction === "up" ||
            payload.direction === "top" ||
            payload.direction === "bottom"
              ? payload.direction
              : "down";
          const amount =
            typeof payload.amount === "number" && Number.isFinite(payload.amount)
              ? Math.min(Math.max(Math.trunc(payload.amount), 1), 20)
              : 1;
          const target =
            typeof payload.handle === "string" ? elementFor(payload.handle) : undefined;
          return ok(scrollPage(direction, amount, target));
        } finally {
          end();
        }
      }
      case "click": {
        assertNotTakenOver();
        assertSensitiveAllowed(payload);
        begin();
        try {
          return ok(clickElement(elementFor(payload.handle)));
        } finally {
          end();
        }
      }
      case "click_at": {
        assertNotTakenOver();
        assertSensitiveAllowed(payload);
        begin();
        try {
          const xRaw = payload.x;
          const yRaw = payload.y;
          const x = typeof xRaw === "number" && Number.isFinite(xRaw) ? Math.trunc(xRaw) : Number.NaN;
          const y = typeof yRaw === "number" && Number.isFinite(yRaw) ? Math.trunc(yRaw) : Number.NaN;
          if (Number.isNaN(x) || Number.isNaN(y)) {
            fail("INVALID_ARGUMENT", "缺少坐标 x / y");
          }
          return ok(clickAt(x, y));
        } finally {
          end();
        }
      }
      case "fill": {
        assertNotTakenOver();
        assertSensitiveAllowed(payload);
        begin();
        try {
          const text = typeof payload.text === "string" ? payload.text : "";
          return ok(fillElement(elementFor(payload.handle), text));
        } finally {
          end();
        }
      }
      case "select": {
        assertNotTakenOver();
        assertSensitiveAllowed(payload);
        begin();
        try {
          const value = typeof payload.value === "string" ? payload.value : "";
          return ok(selectElement(elementFor(payload.handle), value));
        } finally {
          end();
        }
      }
      case "upload": {
        assertNotTakenOver();
        assertSensitiveAllowed(payload);
        const file = asRecord(payload.file);
        const filePayload: AutomationFilePayload = {
          name: typeof file.name === "string" ? file.name : "",
          mimeType: typeof file.mimeType === "string" ? file.mimeType : "application/octet-stream",
          size: typeof file.size === "number" ? file.size : 0,
          base64: typeof file.base64 === "string" ? file.base64 : "",
        };
        begin();
        try {
          return ok(uploadElement(elementFor(payload.handle), filePayload));
        } finally {
          end();
        }
      }
      default:
        fail("UNKNOWN_TOOL", `未知自动化动作：${String(request.action)}`);
    }
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    const request = message as AutomationRequest | null;
    if (
      typeof request !== "object" ||
      request === null ||
      request.type !== AUTOMATION_MESSAGE
    ) {
      return false;
    }
    void handle(request).then(sendResponse, (error: unknown) => {
      const code = error instanceof WebFault ? error.code : "WEB_PAGE_ERROR";
      sendResponse({
        ok: false,
        error: {
          code,
          message: error instanceof Error ? error.message : String(error),
        },
      });
    });
    return true;
  });
}

if (window.__pcBridgeAutomation !== true) {
  window.__pcBridgeAutomation = true;
  install();
}
