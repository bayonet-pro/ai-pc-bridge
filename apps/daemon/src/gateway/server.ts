import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { tr } from "../i18n.js";
import type { IncomingMessage, Server as HttpServer, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import type { ApprovalRequest, PermissionMode, StepStatus } from "@ai-pc-bridge/shared";
import { z } from "zod";
import { MAX_CHAIN_STEPS, runChain } from "../chain/runner.js";
import { DesktopSidecar } from "../desktop/sidecar.js";
import type { ChainRunResult, ChainStepDefinition, ChainStepUpdate } from "../chain/runner.js";
import { BridgeError, isBridgeErrorCode } from "../errors.js";
import { PathGuard } from "../fs/path-guard.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createMcpServer } from "../mcp/server.js";
import type { ApprovalDecisionKind } from "../policy/approval-queue.js";
import { createSafetyRuntime } from "../policy/index.js";
import type { SafetyRuntime } from "../policy/index.js";
import { createToolContext, executeTool, listTools } from "../tools/index.js";
import type { ToolContext, ToolSuccess } from "../tools/types.js";
import { authorizeRequest } from "./auth.js";
import type { ClientRole } from "./auth.js";
import { GatewayEventBus } from "./events.js";
import type { GatewayEvent, TaskStepUpdateEvent } from "./events.js";
import {
  GATEWAY_HOST,
  generateToken,
  removeRuntimeFile,
  removeRuntimeFileSync,
  runtimeFilePath,
  writeRuntimeFile,
} from "./runtime-file.js";
import type { RuntimeInfo } from "./runtime-file.js";

const VERSION = "0.1.4";
const DEFAULT_MAX_BODY_BYTES = 2 * 1024 * 1024;
const DEFAULT_RPC_TIMEOUT_MS = 30_000;
const HELLO_TIMEOUT_MS = 5_000;

const ToolCallBody = z.object({
  tool: z.string().min(1),
  args: z.unknown().optional(),
  callId: z.string().min(1).optional(),
});

const ChainBody = z.object({
  steps: z
    .array(
      z.object({
        id: z.string().min(1),
        tool: z.string().min(1),
        args: z.unknown().optional(),
        saveAs: z.string().min(1).optional(),
      }),
    )
    .min(1)
    .max(MAX_CHAIN_STEPS),
  compact: z.boolean().default(true),
});

const PermissionBody = z.object({ mode: z.enum(["readonly", "assist", "auto"]) });

const WhitelistBody = z.object({
  add: z.array(z.string().min(1)).optional(),
  remove: z.array(z.string().min(1)).optional(),
});

const ApprovalBody = z.object({
  approvalId: z.string().min(1),
  decision: z.enum(["approve_once", "deny", "takeover"]),
});

const ApprovalBypassBody = z.object({ enabled: z.boolean() });

const EmergencyBody = z.object({ reason: z.string().min(1).optional() });

const AuditBody = z.object({ limit: z.number().int().min(1).max(500).default(50) });

export interface GatewayOptions {
  whitelist: string[];
  port?: number;
  mode?: PermissionMode;
  token?: string;
  snapshotDir?: string;
  auditDir?: string;
  deniedPaths?: string[];
  runtimeFile?: string;
  approvalCountdownSeconds?: number;
  enableMcp?: boolean;
  maxBodyBytes?: number;
  rpcTimeoutMs?: number;
  onShutdown?: () => void | Promise<void>;
}

export interface ClientInfo {
  id: string;
  role: ClientRole;
  name?: string;
  connectedAt: string;
}

export interface GatewayState {
  pid: number;
  mode: PermissionMode;
  whitelist: string[];
  emergency: { triggered: boolean; since?: string };
  clients: { desktop: number; extension: number };
  pendingApprovals: ApprovalRequest[];
  highRiskBypass: boolean;
  tools: Array<{ name: string; riskLevel: string; readOnly: boolean }>;
}

export interface Gateway {
  readonly host: typeof GATEWAY_HOST;
  readonly port: number;
  readonly token: string;
  readonly safety: SafetyRuntime;
  readonly events: GatewayEventBus;
  readonly runtimeInfo: RuntimeInfo;
  readonly whitelist: readonly string[];
  start: () => Promise<void>;
  stop: () => Promise<void>;
  getState: () => GatewayState;
  clients: () => ClientInfo[];
  setMode: (mode: PermissionMode) => void;
  updateWhitelist: (update: { add?: string[]; remove?: string[] }) => string[];
  resolveApproval: (approvalId: string, decision: ApprovalDecisionKind) => boolean;
  triggerEmergency: (reason?: string) => { aborted: number; rejected: number };
  resetEmergency: () => void;
  callExtension: (method: string, params?: unknown, options?: { timeoutMs?: number }) => Promise<unknown>;
}

interface ClientConnection {
  id: string;
  role?: ClientRole;
  name?: string;
  connectedAt: string;
  ws: WebSocket;
  pending: Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>;
}

interface RpcRequestMessage {
  id: string;
  type: "request";
  method: string;
  params?: unknown;
}

interface RpcResponseMessage {
  id: string;
  type: "response";
  ok: boolean;
  result?: unknown;
  error?: { code: string; message: string };
}

interface HelloMessage {
  type: "hello";
  role: ClientRole;
  name?: string;
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body, "utf8"),
    "cache-control": "no-store",
  });
  res.end(body);
}

function statusForError(code: string): number {
  switch (code) {
    case "INVALID_ARGUMENT":
    case "INVALID_PATH":
      return 400;
    case "NOT_FOUND":
    case "NOT_A_FILE":
    case "NOT_A_DIRECTORY":
      return 404;
    case "PERMISSION_DENIED":
    case "PATH_NOT_ALLOWED":
    case "TAKEN_OVER":
    case "EMERGENCY_STOP":
      return 403;
    case "ABORTED":
      return 409;
    case "LIMIT_EXCEEDED":
      return 413;
    default:
      return 500;
  }
}

function stepStatusForError(code: string): StepStatus {
  return code === "ABORTED" || code === "TAKEN_OVER" || code === "EMERGENCY_STOP"
    ? "cancelled"
    : "failed";
}

function toBridgeError(error: unknown): BridgeError {
  if (error instanceof BridgeError) {
    return error;
  }
  if (error instanceof z.ZodError) {
    return new BridgeError(
      "INVALID_ARGUMENT",
      `请求体校验失败: ${error.issues
        .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
        .join("; ")}`,
    );
  }
  const message = error instanceof Error ? error.message : String(error);
  return new BridgeError("IO_ERROR", message);
}

async function readJsonBody(req: IncomingMessage, maxBytes: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    size += buffer.length;
    if (size > maxBytes) {
      throw new BridgeError("LIMIT_EXCEEDED", `请求体超过上限（${maxBytes} 字节）`);
    }
    chunks.push(buffer);
  }
  if (chunks.length === 0) {
    return {};
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (raw === "") {
    return {};
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new BridgeError("INVALID_ARGUMENT", "请求体不是合法 JSON");
  }
}

export class LocalGateway implements Gateway {
  readonly host = GATEWAY_HOST;
  readonly token: string;
  readonly safety: SafetyRuntime;
  readonly events = new GatewayEventBus();
  runtimeInfo: RuntimeInfo;

  private readonly options: GatewayOptions;
  private readonly httpServer: HttpServer;
  private readonly wss: WebSocketServer;
  private readonly clientsBySocket = new Map<WebSocket, ClientConnection>();
  private readonly activeSteps = new Map<
    string,
    { taskId: string; stepId: string; tool: string; chainId?: string }
  >();
  private whitelistState: string[];
  private startedAt: Date;
  private boundPort = 0;
  private shutdownRequested = false;
  private exitHandler: (() => void) | undefined;
  private readonly desktopSidecar: DesktopSidecar;

  constructor(options: GatewayOptions) {
    this.options = options;
    this.whitelistState = [...options.whitelist];
    this.desktopSidecar = new DesktopSidecar({
      onLog: (line) => {
        console.log(`[uia] ${line}`);
      },
    });
    new PathGuard({ whitelist: this.whitelistState, deniedPaths: options.deniedPaths });
    this.token = options.token ?? generateToken();
    this.safety = createSafetyRuntime({
      mode: options.mode ?? "readonly",
      auditDir: options.auditDir,
      approvalCountdownSeconds: options.approvalCountdownSeconds,
      onPending: (approval) => {
        this.handleApprovalPending(approval);
      },
      onResolved: (approval, outcome) => {
        this.events.emit({
          type: "approval_resolved",
          approvalId: approval.id,
          callId: approval.callId,
          stepId: approval.stepId,
          tool: approval.tool,
          decision: outcome.decision,
          decidedBy: outcome.decidedBy,
          reason: outcome.reason,
        });
      },
    });
    this.startedAt = new Date();
    this.runtimeInfo = {
      host: GATEWAY_HOST,
      port: 0,
      token: this.token,
      pid: process.pid,
      startedAt: this.startedAt.toISOString(),
      version: VERSION,
    };
    this.httpServer = createServer((req, res) => {
      void this.handleHttp(req, res);
    });
    this.httpServer.on("upgrade", (req, socket, head) => {
      this.handleUpgrade(req, socket, head);
    });
    this.wss = new WebSocketServer({ noServer: true });
  }

  get port(): number {
    return this.boundPort;
  }

  get whitelist(): readonly string[] {
    return this.whitelistState;
  }

  async start(): Promise<void> {
    if (this.boundPort !== 0) {
      return;
    }
    const requestedPort = this.options.port ?? 0;
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => {
        this.httpServer.off("listening", onListening);
        reject(error);
      };
      const onListening = (): void => {
        this.httpServer.off("error", onError);
        resolve();
      };
      this.httpServer.once("error", onError);
      this.httpServer.once("listening", onListening);
      this.httpServer.listen(requestedPort, GATEWAY_HOST);
    });
    const address = this.httpServer.address();
    if (typeof address !== "object" || address === null) {
      throw new BridgeError("IO_ERROR", "网关未能获取监听端口");
    }
    this.boundPort = address.port;
    this.startedAt = new Date();
    this.runtimeInfo = {
      host: GATEWAY_HOST,
      port: this.boundPort,
      token: this.token,
      pid: process.pid,
      startedAt: this.startedAt.toISOString(),
      version: VERSION,
    };
    await writeRuntimeFile(this.runtimeInfo, this.runtimeFile());
    this.exitHandler = () => {
      this.desktopSidecar.killNow();
      removeRuntimeFileSync(this.runtimeFile());
    };
    process.once("exit", this.exitHandler);
  }

  async stop(): Promise<void> {
    if (this.exitHandler) {
      process.off("exit", this.exitHandler);
      this.exitHandler = undefined;
    }
    await this.desktopSidecar.dispose();
    for (const client of [...this.clientsBySocket.values()]) {
      for (const pending of client.pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(new BridgeError("ABORTED", "网关已关闭"));
      }
      client.pending.clear();
      client.ws.terminate();
    }
    this.clientsBySocket.clear();
    await new Promise<void>((resolve) => {
      this.wss.close(() => resolve());
    });
    this.httpServer.closeAllConnections?.();
    await new Promise<void>((resolve) => {
      this.httpServer.close(() => resolve());
    });
    this.boundPort = 0;
    await removeRuntimeFile(this.runtimeFile());
  }

  getState(): GatewayState {
    const clients = this.clients();
    return {
      pid: process.pid,
      mode: this.safety.getMode(),
      whitelist: [...this.whitelistState],
      emergency: {
        triggered: this.safety.emergency.isTriggered,
        since: this.safety.emergency.since?.toISOString(),
      },
      clients: {
        desktop: clients.filter((client) => client.role === "desktop").length,
        extension: clients.filter((client) => client.role === "extension").length,
      },
      pendingApprovals: this.safety.approvals.pending(),
      highRiskBypass: this.safety.getHighRiskBypass(),
      tools: listTools().map((descriptor) => ({
        name: descriptor.name,
        riskLevel: descriptor.riskLevel,
        readOnly: descriptor.readOnly === true,
      })),
    };
  }

  clients(): ClientInfo[] {
    return [...this.clientsBySocket.values()]
      .filter((client): client is ClientConnection & { role: ClientRole } => client.role !== undefined)
      .map((client) => ({
        id: client.id,
        role: client.role,
        name: client.name,
        connectedAt: client.connectedAt,
      }));
  }

  setMode(mode: PermissionMode): void {
    PermissionBody.parse({ mode });
    this.safety.setMode(mode);
    this.events.emit({
      type: "permission_changed",
      mode,
      updatedAt: new Date().toISOString(),
    });
    void this.safety.audit.log({
      type: "decision",
      action: "permission_changed",
      summary: tr(`权限档位切换为 ${mode}`, `Permission mode changed to ${mode}`),
      detail: { mode },
    });
  }

  updateWhitelist(update: { add?: string[]; remove?: string[] }): string[] {
    const next = [...this.whitelistState];
    const isSame = (a: string, b: string): boolean =>
      process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
    for (const entry of update.add ?? []) {
      if (!next.some((existing) => isSame(existing, entry))) {
        next.push(entry);
      }
    }
    for (const entry of update.remove ?? []) {
      const index = next.findIndex((existing) => isSame(existing, entry));
      if (index >= 0) {
        next.splice(index, 1);
      }
    }
    new PathGuard({ whitelist: next, deniedPaths: this.options.deniedPaths });
    this.whitelistState = next;
    this.events.emit({ type: "whitelist_changed", paths: [...next] });
    void this.safety.audit.log({
      type: "decision",
      action: "whitelist_changed",
      summary: tr(`白名单更新，共 ${next.length} 个目录`, `Whitelist updated: ${next.length} director${next.length === 1 ? "y" : "ies"}`),
      detail: { add: update.add ?? [], remove: update.remove ?? [] },
    });
    return [...next];
  }

  resolveApproval(approvalId: string, decision: ApprovalDecisionKind): boolean {
    ApprovalBody.parse({ approvalId, decision });
    return this.safety.approvals.resolve(approvalId, decision, "user");
  }

  triggerEmergency(reason = tr("全局急停", "Global emergency stop")): { aborted: number; rejected: number } {
    const result = this.safety.emergency.trigger(reason);
    void this.desktopSidecar.dispose();
    this.events.emit({
      type: "emergency_state_changed",
      triggered: true,
      reason,
      at: new Date().toISOString(),
    });
    void this.safety.audit.log({
      type: "emergency",
      action: "stop",
      summary: reason,
      detail: result,
    });
    return result;
  }

  resetEmergency(): void {
    this.safety.emergency.reset();
    this.events.emit({
      type: "emergency_state_changed",
      triggered: false,
      at: new Date().toISOString(),
    });
    void this.safety.audit.log({
      type: "emergency",
      action: "reset",
      summary: tr("急停已解除", "Emergency stop cleared"),
    });
  }

  async callExtension(
    method: string,
    params?: unknown,
    options: { timeoutMs?: number } = {},
  ): Promise<unknown> {
    const client = [...this.clientsBySocket.values()].find(
      (candidate) => candidate.role === "extension" && candidate.ws.readyState === WebSocket.OPEN,
    );
    if (!client) {
      throw new BridgeError("NOT_FOUND", tr("没有在线的浏览器扩展客户端", "No online browser extension client"));
    }
    const id = `rpc-${randomUUID().slice(0, 8)}`;
    const timeoutMs = options.timeoutMs ?? this.options.rpcTimeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        client.pending.delete(id);
        reject(new BridgeError("IO_ERROR", `扩展 RPC 超时（${timeoutMs}ms）: ${method}`));
      }, timeoutMs);
      timer.unref();
      client.pending.set(id, { resolve, reject, timer });
      this.send(client, { id, type: "request", method, params });
    });
  }

  private runtimeFile(): string {
    return this.options.runtimeFile ?? runtimeFilePath();
  }

  private requestShutdown(): void {
    if (this.shutdownRequested) {
      return;
    }
    this.shutdownRequested = true;
    setTimeout(() => {
      void this.stop().then(() => this.options.onShutdown?.());
    }, 30);
  }

  private createContext(
    ids: { callId?: string; chainId?: string; stepId?: string; signal?: AbortSignal } = {},
  ): ToolContext {
    return createToolContext([...this.whitelistState], {
      snapshotDir: this.options.snapshotDir,
      deniedPaths: this.options.deniedPaths,
      signal: ids.signal,
      enforcement: {
        policy: this.safety.policy,
        approvals: this.safety.approvals,
        emergency: this.safety.emergency,
        audit: this.safety.audit,
        callId: ids.callId,
        chainId: ids.chainId,
        stepId: ids.stepId,
      },
      extension: {
        call: (method, params, options) => this.callExtension(method, params, options),
      },
      desktop: {
        call: <T>(
          method: string,
          params?: Record<string, unknown>,
          options?: { timeoutMs?: number },
        ) => this.desktopSidecar.call<T>(method, params, options),
      },
    });
  }

  private handleApprovalPending(approval: ApprovalRequest): void {
    this.events.emit({ type: "approval_pending", approval });
    const active = this.activeSteps.get(approval.callId);
    if (active) {
      this.emitStep({
        taskId: active.taskId,
        chainId: active.chainId,
        stepId: active.stepId,
        tool: active.tool,
        status: "awaiting_approval",
        summary: approval.summary,
      });
    }
  }

  private emitStep(update: Omit<TaskStepUpdateEvent, "type">): void {
    this.events.emit({ type: "task_step_update", ...update });
  }

  private emitChainStep(taskId: string, update: ChainStepUpdate): void {
    const key = `${update.chainId}:${update.stepId}`;
    if (update.status === "running") {
      this.activeSteps.set(key, {
        taskId,
        stepId: update.stepId,
        tool: update.tool,
        chainId: update.chainId,
      });
    } else {
      this.activeSteps.delete(key);
    }
    this.emitStep({
      taskId,
      chainId: update.chainId,
      stepId: update.stepId,
      tool: update.tool,
      status: update.status,
      index: update.index,
      total: update.total,
      durationMs: update.durationMs,
      summary: update.summary,
      error: update.error,
    });
  }

  private async callTool(input: z.infer<typeof ToolCallBody>): Promise<{ callId: string; result: ToolSuccess }> {
    const callId = input.callId ?? `call-${randomUUID().slice(0, 8)}`;
    const stepId = "single";
    const scope = this.safety.emergency.createScope();
    this.activeSteps.set(callId, { taskId: callId, stepId, tool: input.tool });
    this.emitStep({ taskId: callId, stepId, tool: input.tool, status: "running" });
    try {
      const result = await executeTool(
        input.tool,
        input.args ?? {},
        this.createContext({ callId, signal: scope.signal }),
      );
      this.emitStep({
        taskId: callId,
        stepId,
        tool: input.tool,
        status: "succeeded",
        summary: result.summary,
      });
      return { callId, result };
    } catch (error) {
      const bridgeError = toBridgeError(error);
      this.emitStep({
        taskId: callId,
        stepId,
        tool: input.tool,
        status: stepStatusForError(bridgeError.code),
        summary: bridgeError.message,
        error: { code: bridgeError.code, message: bridgeError.message },
      });
      throw bridgeError;
    } finally {
      this.safety.emergency.releaseScope(scope);
      this.activeSteps.delete(callId);
    }
  }

  private async runChainRequest(input: z.infer<typeof ChainBody>): Promise<ChainRunResult> {
    const taskId = `task-${randomUUID().slice(0, 8)}`;
    const scope = this.safety.emergency.createScope();
    try {
      const context = this.createContext({ callId: taskId, signal: scope.signal });
      return await runChain(input.steps as ChainStepDefinition[], context, {
        compact: input.compact,
        signal: scope.signal,
        onStep: (update) => {
          this.emitChainStep(taskId, update);
        },
      });
    } finally {
      this.safety.emergency.releaseScope(scope);
    }
  }

  private async dispatch(method: string, params: unknown): Promise<unknown> {
    switch (method) {
      case "ping":
        return { pong: true, at: new Date().toISOString() };
      case "state.get":
        return this.getState();
      case "permission.set": {
        const body = PermissionBody.parse(params ?? {});
        this.setMode(body.mode);
        return { mode: body.mode };
      }
      case "whitelist.update": {
        const body = WhitelistBody.parse(params ?? {});
        return { paths: this.updateWhitelist(body) };
      }
      case "approval.resolve": {
        const body = ApprovalBody.parse(params ?? {});
        const resolved = this.resolveApproval(body.approvalId, body.decision);
        if (!resolved) {
          throw new BridgeError("NOT_FOUND", `审批请求不存在或已结束: ${body.approvalId}`);
        }
        return { resolved: true };
      }
      case "approval.bypass": {
        const body = ApprovalBypassBody.parse(params ?? {});
        this.safety.setHighRiskBypass(body.enabled);
        return { enabled: body.enabled };
      }
      case "emergency.stop": {
        const body = EmergencyBody.parse(params ?? {});
        return this.triggerEmergency(body.reason);
      }
      case "emergency.reset":
        this.resetEmergency();
        return { triggered: false };
      case "audit.recent": {
        const body = AuditBody.parse(params ?? {});
        return { entries: await this.safety.audit.readRecent(body.limit) };
      }
      case "system.shutdown": {
        this.requestShutdown();
        return { stopping: true };
      }
      case "tool.call": {
        const body = ToolCallBody.parse(params ?? {});
        return this.callTool(body);
      }
      case "chain.run": {
        const body = ChainBody.parse(params ?? {});
        return this.runChainRequest(body);
      }
      default:
        throw new BridgeError("UNKNOWN_TOOL", `未知方法: ${method}`);
    }
  }

  private async handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const auth = authorizeRequest(req, this.token);
    if (!auth.ok) {
      sendJson(res, auth.status, { error: { code: "AUTH", message: auth.reason } });
      return;
    }
    const url = new URL(req.url ?? "/", `http://${GATEWAY_HOST}`);
    const method = (req.method ?? "GET").toUpperCase();
    const route = url.pathname;

    try {
      if (route === "/mcp") {
        await this.handleMcp(req, res);
        return;
      }
      if (method === "GET" && route === "/health") {
        sendJson(res, 200, { ok: true, pid: process.pid, port: this.boundPort, version: VERSION });
        return;
      }
      if (method === "GET" && route === "/state") {
        sendJson(res, 200, this.getState());
        return;
      }
      if (method === "GET" && route === "/tools") {
        sendJson(res, 200, { tools: this.getState().tools });
        return;
      }
      if (method === "GET" && route === "/audit") {
        const parsed = AuditBody.parse({ limit: Number(url.searchParams.get("limit") ?? 50) });
        sendJson(res, 200, { entries: await this.safety.audit.readRecent(parsed.limit) });
        return;
      }
      if (method !== "POST") {
        sendJson(res, 404, { error: { code: "NOT_FOUND", message: `未知路由: ${route}` } });
        return;
      }
      const body = await readJsonBody(req, this.options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES);
      switch (route) {
        case "/tool": {
          const parsed = ToolCallBody.parse(body);
          sendJson(res, 200, await this.callTool(parsed));
          return;
        }
        case "/chain": {
          const parsed = ChainBody.parse(body);
          sendJson(res, 200, await this.runChainRequest(parsed));
          return;
        }
        case "/permission": {
          const parsed = PermissionBody.parse(body);
          this.setMode(parsed.mode);
          sendJson(res, 200, { mode: parsed.mode });
          return;
        }
        case "/whitelist": {
          const parsed = WhitelistBody.parse(body);
          sendJson(res, 200, { paths: this.updateWhitelist(parsed) });
          return;
        }
        case "/approval": {
          const parsed = ApprovalBody.parse(body);
          const resolved = this.resolveApproval(parsed.approvalId, parsed.decision);
          sendJson(res, resolved ? 200 : 404, { resolved });
          return;
        }
        case "/approval-bypass": {
          const parsed = ApprovalBypassBody.parse(body);
          this.safety.setHighRiskBypass(parsed.enabled);
          sendJson(res, 200, { enabled: parsed.enabled });
          return;
        }
        case "/emergency/stop": {
          const parsed = EmergencyBody.parse(body);
          sendJson(res, 200, this.triggerEmergency(parsed.reason));
          return;
        }
        case "/emergency/reset": {
          this.resetEmergency();
          sendJson(res, 200, { triggered: false });
          return;
        }
        default:
          sendJson(res, 404, { error: { code: "NOT_FOUND", message: `未知路由: ${route}` } });
          return;
      }
    } catch (error) {
      const bridgeError = toBridgeError(error);
      if (!res.headersSent) {
        sendJson(res, statusForError(bridgeError.code), {
          error: { code: bridgeError.code, message: bridgeError.message },
        });
      } else {
        res.end();
      }
    }
  }

  private async handleMcp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (this.options.enableMcp === false) {
      sendJson(res, 404, { error: { code: "NOT_FOUND", message: "MCP HTTP 传输未启用" } });
      return;
    }
    const body =
      (req.method ?? "GET").toUpperCase() === "POST"
        ? await readJsonBody(req, this.options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES)
        : undefined;
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    const server = createMcpServer({
      createContext: (ids) => this.createContext(ids),
      onStep: (update) => {
        this.emitChainStep(`mcp-${update.chainId}`, update);
      },
    });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  }

  private handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const auth = authorizeRequest(req, this.token);
    if (!auth.ok) {
      const statusText = auth.status === 403 ? "Forbidden" : "Unauthorized";
      const body = JSON.stringify({ error: { code: "AUTH", message: auth.reason } });
      socket.write(
        `HTTP/1.1 ${auth.status} ${statusText}\r\n` +
          "Connection: close\r\n" +
          "Content-Type: application/json; charset=utf-8\r\n" +
          `Content-Length: ${Buffer.byteLength(body, "utf8")}\r\n\r\n${body}`,
      );
      socket.destroy();
      return;
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this.handleConnection(ws);
    });
  }

  private handleConnection(ws: WebSocket): void {
    const client: ClientConnection = {
      id: `client-${randomUUID().slice(0, 8)}`,
      connectedAt: new Date().toISOString(),
      ws,
      pending: new Map(),
    };
    this.clientsBySocket.set(ws, client);

    const helloTimer = setTimeout(() => {
      if (!client.role) {
        this.send(client, { type: "error", message: "握手超时：需先发送 hello 声明角色" });
        ws.close(4001, "hello timeout");
      }
    }, HELLO_TIMEOUT_MS);
    helloTimer.unref();

    ws.on("message", (raw) => {
      let message: unknown;
      try {
        message = JSON.parse(typeof raw === "string" ? raw : raw.toString("utf8"));
      } catch {
        this.send(client, { type: "error", message: "消息不是合法 JSON" });
        return;
      }
      if (typeof message !== "object" || message === null) {
        this.send(client, { type: "error", message: "消息格式无效" });
        return;
      }
      const record = message as Record<string, unknown>;
      if (record.type === "hello") {
        this.handleHello(client, record as unknown as HelloMessage);
        clearTimeout(helloTimer);
        return;
      }
      if (record.type === "request") {
        void this.handleRpcRequest(client, record as unknown as RpcRequestMessage);
        return;
      }
      if (record.type === "response") {
        this.handleRpcResponse(client, record as unknown as RpcResponseMessage);
        return;
      }
      if (record.type === "ping") {
        this.send(client, { type: "pong", at: new Date().toISOString() });
        return;
      }
      if (record.type === "event") {
        if (client.role === "extension") {
          this.handleExtensionEvent(record.event);
        }
        return;
      }
      this.send(client, { type: "error", message: `未知消息类型: ${String(record.type)}` });
    });

    ws.on("close", () => {
      clearTimeout(helloTimer);
      this.clientsBySocket.delete(ws);
      for (const pending of client.pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(new BridgeError("ABORTED", "客户端已断开"));
      }
      client.pending.clear();
      if (client.role) {
        this.broadcastClientStatus(client.id, client.role, false);
      }
    });

    ws.on("error", () => {
      // 连接异常由 close 事件统一清理
    });
  }

  private handleHello(client: ClientConnection, message: HelloMessage): void {
    if (message.role !== "desktop" && message.role !== "extension") {
      this.send(client, { type: "error", message: `无效角色: ${String(message.role)}` });
      client.ws.close(4002, "invalid role");
      return;
    }
    client.role = message.role;
    if (typeof message.name === "string" && message.name.trim() !== "") {
      client.name = message.name.trim();
    }
    this.send(client, {
      type: "welcome",
      clientId: client.id,
      role: client.role,
      state: this.getState(),
    });
    this.broadcastClientStatus(client.id, client.role, true);
  }

  private broadcastClientStatus(clientId: string, role: ClientRole, connected: boolean): void {
    const clients = this.clients();
    this.events.emit({
      type: "client_status",
      clientId,
      role,
      connected,
      online: {
        desktop: clients.filter((client) => client.role === "desktop").length,
        extension: clients.filter((client) => client.role === "extension").length,
      },
    });
  }

  private async handleRpcRequest(client: ClientConnection, message: RpcRequestMessage): Promise<void> {
    if (typeof message.id !== "string" || typeof message.method !== "string") {
      this.send(client, { type: "error", message: "request 需要字符串 id 与 method" });
      return;
    }
    try {
      const result = await this.dispatch(message.method, message.params);
      this.send(client, { id: message.id, type: "response", ok: true, result });
    } catch (error) {
      const bridgeError = toBridgeError(error);
      this.send(client, {
        id: message.id,
        type: "response",
        ok: false,
        error: { code: bridgeError.code, message: bridgeError.message },
      });
    }
  }

  private handleRpcResponse(client: ClientConnection, message: RpcResponseMessage): void {
    if (typeof message.id !== "string") {
      return;
    }
    const pending = client.pending.get(message.id);
    if (!pending) {
      return;
    }
    client.pending.delete(message.id);
    clearTimeout(pending.timer);
    if (message.ok) {
      pending.resolve(message.result);
    } else {
      const code = isBridgeErrorCode(message.error?.code) ? message.error.code : "IO_ERROR";
      pending.reject(
        new BridgeError(
          code,
          message.error?.message ?? "扩展端返回错误",
        ),
      );
    }
  }

  private handleExtensionEvent(event: unknown): void {
    if (typeof event !== "object" || event === null) {
      return;
    }
    const record = event as Record<string, unknown>;
    if (record.type !== "web_takeover" || typeof record.tabId !== "number") {
      return;
    }
    const action =
      record.action === "abort" || record.action === "resume" || record.action === "pause"
        ? record.action
        : "takeover";
    this.events.emit({
      type: "web_takeover",
      tabId: record.tabId,
      url: typeof record.url === "string" ? record.url : undefined,
      action,
      at: new Date().toISOString(),
    });
    void this.safety.audit.log({
      type: "emergency",
      action:
        action === "resume" ? "web_resume" : action === "pause" ? "web_pause" : "web_takeover",
      summary: tr(
        `用户接管 AI 格子标签页 #${record.tabId}（${action}）`,
        `User took over AI pane tab #${record.tabId} (${action})`,
      ),
      detail: { tabId: record.tabId, url: record.url, action },
    });
  }

  private send(client: ClientConnection, message: unknown): void {
    if (client.ws.readyState === WebSocket.OPEN) {
      client.ws.send(JSON.stringify(message));
    }
  }

  broadcastEvent(event: GatewayEvent): void {
    this.broadcast({ type: "event", event });
  }

  private broadcast(message: unknown): void {
    for (const client of this.clientsBySocket.values()) {
      if (client.role) {
        this.send(client, message);
      }
    }
  }
}

export function createGateway(options: GatewayOptions): LocalGateway {
  const gateway = new LocalGateway(options);
  gateway.events.subscribe((event) => {
    gateway.broadcastEvent(event);
  });
  return gateway;
}

export async function startGateway(options: GatewayOptions): Promise<LocalGateway> {
  const gateway = createGateway(options);
  await gateway.start();
  return gateway;
}
