import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeTempDir, removeTempDir } from "../testing/temp.js";
import { createToolContext, executeTool } from "./index.js";
import type { ToolContext } from "./types.js";

describe("办公文档工具", () => {
  let base = "";
  let work = "";
  let ctx: ToolContext;

  beforeAll(async () => {
    base = await makeTempDir();
    work = path.join(base, "work");
    await mkdir(work, { recursive: true });
    ctx = createToolContext([work], {
      snapshotDir: path.join(base, "snapshots"),
      deniedPaths: [],
    });
  });

  afterAll(async () => {
    if (base) {
      await removeTempDir(base);
    }
  });

  it("Excel 写入后可读回（表头映射为对象）", async () => {
    const file = path.join(work, "sales.xlsx");
    await executeTool(
      "office_write_excel",
      { path: file, headers: ["id", "amount"], rows: [[1, 100], [2, 200]] },
      ctx,
    );
    const result = await executeTool("office_read_excel", { path: file }, ctx);
    const data = result.data as { rows: Array<Record<string, unknown>>; sheets: string[] };
    expect(data.sheets).toContain("Sheet1");
    expect(data.rows).toEqual([
      { id: 1, amount: 100 },
      { id: 2, amount: 200 },
    ]);
  });

  it("Excel 支持指定范围与无表头读取", async () => {
    const file = path.join(work, "matrix.xlsx");
    await executeTool(
      "office_write_excel",
      { path: file, rows: [["a", "b"], ["c", "d"], ["e", "f"]] },
      ctx,
    );
    const result = await executeTool(
      "office_read_excel",
      { path: file, headerRow: false, range: "A1:B2" },
      ctx,
    );
    const data = result.data as { rows: unknown[] };
    expect(data.rows).toEqual([
      ["a", "b"],
      ["c", "d"],
    ]);
  });

  it("Excel 覆盖写会返回快照路径", async () => {
    const file = path.join(work, "overwrite.xlsx");
    await executeTool("office_write_excel", { path: file, rows: [["old"]] }, ctx);
    const result = await executeTool("office_write_excel", { path: file, rows: [["new"]] }, ctx);
    const data = result.data as { snapshotPath: string | null };
    expect(data.snapshotPath).toBeTruthy();
  });

  it("读取不存在的工作表返回 NOT_FOUND", async () => {
    const file = path.join(work, "named.xlsx");
    await executeTool(
      "office_write_excel",
      { path: file, sheetName: "Data", rows: [["x"]] },
      ctx,
    );
    await expect(
      executeTool("office_read_excel", { path: file, sheet: "Nope" }, ctx),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("PDF 文本提取（纯 JS，无需外部二进制）", async () => {
    const document = await PDFDocument.create();
    const page = document.addPage([400, 200]);
    const font = await document.embedFont(StandardFonts.Helvetica);
    page.drawText("HELLO-PDF-BRIDGE", { x: 30, y: 100, size: 18, font });
    const bytes = await document.save();
    const file = path.join(work, "invoice.pdf");
    await writeFile(file, bytes);

    const result = await executeTool("office_read_pdf_text", { path: file }, ctx);
    const data = result.data as { text: string; pages: number };
    expect(data.pages).toBe(1);
    expect(data.text).toContain("HELLO-PDF-BRIDGE");
  });

  it("PDF 缺失返回 NOT_FOUND", async () => {
    await expect(
      executeTool("office_read_pdf_text", { path: path.join(work, "missing.pdf") }, ctx),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
