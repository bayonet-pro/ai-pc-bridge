import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { BridgeError } from "../errors.js";
import { tr } from "../i18n.js";
import type { ToolContext, ToolSuccess } from "./types.js";

const MAX_CSV_BYTES = 8 * 1024 * 1024;

export const CsvAggregateArgs = z.object({
  files: z
    .array(z.union([z.string().min(1), z.object({ path: z.string().min(1) })]))
    .min(1)
    .max(500),
  valueColumn: z.string().min(1),
  delimiter: z.enum([",", ";", "\t", "|"]).default(","),
});
export type CsvAggregateArgsType = z.infer<typeof CsvAggregateArgs>;

function parseCsv(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inQuotes) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') {
      inQuotes = true;
    } else if (char === delimiter) {
      row.push(field);
      field = "";
    } else if (char === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (char !== "\r") {
      field += char;
    } else if (char === "\r") {
      continue;
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((rowFields) => !(rowFields.length === 1 && rowFields[0] === ""));
}

function parseAmount(raw: string | undefined): number {
  if (!raw) {
    return 0;
  }
  const cleaned = raw.replace(/[,\s¥$€£]/g, "");
  const value = Number.parseFloat(cleaned);
  return Number.isFinite(value) ? value : 0;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

interface AggregatedFile {
  path: string;
  name: string;
  dataRows: number;
  total: number;
}

export async function csvAggregate(
  args: CsvAggregateArgsType,
  ctx: ToolContext,
): Promise<ToolSuccess> {
  const files: AggregatedFile[] = [];
  let grandTotal = 0;
  let totalRows = 0;
  let matchedColumn = "";

  for (const entry of args.files) {
    const rawPath = typeof entry === "string" ? entry : entry.path;
    const canonical = await ctx.guard.resolveExisting(rawPath);
    const info = await stat(canonical);
    if (!info.isFile()) {
      throw new BridgeError("NOT_A_FILE", `不是普通文件: ${canonical}`);
    }
    if (info.size > MAX_CSV_BYTES) {
      throw new BridgeError("LIMIT_EXCEEDED", `CSV 文件过大（${info.size} 字节）: ${canonical}`);
    }
    const text = (await readFile(canonical, "utf8")).replace(/^\uFEFF/, "");
    const rows = parseCsv(text, args.delimiter);
    const header = rows[0];
    if (!header) {
      continue;
    }
    const columnIndex = header.findIndex(
      (name) => name.trim().toLowerCase() === args.valueColumn.toLowerCase(),
    );
    if (columnIndex < 0) {
      throw new BridgeError(
        "INVALID_ARGUMENT",
        `文件缺少列「${args.valueColumn}」: ${canonical}，可用列: ${header.join(", ")}`,
      );
    }
    if (matchedColumn === "") {
      matchedColumn = (header[columnIndex] ?? args.valueColumn).trim();
    }
    let fileTotal = 0;
    let dataRows = 0;
    for (const row of rows.slice(1)) {
      if (row.length === 0 || row.every((cell) => cell.trim() === "")) {
        continue;
      }
      dataRows += 1;
      fileTotal += parseAmount(row[columnIndex]);
    }
    fileTotal = round2(fileTotal);
    files.push({ path: canonical, name: path.basename(canonical), dataRows, total: fileTotal });
    grandTotal += fileTotal;
    totalRows += dataRows;
  }

  grandTotal = round2(grandTotal);
  const headers = ["文件", "数据行", "合计"];
  const rows: Array<Array<string | number>> = files.map((file) => [
    file.name,
    file.dataRows,
    file.total,
  ]);
  rows.push(["合计", totalRows, grandTotal]);

  return {
    ok: true,
    summary: tr(
      `汇总 ${files.length} 个 CSV（列「${matchedColumn}」）：共 ${totalRows} 行，合计 ${grandTotal}`,
      `Summarized ${files.length} CSV file(s) (column "${matchedColumn}"): ${totalRows} rows, total ${grandTotal}`,
    ),
    data: {
      column: matchedColumn,
      files,
      totalRows,
      grandTotal,
      headers,
      rows,
      artifacts: files.map((file) => file.path),
    },
  };
}
