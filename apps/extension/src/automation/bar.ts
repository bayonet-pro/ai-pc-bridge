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
  onPause: () => void;
  onContinue: () => void;
  onResume: () => void;
}

export interface BarController {
  show: () => void;
  hideSoon: (delayMs?: number) => void;
  setTakenOver: (takenOver: boolean) => void;
  setPaused: (paused: boolean) => void;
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
  const pauseButton = document.createElement("button");
  pauseButton.type = "button";
  pauseButton.textContent = t("暂停", "Pause");
  const abortButton = document.createElement("button");
  abortButton.type = "button";
  abortButton.className = "danger";
  abortButton.textContent = t("终止", "Abort");
  const resumeButton = document.createElement("button");
  resumeButton.type = "button";
  resumeButton.textContent = t("恢复 AI", "Resume AI");
  resumeButton.hidden = true;
  const continueButton = document.createElement("button");
  continueButton.type = "button";
  continueButton.className = "primary";
  continueButton.textContent = t("继续", "Continue");
  continueButton.hidden = true;
  const closeButton = document.createElement("button");
  closeButton.type = "button";
  closeButton.textContent = t("关闭", "Close");
  closeButton.hidden = true;
  bar.append(
    dot,
    label,
    takeoverButton,
    pauseButton,
    abortButton,
    resumeButton,
    continueButton,
    closeButton,
  );
  shadow.append(style, bar);
  (document.documentElement ?? document.body).append(host);

  let takenOver = false;
  let paused = false;
  let hideTimer: number | null = null;

  function clearHideTimer(): void {
    if (hideTimer !== null) {
      window.clearTimeout(hideTimer);
      hideTimer = null;
    }
  }

  function render(): void {
    const halted = takenOver || paused;
    bar.hidden = false;
    bar.classList.toggle("taken", halted);
    label.textContent = paused
      ? t("工具已暂停 · AI 不会操作此页面", "Tools paused · AI will not act on this page")
      : takenOver
        ? t("已由你接管 · AI 操作已暂停", "Taken over by you · AI paused")
        : t("AI 正在操作此页面", "AI is operating this page");
    takeoverButton.hidden = halted;
    pauseButton.hidden = halted;
    abortButton.hidden = halted;
    resumeButton.hidden = !takenOver || paused;
    continueButton.hidden = !paused;
    closeButton.hidden = !halted;
  }

  takeoverButton.addEventListener("click", (event) => {
    event.stopPropagation();
    setTakenOver(true);
    handlers.onTakeover();
  });
  pauseButton.addEventListener("click", (event) => {
    event.stopPropagation();
    setPaused(true);
    handlers.onPause();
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
  continueButton.addEventListener("click", (event) => {
    event.stopPropagation();
    setPaused(false);
    handlers.onContinue();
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
    if (!next && !paused) {
      hideSoon();
    }
  }

  function setPaused(next: boolean): void {
    paused = next;
    clearHideTimer();
    render();
    if (!next && !takenOver) {
      hideSoon();
    }
  }

  function hideSoon(delayMs = 6000): void {
    clearHideTimer();
    if (takenOver || paused) {
      return;
    }
    hideTimer = window.setTimeout(() => {
      hideTimer = null;
      if (!takenOver && !paused) {
        bar.hidden = true;
      }
    }, delayMs);
  }

  return {
    show(): void {
      render();
      if (!takenOver && !paused) {
        hideSoon();
      }
    },
    hideSoon,
    setTakenOver,
    setPaused,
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
