import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import type { IncomingHttpHeaders } from "node:http";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { makeTempDir, removeTempDir } from "../testing/temp.js";
import type { ClientRole } from "./auth.js";
import { startGateway } from "./server.js";
import type { GatewayOptions, LocalGateway } from "./server.js";

interface HttpResult {
  status: number;
  json: Record<string, unknown> | null;
}

interface HttpCallOptions {
  method?: string;
  path: string;
  token?: string;
  origin?: string;
  host?: string;
  body?: unknown;
}

function httpCall(port: number, options: HttpCallOptions): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const headers: IncomingHttpHeaders = { "content-type": "application/json" };
    if (options.token) {
      headers.authorization = `Bearer ${options.token}`;
    }
    if (options.origin) {
      headers.origin = options.origin;
    }
    if (options.host) {
      headers.host = options.host;
    }
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port,
        method: options.method ?? "GET",
        path: options.path,
        headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf8").trim();
          resolve({
            status: res.statusCode ?? 0,
            json: raw === "" ? null : (JSON.parse(raw) as Record<string, unknown>),
          });
        });
      },
    );
    req.on("error", reject);
    if (options.body !== undefined) {
      req.write(JSON.stringify(options.body));
    }
    req.end();
  });
}

function rawUpgrade(
  port: number,
  options: { token?: string; origin?: string },
): Promise<{ status: number }> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {
      connection: "Upgrade",
      upgrade: "websocket",
      "sec-websocket-version": "13",
      "sec-websocket-key": randomBytes(16).toString("base64"),
    };
    if (options.token) {
      headers.authorization = `Bearer ${options.token}`;
    }
    if (options.origin) {
      headers.origin = options.origin;
    }
    const req = httpRequest({ host: "127.0.0.1", port, method: "GET", path: "/", headers });
    req.on("upgrade", (_res, socket) => {
      socket.destroy();
      resolve({ status: 101 });
    });
    req.on("response", (res) => {
      res.resume();
      res.socket?.destroy();
      resolve({ status: res.statusCode ?? 0 });
    });
    req.on("error", reject);
    req.end();
  });
}

interface RpcMessage {
  id?: string;
  type: string;
  method?: string;
  params?: unknown;
  ok?: boolean;
  result?: unknown;
  error?: { code: string; message: string };
  event?: { type: string; [key: string]: unknown };
  [key: string]: unknown;
}

function isRpcErrorResult(
  value: unknown,
): value is { __rpcError: { code: string; message: string } } {
  const record = value as { __rpcError?: { code?: unknown; message?: unknown } } | null;
  return (
    typeof record === "object" &&
    record !== null &&
    typeof record.__rpcError?.code === "string" &&
    typeof record.__rpcError.message === "string"
  );
}

class WsTestClient {
  readonly messages: RpcMessage[] = [];
  private readonly waiters: Array<{
    predicate: (message: RpcMessage) => boolean;
    resolve: (message: RpcMessage) => void;
    reject: (error: Error) => void;
    timer: NodeJS.Timeout;
  }> = [];
  private seq = 0;
  private requestHandler: ((message: RpcMessage) => unknown) | undefined;

  constructor(readonly ws: WebSocket) {
    ws.on("message", (raw) => {
      const message = JSON.parse(raw.toString("utf8")) as RpcMessage;
      this.messages.push(message);
      if (message.type === "request" && this.requestHandler) {
        const handler = this.requestHandler;
        void Promise.resolve(handler(message)).then((result) => {
          if (isRpcErrorResult(result)) {
            this.send({ id: message.id, type: "response", ok: false, error: result.__rpcError });
            return;
          }
          this.send({ id: message.id, type: "response", ok: true, result });
        });
      }
      this.pump();
    });
  }

  onRequest(handler: (message: RpcMessage) => unknown): void {
    this.requestHandler = handler;
  }

  private pump(): void {
    for (const waiter of [...this.waiters]) {
      const found = this.messages.find(waiter.predicate);
      if (found) {
        clearTimeout(waiter.timer);
        this.waiters.splice(this.waiters.indexOf(waiter), 1);
        waiter.resolve(found);
      }
    }
  }

  waitFor<T extends RpcMessage = RpcMessage>(
    predicate: (message: RpcMessage) => boolean,
    timeoutMs = 10_000,
  ): Promise<T> {
    const existing = this.messages.find(predicate);
    if (existing) {
      return Promise.resolve(existing as T);
    }
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error("等待网关消息超时"));
      }, timeoutMs);
      this.waiters.push({
        predicate,
        resolve: (message) => resolve(message as T),
        reject,
        timer,
      });
    });
  }

  waitForEvent<T = Record<string, unknown>>(
    predicate: (event: Record<string, unknown>) => boolean,
    timeoutMs = 10_000,
  ): Promise<T> {
    return this.waitFor(
      (message) =>
        message.type === "event" &&
        predicate((message.event ?? {}) as unknown as Record<string, unknown>),
      timeoutMs,
    ).then((message) => (message.event ?? {}) as unknown as T);
  }

  send(message: unknown): void {
    this.ws.send(JSON.stringify(message));
  }

  async hello(role: ClientRole, name?: string): Promise<RpcMessage> {
    this.send({ type: "hello", role, name });
    return this.waitFor((message) => message.type === "welcome");
  }

  async request(method: string, params?: unknown): Promise<unknown> {
    this.seq += 1;
    const id = `req-${this.seq}`;
    this.send({ id, type: "request", method, params });
    const response = await this.waitFor(
      (message) => message.type === "response" && message.id === id,
    );
    if (response.ok !== true) {
      const error = new Error(response.error?.message ?? "RPC 失败") as Error & { code?: string };
      error.code = response.error?.code;
      throw error;
    }
    return response.result;
  }

  close(): void {
    this.ws.close();
  }
}

async function connectClient(
  port: number,
  token: string,
  role: ClientRole,
  origin?: string,
): Promise<WsTestClient> {
  const ws = new WebSocket(
    `ws://127.0.0.1:${port}/?token=${token}`,
    origin ? { origin } : undefined,
  );
  const client = new WsTestClient(ws);
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", (error) => reject(error));
  });
  await client.hello(role);
  return client;
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

interface PendingApprovalEvent {
  approval: { id: string; summary: string; stepId?: string; actionType: string };
}

const waitForApproval = (
  client: WsTestClient,
  predicate: (approval: PendingApprovalEvent["approval"]) => boolean,
): Promise<PendingApprovalEvent> =>
  client.waitForEvent<PendingApprovalEvent>(
    (event) =>
      event.type === "approval_pending" &&
      predicate(event.approval as unknown as PendingApprovalEvent["approval"]),
  );

describe("本地网关 HTTP 边界", () => {
  let base = "";
  let work = "";
  let gateway: LocalGateway;
  const options = (): GatewayOptions => ({
    whitelist: [work],
    port: 0,
    mode: "auto",
    snapshotDir: path.join(base, "snapshots"),
    auditDir: path.join(base, "audit"),
    runtimeFile: path.join(base, "runtime.json"),
    deniedPaths: [],
    approvalCountdownSeconds: 30,
  });

  beforeAll(async () => {
    base = await makeTempDir();
    work = path.join(base, "work");
    await mkdir(work, { recursive: true });
    gateway = await startGateway(options());
  });

  afterAll(async () => {
    await gateway.stop();
    if (base) {
      await removeTempDir(base);
    }
  });

  it("任意外部网页来源一律 403", async () => {
    const state = await httpCall(gateway.port, {
      path: "/state",
      token: gateway.token,
      origin: "https://evil.example",
    });
    expect(state.status).toBe(403);
    const tool = await httpCall(gateway.port, {
      method: "POST",
      path: "/tool",
      token: gateway.token,
      origin: "https://evil.example",
      body: { tool: "fs_list_dir" },
    });
    expect(tool.status).toBe(403);
    const withoutToken = await httpCall(gateway.port, {
      path: "/state",
      origin: "https://evil.example",
    });
    expect(withoutToken.status).toBe(403);
  });

  it("缺少或错误 token 返回 401", async () => {
    expect(await httpCall(gateway.port, { path: "/state" })).toMatchObject({ status: 401 });
    expect(
      await httpCall(gateway.port, { path: "/state", token: "0".repeat(64) }),
    ).toMatchObject({ status: 401 });
  });

  it("非回环 Host 返回 403（防 DNS 重绑定）", async () => {
    const result = await httpCall(gateway.port, {
      path: "/state",
      token: gateway.token,
      host: "evil.example",
    });
    expect(result.status).toBe(403);
  });

  it("正确 token 的本地客户端可读取状态并执行工具", async () => {
    const state = await httpCall(gateway.port, { path: "/state", token: gateway.token });
    expect(state.status).toBe(200);
    expect(state.json?.mode).toBe("auto");
    expect((state.json?.tools as unknown[]).length).toBe(25);

    const file = path.join(work, "http-write.txt");
    const written = await httpCall(gateway.port, {
      method: "POST",
      path: "/tool",
      token: gateway.token,
      origin: "http://127.0.0.1:5173",
      body: { tool: "fs_write_text", args: { path: file, content: "hello gateway" } },
    });
    expect(written.status).toBe(200);
    expect(await readFile(file, "utf8")).toBe("hello gateway");

    const health = await httpCall(gateway.port, { path: "/health", token: gateway.token });
    expect(health.json).toMatchObject({ ok: true, pid: process.pid });
  });

  it("未知路由与非法参数返回对应状态码", async () => {
    expect(await httpCall(gateway.port, { path: "/nope", token: gateway.token })).toMatchObject({
      status: 404,
    });
    const bad = await httpCall(gateway.port, {
      method: "POST",
      path: "/permission",
      token: gateway.token,
      body: { mode: "root" },
    });
    expect(bad.status).toBe(400);
  });

  it("runtime.json 记录端口、token、pid，并在停止后清理", async () => {
    const runtimeFile = path.join(base, "runtime-isolated.json");
    const isolated = await startGateway({ ...options(), runtimeFile });
    const info = JSON.parse(await readFile(runtimeFile, "utf8")) as {
      host: string;
      port: number;
      token: string;
      pid: number;
    };
    expect(info.host).toBe("127.0.0.1");
    expect(info.port).toBe(isolated.port);
    expect(info.token).toBe(isolated.token);
    expect(info.pid).toBe(process.pid);
    await isolated.stop();
    expect(existsSync(runtimeFile)).toBe(false);
  });
});

describe("本地网关 WebSocket 协议", () => {
  let base = "";
  let work = "";
  let other = "";
  let gateway: LocalGateway;
  const openClients: WsTestClient[] = [];

  const startOptions = (): GatewayOptions => ({
    whitelist: [work],
    port: 0,
    mode: "auto",
    snapshotDir: path.join(base, "snapshots"),
    auditDir: path.join(base, "audit"),
    runtimeFile: path.join(base, "runtime-ws.json"),
    deniedPaths: [],
    approvalCountdownSeconds: 30,
  });

  const connect = async (role: ClientRole): Promise<WsTestClient> => {
    const client = await connectClient(gateway.port, gateway.token, role);
    openClients.push(client);
    return client;
  };

  beforeAll(async () => {
    base = await makeTempDir();
    work = path.join(base, "work");
    other = path.join(base, "other");
    await mkdir(work, { recursive: true });
    await mkdir(other, { recursive: true });
    gateway = await startGateway(startOptions());
  });

  afterAll(async () => {
    for (const client of openClients) {
      client.close();
    }
    await gateway.stop();
    if (base) {
      await removeTempDir(base);
    }
  });

  it("外部来源或错误 token 的 WS 握手被拒绝", async () => {
    expect(
      await rawUpgrade(gateway.port, { token: gateway.token, origin: "https://evil.example" }),
    ).toEqual({ status: 403 });
    expect(await rawUpgrade(gateway.port, { token: "0".repeat(64) })).toEqual({ status: 401 });
    expect(await rawUpgrade(gateway.port, {})).toEqual({ status: 401 });
    expect(await rawUpgrade(gateway.port, { token: gateway.token })).toEqual({ status: 101 });
    expect(
      await rawUpgrade(gateway.port, {
        token: gateway.token,
        origin: "chrome-extension://abcdefghijklmnopabcdefghijklmnop",
      }),
    ).toEqual({ status: 101 });
  });

  it("桌面端可实时感知扩展上下线", async () => {
    const desktop = await connect("desktop");
    const extension = await connect("extension");
    const online = await desktop.waitForEvent<{ online: { desktop: number; extension: number } }>(
      (event) => event.type === "client_status" && event.role === "extension" && event.connected === true,
    );
    expect(online.online).toEqual({ desktop: 1, extension: 1 });
    const state = (await desktop.request("state.get")) as {
      clients: { desktop: number; extension: number };
    };
    expect(state.clients).toEqual({ desktop: 1, extension: 1 });

    extension.close();
    const offline = await desktop.waitForEvent<{ online: { desktop: number; extension: number } }>(
      (event) => event.type === "client_status" && event.role === "extension" && event.connected === false,
    );
    expect(offline.online.extension).toBe(0);
  });

  it("切换三档权限会广播 permission_changed", async () => {
    const desktop = await connect("desktop");
    await desktop.request("permission.set", { mode: "assist" });
    const event = await desktop.waitForEvent<{ mode: string }>(
      (item) => item.type === "permission_changed",
    );
    expect(event.mode).toBe("assist");
    const state = (await desktop.request("state.get")) as { mode: string };
    expect(state.mode).toBe("assist");
    await desktop.request("permission.set", { mode: "auto" });
  });

  it("覆盖已有文件：审批通过后执行，并广播审批事件", async () => {
    const desktop = await connect("desktop");
    await desktop.request("permission.set", { mode: "assist" });
    const file = path.join(work, "ws-overwrite.txt");
    await writeFile(file, "old", "utf8");

    const toolPromise = desktop.request("tool.call", {
      tool: "fs_write_text",
      args: { path: file, content: "new" },
    });
    const pending = await waitForApproval(desktop, (approval) =>
      approval.summary.includes(file),
    );
    expect(pending.approval.actionType).toBe("fs.overwrite");
    const awaiting = await desktop.waitForEvent<{ status: string }>(
      (event) => event.type === "task_step_update" && event.status === "awaiting_approval",
    );
    expect(awaiting.status).toBe("awaiting_approval");

    await desktop.request("approval.resolve", {
      approvalId: pending.approval.id,
      decision: "approve_once",
    });
    const result = (await toolPromise) as { result: { ok: boolean } };
    expect(result.result.ok).toBe(true);
    expect(await readFile(file, "utf8")).toBe("new");
    const resolved = await desktop.waitForEvent<{ decision: string; decidedBy: string }>(
      (event) => event.type === "approval_resolved",
    );
    expect(resolved.decision).toBe("approve_once");
    expect(resolved.decidedBy).toBe("user");
    await desktop.request("permission.set", { mode: "auto" });
  });

  it("审批拒绝与人工接管分别返回 PERMISSION_DENIED / TAKEN_OVER", async () => {
    const desktop = await connect("desktop");
    await desktop.request("permission.set", { mode: "assist" });
    const denyFile = path.join(work, "ws-deny.txt");
    await writeFile(denyFile, "keep", "utf8");

    const denied = desktop.request("tool.call", {
      tool: "fs_write_text",
      args: { path: denyFile, content: "changed" },
    });
    const denyPending = await waitForApproval(desktop, (approval) =>
      approval.summary.includes(denyFile),
    );
    await desktop.request("approval.resolve", {
      approvalId: denyPending.approval.id,
      decision: "deny",
    });
    await expect(denied).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(await readFile(denyFile, "utf8")).toBe("keep");

    const takeoverFile = path.join(work, "ws-takeover.txt");
    await writeFile(takeoverFile, "v1", "utf8");
    const taken = desktop.request("tool.call", {
      tool: "fs_write_text",
      args: { path: takeoverFile, content: "v2" },
    });
    const takeoverPending = await waitForApproval(desktop, (approval) =>
      approval.summary.includes(takeoverFile),
    );
    await desktop.request("approval.resolve", {
      approvalId: takeoverPending.approval.id,
      decision: "takeover",
    });
    await expect(taken).rejects.toMatchObject({ code: "TAKEN_OVER" });
    expect(await readFile(takeoverFile, "utf8")).toBe("v1");
    await desktop.request("permission.set", { mode: "auto" });
  });

  it("高危自动通过：approval.bypass 开启后高危命令直接执行并记录 auto_bypass", async () => {
    const desktop = await connect("desktop");
    await desktop.request("permission.set", { mode: "assist" });
    expect(await desktop.request("approval.bypass", { enabled: true })).toEqual({ enabled: true });
    const enabledState = (await desktop.request("state.get")) as { highRiskBypass: boolean };
    expect(enabledState.highRiskBypass).toBe(true);

    const resolved = desktop.waitForEvent<{ decision: string; decidedBy: string }>(
      (event) => event.type === "approval_resolved",
    );
    const result = (await desktop.request("tool.call", {
      tool: "shell_run",
      args: { command: "echo Remove-Item -Recurse", cwd: work },
    })) as { result: { ok: boolean } };
    expect(result.result.ok).toBe(true);
    const event = await resolved;
    expect(event.decision).toBe("approve_once");
    expect(event.decidedBy).toBe("auto_bypass");

    await desktop.request("approval.bypass", { enabled: false });
    const disabledState = (await desktop.request("state.get")) as { highRiskBypass: boolean };
    expect(disabledState.highRiskBypass).toBe(false);
    await desktop.request("permission.set", { mode: "auto" });
  });

  it("chain.run 逐步广播 task_step_update，中间高危步骤仍需审批", async () => {
    const desktop = await connect("desktop");
    const chainPromise = desktop.request("chain.run", {
      steps: [
        { id: "prepare", tool: "fs_write_text", args: { path: path.join(work, "chain-a.txt"), content: "a" } },
        { id: "risky", tool: "shell_run", args: { command: "echo rm -rf C:\\temp\\demo" } },
        { id: "finish", tool: "fs_write_text", args: { path: path.join(work, "chain-b.txt"), content: "b" } },
      ],
      compact: true,
    });
    const awaiting = await desktop.waitForEvent<{ stepId: string; status: string }>(
      (event) =>
        event.type === "task_step_update" &&
        event.stepId === "risky" &&
        event.status === "awaiting_approval",
    );
    expect(awaiting.stepId).toBe("risky");
    const pending = await waitForApproval(desktop, (approval) => approval.stepId === "risky");
    expect(pending.approval.stepId).toBe("risky");
    await desktop.request("approval.resolve", {
      approvalId: pending.approval.id,
      decision: "approve_once",
    });
    const result = (await chainPromise) as {
      ok: boolean;
      steps: Array<{ id: string; status: string }>;
    };
    expect(result.ok).toBe(true);
    expect(result.steps.map((step) => step.status)).toEqual([
      "succeeded",
      "succeeded",
      "succeeded",
    ]);
    const finished = await desktop.waitForEvent<{ stepId: string; status: string }>(
      (event) =>
        event.type === "task_step_update" &&
        event.stepId === "finish" &&
        event.status === "succeeded",
    );
    expect(finished.stepId).toBe("finish");
  });

  it("急停广播 emergency_state_changed，拦截新调用并可恢复", async () => {
    const desktop = await connect("desktop");
    await desktop.request("emergency.stop", { reason: "测试急停" });
    const stopped = await desktop.waitForEvent<{ triggered: boolean; reason: string }>(
      (event) => event.type === "emergency_state_changed",
    );
    expect(stopped.triggered).toBe(true);
    expect(stopped.reason).toBe("测试急停");
    await expect(
      desktop.request("tool.call", { tool: "shell_run", args: { command: "echo blocked" } }),
    ).rejects.toMatchObject({ code: "EMERGENCY_STOP" });
    const state = (await desktop.request("state.get")) as { emergency: { triggered: boolean } };
    expect(state.emergency.triggered).toBe(true);

    await desktop.request("emergency.reset");
    const resumed = await desktop.waitForEvent<{ triggered: boolean }>(
      (event) => event.type === "emergency_state_changed" && event.triggered === false,
    );
    expect(resumed.triggered).toBe(false);
    const result = (await desktop.request("tool.call", {
      tool: "shell_run",
      args: { command: "echo resumed" },
    })) as { result: { ok: boolean } };
    expect(result.result.ok).toBe(true);
  });

  it("白名单可动态更新并立即生效", async () => {
    const desktop = await connect("desktop");
    await expect(
      desktop.request("tool.call", { tool: "fs_list_dir", args: { path: other } }),
    ).rejects.toMatchObject({ code: "PATH_NOT_ALLOWED" });
    await desktop.request("whitelist.update", { add: [other] });
    const event = await desktop.waitForEvent<{ paths: string[] }>(
      (item) => item.type === "whitelist_changed",
    );
    expect(event.paths).toContain(other);
    const listed = (await desktop.request("tool.call", {
      tool: "fs_list_dir",
      args: { path: other },
    })) as { result: { ok: boolean } };
    expect(listed.result.ok).toBe(true);
    await desktop.request("whitelist.update", { remove: [other] });
  });

  it("反向 RPC：daemon 可调用扩展，超时与无扩展场景正确报错", async () => {
    const desktop = await connect("desktop");
    const extension = await connect("extension");
    extension.onRequest((message) => ({ echoed: message.method, params: message.params }));
    const result = (await gateway.callExtension("web.click", { selector: "#send" })) as {
      echoed: string;
      params: { selector: string };
    };
    expect(result.echoed).toBe("web.click");
    expect(result.params.selector).toBe("#send");

    extension.onRequest(() => ({
      __rpcError: { code: "TAB_NOT_MANAGED", message: "标签页 #99 不在「AI 格子」内" },
    }));
    await expect(gateway.callExtension("web.click", { tabId: 99 })).rejects.toMatchObject({
      code: "TAB_NOT_MANAGED",
    });

    extension.send({
      type: "event",
      event: {
        type: "web_takeover",
        tabId: 12,
        action: "takeover",
        url: "http://127.0.0.1/business.html",
      },
    });
    const takeover = await desktop.waitForEvent<{ type: string; tabId: number; action: string }>(
      (event) => event.type === "web_takeover",
    );
    expect(takeover).toMatchObject({ tabId: 12, action: "takeover" });

    extension.onRequest(() => new Promise(() => undefined));
    await expect(
      gateway.callExtension("web.wait", {}, { timeoutMs: 300 }),
    ).rejects.toMatchObject({ code: "IO_ERROR" });

    const isolated = await startGateway({
      whitelist: [work],
      port: 0,
      runtimeFile: path.join(base, "runtime-rpc.json"),
      snapshotDir: path.join(base, "snapshots"),
      auditDir: path.join(base, "audit"),
      deniedPaths: [],
    });
    try {
      await expect(isolated.callExtension("web.click", {})).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
    } finally {
      await isolated.stop();
    }
  });

  it("未声明角色的连接会被关闭", async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${gateway.port}/?token=${gateway.token}`);
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    const closed = new Promise<number>((resolve) => {
      ws.once("close", (code) => resolve(code));
    });
    ws.send(JSON.stringify({ type: "hello", role: "robot" }));
    expect(await closed).toBe(4002);
    await delay(50);
  });
});
