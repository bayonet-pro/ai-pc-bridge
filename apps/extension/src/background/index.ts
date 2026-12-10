import type { PermissionMode } from "@ai-pc-bridge/shared";
import { AUTOMATION_EVENT, AUTOMATION_MESSAGE } from "../automation/protocol.js";
import { t } from "../i18n.js";
import type { AutomationAction } from "../automation/protocol.js";
import { DEFAULT_MAX_ROUNDS, RelayController } from "../core/relay.js";
import type { ParsedCall } from "../protocol/call-block.js";
import { containsCallBlock } from "../protocol/call-block.js";
import { buildProtocolPrompt } from "../protocol/prompt.js";
import type { ToolHint } from "../protocol/prompt.js";
import type { ExecuteImage, ExecuteResult } from "../protocol/result.js";
import { RelayStateStore } from "../protocol/state.js";
import type {
  BridgeStatus,
  ExtensionRequest,
  ExtensionResponse,
  HandleMessageResponse,
  StatusChangedBroadcast,
  TestConnectionResponse,
} from "../shared/messages.js";
import {
  MAX_PORT,
  MIN_PORT,
  createChromeStorage,
  loadConfig,
  loadUiState,
  normalizeConfig,
  saveConfig,
  saveUiState,
} from "../shared/storage.js";
import type { BridgeConfig } from "../shared/storage.js";
import { GatewayClient, GatewayRpcError } from "./gateway-client.js";
import type { ConnectionStatus } from "./gateway-client.js";
import { TabRegistry } from "./tabs.js";
import type { TabsApi } from "./tabs.js";
import { WebController } from "./web.js";

const KEEPALIVE_ALARM = "pc-bridge:keepalive";

interface GatewaySnapshot {
  mode: PermissionMode | null;
  emergency: boolean;
  tools: ToolHint[];
  whitelist: string[];
}

const storage = createChromeStorage(chrome.storage.local);
const relayStore = new RelayStateStore(storage);
const relay = new RelayController({ store: relayStore, execute: executeTool });

let config: BridgeConfig | null = null;
let client: GatewayClient | null = null;
let enabled = false;
let disconnected = false;
const snapshot: GatewaySnapshot = { mode: null, emergency: false, tools: [], whitelist: [] };
let ready: Promise<void> | null = null;

const chromeTabsApi: TabsApi = {
  get: async (tabId) => {
    const tab = await chrome.tabs.get(tabId);
    return {
      id: tab.id,
      url: tab.url,
      title: tab.title,
      active: tab.active,
      groupId: tab.groupId,
      windowId: tab.windowId,
    };
  },
  create: async (options) => {
    const tab = await chrome.tabs.create(options);
    return {
      id: tab.id,
      url: tab.url,
      title: tab.title,
      active: tab.active,
      groupId: tab.groupId,
      windowId: tab.windowId,
    };
  },
  group: async ({ tabIds, groupId }) => {
    return groupId === undefined
      ? chrome.tabs.group({ tabIds })
      : chrome.tabs.group({ tabIds, groupId });
  },
  updateGroup: async (groupId, options) => {
    const update: chrome.tabGroups.UpdateProperties = {};
    if (options.title !== undefined) {
      update.title = options.title;
    }
    if (options.color !== undefined) {
      update.color = options.color as chrome.tabGroups.ColorEnum;
    }
    if (options.collapsed !== undefined) {
      update.collapsed = options.collapsed;
    }
    await chrome.tabGroups.update(groupId, update);
  },
  queryGroups: async ({ title }) => {
    const groups = await chrome.tabGroups.query(title === undefined ? {} : { title });
    return groups.map((group) => ({ id: group.id }));
  },
  update: async (tabId, props) => {
    const tab = await chrome.tabs.update(tabId, props);
    if (tab === undefined) {
      return {};
    }
    return {
      id: tab.id,
      url: tab.url,
      title: tab.title,
      active: tab.active,
      groupId: tab.groupId,
      windowId: tab.windowId,
    };
  },
  queryActive: async (windowId) => {
    const [tab] = await chrome.tabs.query({ windowId, active: true });
    if (tab === undefined) {
      return undefined;
    }
    return {
      id: tab.id,
      url: tab.url,
      title: tab.title,
      active: tab.active,
      groupId: tab.groupId,
      windowId: tab.windowId,
    };
  },
  captureVisibleTab: async (windowId, options) => {
    return chrome.tabs.captureVisibleTab(windowId, options);
  },
};

const tabRegistry = new TabRegistry(storage, chromeTabsApi);

async function sendAutomation(
  tabId: number,
  action: AutomationAction,
  payload: Record<string, unknown> = {},
): Promise<unknown> {
  const message = { type: AUTOMATION_MESSAGE, action, payload };
  try {
    return await chrome.tabs.sendMessage(tabId, message, { frameId: 0 });
  } catch {
    await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      files: ["automation.js"],
    });
    return chrome.tabs.sendMessage(tabId, message, { frameId: 0 });
  }
}

const webController = new WebController({
  tabs: tabRegistry,
  send: sendAutomation,
  notify: (event) => {
    client?.sendEvent(event);
  },
});

function isMode(value: unknown): value is PermissionMode {
  return value === "readonly" || value === "assist" || value === "auto";
}

function errorCode(error: unknown): string {
  return error instanceof GatewayRpcError ? error.code : "IO_ERROR";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function applyState(state: unknown): void {
  if (typeof state !== "object" || state === null) {
    return;
  }
  const record = state as Record<string, unknown>;
  if (isMode(record.mode)) {
    snapshot.mode = record.mode;
  }
  const emergency = record.emergency as { triggered?: unknown } | undefined;
  if (typeof emergency?.triggered === "boolean") {
    snapshot.emergency = emergency.triggered;
  }
  if (Array.isArray(record.whitelist)) {
    snapshot.whitelist = record.whitelist.filter((item): item is string => typeof item === "string");
  }
  if (Array.isArray(record.tools)) {
    snapshot.tools = record.tools
      .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
      .filter((item) => typeof item.name === "string")
      .map((item) => ({
        name: item.name as string,
        riskLevel: typeof item.riskLevel === "string" ? item.riskLevel : undefined,
        readOnly: item.readOnly === true,
      }));
  }
}

function applyEvent(event: unknown): void {
  if (typeof event !== "object" || event === null) {
    return;
  }
  const record = event as Record<string, unknown>;
  switch (record.type) {
    case "permission_changed": {
      if (isMode(record.mode)) {
        snapshot.mode = record.mode;
        void broadcastStatus();
      }
      return;
    }
    case "emergency_state_changed": {
      if (typeof record.triggered === "boolean") {
        snapshot.emergency = record.triggered;
        void broadcastStatus();
      }
      return;
    }
    case "whitelist_changed": {
      if (Array.isArray(record.paths)) {
        snapshot.whitelist = record.paths.filter((item): item is string => typeof item === "string");
        void broadcastStatus();
      }
      return;
    }
    default:
      return;
  }
}

function handleConnectionStatus(_status: ConnectionStatus): void {
  void broadcastStatus();
}

async function handleReverseRequest(method: string, params: unknown): Promise<unknown> {
  if (method === "ping" || method === "web.ping") {
    return { ok: true, from: "extension", at: new Date().toISOString() };
  }
  if (method.startsWith("web.")) {
    return webController.handle(method.slice(4), params);
  }
  throw new Error(t(`扩展未实现方法: ${method}`, `Extension method not implemented: ${method}`));
}

function ensureClient(): GatewayClient {
  if (client !== null) {
    return client;
  }
  const active = config;
  if (active === null) {
    throw new Error(
      t(
        "尚未配对：请先在扩展弹窗中填写本地网关端口与 Token",
        "Not paired yet: enter the local gateway port and token in the extension popup first",
      ),
    );
  }
  client = new GatewayClient({
    port: active.port,
    token: active.token,
    name: "ai-pc-bridge-extension",
    onStatus: handleConnectionStatus,
    onWelcome: (state) => {
      applyState(state);
      void broadcastStatus();
    },
    onEvent: applyEvent,
    onRequest: handleReverseRequest,
  });
  return client;
}

function buildStatus(): BridgeStatus {
  const status = client?.getStatus();
  return {
    paired: config !== null,
    port: config?.port ?? null,
    connected: client?.isConnected() ?? false,
    connecting: status?.state === "connecting" || status?.state === "reconnecting",
    disconnected,
    mode: snapshot.mode,
    emergency: snapshot.emergency,
    enabled,
    paused: relayStore.paused,
    maxRounds: DEFAULT_MAX_ROUNDS,
    tools: snapshot.tools,
    whitelist: snapshot.whitelist,
    lastError: status?.lastError,
  };
}

async function broadcastStatus(): Promise<void> {
  const message: StatusChangedBroadcast = { type: "bridge:status-changed", status: buildStatus() };
  try {
    await chrome.runtime.sendMessage(message);
  } catch {
    // 弹窗未打开时忽略
  }
  try {
    const tabs = await chrome.tabs.query({});
    await Promise.all(
      tabs.map(async (tab) => {
        if (tab.id === undefined) {
          return;
        }
        try {
          await chrome.tabs.sendMessage(tab.id, message);
        } catch {
          // 该标签页没有内容脚本
        }
      }),
    );
  } catch {
    // 标签页查询失败不影响主流程
  }
}

function toExecuteResult(payload: unknown): ExecuteResult {
  const record = (typeof payload === "object" && payload !== null ? payload : {}) as {
    result?: unknown;
  };
  const result = record.result;
  if (typeof result !== "object" || result === null) {
    return { ok: false, error: { code: "BAD_RESPONSE", message: t("网关返回格式异常", "Malformed gateway response") } };
  }
  const entry = result as {
    ok?: unknown;
    summary?: unknown;
    data?: unknown;
    artifacts?: unknown;
    truncated?: unknown;
    images?: unknown;
  };
  if (entry.ok !== true) {
    return { ok: false, error: { code: "BAD_RESPONSE", message: t("工具未返回成功结果", "Tool did not return a success result") } };
  }
  const artifacts = Array.isArray(entry.artifacts)
    ? entry.artifacts
        .map((item) => {
          const path = (item as { path?: unknown } | null)?.path;
          return typeof path === "string" ? path : "";
        })
        .filter((path) => path !== "")
    : undefined;
  const images = Array.isArray(entry.images)
    ? entry.images
        .map((item) => toExecuteImage(item))
        .filter((image): image is ExecuteImage => image !== null)
    : undefined;
  return {
    ok: true,
    summary: typeof entry.summary === "string" ? entry.summary : "",
    data: entry.data,
    artifacts,
    truncated: entry.truncated === true,
    images: images !== undefined && images.length > 0 ? images : undefined,
  };
}

function toExecuteImage(item: unknown): ExecuteImage | null {
  if (typeof item !== "object" || item === null) {
    return null;
  }
  const record = item as Record<string, unknown>;
  if (
    typeof record.fileName !== "string" ||
    typeof record.mimeType !== "string" ||
    typeof record.base64 !== "string"
  ) {
    return null;
  }
  return {
    fileName: record.fileName,
    mimeType: record.mimeType,
    base64: record.base64,
    sizeBytes: typeof record.sizeBytes === "number" ? record.sizeBytes : 0,
  };
}

async function executeTool(call: ParsedCall): Promise<ExecuteResult> {
  try {
    const active = ensureClient();
    await active.ensureConnected(3_000);
    const payload = await active.request<unknown>("tool.call", {
      tool: call.tool,
      args: call.args,
    });
    return toExecuteResult(payload);
  } catch (error) {
    return { ok: false, error: { code: errorCode(error), message: errorMessage(error) } };
  }
}

async function testConnection(port: number, token: string): Promise<TestConnectionResponse> {
  if (!Number.isInteger(port) || port < MIN_PORT || port > MAX_PORT) {
    return { ok: false, error: t(`端口需为 ${MIN_PORT}-${MAX_PORT} 的整数`, `Port must be an integer between ${MIN_PORT} and ${MAX_PORT}`) };
  }
  const trimmed = token.trim();
  if (trimmed === "") {
    return { ok: false, error: t("Token 不能为空", "Token cannot be empty") };
  }
  try {
    const response = await fetch(`http://127.0.0.1:${port}/state`, {
      method: "GET",
      headers: { authorization: `Bearer ${trimmed}` },
      cache: "no-store",
    });
    if (!response.ok) {
      if (response.status === 401) {
        return { ok: false, error: t("Token 不正确（401）", "Incorrect token (401)") };
      }
      if (response.status === 403) {
        return { ok: false, error: t("来源被网关拒绝（403）", "Origin rejected by the gateway (403)") };
      }
      return { ok: false, error: t(`网关返回 HTTP ${response.status}`, `Gateway returned HTTP ${response.status}`) };
    }
    applyState(await response.json());
    void broadcastStatus();
    return {
      ok: true,
      mode: snapshot.mode ?? undefined,
      toolCount: snapshot.tools.length,
      whitelistCount: snapshot.whitelist.length,
    };
  } catch (error) {
    return { ok: false, error: t(`无法连接本地网关：${errorMessage(error)}`, `Cannot connect to the local gateway: ${errorMessage(error)}`) };
  }
}

function emptyOutcome(error: string, conversation: string): HandleMessageResponse {
  return {
    ok: false,
    executed: [],
    skipped: [],
    roundsUsed: relayStore.getRounds(conversation),
    limitReached: false,
    error,
  };
}

// 自动化可能把「AI 格子」标签页留在前台；执行结束后切回发起指令的对话标签页，
// 只在当前前台标签属于「AI 格子」时才切回，避免打断用户主动切换的页面
async function focusChatTab(tabId: number): Promise<void> {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (tab.active === true || typeof tab.windowId !== "number") {
      return;
    }
    const [active] = await chrome.tabs.query({ windowId: tab.windowId, active: true });
    if (active?.id === undefined || !tabRegistry.has(active.id)) {
      return;
    }
    await chrome.tabs.update(tabId, { active: true });
  } catch {
    // 标签页已关闭或不可访问时忽略
  }
}

async function handleRequest(
  message: ExtensionRequest,
  senderTabId?: number,
): Promise<ExtensionResponse> {
  await ensureReady();
  switch (message.type) {
    case "bridge:status":
    case "popup:get-status":
      return buildStatus();
    case "bridge:set-enabled": {
      enabled = message.enabled === true;
      if (enabled && disconnected) {
        disconnected = false;
        if (config !== null) {
          ensureClient().start();
        }
      }
      await saveUiState(storage, { enabled, disconnected });
      void broadcastStatus();
      return buildStatus();
    }
    case "bridge:set-paused": {
      await relay.setPaused(message.paused === true);
      void broadcastStatus();
      return buildStatus();
    }
    case "bridge:handle-message": {
      const conversation = typeof message.conversation === "string" ? message.conversation : "";
      const text = typeof message.text === "string" ? message.text : "";
      if (config === null) {
        return emptyOutcome(
          t(
            "尚未配对：请先在扩展弹窗中填写本地网关端口与 Token",
            "Not paired yet: enter the local gateway port and token in the extension popup first",
          ),
          conversation,
        );
      }
      if (disconnected) {
        return emptyOutcome(
          t(
            "已断开本地网关连接：请在扩展弹窗点「保存并连接」或重新自动配对后再试",
            "Disconnected from the local gateway: click “Save & connect” or auto-pair again in the extension popup",
          ),
          conversation,
        );
      }
      if (!enabled) {
        return emptyOutcome(t("本机桥梁未启用", "Local bridge is disabled"), conversation);
      }
      try {
        await ensureClient().ensureConnected(3_000);
      } catch (error) {
        return emptyOutcome(
          t(`本地网关未连接：${errorMessage(error)}`, `Local gateway is not connected: ${errorMessage(error)}`),
          conversation,
        );
      }
      // AI 发起新一轮工具调用：解除上一轮的「接管」暂停，终止/暂停仍需用户手动恢复
      if (containsCallBlock(text) && !relay.paused) {
        await webController.resumeForNewRound();
      }
      const outcome = await relay.handleMessage(conversation, text);
      if (outcome.executed.length > 0 && typeof senderTabId === "number") {
        await focusChatTab(senderTabId);
      }
      return {
        ok: true,
        executed: outcome.executed,
        skipped: outcome.skipped,
        roundsUsed: outcome.roundsUsed,
        limitReached: outcome.limitReached,
      };
    }
    case "bridge:reset-rounds": {
      if (typeof message.conversation === "string" && message.conversation !== "") {
        await relay.resetRounds(message.conversation);
      }
      return { ok: true };
    }
    case "bridge:prompt": {
      if (snapshot.tools.length === 0) {
        return { ok: false, prompt: "", error: t("尚未获取到工具列表，请先连接桌面端", "Tool list not available yet; connect to the desktop app first") };
      }
      return {
        ok: true,
        prompt: buildProtocolPrompt(snapshot.tools, {
          mode: snapshot.mode,
          whitelist: snapshot.whitelist,
        }),
      };
    }
    case "bridge:emergency-stop": {
      try {
        const active = ensureClient();
        await active.ensureConnected(3_000);
        await active.request("emergency.stop", { reason: t("浏览器扩展急停", "Emergency stop from the browser extension") });
        snapshot.emergency = true;
        void broadcastStatus();
        return { ok: true };
      } catch (error) {
        return { ok: false, error: errorMessage(error) };
      }
    }
    case "popup:save-config": {
      const port = Number(message.port);
      const provided = typeof message.token === "string" ? message.token.trim() : "";
      const token = provided !== "" ? provided : (config?.token ?? "");
      const next = normalizeConfig({ port, token });
      if (next === null) {
        return { ok: false, error: t(
          `端口需为 ${MIN_PORT}-${MAX_PORT} 的整数，且 Token 不能为空`,
          `Port must be an integer between ${MIN_PORT} and ${MAX_PORT} and the token cannot be empty`,
        ) };
      }
      config = next;
      await saveConfig(storage, next);
      disconnected = false;
      await saveUiState(storage, { enabled, disconnected });
      const active = ensureClient();
      active.updateConfig(next);
      active.start();
      void broadcastStatus();
      return buildStatus();
    }
    case "popup:stop-connection": {
      disconnected = true;
      client?.stop();
      await saveUiState(storage, { enabled, disconnected });
      void broadcastStatus();
      return buildStatus();
    }
    case "popup:test-connection":
      return testConnection(Number(message.port), String(message.token ?? ""));
    case "popup:clear-ledger": {
      await relayStore.clear();
      return { ok: true };
    }
    default:
      return { ok: false, error: t("未知消息类型", "Unknown message type") };
  }
}

const REQUEST_TYPES = new Set<string>([
  "bridge:status",
  "bridge:set-enabled",
  "bridge:set-paused",
  "bridge:handle-message",
  "bridge:reset-rounds",
  "bridge:prompt",
  "bridge:emergency-stop",
  "popup:get-status",
  "popup:save-config",
  "popup:stop-connection",
  "popup:test-connection",
  "popup:clear-ledger",
]);

function isExtensionRequest(value: unknown): value is ExtensionRequest {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const type = (value as { type?: unknown }).type;
  return typeof type === "string" && REQUEST_TYPES.has(type);
}

interface AutomationEventMessage {
  type: typeof AUTOMATION_EVENT;
  event: "takeover" | "abort" | "pause" | "resume";
  url?: string;
}

function isAutomationEvent(value: unknown): value is AutomationEventMessage {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as { type?: unknown; event?: unknown };
  return (
    record.type === AUTOMATION_EVENT &&
    (record.event === "takeover" ||
      record.event === "abort" ||
      record.event === "pause" ||
      record.event === "resume")
  );
}

async function init(): Promise<void> {
  await relayStore.load();
  const ui = await loadUiState(storage);
  config = await loadConfig(storage);
  enabled = ui.enabled;
  disconnected = ui.disconnected;
  await tabRegistry.load();
  if (config !== null && !disconnected) {
    ensureClient().start();
  }
}

function ensureReady(): Promise<void> {
  ready ??= init();
  return ready;
}

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  if (!isExtensionRequest(message)) {
    return false;
  }
  void handleRequest(message, sender.tab?.id)
    .then((response) => {
      sendResponse(response);
    })
    .catch((error: unknown) => {
      sendResponse({ ok: false, error: errorMessage(error) });
    });
  return true;
});

chrome.runtime.onMessage.addListener((message: unknown, sender) => {
  if (!isAutomationEvent(message)) {
    return false;
  }
  const tabId = sender.tab?.id;
  if (typeof tabId !== "number" || !tabRegistry.has(tabId)) {
    return false;
  }
  webController.markTakeover(
    tabId,
    message.event,
    typeof message.url === "string" ? message.url : undefined,
  );
  return false;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  webController.forget(tabId);
  void tabRegistry.forget(tabId);
});

chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== KEEPALIVE_ALARM) {
    return;
  }
  void ensureReady().then(() => {
    if (config !== null && !disconnected) {
      ensureClient().start();
    }
  });
});

chrome.runtime.onInstalled.addListener(() => {
  void ensureReady();
});

chrome.runtime.onStartup.addListener(() => {
  void ensureReady();
});

void ensureReady();
