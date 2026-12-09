import type { ApprovalActionType, RiskLevel } from "@ai-pc-bridge/shared";
import { z } from "zod";
import { BridgeError } from "../errors.js";
import { SnapshotStore } from "../storage/snapshots.js";
import { PathGuard } from "../fs/path-guard.js";
import { enforceToolPolicy, toPolicyInfo } from "./policy-gate.js";
import {
  CsvAggregateArgs,
  csvAggregate,
} from "./csv.js";
import {
  FsListDirArgs,
  FsReadImageArgs,
  FsReadTextArgs,
  FsSearchFilesArgs,
  FsWriteTextArgs,
  fsListDir,
  fsReadImage,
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
import {
  DesktopClickAtArgs,
  DesktopInspectControlsArgs,
  DesktopInvokeControlArgs,
  DesktopListWindowsArgs,
  DesktopScreenshotArgs,
  desktopClickAt,
  desktopInspectControls,
  desktopInvokeControl,
  desktopListWindows,
  desktopScreenshot,
} from "./desktop.js";
import type { ToolContext, ToolEnforcement, ToolSuccess } from "./types.js";
import {
  WebClickArgs,
  WebClickAtArgs,
  WebFillInputArgs,
  WebListTabsArgs,
  WebOpenTabArgs,
  WebScreenshotArgs,
  WebScrollArgs,
  WebSelectArgs,
  WebSnapshotArgs,
  WebUploadFileArgs,
  webClick,
  webClickAt,
  webFillInput,
  webGetDomSnapshot,
  webListTabs,
  webOpenTab,
  webScreenshot,
  webScroll,
  webSelect,
  webUploadFile,
} from "./web.js";

export interface ToolDescriptor {
  name: string;
  description: string;
  riskLevel: RiskLevel;
  schema: z.ZodTypeAny;
  readOnly?: boolean;
  actionType?: ApprovalActionType;
  tags?: readonly string[];
}

export const TOOL_DEFINITIONS: readonly ToolDescriptor[] = [
  {
    name: "fs_list_dir",
    description: "列出授权目录内的文件与子目录（支持深度与扩展名过滤）；不传 path 时列出全部授权根目录。",
    riskLevel: "low",
    schema: FsListDirArgs,
    readOnly: true,
  },
  {
    name: "fs_search_files",
    description: "在授权目录内按文件名或文本内容关键字搜索文件。",
    riskLevel: "low",
    schema: FsSearchFilesArgs,
    readOnly: true,
  },
  {
    name: "fs_read_text",
    description: "读取文本 / Markdown / JSON / CSV 文件内容（自动截断，拒绝二进制文件）。",
    riskLevel: "low",
    schema: FsReadTextArgs,
    readOnly: true,
  },
  {
    name: "fs_read_image",
    description:
      "读取授权目录内的图片（.png/.jpg/.jpeg/.webp/.gif，默认 ≤10MB），返回文件名、MIME 类型与 base64 图片载荷，并作为标准 MCP image 内容块回传，供网页 AI 直接查看。",
    riskLevel: "low",
    schema: FsReadImageArgs,
    readOnly: true,
  },
  {
    name: "fs_write_text",
    description: "写入文本文件；覆盖已有文件前会自动备份到快照目录，并返回快照路径。",
    riskLevel: "medium",
    schema: FsWriteTextArgs,
    actionType: "fs.overwrite",
  },
  {
    name: "office_read_excel",
    description: "读取 Excel 工作表（支持指定工作表、单元格范围、表头行）。",
    riskLevel: "low",
    schema: OfficeReadExcelArgs,
    readOnly: true,
  },
  {
    name: "office_write_excel",
    description: "生成 / 覆盖 Excel 文件；覆盖前自动备份原文件并返回快照路径。",
    riskLevel: "medium",
    schema: OfficeWriteExcelArgs,
    actionType: "office.write",
  },
  {
    name: "office_read_pdf_text",
    description: "提取本地 PDF 文本内容（纯 JS 解析，支持页数与字符数截断）。",
    riskLevel: "low",
    schema: OfficeReadPdfTextArgs,
    readOnly: true,
  },
  {
    name: "shell_run",
    description:
      "在授权目录内执行终端命令（默认 30s 超时、输出截断）；返回值带独立风险评估结果（低/中/高/危急 + 命中规则）。",
    riskLevel: "medium",
    schema: ShellRunArgs,
    actionType: "shell.command",
  },
  {
    name: "csv_aggregate",
    description: "汇总多个 CSV 文件的指定数值列，返回逐个文件的行数/合计与可写入 Excel 的结果行。",
    riskLevel: "low",
    schema: CsvAggregateArgs,
    readOnly: true,
  },
  {
    name: "web_open_tab",
    description:
      "在浏览器「AI 格子」标签组中打开网页（只有格子内标签可被 web_* 操作，不会影响用户个人标签页）。",
    riskLevel: "low",
    schema: WebOpenTabArgs,
  },
  {
    name: "web_list_tabs",
    description: "列出当前「AI 格子」内的标签页（tabId / 标题 / URL），绝不暴露用户个人标签页。",
    riskLevel: "low",
    schema: WebListTabsArgs,
    readOnly: true,
  },
  {
    name: "web_get_dom_snapshot",
    description:
      "提取格子内标签页当前可视/可交互元素（按钮、链接、输入框、下拉框、文件框），分配 e1/e2 短句柄并返回精简语义信息；不回传原始 HTML。",
    riskLevel: "low",
    schema: WebSnapshotArgs,
    readOnly: true,
  },
  {
    name: "web_click",
    description: "点击格子内标签页中快照句柄对应的元素（如 e3）；敏感页面会触发人工审批。",
    riskLevel: "medium",
    schema: WebClickArgs,
  },
  {
    name: "web_click_at",
    description:
      "按网页可视区坐标 (x, y) 点击「AI 格子」内标签页，用于 canvas / 自绘渲染等没有 DOM 句柄的页面；坐标以 web_screenshot 返回的图片像素为准（若图片与可视区尺寸不同按比例换算）。敏感页面会触发人工审批；浏览器里的网页请用本工具，不要用 desktop_click_at。",
    riskLevel: "medium",
    schema: WebClickAtArgs,
  },
  {
    name: "web_fill_input",
    description: "向格子内标签页的输入框/文本域（快照句柄）填入文本；密码等敏感页面会触发人工审批。",
    riskLevel: "medium",
    schema: WebFillInputArgs,
  },
  {
    name: "web_select",
    description: "选择格子内标签页中下拉框（快照句柄）的指定选项值。",
    riskLevel: "medium",
    schema: WebSelectArgs,
  },
  {
    name: "web_scroll",
    description: "滚动格子内标签页（方向 up/down/top/bottom，可指定句柄滚动到该元素）。",
    riskLevel: "low",
    schema: WebScrollArgs,
    readOnly: true,
  },
  {
    name: "web_upload_file",
    description:
      "把白名单目录内的文件（≤5MB）注入格子内页面的 <input type=file>：经 PathGuard 校验、base64 传输，扩展侧用 DataTransfer 构造 File 后触发 change；上传操作强制人工审批。",
    riskLevel: "high",
    schema: WebUploadFileArgs,
    actionType: "web.upload",
  },
  {
    name: "web_screenshot",
    description:
      "截取「AI 格子」内指定标签页当前可见画面（只含网页内容，不含浏览器边框/桌面），PNG 自动作为附件回填；截取时该标签页会短暂切到前台，完成后自动切回。截网页请用本工具，不要用 desktop_screenshot。",
    riskLevel: "low",
    schema: WebScreenshotArgs,
    readOnly: true,
  },
  {
    name: "desktop_list_windows",
    description:
      "列出可见桌面窗口（hwnd、标题、进程名、窗口坐标）；只读，自动过滤零宽高与隐藏的系统窗口。",
    riskLevel: "low",
    schema: DesktopListWindowsArgs,
    readOnly: true,
  },
  {
    name: "desktop_inspect_controls",
    description:
      "读取目标窗口的精简 UIA 控件树（限制最大深度与节点数），分配 c1/c2 短句柄并标注支持的 Invoke/Value/Toggle 等 Pattern；只读。",
    riskLevel: "low",
    schema: DesktopInspectControlsArgs,
    readOnly: true,
  },
  {
    name: "desktop_invoke_control",
    description:
      "通过 UIA Pattern（Invoke/SetValue/Toggle）后台操作控件，不抢焦点、不移动鼠标；聊天/邮件软件中的「发送」类控件会自动打上 external_send 红线并强制人工审批。",
    riskLevel: "medium",
    schema: DesktopInvokeControlArgs,
  },
  {
    name: "desktop_screenshot",
    description:
      "截取目标窗口 PNG（自动缩放控制体积），用于读不到 UIA 控件的自绘界面兜底定位；只读。",
    riskLevel: "low",
    schema: DesktopScreenshotArgs,
    readOnly: true,
  },
  {
    name: "desktop_click_at",
    description:
      "真鼠标兜底点击（窗口内相对坐标），仅用于读不到 UIA 控件的自绘界面；桌面端右下角弹出 3 秒倒计时保护，assist 档需人工允许，auto 档 3 秒内未拒绝才执行。",
    riskLevel: "high",
    schema: DesktopClickAtArgs,
  },
];

type ToolHandler = (rawArgs: unknown, ctx: ToolContext) => Promise<ToolSuccess>;

const HANDLERS: Record<string, ToolHandler> = {
  fs_list_dir: (rawArgs, ctx) => fsListDir(FsListDirArgs.parse(rawArgs), ctx),
  fs_search_files: (rawArgs, ctx) => fsSearchFiles(FsSearchFilesArgs.parse(rawArgs), ctx),
  fs_read_text: (rawArgs, ctx) => fsReadText(FsReadTextArgs.parse(rawArgs), ctx),
  fs_read_image: (rawArgs, ctx) => fsReadImage(FsReadImageArgs.parse(rawArgs), ctx),
  fs_write_text: (rawArgs, ctx) => fsWriteText(FsWriteTextArgs.parse(rawArgs), ctx),
  office_read_excel: (rawArgs, ctx) => officeReadExcel(OfficeReadExcelArgs.parse(rawArgs), ctx),
  office_write_excel: (rawArgs, ctx) =>
    officeWriteExcel(OfficeWriteExcelArgs.parse(rawArgs), ctx),
  office_read_pdf_text: (rawArgs, ctx) =>
    officeReadPdfText(OfficeReadPdfTextArgs.parse(rawArgs), ctx),
  shell_run: (rawArgs, ctx) => shellRun(ShellRunArgs.parse(rawArgs), ctx),
  csv_aggregate: (rawArgs, ctx) => csvAggregate(CsvAggregateArgs.parse(rawArgs), ctx),
  web_open_tab: (rawArgs, ctx) => webOpenTab(WebOpenTabArgs.parse(rawArgs), ctx),
  web_list_tabs: (rawArgs, ctx) => webListTabs(WebListTabsArgs.parse(rawArgs), ctx),
  web_get_dom_snapshot: (rawArgs, ctx) =>
    webGetDomSnapshot(WebSnapshotArgs.parse(rawArgs), ctx),
  web_click: (rawArgs, ctx) => webClick(WebClickArgs.parse(rawArgs), ctx),
  web_click_at: (rawArgs, ctx) => webClickAt(WebClickAtArgs.parse(rawArgs), ctx),
  web_fill_input: (rawArgs, ctx) => webFillInput(WebFillInputArgs.parse(rawArgs), ctx),
  web_select: (rawArgs, ctx) => webSelect(WebSelectArgs.parse(rawArgs), ctx),
  web_scroll: (rawArgs, ctx) => webScroll(WebScrollArgs.parse(rawArgs), ctx),
  web_upload_file: (rawArgs, ctx) => webUploadFile(WebUploadFileArgs.parse(rawArgs), ctx),
  web_screenshot: (rawArgs, ctx) => webScreenshot(WebScreenshotArgs.parse(rawArgs), ctx),
  desktop_list_windows: (rawArgs, ctx) =>
    desktopListWindows(DesktopListWindowsArgs.parse(rawArgs), ctx),
  desktop_inspect_controls: (rawArgs, ctx) =>
    desktopInspectControls(DesktopInspectControlsArgs.parse(rawArgs), ctx),
  desktop_invoke_control: (rawArgs, ctx) =>
    desktopInvokeControl(DesktopInvokeControlArgs.parse(rawArgs), ctx),
  desktop_screenshot: (rawArgs, ctx) =>
    desktopScreenshot(DesktopScreenshotArgs.parse(rawArgs), ctx),
  desktop_click_at: (rawArgs, ctx) => desktopClickAt(DesktopClickAtArgs.parse(rawArgs), ctx),
};

export function listTools(): readonly ToolDescriptor[] {
  return TOOL_DEFINITIONS;
}

async function enforcePolicy(
  name: string,
  rawArgs: unknown,
  ctx: ToolContext,
  enforcement: ToolEnforcement,
): Promise<void> {
  const descriptor = TOOL_DEFINITIONS.find((definition) => definition.name === name);
  await enforceToolPolicy(name, toPolicyInfo(name, descriptor), rawArgs, ctx, enforcement);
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
  const enforcement = ctx.enforcement;
  const ownScope = !ctx.signal ? enforcement?.emergency?.createScope() : undefined;
  const effectiveCtx: ToolContext = ownScope ? { ...ctx, signal: ownScope.signal } : ctx;
  const startedAt = Date.now();
  try {
    if (enforcement) {
      await enforcePolicy(name, rawArgs, effectiveCtx, enforcement);
    }
    const result = await handler(rawArgs, effectiveCtx);
    await enforcement?.audit?.log({
      type: "result",
      callId: enforcement.callId,
      chainId: enforcement.chainId,
      stepId: enforcement.stepId,
      tool: name,
      ok: true,
      durationMs: Date.now() - startedAt,
      summary: result.summary,
      detail: {
        artifacts: result.artifacts?.map((artifact) => artifact.path),
        truncated: result.truncated ?? false,
      },
    });
    return result;
  } catch (error) {
    const normalized = normalizeToolError(error, name);
    await enforcement?.audit?.log({
      type: "result",
      callId: enforcement.callId,
      chainId: enforcement.chainId,
      stepId: enforcement.stepId,
      tool: name,
      ok: false,
      durationMs: Date.now() - startedAt,
      error: { code: normalized.code, message: normalized.message },
    });
    throw normalized;
  } finally {
    if (ownScope) {
      enforcement?.emergency?.releaseScope(ownScope);
    }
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
  options?: {
    snapshotDir?: string;
    deniedPaths?: string[];
    signal?: AbortSignal;
    enforcement?: ToolEnforcement;
    extension?: ToolContext["extension"];
    desktop?: ToolContext["desktop"];
  },
): ToolContext {
  return {
    guard: new PathGuard({ whitelist, deniedPaths: options?.deniedPaths }),
    snapshots: new SnapshotStore(options?.snapshotDir),
    signal: options?.signal,
    enforcement: options?.enforcement,
    extension: options?.extension,
    desktop: options?.desktop,
  };
}
