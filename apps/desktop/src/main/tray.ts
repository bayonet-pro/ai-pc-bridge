import type { MenuItemConstructorOptions } from "electron";
import { PERMISSION_MODE_LABELS } from "@ai-pc-bridge/shared";
import type { PermissionMode } from "@ai-pc-bridge/shared";
import type { DesktopSnapshot } from "../shared/ipc.js";

export interface TrayHandlers {
  setMode: (mode: PermissionMode) => void;
  openPanel: () => void;
  emergencyStop: () => void;
  emergencyReset: () => void;
  quit: () => void;
}

const MODE_ORDER: readonly PermissionMode[] = ["readonly", "assist", "auto"];

export function buildTrayMenu(
  snapshot: DesktopSnapshot,
  handlers: TrayHandlers,
): MenuItemConstructorOptions[] {
  const modeItems: MenuItemConstructorOptions[] = MODE_ORDER.map((mode) => ({
    label: PERMISSION_MODE_LABELS[mode],
    type: "radio",
    checked: snapshot.mode === mode,
    click: () => handlers.setMode(mode),
  }));

  return [
    { label: `当前权限：${PERMISSION_MODE_LABELS[snapshot.mode]}`, enabled: false },
    ...modeItems,
    { type: "separator" },
    {
      label: snapshot.extensionOnline ? "浏览器扩展：在线" : "浏览器扩展：未连接",
      enabled: false,
    },
    { label: "打开主面板", click: () => handlers.openPanel() },
    { type: "separator" },
    snapshot.emergency.triggered
      ? { label: "解除急停", click: () => handlers.emergencyReset() }
      : {
          label: `紧急停止（${snapshot.hotkey.accelerator}）`,
          click: () => handlers.emergencyStop(),
        },
    { type: "separator" },
    { label: "退出", click: () => handlers.quit() },
  ];
}

export function trayTooltip(snapshot: DesktopSnapshot): string {
  const status =
    snapshot.status === "connected"
      ? "已连接"
      : snapshot.status === "unconfigured"
        ? "未配置白名单"
        : "未连接";
  const emergency = snapshot.emergency.triggered ? " · 急停中" : "";
  return `AI PC Bridge · ${PERMISSION_MODE_LABELS[snapshot.mode]} · ${status}${emergency}`;
}
