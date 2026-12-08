import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { WebSocket } from "ws";

const runtimeFile =
  process.env.AI_PC_BRIDGE_RUNTIME_FILE ??
  path.join(homedir(), ".ai-pc-bridge", "runtime.json");
const SIMULATED_COMMAND = "echo Remove-Item -Recurse";

const runtime = JSON.parse(await readFile(runtimeFile, "utf8"));
console.log(`[simulate] 连接网关 127.0.0.1:${runtime.port}（pid ${runtime.pid}）`);

const socket = new WebSocket(`ws://127.0.0.1:${runtime.port}/`, {
  headers: { authorization: `Bearer ${runtime.token}` },
});

const pending = new Map();
let seq = 0;

const request = (method, params) =>
  new Promise((resolve, reject) => {
    seq += 1;
    const id = `sim-${seq}`;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, type: "request", method, params }));
  });

socket.on("message", (raw) => {
  const frame = JSON.parse(String(raw));
  if (frame.type === "event") {
    if (frame.event.type === "approval_pending") {
      console.log(`[simulate] 已触发审批：${frame.event.approval.summary}`);
      console.log("[simulate] 请在屏幕右下角的置顶弹窗中做出选择…");
    }
    if (frame.event.type === "approval_resolved") {
      console.log(`[simulate] 审批结果：${frame.event.decision}（${frame.event.decidedBy}）`);
    }
    return;
  }
  if (frame.type === "response") {
    const entry = pending.get(frame.id);
    if (!entry) {
      return;
    }
    pending.delete(frame.id);
    if (frame.ok) {
      entry.resolve(frame.result);
    } else {
      const error = new Error(frame.error?.message ?? "调用失败");
      error.code = frame.error?.code;
      entry.reject(error);
    }
  }
});

await new Promise((resolve, reject) => {
  socket.on("open", resolve);
  socket.on("error", reject);
});
socket.send(JSON.stringify({ type: "hello", role: "desktop", name: "simulate-script" }));

const state = await request("state.get");
if (state.whitelist.length === 0) {
  console.error("[simulate] 网关没有白名单目录，请先在主面板添加授权目录");
  socket.close();
  process.exit(1);
}
if (state.mode === "readonly") {
  console.log("[simulate] 当前为「只看」档，先切换到「帮我干活」以便触发审批");
  await request("permission.set", { mode: "assist" });
}

console.log(`[simulate] 发起模拟高危命令：${SIMULATED_COMMAND}`);
try {
  const result = await request("tool.call", {
    tool: "shell_run",
    args: { command: SIMULATED_COMMAND, cwd: state.whitelist[0] },
  });
  console.log(`[simulate] 工具执行完成：${result.result.summary}`);
} catch (error) {
  console.log(`[simulate] 工具未执行：${error.code ?? ""} ${error.message}`);
} finally {
  socket.close();
}
