export type ConnectionState = "idle" | "connecting" | "connected" | "reconnecting";

export interface ConnectionStatus {
  state: ConnectionState;
  attempt: number;
  clientId?: string;
  lastError?: string;
  nextRetryMs?: number;
}

export interface TimerApi {
  setTimeout(handler: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  setInterval(handler: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

export interface GatewayClientOptions {
  port: number;
  token: string;
  name?: string;
  heartbeatMs?: number;
  pongTimeoutMs?: number;
  requestTimeoutMs?: number;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  forceOpenCooldownMs?: number;
  createSocket?: (url: string) => WebSocket;
  timers?: TimerApi;
  now?: () => number;
  random?: () => number;
  onStatus?: (status: ConnectionStatus) => void;
  onWelcome?: (state: unknown) => void;
  onEvent?: (event: unknown) => void;
  onRequest?: (method: string, params: unknown) => Promise<unknown>;
}

export class GatewayRpcError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "GatewayRpcError";
    this.code = code;
  }
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: unknown;
}

interface Waiter {
  resolve: () => void;
  reject: (error: Error) => void;
  timer: unknown;
}

const DEFAULT_HEARTBEAT_MS = 20_000;
const DEFAULT_PONG_TIMEOUT_MS = 10_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_BACKOFF_BASE_MS = 1_000;
const DEFAULT_BACKOFF_MAX_MS = 30_000;
const DEFAULT_FORCE_OPEN_COOLDOWN_MS = 1_000;
const OPEN = 1;

const defaultTimers: TimerApi = {
  setTimeout: (handler, ms) => globalThis.setTimeout(handler, ms),
  clearTimeout: (handle) => {
    globalThis.clearTimeout(handle as never);
  },
  setInterval: (handler, ms) => globalThis.setInterval(handler, ms),
  clearInterval: (handle) => {
    globalThis.clearInterval(handle as never);
  },
};

function errorCodeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && code !== "" ? code : "IO_ERROR";
}

export class GatewayClient {
  private readonly options: GatewayClientOptions;
  private readonly timers: TimerApi;
  private readonly createSocket: (url: string) => WebSocket;
  private readonly now: () => number;
  private readonly random: () => number;

  private port: number;
  private token: string;

  private socket: WebSocket | null = null;
  private status: ConnectionStatus = { state: "idle", attempt: 0 };
  private readonly pending = new Map<string, PendingRequest>();
  private waiters: Waiter[] = [];
  private reconnectTimer: unknown = null;
  private heartbeatTimer: unknown = null;
  private pongTimer: unknown = null;
  private manualStop = true;
  private sequence = 0;
  private lastForcedOpenAt = -Infinity;

  constructor(options: GatewayClientOptions) {
    this.options = options;
    this.timers = options.timers ?? defaultTimers;
    this.createSocket = options.createSocket ?? ((url: string) => new WebSocket(url));
    this.now = options.now ?? (() => Date.now());
    this.random = options.random ?? Math.random;
    this.port = options.port;
    this.token = options.token;
  }

  getStatus(): ConnectionStatus {
    return { ...this.status };
  }

  isConnected(): boolean {
    return this.status.state === "connected" && this.socket !== null && this.socket.readyState === OPEN;
  }

  sendEvent(event: unknown): void {
    this.send({ type: "event", event });
  }

  start(): void {
    this.manualStop = false;
    if (this.socket !== null || this.reconnectTimer !== null) {
      return;
    }
    this.open();
  }

  stop(): void {
    this.manualStop = true;
    this.clearReconnect();
    this.stopHeartbeat();
    this.rejectPending(new GatewayRpcError("DISCONNECTED", "网关连接已关闭"));
    this.rejectWaiters(new GatewayRpcError("DISCONNECTED", "网关连接已关闭"));
    const socket = this.socket;
    this.socket = null;
    if (socket !== null) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      try {
        socket.close(1000, "client stop");
      } catch {
        // 关闭失败不影响本地状态
      }
    }
    this.setStatus({ state: "idle", attempt: 0 });
  }

  updateConfig(config: { port: number; token: string }): void {
    if (config.port === this.port && config.token === this.token) {
      return;
    }
    this.port = config.port;
    this.token = config.token;
    const wasRunning = !this.manualStop;
    this.stop();
    if (wasRunning) {
      this.start();
    }
  }

  ensureConnected(timeoutMs = 3_000): Promise<void> {
    if (this.isConnected()) {
      return Promise.resolve();
    }
    if (this.manualStop) {
      this.manualStop = false;
    }
    if (this.socket === null) {
      const now = this.now();
      if (now - this.lastForcedOpenAt >= (this.options.forceOpenCooldownMs ?? DEFAULT_FORCE_OPEN_COOLDOWN_MS)) {
        this.lastForcedOpenAt = now;
        this.clearReconnect();
        this.open();
      } else if (this.reconnectTimer === null) {
        this.open();
      }
    }
    return new Promise<void>((resolve, reject) => {
      const timer = this.timers.setTimeout(() => {
        this.waiters = this.waiters.filter((waiter) => waiter.timer !== timer);
        reject(new GatewayRpcError("TIMEOUT", `等待网关连接超时（${timeoutMs}ms）`));
      }, timeoutMs);
      this.waiters.push({ resolve, reject, timer });
    });
  }

  async request<T>(method: string, params?: unknown, timeoutMs?: number): Promise<T> {
    if (!this.isConnected()) {
      throw new GatewayRpcError("NOT_CONNECTED", "网关未连接");
    }
    this.sequence += 1;
    const id = `ext-${this.sequence}`;
    const duration = timeoutMs ?? this.options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    return new Promise<T>((resolve, reject) => {
      const timer = this.timers.setTimeout(() => {
        this.pending.delete(id);
        reject(new GatewayRpcError("TIMEOUT", `RPC 超时（${duration}ms）: ${method}`));
      }, duration);
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      });
      this.send({ id, type: "request", method, params });
    });
  }

  private open(): void {
    const url = `ws://127.0.0.1:${this.port}/?token=${encodeURIComponent(this.token)}`;
    this.setStatus({
      state: this.status.attempt > 0 ? "reconnecting" : "connecting",
      attempt: this.status.attempt,
    });
    let socket: WebSocket;
    try {
      socket = this.createSocket(url);
    } catch (error) {
      this.scheduleReconnect(error instanceof Error ? error.message : String(error));
      return;
    }
    this.socket = socket;
    socket.onopen = () => {
      this.send({ type: "hello", role: "extension", name: this.options.name ?? "chrome-extension" });
    };
    socket.onmessage = (event: MessageEvent) => {
      this.handleFrame(typeof event.data === "string" ? event.data : String(event.data));
    };
    socket.onerror = () => {
      this.status = { ...this.status, lastError: "WebSocket 连接错误" };
    };
    socket.onclose = (event: CloseEvent) => {
      if (this.socket !== socket) {
        return;
      }
      this.handleClose(event.code, event.reason);
    };
  }

  private handleClose(code: number, reason: string): void {
    this.socket = null;
    this.stopHeartbeat();
    this.rejectPending(new GatewayRpcError("DISCONNECTED", `网关连接已断开（${code}）`));
    if (this.manualStop) {
      this.setStatus({ state: "idle", attempt: 0 });
      return;
    }
    this.scheduleReconnect(reason !== "" ? `连接关闭（${code}）: ${reason}` : `连接关闭（${code}）`);
  }

  private scheduleReconnect(reason: string): void {
    if (this.manualStop) {
      return;
    }
    this.clearReconnect();
    const attempt = this.status.attempt + 1;
    const base = Math.min(
      this.options.backoffMaxMs ?? DEFAULT_BACKOFF_MAX_MS,
      (this.options.backoffBaseMs ?? DEFAULT_BACKOFF_BASE_MS) * 2 ** (attempt - 1),
    );
    const jitter = base * 0.2 * (this.random() * 2 - 1);
    const delay = Math.max(0, Math.round(base + jitter));
    this.setStatus({ state: "reconnecting", attempt, lastError: reason, nextRetryMs: delay });
    this.reconnectTimer = this.timers.setTimeout(() => {
      this.reconnectTimer = null;
      this.open();
    }, delay);
  }

  private handleFrame(raw: string): void {
    let frame: unknown;
    try {
      frame = JSON.parse(raw);
    } catch {
      return;
    }
    if (typeof frame !== "object" || frame === null) {
      return;
    }
    const record = frame as Record<string, unknown>;
    switch (record.type) {
      case "welcome": {
        this.stopHeartbeat();
        this.setStatus({
          state: "connected",
          attempt: 0,
          clientId: typeof record.clientId === "string" ? record.clientId : undefined,
        });
        this.startHeartbeat();
        this.resolveWaiters();
        this.options.onWelcome?.(record.state);
        return;
      }
      case "pong": {
        this.clearPong();
        return;
      }
      case "event": {
        this.options.onEvent?.(record.event);
        return;
      }
      case "response": {
        this.handleResponse(record);
        return;
      }
      case "request": {
        void this.handleReverseRequest(record);
        return;
      }
      case "error": {
        this.status = {
          ...this.status,
          lastError: typeof record.message === "string" ? record.message : "网关返回错误",
        };
        return;
      }
      default:
        return;
    }
  }

  private handleResponse(record: Record<string, unknown>): void {
    const id = typeof record.id === "string" ? record.id : null;
    if (id === null) {
      return;
    }
    const entry = this.pending.get(id);
    if (entry === undefined) {
      return;
    }
    this.pending.delete(id);
    this.timers.clearTimeout(entry.timer);
    if (record.ok === true) {
      entry.resolve(record.result);
      return;
    }
    const error = record.error as { code?: unknown; message?: unknown } | undefined;
    entry.reject(
      new GatewayRpcError(
        typeof error?.code === "string" ? error.code : "RPC_ERROR",
        typeof error?.message === "string" ? error.message : "网关返回错误",
      ),
    );
  }

  private async handleReverseRequest(record: Record<string, unknown>): Promise<void> {
    const id = typeof record.id === "string" ? record.id : null;
    const method = typeof record.method === "string" ? record.method : null;
    if (id === null || method === null) {
      return;
    }
    const handler = this.options.onRequest;
    if (handler === undefined) {
      this.send({
        id,
        type: "response",
        ok: false,
        error: { code: "NOT_FOUND", message: `扩展未实现方法: ${method}` },
      });
      return;
    }
    try {
      const result = await handler(method, record.params);
      this.send({ id, type: "response", ok: true, result });
    } catch (error) {
      this.send({
        id,
        type: "response",
        ok: false,
        error: {
          code: errorCodeOf(error),
          message: error instanceof Error ? error.message : String(error),
        },
      });
    }
  }

  private send(payload: unknown): void {
    const socket = this.socket;
    if (socket === null || socket.readyState !== OPEN) {
      return;
    }
    try {
      socket.send(JSON.stringify(payload));
    } catch {
      // 发送失败由 close 事件统一处理
    }
  }

  private startHeartbeat(): void {
    const interval = this.options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
    this.heartbeatTimer = this.timers.setInterval(() => {
      this.send({ type: "ping" });
      this.clearPong();
      this.pongTimer = this.timers.setTimeout(() => {
        this.pongTimer = null;
        this.forceReconnect("心跳超时");
      }, this.options.pongTimeoutMs ?? DEFAULT_PONG_TIMEOUT_MS);
    }, interval);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      this.timers.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    this.clearPong();
  }

  private clearPong(): void {
    if (this.pongTimer !== null) {
      this.timers.clearTimeout(this.pongTimer);
      this.pongTimer = null;
    }
  }

  private clearReconnect(): void {
    if (this.reconnectTimer !== null) {
      this.timers.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private forceReconnect(reason: string): void {
    const socket = this.socket;
    this.socket = null;
    this.stopHeartbeat();
    this.rejectPending(new GatewayRpcError("DISCONNECTED", reason));
    if (socket !== null) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      try {
        socket.close(4000, reason);
      } catch {
        // 忽略
      }
    }
    this.scheduleReconnect(reason);
  }

  private rejectPending(error: Error): void {
    for (const entry of this.pending.values()) {
      this.timers.clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.pending.clear();
  }

  private resolveWaiters(): void {
    const waiters = this.waiters;
    this.waiters = [];
    for (const waiter of waiters) {
      this.timers.clearTimeout(waiter.timer);
      waiter.resolve();
    }
  }

  private rejectWaiters(error: Error): void {
    const waiters = this.waiters;
    this.waiters = [];
    for (const waiter of waiters) {
      this.timers.clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  }

  private setStatus(status: ConnectionStatus): void {
    this.status = status;
    this.options.onStatus?.({ ...status });
  }
}
