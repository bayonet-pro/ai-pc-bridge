import { spawn } from "node:child_process";
import { BridgeError } from "../errors.js";

export interface ShellRunOptions {
  command: string;
  cwd: string;
  timeoutMs: number;
  maxOutputBytes: number;
  signal?: AbortSignal;
}

export interface ShellRunOutcome {
  exitCode: number | null;
  terminationSignal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  stdoutBytes: number;
  stderrBytes: number;
  truncated: boolean;
  timedOut: boolean;
  aborted: boolean;
  durationMs: number;
}

const isWindows = process.platform === "win32";

function buildEnvironment(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
    PYTHONIOENCODING: "utf-8",
    PYTHONUTF8: "1",
    NO_COLOR: "1",
    TERM: "dumb",
  };
}

interface OutputSink {
  push(chunk: Buffer): void;
  finish(): { text: string; totalBytes: number; truncated: boolean };
}

function decodeOutput(buffer: Buffer): string {
  const withoutBom =
    buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf
      ? buffer.subarray(3)
      : buffer;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(withoutBom);
  } catch {
    if (isWindows) {
      try {
        return new TextDecoder("gbk").decode(withoutBom);
      } catch {
        /* 无 GBK 解码能力时退回 latin1 */
      }
    }
    return withoutBom.toString("latin1");
  }
}

function createSink(limitBytes: number): OutputSink {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  let storedBytes = 0;
  return {
    push(chunk: Buffer): void {
      totalBytes += chunk.length;
      if (storedBytes < limitBytes) {
        const take = Math.min(limitBytes - storedBytes, chunk.length);
        chunks.push(chunk.subarray(0, take));
        storedBytes += take;
      }
    },
    finish() {
      return {
        text: decodeOutput(Buffer.concat(chunks)),
        totalBytes,
        truncated: totalBytes > storedBytes,
      };
    },
  };
}

export function killProcessTree(pid: number): void {
  if (isWindows) {
    const killer = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
      windowsHide: true,
      stdio: "ignore",
    });
    killer.on("error", () => undefined);
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
    return;
  } catch {
    /* 进程组可能已退出，退回单进程强杀 */
  }
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    /* 进程已不存在 */
  }
}

export function runShellCommand(options: ShellRunOptions): Promise<ShellRunOutcome> {
  if (options.signal?.aborted) {
    return Promise.resolve({
      exitCode: null,
      terminationSignal: null,
      stdout: "",
      stderr: "",
      stdoutBytes: 0,
      stderrBytes: 0,
      truncated: false,
      timedOut: false,
      aborted: true,
      durationMs: 0,
    });
  }
  const startedAt = performance.now();
  const wrappedCommand = isWindows ? `chcp 65001>nul & ${options.command}` : options.command;
  const child = spawn(wrappedCommand, {
    cwd: options.cwd,
    env: buildEnvironment(),
    windowsHide: true,
    detached: !isWindows,
    shell: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const stdoutSink = createSink(options.maxOutputBytes);
  const stderrSink = createSink(options.maxOutputBytes);
  child.stdout.on("data", (chunk: Buffer) => stdoutSink.push(chunk));
  child.stderr.on("data", (chunk: Buffer) => stderrSink.push(chunk));

  let exitCode: number | null = null;
  let terminationSignal: NodeJS.Signals | null = null;
  let timedOut = false;
  let aborted = false;

  const buildOutcome = (): ShellRunOutcome => {
    const stdout = stdoutSink.finish();
    const stderr = stderrSink.finish();
    return {
      exitCode,
      terminationSignal,
      stdout: stdout.text,
      stderr: stderr.text,
      stdoutBytes: stdout.totalBytes,
      stderrBytes: stderr.totalBytes,
      truncated: stdout.truncated || stderr.truncated,
      timedOut,
      aborted,
      durationMs: Math.round(performance.now() - startedAt),
    };
  };

  return new Promise<ShellRunOutcome>((resolve, reject) => {
    let settled = false;
    let forceTimer: NodeJS.Timeout | undefined;

    const finish = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeoutTimer);
      if (forceTimer) {
        clearTimeout(forceTimer);
      }
      options.signal?.removeEventListener("abort", handleAbort);
      resolve(buildOutcome());
    };

    const requestKill = (): void => {
      if (child.pid !== undefined) {
        killProcessTree(child.pid);
      }
      if (!forceTimer) {
        forceTimer = setTimeout(finish, 5000);
      }
    };

    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      requestKill();
    }, options.timeoutMs);

    const handleAbort = (): void => {
      aborted = true;
      requestKill();
    };
    options.signal?.addEventListener("abort", handleAbort, { once: true });
    if (options.signal?.aborted) {
      handleAbort();
    }

    child.on("error", (error) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeoutTimer);
      if (forceTimer) {
        clearTimeout(forceTimer);
      }
      options.signal?.removeEventListener("abort", handleAbort);
      reject(new BridgeError("IO_ERROR", `命令启动失败: ${error.message}`));
    });

    child.on("close", (code, signal) => {
      exitCode = code;
      terminationSignal = signal;
      finish();
    });
  });
}
