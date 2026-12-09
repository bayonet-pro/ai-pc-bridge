import type { MenuItemConstructorOptions } from "electron";
import type { PermissionMode } from "@ai-pc-bridge/shared";
import type { DesktopSnapshot } from "../shared/ipc.js";
import { MODE_LABELS } from "../shared/locale.js";
import type { Locale } from "../shared/locale.js";

export interface TrayHandlers {
  setMode: (mode: PermissionMode) => void;
  openPanel: () => void;
  emergencyStop: () => void;
  emergencyReset: () => void;
  quit: () => void;
}

const MODE_ORDER: readonly PermissionMode[] = ["readonly", "assist", "auto"];

const TRAY_TEXT: Record<
  Locale,
  {
    currentMode: (mode: string) => string;
    extensionOnline: string;
    extensionOffline: string;
    openPanel: string;
    emergencyStop: (accelerator: string) => string;
    emergencyReset: string;
    quit: string;
    statusConnected: string;
    statusUnconfigured: string;
    statusOffline: string;
    emergencySuffix: string;
  }
> = {
  zh: {
    currentMode: (mode) => `当前权限：${mode}`,
    extensionOnline: "浏览器扩展：在线",
    extensionOffline: "浏览器扩展：未连接",
    openPanel: "打开主面板",
    emergencyStop: (accelerator) => `紧急停止（${accelerator}）`,
    emergencyReset: "解除急停",
    quit: "退出",
    statusConnected: "已连接",
    statusUnconfigured: "未配置白名单",
    statusOffline: "未连接",
    emergencySuffix: " · 急停中",
  },
  en: {
    currentMode: (mode) => `Current mode: ${mode}`,
    extensionOnline: "Browser extension: online",
    extensionOffline: "Browser extension: offline",
    openPanel: "Open panel",
    emergencyStop: (accelerator) => `Emergency stop (${accelerator})`,
    emergencyReset: "Reset emergency stop",
    quit: "Quit",
    statusConnected: "Connected",
    statusUnconfigured: "No whitelist configured",
    statusOffline: "Disconnected",
    emergencySuffix: " · E-STOP",
  },
};

export function buildTrayMenu(
  snapshot: DesktopSnapshot,
  handlers: TrayHandlers,
): MenuItemConstructorOptions[] {
  const locale = snapshot.locale ?? "zh";
  const text = TRAY_TEXT[locale];
  const labels = MODE_LABELS[locale];
  const modeItems: MenuItemConstructorOptions[] = MODE_ORDER.map((mode) => ({
    label: labels[mode],
    type: "radio",
    checked: snapshot.mode === mode,
    click: () => handlers.setMode(mode),
  }));

  return [
    { label: text.currentMode(labels[snapshot.mode]), enabled: false },
    ...modeItems,
    { type: "separator" },
    {
      label: snapshot.extensionOnline ? text.extensionOnline : text.extensionOffline,
      enabled: false,
    },
    { label: text.openPanel, click: () => handlers.openPanel() },
    { type: "separator" },
    snapshot.emergency.triggered
      ? { label: text.emergencyReset, click: () => handlers.emergencyReset() }
      : {
          label: text.emergencyStop(snapshot.hotkey.accelerator),
          click: () => handlers.emergencyStop(),
        },
    { type: "separator" },
    { label: text.quit, click: () => handlers.quit() },
  ];
}

export function trayTooltip(snapshot: DesktopSnapshot): string {
  const locale = snapshot.locale ?? "zh";
  const text = TRAY_TEXT[locale];
  const status =
    snapshot.status === "connected"
      ? text.statusConnected
      : snapshot.status === "unconfigured"
        ? text.statusUnconfigured
        : text.statusOffline;
  const emergency = snapshot.emergency.triggered ? text.emergencySuffix : "";
  return `AI PC Bridge · ${MODE_LABELS[locale][snapshot.mode]} · ${status}${emergency}`;
}
