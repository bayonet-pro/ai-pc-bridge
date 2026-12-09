import { BrowserWindow, screen } from "electron";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mainMessages } from "./i18n.js";
import type { Locale } from "../shared/locale.js";

const here = path.dirname(fileURLToPath(import.meta.url));

export const PRELOAD_PATH = path.join(here, "..", "preload", "index.cjs");
export const RENDERER_HTML = path.join(here, "..", "renderer", "index.html");

export type RendererView = "panel" | "approval";

function loadRenderer(window: BrowserWindow, view: RendererView, locale: Locale): void {
  const devServerUrl = process.env.VITE_DEV_SERVER_URL;
  if (devServerUrl) {
    void window.loadURL(`${devServerUrl}?view=${view}&locale=${locale}`);
    return;
  }
  void window.loadFile(RENDERER_HTML, { query: { view, locale } });
}

function webPreferences(): Electron.WebPreferences {
  return {
    preload: PRELOAD_PATH,
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    webviewTag: false,
    spellcheck: false,
  };
}

export function createMainWindow(icon: Electron.NativeImage, locale: Locale = "zh"): BrowserWindow {
  const window = new BrowserWindow({
    width: 1120,
    height: 780,
    minWidth: 900,
    minHeight: 620,
    title: mainMessages(locale).panelTitle,
    icon,
    show: false,
    autoHideMenuBar: true,
    webPreferences: webPreferences(),
  });
  loadRenderer(window, "panel", locale);
  return window;
}

export function createApprovalWindow(
  icon: Electron.NativeImage,
  locale: Locale = "zh",
): BrowserWindow {
  const window = new BrowserWindow({
    width: 460,
    height: 360,
    title: mainMessages(locale).approvalTitle,
    icon,
    show: false,
    frame: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    skipTaskbar: false,
    webPreferences: webPreferences(),
  });
  window.setAlwaysOnTop(true, "screen-saver");
  loadRenderer(window, "approval", locale);
  return window;
}

export function positionBottomRight(window: BrowserWindow): void {
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const { x, y, width, height } = display.workArea;
  const bounds = window.getBounds();
  window.setBounds({
    x: x + width - bounds.width - 16,
    y: y + height - bounds.height - 16,
    width: bounds.width,
    height: bounds.height,
  });
}
