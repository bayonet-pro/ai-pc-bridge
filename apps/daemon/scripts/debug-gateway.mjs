import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { WebSocket } from "ws";
import { startGateway } from "../dist/index.js";

const failures = [];

const check = (label, ok, detail = "") => {
  if (ok) {
    console.log(`  ✓ ${label}`);
    return;
  }
  failures.push(label);
  console.log(`  ✗ ${label}${detail ? ` —— ${detail}` : ""}`);
};

const httpCall = (port, { method = "GET", route, token, origin, body }) =>
  new Promise((resolve, reject) => {
    const headers = {};
    if (token) headers.authorization = `Bearer ${token}`;
    if (origin) headers.origin = origin;
    if (body !== undefined) headers["content-type"] = "application/json";
    const req = httpRequest({ host: "127.0.0.1", port, method, path: route, headers }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json = null;
        try {
          json = text === "" ? null : JSON.parse(text);
        } catch {
          json = null;
        }
        resolve({ status: res.statusCode ?? 0, json, text });
      });
    });
    req.on("error", reject);
    if (body !== undefined) req.write(JSON.stringify(body));
    req.end();
  });

const tryUpgrade = (port, { token, origin }) =>
  new Promise((resolve) => {
    const headers = {};
    if (token) headers.authorization = `Bearer ${token}`;
    const options = { headers };
    if (origin) options.origin = origin;
    const socket = new WebSocket(`ws://127.0.0.1:${port}/`, options);
    socket.on("open", () => {
      socket.close();
      resolve(101);
    });
    socket.on("unexpected-response", (_req, res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    socket.on("error", () => resolve(0));
  });

class WsClient {
  constructor(socket) {
    this.socket = socket;
    this.events = [];
    this.handlers = new Map();
    this.pending = new Map();
    this.seq = 0;
    this.welcome = null;
    socket.on("message", (raw) => this.#handle(JSON.parse(String(raw))));
  }

  #handle(frame) {
    if (frame.type === "welcome") {
      this.welcome = frame;
      return;
    }
    if (frame.type === "event") {
      this.events.push(frame.event);
      return;
    }
    if (frame.type === "response") {
      const entry = this.pending.get(frame.id);
      if (!entry) {
        return;
      }
      this.pending.delete(frame.id);
      if (frame.ok) {
        entry.resolve(frame.result);
        return;
      }
      const error = new Error(frame.error?.message ?? "RPC 失败");
      error.code = frame.error?.code;
      entry.reject(error);
      return;
    }
    if (frame.type === "request") {
      const handler = this.handlers.get(frame.method);
      const reply = (ok, payload) =>
        this.send({
          id: frame.id,
          type: "response",
          ok,
          ...(ok ? { result: payload } : { error: payload }),
        });
      if (!handler) {
        reply(false, { code: "NOT_FOUND", message: `扩展未实现方法: ${frame.method}` });
        return;
      }
      Promise.resolve(handler(frame.params)).then(
        (result) => reply(true, result),
        (error) => reply(false, { code: "IO_ERROR", message: String(error?.message ?? error) }),
      );
    }
  }

  send(frame) {
    this.socket.send(JSON.stringify(frame));
  }

  request(method, params) {
    this.seq += 1;
    const id = `req-${this.seq}`;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.send({ id, type: "request", method, params });
    });
  }

  async waitForEvent(predicate, timeoutMs = 8000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const index = this.events.findIndex(predicate);
      if (index >= 0) {
        return this.events.splice(index, 1)[0];
      }
      if (Date.now() > deadline) {
        throw new Error("等待事件超时");
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  close() {
    this.socket.close();
  }
}

const connect = (port, token, role) =>
  new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const client = new WsClient(socket);
    socket.on("open", () => {
      client.send({ type: "hello", role, name: `debug-${role}` });
      resolve(client);
    });
    socket.on("error", reject);
  });

const base = await mkdtemp(path.join(tmpdir(), "ai-pc-bridge-debug-gw-"));
const work = path.join(base, "work");
await mkdir(work, { recursive: true });
const runtimeFile = path.join(base, "runtime.json");
const target = path.join(work, "note.txt");
const chainFile = path.join(work, "chain.txt");
await writeFile(target, "old", "utf8");

const gateway = await startGateway({
  whitelist: [work],
  port: 0,
  mode: "assist",
  snapshotDir: path.join(base, "snapshots"),
  auditDir: path.join(base, "audit"),
  runtimeFile,
  deniedPaths: [],
});

try {
  console.log(`[1] 网关已启动 http://127.0.0.1:${gateway.port}（pid ${process.pid}）`);

  const runtime = JSON.parse(await readFile(runtimeFile, "utf8"));
  check("runtime.json 记录 host=127.0.0.1 / port / token / pid", runtime.host === "127.0.0.1" && runtime.port === gateway.port && runtime.pid === process.pid, JSON.stringify(runtime));
  check("token 为 32 字节高熵随机（64 位十六进制）", /^[0-9a-f]{64}$/.test(runtime.token));

  console.log("[2] 安全边界：外部来源与错误 token 一律拒绝");
  const evilHttp = await httpCall(gateway.port, { route: "/state", token: gateway.token, origin: "https://evil.example" });
  check("HTTP：外部网页 Origin 返回 403", evilHttp.status === 403, `实际 ${evilHttp.status}`);
  const noToken = await httpCall(gateway.port, { route: "/state" });
  check("HTTP：缺少 token 返回 401", noToken.status === 401, `实际 ${noToken.status}`);
  const badToken = await httpCall(gateway.port, { route: "/state", token: "0".repeat(64) });
  check("HTTP：错误 token 返回 401", badToken.status === 401, `实际 ${badToken.status}`);
  const evilWs = await tryUpgrade(gateway.port, { token: gateway.token, origin: "https://evil.example" });
  check("WS：外部网页 Origin 握手被拒（403）", evilWs === 403, `实际 ${evilWs}`);
  const badTokenWs = await tryUpgrade(gateway.port, { token: "0".repeat(64) });
  check("WS：错误 token 握手被拒（401）", badTokenWs === 401, `实际 ${badTokenWs}`);

  console.log("[3] 客户端角色与在线状态");
  const desktop = await connect(gateway.port, gateway.token, "desktop");
  const extension = await connect(gateway.port, gateway.token, "extension");
  const state = await desktop.request("state.get");
  check("桌面端可感知扩展在线", state.clients.desktop === 1 && state.clients.extension === 1, JSON.stringify(state.clients));
  const clientStatus = await desktop.waitForEvent((event) => event.type === "client_status" && event.role === "extension" && event.connected);
  check("收到 client_status 事件推送", clientStatus.online.extension === 1);

  console.log("[4] 单工具调用 + 审批流（assist 档覆盖已有文件）");
  const readResult = await desktop.request("tool.call", { tool: "fs_read_text", args: { path: target } });
  check("只读工具直接放行", readResult.result.data.content === "old");

  const pendingWrite = desktop.request("tool.call", {
    tool: "fs_write_text",
    args: { path: target, content: "new" },
  });
  const approvalEvent = await desktop.waitForEvent(
    (event) => event.type === "approval_pending" && event.approval.tool === "fs_write_text",
  );
  check("收到 approval_pending 实时推送", typeof approvalEvent.approval.id === "string");
  await desktop.request("approval.resolve", { approvalId: approvalEvent.approval.id, decision: "approve_once" });
  const approved = await pendingWrite;
  check("批准后写入成功", (await readFile(target, "utf8")) === "new", approved.result.summary);

  const deniedWrite = desktop.request("tool.call", {
    tool: "fs_write_text",
    args: { path: target, content: "again" },
  });
  const secondApproval = await desktop.waitForEvent(
    (event) => event.type === "approval_pending" && event.approval.tool === "fs_write_text",
  );
  await desktop.request("approval.resolve", { approvalId: secondApproval.approval.id, decision: "deny" });
  const denied = await deniedWrite.catch((error) => error);
  check("拒绝后工具返回 PERMISSION_DENIED", denied?.code === "PERMISSION_DENIED", String(denied?.code));
  check("拒绝后文件保持原样", (await readFile(target, "utf8")) === "new");
  const resolvedEvent = await desktop.waitForEvent((event) => event.type === "approval_resolved" && event.decision === "deny");
  check("收到 approval_resolved 实时推送", resolvedEvent.approvalId === secondApproval.approval.id);

  console.log("[5] chain_run 串联 + task_step_update 推送");
  const chain = await desktop.request("chain.run", {
    steps: [
      { id: "write", tool: "fs_write_text", args: { path: chainFile, content: "chain" } },
      { id: "read", tool: "fs_read_text", args: { path: "{{write.data.path}}" } },
    ],
    compact: true,
  });
  check("串联全部成功且省流模式不回传 data", chain.ok === true && chain.steps.every((step) => step.status === "succeeded") && chain.steps[0].data === undefined, chain.summary);
  const stepUpdates = desktop.events.filter((event) => event.type === "task_step_update");
  check("收到 task_step_update 进度推送", stepUpdates.length >= 4, `实际 ${stepUpdates.length} 条`);

  console.log("[6] 三档权限切换");
  await desktop.request("permission.set", { mode: "readonly" });
  const permissionEvent = await desktop.waitForEvent((event) => event.type === "permission_changed" && event.mode === "readonly");
  check("收到 permission_changed 推送", permissionEvent.mode === "readonly");
  const blocked = await desktop.request("tool.call", { tool: "fs_write_text", args: { path: chainFile, content: "x" } }).catch((error) => error);
  check("readonly 档拦截写入", blocked?.code === "PERMISSION_DENIED", String(blocked?.code));
  await desktop.request("permission.set", { mode: "assist" });

  console.log("[7] 白名单更新");
  const extraDir = path.join(base, "extra");
  await mkdir(extraDir, { recursive: true });
  const whitelist = await desktop.request("whitelist.update", { add: [extraDir] });
  check("白名单新增目录生效", whitelist.paths.length === 2, JSON.stringify(whitelist.paths));
  await desktop.waitForEvent((event) => event.type === "whitelist_changed");

  console.log("[8] 反向 RPC（为 Step 8 的 web_* 工具预留）");
  extension.handlers.set("web.ping", () => ({ ok: true, from: "extension" }));
  const rpc = await gateway.callExtension("web.ping", {}, { timeoutMs: 3000 });
  check("daemon 可反向调用扩展", rpc?.ok === true && rpc?.from === "extension", JSON.stringify(rpc));

  console.log("[9] 全局急停与解除");
  const stop = await desktop.request("emergency.stop", { reason: "debug 脚本验证" });
  check("急停返回中止统计", typeof stop.aborted === "number" && typeof stop.rejected === "number");
  const emergencyEvent = await desktop.waitForEvent((event) => event.type === "emergency_state_changed" && event.triggered === true);
  check("收到 emergency_state_changed 推送", emergencyEvent.triggered === true);
  const duringEmergency = await desktop.request("tool.call", { tool: "fs_read_text", args: { path: target } }).catch((error) => error);
  check("急停期间工具调用被拒", duringEmergency?.code === "EMERGENCY_STOP", String(duringEmergency?.code));
  await desktop.request("emergency.reset");
  const afterReset = await desktop.request("tool.call", { tool: "fs_read_text", args: { path: target } });
  check("解除急停后恢复可用", afterReset.result.data.content === "new");

  desktop.close();
  extension.close();
} finally {
  await gateway.stop();
  const exists = await stat(runtimeFile).then(() => true, () => false);
  check("退出后清理 runtime.json", exists === false);
  await rm(base, { recursive: true, force: true });
}

if (failures.length > 0) {
  console.log(`\n调试失败 ${failures.length} 项：\n${failures.map((item) => `  - ${item}`).join("\n")}`);
  process.exit(1);
}
console.log("\n网关调试脚本全部通过");
