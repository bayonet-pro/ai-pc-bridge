import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import type { Interface } from "node:readline";
import { fileURLToPath } from "node:url";
import { BridgeError } from "../errors.js";
import type { BridgeErrorCode } from "../errors.js";

export const SIDECAR_SCRIPT_ENV = "PC_BRIDGE_UIA_SCRIPT";
export const SIDECAR_PYTHON_ENV = "PC_BRIDGE_UIA_PYTHON";
export const SIDECAR_EXE_ENV = "PC_BRIDGE_UIA_EXE";

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_LOG_TAIL = 2_000;
const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));

export interface DesktopSidecarOptions {
  platform?: NodeJS.Platform;
  scriptPath?: string;
  pythonPath?: string;
  exePath?: string;
  command?: string;
  args?: readonly string[];
  defaultTimeoutMs?: number;
  onLog?: (line: string) => void;
}

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
  timer: NodeJS.Timeout;
  method: string;
}

interface SidecarFrame {
  id?: unknown;
  result?: unknown;
  error?: { code?: unknown; message?: unknown };
}

export function findSidecarScript(startDir: string = MODULE_DIR): string | null {
  let current = path.resolve(startDir);
  for (let depth = 0; depth < 10; depth += 1) {
    const candidate = path.join(current, "sidecars", "win-uia", "uia_bridge.py");
    if (existsSync(candidate)) {
      return candidate;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  return null;
}

const EXE_RELATIVE_CANDIDATES = [
  path.join("sidecar", "uia_bridge.exe"),
  path.join("..", "sidecar", "uia_bridge.exe"),
  path.join("sidecars", "win-uia", "dist", "uia_bridge.exe"),
  path.join("sidecars", "win-uia", "uia_bridge.exe"),
];

export function resourcesPathOf(): string | null {
  const value = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  return typeof value === "string" && value !== "" ? value : null;
}

export function findSidecarExe(
  startDir: string = MODULE_DIR,
  envOverride: string | undefined = process.env[SIDECAR_EXE_ENV],
  resourcesPath: string | null = resourcesPathOf(),
): string | null {
  if (envOverride !== undefined && envOverride.trim() !== "" && existsSync(envOverride)) {
    return envOverride;
  }
  if (resourcesPath !== null) {
    const packaged = path.join(resourcesPath, "sidecar", "uia_bridge.exe");
    if (existsSync(packaged)) {
      return packaged;
    }
  }
  let current = path.resolve(startDir);
  for (let depth = 0; depth < 10; depth += 1) {
    for (const relative of EXE_RELATIVE_CANDIDATES) {
      const candidate = path.join(current, relative);
      if (existsSync(candidate)) {
        return candidate;
      }
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  return null;
}

function resolvePython(scriptPath: string, override?: string): string {
  if (override && override.trim() !== "") {
    return override;
  }
  const dir = path.dirname(scriptPath);
  const candidates =
    process.platform === "win32"
      ? [path.join(dir, ".venv", "Scripts", "python.exe")]
      : [path.join(dir, ".venv", "bin", "python3"), path.join(dir, ".venv", "bin", "python")];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return process.platform === "win32" ? "python" : "python3";
}

function mapSidecarError(code: unknown, message: unknown): BridgeError {
  const text = typeof message === "string" && message !== "" ? message : "桌面侧车调用失败";
  const label = typeof code === "string" && code !== "" ? code : "UIA_ERROR";
  let mapped: BridgeErrorCode = "IO_ERROR";
  if (label === "NOT_FOUND" || label === "WINDOW_NOT_FOUND" || label === "CONTROL_NOT_FOUND") {
    mapped = "NOT_FOUND";
  } else if (label === "INVALID_ARGUMENT" || label === "PATTERN_UNAVAILABLE") {
    mapped = "INVALID_ARGUMENT";
  }
  return new BridgeError(mapped, `桌面操作失败（${label}）：${text}`);
}

export class DesktopSidecar {
  private readonly options: DesktopSidecarOptions;
  private readonly defaultTimeoutMs: number;
  private child: ChildProcessWithoutNullStreams | null = null;
  private stdoutLines: Interface | null = null;
  private stderrLines: Interface | null = null;
  private readonly pending = new Map<number, PendingCall>();
  private nextId = 1;
  private stderrTail = "";

  constructor(options: DesktopSidecarOptions = {}) {
    this.options = options;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  get running(): boolean {
    return this.child !== null;
  }

  async call<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    options: { timeoutMs?: number } = {},
  ): Promise<T> {
    const platform = this.options.platform ?? process.platform;
    if (platform !== "win32" && this.options.command === undefined) {
      throw new BridgeError(
        "SIDECAR_UNAVAILABLE",
        `桌面控件自动化仅支持 Windows（当前平台：${platform}），请改用文件/网页工具`,
      );
    }
    const child = this.ensureChild();
    const id = this.nextId;
    this.nextId += 1;
    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new BridgeError("IO_ERROR", `桌面侧车调用超时（${method}，${timeoutMs}ms）`));
        this.disposeChild("调用超时，已重启侧车");
      }, timeoutMs);
      timer.unref();
      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
        method,
      });
      try {
        child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
      } catch (error) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(
          new BridgeError(
            "SIDECAR_UNAVAILABLE",
            `无法写入桌面侧车：${error instanceof Error ? error.message : String(error)}`,
          ),
        );
      }
    });
  }

  killNow(): void {
    const child = this.child;
    this.child = null;
    this.closeReaders();
    if (child) {
      try {
        child.kill();
      } catch {
        // 忽略
      }
    }
  }

  async dispose(): Promise<void> {
    const child = this.child;
    this.failAll(new BridgeError("ABORTED", "桌面侧车已关闭"));
    this.child = null;
    this.closeReaders();
    if (child === null || child.exitCode !== null) {
      return;
    }
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = (): void => {
        if (settled) {
          return;
        }
        settled = true;
        resolve();
      };
      child.once("exit", finish);
      try {
        child.kill();
      } catch {
        finish();
      }
      setTimeout(finish, 3_000).unref();
    });
  }

  private ensureChild(): ChildProcessWithoutNullStreams {
    if (this.child !== null) {
      return this.child;
    }
    let command = this.options.command;
    let args = [...(this.options.args ?? [])];
    if (command === undefined) {
      const exeCandidate = this.options.exePath ?? findSidecarExe();
      const exePath =
        exeCandidate !== null && existsSync(exeCandidate) ? exeCandidate : null;
      if (exePath !== null) {
        command = exePath;
        args = [];
      } else {
        const scriptPath =
          this.options.scriptPath ??
          process.env[SIDECAR_SCRIPT_ENV] ??
          findSidecarScript();
        if (scriptPath === null || scriptPath === undefined || !existsSync(scriptPath)) {
          throw new BridgeError(
            "SIDECAR_UNAVAILABLE",
            "缺少桌面侧车：未找到打包后的 uia_bridge.exe 或开发脚本 sidecars/win-uia/uia_bridge.py；可用 PC_BRIDGE_UIA_EXE / PC_BRIDGE_UIA_SCRIPT 指定路径",
          );
        }
        command = resolvePython(
          scriptPath,
          this.options.pythonPath ?? process.env[SIDECAR_PYTHON_ENV],
        );
        args = [scriptPath];
      }
    }

    this.stderrTail = "";
    const child = spawn(command, args, {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      env: {
        ...process.env,
        PYTHONIOENCODING: "utf-8",
        PYTHONUNBUFFERED: "1",
        PYTHONUTF8: "1",
      },
    });
    this.child = child;

    child.on("error", (error) => {
      if (this.child === child) {
        this.handleChildLoss(`桌面侧车启动失败：${error.message}`);
      }
    });
    child.on("exit", (code, signal) => {
      if (this.child !== child) {
        return;
      }
      const tail = this.stderrTail.trim();
      const missingDependency =
        tail.includes("No module named 'uiautomation'") || tail.includes("No module named 'PIL'");
      const hint = missingDependency
        ? "（本机 Python 缺少侧车依赖：请用 sidecars/win-uia/.venv 解释器，或执行 python -m pip install -r sidecars/win-uia/requirements.txt；打包版请使用内置 uia_bridge.exe）"
        : "";
      this.handleChildLoss(
        `桌面侧车已退出（code=${code ?? "null"}, signal=${signal ?? "null"}）${
          tail === "" ? "" : `：${tail}`
        }${hint}`,
      );
    });
    child.stdin.on("error", () => {
      // 子进程退出时写入会失败，由 exit 事件统一处理
    });

    this.stdoutLines = createInterface({ input: child.stdout });
    this.stdoutLines.on("line", (line) => this.handleLine(line));
    this.stderrLines = createInterface({ input: child.stderr });
    this.stderrLines.on("line", (line) => this.handleStderr(line));

    return child;
  }

  private handleLine(line: string): void {
    const trimmed = line.trim();
    if (trimmed === "") {
      return;
    }
    let frame: SidecarFrame;
    try {
      frame = JSON.parse(trimmed) as SidecarFrame;
    } catch {
      this.options.onLog?.(`[sidecar] 非协议输出：${trimmed.slice(0, 200)}`);
      return;
    }
    if (typeof frame.id !== "number") {
      return;
    }
    const entry = this.pending.get(frame.id);
    if (entry === undefined) {
      return;
    }
    this.pending.delete(frame.id);
    clearTimeout(entry.timer);
    if (frame.error !== undefined) {
      entry.reject(mapSidecarError(frame.error.code, frame.error.message));
    } else {
      entry.resolve(frame.result);
    }
  }

  private handleStderr(line: string): void {
    if (line.trim() === "") {
      return;
    }
    this.stderrTail = `${this.stderrTail}${line}\n`.slice(-MAX_LOG_TAIL);
    this.options.onLog?.(line);
  }

  private handleChildLoss(reason: string): void {
    if (this.child === null) {
      return;
    }
    this.child = null;
    this.closeReaders();
    this.failAll(new BridgeError("SIDECAR_UNAVAILABLE", reason));
  }

  private disposeChild(reason: string): void {
    const child = this.child;
    this.child = null;
    this.closeReaders();
    this.failAll(new BridgeError("SIDECAR_UNAVAILABLE", reason));
    if (child) {
      try {
        child.kill();
      } catch {
        // 忽略
      }
    }
  }

  private failAll(error: BridgeError): void {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.pending.clear();
  }

  private closeReaders(): void {
    this.stdoutLines?.close();
    this.stdoutLines = null;
    this.stderrLines?.close();
    this.stderrLines = null;
  }
}
