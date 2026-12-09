import { randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { MAX_CHAIN_STEPS, runChain } from "../chain/runner.js";
import type { ChainStepDefinition, ChainStepUpdate } from "../chain/runner.js";
import { BridgeError } from "../errors.js";
import { TOOL_DEFINITIONS, executeTool } from "../tools/index.js";
import type { ToolContext, ToolSuccess } from "../tools/types.js";

export const ChainRunToolArgs = z.object({
  steps: z
    .array(
      z.object({
        id: z.string().min(1),
        tool: z.string().min(1),
        args: z.record(z.unknown()).optional(),
        saveAs: z.string().min(1).optional(),
      }),
    )
    .min(1)
    .max(MAX_CHAIN_STEPS),
  compact: z.boolean().default(true),
});
export type ChainRunToolArgsType = z.infer<typeof ChainRunToolArgs>;

export interface McpBridgeOptions {
  createContext: (ids?: { callId?: string; chainId?: string; stepId?: string }) => ToolContext;
  onStep?: (update: ChainStepUpdate) => void;
  name?: string;
  version?: string;
}

export type McpContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

export interface McpToolResult {
  [key: string]: unknown;
  content: McpContentBlock[];
  isError?: boolean;
}

function toBridgeError(error: unknown): BridgeError {
  if (error instanceof BridgeError) {
    return error;
  }
  if (error instanceof z.ZodError) {
    return new BridgeError(
      "INVALID_ARGUMENT",
      `参数校验失败: ${error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`).join("; ")}`,
    );
  }
  const message = error instanceof Error ? error.message : String(error);
  return new BridgeError("IO_ERROR", message);
}

function successResult(payload: unknown): McpToolResult {
  return { content: [{ type: "text", text: JSON.stringify(payload, null, 2) }] };
}

function errorResult(error: unknown): McpToolResult {
  const bridgeError = toBridgeError(error);
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify({ error: { code: bridgeError.code, message: bridgeError.message } }),
      },
    ],
    isError: true,
  };
}

function toPayload(result: ToolSuccess): Record<string, unknown> {
  return {
    summary: result.summary,
    truncated: result.truncated ?? false,
    artifacts: result.artifacts ?? [],
    data: result.data,
  };
}

// 图片二进制只在 image 内容块里出现一次，文本载荷中的 base64 一律替换为占位符
function stripImageBase64(value: unknown, depth = 0): unknown {
  if (depth > 8 || value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => stripImageBase64(item, depth + 1));
  }
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (key === "base64" && typeof item === "string") {
      result[key] = `<${item.length} 字符的 base64 已作为 image 内容块返回>`;
      continue;
    }
    result[key] = stripImageBase64(item, depth + 1);
  }
  return result;
}

function toolResult(result: ToolSuccess): McpToolResult {
  const images = result.images ?? [];
  if (images.length === 0) {
    return successResult(toPayload(result));
  }
  const payload = toPayload({ ...result, data: stripImageBase64(result.data) });
  return {
    content: [
      { type: "text", text: JSON.stringify(payload, null, 2) },
      ...images.map((image) => ({
        type: "image" as const,
        data: image.base64,
        mimeType: image.mimeType,
      })),
    ],
  };
}

export function createMcpServer(options: McpBridgeOptions): McpServer {
  const server = new McpServer({
    name: options.name ?? "ai-pc-bridge",
    version: options.version ?? "0.1.3",
  });

  for (const descriptor of TOOL_DEFINITIONS) {
    server.registerTool(
      descriptor.name,
      {
        title: descriptor.name,
        description: descriptor.description,
        inputSchema: descriptor.schema,
        annotations: {
          readOnlyHint: descriptor.readOnly === true,
          destructiveHint: descriptor.readOnly !== true,
          idempotentHint: descriptor.readOnly === true,
          openWorldHint: descriptor.name === "shell_run",
        },
      },
      async (args: unknown) => {
        try {
          const callId = `mcp-${randomUUID().slice(0, 8)}`;
          const result = await executeTool(
            descriptor.name,
            args ?? {},
            options.createContext({ callId }),
          );
          return toolResult(result);
        } catch (error) {
          return errorResult(error);
        }
      },
    );
  }

  server.registerTool(
    "chain_run",
    {
      title: "chain_run",
      description:
        "一次性执行多步本地串联任务（最多 32 步，支持用 {{stepId.data.path}} 引用前序步骤输出）；compact 模式只返回每步状态、摘要与产物路径，避免把中间大文本带回上下文。",
      inputSchema: ChainRunToolArgs,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (args: unknown) => {
      try {
        const parsed = ChainRunToolArgs.parse(args ?? {});
        const context = options.createContext({
          callId: `mcp-chain-${randomUUID().slice(0, 8)}`,
        });
        const result = await runChain(parsed.steps as ChainStepDefinition[], context, {
          compact: parsed.compact,
          onStep: options.onStep,
        });
        return successResult(result);
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  return server;
}
