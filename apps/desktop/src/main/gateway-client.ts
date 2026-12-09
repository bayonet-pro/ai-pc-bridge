import { randomUUID } from "node:crypto";
import { WebSocket } from "ws";
import type { GatewayEventPayload } from "../shared/ipc.js";
import type { Locale } from "../shared/locale.js";

export type GatewayConnectionStatus = "connecting" | "connected" | "disconnected";

export interface GatewayClientOptions {
  port: number;
  token: string;
  name?: string;
  requestTimeoutMs?: number;
  reconnectDelayMs?: number;
  locale?: Locale;
  onEvent: (event: GatewayEventPayload) => void;
  onStatus: (status: GatewayConnectionStatus, message?: string) => void;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_RECONNECT_DELAY_MS = 1500;

export class GatewayClient {
  private readonly options: GatewayClientOptions;
  private socket: WebSocket | null = null;
  private readonly pending = new Map<string, PendingRequest>();
  private closedByUser = false;
  private connected = false;

  constructor(options: GatewayClientOptions) {
    this.options = options;
  }

  get isConnected(): boolean {
    return this.connected;
  }

  connect(): void {
    this.closedByUser = false;
    this.open();
  }

  private open(): void {
    this.options.onStatus("connecting");
    const socket = new WebSocket(`ws://127.0.0.1:${this.options.port}/`, {
      headers: { authorization: `Bearer ${this.options.token}` },
    });
    this.socket = socket;

    socket.on("open", () => {
      socket.send(
        JSON.stringify({ type: "hello", role: "desktop", name: this.options.name ?? "desktop-app" }),
      );
    });

    socket.on("message", (raw) => {
      this.handleFrame(JSON.parse(typeof raw === "string" ? raw : raw.toString("utf8")));
    });

    socket.on("close", (code, reason) => {
      this.connected = false;
      this.rejectAll(new Error(this.options.locale === "en" ? `Gateway connection closed (${code})` : `网关连接已关闭（${code}）`));
      this.options.onStatus("disconnected", reason.toString("utf8") || undefined);
      if (!this.closedByUser) {
        setTimeout(() => {
          if (!this.closedByUser) {
            this.open();
          }
        }, this.options.reconnectDelayMs ?? DEFAULT_RECONNECT_DELAY_MS).unref();
      }
    });

    socket.on("error", (error) => {
      this.options.onStatus("disconnected", error.message);
    });
  }

  private handleFrame(frame: Record<string, unknown>): void {
    if (frame.type === "welcome") {
      this.connected = true;
      this.options.onStatus("connected");
      return;
    }
    if (frame.type === "event") {
      this.options.onEvent(frame.event as GatewayEventPayload);
      return;
    }
    if (frame.type === "response") {
      const entry = this.pending.get(String(frame.id));
      if (!entry) {
        return;
      }
      this.pending.delete(String(frame.id));
      clearTimeout(entry.timer);
      if (frame.ok === true) {
        entry.resolve(frame.result);
        return;
      }
      const errorPayload = (frame.error ?? {}) as { code?: string; message?: string };
      const error = new Error(errorPayload.message ?? (this.options.locale === "en" ? "Gateway call failed" : "网关调用失败"));
      (error as Error & { code?: string }).code = errorPayload.code;
      entry.reject(error);
      return;
    }
    if (frame.type === "error") {
      this.options.onStatus("disconnected", String(frame.message ?? (this.options.locale === "en" ? "Gateway returned an error" : "网关返回错误")));
    }
  }

  private rejectAll(error: Error): void {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.pending.clear();
  }

  request<T = unknown>(method: string, params?: unknown): Promise<T> {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error(this.options.locale === "en" ? "Gateway is not connected" : "网关未连接"));
    }
    const id = `desk-${randomUUID().slice(0, 8)}`;
    const timeoutMs = this.options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(this.options.locale === "en" ? `Gateway call timed out (${timeoutMs}ms): ${method}` : `网关调用超时（${timeoutMs}ms）: ${method}`));
      }, timeoutMs);
      timer.unref();
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      });
      this.socket?.send(JSON.stringify({ id, type: "request", method, params }));
    });
  }

  close(): void {
    this.closedByUser = true;
    this.rejectAll(new Error(this.options.locale === "en" ? "Client closed by user" : "客户端已主动关闭"));
    this.socket?.close();
    this.socket = null;
    this.connected = false;
  }
}
