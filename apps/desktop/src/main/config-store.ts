import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type { PermissionMode } from "@ai-pc-bridge/shared";
import { DEFAULT_EMERGENCY_ACCELERATOR, resolveAccelerator } from "./hotkey.js";

export interface DesktopConfig {
  mode: PermissionMode;
  whitelist: string[];
  emergencyAccelerator: string;
  gatewayPort: number | null;
  gatewayToken: string | null;
  autoApproveHighRisk: boolean;
}

export const DEFAULT_CONFIG: DesktopConfig = {
  mode: "assist",
  whitelist: [],
  emergencyAccelerator: DEFAULT_EMERGENCY_ACCELERATOR,
  gatewayPort: null,
  gatewayToken: null,
  autoApproveHighRisk: false,
};

const MODES: readonly PermissionMode[] = ["readonly", "assist", "auto"];

export function configFilePath(): string {
  return (
    process.env.AI_PC_BRIDGE_DESKTOP_CONFIG ??
    path.join(homedir(), ".ai-pc-bridge", "desktop-config.json")
  );
}

export function normalizeConfig(raw: unknown): DesktopConfig {
  if (typeof raw !== "object" || raw === null) {
    return { ...DEFAULT_CONFIG, whitelist: [] };
  }
  const record = raw as Record<string, unknown>;
  const mode = MODES.includes(record.mode as PermissionMode)
    ? (record.mode as PermissionMode)
    : DEFAULT_CONFIG.mode;
  const whitelist: string[] = [];
  if (Array.isArray(record.whitelist)) {
    for (const entry of record.whitelist) {
      if (typeof entry !== "string" || entry.trim() === "") {
        continue;
      }
      const value = entry.trim();
      const duplicated = whitelist.some(
        (existing) =>
          process.platform === "win32"
            ? existing.toLowerCase() === value.toLowerCase()
            : existing === value,
      );
      if (!duplicated) {
        whitelist.push(value);
      }
    }
  }
  const emergencyAccelerator =
    typeof record.emergencyAccelerator === "string"
      ? resolveAccelerator(record.emergencyAccelerator)
      : DEFAULT_CONFIG.emergencyAccelerator;
  const gatewayPort =
    typeof record.gatewayPort === "number" &&
    Number.isInteger(record.gatewayPort) &&
    record.gatewayPort > 0 &&
    record.gatewayPort <= 65535
      ? record.gatewayPort
      : null;
  const gatewayToken =
    typeof record.gatewayToken === "string" && /^[0-9a-f]{32,}$/i.test(record.gatewayToken.trim())
      ? record.gatewayToken.trim()
      : null;
  const autoApproveHighRisk =
    typeof record.autoApproveHighRisk === "boolean" ? record.autoApproveHighRisk : false;
  return {
    mode,
    whitelist,
    emergencyAccelerator,
    gatewayPort,
    gatewayToken,
    autoApproveHighRisk,
  };
}

export class ConfigStore {
  private readonly filePath: string;
  private cache: DesktopConfig | null = null;

  constructor(filePath = configFilePath()) {
    this.filePath = filePath;
  }

  get path(): string {
    return this.filePath;
  }

  async load(): Promise<DesktopConfig> {
    try {
      const content = await readFile(this.filePath, "utf8");
      this.cache = normalizeConfig(JSON.parse(content));
    } catch {
      this.cache = normalizeConfig({});
    }
    return { ...this.cache, whitelist: [...this.cache.whitelist] };
  }

  async save(config: DesktopConfig): Promise<DesktopConfig> {
    const normalized = normalizeConfig(config);
    await mkdir(path.dirname(this.filePath), { recursive: true });
    await writeFile(this.filePath, `${JSON.stringify(normalized, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    this.cache = normalized;
    return { ...normalized, whitelist: [...normalized.whitelist] };
  }

  async update(patch: Partial<DesktopConfig>): Promise<DesktopConfig> {
    const current = this.cache ?? (await this.load());
    return this.save({ ...current, ...patch });
  }
}
