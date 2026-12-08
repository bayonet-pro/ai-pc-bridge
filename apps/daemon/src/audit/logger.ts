import { appendFile, mkdir, readFile, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type { PermissionMode, RiskLevel } from "@ai-pc-bridge/shared";

const SENSITIVE_KEY =
  /pass(word|wd)?|pwd|token|secret|cookie|api[-_]?key|authorization|credential|session/i;
const CONTENT_KEY =
  /^(content|body|data|text|html|buffer|payload|rows|values|file|contentbase64|base64)$/i;

const MAX_STRING_CHARS = 300;
const MAX_ARRAY_ITEMS = 50;
const MAX_DEPTH = 6;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function redactSecrets(
  value: unknown,
  key = "",
  depth = 0,
  seen = new WeakSet<object>(),
): unknown {
  if (key !== "" && SENSITIVE_KEY.test(key)) {
    return "[REDACTED]";
  }
  if (typeof value === "string") {
    if (key !== "" && CONTENT_KEY.test(key)) {
      return `<内容已省略，${value.length} 字符>`;
    }
    if (value.length > MAX_STRING_CHARS) {
      return `${value.slice(0, 100)}…<${value.length} 字符>`;
    }
    return value;
  }
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (depth >= MAX_DEPTH) {
    return "[MaxDepth]";
  }
  if (seen.has(value)) {
    return "[Circular]";
  }
  seen.add(value);
  if (isRecord(value) && key !== "" && CONTENT_KEY.test(key)) {
    return "<内容已省略（对象）>";
  }
  if (Array.isArray(value)) {
    const items = value
      .slice(0, MAX_ARRAY_ITEMS)
      .map((item) => redactSecrets(item, "", depth + 1, seen));
    if (value.length > MAX_ARRAY_ITEMS) {
      items.push(`…<共 ${value.length} 项>`);
    }
    return items;
  }
  const result: Record<string, unknown> = {};
  for (const [entryKey, entryValue] of Object.entries(value)) {
    result[entryKey] = redactSecrets(entryValue, entryKey, depth + 1, seen);
  }
  return result;
}

export type AuditEventType =
  | "decision"
  | "approval_decision"
  | "result"
  | "emergency"
  | "snapshot";

export interface AuditEvent {
  type: AuditEventType;
  callId?: string;
  chainId?: string;
  stepId?: string;
  tool?: string;
  mode?: PermissionMode;
  action?: string;
  riskLevel?: RiskLevel;
  ok?: boolean;
  durationMs?: number;
  summary?: string;
  args?: unknown;
  detail?: unknown;
  error?: { code: string; message: string };
}

export interface AuditLoggerOptions {
  directory?: string;
  now?: () => Date;
  maxSummaryChars?: number;
  maxLineBytes?: number;
}

export interface AuditRecord {
  ts: string;
  type: AuditEventType;
  callId?: string;
  chainId?: string;
  stepId?: string;
  tool?: string;
  mode?: PermissionMode;
  action?: string;
  riskLevel?: RiskLevel;
  ok?: boolean;
  durationMs?: number;
  summary?: string;
  error?: { code: string; message: string };
}

const DEFAULT_MAX_SUMMARY_CHARS = 500;
const DEFAULT_MAX_LINE_BYTES = 8192;

export class AuditLogger {
  private readonly baseDir: string;
  private readonly now: () => Date;
  private readonly maxSummaryChars: number;
  private readonly maxLineBytes: number;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(options: AuditLoggerOptions = {}) {
    this.baseDir =
      options.directory ??
      process.env.AI_PC_BRIDGE_AUDIT_DIR ??
      path.join(homedir(), ".ai-pc-bridge", "audit");
    this.now = options.now ?? (() => new Date());
    this.maxSummaryChars = options.maxSummaryChars ?? DEFAULT_MAX_SUMMARY_CHARS;
    this.maxLineBytes = options.maxLineBytes ?? DEFAULT_MAX_LINE_BYTES;
  }

  get directory(): string {
    return this.baseDir;
  }

  log(event: AuditEvent): Promise<void> {
    const now = this.now();
    const record: Record<string, unknown> = {
      ts: now.toISOString(),
      ...event,
    };
    if (typeof event.summary === "string") {
      record.summary =
        event.summary.length <= this.maxSummaryChars
          ? event.summary
          : `${event.summary.slice(0, this.maxSummaryChars)}…<截断>`;
    }
    if (event.args !== undefined) {
      record.args = redactSecrets(event.args);
    }
    if (event.detail !== undefined) {
      record.detail = redactSecrets(event.detail);
    }
    let line = JSON.stringify(record);
    if (Buffer.byteLength(line, "utf8") > this.maxLineBytes) {
      record.args = "<参数过大，已省略>";
      record.detail = "<详情过大，已省略>";
      line = JSON.stringify(record);
    }
    const filePath = path.join(
      this.baseDir,
      `audit-${now.toISOString().slice(0, 10)}.jsonl`,
    );
    this.writeQueue = this.writeQueue
      .then(async () => {
        await mkdir(this.baseDir, { recursive: true });
        await appendFile(filePath, `${line}\n`, "utf8");
      })
      .catch(() => {
        // 审计写入失败绝不能影响工具执行本身
      });
    return this.writeQueue;
  }

  async readRecent(limit = 50): Promise<AuditRecord[]> {
    const safeLimit = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 500) : 50;
    let files: string[] = [];
    try {
      files = (await readdir(this.baseDir))
        .filter((name) => name.startsWith("audit-") && name.endsWith(".jsonl"))
        .sort()
        .reverse();
    } catch {
      return [];
    }
    const records: AuditRecord[] = [];
    for (const name of files) {
      if (records.length >= safeLimit) {
        break;
      }
      let content = "";
      try {
        content = await readFile(path.join(this.baseDir, name), "utf8");
      } catch {
        continue;
      }
      const lines = content.split(/\r?\n/).filter((line) => line.trim() !== "");
      for (let index = lines.length - 1; index >= 0 && records.length < safeLimit; index -= 1) {
        const line = lines[index];
        if (!line) {
          continue;
        }
        try {
          records.push(JSON.parse(line) as AuditRecord);
        } catch {
          continue;
        }
      }
    }
    return records;
  }
}
