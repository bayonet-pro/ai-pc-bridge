import type { DesktopApi } from "../shared/ipc";

declare global {
  interface Window {
    bridge: DesktopApi;
  }
}

export {};
