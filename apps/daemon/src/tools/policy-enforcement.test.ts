import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuditLogger } from "../audit/logger.js";
import type { PermissionMode } from "@ai-pc-bridge/shared";
import { ApprovalQueue } from "../policy/approval-queue.js";
import { EmergencyController } from "../policy/emergency.js";
import { PolicyEngine } from "../policy/engine.js";
import { makeTempDir, removeTempDir } from "../testing/temp.js";
import { createToolContext, executeTool } from "./index.js";
import type { ToolContext, ToolEnforcement } from "./types.js";

const waitForPending = async (approvals: ApprovalQueue): Promise<string> => {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const [request] = approvals.pending();
    if (request) {
      return request.id;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("审批请求未进入挂起队列");
};

describe("executeTool 策略强制", () => {
  let base = "";
  let work = "";
  let auditDir = "";
  let approvalIdSeq = 0;

  const buildContext = (
    mode: PermissionMode,
  ): { ctx: ToolContext; enforcement: ToolEnforcement; approvals: ApprovalQueue; emergency: EmergencyController } => {
    const policy = new PolicyEngine({ mode });
    const approvals = new ApprovalQueue({ defaultCountdownSeconds: 30 });
    const emergency = new EmergencyController({ approvals });
    const audit = new AuditLogger({ directory: auditDir });
    const enforcement: ToolEnforcement = {
      policy,
      approvals,
      emergency,
      audit,
      callId: `call-${(approvalIdSeq += 1)}`,
    };
    const ctx = createToolContext([work], {
      snapshotDir: path.join(base, "snapshots"),
      deniedPaths: [],
      enforcement,
    });
    return { ctx, enforcement, approvals, emergency };
  };

  beforeAll(async () => {
    base = await makeTempDir();
    work = path.join(base, "work");
    auditDir = path.join(base, "audit");
    await mkdir(work, { recursive: true });
  });

  afterAll(async () => {
    if (base) {
      await removeTempDir(base);
    }
  });

  it("readonly：写工具直接拒绝，读工具正常放行", async () => {
    const { ctx } = buildContext("readonly");
    const file = path.join(work, "readonly.txt");
    await writeFile(file, "hello", "utf8");

    await expect(
      executeTool("fs_write_text", { path: file, content: "x" }, ctx),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    await expect(
      executeTool("shell_run", { command: "echo hi" }, ctx),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });

    const read = await executeTool("fs_read_text", { path: file }, ctx);
    expect(read.ok).toBe(true);
  });

  it("assist：覆盖已有文件挂起审批，批准后执行", async () => {
    const { ctx, approvals } = buildContext("assist");
    const file = path.join(work, "overwrite.txt");
    await writeFile(file, "old", "utf8");

    const pending = executeTool("fs_write_text", { path: file, content: "new" }, ctx);
    const id = await waitForPending(approvals);
    const request = approvals.find(id);
    expect(request?.actionType).toBe("fs.overwrite");
    expect(request?.summary).toContain("覆盖");
    approvals.resolve(id, "approve_once");
    const result = await pending;
    expect(result.ok).toBe(true);
    expect(await readFile(file, "utf8")).toBe("new");
  });

  it("assist：拒绝审批后文件保持不变", async () => {
    const { ctx, approvals } = buildContext("assist");
    const file = path.join(work, "deny.txt");
    await writeFile(file, "keep", "utf8");

    const pending = executeTool("fs_write_text", { path: file, content: "changed" }, ctx);
    const id = await waitForPending(approvals);
    approvals.resolve(id, "deny", "user", "测试拒绝");
    await expect(pending).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(await readFile(file, "utf8")).toBe("keep");
  });

  it("assist：人工接管会中止执行并返回 TAKEN_OVER", async () => {
    const { ctx, approvals } = buildContext("assist");
    const file = path.join(work, "takeover.txt");
    await writeFile(file, "v1", "utf8");

    const pending = executeTool("fs_write_text", { path: file, content: "v2" }, ctx);
    const id = await waitForPending(approvals);
    approvals.resolve(id, "takeover");
    await expect(pending).rejects.toMatchObject({ code: "TAKEN_OVER" });
    expect(await readFile(file, "utf8")).toBe("v1");
  });

  it("auto：高危命令强制审批，批准后执行", async () => {
    const { ctx, approvals } = buildContext("auto");
    const pending = executeTool(
      "shell_run",
      { command: "echo rm -rf C:\\temp\\demo" },
      ctx,
    );
    const id = await waitForPending(approvals);
    const request = approvals.find(id);
    expect(request?.actionType).toBe("shell.command");
    expect(request?.riskLevel).toBe("critical");
    approvals.resolve(id, "approve_once");
    const result = await pending;
    expect(result.ok).toBe(true);
  });

  it("auto：低风险命令无需审批直接执行", async () => {
    const { ctx, approvals } = buildContext("auto");
    const result = await executeTool("shell_run", { command: "echo auto-ok" }, ctx);
    expect(result.ok).toBe(true);
    expect(approvals.size).toBe(0);
  });

  it("急停触发后拒绝新的工具调用", async () => {
    const { ctx, emergency } = buildContext("auto");
    emergency.trigger();
    await expect(
      executeTool("shell_run", { command: "echo nope" }, ctx),
    ).rejects.toMatchObject({ code: "EMERGENCY_STOP" });
  });

  it("审批挂起期间急停会立即拒绝并返回 EMERGENCY_STOP", async () => {
    const { ctx, approvals, emergency } = buildContext("assist");
    const file = path.join(work, "estop.txt");
    await writeFile(file, "safe", "utf8");

    const pending = executeTool("fs_write_text", { path: file, content: "unsafe" }, ctx);
    await waitForPending(approvals);
    emergency.trigger("测试急停");
    await expect(pending).rejects.toMatchObject({ code: "EMERGENCY_STOP" });
    expect(await readFile(file, "utf8")).toBe("safe");
  });

  it("审计日志记录决策与结果，且不含文件正文", async () => {
    const { ctx } = buildContext("assist");
    const file = path.join(work, "audited-new.txt");
    const content = "AUDIT-SECRET-CONTENT-".repeat(100);
    await executeTool("fs_write_text", { path: file, content }, ctx);
    await executeTool("fs_read_text", { path: file }, ctx);

    const files = await readdir(auditDir);
    expect(files.length).toBeGreaterThan(0);
    let raw = "";
    for (const name of files) {
      raw += await readFile(path.join(auditDir, name), "utf8");
    }
    expect(raw).not.toContain("AUDIT-SECRET-CONTENT-AUDIT-SECRET-CONTENT");
    const records = raw
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { type: string; tool?: string; ok?: boolean });
    expect(records.some((record) => record.type === "decision" && record.tool === "fs_write_text")).toBe(
      true,
    );
    expect(records.some((record) => record.type === "result" && record.ok === true)).toBe(true);
  });
});
