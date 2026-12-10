import { contextBridge, ipcRenderer } from "electron";
import type { IpcRendererEvent } from "electron";
import { IPC_CHANNELS } from "../shared/ipc.js";
import type { ActionResult, DesktopApi, DesktopSnapshot } from "../shared/ipc.js";

const invoke = <T>(channel: string, ...args: unknown[]): Promise<T> =>
  ipcRenderer.invoke(channel, ...args) as Promise<T>;

const api: DesktopApi = {
  getSnapshot: () => invoke<DesktopSnapshot>(IPC_CHANNELS.getSnapshot),
  onSnapshot: (listener) => {
    const handler = (_event: IpcRendererEvent, snapshot: DesktopSnapshot): void => {
      listener(snapshot);
    };
    ipcRenderer.on(IPC_CHANNELS.snapshot, handler);
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.snapshot, handler);
    };
  },
  setMode: (mode) => invoke<ActionResult>(IPC_CHANNELS.setMode, mode),
  pickDirectory: () => invoke<string | null>(IPC_CHANNELS.pickDirectory),
  addWhitelist: (dir) => invoke<ActionResult>(IPC_CHANNELS.addWhitelist, dir),
  removeWhitelist: (dir) => invoke<ActionResult>(IPC_CHANNELS.removeWhitelist, dir),
  resolveApproval: (approvalId, decision) =>
    invoke<ActionResult>(IPC_CHANNELS.resolveApproval, approvalId, decision),
  emergencyStop: () => invoke<ActionResult>(IPC_CHANNELS.emergencyStop),
  emergencyReset: () => invoke<ActionResult>(IPC_CHANNELS.emergencyReset),
  copyToken: () => invoke<ActionResult>(IPC_CHANNELS.copyToken),
  startPairing: () => invoke<ActionResult>(IPC_CHANNELS.startPairing),
  simulateApproval: () => invoke<ActionResult>(IPC_CHANNELS.simulateApproval),
  refreshAudit: () => invoke<ActionResult>(IPC_CHANNELS.refreshAudit),
  setAutoLaunch: (enabled) => invoke<ActionResult>(IPC_CHANNELS.setAutoLaunch, enabled),
  setAutoApproveHighRisk: (enabled) =>
    invoke<ActionResult>(IPC_CHANNELS.setAutoApproveHighRisk, enabled),
};

contextBridge.exposeInMainWorld("bridge", api);
