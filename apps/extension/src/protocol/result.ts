import { RESULT_FENCE } from "./call-block.js";
import type { ParsedCall } from "./call-block.js";

export interface ExecuteResult {
  ok: boolean;
  summary?: string;
  data?: unknown;
  artifacts?: string[];
  truncated?: boolean;
  error?: { code: string; message: string };
}

const MAX_DATA_CHARS = 4000;

function serializeData(data: unknown): unknown {
  if (data === undefined) {
    return undefined;
  }
  const text = JSON.stringify(data);
  if (text === undefined) {
    return undefined;
  }
  if (text.length <= MAX_DATA_CHARS) {
    return data;
  }
  return `${text.slice(0, MAX_DATA_CHARS)}…<数据过大已截断，共 ${text.length} 字符>`;
}

function buildPayload(call: ParsedCall, result: ExecuteResult): Record<string, unknown> {
  if (!result.ok) {
    return {
      tool: call.tool,
      ok: false,
      error: result.error ?? { code: "UNKNOWN", message: "工具执行失败" },
    };
  }
  const payload: Record<string, unknown> = {
    tool: call.tool,
    ok: true,
    summary: result.summary ?? "",
  };
  const data = serializeData(result.data);
  if (data !== undefined) {
    payload.data = data;
  }
  if (result.artifacts && result.artifacts.length > 0) {
    payload.artifacts = result.artifacts;
  }
  if (result.truncated) {
    payload.truncated = true;
  }
  return payload;
}

export function buildResultMessage(
  entries: Array<{ call: ParsedCall; result: ExecuteResult }>,
): string {
  const payloads = entries.map((entry) => buildPayload(entry.call, entry.result));
  const body = JSON.stringify(payloads.length === 1 ? payloads[0] : payloads, null, 2);
  return [
    "工具执行结果（AI PC Bridge）：",
    `\`\`\`${RESULT_FENCE}`,
    body,
    "```",
    "请基于以上真实结果继续回答，不要复述原始 JSON。",
  ].join("\n");
}
