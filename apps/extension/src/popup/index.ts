import { PERMISSION_MODE_LABELS } from "@ai-pc-bridge/shared";
import type { PermissionMode } from "@ai-pc-bridge/shared";
import { extensionLocale, t } from "../i18n.js";
import { sendToBackground } from "../shared/messages.js";
import type {
  BridgeStatus,
  SimpleResponse,
  StatusChangedBroadcast,
  TestConnectionResponse,
} from "../shared/messages.js";

function requireElement<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (element === null) {
    throw new Error(t(`缺少页面元素: ${selector}`, `Missing page element: ${selector}`));
  }
  return element;
}

const portInput = requireElement<HTMLInputElement>("#port");
const tokenInput = requireElement<HTMLInputElement>("#token");
const saveButton = requireElement<HTMLButtonElement>("#save");
const autoPairButton = requireElement<HTMLButtonElement>("#auto-pair");
const testButton = requireElement<HTMLButtonElement>("#test");
const disconnectButton = requireElement<HTMLButtonElement>("#disconnect");
const clearButton = requireElement<HTMLButtonElement>("#clear");
const statusBox = requireElement<HTMLDivElement>("#status");
const detailBox = requireElement<HTMLDivElement>("#detail");
const hintBox = requireElement<HTMLDivElement>("#hint");
const messageBox = requireElement<HTMLDivElement>("#message");

const MODE_LABELS_EN: Record<PermissionMode, string> = {
  readonly: "View only",
  assist: "Help me",
  auto: "Full auto",
};

function modeLabel(mode: PermissionMode): string {
  return extensionLocale() === "en" ? MODE_LABELS_EN[mode] : PERMISSION_MODE_LABELS[mode];
}

function applyStaticText(): void {
  const title = document.querySelector<HTMLHeadingElement>("#title");
  const portLabel = document.querySelector<HTMLLabelElement>("#port-label");
  const tokenLabel = document.querySelector<HTMLLabelElement>("#token-label");
  if (title) {
    title.textContent = t("AI PC Bridge 配对", "AI PC Bridge Pairing");
  }
  if (portLabel) {
    portLabel.textContent = t("本地网关端口", "Local gateway port");
  }
  if (tokenLabel) {
    tokenLabel.textContent = t("访问 Token（桌面端复制）", "Access token (copy from desktop)");
  }
  portInput.placeholder = t("自动配对会自动填入", "Filled in by auto-pair");
  tokenInput.placeholder = t("已保存，留空则保持不变", "Saved; leave blank to keep current");
  autoPairButton.textContent = t("自动配对（推荐）", "Auto-pair (recommended)");
  saveButton.textContent = t("保存并连接", "Save & connect");
  testButton.textContent = t("测试连接", "Test connection");
  disconnectButton.textContent = t("断开连接", "Disconnect");
  clearButton.textContent = t("清空指令去重记录", "Clear de-duplication ledger");
  document.documentElement.lang = extensionLocale() === "en" ? "en" : "zh-CN";
  document.title = t("AI PC Bridge 配对", "AI PC Bridge Pairing");
  statusBox.textContent = t("读取中…", "Loading…");
}

let portTouched = false;

function setMessage(text: string, isError = false): void {
  messageBox.textContent = text;
  messageBox.className = isError ? "message error" : "message";
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function connectionLabel(status: BridgeStatus): string {
  if (!status.paired) {
    return t("未配对", "Unpaired");
  }
  if (status.emergency) {
    return t("已急停", "E-stopped");
  }
  if (status.connected) {
    return t("已连接", "Connected");
  }
  if (status.disconnected) {
    return t("已断开", "Disconnected");
  }
  return status.connecting ? t("连接中…", "Connecting…") : t("未连接", "Not connected");
}

function render(status: BridgeStatus): void {
  statusBox.textContent = connectionLabel(status);
  statusBox.className = "status";
  if (status.emergency) {
    statusBox.classList.add("error");
  } else if (status.connected) {
    statusBox.classList.add("connected");
  } else if (status.connecting) {
    statusBox.classList.add("warn");
  }
  const parts = [
    t(
      `权限档位：${status.mode === null ? "未知" : modeLabel(status.mode)}`,
      `Permission mode: ${status.mode === null ? "unknown" : modeLabel(status.mode)}`,
    ),
    t(`工具 ${status.tools.length} 个`, `${status.tools.length} tools`),
    t(`白名单 ${status.whitelist.length} 个`, `${status.whitelist.length} whitelisted`),
  ];
  if (status.paused) {
    parts.push(t("已暂停", "Paused"));
  }
  if (status.lastError !== undefined && status.lastError !== "") {
    parts.push(t(`最近错误：${status.lastError}`, `Last error: ${status.lastError}`));
  }
  detailBox.textContent = parts.join(" · ");
  const rejected = status.lastError !== undefined && status.lastError.includes("1006");
  hintBox.textContent = rejected
    ? t(
        "连接被网关拒绝：通常是 Token 已失效。请先在桌面端控制面板点「开启一键自动配对（60 秒）」，再回到这里点上方「自动配对（推荐）」。",
        "Connection rejected by the gateway: usually the token is stale. In the desktop control panel click “Enable one-click auto-pair (60 s)”, then return here and click “Auto-pair (recommended)” above.",
      )
    : "";
  if (!portTouched && status.port !== null) {
    portInput.value = String(status.port);
  }
}

async function refresh(): Promise<void> {
  try {
    render(await sendToBackground<BridgeStatus>({ type: "popup:get-status" }));
  } catch (error) {
    setMessage(t(`读取状态失败：${errorText(error)}`, `Failed to read status: ${errorText(error)}`), true);
  }
}

portInput.addEventListener("input", () => {
  portTouched = true;
});

saveButton.addEventListener("click", () => {
  const port = Number(portInput.value);
  const token = tokenInput.value;
  void sendToBackground<BridgeStatus>({ type: "popup:save-config", port, token })
    .then((response) => {
      const failure = response as unknown as SimpleResponse;
      if (failure.ok === false) {
        setMessage(failure.error ?? t("保存失败", "Save failed"), true);
        return;
      }
      tokenInput.value = "";
      setMessage(t("已保存，正在连接本地网关…", "Saved; connecting to the local gateway…"));
      render(response);
    })
    .catch((error: unknown) => {
      setMessage(t(`保存失败：${errorText(error)}`, `Save failed: ${errorText(error)}`), true);
    });
});

const PAIRING_PORT = 39217;
const PAIRING_TIMEOUT_MS = 3_000;

interface PairingPayload {
  port: number;
  token: string;
}

async function fetchPairing(): Promise<PairingPayload> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PAIRING_TIMEOUT_MS);
  try {
    const response = await fetch(`http://127.0.0.1:${PAIRING_PORT}/pair`, {
      cache: "no-store",
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(t(`配对服务返回 ${response.status}`, `Pairing service returned ${response.status}`));
    }
    const payload = (await response.json()) as Partial<PairingPayload>;
    if (
      typeof payload.port !== "number" ||
      !Number.isInteger(payload.port) ||
      payload.port <= 0 ||
      typeof payload.token !== "string" ||
      payload.token === ""
    ) {
      throw new Error(t("配对信息格式不正确", "Invalid pairing payload"));
    }
    return { port: payload.port, token: payload.token };
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new Error(t("配对请求超时", "Pairing request timed out"));
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

autoPairButton.addEventListener("click", () => {
  autoPairButton.disabled = true;
  setMessage(t("正在查找桌面端配对窗口…", "Looking for the desktop pairing window…"));
  void fetchPairing()
    .then((payload) =>
      sendToBackground<BridgeStatus>({
        type: "popup:save-config",
        port: payload.port,
        token: payload.token,
      }).then((response) => {
        const failure = response as unknown as SimpleResponse;
        if (failure.ok === false) {
          setMessage(failure.error ?? t("自动配对失败", "Auto-pair failed"), true);
          return;
        }
        portTouched = false;
        tokenInput.value = "";
        render(response);
        setMessage(
          t(
            `自动配对成功：端口 ${payload.port}，正在连接本地网关…`,
            `Auto-paired: port ${payload.port}; connecting to the local gateway…`,
          ),
        );
      }),
    )
    .catch((error: unknown) => {
      setMessage(
        t(
          `未发现配对窗口（${errorText(error)}）：请先在桌面端控制面板点「开启一键自动配对（60 秒）」，再回到这里重试。`,
          `No pairing window found (${errorText(error)}). Click “Enable one-click auto-pair (60 s)” in the desktop control panel, then retry here.`,
        ),
        true,
      );
    })
    .finally(() => {
      autoPairButton.disabled = false;
    });
});

testButton.addEventListener("click", () => {
  const port = Number(portInput.value);
  const token = tokenInput.value;
  void sendToBackground<TestConnectionResponse>({ type: "popup:test-connection", port, token })
    .then((response) => {
      if (!response.ok) {
        setMessage(response.error ?? t("连接失败", "Connection failed"), true);
        return;
      }
      setMessage(
        t(
          `连接成功：权限档位 ${response.mode ?? "未知"}，工具 ${response.toolCount ?? 0} 个，白名单 ${
            response.whitelistCount ?? 0
          } 个`,
          `Connected: mode ${response.mode ?? "unknown"}, ${response.toolCount ?? 0} tools, ${
            response.whitelistCount ?? 0
          } whitelisted directories`,
        ),
      );
    })
    .catch((error: unknown) => {
      setMessage(t(`测试失败：${errorText(error)}`, `Test failed: ${errorText(error)}`), true);
    });
});

disconnectButton.addEventListener("click", () => {
  void sendToBackground<BridgeStatus>({ type: "popup:stop-connection" })
    .then((response) => {
      setMessage(t("已断开，不再自动重连", "Disconnected; auto-reconnect disabled"));
      render(response);
    })
    .catch((error: unknown) => {
      setMessage(t(`断开失败：${errorText(error)}`, `Disconnect failed: ${errorText(error)}`), true);
    });
});

clearButton.addEventListener("click", () => {
  void sendToBackground<SimpleResponse>({ type: "popup:clear-ledger" })
    .then((response) => {
      setMessage(
        response.ok
          ? t("已清空指令去重记录", "Command de-duplication ledger cleared")
          : (response.error ?? t("清空失败", "Clear failed")),
        !response.ok,
      );
    })
    .catch((error: unknown) => {
      setMessage(t(`清空失败：${errorText(error)}`, `Clear failed: ${errorText(error)}`), true);
    });
});

chrome.runtime.onMessage.addListener((message: unknown) => {
  const record = message as StatusChangedBroadcast | null;
  if (record !== null && typeof record === "object" && record.type === "bridge:status-changed") {
    render(record.status);
  }
});

applyStaticText();
void refresh();
