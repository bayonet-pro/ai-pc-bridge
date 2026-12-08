import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PermissionMode } from "@ai-pc-bridge/shared";
import { AuditLogger } from "../audit/logger.js";
import { ApprovalQueue } from "../policy/approval-queue.js";
import { EmergencyController } from "../policy/emergency.js";
import { PolicyEngine } from "../policy/engine.js";
import { makeTempDir, removeTempDir } from "../testing/temp.js";
import { createToolContext } from "../tools/index.js";
import type { ToolContext } from "../tools/types.js";
import { runChain } from "./runner.js";
import type { ChainStepDefinition } from "./runner.js";

const waitForPending = async (approvals: ApprovalQueue): Promise<string> => {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    const [request] = approvals.pending();
    if (request) {
      return request.id;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("审批请求未进入挂起队列");
};

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("ChainRunner × PolicyEngine 逐步拦截", () => {
  let base = "";
  let work = "";

  const buildRuntime = (
    mode: PermissionMode,
  ): { approvals: ApprovalQueue; emergency: EmergencyController; makeCtx: () => ToolContext } => {
    const policy = new PolicyEngine({ mode });
    const approvals = new ApprovalQueue({ defaultCountdownSeconds: 30 });
    const emergency = new EmergencyController({ approvals });
    const audit = new AuditLogger({ directory: path.join(base, "audit") });
    const makeCtx = (): ToolContext =>
      createToolContext([work], {
        snapshotDir: path.join(base, "snapshots"),
        deniedPaths: [],
        enforcement: { policy, approvals, emergency, audit },
      });
    return { approvals, emergency, makeCtx };
  };

  const steps = (prefix: string): ChainStepDefinition[] => [
    { id: "prepare", tool: "fs_write_text", args: { path: path.join(work, `${prefix}-a.txt`), content: "a" } },
    { id: "risky", tool: "shell_run", args: { command: "echo rm -rf C:\\temp\\demo" } },
    { id: "finish", tool: "fs_write_text", args: { path: path.join(work, `${prefix}-b.txt`), content: "b" } },
  ];

  beforeAll(async () => {
    base = await makeTempDir();
    work = path.join(base, "work");
    await mkdir(work, { recursive: true });
  });

  afterAll(async () => {
    if (base) {
      await removeTempDir(base);
    }
  });

  it("串联中间步骤的高危命令必须逐步入审批，批准后继续后续步骤", async () => {
    const { approvals, makeCtx } = buildRuntime("auto");
    const pending = runChain(steps("approve"), makeCtx(), { compact: true });
    const id = await waitForPending(approvals);
    const request = approvals.find(id);
    expect(request?.tool).toBe("shell_run");
    expect(request?.stepId).toBe("risky");
    approvals.resolve(id, "approve_once");
    const result = await pending;
    expect(result.ok).toBe(true);
    expect(result.steps.map((step) => step.status)).toEqual([
      "succeeded",
      "succeeded",
      "succeeded",
    ]);
  });

  it("拒绝中间审批后该步失败、后续步骤跳过", async () => {
    const { approvals, makeCtx } = buildRuntime("auto");
    const pending = runChain(steps("deny"), makeCtx(), { compact: true });
    const id = await waitForPending(approvals);
    approvals.resolve(id, "deny", "user", "拒绝执行");
    const result = await pending;
    expect(result.ok).toBe(false);
    expect(result.steps[1]?.status).toBe("failed");
    expect(result.steps[1]?.error?.code).toBe("PERMISSION_DENIED");
    expect(result.steps[2]?.status).toBe("skipped");
  });

  it("人工接管中间步骤会中止整个串联", async () => {
    const { approvals, makeCtx } = buildRuntime("auto");
    const pending = runChain(steps("takeover"), makeCtx(), { compact: true });
    const id = await waitForPending(approvals);
    approvals.resolve(id, "takeover");
    const result = await pending;
    expect(result.cancelled).toBe(true);
    expect(result.ok).toBe(false);
    expect(result.steps[1]?.status).toBe("cancelled");
    expect(result.steps[1]?.summary).toContain("接管");
    expect(result.steps[2]?.status).toBe("skipped");
  });

  it("急停中止正在运行的串联（含子进程）并跳过后续步骤", async () => {
    const { emergency, makeCtx } = buildRuntime("auto");
    const scope = emergency.createScope();
    const chainSteps: ChainStepDefinition[] = [
      { id: "sleep", tool: "shell_run", args: { command: 'node -e "setTimeout(function(){}, 60000)"' } },
      { id: "after", tool: "fs_write_text", args: { path: path.join(work, "after-estop.txt"), content: "x" } },
    ];
    const startedAt = Date.now();
    const pending = runChain(chainSteps, makeCtx(), { compact: true, signal: scope.signal });
    await delay(500);
    const stopped = emergency.trigger("急停测试");
    expect(stopped.aborted).toBe(1);
    const result = await pending;
    expect(result.cancelled).toBe(true);
    expect(result.steps[0]?.status).toBe("cancelled");
    expect(result.steps[1]?.status).toBe("skipped");
    expect(Date.now() - startedAt).toBeLessThan(15000);
    await expect(readFile(path.join(work, "after-estop.txt"), "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
});
