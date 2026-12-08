import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { ApprovalActionType } from "@ai-pc-bridge/shared";
import { z } from "zod";
import { BridgeError } from "../errors.js";
import { enforceToolPolicy } from "./policy-gate.js";
import type { ToolContext, ToolSuccess } from "./types.js";

const TabId = z.number().int().positive();

export const WEB_UPLOAD_MAX_BYTES = 5 * 1024 * 1024;

export const WebOpenTabArgs = z.object({
  url: z.string().url().max(2048),
  active: z.boolean().default(true),
});
export const WebListTabsArgs = z.object({});
export const WebSnapshotArgs = z.object({
  tabId: TabId,
  maxElements: z.number().int().min(1).max(300).default(80),
});
export const WebClickArgs = z.object({
  tabId: TabId,
  handle: z.string().regex(/^e\d{1,4}$/, "句柄形如 e1"),
});
export const WebFillInputArgs = z.object({
  tabId: TabId,
  handle: z.string().regex(/^e\d{1,4}$/, "句柄形如 e1"),
  text: z.string().max(8000),
});
export const WebSelectArgs = z.object({
  tabId: TabId,
  handle: z.string().regex(/^e\d{1,4}$/, "句柄形如 e1"),
  value: z.string().max(500),
});
export const WebScrollArgs = z.object({
  tabId: TabId,
  direction: z.enum(["up", "down", "top", "bottom"]).default("down"),
  amount: z.number().int().min(1).max(20).default(1),
  handle: z
    .string()
    .regex(/^e\d{1,4}$/, "句柄形如 e1")
    .optional(),
});
export const WebUploadFileArgs = z.object({
  tabId: TabId,
  handle: z.string().regex(/^e\d{1,4}$/, "句柄形如 e1"),
  path: z.string().min(1),
});

export type WebOpenTabArgsType = z.infer<typeof WebOpenTabArgs>;
export type WebSnapshotArgsType = z.infer<typeof WebSnapshotArgs>;
export type WebClickArgsType = z.infer<typeof WebClickArgs>;
export type WebFillInputArgsType = z.infer<typeof WebFillInputArgs>;
export type WebSelectArgsType = z.infer<typeof WebSelectArgs>;
export type WebScrollArgsType = z.infer<typeof WebScrollArgs>;
export type WebUploadFileArgsType = z.infer<typeof WebUploadFileArgs>;

interface OpenTabResult {
  tabId: number;
  url: string;
  title: string;
  groupId: number | null;
}

interface ListTabsResult {
  tabs: Array<{ tabId: number; url: string; title: string; active: boolean; groupId: number | null }>;
}

interface SnapshotResult {
  url: string;
  title: string;
  count: number;
  truncated: boolean;
  sensitive: string[];
  elements: Array<Record<string, unknown>>;
}

interface ActionResult {
  handle?: string;
  detail?: string;
}

interface InspectResult {
  sensitive?: unknown;
  url?: string;
  title?: string;
}

const MIME_BY_EXTENSION: Record<string, string> = {
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".json": "application/json",
  ".csv": "text/csv",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".zip": "application/zip",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};

function mimeOf(filePath: string): string {
  return MIME_BY_EXTENSION[path.extname(filePath).toLowerCase()] ?? "application/octet-stream";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function callWeb<T>(
  ctx: ToolContext,
  method: string,
  params: Record<string, unknown>,
  timeoutMs = 30_000,
): Promise<T> {
  const bridge = ctx.extension;
  if (bridge === undefined) {
    throw new BridgeError(
      "NOT_FOUND",
      "浏览器扩展未连接：web_* 工具需要经由在线扩展的本地网关（MCP HTTP / WebSocket）调用",
    );
  }
  try {
    return (await bridge.call(`web.${method}`, params, { timeoutMs })) as T;
  } catch (error) {
    if (error instanceof BridgeError) {
      throw error;
    }
    throw new BridgeError("WEB_PAGE_ERROR", `网页操作失败（${method}）：${errorMessage(error)}`);
  }
}

function normalizeTags(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return [...new Set(value.filter((item): item is string => typeof item === "string" && item !== ""))].slice(0, 8);
}

function sensitiveActionType(tags: readonly string[]): ApprovalActionType {
  if (tags.includes("payment")) {
    return "web.payment";
  }
  if (tags.includes("password")) {
    return "credential.access";
  }
  return "web.submit";
}

const SENSITIVE_LABELS: Record<string, string> = {
  payment: "支付/结算区域",
  password: "密码输入",
  captcha: "验证码",
};

async function guardSensitivePage(
  tool: string,
  ctx: ToolContext,
  tabId: number,
  args: Record<string, unknown>,
  options: { requireApproval: boolean },
): Promise<boolean> {
  const info = await callWeb<InspectResult>(ctx, "inspect", { tabId }, 15_000);
  const tags = normalizeTags(info.sensitive);
  if (tags.length === 0) {
    return false;
  }
  const labels = tags.map((tag) => SENSITIVE_LABELS[tag] ?? tag).join("、");
  if (!options.requireApproval) {
    return true;
  }
  const enforcement = ctx.enforcement;
  if (enforcement === undefined) {
    throw new BridgeError(
      "SENSITIVE_PAGE",
      `页面疑似敏感页面（${labels}），缺少审批通道，已强制拦截 ${tool}`,
    );
  }
  const actionType = sensitiveActionType(tags);
  await enforceToolPolicy(
    tool,
    { name: tool, riskLevel: "high", readOnly: false, actionType },
    { ...args, tabId },
    ctx,
    enforcement,
    { tags, actionType, riskLevel: "high" },
  );
  return true;
}

function assertRecord(value: unknown, method: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null) {
    throw new BridgeError("WEB_PAGE_ERROR", `扩展返回的 web.${method} 结果格式异常`);
  }
  return value as Record<string, unknown>;
}

export async function webOpenTab(
  args: WebOpenTabArgsType,
  ctx: ToolContext,
): Promise<ToolSuccess> {
  const data = assertRecord(
    await callWeb(ctx, "open_tab", { url: args.url, active: args.active }, 20_000),
    "open_tab",
  ) as unknown as OpenTabResult;
  if (typeof data.tabId !== "number") {
    throw new BridgeError("WEB_PAGE_ERROR", "扩展未返回标签页编号");
  }
  return {
    ok: true,
    summary: `已在「AI 格子」打开 ${typeof data.url === "string" && data.url !== "" ? data.url : args.url}（标签页 #${data.tabId}）`,
    data,
  };
}

export async function webListTabs(
  _args: z.infer<typeof WebListTabsArgs>,
  ctx: ToolContext,
): Promise<ToolSuccess> {
  const data = (await callWeb(ctx, "list_tabs", {}, 10_000)) as unknown as ListTabsResult;
  const tabs = Array.isArray(data?.tabs) ? data.tabs : [];
  return {
    ok: true,
    summary: `AI 格子内共有 ${tabs.length} 个标签页`,
    data: { tabs },
  };
}

export async function webGetDomSnapshot(
  args: WebSnapshotArgsType,
  ctx: ToolContext,
): Promise<ToolSuccess> {
  const data = (await callWeb(
    ctx,
    "snapshot",
    { tabId: args.tabId, maxElements: args.maxElements },
    20_000,
  )) as unknown as SnapshotResult;
  const count = typeof data?.count === "number" ? data.count : 0;
  const sensitive = normalizeTags(data?.sensitive);
  const sensitiveNote = sensitive.length > 0 ? `；敏感特征：${sensitive.join("、")}` : "";
  return {
    ok: true,
    summary: `已提取标签页 #${args.tabId} 的 ${count} 个可交互元素（句柄 e1…e${count}）${sensitiveNote}`,
    data: {
      url: data?.url ?? "",
      title: data?.title ?? "",
      count,
      truncated: data?.truncated === true,
      sensitive,
      elements: Array.isArray(data?.elements) ? data.elements : [],
    },
  };
}

export async function webClick(args: WebClickArgsType, ctx: ToolContext): Promise<ToolSuccess> {
  const sensitive = await guardSensitivePage("web_click", ctx, args.tabId, { handle: args.handle }, {
    requireApproval: true,
  });
  const result = (await callWeb(
    ctx,
    "click",
    { tabId: args.tabId, handle: args.handle, allowSensitive: sensitive },
  )) as unknown as ActionResult;
  return {
    ok: true,
    summary: `已点击标签页 #${args.tabId} 的元素 ${args.handle}${sensitive ? "（敏感页面，已审批）" : ""}`,
    data: { tabId: args.tabId, handle: args.handle, result },
  };
}

export async function webFillInput(
  args: WebFillInputArgsType,
  ctx: ToolContext,
): Promise<ToolSuccess> {
  const sensitive = await guardSensitivePage(
    "web_fill_input",
    ctx,
    args.tabId,
    { handle: args.handle, textLength: args.text.length },
    { requireApproval: true },
  );
  const result = (await callWeb(ctx, "fill", {
    tabId: args.tabId,
    handle: args.handle,
    text: args.text,
    allowSensitive: sensitive,
  })) as unknown as ActionResult;
  return {
    ok: true,
    summary: `已向标签页 #${args.tabId} 的 ${args.handle} 填入 ${args.text.length} 个字符${
      sensitive ? "（敏感页面，已审批）" : ""
    }`,
    data: { tabId: args.tabId, handle: args.handle, result },
  };
}

export async function webSelect(args: WebSelectArgsType, ctx: ToolContext): Promise<ToolSuccess> {
  const sensitive = await guardSensitivePage(
    "web_select",
    ctx,
    args.tabId,
    { handle: args.handle, value: args.value },
    { requireApproval: true },
  );
  const result = (await callWeb(ctx, "select", {
    tabId: args.tabId,
    handle: args.handle,
    value: args.value,
    allowSensitive: sensitive,
  })) as unknown as ActionResult;
  return {
    ok: true,
    summary: `已选择标签页 #${args.tabId} 的 ${args.handle} 选项 ${args.value}`,
    data: { tabId: args.tabId, handle: args.handle, result },
  };
}

export async function webScroll(args: WebScrollArgsType, ctx: ToolContext): Promise<ToolSuccess> {
  const result = (await callWeb(ctx, "scroll", {
    tabId: args.tabId,
    direction: args.direction,
    amount: args.amount,
    handle: args.handle,
  })) as unknown as ActionResult;
  return {
    ok: true,
    summary: `已滚动标签页 #${args.tabId}（${args.direction}）`,
    data: { tabId: args.tabId, result },
  };
}

export async function webUploadFile(
  args: WebUploadFileArgsType,
  ctx: ToolContext,
): Promise<ToolSuccess> {
  const resolved = await ctx.guard.resolveExisting(args.path);
  const info = await stat(resolved);
  if (!info.isFile()) {
    throw new BridgeError("NOT_A_FILE", `不是文件：${resolved}`);
  }
  if (info.size > WEB_UPLOAD_MAX_BYTES) {
    throw new BridgeError(
      "LIMIT_EXCEEDED",
      `文件超过上传上限 ${Math.floor(WEB_UPLOAD_MAX_BYTES / 1024 / 1024)}MB：${resolved}`,
    );
  }
  const buffer = await readFile(resolved);
  const allowSensitive = await guardSensitivePage(
    "web_upload_file",
    ctx,
    args.tabId,
    { handle: args.handle, path: resolved },
    { requireApproval: false },
  );
  const result = (await callWeb(
    ctx,
    "upload",
    {
      tabId: args.tabId,
      handle: args.handle,
      allowSensitive,
      file: {
        name: path.basename(resolved),
        mimeType: mimeOf(resolved),
        size: buffer.byteLength,
        base64: buffer.toString("base64"),
      },
    },
    45_000,
  )) as unknown as ActionResult;
  const kb = Math.max(1, Math.round(buffer.byteLength / 1024));
  return {
    ok: true,
    summary: `已上传 ${path.basename(resolved)}（${kb} KB）到标签页 #${args.tabId} 的 ${args.handle}`,
    data: { tabId: args.tabId, handle: args.handle, bytes: buffer.byteLength, result },
    artifacts: [{ path: resolved, bytes: buffer.byteLength, mimeType: mimeOf(resolved) }],
  };
}
