import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeTempDir, removeTempDir } from "../testing/temp.js";
import { MAX_CHAIN_STEPS, resolveTemplates, runChain } from "./runner.js";
import { createToolContext, executeTool } from "../tools/index.js";
import type { ToolContext } from "../tools/types.js";
import type { ChainStepDefinition } from "./runner.js";

const isWindows = process.platform === "win32";

const longSleepCommand = isWindows
  ? "powershell -NoProfile -Command Start-Sleep -Seconds 20"
  : "sleep 20";

describe("ChainRunner", () => {
  let base = "";
  let work = "";
  let outDir = "";
  let ctx: ToolContext;

  beforeAll(async () => {
    base = await makeTempDir();
    work = path.join(base, "work");
    outDir = path.join(base, "out");
    await mkdir(work, { recursive: true });
    await mkdir(outDir, { recursive: true });
    for (let fileIndex = 1; fileIndex <= 10; fileIndex += 1) {
      const lines = ["id,amount,note"];
      for (let row = 1; row <= 50; row += 1) {
        lines.push(`${row},${row},${"x".repeat(40)}`);
      }
      await writeFile(
        path.join(work, `inv-${String(fileIndex).padStart(2, "0")}.csv`),
        lines.join("\r\n"),
        "utf8",
      );
    }
    ctx = createToolContext([work, outDir], {
      snapshotDir: path.join(base, "snapshots"),
      deniedPaths: [],
    });
  });

  afterAll(async () => {
    if (base) {
      await removeTempDir(base);
    }
  });

  const buildSummaryChain = (outFile: string): ChainStepDefinition[] => [
    { id: "scan", tool: "fs_list_dir", args: { path: work, extensions: ["csv"], depth: 1 } },
    { id: "sum", tool: "csv_aggregate", args: { files: "{{scan.data.entries}}", valueColumn: "amount" } },
    {
      id: "export",
      tool: "office_write_excel",
      args: {
        path: outFile,
        headers: "{{sum.data.headers}}",
        rows: "{{sum.data.rows}}",
      },
    },
  ];

  it("10 个 CSV → 汇总 → Excel 一次串联完成（Compact 省流）", async () => {
    const outFile = path.join(outDir, "summary.xlsx");
    const result = await runChain(buildSummaryChain(outFile), ctx, { compact: true });
    expect(result.ok).toBe(true);
    expect(result.cancelled).toBe(false);
    expect(result.steps.map((step) => step.status)).toEqual([
      "succeeded",
      "succeeded",
      "succeeded",
    ]);
    expect(result.steps[2]?.artifactPaths).toHaveLength(1);

    const excel = await executeTool(
      "office_read_excel",
      { path: outFile, headerRow: true },
      ctx,
    );
    const data = excel.data as { rows: Array<Record<string, unknown>> };
    expect(data.rows).toHaveLength(11);
    const totalRow = data.rows[10];
    expect(totalRow).toMatchObject({ 文件: "合计", 数据行: 500, 合计: 12750 });

    for (const step of result.steps) {
      expect(step.data).toBeUndefined();
    }
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("x".repeat(10));
    expect(serialized.length).toBeLessThan(4096);

    const rawTotalBytes = (
      await Promise.all(
        (await readdir(work)).map(async (name) =>
          Buffer.byteLength(await readFile(path.join(work, name), "utf8")),
        ),
      )
    ).reduce((sum, bytes) => sum + bytes, 0);
    expect(serialized.length).toBeLessThan(rawTotalBytes);
  });

  it("非 Compact 模式会携带每步 data", async () => {
    const outFile = path.join(outDir, "summary-full.xlsx");
    const result = await runChain(buildSummaryChain(outFile), ctx, { compact: false });
    expect(result.ok).toBe(true);
    const scanStep = result.steps[0];
    expect(scanStep?.data).toBeDefined();
    const data = scanStep?.data as { entries: unknown[] };
    expect(data.entries).toHaveLength(10);
  });

  it("模板变量支持整值替换与内嵌插值", () => {
    const bindings = new Map<string, unknown>([
      ["a", { data: { n: 2, list: [{ path: "x" }, { path: "y" }] } }],
    ]);
    expect(resolveTemplates("{{a.data.n}}", bindings)).toBe(2);
    expect(resolveTemplates("count={{ a.data.n }}!", bindings)).toBe("count=2!");
    expect(resolveTemplates({ files: "{{a.data.list}}" }, bindings)).toEqual({
      files: [{ path: "x" }, { path: "y" }],
    });
    expect(() => resolveTemplates("{{missing.x}}", bindings)).toThrowError(/模板变量不存在/);
  });

  it("超过 32 步或重复 id 会被拒绝", async () => {
    const tooMany: ChainStepDefinition[] = Array.from(
      { length: MAX_CHAIN_STEPS + 1 },
      (_, index) => ({ id: `s${index}`, tool: "fs_list_dir", args: { path: work } }),
    );
    await expect(runChain(tooMany, ctx)).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });

    const duplicated: ChainStepDefinition[] = [
      { id: "dup", tool: "fs_list_dir", args: { path: work } },
      { id: "dup", tool: "fs_list_dir", args: { path: work } },
    ];
    await expect(runChain(duplicated, ctx)).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });

    await expect(
      runChain([{ id: "x", tool: "fs_delete_all", args: {} }], ctx),
    ).rejects.toMatchObject({ code: "UNKNOWN_TOOL" });
  });

  it("AbortSignal 中断正在执行的串联", async () => {
    const controller = new AbortController();
    const pending = runChain(
      [
        { id: "sleep", tool: "shell_run", args: { command: longSleepCommand } },
        { id: "after", tool: "fs_list_dir", args: { path: work } },
      ],
      ctx,
      { signal: controller.signal },
    );
    setTimeout(() => controller.abort(), 700);
    const result = await pending;
    expect(result.ok).toBe(false);
    expect(result.cancelled).toBe(true);
    expect(result.steps[0]?.status).toBe("cancelled");
    expect(result.steps[1]?.status).toBe("skipped");
  }, 20000);

  it("拒绝模板变量访问原型链属性并响应 ctx.signal 中断", async () => {
    const controller = new AbortController();
    controller.abort();
    const aborted = await runChain(
      [{ id: "list", tool: "fs_list_dir", args: { path: work } }],
      { ...ctx, signal: controller.signal },
    );
    expect(aborted.cancelled).toBe(true);
    expect(aborted.steps[0]?.status).toBe("skipped");

    const protoResult = await runChain(
      [
        { id: "list", tool: "fs_list_dir", args: { path: work } },
        { id: "bad", tool: "fs_list_dir", args: { path: "{{list.data.constructor}}" } },
      ],
      ctx,
    );
    expect(protoResult.ok).toBe(false);
    expect(protoResult.steps[1]?.status).toBe("failed");
  });
});
