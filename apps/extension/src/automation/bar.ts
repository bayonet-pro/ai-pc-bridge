import { t } from "../i18n.js";

const HOST_ID = "pc-bridge-ai-bar";

const STYLE = `
:host { all: initial; }
.bar {
  position: fixed;
  top: 0;
  left: 50%;
  transform: translateX(-50%);
  z-index: 2147483647;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 12px;
  background: #20242b;
  color: #f2f4f7;
  border: 1px solid #f59e0b;
  border-top: none;
  border-radius: 0 0 10px 10px;
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.35);
  font: 13px/1.4 -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;
  pointer-events: auto;
}
.bar[hidden] { display: none; }
.dot { width: 9px; height: 9px; border-radius: 50%; background: #f59e0b; animation: pulse 1.2s infinite; }
.bar.taken .dot { background: #ef5a5a; animation: none; }
@keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }
.label { white-space: nowrap; }
button {
  font: inherit;
  color: inherit;
  background: #323842;
  border: 1px solid #4b5360;
  border-radius: 6px;
  padding: 2px 10px;
  cursor: pointer;
}
button.primary { background: #7c4a00; border-color: #b06a00; }
button.danger { background: #5b2b2b; border-color: #7d3b3b; }
button:hover { filter: brightness(1.15); }
`;

export interface BarHandlers {
  onTakeover: () => void;
  onAbort: () => void;
  onResume: () => void;
}

export interface BarController {
  show: () => void;
  hideSoon: (delayMs?: number) => void;
  setTakenOver: (takenOver: boolean) => void;
  isTakenOver: () => boolean;
  ownsEventPath: (path: EventTarget[]) => boolean;
  destroy: () => void;
}

export function createBar(handlers: BarHandlers): BarController {
  const existing = document.getElementById(HOST_ID);
  if (existing !== null) {
    existing.remove();
  }
  const host = document.createElement("div");
  host.id = HOST_ID;
  const shadow = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = STYLE;

  const bar = document.createElement("div");
  bar.className = "bar";
  bar.hidden = true;
  const dot = document.createElement("span");
  dot.className = "dot";
  const label = document.createElement("span");
  label.className = "label";
  label.textContent = t("AI 正在操作此页面", "AI is operating this page");
  const takeoverButton = document.createElement("button");
  takeoverButton.type = "button";
  takeoverButton.className = "primary";
  takeoverButton.textContent = t("我来接管", "I’ll take over");
  const abortButton = document.createElement("button");
  abortButton.type = "button";
  abortButton.className = "danger";
  abortButton.textContent = t("终止", "Abort");
  const resumeButton = document.createElement("button");
  resumeButton.type = "button";
  resumeButton.textContent = t("恢复 AI", "Resume AI");
  resumeButton.hidden = true;
  const closeButton = document.createElement("button");
  closeButton.type = "button";
  closeButton.textContent = t("关闭", "Close");
  closeButton.hidden = true;
  bar.append(dot, label, takeoverButton, abortButton, resumeButton, closeButton);
  shadow.append(style, bar);
  (document.documentElement ?? document.body).append(host);

  let takenOver = false;
  let hideTimer: number | null = null;

  function clearHideTimer(): void {
    if (hideTimer !== null) {
      window.clearTimeout(hideTimer);
      hideTimer = null;
    }
  }

  function render(): void {
    bar.hidden = false;
    bar.classList.toggle("taken", takenOver);
    label.textContent = takenOver
      ? t("已由你接管 · AI 操作已暂停", "Taken over by you · AI paused")
      : t("AI 正在操作此页面", "AI is operating this page");
    takeoverButton.hidden = takenOver;
    abortButton.hidden = takenOver;
    resumeButton.hidden = !takenOver;
    closeButton.hidden = !takenOver;
  }

  takeoverButton.addEventListener("click", (event) => {
    event.stopPropagation();
    setTakenOver(true);
    handlers.onTakeover();
  });
  abortButton.addEventListener("click", (event) => {
    event.stopPropagation();
    setTakenOver(true);
    handlers.onAbort();
  });
  resumeButton.addEventListener("click", (event) => {
    event.stopPropagation();
    setTakenOver(false);
    handlers.onResume();
  });
  closeButton.addEventListener("click", (event) => {
    event.stopPropagation();
    bar.hidden = true;
  });
  for (const type of ["pointerdown", "mousedown", "click", "keydown"]) {
    bar.addEventListener(type, (event) => {
      event.stopPropagation();
    });
  }

  function setTakenOver(next: boolean): void {
    takenOver = next;
    clearHideTimer();
    render();
    if (!next) {
      hideSoon();
    }
  }

  function hideSoon(delayMs = 6000): void {
    clearHideTimer();
    if (takenOver) {
      return;
    }
    hideTimer = window.setTimeout(() => {
      hideTimer = null;
      if (!takenOver) {
        bar.hidden = true;
      }
    }, delayMs);
  }

  return {
    show(): void {
      render();
      if (!takenOver) {
        hideSoon();
      }
    },
    hideSoon,
    setTakenOver,
    isTakenOver: () => takenOver,
    ownsEventPath(path: EventTarget[]): boolean {
      return path.includes(host);
    },
    destroy(): void {
      clearHideTimer();
      host.remove();
    },
  };
}
