import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuditLogger } from "../audit/logger.js";
import { runChain } from "../chain/runner.js";
import { ApprovalQueue } from "../policy/approval-queue.js";
import { PolicyEngine } from "../policy/engine.js";
import { makeTempDir, removeTempDir } from "../testing/temp.js";
import { createToolContext, executeTool } from "./index.js";
import type { ToolContext } from "./types.js";

const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const PNG_BYTES = Buffer.from(PNG_BASE64, "base64");

describe("文件工具", () => {
  let base = "";
  let work = "";
  let snapDir = "";
  let ctx: ToolContext;

  beforeAll(async () => {
    base = await makeTempDir();
    work = path.join(base, "work");
    snapDir = path.join(base, "snapshots");
    await mkdir(path.join(work, "docs"), { recursive: true });
    await mkdir(path.join(work, "data"), { recursive: true });
    await writeFile(
      path.join(work, "docs", "notes.md"),
      "# 项目笔记\npc bridge hello\n",
      "utf8",
    );
    await writeFile(
      path.join(work, "data", "invoices.csv"),
      "id,amount\n1,100\n2,200\n",
      "utf8",
    );
    await writeFile(path.join(work, "bad.bin"), Buffer.from([0, 1, 2, 3]));
    ctx = createToolContext([work], { snapshotDir: snapDir, deniedPaths: [] });
  });

  afterAll(async () => {
    if (base) {
      await removeTempDir(base);
    }
  });

  it("fs_list_dir 支持深度与扩展名过滤", async () => {
    const result = await executeTool(
      "fs_list_dir",
      { path: work, depth: 3, extensions: ["md"] },
      ctx,
    );
    const data = result.data as { entries: Array<{ name: string; type: string }> };
    const names = data.entries.map((entry) => entry.name);
    expect(names).toContain("notes.md");
    expect(names).not.toContain("invoices.csv");
    expect(
      data.entries.some((entry) => entry.type === "directory" && entry.name === "docs"),
    ).toBe(true);
  });

  it("fs_list_dir 不传 path 时列出授权根目录", async () => {
    const result = await executeTool("fs_list_dir", {}, ctx);
    const data = result.data as { roots: string[] };
    expect(data.roots).toHaveLength(1);
    expect((data.roots[0] ?? "").toLowerCase()).toBe(work.toLowerCase());
  });

  it("fs_search_files 按文件名搜索", async () => {
    const result = await executeTool("fs_search_files", { query: "notes" }, ctx);
    const data = result.data as { matches: Array<{ path: string }> };
    expect(data.matches.some((match) => match.path.endsWith("notes.md"))).toBe(true);
  });

  it("fs_search_files 按内容搜索并返回行号", async () => {
    const result = await executeTool(
      "fs_search_files",
      { query: "BRIDGE", match: "content" },
      ctx,
    );
    const data = result.data as { matches: Array<{ path: string; line?: number }> };
    const hit = data.matches.find((match) => match.path.endsWith("notes.md"));
    expect(hit?.line).toBe(2);
  });

  it("fs_read_text 读取 CSV 并在超限时截断", async () => {
    const result = await executeTool(
      "fs_read_text",
      { path: path.join(work, "data", "invoices.csv"), maxBytes: 8 },
      ctx,
    );
    const data = result.data as { content: string };
    expect(data.content).toBe("id,amoun");
    expect(result.truncated).toBe(true);
  });

  it("fs_read_text 拒绝二进制文件", async () => {
    await expect(
      executeTool("fs_read_text", { path: path.join(work, "bad.bin") }, ctx),
    ).rejects.toMatchObject({ code: "BINARY_FILE" });
  });

  it("fs_write_text 覆盖前备份且不污染源目录", async () => {
    const file = path.join(work, "docs", "draft.txt");
    await writeFile(file, "初稿", "utf8");
    const result = await executeTool("fs_write_text", { path: file, content: "定稿" }, ctx);
    const data = result.data as { snapshotPath: string | null };
    const snapshotPath = data.snapshotPath ?? "";
    expect(snapshotPath.startsWith(snapDir)).toBe(true);
    expect(await readFile(snapshotPath, "utf8")).toBe("初稿");
    expect(await readFile(file, "utf8")).toBe("定稿");
    const leftovers = await readdir(path.join(work, "docs"));
    expect(leftovers.sort()).toEqual(["draft.txt", "notes.md"]);
  });

  it("fs_write_text 新建文件时无需备份", async () => {
    const file = path.join(work, "fresh.txt");
    const result = await executeTool("fs_write_text", { path: file, content: "new" }, ctx);
    const data = result.data as { snapshotPath: string | null };
    expect(data.snapshotPath).toBeNull();
    expect(await readFile(file, "utf8")).toBe("new");
  });

  it("fs_write_text 支持自动创建子目录", async () => {
    const file = path.join(work, "nested", "deep", "a.txt");
    await executeTool("fs_write_text", { path: file, content: "x" }, ctx);
    expect(await readFile(file, "utf8")).toBe("x");
  });

  it("越界路径会被白名单拦截", async () => {
    await expect(
      executeTool("fs_list_dir", { path: path.join(work, "..") }, ctx),
    ).rejects.toMatchObject({ code: "PATH_NOT_ALLOWED" });
  });

  it("fs_read_image 返回文件名、MIME、base64 与字节数", async () => {
    const file = path.join(work, "pixel.png");
    await writeFile(file, PNG_BYTES);
    const result = await executeTool("fs_read_image", { path: file }, ctx);
    expect(result.data).toEqual({
      fileName: "pixel.png",
      mimeType: "image/png",
      base64: PNG_BASE64,
      sizeBytes: PNG_BYTES.length,
    });
    expect(result.images).toHaveLength(1);
    expect(result.images?.[0]?.mimeType).toBe("image/png");
    expect(result.artifacts?.[0]).toMatchObject({ mimeType: "image/png", bytes: PNG_BYTES.length });
    expect(result.summary).toContain("pixel.png");
  });

  it("fs_read_image 拒绝非图片与超出大小上限的文件", async () => {
    await expect(
      executeTool("fs_read_image", { path: path.join(work, "bad.bin") }, ctx),
    ).rejects.toMatchObject({ code: "UNSUPPORTED_IMAGE_TYPE" });
    const file = path.join(work, "pixel.png");
    await writeFile(file, PNG_BYTES);
    await expect(
      executeTool("fs_read_image", { path: file, maxBytes: 4 }, ctx),
    ).rejects.toMatchObject({ code: "IMAGE_TOO_LARGE" });
  });

  it("fs_read_image 受白名单约束", async () => {
    const outside = path.join(base, "outside.png");
    await writeFile(outside, PNG_BYTES);
    await expect(
      executeTool("fs_read_image", { path: outside }, ctx),
    ).rejects.toMatchObject({ code: "PATH_NOT_ALLOWED" });
  });

  it("fs_read_image 审计日志只记录文件名与字节数，不落 base64", async () => {
    const auditDir = path.join(base, "audit-image");
    const logger = new AuditLogger({ directory: auditDir });
    const file = path.join(work, "pixel.png");
    await writeFile(file, PNG_BYTES);
    const audited = createToolContext([work], {
      snapshotDir: snapDir,
      deniedPaths: [],
      enforcement: {
        policy: new PolicyEngine({ mode: "readonly" }),
        approvals: new ApprovalQueue(),
        audit: logger,
        callId: "call-image",
      },
    });
    await executeTool("fs_read_image", { path: file }, audited);
    const files = await readdir(auditDir);
    const raw = await readFile(path.join(auditDir, files[0] ?? ""), "utf8");
    expect(raw).toContain("pixel.png");
    expect(raw).not.toContain(PNG_BASE64);
    expect(raw).not.toContain(PNG_BASE64.slice(0, 40));
  });

  it("Compact 串联摘要不携带图片 base64", async () => {
    const file = path.join(work, "pixel.png");
    await writeFile(file, PNG_BYTES);
    const chain = await runChain(
      [{ id: "img", tool: "fs_read_image", args: { path: file } }],
      ctx,
      { compact: true },
    );
    expect(chain.steps[0]?.data).toBeUndefined();
    expect(chain.steps[0]?.summary).toContain("pixel.png");
    expect(JSON.stringify(chain)).not.toContain(PNG_BASE64);
  });

  it("未知工具与非法参数会返回标准错误", async () => {
    await expect(executeTool("fs_delete", {}, ctx)).rejects.toMatchObject({
      code: "UNKNOWN_TOOL",
    });
    await expect(executeTool("fs_read_text", {}, ctx)).rejects.toMatchObject({
      code: "INVALID_ARGUMENT",
    });
  });
});
