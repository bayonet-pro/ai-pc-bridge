export const CALL_FENCE = "pc-bridge-call";
export const RESULT_FENCE = "pc-bridge-result";

export interface ParsedCall {
  tool: string;
  args: Record<string, unknown>;
  raw: string;
  index: number;
  fingerprint: string;
}

export interface InvalidCall {
  raw: string;
  index: number;
  reason: string;
}

export interface ParseResult {
  calls: ParsedCall[];
  invalid: InvalidCall[];
}

const BLOCK_PATTERN = /(`{3,})[ \t]*pc-bridge-call[ \t]*\r?\n([\s\S]*?)\1[ \t]*(?:\r?\n|$)/g;
const OPEN_PATTERN = /`{3,}[ \t]*pc-bridge-call[ \t]*\r?\n/;

function hashText(value: string): string {
  let first = 0x811c9dc5;
  let second = 0x01000193;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    first = Math.imul(first ^ code, 0x01000193) >>> 0;
    second = Math.imul(second ^ (code + index), 0x85ebca6b) >>> 0;
  }
  return `${first.toString(16).padStart(8, "0")}${second.toString(16).padStart(8, "0")}${value.length.toString(16)}`;
}

export function fingerprintBlock(raw: string, index: number): string {
  return hashText(`${index}:${raw.replace(/\r\n/g, "\n").trim()}`);
}

function parsePayload(
  body: string,
): { tool: string; args: Record<string, unknown> } | { error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { error: "调用块内容不是合法 JSON" };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { error: "调用块必须是 JSON 对象" };
  }
  const record = parsed as Record<string, unknown>;
  if (typeof record.tool !== "string" || record.tool.trim() === "") {
    return { error: "缺少 tool 字段" };
  }
  const args = record.args;
  if (args !== undefined && (typeof args !== "object" || args === null || Array.isArray(args))) {
    return { error: "args 必须是 JSON 对象" };
  }
  return { tool: record.tool.trim(), args: (args ?? {}) as Record<string, unknown> };
}

export function parseCallBlocks(text: string): ParseResult {
  const calls: ParsedCall[] = [];
  const invalid: InvalidCall[] = [];
  const pattern = new RegExp(BLOCK_PATTERN.source, "g");
  let match = pattern.exec(text);
  let index = 0;
  while (match !== null) {
    const raw = match[0].trim();
    const payload = parsePayload(match[2] ?? "");
    if ("error" in payload) {
      invalid.push({ raw, index, reason: payload.error });
    } else {
      calls.push({
        tool: payload.tool,
        args: payload.args,
        raw,
        index,
        fingerprint: fingerprintBlock(raw, index),
      });
    }
    index += 1;
    match = pattern.exec(text);
  }
  return { calls, invalid };
}

export function extractCallBlocks(text: string): ParsedCall[] {
  return parseCallBlocks(text).calls;
}

export function containsCallBlock(text: string): boolean {
  return new RegExp(BLOCK_PATTERN.source, "g").test(text);
}

export function stripCallBlocks(text: string): string {
  return text
    .replace(new RegExp(BLOCK_PATTERN.source, "g"), "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function hasIncompleteCallBlock(text: string): boolean {
  return OPEN_PATTERN.test(stripCallBlocks(text));
}
