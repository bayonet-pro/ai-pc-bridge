import { pickAdapter } from "../adapters/index.js";
import type { SiteAdapter } from "../adapters/types.js";
import { containsCallBlock, fingerprintBlock } from "../protocol/call-block.js";
import { t } from "../i18n.js";
import {
  buildResultMessage,
  collectImages,
  imageToFile,
  sanitizeImageData,
} from "../protocol/result.js";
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
const SUBMIT_DELAY_MS: [number, number] = [3_000, 5_000];
const SEND_VERIFY_MS: [number, number] = [3_000, 4_500];
const SEND_RETRY_DELAYS: Array<[number, number]> = [
  [25_000, 35_000],
  [60_000, 80_000],
  [120_000, 150_000],
  [180_000, 240_000],
  [300_000, 360_000],
];
// 站点持续限流时保留结果并慢速重试，避免回填链路静默中断
const MAX_SEND_ATTEMPTS = 8;
// 站点普遍对连续消息限流，两次自动发送之间至少留 20 秒，避免刚发完就被卡住
const MIN_SEND_GAP_MS: [number, number] = [20_000, 35_000];
// 注入附件后等待站点完成预览挂载，再回填文本并发送
const ATTACH_PREVIEW_WAIT_MS: [number, number] = [700, 1_300];
// 输入框可能因页面重渲染/弹窗暂时消失：先轮询等待，超时后暂存结果并持续补发
const COMPOSER_POLL_MS: [number, number] = [1_500, 2_500];
const COMPOSER_WAIT_MS = 45_000;
const OUTBOX_RETRY_MS = 4_000;

const SKIP_LABELS: Record<string, string> = {
  invalid: t("指令块无法解析", "Could not parse the instruction block"),
  paused: t("已暂停，未执行", "Paused; not executed"),
  round_limit: t("已达连续回合上限", "Relay round limit reached"),
  duplicate: t("重复指令，已忽略", "Duplicate instruction ignored"),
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

interface OutboxItem {
  conversation: string;
  executed: HandleMessageResponse["executed"];
  message: string;
  imagesAttached: boolean;
  filled: boolean;
  attempts: number;
  nextAt: number;
  otherTextWarned: boolean;
  rateLimitWarned: boolean;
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
  const outbox: OutboxItem[] = [];
  let flushing = false;
  let composerAnnounced = false;
  let parkedAnnounced = false;

  const ui: BridgeUi = createBridgeUi({
    onToggleEnabled: (enabled) => {
      void sendToBackground<BridgeStatus>({ type: "bridge:set-enabled", enabled })
        .then(applyStatus)
        .catch((error: unknown) => {
          ui.notify(t(`启用失败：${errorText(error)}`, `Failed to enable: ${errorText(error)}`), "error");
        });
    },
    onInjectPrompt: () => {
      void injectPrompt();
    },
    onTogglePause: (paused) => {
      void sendToBackground<BridgeStatus>({ type: "bridge:set-paused", paused })
        .then(applyStatus)
        .catch((error: unknown) => {
          ui.notify(t(`暂停失败：${errorText(error)}`, `Failed to pause: ${errorText(error)}`), "error");
        });
    },
    onEmergencyStop: () => {
      void sendToBackground<SimpleResponse>({ type: "bridge:emergency-stop" })
        .then((response) => {
          if (!response.ok) {
            ui.notify(response.error ?? t("急停失败", "Emergency stop failed"), "error");
            return;
          }
          ui.notify(t("已触发全局急停", "Global emergency stop triggered"), "warn");
        })
        .catch((error: unknown) => {
          ui.notify(t(`急停失败：${errorText(error)}`, `Emergency stop failed: ${errorText(error)}`), "error");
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
        ui.notify(response.error ?? t("无法生成工具引导词", "Could not build the tool guide prompt"), "error");
        return;
      }
      if (!(await adapter.fillInput(response.prompt))) {
        ui.notify(t("未找到输入框，请手动粘贴", "Input box not found; paste manually"), "warn");
        return;
      }
      ui.notify(t("已填入工具引导词，请确认后手动发送", "Tool guide prompt inserted; review and send it manually"), "info");
    } catch (error) {
      ui.notify(t(`注入失败：${errorText(error)}`, `Insert failed: ${errorText(error)}`), "error");
    }
  }

  function renderOutcome(response: HandleMessageResponse): void {
    for (const entry of response.executed) {
      const result = entry.result;
      ui.addCard({
        title: entry.call.tool,
        ok: result.ok,
        summary: result.ok
          ? (result.summary ?? "")
          : (result.error?.message ?? t("执行失败", "Execution failed")),
        detail: JSON.stringify(
          sanitizeImageData(result.ok ? (result.data ?? null) : (result.error ?? null)),
          null,
          2,
        ),
      });
    }
    for (const skip of response.skipped) {
      if (skip.reason === "duplicate") {
        continue;
      }
      ui.addCard({
        title: SKIP_LABELS[skip.reason] ?? t("已跳过", "Skipped"),
        ok: false,
        summary: skip.detail ?? "",
        detail: skip.raw,
      });
    }
    if (response.limitReached) {
      const limit = status?.maxRounds;
      const suffixZh = limit === null || limit === undefined ? "" : `（${limit} 轮）`;
      const suffixEn = limit === null || limit === undefined ? "" : ` (${limit})`;
      ui.notify(
        t(
          `已达到连续接力上限${suffixZh}，自动执行已停止；发送新消息即可重置。`,
          `Relay round limit reached${suffixEn}; automatic execution stopped. Send a new message to reset.`,
        ),
        "warn",
      );
    }
  }

  async function attachResultImages(executed: HandleMessageResponse["executed"]): Promise<void> {
    const images = collectImages(executed);
    if (images.length === 0) {
      return;
    }
    const files = images
      .map((image) => imageToFile(image))
      .filter((file): file is File => file !== null);
    if (files.length === 0) {
      ui.notify(t("图片数据无效，已改为仅回填文本结果", "Invalid image data; only the text result will be sent"), "warn");
      return;
    }
    let attached = false;
    try {
      attached = await adapter.attachImages(files);
    } catch {
      attached = false;
    }
    if (!attached) {
      ui.notify(
        t(
          "未能自动附加图片（站点可能不支持文件注入），文本结果仍会回填",
          "Could not attach the image automatically (the site may not support file injection); the text result will still be filled in",
        ),
        "warn",
      );
      return;
    }
    ui.notify(t(`已附加 ${files.length} 张图片，等待预览挂载…`, `Attached ${files.length} image(s); waiting for previews…`), "info");
    await delay(randomBetween(ATTACH_PREVIEW_WAIT_MS[0], ATTACH_PREVIEW_WAIT_MS[1]));
  }

  async function waitForComposer(timeoutMs: number): Promise<boolean> {
    if (adapter.inputElement() !== null) {
      composerAnnounced = false;
      parkedAnnounced = false;
      return true;
    }
    if (!composerAnnounced) {
      composerAnnounced = true;
      ui.notify(
        t("暂未找到输入框，正在等待页面恢复后自动回填…", "Input box not found yet; waiting for the page to recover…"),
        "warn",
      );
    }
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      await delay(randomBetween(COMPOSER_POLL_MS[0], COMPOSER_POLL_MS[1]));
      if (adapter.inputElement() !== null) {
        composerAnnounced = false;
        parkedAnnounced = false;
        return true;
      }
      if (status?.paused === true || status?.emergency === true) {
        return false;
      }
    }
    if (!parkedAnnounced) {
      parkedAnnounced = true;
      ui.notify(
        t(
          "输入框仍未出现：结果已暂存，页面恢复后会自动补发；若是分享页/只读页，请切换到正常对话页。",
          "The input box still hasn't appeared. The result is queued and will be sent automatically once the page recovers; if this is a share/read-only page, switch to a normal chat page.",
        ),
        "warn",
      );
    }
    return false;
  }

  type DeliveryOutcome = "delivered" | "parked" | "failed";

  async function deliver(item: OutboxItem): Promise<DeliveryOutcome> {
    if (status?.paused === true || status?.emergency === true) {
      return "parked";
    }
    if (Date.now() < item.nextAt) {
      return "parked";
    }
    const sinceLast = Date.now() - lastSendAt;
    const minGap = randomBetween(MIN_SEND_GAP_MS[0], MIN_SEND_GAP_MS[1]);
    if (sinceLast < minGap) {
      item.nextAt = Date.now() + (minGap - sinceLast);
      return "parked";
    }
    if (!(await waitForComposer(COMPOSER_WAIT_MS))) {
      return "parked";
    }
    if (!item.imagesAttached) {
      item.imagesAttached = true;
      if (collectImages(item.executed).length > 0) {
        await attachResultImages(item.executed);
      }
    }
    const current = adapter.inputText().trim();
    if (current === "" && item.filled) {
      // 已填入的内容消失，视为已被发送（或用户主动清空），不再重复回填
      return "delivered";
    }
    if (current !== "" && current !== item.message.trim()) {
      if (!item.otherTextWarned) {
        item.otherTextWarned = true;
        ui.notify(
          t(
            "输入框里有尚未发送的内容，暂不自动覆盖；发送或清空后会自动继续回填",
            "The input box contains unsent text, so auto-fill is paused; it will continue once that text is sent or cleared",
          ),
          "warn",
        );
      }
      item.nextAt = Date.now() + 10_000;
      return "parked";
    }
    if (current === "") {
      if (!(await adapter.fillInput(item.message))) {
        if (adapter.inputElement() === null) {
          return "parked";
        }
        return "failed";
      }
      item.filled = true;
    }
    await delay(randomBetween(SUBMIT_DELAY_MS[0], SUBMIT_DELAY_MS[1]));
    adapter.submitInput();
    lastSendAt = Date.now();
    await delay(randomBetween(SEND_VERIFY_MS[0], SEND_VERIFY_MS[1]));
    if (adapter.inputText().trim() === "") {
      return "delivered";
    }
    item.attempts += 1;
    if (item.attempts >= MAX_SEND_ATTEMPTS) {
      item.attempts = MAX_SEND_ATTEMPTS - 1;
      item.nextAt = Date.now() + 300_000;
      ui.notify(
        t(
          "站点持续限流：结果已保留并会每 ~5 分钟继续重试；也可手动发送输入框里的内容",
          "The site keeps rate-limiting sends: the result is kept and will be retried about every 5 minutes; you can also send the input manually",
        ),
        "error",
      );
      return "parked";
    }
    const wait = SEND_RETRY_DELAYS[Math.min(item.attempts - 1, SEND_RETRY_DELAYS.length - 1)]!;
    item.nextAt = Date.now() + randomBetween(wait[0], wait[1]);
    if (!item.rateLimitWarned) {
      item.rateLimitWarned = true;
      ui.notify(
        t("发送被站点限流，结果已保留，稍后自动重试…", "The site is rate-limiting sends; the result is kept and will be retried automatically"),
        "warn",
      );
    }
    return "parked";
  }

  function enqueueResult(response: HandleMessageResponse): void {
    if (response.executed.length === 0) {
      return;
    }
    outbox.push({
      conversation: adapter.conversationId(),
      executed: response.executed,
      message: buildResultMessage(response.executed),
      imagesAttached: false,
      filled: false,
      attempts: 0,
      nextAt: 0,
      otherTextWarned: false,
      rateLimitWarned: false,
    });
    void flushOutbox();
  }

  async function flushOutbox(): Promise<void> {
    if (flushing) {
      return;
    }
    flushing = true;
    try {
      while (outbox.length > 0) {
        const item = outbox[0];
        if (item === undefined) {
          break;
        }
        if (adapter.conversationId() !== item.conversation) {
          outbox.shift();
          ui.notify(t("页面已切换到其他会话，暂存的执行结果未回填", "The page switched to another conversation; the queued result was not sent"), "warn");
          continue;
        }
        let outcome: DeliveryOutcome;
        try {
          outcome = await deliver(item);
        } catch (error) {
          outcome = "failed";
          ui.notify(t(`回填失败：${errorText(error)}`, `Failed to fill in the result: ${errorText(error)}`), "error");
        }
        if (outcome === "parked") {
          return;
        }
        outbox.shift();
        if (outcome === "failed") {
          ui.notify(t("输入框不可用，无法回填本次结果，请手动重试", "The input box is unusable; this result could not be filled in—retry manually"), "error");
        }
      }
    } finally {
      flushing = false;
    }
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
        ui.notify(response.error ?? t("指令处理失败", "Failed to process the instruction"), "error");
        return;
      }
      handled.add(signature);
      renderOutcome(response);
      enqueueResult(response);
    } catch (error) {
      blockedUntil = Date.now() + RETRY_COOLDOWN_MS;
      ui.notify(t(`指令处理失败：${errorText(error)}`, `Failed to process the instruction: ${errorText(error)}`), "error");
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
    if (outbox.length > 0) {
      void flushOutbox();
    }
  }, OUTBOX_RETRY_MS);

  window.setInterval(() => {
    void refreshStatus();
  }, STATUS_POLL_MS);

  await refreshStatus();
}

const adapter = pickAdapter(location);
if (adapter !== null) {
  void start(adapter);
}
