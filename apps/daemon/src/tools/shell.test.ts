import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeTempDir, removeTempDir } from "../testing/temp.js";
import { createToolContext, executeTool } from "./index.js";
import type { ToolContext } from "./types.js";

const isWindows = process.platform === "win32";

interface ShellRunData {
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  risk: { riskLevel: string; highRisk: boolean; matches: Array<{ id: string }> };
  stdout: string;
  stderr: string;
  truncated?: boolean;
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const longSleepCommand = isWindows
  ? "powershell -NoProfile -Command Start-Sleep -Seconds 20"
  : "sleep 20";

describe("shell_run 工具", () => {
  let base = "";
  let work = "";
  let ctx: ToolContext;

  beforeAll(async () => {
    base = await makeTempDir();
    work = path.join(base, "work");
    await mkdir(work, { recursive: true });
    ctx = createToolContext([work], { snapshotDir: path.join(base, "snapshots"), deniedPaths: [] });
  });

  afterAll(async () => {
    if (base) {
      await removeTempDir(base);
    }
  });

  it("执行常规命令并返回低风险结果", async () => {
    const result = await executeTool("shell_run", { command: "echo hello" }, ctx);
    const data = result.data as ShellRunData;
    expect(data.exitCode).toBe(0);
    expect(data.risk.riskLevel).toBe("low");
    expect(data.stdout).toContain("hello");
  });

  it.skipIf(!isWindows)("Windows 下默认以 UTF-8 输出中文", async () => {
    const result = await executeTool("shell_run", { command: "echo 中文输出测试" }, ctx);
    const data = result.data as ShellRunData;
    expect(data.stdout).toContain("中文输出测试");
  });

  it("高危命令会被独立风险评估标记（本步不做权限拦截）", async () => {
    const result = await executeTool(
      "shell_run",
      { command: "echo Remove-Item -Recurse" },
      ctx,
    );
    const data = result.data as ShellRunData;
    expect(data.risk.highRisk).toBe(true);
    expect(data.risk.matches.map((match) => match.id)).toContain(
      "powershell-remove-item-recurse",
    );
  });

  it("未指定 cwd 时默认使用第一个授权目录", async () => {
    const result = await executeTool("shell_run", { command: "cd" }, ctx);
    const data = result.data as ShellRunData;
    expect(data.stdout.trim().toLowerCase().endsWith("work")).toBe(true);
  });

  it("cwd 超出白名单会被拒绝", async () => {
    await expect(
      executeTool("shell_run", { command: "echo hi", cwd: path.join(work, "..") }, ctx),
    ).rejects.toMatchObject({ code: "PATH_NOT_ALLOWED" });
  });

  it("输出超出上限时截断", async () => {
    const command = isWindows
      ? "for /L %i in (1,1,300) do @echo 0123456789012345678901234567890123456789"
      : "seq 1 3000";
    const result = await executeTool("shell_run", { command, maxOutputBytes: 1024 }, ctx);
    expect(result.truncated).toBe(true);
    const data = result.data as ShellRunData;
    expect(Buffer.byteLength(data.stdout, "utf8")).toBeLessThanOrEqual(1024);
  });

  it("超时后强制杀整棵进程树（孙进程不应残留）", async () => {
    const scriptPath = path.join(work, "spawn-child.cjs");
    await writeFile(
      scriptPath,
      [
        'const { spawn } = require("node:child_process");',
        'const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });',
        'console.log("CHILD=" + child.pid);',
        "setTimeout(() => {}, 600000);",
      ].join("\n"),
      "utf8",
    );
    const result = await executeTool(
      "shell_run",
      { command: `node "${scriptPath}"`, timeoutMs: 2500 },
      ctx,
    );
    const data = result.data as ShellRunData;
    expect(data.timedOut).toBe(true);
    const match = /CHILD=(\d+)/.exec(data.stdout);
    expect(match).not.toBeNull();
    const childPid = Number(match?.[1]);
    let alive = true;
    for (let attempt = 0; attempt < 20 && alive; attempt += 1) {
      await delay(150);
      try {
        process.kill(childPid, 0);
      } catch {
        alive = false;
      }
    }
    expect(alive).toBe(false);
  });

  it("AbortSignal 可立即中断命令", async () => {
    const controller = new AbortController();
    const abortCtx = createToolContext([work], {
      snapshotDir: path.join(base, "snapshots"),
      deniedPaths: [],
      signal: controller.signal,
    });
    const startedAt = Date.now();
    const pending = executeTool("shell_run", { command: longSleepCommand }, abortCtx);
    setTimeout(() => controller.abort(), 600);
    await expect(pending).rejects.toMatchObject({ code: "ABORTED" });
    expect(Date.now() - startedAt).toBeLessThan(15000);
  });
});
