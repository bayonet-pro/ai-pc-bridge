import { pickAdapter } from "../adapters/index.js";
import type { SiteAdapter } from "../adapters/types.js";
import { containsCallBlock, fingerprintBlock } from "../protocol/call-block.js";
import { buildResultMessage } from "../protocol/result.js";
import { GenerationWatch } from "../protocol/stream-detect.js";
import { sendToBackground } from "../shared/messages.js";
import type {
  BridgeStatus,
  HandleMessageResponse,
  PromptResponse,
  SimpleResponse,
  StatusChangedBroadcast,
} from "../shared/messages.js";
import { createBridgeUi } from "./ui.js";
import type { BridgeUi } from "./ui.js";

const SETTLE_MS = 800;
const SCAN_INTERVAL_MS = 1_000;
const STATUS_POLL_MS = 5_000;
const RETRY_COOLDOWN_MS = 5_000;
const SUBMIT_DELAY_MS: [number, number] = [1_500, 3_500];
const SEND_VERIFY_MS: [number, number] = [1_800, 3_000];
const SEND_RETRY_DELAYS: Array<[number, number]> = [
  [8_000, 12_000],
  [18_000, 25_000],
];
const MIN_SEND_GAP_MS: [number, number] = [8_000, 15_000];

const SKIP_LABELS: Record<string, string> = {
  invalid: "指令块无法解析",
  paused: "已暂停，未执行",
  round_limit: "已达连续回合上限",
  duplicate: "重复指令，已忽略",
};

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

function randomBetween(min: number, max: number): number {
  return min + Math.floor(Math.random() * (max - min + 1));
}

function isNode(value: unknown): value is Node {
  return typeof (value as Node | null)?.nodeType === "number";
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function start(adapter: SiteAdapter): Promise<void> {
  if (document.getElementById("pc-bridge-root") !== null) {
    return;
  }

  const watch = new GenerationWatch({ settleMs: SETTLE_MS });
  const handled = new Set<string>();
  let status: BridgeStatus | null = null;
  let busy = false;
  let blockedUntil = 0;
  let lastSendAt = 0;
  let lastConversation = adapter.conversationId();
  let scanTimer: number | null = null;

  const ui: BridgeUi = createBridgeUi({
    onToggleEnabled: (enabled) => {
      void sendToBackground<BridgeStatus>({ type: "bridge:set-enabled", enabled })
        .then(applyStatus)
        .catch((error: unknown) => {
          ui.notify(`启用失败：${errorText(error)}`, "error");
        });
    },
    onInjectPrompt: () => {
      void injectPrompt();
    },
    onTogglePause: (paused) => {
      void sendToBackground<BridgeStatus>({ type: "bridge:set-paused", paused })
        .then(applyStatus)
        .catch((error: unknown) => {
          ui.notify(`暂停失败：${errorText(error)}`, "error");
        });
    },
    onEmergencyStop: () => {
      void sendToBackground<SimpleResponse>({ type: "bridge:emergency-stop" })
        .then((response) => {
          if (!response.ok) {
            ui.notify(response.error ?? "急停失败", "error");
            return;
          }
          ui.notify("已触发全局急停", "warn");
        })
        .catch((error: unknown) => {
          ui.notify(`急停失败：${errorText(error)}`, "error");
        });
    },
  });

  function applyStatus(next: BridgeStatus): void {
    status = next;
    ui.update(next);
  }

  async function refreshStatus(): Promise<void> {
    try {
      applyStatus(await sendToBackground<BridgeStatus>({ type: "bridge:status" }));
    } catch {
      // 后台未就绪时忽略
    }
  }

  async function injectPrompt(): Promise<void> {
    try {
      const response = await sendToBackground<PromptResponse>({ type: "bridge:prompt" });
      if (!response.ok) {
        ui.notify(response.error ?? "无法生成工具引导词", "error");
        return;
      }
      if (!(await adapter.fillInput(response.prompt))) {
        ui.notify("未找到输入框，请手动粘贴", "warn");
        return;
      }
      ui.notify("已填入工具引导词，请确认后手动发送", "info");
    } catch (error) {
      ui.notify(`注入失败：${errorText(error)}`, "error");
    }
  }

  function renderOutcome(response: HandleMessageResponse): void {
    for (const entry of response.executed) {
      const result = entry.result;
      ui.addCard({
        title: entry.call.tool,
        ok: result.ok,
        summary: result.ok ? (result.summary ?? "") : (result.error?.message ?? "执行失败"),
        detail: JSON.stringify(result.ok ? (result.data ?? null) : (result.error ?? null), null, 2),
      });
    }
    for (const skip of response.skipped) {
      if (skip.reason === "duplicate") {
        continue;
      }
      ui.addCard({
        title: SKIP_LABELS[skip.reason] ?? "已跳过",
        ok: false,
        summary: skip.detail ?? "",
        detail: skip.raw,
      });
    }
    if (response.limitReached) {
      ui.notify(
        `已达到连续接力上限（${status?.maxRounds ?? 10} 轮），自动执行已停止；发送新消息即可重置。`,
        "warn",
      );
    }
  }

  async function sendResult(response: HandleMessageResponse): Promise<void> {
    const message = buildResultMessage(response.executed);
    const sinceLast = Date.now() - lastSendAt;
    const minGap = randomBetween(MIN_SEND_GAP_MS[0], MIN_SEND_GAP_MS[1]);
    if (sinceLast < minGap) {
      await delay(minGap - sinceLast);
    }
    for (let attempt = 0; attempt <= SEND_RETRY_DELAYS.length; attempt += 1) {
      if (!(await adapter.fillInput(message))) {
        ui.notify("未找到输入框，无法自动回填结果", "warn");
        return;
      }
      await delay(randomBetween(SUBMIT_DELAY_MS[0], SUBMIT_DELAY_MS[1]));
      adapter.submitInput();
      lastSendAt = Date.now();
      await delay(randomBetween(SEND_VERIFY_MS[0], SEND_VERIFY_MS[1]));
      if (adapter.inputText().trim() === "") {
        return;
      }
      const wait = SEND_RETRY_DELAYS[attempt];
      if (wait === undefined) {
        break;
      }
      ui.notify("发送被站点限流，正在等待重试…", "warn");
      await delay(randomBetween(wait[0], wait[1]));
    }
    ui.notify("自动发送被站点限流，结果已填入输入框，请稍后手动发送", "warn");
  }

  async function scan(): Promise<void> {
    if (busy || Date.now() < blockedUntil) {
      return;
    }
    const current = status;
    if (current === null || !current.enabled || current.paused || current.disconnected) {
      return;
    }
    const conversation = adapter.conversationId();
    if (conversation !== lastConversation) {
      lastConversation = conversation;
      watch.reset();
    }
    const message = adapter.latestAssistantMessage();
    if (message === null) {
      return;
    }
    const text = adapter.messageText(message);
    if (watch.update({ text, generating: adapter.isGenerating() }) !== "settled") {
      return;
    }
    if (!containsCallBlock(text)) {
      return;
    }
    const signature = `${conversation}|${fingerprintBlock(text, 0)}`;
    if (handled.has(signature)) {
      return;
    }
    busy = true;
    try {
      const response = await sendToBackground<HandleMessageResponse>({
        type: "bridge:handle-message",
        conversation,
        text,
      });
      if (!response.ok) {
        blockedUntil = Date.now() + RETRY_COOLDOWN_MS;
        ui.notify(response.error ?? "指令处理失败", "error");
        return;
      }
      handled.add(signature);
      renderOutcome(response);
      if (response.executed.length > 0) {
        await sendResult(response);
      }
    } catch (error) {
      blockedUntil = Date.now() + RETRY_COOLDOWN_MS;
      ui.notify(`指令处理失败：${errorText(error)}`, "error");
    } finally {
      busy = false;
    }
  }

  function scheduleScan(): void {
    if (scanTimer !== null) {
      window.clearTimeout(scanTimer);
    }
    scanTimer = window.setTimeout(() => {
      scanTimer = null;
      void scan();
    }, 200);
  }

  chrome.runtime.onMessage.addListener((message: unknown) => {
    const record = message as StatusChangedBroadcast | null;
    if (record !== null && typeof record === "object" && record.type === "bridge:status-changed") {
      applyStatus(record.status);
    }
  });

  document.addEventListener(
    "keydown",
    (event) => {
      if (!event.isTrusted) {
        return;
      }
      const input = adapter.inputElement();
      const target = event.target;
      if (input === null || !isNode(target)) {
        return;
      }
      if (target !== input && !input.contains(target)) {
        return;
      }
      void sendToBackground<SimpleResponse>({
        type: "bridge:reset-rounds",
        conversation: adapter.conversationId(),
      }).catch(() => {
        // 重置失败不影响当前会话
      });
    },
    true,
  );

  const observer = new MutationObserver(() => {
    scheduleScan();
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });

  window.setInterval(() => {
    void scan();
  }, SCAN_INTERVAL_MS);

  window.setInterval(() => {
    void refreshStatus();
  }, STATUS_POLL_MS);

  await refreshStatus();
}

const adapter = pickAdapter(location);
if (adapter !== null) {
  void start(adapter);
}
