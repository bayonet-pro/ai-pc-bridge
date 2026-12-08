import { stat } from "node:fs/promises";
import { z } from "zod";
import { BridgeError } from "../errors.js";
import { runShellCommand } from "../shell/exec.js";
import { assessCommandRisk } from "../shell/risk.js";
import type { ToolContext, ToolSuccess } from "./types.js";

export const ShellRunArgs = z.object({
  command: z.string().min(1).max(8000),
  cwd: z.string().min(1).optional(),
  timeoutMs: z.number().int().min(100).max(300000).default(30000),
  maxOutputBytes: z.number().int().min(1024).max(1048576).default(65536),
});
export type ShellRunArgsType = z.infer<typeof ShellRunArgs>;

async function resolveWorkdir(args: ShellRunArgsType, ctx: ToolContext): Promise<string> {
  if (args.cwd) {
    return ctx.guard.resolveExisting(args.cwd);
  }
  const root = ctx.guard.whitelistPaths[0];
  if (!root) {
    throw new BridgeError("INVALID_ARGUMENT", "未指定 cwd，且没有可用授权目录");
  }
  return ctx.guard.resolveExisting(root);
}

export async function shellRun(
  args: ShellRunArgsType,
  ctx: ToolContext,
): Promise<ToolSuccess> {
  const cwd = await resolveWorkdir(args, ctx);
  const cwdStats = await stat(cwd);
  if (!cwdStats.isDirectory()) {
    throw new BridgeError("NOT_A_DIRECTORY", `工作目录不是目录: ${cwd}`);
  }
  const risk = assessCommandRisk(args.command);
  const outcome = await runShellCommand({
    command: args.command,
    cwd,
    timeoutMs: args.timeoutMs,
    maxOutputBytes: args.maxOutputBytes,
    signal: ctx.signal,
  });
  if (outcome.aborted) {
    throw new BridgeError("ABORTED", "命令已被中止（全局急停或调用方取消）");
  }
  const flags: string[] = [];
  if (outcome.timedOut) {
    flags.push(`超时 ${args.timeoutMs}ms，已强制终止进程树`);
  }
  if (outcome.truncated) {
    flags.push("输出已截断");
  }
  if (risk.highRisk) {
    flags.push(`风险等级 ${risk.riskLevel}`);
  }
  const summary = `命令退出码 ${outcome.exitCode ?? "null"}，用时 ${outcome.durationMs}ms${
    flags.length > 0 ? `（${flags.join("；")}）` : ""
  }`;
  return {
    ok: true,
    summary,
    truncated: outcome.truncated,
    data: {
      command: args.command,
      cwd,
      exitCode: outcome.exitCode,
      terminationSignal: outcome.terminationSignal,
      timedOut: outcome.timedOut,
      durationMs: outcome.durationMs,
      risk,
      stdout: outcome.stdout,
      stderr: outcome.stderr,
      stdoutBytes: outcome.stdoutBytes,
      stderrBytes: outcome.stderrBytes,
    },
  };
}
