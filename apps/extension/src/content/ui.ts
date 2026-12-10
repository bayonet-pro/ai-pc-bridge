import { t } from "../i18n.js";
import type { BridgeStatus } from "../shared/messages.js";

export interface UiHandlers {
  onToggleEnabled: (enabled: boolean) => void;
  onInjectPrompt: () => void;
  onTogglePause: (paused: boolean) => void;
  onEmergencyStop: () => void;
}

export interface CardInput {
  title: string;
  ok: boolean;
  summary: string;
  detail?: string;
}

export type Tone = "info" | "warn" | "error";

export interface BridgeUi {
  update: (status: BridgeStatus) => void;
  addCard: (card: CardInput) => void;
  notify: (text: string, tone?: Tone) => void;
  destroy: () => void;
}

const HOST_ID = "pc-bridge-root";
const MAX_CARDS = 20;

const STYLE = `
:host { all: initial; }
.panel {
  position: fixed;
  right: 16px;
  bottom: 16px;
  z-index: 2147483647;
  width: 320px;
  max-height: 70vh;
  display: flex;
  flex-direction: column;
  font-family: -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;
  font-size: 13px;
  line-height: 1.5;
  color: #e8eaed;
  background: #1f2329;
  border: 1px solid #3a3f47;
  border-radius: 10px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
  overflow: hidden;
}
.head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  background: #262b33;
  cursor: pointer;
  user-select: none;
}
.dot { width: 9px; height: 9px; border-radius: 50%; background: #7a808a; flex: none; }
.dot.connected { background: #3ecf8e; }
.dot.connecting { background: #f5b942; }
.dot.emergency { background: #ef5a5a; }
.title { font-weight: 600; }
.status { margin-left: auto; color: #aab1bb; font-size: 12px; }
.body { padding: 10px; display: flex; flex-direction: column; gap: 8px; overflow-y: auto; }
.body.hidden { display: none; }
.switch { display: flex; align-items: center; gap: 6px; cursor: pointer; }
.row { display: flex; gap: 6px; flex-wrap: wrap; }
button {
  font: inherit;
  color: inherit;
  background: #323842;
  border: 1px solid #454c57;
  border-radius: 6px;
  padding: 4px 8px;
  cursor: pointer;
}
button:hover { background: #3b424d; }
button.danger { background: #5b2b2b; border-color: #7d3b3b; }
button.danger:hover { background: #6d3333; }
.hint { color: #aab1bb; font-size: 12px; }
.notice { padding: 6px 8px; border-radius: 6px; font-size: 12px; }
.notice.info { background: #24364a; }
.notice.warn { background: #4a3d24; }
.notice.error { background: #4a2626; }
.cards { display: flex; flex-direction: column; gap: 6px; }
.card { border: 1px solid #3a3f47; border-radius: 6px; background: #262b33; }
.card > summary { padding: 6px 8px; cursor: pointer; list-style: revert; }
.card.ok > summary { color: #7ee2b8; }
.card.error > summary { color: #ff9b9b; }
.card-body { padding: 0 8px 8px; }
.card-body .summary { color: #d5d9de; margin-bottom: 4px; white-space: pre-wrap; word-break: break-word; }
.card-body pre {
  margin: 0;
  padding: 6px;
  max-height: 180px;
  overflow: auto;
  background: #171a1f;
  border-radius: 4px;
  font-family: ui-monospace, Consolas, monospace;
  font-size: 11px;
  white-space: pre-wrap;
  word-break: break-all;
}
`;

function modeLabel(status: BridgeStatus): string {
  if (!status.paired) {
    return t("未配对", "Unpaired");
  }
  if (status.emergency) {
    return t("已急停", "E-stopped");
  }
  if (status.disconnected) {
    return t("已断开", "Disconnected");
  }
  if (status.connected) {
    return t("已连接", "Connected");
  }
  return status.connecting ? t("连接中…", "Connecting…") : t("未连接", "Not connected");
}

export function createBridgeUi(handlers: UiHandlers): BridgeUi {
  const existing = document.getElementById(HOST_ID);
  if (existing !== null) {
    existing.remove();
  }

  const host = document.createElement("div");
  host.id = HOST_ID;
  const shadow = host.attachShadow({ mode: "open" });

  const style = document.createElement("style");
  style.textContent = STYLE;

  const panel = document.createElement("div");
  panel.className = "panel";

  const head = document.createElement("div");
  head.className = "head";
  const dot = document.createElement("span");
  dot.className = "dot";
  const title = document.createElement("span");
  title.className = "title";
  title.textContent = "AI PC Bridge";
  const statusText = document.createElement("span");
  statusText.className = "status";
  statusText.textContent = t("未配对", "Unpaired");
  head.append(dot, title, statusText);

  const body = document.createElement("div");
  body.className = "body";

  const switchLabel = document.createElement("label");
  switchLabel.className = "switch";
  const enabledBox = document.createElement("input");
  enabledBox.type = "checkbox";
  const switchText = document.createElement("span");
  switchText.textContent = t("启用本机桥梁", "Enable local bridge");
  switchLabel.append(enabledBox, switchText);

  const row = document.createElement("div");
  row.className = "row";
  const injectButton = document.createElement("button");
  injectButton.type = "button";
  injectButton.textContent = t("注入工具引导词", "Insert tool guide prompt");
  const pauseButton = document.createElement("button");
  pauseButton.type = "button";
  pauseButton.textContent = t("暂停", "Pause");
  const stopButton = document.createElement("button");
  stopButton.type = "button";
  stopButton.className = "danger";
  stopButton.textContent = t("急停", "E-stop");
  row.append(injectButton, pauseButton, stopButton);

  const hint = document.createElement("div");
  hint.className = "hint";

  const notices = document.createElement("div");
  notices.className = "notices";

  const cards = document.createElement("div");
  cards.className = "cards";

  body.append(switchLabel, row, hint, notices, cards);
  panel.append(head, body);
  shadow.append(style, panel);
  (document.documentElement ?? document.body).append(host);

  let paused = false;

  head.addEventListener("click", () => {
    body.classList.toggle("hidden");
  });

  enabledBox.addEventListener("change", () => {
    handlers.onToggleEnabled(enabledBox.checked);
  });

  injectButton.addEventListener("click", () => {
    handlers.onInjectPrompt();
  });

  pauseButton.addEventListener("click", () => {
    handlers.onTogglePause(!paused);
  });

  stopButton.addEventListener("click", () => {
    handlers.onEmergencyStop();
  });

  return {
    update(status: BridgeStatus): void {
      paused = status.paused;
      enabledBox.checked = status.enabled;
      pauseButton.textContent = status.paused ? t("继续", "Resume") : t("暂停", "Pause");
      statusText.textContent = modeLabel(status);
      dot.className = "dot";
      if (status.emergency) {
        dot.classList.add("emergency");
      } else if (status.connected) {
        dot.classList.add("connected");
      } else if (status.connecting) {
        dot.classList.add("connecting");
      }
      const parts: string[] = [];
      parts.push(t(`权限档位：${status.mode ?? "未知"}`, `Permission mode: ${status.mode ?? "unknown"}`));
      parts.push(t(`工具 ${status.tools.length} 个`, `${status.tools.length} tools`));
      parts.push(t(`白名单 ${status.whitelist.length} 个`, `${status.whitelist.length} whitelisted`));
      parts.push(
        status.maxRounds === null
          ? t("连续接力不限回合", "Relay rounds: unlimited")
          : t(`连续接力上限 ${status.maxRounds} 轮`, `Max relay rounds: ${status.maxRounds}`),
      );
      if (status.paused) {
        parts.push(t("已暂停", "Paused"));
      }
      hint.textContent = parts.join(" · ");
    },
    addCard(card: CardInput): void {
      const details = document.createElement("details");
      details.className = card.ok ? "card ok" : "card error";
      const summary = document.createElement("summary");
      summary.textContent = `${card.title} · ${card.ok ? t("成功", "Succeeded") : t("失败", "Failed")}`;
      const bodyBox = document.createElement("div");
      bodyBox.className = "card-body";
      const summaryText = document.createElement("div");
      summaryText.className = "summary";
      summaryText.textContent = card.summary;
      bodyBox.append(summaryText);
      if (card.detail !== undefined && card.detail !== "") {
        const pre = document.createElement("pre");
        pre.textContent = card.detail;
        bodyBox.append(pre);
      }
      details.append(summary, bodyBox);
      cards.append(details);
      while (cards.childElementCount > MAX_CARDS) {
        cards.firstElementChild?.remove();
      }
    },
    notify(text: string, tone: Tone = "info"): void {
      const notice = document.createElement("div");
      notice.className = `notice ${tone}`;
      notice.textContent = text;
      notices.replaceChildren(notice);
    },
    destroy(): void {
      host.remove();
    },
  };
}
