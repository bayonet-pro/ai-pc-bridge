import type { PermissionMode } from "@ai-pc-bridge/shared";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createSafetyRuntime } from "../policy/index.js";
import type { ApprovalQueueOptions } from "../policy/approval-queue.js";
import { createToolContext } from "../tools/index.js";
import type { ToolContext } from "../tools/types.js";
import { createMcpServer } from "./server.js";

export interface StdioMcpOptions {
  whitelist: string[];
  mode?: PermissionMode;
  snapshotDir?: string;
  auditDir?: string;
  deniedPaths?: string[];
  approvalCountdownSeconds?: number;
  onPending?: ApprovalQueueOptions["onPending"];
  onResolved?: ApprovalQueueOptions["onResolved"];
}

export interface StdioMcpHandle {
  server: McpServer;
  close: () => Promise<void>;
}

export async function startStdioMcpServer(options: StdioMcpOptions): Promise<StdioMcpHandle> {
  const safety = createSafetyRuntime({
    mode: options.mode ?? "assist",
    auditDir: options.auditDir,
    approvalCountdownSeconds: options.approvalCountdownSeconds,
    onPending: options.onPending,
    onResolved: options.onResolved,
  });

  const createContext = (ids?: {
    callId?: string;
    chainId?: string;
    stepId?: string;
  }): ToolContext =>
    createToolContext(options.whitelist, {
      snapshotDir: options.snapshotDir,
      deniedPaths: options.deniedPaths,
      enforcement: {
        policy: safety.policy,
        approvals: safety.approvals,
        emergency: safety.emergency,
        audit: safety.audit,
        callId: ids?.callId,
        chainId: ids?.chainId,
        stepId: ids?.stepId,
      },
    });

  const server = createMcpServer({
    createContext,
    onStep: (update) => {
      process.stderr.write(`[ai-pc-bridge] ${update.chainId}/${update.stepId} ${update.status}\n`);
    },
  });

  await server.connect(new StdioServerTransport());
  return { server, close: () => server.close() };
}
