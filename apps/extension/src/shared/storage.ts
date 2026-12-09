import type { KeyValueStorage } from "../protocol/state.js";

export const CONFIG_KEY = "pc-bridge:config";
export const UI_STATE_KEY = "pc-bridge:ui";

export const MIN_PORT = 1;
export const MAX_PORT = 65535;

export interface BridgeConfig {
  port: number;
  token: string;
}

export interface UiState {
  enabled: boolean;
  disconnected: boolean;
}

export function normalizeConfig(value: unknown): BridgeConfig | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }
  const record = value as Partial<BridgeConfig>;
  const port = record.port;
  const token = record.token;
  if (typeof port !== "number" || !Number.isInteger(port) || port < MIN_PORT || port > MAX_PORT) {
    return null;
  }
  if (typeof token !== "string" || token.trim() === "") {
    return null;
  }
  return { port, token: token.trim() };
}

export function normalizeUiState(value: unknown): UiState {
  if (typeof value !== "object" || value === null) {
    return { enabled: false, disconnected: false };
  }
  const record = value as Partial<UiState>;
  return { enabled: record.enabled === true, disconnected: record.disconnected === true };
}

export function createChromeStorage(area: chrome.storage.StorageArea): KeyValueStorage {
  return {
    async get<T>(key: string): Promise<T | undefined> {
      const result = await area.get(key);
      return result[key] as T | undefined;
    },
    async set(key: string, value: unknown): Promise<void> {
      await area.set({ [key]: value });
    },
  };
}

export async function loadConfig(storage: KeyValueStorage): Promise<BridgeConfig | null> {
  return normalizeConfig(await storage.get<unknown>(CONFIG_KEY));
}

export async function saveConfig(storage: KeyValueStorage, config: BridgeConfig): Promise<void> {
  await storage.set(CONFIG_KEY, config);
}

export async function loadUiState(storage: KeyValueStorage): Promise<UiState> {
  return normalizeUiState(await storage.get<unknown>(UI_STATE_KEY));
}

export async function saveUiState(storage: KeyValueStorage, state: UiState): Promise<void> {
  await storage.set(UI_STATE_KEY, state);
}
