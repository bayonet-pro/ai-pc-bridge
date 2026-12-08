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
const testButton = requireElement<HTMLButtonElement>("#test");
const clearButton = requireElement<HTMLButtonElement>("#clear");
const statusBox = requireElement<HTMLDivElement>("#status");
const detailBox = requireElement<HTMLDivElement>("#detail");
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
