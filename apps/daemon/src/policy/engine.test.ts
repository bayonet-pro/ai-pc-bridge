import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PathGuard } from "../fs/path-guard.js";
import { makeTempDir, removeTempDir } from "../testing/temp.js";
import { PolicyEngine } from "./engine.js";
import type { ToolPolicyInfo } from "./engine.js";

const readTool: ToolPolicyInfo = {
  name: "fs_read_text",
  riskLevel: "low",
  readOnly: true,
  actionType: undefined,
};

const writeTool: ToolPolicyInfo = {
  name: "fs_write_text",
  riskLevel: "medium",
  actionType: "fs.overwrite",
};

const officeTool: ToolPolicyInfo = {
  name: "office_write_excel",
  riskLevel: "medium",
  actionType: "office.write",
};

const shellTool: ToolPolicyInfo = {
  name: "shell_run",
  riskLevel: "medium",
  actionType: "shell.command",
};

describe("PolicyEngine 三档权限", () => {
  let base = "";
  let work = "";
  let guard: PathGuard;
  let newFile = "";
  let existingFile = "";

  beforeAll(async () => {
    base = await makeTempDir();
    work = path.join(base, "work");
    await mkdir(work, { recursive: true });
    guard = new PathGuard({ whitelist: [work], deniedPaths: [] });
    newFile = path.join(work, "new.txt");
    existingFile = path.join(work, "existing.txt");
    await writeFile(existingFile, "old", "utf8");
  });

  afterAll(async () => {
    if (base) {
      await removeTempDir(base);
    }
  });

  it("readonly：只读工具放行，写入与命令直接拒绝", async () => {
    const engine = new PolicyEngine({ mode: "readonly" });
    const read = await engine.evaluate({
      tool: "fs_read_text",
      descriptor: readTool,
      args: { path: existingFile },
      guard,
    });
    expect(read.action).toBe("allow");

    const write = await engine.evaluate({
      tool: "fs_write_text",
      descriptor: writeTool,
      args: { path: newFile, content: "x" },
      guard,
    });
    expect(write.action).toBe("deny");

    const shell = await engine.evaluate({
      tool: "shell_run",
      descriptor: shellTool,
      args: { command: "echo hi" },
      guard,
    });
    expect(shell.action).toBe("deny");
  });

  it("assist：新建文件放行，覆盖已有文件需审批", async () => {
    const engine = new PolicyEngine({ mode: "assist" });
    const create = await engine.evaluate({
      tool: "fs_write_text",
      descriptor: writeTool,
      args: { path: newFile, content: "x" },
      guard,
    });
    expect(create.action).toBe("allow");

    const overwrite = await engine.evaluate({
      tool: "fs_write_text",
      descriptor: writeTool,
      args: { path: existingFile, content: "x" },
      guard,
    });
    expect(overwrite.action).toBe("approval");
    expect(overwrite.approval?.actionType).toBe("fs.overwrite");
    expect(overwrite.approval?.summary).toContain("覆盖");

    const officeOverwrite = await engine.evaluate({
      tool: "office_write_excel",
      descriptor: officeTool,
      args: { path: existingFile, rows: [[1]] },
      guard,
    });
    expect(officeOverwrite.action).toBe("approval");
  });

  it("assist：所有终端命令（即使低风险）都需审批", async () => {
    const engine = new PolicyEngine({ mode: "assist" });
    const echo = await engine.evaluate({
      tool: "shell_run",
      descriptor: shellTool,
      args: { command: "echo hello" },
      guard,
    });
    expect(echo.action).toBe("approval");
    expect(echo.approval?.actionType).toBe("shell.command");
    expect(echo.approval?.impact.scope).toBe("command");
  });

  it("auto：常规操作放行，高危命令强制审批", async () => {
    const engine = new PolicyEngine({ mode: "auto" });
    const plain = await engine.evaluate({
      tool: "shell_run",
      descriptor: shellTool,
      args: { command: "echo hello" },
      guard,
    });
    expect(plain.action).toBe("allow");
    expect(plain.highRisk).toBe(false);

    const rm = await engine.evaluate({
      tool: "shell_run",
      descriptor: shellTool,
      args: { command: "rm -rf /" },
      guard,
    });
    expect(rm.action).toBe("approval");
    expect(rm.highRisk).toBe(true);
    expect(rm.riskLevel).toBe("critical");
    expect(rm.tags).toContain("destructive");

    const del = await engine.evaluate({
      tool: "shell_run",
      descriptor: shellTool,
      args: { command: "del /s /q C:\\temp\\x" },
      guard,
    });
    expect(del.action).toBe("approval");
    expect(del.highRisk).toBe(true);

    const writeNew = await engine.evaluate({
      tool: "fs_write_text",
      descriptor: writeTool,
      args: { path: newFile, content: "x" },
      guard,
    });
    expect(writeNew.action).toBe("allow");
  });

  it("auto：payment / password / captcha / external_send 标签红线强制审批", async () => {
    const engine = new PolicyEngine({ mode: "auto" });
    for (const tag of ["payment", "password", "captcha", "external_send"]) {
      const verdict = await engine.evaluate({
        tool: "future_tool",
        descriptor: { name: "future_tool", riskLevel: "low", tags: [tag] },
        args: {},
      });
      expect(verdict.action, `标签 ${tag} 应强制审批`).toBe("approval");
      expect(verdict.tags).toContain(tag);
    }

    const external = await engine.evaluate({
      tool: "future_tool",
      descriptor: { name: "future_tool", riskLevel: "low", actionType: "external.message" },
      args: {},
    });
    expect(external.action).toBe("approval");

    const payment = await engine.evaluate({
      tool: "future_tool",
      descriptor: { name: "future_tool", riskLevel: "low", actionType: "web.payment" },
      args: {},
    });
    expect(payment.action).toBe("approval");
  });

  it("setMode 可在三档之间切换，非法档位被拒绝", async () => {
    const engine = new PolicyEngine({ mode: "readonly" });
    expect(engine.mode).toBe("readonly");
    engine.setMode("assist");
    expect(engine.mode).toBe("assist");
    engine.setMode("auto");
    expect(engine.mode).toBe("auto");
    expect(() => engine.setMode("root" as never)).toThrowError(/无效权限档位/);
  });

  it("assist 模式下只读工具附加红线标签仍需人工审批", async () => {
    const engine = new PolicyEngine({ mode: "assist" });
    const verdict = await engine.evaluate({
      tool: "web_get_dom_snapshot",
      descriptor: { name: "web_get_dom_snapshot", riskLevel: "low", readOnly: true },
      args: {},
      extraTags: ["payment"],
    });
    expect(verdict.action).toBe("approval");
  });
});
