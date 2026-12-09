import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import path from "node:path";
import type { PermissionMode } from "@ai-pc-bridge/shared";
import type { Locale } from "../shared/locale.js";

export function defaultRuntimeFilePath(): string {
  return (
    process.env.AI_PC_BRIDGE_RUNTIME_FILE ??
    path.join(homedir(), ".ai-pc-bridge", "runtime.json")
  );
}

export interface DaemonRuntimeInfo {
  host: string;
  port: number;
  token: string;
  pid: number;
  startedAt: string;
  version: string;
}

export interface DaemonHostOptions {
  whitelist: string[];
  mode: PermissionMode;
  runtimeFile: string;
  port?: number;
  token?: string;
  locale?: Locale;
  onLog?: (line: string) => void;
  onExit?: (code: number | null) => void;
}

const START_TIMEOUT_MS = 20_000;
const POLL_INTERVAL_MS = 150;

function resourcesPath(): string | null {
  const value = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  return typeof value === "string" && value !== "" ? value : null;
}

export function resolveDaemonCli(): string {
  const override = process.env.AI_PC_BRIDGE_DAEMON_CLI;
  if (override !== undefined && override.trim() !== "" && existsSync(override)) {
    return override;
  }
  const resources = resourcesPath();
  if (resources !== null) {
    const packaged = path.join(resources, "daemon", "gateway.mjs");
    if (existsSync(packaged)) {
      return packaged;
    }
  }
  const require = createRequire(import.meta.url);
  const packageJson = require.resolve("@ai-pc-bridge/daemon/package.json");
  return path.join(path.dirname(packageJson), "dist", "cli", "gateway.js");
}

function resolveSidecarExeEnv(): Record<string, string> {
  const resources = resourcesPath();
  if (resources === null) {
    return {};
  }
  const exe = path.join(resources, "sidecar", "uia_bridge.exe");
  return existsSync(exe) ? { PC_BRIDGE_UIA_EXE: exe } : {};
}

async function readRuntimeInfo(filePath: string): Promise<DaemonRuntimeInfo | null> {
  try {
    const content = await readFile(filePath, "utf8");
    const parsed = JSON.parse(content) as DaemonRuntimeInfo;
    if (typeof parsed.port !== "number" || typeof parsed.token !== "string") {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export class DaemonHost {
  private child: ChildProcess | null = null;
  private readonly options: DaemonHostOptions;

  constructor(options: DaemonHostOptions) {
    this.options = options;
  }

  get pid(): number | null {
    return this.child?.pid ?? null;
  }

  get running(): boolean {
    return this.child !== null && this.child.exitCode === null;
  }

  async start(): Promise<DaemonRuntimeInfo> {
    if (this.child) {
      throw new Error(this.options.locale === "en" ? "Daemon is already running" : "daemon 已在运行");
    }
    const child = spawn(process.execPath, [resolveDaemonCli()], {
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: "1",
        AI_PC_BRIDGE_WHITELIST: this.options.whitelist.join(path.delimiter),
        AI_PC_BRIDGE_MODE: this.options.mode,
        AI_PC_BRIDGE_LOCALE: this.options.locale ?? "zh",
        AI_PC_BRIDGE_RUNTIME_FILE: this.options.runtimeFile,
        ...(this.options.port !== undefined ? { AI_PC_BRIDGE_PORT: String(this.options.port) } : {}),
        ...(this.options.token !== undefined ? { AI_PC_BRIDGE_TOKEN: this.options.token } : {}),
        ...resolveSidecarExeEnv(),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.child = child;

    child.stdout?.on("data", (chunk: Buffer) => this.options.onLog?.(chunk.toString("utf8").trim()));
    child.stderr?.on("data", (chunk: Buffer) => this.options.onLog?.(chunk.toString("utf8").trim()));
    child.on("exit", (code) => {
      this.child = null;
      this.options.onExit?.(code);
    });

    const deadline = Date.now() + START_TIMEOUT_MS;
    for (;;) {
      if (!this.child) {
        throw new Error(this.options.locale === "en" ? "Daemon failed to start: process exited" : "daemon 启动失败：进程已退出");
      }
      const info = await readRuntimeInfo(this.options.runtimeFile);
      if (info && info.pid === child.pid) {
        return info;
      }
      if (Date.now() > deadline) {
        this.kill();
        throw new Error(this.options.locale === "en" ? "Daemon start timed out: runtime.json not found" : "daemon 启动超时：未检测到 runtime.json");
      }
      await delay(POLL_INTERVAL_MS);
    }
  }

  async waitForExit(timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (this.child && Date.now() < deadline) {
      await delay(100);
    }
    return this.child === null;
  }

  kill(): void {
    if (this.child) {
      this.child.kill();
      this.child = null;
    }
  }
}
