import { RESULT_FENCE } from "./call-block.js";
import type { ParsedCall } from "./call-block.js";

export interface ExecuteImage {
  fileName: string;
  mimeType: string;
  base64: string;
  sizeBytes: number;
}

export interface ExecuteResult {
  ok: boolean;
  summary?: string;
  data?: unknown;
  artifacts?: string[];
  truncated?: boolean;
  images?: ExecuteImage[];
  error?: { code: string; message: string };
}

const MAX_DATA_CHARS = 4000;
const MAX_ATTACH_BASE64_CHARS = 14 * 1024 * 1024;
const BASE64_PLACEHOLDER = "<base64 已省略：图片会作为附件直接发送>";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isImagePayload(value: unknown): value is ExecuteImage {
  return (
    isRecord(value) &&
    typeof value.fileName === "string" &&
    typeof value.mimeType === "string" &&
    typeof value.base64 === "string"
  );
}

export function sanitizeImageData(data: unknown, depth = 0): unknown {
  if (depth > 8 || data === null || typeof data !== "object") {
    return data;
  }
  if (Array.isArray(data)) {
    return data.map((item) => sanitizeImageData(item, depth + 1));
  }
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    if (key === "base64" && typeof value === "string") {
      result[key] = BASE64_PLACEHOLDER;
      continue;
    }
    result[key] = sanitizeImageData(value, depth + 1);
  }
  return result;
}

export function collectImages(entries: Array<{ result: ExecuteResult }>): ExecuteImage[] {
  const images: ExecuteImage[] = [];
  const seen = new Set<string>();
  const push = (image: ExecuteImage): void => {
    if (image.base64.length === 0 || image.base64.length > MAX_ATTACH_BASE64_CHARS) {
      return;
    }
    const key = `${image.fileName}|${image.sizeBytes}|${image.base64.length}`;
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    images.push(image);
  };
  for (const entry of entries) {
    for (const image of entry.result.images ?? []) {
      if (isImagePayload(image)) {
        push(image);
      }
    }
    const data = entry.result.data;
    if (isRecord(data)) {
      if (isImagePayload(data)) {
        push(data);
      }
      if (isImagePayload(data.image)) {
        push(data.image);
      }
    }
  }
  return images;
}

export function imageToFile(image: ExecuteImage): File | null {
  try {
    const binary = atob(image.base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return new File([bytes.buffer as ArrayBuffer], image.fileName, { type: image.mimeType });
  } catch {
    return null;
  }
}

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
  const data = serializeData(sanitizeImageData(result.data));
  if (data !== undefined) {
    payload.data = data;
  }
  const images = collectImages([{ result }]);
  if (images.length > 0) {
    payload.attachments = images.map((image) => image.fileName);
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
  const images = collectImages(entries);
  const lines = [
    "工具执行结果（AI PC Bridge）：",
    `\`\`\`${RESULT_FENCE}`,
    body,
    "```",
  ];
  if (images.length > 0) {
    lines.push(
      `图片已作为附件一并发送：${images.map((image) => image.fileName).join("、")}（请直接查看附件，不要解析 base64）。`,
    );
  }
  lines.push("请基于以上真实结果继续回答，不要复述原始 JSON。");
  return lines.join("\n");
}
