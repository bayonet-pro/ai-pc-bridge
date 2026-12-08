import { describe, expect, it, vi } from "vitest";
import { GatewayClient, GatewayRpcError } from "./gateway-client.js";
import type { ConnectionStatus, TimerApi } from "./gateway-client.js";

class FakeTimers implements TimerApi {
  now = 0;
  private nextId = 1;
  private readonly timeouts = new Map<number, { handler: () => void; at: number }>();
  private readonly intervals = new Map<number, { handler: () => void; every: number; next: number }>();

  setTimeout(handler: () => void, ms: number): unknown {
    const id = this.nextId;
    this.nextId += 1;
    this.timeouts.set(id, { handler, at: this.now + ms });
    return id;
  }

  clearTimeout(handle: unknown): void {
    this.timeouts.delete(handle as number);
  }

  setInterval(handler: () => void, ms: number): unknown {
    const id = this.nextId;
    this.nextId += 1;
    this.intervals.set(id, { handler, every: ms, next: this.now + ms });
    return id;
  }

  clearInterval(handle: unknown): void {
    this.intervals.delete(handle as number);
  }

  advance(ms: number): void {
    const target = this.now + ms;
    for (;;) {
      let nextAt = Number.POSITIVE_INFINITY;
      let run: (() => void) | null = null;
      for (const [id, entry] of this.timeouts) {
        if (entry.at <= target && entry.at < nextAt) {
          nextAt = entry.at;
          run = () => {
            this.timeouts.delete(id);
            entry.handler();
          };
        }
      }
      for (const [_id, entry] of this.intervals) {
        if (entry.next <= target && entry.next < nextAt) {
          nextAt = entry.next;
          run = () => {
            entry.next += entry.every;
            entry.handler();
          };
        }
      }
      if (run === null) {
        break;
      }
      this.now = nextAt;
      run();
    }
    this.now = target;
  }
}

class FakeSocket {
  readyState = 0;
  readonly sent: string[] = [];
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;

  constructor(readonly url: string) {}

  send(data: string): void {
    this.sent.push(data);
  }

  close(code = 1000, reason = ""): void {
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.({});
  }

  receive(frame: unknown): void {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }

  frames(): Array<Record<string, unknown>> {
    return this.sent.map((item) => JSON.parse(item) as Record<string, unknown>);
  }
}

interface Harness {
  client: GatewayClient;
  timers: FakeTimers;
  sockets: FakeSocket[];
  statuses: ConnectionStatus[];
  events: unknown[];
}

function createHarness(overrides: Partial<ConstructorParameters<typeof GatewayClient>[0]> = {}): Harness {
  const timers = new FakeTimers();
  const sockets: FakeSocket[] = [];
  const statuses: ConnectionStatus[] = [];
  const events: unknown[] = [];
  const client = new GatewayClient({
    port: 39217,
    token: "secret-token",
    heartbeatMs: 20_000,
    pongTimeoutMs: 10_000,
    backoffBaseMs: 1_000,
    backoffMaxMs: 30_000,
    timers,
    now: () => timers.now,
    random: () => 0.5,
    createSocket: (url: string) => {
      const socket = new FakeSocket(url);
      sockets.push(socket);
      return socket as unknown as WebSocket;
    },
    onStatus: (status) => {
      statuses.push(status);
    },
    onEvent: (event) => {
      events.push(event);
    },
    ...overrides,
  });
  return { client, timers, sockets, statuses, events };
}

function welcome(harness: Harness, index = harness.sockets.length - 1): void {
  const socket = harness.sockets[index];
  if (socket === undefined) {
    throw new Error("没有可用的 socket");
  }
  socket.open();
  socket.receive({ type: "welcome", clientId: "client-1", role: "extension", state: { mode: "readonly" } });
}

function flush(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

describe("GatewayClient", () => {
  it("连接后先发 hello，收到 welcome 视为已连接", () => {
    const harness = createHarness();
    harness.client.start();
    const socket = harness.sockets[0];
    expect(socket?.url).toBe("ws://127.0.0.1:39217/?token=secret-token");
    expect(harness.client.isConnected()).toBe(false);
    welcome(harness);
    expect(socket?.frames()[0]).toEqual({
      type: "hello",
      role: "extension",
      name: "chrome-extension",
    });
    expect(harness.client.isConnected()).toBe(true);
    expect(harness.client.getStatus().state).toBe("connected");
    expect(harness.client.getStatus().attempt).toBe(0);
  });

  it("心跳定时发送 ping，收到 pong 后不重连", () => {
    const harness = createHarness();
    harness.client.start();
    welcome(harness);
    harness.timers.advance(20_000);
    expect(harness.sockets[0]?.frames().some((frame) => frame.type === "ping")).toBe(true);
    harness.sockets[0]?.receive({ type: "pong", at: "now" });
    harness.timers.advance(10_000);
    expect(harness.client.isConnected()).toBe(true);
    expect(harness.sockets).toHaveLength(1);
  });

  it("心跳超时后主动断开并按指数退避重连", () => {
    const harness = createHarness();
    harness.client.start();
    welcome(harness);
    harness.timers.advance(20_000);
    harness.timers.advance(10_000);
    expect(harness.client.isConnected()).toBe(false);
    expect(harness.sockets[0]?.readyState).toBe(3);
    expect(harness.client.getStatus().state).toBe("reconnecting");
    expect(harness.client.getStatus().nextRetryMs).toBe(1_000);
    harness.timers.advance(1_000);
    expect(harness.sockets).toHaveLength(2);
  });

  it("退避间隔按 1s/2s/4s 增长并封顶 30s", () => {
    const harness = createHarness();
    harness.client.start();
    const delays: number[] = [];
    for (let round = 0; round < 7; round += 1) {
      const socket = harness.sockets[harness.sockets.length - 1];
      socket?.open();
      socket?.close(1006, "boom");
      const status = harness.client.getStatus();
      delays.push(status.nextRetryMs ?? -1);
      harness.timers.advance(status.nextRetryMs ?? 0);
    }
    expect(delays).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]);
    expect(harness.sockets).toHaveLength(8);
  });

  it("连接成功后重置退避计数", () => {
    const harness = createHarness();
    harness.client.start();
    harness.sockets[0]?.open();
    harness.sockets[0]?.close(1006, "boom");
    harness.timers.advance(1_000);
    welcome(harness);
    expect(harness.client.getStatus().attempt).toBe(0);
    harness.sockets[1]?.close(1006, "boom");
    expect(harness.client.getStatus().nextRetryMs).toBe(1_000);
  });

  it("收到页面消息时按需立即重连", async () => {
    const harness = createHarness();
    harness.client.start();
    harness.sockets[0]?.open();
    harness.sockets[0]?.close(1006, "boom");
    expect(harness.client.getStatus().nextRetryMs).toBe(1_000);
    harness.timers.advance(500);
    const pending = harness.client.ensureConnected(3_000);
    expect(harness.sockets).toHaveLength(2);
    welcome(harness);
    await expect(pending).resolves.toBeUndefined();
  });

  it("未连接时等待超时抛出错误", async () => {
    const harness = createHarness();
    harness.client.start();
    const pending = harness.client.ensureConnected(2_000);
    harness.timers.advance(2_000);
    await expect(pending).rejects.toBeInstanceOf(GatewayRpcError);
  });

  it("request 收到 response 后兑现，错误响应带错误码", async () => {
    const harness = createHarness();
    harness.client.start();
    welcome(harness);
    const ok = harness.client.request<{ pong: boolean }>("ping");
    const frame = harness.sockets[0]?.frames().find((item) => item.type === "request");
    expect(frame?.method).toBe("ping");
    harness.sockets[0]?.receive({ id: frame?.id, type: "response", ok: true, result: { pong: true } });
    await expect(ok).resolves.toEqual({ pong: true });

    const failed = harness.client.request("tool.call", { tool: "x" });
    const second = harness.sockets[0]?.frames().filter((item) => item.type === "request")[1];
    harness.sockets[0]?.receive({
      id: second?.id,
      type: "response",
      ok: false,
      error: { code: "PERMISSION_DENIED", message: "被拒绝" },
    });
    await expect(failed).rejects.toMatchObject({ code: "PERMISSION_DENIED", message: "被拒绝" });
  });

  it("request 超时后拒绝", async () => {
    const harness = createHarness();
    harness.client.start();
    welcome(harness);
    const pending = harness.client.request("tool.call", {}, 1_000);
    harness.timers.advance(1_000);
    await expect(pending).rejects.toMatchObject({ code: "TIMEOUT" });
  });

  it("未连接时 request 直接失败", async () => {
    const harness = createHarness();
    harness.client.start();
    await expect(harness.client.request("ping")).rejects.toMatchObject({ code: "NOT_CONNECTED" });
  });

  it("响应 daemon 的反向 RPC", async () => {
    const onRequest = vi.fn(async (method: string) => ({ ok: true, method }));
    const harness = createHarness({ onRequest });
    harness.client.start();
    welcome(harness);
    harness.sockets[0]?.receive({ id: "rpc-1", type: "request", method: "web.ping", params: {} });
    await flush();
    expect(onRequest).toHaveBeenCalledWith("web.ping", {});
    const response = harness.sockets[0]?.frames().find((item) => item.type === "response");
    expect(response).toMatchObject({ id: "rpc-1", ok: true, result: { ok: true, method: "web.ping" } });
  });

  it("未注册反向方法时返回 NOT_FOUND", async () => {
    const harness = createHarness();
    harness.client.start();
    welcome(harness);
    harness.sockets[0]?.receive({ id: "rpc-2", type: "request", method: "web.click" });
    await flush();
    const response = harness.sockets[0]?.frames().find((item) => item.type === "response");
    expect(response).toMatchObject({ id: "rpc-2", ok: false });
    expect((response?.error as { code?: string }).code).toBe("NOT_FOUND");
  });

  it("反向 RPC 处理器抛出的业务错误码原样回传", async () => {
    const onRequest = vi.fn(async () => {
      const error = new Error("标签页 #9 不在「AI 格子」内") as Error & { code: string };
      error.code = "TAB_NOT_MANAGED";
      throw error;
    });
    const harness = createHarness({ onRequest });
    harness.client.start();
    welcome(harness);
    harness.sockets[0]?.receive({ id: "rpc-3", type: "request", method: "web.click", params: {} });
    await flush();
    const response = harness.sockets[0]?.frames().find((item) => item.type === "response");
    expect(response).toMatchObject({
      id: "rpc-3",
      ok: false,
      error: { code: "TAB_NOT_MANAGED" },
    });
  });

  it("sendEvent 仅在连接后发送事件帧", () => {
    const harness = createHarness();
    harness.client.start();
    harness.client.sendEvent({ type: "web_takeover", tabId: 3, action: "takeover" });
    expect(harness.sockets[0]?.frames().some((frame) => frame.type === "event")).toBe(false);
    welcome(harness);
    harness.client.sendEvent({ type: "web_takeover", tabId: 3, action: "takeover" });
    const frame = harness.sockets[0]?.frames().find((item) => item.type === "event");
    expect(frame).toEqual({
      type: "event",
      event: { type: "web_takeover", tabId: 3, action: "takeover" },
    });
  });

  it("转发事件帧", () => {
    const harness = createHarness();
    harness.client.start();
    welcome(harness);
    harness.sockets[0]?.receive({ type: "event", event: { type: "permission_changed", mode: "auto" } });
    expect(harness.events).toEqual([{ type: "permission_changed", mode: "auto" }]);
  });

  it("stop 后不再重连", () => {
    const harness = createHarness();
    harness.client.start();
    welcome(harness);
    harness.client.stop();
    expect(harness.client.isConnected()).toBe(false);
    expect(harness.client.getStatus().state).toBe("idle");
    harness.timers.advance(60_000);
    expect(harness.sockets).toHaveLength(1);
  });

  it("updateConfig 切换端口后重新连接", () => {
    const harness = createHarness();
    harness.client.start();
    welcome(harness);
    harness.client.updateConfig({ port: 40000, token: "next" });
    expect(harness.sockets).toHaveLength(2);
    expect(harness.sockets[1]?.url).toBe("ws://127.0.0.1:40000/?token=next");
    expect(harness.client.isConnected()).toBe(false);
  });
});
