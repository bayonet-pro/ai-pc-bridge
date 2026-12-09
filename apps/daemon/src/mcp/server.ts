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

export interface McpToolResult {
  [key: string]: unknown;
  content: Array<{ type: "text"; text: string }>;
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

export function createMcpServer(options: McpBridgeOptions): McpServer {
  const server = new McpServer({
    name: options.name ?? "ai-pc-bridge",
    version: options.version ?? "0.1.2",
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
          return successResult(toPayload(result));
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
