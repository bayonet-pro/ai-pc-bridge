import type { RiskLevel } from "@ai-pc-bridge/shared";
import { z } from "zod";
import { BridgeError } from "../errors.js";
import { PathGuard } from "../fs/path-guard.js";
import { SnapshotStore } from "../storage/snapshots.js";
import {
  CsvAggregateArgs,
  csvAggregate,
} from "./csv.js";
import {
  FsListDirArgs,
  FsReadTextArgs,
  FsSearchFilesArgs,
  FsWriteTextArgs,
  fsListDir,
  fsReadText,
  fsSearchFiles,
  fsWriteText,
} from "./fs.js";
import {
  OfficeReadExcelArgs,
  OfficeReadPdfTextArgs,
  OfficeWriteExcelArgs,
  officeReadExcel,
  officeReadPdfText,
  officeWriteExcel,
} from "./office.js";
import { ShellRunArgs, shellRun } from "./shell.js";
import type { ToolContext, ToolSuccess } from "./types.js";

export interface ToolDescriptor {
  name: string;
  description: string;
  riskLevel: RiskLevel;
  schema: z.ZodTypeAny;
}

export const TOOL_DEFINITIONS: readonly ToolDescriptor[] = [
  {
    name: "fs_list_dir",
    description: "列出授权目录内的文件与子目录（支持深度与扩展名过滤）；不传 path 时列出全部授权根目录。",
    riskLevel: "low",
    schema: FsListDirArgs,
  },
  {
    name: "fs_search_files",
    description: "在授权目录内按文件名或文本内容关键字搜索文件。",
    riskLevel: "low",
    schema: FsSearchFilesArgs,
  },
  {
    name: "fs_read_text",
    description: "读取文本 / Markdown / JSON / CSV 文件内容（自动截断，拒绝二进制文件）。",
    riskLevel: "low",
    schema: FsReadTextArgs,
  },
  {
    name: "fs_write_text",
    description: "写入文本文件；覆盖已有文件前会自动备份到快照目录，并返回快照路径。",
    riskLevel: "medium",
    schema: FsWriteTextArgs,
  },
  {
    name: "office_read_excel",
    description: "读取 Excel 工作表（支持指定工作表、单元格范围、表头行）。",
    riskLevel: "low",
    schema: OfficeReadExcelArgs,
  },
  {
    name: "office_write_excel",
    description: "生成 / 覆盖 Excel 文件；覆盖前自动备份原文件并返回快照路径。",
    riskLevel: "medium",
    schema: OfficeWriteExcelArgs,
  },
  {
    name: "office_read_pdf_text",
    description: "提取本地 PDF 文本内容（纯 JS 解析，支持页数与字符数截断）。",
    riskLevel: "low",
    schema: OfficeReadPdfTextArgs,
  },
  {
    name: "shell_run",
    description:
      "在授权目录内执行终端命令（默认 30s 超时、输出截断）；返回值带独立风险评估结果（低/中/高/危急 + 命中规则）。",
    riskLevel: "medium",
    schema: ShellRunArgs,
  },
  {
    name: "csv_aggregate",
    description: "汇总多个 CSV 文件的指定数值列，返回逐个文件的行数/合计与可写入 Excel 的结果行。",
    riskLevel: "low",
    schema: CsvAggregateArgs,
  },
];

type ToolHandler = (rawArgs: unknown, ctx: ToolContext) => Promise<ToolSuccess>;

const HANDLERS: Record<string, ToolHandler> = {
  fs_list_dir: (rawArgs, ctx) => fsListDir(FsListDirArgs.parse(rawArgs), ctx),
  fs_search_files: (rawArgs, ctx) => fsSearchFiles(FsSearchFilesArgs.parse(rawArgs), ctx),
  fs_read_text: (rawArgs, ctx) => fsReadText(FsReadTextArgs.parse(rawArgs), ctx),
  fs_write_text: (rawArgs, ctx) => fsWriteText(FsWriteTextArgs.parse(rawArgs), ctx),
  office_read_excel: (rawArgs, ctx) => officeReadExcel(OfficeReadExcelArgs.parse(rawArgs), ctx),
  office_write_excel: (rawArgs, ctx) =>
    officeWriteExcel(OfficeWriteExcelArgs.parse(rawArgs), ctx),
  office_read_pdf_text: (rawArgs, ctx) =>
    officeReadPdfText(OfficeReadPdfTextArgs.parse(rawArgs), ctx),
  shell_run: (rawArgs, ctx) => shellRun(ShellRunArgs.parse(rawArgs), ctx),
  csv_aggregate: (rawArgs, ctx) => csvAggregate(CsvAggregateArgs.parse(rawArgs), ctx),
};

export function listTools(): readonly ToolDescriptor[] {
  return TOOL_DEFINITIONS;
}

export async function executeTool(
  name: string,
  rawArgs: unknown,
  ctx: ToolContext,
): Promise<ToolSuccess> {
  const handler = HANDLERS[name];
  if (!handler) {
    throw new BridgeError("UNKNOWN_TOOL", `未知工具: ${name}`);
  }
  try {
    return await handler(rawArgs, ctx);
  } catch (error) {
    throw normalizeToolError(error, name);
  }
}

function normalizeToolError(error: unknown, tool: string): BridgeError {
  if (error instanceof BridgeError) {
    return error;
  }
  if (error instanceof z.ZodError) {
    const issues = error.issues
      .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("; ");
    return new BridgeError("INVALID_ARGUMENT", `${tool} 参数校验失败: ${issues}`);
  }
  const nodeError = error as NodeJS.ErrnoException;
  if (nodeError?.code === "ENOENT") {
    return new BridgeError("NOT_FOUND", `${tool} 目标路径不存在`);
  }
  if (nodeError?.code === "EACCES" || nodeError?.code === "EPERM") {
    return new BridgeError("PERMISSION_DENIED", `${tool} 无权限访问目标路径`);
  }
  if (nodeError?.code === "EISDIR") {
    return new BridgeError("NOT_A_FILE", `${tool} 目标是目录`);
  }
  const message = error instanceof Error ? error.message : String(error);
  return new BridgeError("IO_ERROR", `${tool} 执行失败: ${message}`);
}

export function createToolContext(
  whitelist: string[],
  options?: { snapshotDir?: string; deniedPaths?: string[]; signal?: AbortSignal },
): ToolContext {
  return {
    guard: new PathGuard({ whitelist, deniedPaths: options?.deniedPaths }),
    snapshots: new SnapshotStore(options?.snapshotDir),
    signal: options?.signal,
  };
}
