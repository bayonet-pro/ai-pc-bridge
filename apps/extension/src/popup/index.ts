import { PERMISSION_MODE_LABELS } from "@ai-pc-bridge/shared";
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
    throw new Error(`缺少页面元素: ${selector}`);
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
    return "未配对";
  }
  if (status.emergency) {
    return "已急停";
  }
  if (status.connected) {
    return "已连接";
  }
  if (status.disconnected) {
    return "已断开";
  }
  return status.connecting ? "连接中…" : "未连接";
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
    `权限档位：${status.mode === null ? "未知" : PERMISSION_MODE_LABELS[status.mode]}`,
    `工具 ${status.tools.length} 个`,
    `白名单 ${status.whitelist.length} 个`,
  ];
  if (status.paused) {
    parts.push("已暂停");
  }
  if (status.lastError !== undefined && status.lastError !== "") {
    parts.push(`最近错误：${status.lastError}`);
  }
  detailBox.textContent = parts.join(" · ");
  const rejected = status.lastError !== undefined && status.lastError.includes("1006");
  hintBox.textContent = rejected
    ? "连接被网关拒绝：通常是 Token 已失效。请先在桌面端控制面板点「开启一键自动配对（60 秒）」，再回到这里点上方「自动配对（推荐）」。"
    : "";
  if (!portTouched && status.port !== null) {
    portInput.value = String(status.port);
  }
}

async function refresh(): Promise<void> {
  try {
    render(await sendToBackground<BridgeStatus>({ type: "popup:get-status" }));
  } catch (error) {
    setMessage(`读取状态失败：${errorText(error)}`, true);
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
        setMessage(failure.error ?? "保存失败", true);
        return;
      }
      tokenInput.value = "";
      setMessage("已保存，正在连接本地网关…");
      render(response);
    })
    .catch((error: unknown) => {
      setMessage(`保存失败：${errorText(error)}`, true);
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
      throw new Error(`配对服务返回 ${response.status}`);
    }
    const payload = (await response.json()) as Partial<PairingPayload>;
    if (
      typeof payload.port !== "number" ||
      !Number.isInteger(payload.port) ||
      payload.port <= 0 ||
      typeof payload.token !== "string" ||
      payload.token === ""
    ) {
      throw new Error("配对信息格式不正确");
    }
    return { port: payload.port, token: payload.token };
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new Error("配对请求超时");
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

autoPairButton.addEventListener("click", () => {
  autoPairButton.disabled = true;
  setMessage("正在查找桌面端配对窗口…");
  void fetchPairing()
    .then((payload) =>
      sendToBackground<BridgeStatus>({
        type: "popup:save-config",
        port: payload.port,
        token: payload.token,
      }).then((response) => {
        const failure = response as unknown as SimpleResponse;
        if (failure.ok === false) {
          setMessage(failure.error ?? "自动配对失败", true);
          return;
        }
        portTouched = false;
        tokenInput.value = "";
        render(response);
        setMessage(`自动配对成功：端口 ${payload.port}，正在连接本地网关…`);
      }),
    )
    .catch((error: unknown) => {
      setMessage(
        `未发现配对窗口（${errorText(error)}）：请先在桌面端控制面板点「开启一键自动配对（60 秒）」，再回到这里重试。`,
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
        setMessage(response.error ?? "连接失败", true);
        return;
      }
      setMessage(
        `连接成功：权限档位 ${response.mode ?? "未知"}，工具 ${response.toolCount ?? 0} 个，白名单 ${
          response.whitelistCount ?? 0
        } 个`,
      );
    })
    .catch((error: unknown) => {
      setMessage(`测试失败：${errorText(error)}`, true);
    });
});

disconnectButton.addEventListener("click", () => {
  void sendToBackground<BridgeStatus>({ type: "popup:stop-connection" })
    .then((response) => {
      setMessage("已断开，不再自动重连");
      render(response);
    })
    .catch((error: unknown) => {
      setMessage(`断开失败：${errorText(error)}`, true);
    });
});

clearButton.addEventListener("click", () => {
  void sendToBackground<SimpleResponse>({ type: "popup:clear-ledger" })
    .then((response) => {
      setMessage(response.ok ? "已清空指令去重记录" : (response.error ?? "清空失败"), !response.ok);
    })
    .catch((error: unknown) => {
      setMessage(`清空失败：${errorText(error)}`, true);
    });
});

chrome.runtime.onMessage.addListener((message: unknown) => {
  const record = message as StatusChangedBroadcast | null;
  if (record !== null && typeof record === "object" && record.type === "bridge:status-changed") {
    render(record.status);
  }
});

void refresh();
