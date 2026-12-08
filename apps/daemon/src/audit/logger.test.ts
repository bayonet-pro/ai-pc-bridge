import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeTempDir, removeTempDir } from "../testing/temp.js";
import { AuditLogger, redactSecrets } from "./logger.js";

describe("审计日志脱敏", () => {
  it("敏感键名一律脱敏", () => {
    const redacted = redactSecrets({
      password: "p@ss",
      nested: { token: "tok", apiKey: "key", cookie: "sid", authorization: "Bearer x" },
      credential: { user: "u" },
      session: "sess-1",
      ok: "keep-me",
    }) as Record<string, unknown>;
    expect(redacted.password).toBe("[REDACTED]");
    expect(redacted.session).toBe("[REDACTED]");
    expect(redacted.credential).toBe("[REDACTED]");
    expect((redacted.nested as Record<string, unknown>).token).toBe("[REDACTED]");
    expect((redacted.nested as Record<string, unknown>).apiKey).toBe("[REDACTED]");
    expect((redacted.nested as Record<string, unknown>).cookie).toBe("[REDACTED]");
    expect((redacted.nested as Record<string, unknown>).authorization).toBe("[REDACTED]");
    expect(redacted.ok).toBe("keep-me");
  });

  it("大文件内容与超长字符串不落全文", () => {
    const bigContent = "SECRET-CONTENT-".repeat(1000);
    const redacted = redactSecrets({
      path: "C:\\work\\a.txt",
      content: bigContent,
      payload: { rows: [1, 2, 3] },
      note: "x".repeat(5000),
    }) as Record<string, unknown>;
    expect(redacted.content).toContain("内容已省略");
    expect(JSON.stringify(redacted)).not.toContain("SECRET-CONTENT-SECRET-CONTENT-SECRET");
    expect(String(redacted.note)).toContain("字符");
    expect(String(redacted.note).length).toBeLessThan(200);
  });
});

describe("AuditLogger JSONL 落盘", () => {
  let dir = "";

  beforeAll(async () => {
    dir = await makeTempDir();
  });

  afterAll(async () => {
    if (dir) {
      await removeTempDir(dir);
    }
  });

  it("写入本地 JSONL 并对参数脱敏、截断摘要", async () => {
    const fixedNow = new Date("2026-03-04T05:06:07.000Z");
    const logger = new AuditLogger({ directory: dir, now: () => fixedNow, maxSummaryChars: 50 });
    const longSummary = "S".repeat(200);
    await logger.log({
      type: "decision",
      callId: "call-1",
      tool: "fs_write_text",
      mode: "assist",
      action: "approval",
      summary: longSummary,
      args: { path: "C:\\work\\a.txt", content: "FULL-FILE-CONTENT", password: "hunter2" },
    });
    await logger.log({
      type: "result",
      callId: "call-1",
      tool: "fs_write_text",
      ok: false,
      durationMs: 12,
      error: { code: "PERMISSION_DENIED", message: "用户拒绝" },
    });

    const files = await readdir(dir);
    expect(files).toEqual(["audit-2026-03-04.jsonl"]);
    const raw = await readFile(path.join(dir, files[0] ?? ""), "utf8");
    expect(raw).not.toContain("FULL-FILE-CONTENT");
    expect(raw).not.toContain("hunter2");
    const lines = raw.trim().split("\n");
    expect(lines).toHaveLength(2);
    const first = JSON.parse(lines[0] ?? "{}") as {
      ts: string;
      summary: string;
      args: Record<string, unknown>;
    };
    expect(first.ts).toBe(fixedNow.toISOString());
    expect(first.summary.length).toBeLessThan(longSummary.length);
    expect(first.args.password).toBe("[REDACTED]");
    expect(String(first.args.content)).toContain("内容已省略");
    const second = JSON.parse(lines[1] ?? "{}") as { ok: boolean; error: { code: string } };
    expect(second.ok).toBe(false);
    expect(second.error.code).toBe("PERMISSION_DENIED");
  });

  it("单行超过上限时省略参数与详情", async () => {
    const logger = new AuditLogger({
      directory: dir,
      now: () => new Date("2026-03-05T00:00:00.000Z"),
      maxLineBytes: 300,
    });
    await logger.log({
      type: "decision",
      tool: "shell_run",
      args: { command: "echo hello", padding: "y".repeat(1000) },
      detail: { note: "z".repeat(1000) },
    });
    const raw = await readFile(path.join(dir, "audit-2026-03-05.jsonl"), "utf8");
    const line = JSON.parse(raw.trim()) as { args: string; detail: string };
    expect(line.args).toBe("<参数过大，已省略>");
    expect(line.detail).toBe("<详情过大，已省略>");
  });
});
