import {
  app,
  BrowserWindow,
  Menu,
  Notification,
  Tray,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  nativeImage,
} from "electron";
import { randomBytes } from "node:crypto";
import type { PermissionMode } from "@ai-pc-bridge/shared";
import { IPC_CHANNELS } from "../shared/ipc.js";
import type { ActionResult, DesktopSnapshot, GatewayEventPayload } from "../shared/ipc.js";
import { ConfigStore, DEFAULT_CONFIG } from "./config-store.js";
import type { DesktopConfig } from "./config-store.js";
import { DaemonHost, defaultRuntimeFilePath } from "./daemon-host.js";
import { GatewayClient } from "./gateway-client.js";
import { registerEmergencyHotkey } from "./hotkey.js";
import { createIconPng } from "./icons.js";
import { closePairingWindow, openPairingWindow } from "./pairing.js";
import { DesktopStore } from "./state.js";
import { buildTrayMenu, trayTooltip } from "./tray.js";
import { createApprovalWindow, createMainWindow, positionBottomRight } from "./windows.js";

const SIMULATED_COMMAND = "echo Remove-Item -Recurse";
const AUDIT_LIMIT = 100;
const APP_USER_MODEL_ID = "com.aipcbridge.desktop";

app.setAppUserModelId(APP_USER_MODEL_ID);

const configStore = new ConfigStore();
let settings: DesktopConfig = { ...DEFAULT_CONFIG, whitelist: [] };
let store: DesktopStore;
let tray: Tray | null = null;
let mainWindow: BrowserWindow | null = null;
let approvalWindow: BrowserWindow | null = null;
let client: GatewayClient | null = null;
let host: DaemonHost | null = null;
let isQuitting = false;
let broadcastTimer: NodeJS.Timeout | null = null;
let auditTimer: NodeJS.Timeout | null = null;

const normalIcon = (): Electron.NativeImage => nativeImage.createFromBuffer(createIconPng(64));

function notify(title: string, body: string): void {
  if (Notification.isSupported()) {
    new Notification({ title, body }).show();
  }
}

function snapshot(): DesktopSnapshot {
  return store.snapshot();
}

function refreshTray(): void {
  if (!tray) {
    return;
  }
  const current = snapshot();
  tray.setImage(
    nativeImage.createFromBuffer(createIconPng(32, current.emergency.triggered ? "emergency" : "normal")),
  );
  tray.setToolTip(trayTooltip(current));
  tray.setContextMenu(
    Menu.buildFromTemplate(
      buildTrayMenu(current, {
        setMode: (mode) => void setMode(mode),
        openPanel: () => openPanel(),
        emergencyStop: () => void emergencyStop("托盘菜单触发急停"),
        emergencyReset: () => void emergencyReset(),
        quit: () => void quitApp(),
      }),
    ),
  );
}

function syncApprovalWindow(): void {
  const pending = snapshot().pendingApprovals;
  if (pending.length === 0) {
    if (approvalWindow && !approvalWindow.isDestroyed()) {
      approvalWindow.destroy();
    }
    approvalWindow = null;
    return;
  }
  if (!approvalWindow || approvalWindow.isDestroyed()) {
    approvalWindow = createApprovalWindow(normalIcon());
    approvalWindow.on("closed", () => {
      approvalWindow = null;
    });
  }
  positionBottomRight(approvalWindow);
  if (!approvalWindow.isVisible()) {
    approvalWindow.showInactive();
  }
  approvalWindow.setAlwaysOnTop(true, "screen-saver");
}

function broadcast(): void {
  if (broadcastTimer) {
    return;
  }
  broadcastTimer = setTimeout(() => {
    broadcastTimer = null;
    const current = snapshot();
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send(IPC_CHANNELS.snapshot, current);
      }
    }
    refreshTray();
    syncApprovalWindow();
  }, 80);
  broadcastTimer.unref();
}

function scheduleAuditRefresh(): void {
  if (auditTimer) {
    return;
  }
  auditTimer = setTimeout(() => {
    auditTimer = null;
    void refreshAudit();
  }, 800);
  auditTimer.unref();
}

async function refreshAudit(): Promise<ActionResult> {
  if (!client?.isConnected) {
    return { ok: false, message: "网关未连接" };
  }
  try {
    const result = await client.request<{ entries: DesktopSnapshot["audit"] }>("audit.recent", {
      limit: AUDIT_LIMIT,
    });
    store.setAudit(result.entries);
    broadcast();
    return { ok: true };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

function handleGatewayEvent(event: GatewayEventPayload): void {
  store.applyEvent(event);
  if (
    event.type === "approval_resolved" ||
    event.type === "permission_changed" ||
    event.type === "emergency_state_changed" ||
    (event.type === "task_step_update" && event.status !== "running")
  ) {
    scheduleAuditRefresh();
  }
  broadcast();
}

async function startGateway(): Promise<void> {
  if (host || settings.whitelist.length === 0) {
    return;
  }
  store.patch({ status: "connecting", statusMessage: "正在启动本地网关…" });
  broadcast();
  if (settings.gatewayToken === null) {
    settings = await configStore.update({ gatewayToken: randomBytes(32).toString("hex") });
  }
  const token = settings.gatewayToken ?? undefined;
  const runtimeFile = defaultRuntimeFilePath();
  const spawnHost = (port: number | undefined): DaemonHost => {
    host = new DaemonHost({
      whitelist: settings.whitelist,
      mode: settings.mode,
      runtimeFile,
      port,
      token,
      onLog: (line) => {
        if (line !== "") {
          console.log(`[daemon] ${line}`);
        }
      },
      onExit: () => {
        host = null;
        client?.close();
        client = null;
        if (!isQuitting) {
          store.patch({ status: "disconnected", statusMessage: "本地网关已退出" });
          broadcast();
        }
      },
    });
    return host;
  };

  try {
    let info;
    let current: DaemonHost | null = null;
    try {
      current = spawnHost(settings.gatewayPort ?? undefined);
      info = await current.start();
    } catch (error) {
      if (settings.gatewayPort === null) {
        throw error;
      }
      current?.kill();
      host = null;
      store.patch({ statusMessage: "固定端口被占用，改用随机端口重试…" });
      info = await spawnHost(undefined).start();
    }
    if (settings.gatewayPort !== info.port) {
      settings = await configStore.update({ gatewayPort: info.port, gatewayToken: info.token });
    }
    store.patch({
      runtime: { port: info.port, pid: info.pid },
      token: info.token,
      status: "connecting",
      statusMessage: "正在连接网关…",
    });
    client = new GatewayClient({
      port: info.port,
      token: info.token,
      onEvent: handleGatewayEvent,
      onStatus: (status, message) => {
        if (status === "connected") {
          store.patch({ status: "connected", statusMessage: undefined });
          void refreshAudit();
        } else if (status === "disconnected") {
          store.patch({ status: "disconnected", statusMessage: message ?? "网关连接已断开" });
        } else {
          store.patch({ status: "connecting" });
        }
        broadcast();
      },
    });
    client.connect();
    broadcast();
  } catch (error) {
    host = null;
    const message = error instanceof Error ? error.message : String(error);
    store.patch({ status: "disconnected", statusMessage: `网关启动失败：${message}` });
    notify("AI PC Bridge 网关启动失败", message);
    broadcast();
  }
}

async function setMode(mode: PermissionMode): Promise<ActionResult> {
  settings = await configStore.update({ mode });
  store.patch({ mode });
  if (client?.isConnected) {
    try {
      await client.request("permission.set", { mode });
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  }
  broadcast();
  return { ok: true };
}

async function addWhitelist(dir: string): Promise<ActionResult> {
  if (dir.trim() === "") {
    return { ok: false, message: "目录不能为空" };
  }
  settings = await configStore.update({ whitelist: [...settings.whitelist, dir] });
  store.patch({ whitelist: [...settings.whitelist] });
  if (client?.isConnected) {
    try {
      await client.request("whitelist.update", { add: [dir] });
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  } else {
    await startGateway();
  }
  broadcast();
  return { ok: true };
}

async function removeWhitelist(dir: string): Promise<ActionResult> {
  if (settings.whitelist.length <= 1) {
    return { ok: false, message: "至少需要保留一个授权目录" };
  }
  settings = await configStore.update({
    whitelist: settings.whitelist.filter((entry) => entry !== dir),
  });
  store.patch({ whitelist: [...settings.whitelist] });
  if (client?.isConnected) {
    try {
      await client.request("whitelist.update", { remove: [dir] });
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  }
  broadcast();
  return { ok: true };
}

async function emergencyStop(reason: string): Promise<ActionResult> {
  if (!client?.isConnected) {
    notify("AI PC Bridge", "网关未连接，无法触发急停");
    return { ok: false, message: "网关未连接" };
  }
  try {
    const result = await client.request<{ aborted: number; rejected: number }>("emergency.stop", {
      reason,
    });
    notify("AI PC Bridge 已急停", `已中止 ${result.aborted} 个任务，拒绝 ${result.rejected} 个审批`);
    return { ok: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    notify("AI PC Bridge 急停失败", message);
    return { ok: false, message };
  }
}

async function emergencyReset(): Promise<ActionResult> {
  if (!client?.isConnected) {
    return { ok: false, message: "网关未连接" };
  }
  try {
    await client.request("emergency.reset");
    return { ok: true };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

async function simulateApproval(): Promise<ActionResult> {
  if (!client?.isConnected) {
    return { ok: false, message: "网关未连接，请先添加白名单目录并等待连接" };
  }
  const current = snapshot();
  if (current.mode === "readonly") {
    return {
      ok: false,
      message: "当前为「只看」档，不会触发审批；请先切换到「帮我干活」或「完全放手」",
    };
  }
  const cwd = current.whitelist[0];
  if (!cwd) {
    return { ok: false, message: "请先添加白名单目录" };
  }
  void client
    .request("tool.call", { tool: "shell_run", args: { command: SIMULATED_COMMAND, cwd } })
    .catch(() => {
      // 审批被拒绝 / 接管 / 急停时工具调用会抛错，这里无需处理
    });
  return { ok: true, message: "已发起模拟高危命令，请在右下角弹窗中审批" };
}

function openPanel(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    mainWindow = createMainWindow(normalIcon());
    attachMainWindowHandlers(mainWindow);
  }
  mainWindow.show();
  mainWindow.focus();
}

function attachMainWindowHandlers(window: BrowserWindow): void {
  window.on("close", (event) => {
    if (!isQuitting) {
      event.preventDefault();
      window.hide();
    }
  });
}

async function quitApp(): Promise<void> {
  if (isQuitting) {
    return;
  }
  isQuitting = true;
  try {
    if (client?.isConnected) {
      await client.request("system.shutdown").catch(() => undefined);
      if (host) {
        await host.waitForExit(4000);
      }
    }
  } finally {
    client?.close();
    client = null;
    host?.kill();
    host = null;
    closePairingWindow();
    globalShortcut.unregisterAll();
    if (broadcastTimer) {
      clearTimeout(broadcastTimer);
      broadcastTimer = null;
    }
    if (auditTimer) {
      clearTimeout(auditTimer);
      auditTimer = null;
    }
    app.quit();
  }
}

function registerIpc(): void {
  ipcMain.handle(IPC_CHANNELS.getSnapshot, () => snapshot());
  ipcMain.handle(IPC_CHANNELS.setMode, (_event, mode: PermissionMode) => setMode(mode));
  ipcMain.handle(IPC_CHANNELS.pickDirectory, async () => {
    const result = await dialog.showOpenDialog({
      title: "选择允许 AI 访问的文件夹",
      properties: ["openDirectory", "createDirectory"],
    });
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });
  ipcMain.handle(IPC_CHANNELS.addWhitelist, (_event, dir: string) => addWhitelist(dir));
  ipcMain.handle(IPC_CHANNELS.removeWhitelist, (_event, dir: string) => removeWhitelist(dir));
  ipcMain.handle(
    IPC_CHANNELS.resolveApproval,
    async (_event, approvalId: string, decision: "approve_once" | "deny" | "takeover") => {
      if (!client?.isConnected) {
        return { ok: false, message: "网关未连接" } satisfies ActionResult;
      }
      try {
        await client.request("approval.resolve", { approvalId, decision });
        return { ok: true } satisfies ActionResult;
      } catch (error) {
        return {
          ok: false,
          message: error instanceof Error ? error.message : String(error),
        } satisfies ActionResult;
      }
    },
  );
  ipcMain.handle(IPC_CHANNELS.emergencyStop, () => emergencyStop("主面板触发急停"));
  ipcMain.handle(IPC_CHANNELS.emergencyReset, () => emergencyReset());
  ipcMain.handle(IPC_CHANNELS.copyToken, async () => {
    const token = snapshot().token;
    if (!token) {
      return { ok: false, message: "网关未启动，暂无配对 Token" } satisfies ActionResult;
    }
    clipboard.writeText(token);
    if ((await clipboard.readText()) !== token) {
      return { ok: false, message: "写入剪贴板失败，请检查剪贴板权限后重试" } satisfies ActionResult;
    }
    return { ok: true, message: "配对 Token 已复制到剪贴板" } satisfies ActionResult;
  });
  ipcMain.handle(IPC_CHANNELS.startPairing, async () => {
    const result = await openPairingWindow(() => {
      const current = snapshot();
      return current.runtime && current.token
        ? { port: current.runtime.port, token: current.token }
        : null;
    });
    if (!result.ok) {
      return { ok: false, message: result.message } satisfies ActionResult;
    }
    return {
      ok: true,
      message: "自动配对窗口已开启（60 秒）：请在扩展弹窗点「自动配对」",
    } satisfies ActionResult;
  });
  ipcMain.handle(IPC_CHANNELS.simulateApproval, () => simulateApproval());
  ipcMain.handle(IPC_CHANNELS.refreshAudit, () => refreshAudit());
}

async function bootstrap(): Promise<void> {
  settings = await configStore.load();
  const hotkey = registerEmergencyHotkey(
    settings.emergencyAccelerator,
    (accelerator, callback) => globalShortcut.register(accelerator, callback),
    () => void emergencyStop("全局快捷键触发急停"),
  );
  store = new DesktopStore({
    mode: settings.mode,
    whitelist: settings.whitelist,
    hotkey,
  });
  if (!hotkey.registered && hotkey.message) {
    notify("AI PC Bridge 快捷键不可用", hotkey.message);
  }

  registerIpc();

  tray = new Tray(nativeImage.createFromBuffer(createIconPng(32)));
  tray.on("click", () => openPanel());
  refreshTray();

  const smokeExitMs = Number(process.env.AI_PC_BRIDGE_SMOKE_EXIT_MS ?? "");
  if (Number.isFinite(smokeExitMs) && smokeExitMs > 0) {
    console.log(`[smoke] ${smokeExitMs}ms 后自动优雅退出`);
    setTimeout(() => {
      void quitApp();
    }, smokeExitMs).unref();
  }

  mainWindow = createMainWindow(normalIcon());
  attachMainWindowHandlers(mainWindow);

  if (settings.whitelist.length === 0) {
    store.patch({
      status: "unconfigured",
      statusMessage: "请先在主面板添加允许 AI 访问的文件夹",
    });
    broadcast();
    mainWindow.show();
    return;
  }
  await startGateway();
}

app.on("window-all-closed", () => {
  // 关闭窗口只隐藏到托盘，进程保持运行
});

app.on("activate", () => openPanel());

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => openPanel());
  void app.whenReady().then(bootstrap);
}
