import { lstat, readFile, stat } from "node:fs/promises";
import ExcelJS from "exceljs";
import { extractText, getDocumentProxy } from "unpdf";
import { z } from "zod";
import { BridgeError } from "../errors.js";
import { ensureParentDir, writeFileAtomic } from "../storage/atomic-write.js";
import type { ToolContext, ToolSuccess } from "./types.js";

const RANGE_PATTERN = /^\$?([A-Za-z]{1,3})\$?(\d+):\$?([A-Za-z]{1,3})\$?(\d+)$/;
const PDF_MAX_FILE_BYTES = 64 * 1024 * 1024;

type CellPrimitive = string | number | boolean | null;

function columnToNumber(letters: string): number {
  let result = 0;
  for (const char of letters.toUpperCase()) {
    result = result * 26 + (char.charCodeAt(0) - 64);
  }
  return result;
}

function normalizeCellValue(value: unknown): CellPrimitive {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (Array.isArray(record.richText)) {
      return record.richText
        .map((part) => {
          const text = (part as { text?: unknown }).text;
          return typeof text === "string" ? text : "";
        })
        .join("");
    }
    if ("result" in record) {
      return normalizeCellValue(record.result);
    }
    if (typeof record.text === "string") {
      return record.text;
    }
    if ("error" in record) {
      return String(record.error);
    }
    return JSON.stringify(value);
  }
  return String(value);
}

interface ParsedRange {
  startRow: number;
  endRow: number;
  startCol: number;
  endCol: number;
}

function parseRange(range: string): ParsedRange {
  const match = RANGE_PATTERN.exec(range.trim());
  if (!match) {
    throw new BridgeError("INVALID_ARGUMENT", `无效的表格范围: ${range}`);
  }
  const startRow = Number(match[2] ?? "0");
  const endRow = Number(match[4] ?? "0");
  if (startRow <= 0 || endRow < startRow) {
    throw new BridgeError("INVALID_ARGUMENT", `无效的表格行范围: ${range}`);
  }
  return {
    startRow,
    endRow,
    startCol: columnToNumber(match[1] ?? "A"),
    endCol: columnToNumber(match[3] ?? "A"),
  };
}

export const OfficeReadExcelArgs = z.object({
  path: z.string().min(1),
  sheet: z.string().min(1).optional(),
  range: z
    .string()
    .regex(RANGE_PATTERN, "range 需形如 A1:D20")
    .optional(),
  headerRow: z.boolean().default(true),
  maxRows: z.number().int().min(1).max(5000).default(200),
});
export type OfficeReadExcelArgsType = z.infer<typeof OfficeReadExcelArgs>;

export async function officeReadExcel(
  args: OfficeReadExcelArgsType,
  ctx: ToolContext,
): Promise<ToolSuccess> {
  const canonical = await ctx.guard.resolveExisting(args.path);
  const info = await stat(canonical);
  if (!info.isFile()) {
    throw new BridgeError("NOT_A_FILE", `目标不是普通文件: ${canonical}`);
  }
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.readFile(canonical);
  } catch (error) {
    throw new BridgeError(
      "PARSE_ERROR",
      `Excel 解析失败: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const sheetNames = workbook.worksheets.map((worksheet) => worksheet.name);
  const worksheet = args.sheet
    ? workbook.getWorksheet(args.sheet)
    : workbook.worksheets[0];
  if (!worksheet) {
    throw new BridgeError(
      "NOT_FOUND",
      `工作表不存在: ${args.sheet ?? "(默认)"}，可用工作表: ${sheetNames.join(", ")}`,
    );
  }
  const rangeInfo: ParsedRange = args.range
    ? parseRange(args.range)
    : {
        startRow: 1,
        endRow: Math.max(worksheet.actualRowCount, 1),
        startCol: 1,
        endCol: Math.max(worksheet.actualColumnCount, 1),
      };
  const headers: string[] = [];
  if (args.headerRow) {
    const seen = new Map<string, number>();
    for (let col = rangeInfo.startCol; col <= rangeInfo.endCol; col += 1) {
      const raw = normalizeCellValue(worksheet.getRow(rangeInfo.startRow).getCell(col).value);
      let name = raw === null ? `列${col}` : String(raw);
      const count = seen.get(name) ?? 0;
      seen.set(name, count + 1);
      if (count > 0) {
        name = `${name}_${col}`;
      }
      headers.push(name);
    }
  }
  const dataStartRow = args.headerRow ? rangeInfo.startRow + 1 : rangeInfo.startRow;
  const totalDataRows = Math.max(rangeInfo.endRow - dataStartRow + 1, 0);
  const rowsToRead = Math.min(totalDataRows, args.maxRows);
  const rows: Array<unknown[] | Record<string, CellPrimitive>> = [];
  for (let rowIndex = dataStartRow; rowIndex < dataStartRow + rowsToRead; rowIndex += 1) {
    const row = worksheet.getRow(rowIndex);
    if (args.headerRow) {
      const record: Record<string, CellPrimitive> = {};
      let hasValue = false;
      for (let col = rangeInfo.startCol; col <= rangeInfo.endCol; col += 1) {
        const value = normalizeCellValue(row.getCell(col).value);
        if (value !== null) {
          hasValue = true;
        }
        record[headers[col - rangeInfo.startCol] ?? `列${col}`] = value;
      }
      if (hasValue) {
        rows.push(record);
      }
    } else {
      const cells: CellPrimitive[] = [];
      for (let col = rangeInfo.startCol; col <= rangeInfo.endCol; col += 1) {
        cells.push(normalizeCellValue(row.getCell(col).value));
      }
      rows.push(cells);
    }
  }
  const truncated = totalDataRows > rowsToRead;
  return {
    ok: true,
    summary: `读取工作表「${worksheet.name}」${rows.length} 行${
      truncated ? `（共 ${totalDataRows} 行，已截断）` : ""
    }`,
    truncated,
    data: {
      path: canonical,
      sheets: sheetNames,
      sheet: worksheet.name,
      headerRow: args.headerRow,
      headers: args.headerRow ? headers : null,
      range: args.range ?? null,
      rows,
    },
    artifacts: [{ path: canonical, bytes: info.size }],
  };
}

export const OfficeWriteExcelArgs = z.object({
  path: z.string().min(1),
  sheetName: z.string().min(1).max(31).default("Sheet1"),
  headers: z.array(z.string()).min(1).optional(),
  rows: z
    .array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()])))
    .min(1),
  createDirs: z.boolean().default(true),
});
export type OfficeWriteExcelArgsType = z.infer<typeof OfficeWriteExcelArgs>;

export async function officeWriteExcel(
  args: OfficeWriteExcelArgsType,
  ctx: ToolContext,
): Promise<ToolSuccess> {
  const workbook = new ExcelJS.Workbook();
  const worksheet = workbook.addWorksheet(args.sheetName);
  if (args.headers) {
    const headerRow = worksheet.addRow(args.headers);
    headerRow.font = { bold: true };
  }
  for (const row of args.rows) {
    worksheet.addRow(row);
  }
  const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
  const canonical = await ctx.guard.resolveForWrite(args.path);
  await ensureParentDir(canonical, args.createDirs);
  const targetInfo = await lstat(canonical).catch(() => null);
  if (targetInfo?.isDirectory()) {
    throw new BridgeError("NOT_A_FILE", `目标是目录，无法写入 Excel: ${canonical}`);
  }
  const snapshot = await ctx.snapshots.backup(canonical);
  await writeFileAtomic(canonical, buffer);
  const summaryParts = [
    `写入 Excel ${canonical}（${args.rows.length} 行数据${args.headers ? `，${args.headers.length} 列` : ""}，${buffer.length} 字节）`,
  ];
  if (snapshot) {
    summaryParts.push(`原文件已备份到快照 ${snapshot.snapshotPath}`);
  }
  return {
    ok: true,
    summary: summaryParts.join("；"),
    data: {
      path: canonical,
      sheetName: args.sheetName,
      rowsWritten: args.rows.length,
      bytesWritten: buffer.length,
      snapshotPath: snapshot?.snapshotPath ?? null,
    },
    artifacts: [{ path: canonical, bytes: buffer.length }],
  };
}

export const OfficeReadPdfTextArgs = z.object({
  path: z.string().min(1),
  maxPages: z.number().int().min(1).max(200).default(50),
  maxChars: z.number().int().min(1).max(2_000_000).default(100_000),
  maxFileBytes: z.number().int().min(1).max(256 * 1024 * 1024).default(PDF_MAX_FILE_BYTES),
});
export type OfficeReadPdfTextArgsType = z.infer<typeof OfficeReadPdfTextArgs>;

export async function officeReadPdfText(
  args: OfficeReadPdfTextArgsType,
  ctx: ToolContext,
): Promise<ToolSuccess> {
  const canonical = await ctx.guard.resolveExisting(args.path);
  const info = await stat(canonical);
  if (!info.isFile()) {
    throw new BridgeError("NOT_A_FILE", `目标不是普通文件: ${canonical}`);
  }
  if (info.size > args.maxFileBytes) {
    throw new BridgeError(
      "LIMIT_EXCEEDED",
      `PDF 文件过大（${info.size} 字节，上限 ${args.maxFileBytes}）: ${canonical}`,
    );
  }
  const bytes = await readFile(canonical);
  let pages: string[];
  let totalPages: number;
  try {
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    const result = await extractText(pdf, { mergePages: false });
    totalPages = result.totalPages;
    pages = Array.isArray(result.text) ? result.text : [String(result.text)];
  } catch (error) {
    throw new BridgeError(
      "PARSE_ERROR",
      `PDF 解析失败: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const extracted = pages.slice(0, args.maxPages);
  let joined = extracted.join("\n\n");
  let truncated = pages.length > args.maxPages;
  if (joined.length > args.maxChars) {
    joined = joined.slice(0, args.maxChars);
    truncated = true;
  }
  return {
    ok: true,
    summary: `提取 PDF 文本：${Math.min(pages.length, args.maxPages)}/${totalPages} 页，${
      joined.length
    } 字符${truncated ? "（已截断）" : ""}`,
    truncated,
    data: {
      path: canonical,
      pages: totalPages,
      pagesExtracted: Math.min(pages.length, args.maxPages),
      chars: joined.length,
      text: joined,
    },
    artifacts: [{ path: canonical, bytes: info.size }],
  };
}
