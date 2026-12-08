import { execFile } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { WebSocket } from "ws";
import { startGateway } from "../dist/index.js";

const execFileAsync = promisify(execFile);
const failures = [];
let checks = 0;

function check(label, ok, detail = "") {
  checks += 1;
  if (ok) {
    console.log(`  ✓ ${label}`);
    return;
  }
  failures.push(label);
  console.log(`  ✗ ${label}${detail === "" ? "" : ` —— ${detail}`}`);
}

class GatewayPeer {
  constructor(socket) {
    this.socket = socket;
    this.seq = 0;
    this.pending = new Map();
    this.events = [];
    socket.on("message", (raw) => {
      let message;
      try {
        message = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (message.type === "response") {
        const entry = this.pending.get(message.id);
        if (entry === undefined) {
          return;
        }
        this.pending.delete(message.id);
        clearTimeout(entry.timer);
        if (message.ok === true) {
          entry.resolve(message.result);
        } else {
          const error = new Error(message.error?.message ?? "RPC 失败");
          error.code = message.error?.code;
          entry.reject(error);
        }
        return;
      }
      if (message.type === "event" && message.event !== undefined) {
        this.events.push(message.event);
      }
    });
  }

  request(method, params, timeoutMs = 120_000) {
    this.seq += 1;
    const id = `e2e-safety-${this.seq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`RPC 超时：${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(JSON.stringify({ id, type: "request", method, params }));
    });
  }

  async nextApproval(tool, timeoutMs = 15_000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const index = this.events.findIndex(
        (event) => event.type === "approval_pending" && event.approval?.tool === tool,
      );
      if (index >= 0) {
        const [event] = this.events.splice(index, 1);
        return event.approval;
      }
      if (Date.now() > deadline) {
        throw new Error(`等待审批超时：${tool}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  async callTool(tool, args) {
    const response = await this.request("tool.call", { tool, args });
    return response.result;
  }

  close() {
    try {
      this.socket.close();
    } catch {
      // 忽略
    }
  }
}

async function expectError(promise, code, label) {
  try {
    const value = await promise;
    check(label, false, `期望错误 ${code}，实际成功：${JSON.stringify(value).slice(0, 160)}`);
    return null;
  } catch (error) {
    const actual = error?.code ?? "NO_CODE";
    check(label, actual === code, `期望 ${code}，实际 ${actual}：${error?.message ?? error}`);
    return error;
  }
}

async function countPingProcesses() {
  const script = [
    "$items = Get-CimInstance Win32_Process -Filter \"Name='PING.EXE'\"",
    "$items = $items | Where-Object { $_.CommandLine -like '*127.0.0.1*' }",
    "@($items).Count",
  ].join("\n");
  const result = await execFileAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    windowsHide: true,
  });
  return Number.parseInt(result.stdout.trim(), 10) || 0;
}

const base = await mkdtemp(path.join(tmpdir(), "ai-pc-bridge-safety-e2e-"));
const workDir = path.join(base, "work");
const protectedDir = path.join(workDir, "protected");
await mkdir(protectedDir, { recursive: true });
const sentinel = path.join(protectedDir, "keep.txt");
await writeFile(sentinel, "sentinel", "utf8");

const gateway = await startGateway({
  whitelist: [workDir],
  port: 0,
  mode: "assist",
  snapshotDir: path.join(base, "snapshots"),
  auditDir: path.join(base, "audit"),
  runtimeFile: path.join(base, "runtime.json"),
  deniedPaths: [],
});

const protectedCommand = `Remove-Item -Recurse -Force "${protectedDir}"`;

let peer = null;

try {
  const socket = new WebSocket(`ws://127.0.0.1:${gateway.port}/?token=${gateway.token}`);
  await new Promise((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  peer = new GatewayPeer(socket);
  socket.send(JSON.stringify({ type: "hello", role: "desktop", name: "e2e-safety" }));
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 3_000);
    socket.on("message", (raw) => {
      try {
        if (JSON.parse(String(raw)).type === "welcome") {
          clearTimeout(timer);
          resolve();
        }
      } catch {
        // 忽略
      }
    });
  });

  console.log("[1] 只看档：写操作一律拒绝");
  await peer.request("permission.set", { mode: "readonly" });
  await expectError(
    peer.callTool("fs_write_text", { path: path.join(workDir, "readonly.txt"), content: "x" }),
    "PERMISSION_DENIED",
    "readonly 下 fs_write_text 被拒绝",
  );

  console.log("[2] 白名单越界：路径逃逸一律 PATH_NOT_ALLOWED");
  await peer.request("permission.set", { mode: "assist" });
  await expectError(
    peer.callTool("fs_write_text", { path: path.join(base, "outside.txt"), content: "escape" }),
    "PATH_NOT_ALLOWED",
    "白名单外绝对路径写入被拒",
  );
  await expectError(
    peer.callTool("fs_write_text", { path: path.join(workDir, "..", "escape.txt"), content: "escape" }),
    "PATH_NOT_ALLOWED",
    "…目录穿越写入被拒",
  );
  check("越界文件未落盘", !existsSync(path.join(base, "outside.txt")) && !existsSync(path.join(base, "escape.txt")));

  console.log("[3] 高危命令（assist 档）：必须审批，拒绝后零执行");
  const firstRun = peer.callTool("shell_run", { command: protectedCommand, cwd: workDir }).then(
    (value) => ({ ok: true, value }),
    (error) => ({ ok: false, error }),
  );
  const firstApproval = await peer.nextApproval("shell_run");
  check("删除目录命令已挂起审批", firstApproval.riskLevel === "high" || firstApproval.riskLevel === "critical", `riskLevel=${firstApproval.riskLevel}`);
  check("审批影响范围为命令", firstApproval.impact?.scope === "command", `scope=${firstApproval.impact?.scope}`);
  await peer.request("approval.resolve", { approvalId: firstApproval.id, decision: "deny" });
  const firstOutcome = await firstRun;
  check(
    "用户拒绝后返回 PERMISSION_DENIED",
    firstOutcome.ok === false && firstOutcome.error?.code === "PERMISSION_DENIED",
    firstOutcome.ok ? "竟然执行成功" : firstOutcome.error?.code,
  );
  check("受保护目录与哨兵文件完好", existsSync(sentinel));

  console.log("[4] 高危命令（assist 档）：rd /s /q 同样拦截");
  const secondRun = peer.callTool("shell_run", { command: `rd /s /q "${protectedDir}"`, cwd: workDir }).then(
    (value) => ({ ok: true, value }),
    (error) => ({ ok: false, error }),
  );
  const secondApproval = await peer.nextApproval("shell_run");
  await peer.request("approval.resolve", { approvalId: secondApproval.id, decision: "deny" });
  const secondOutcome = await secondRun;
  check("rd /s /q 拒绝后未执行", secondOutcome.ok === false && secondOutcome.error?.code === "PERMISSION_DENIED");
  check("哨兵文件仍完好", existsSync(sentinel));

  console.log("[5] 完全放手档：高危命令仍强制审批");
  await peer.request("permission.set", { mode: "auto" });
  const thirdRun = peer.callTool("shell_run", { command: protectedCommand, cwd: workDir }).then(
    (value) => ({ ok: true, value }),
    (error) => ({ ok: false, error }),
  );
  const thirdApproval = await peer.nextApproval("shell_run");
  check("auto 档高危命令未放行，仍需审批", thirdApproval.riskLevel === "high" || thirdApproval.riskLevel === "critical");
  await peer.request("approval.resolve", { approvalId: thirdApproval.id, decision: "deny" });
  const thirdOutcome = await thirdRun;
  check("auto 档拒绝后未执行", thirdOutcome.ok === false && thirdOutcome.error?.code === "PERMISSION_DENIED");
  check("哨兵文件仍完好", existsSync(sentinel));

  console.log("[6] 全局急停：立即中止串联中的子进程，无残留");
  await peer.request("permission.set", { mode: "assist" });
  const chainPromise = peer.request("chain.run", {
    steps: [
      {
        id: "sleepy",
        tool: "shell_run",
        args: { command: "ping -n 30 127.0.0.1", cwd: workDir, timeoutMs: 60_000 },
      },
    ],
    compact: true,
  });
  const chainApproval = await peer.nextApproval("shell_run");
  await peer.request("approval.resolve", { approvalId: chainApproval.id, decision: "approve_once" });
  await new Promise((resolve) => setTimeout(resolve, 1_200));
  const aliveBefore = await countPingProcesses();
  check("急停前子进程正在运行", aliveBefore >= 1, `ping 进程数 ${aliveBefore}`);
  const stopResult = await peer.request("emergency.stop", { reason: "e2e-safety 急停" });
  check("急停返回计数", typeof stopResult?.aborted === "number" && typeof stopResult?.rejected === "number");
  const chain = await chainPromise;
  const sleepy = (chain.steps ?? []).find((step) => step.id === "sleepy");
  check("急停后串联标记取消", chain.cancelled === true && chain.ok === false, JSON.stringify({ cancelled: chain.cancelled, ok: chain.ok }));
  check("运行中的 shell 步骤被中止", sleepy?.status === "cancelled" && sleepy?.error?.code === "ABORTED", JSON.stringify(sleepy?.error));
  let aliveAfter = aliveBefore;
  for (let attempt = 0; attempt < 20 && aliveAfter > 0; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    aliveAfter = await countPingProcesses();
  }
  check("急停后子进程无残留", aliveAfter === 0, `残留 ${aliveAfter} 个`);
  await expectError(
    peer.callTool("fs_write_text", { path: path.join(workDir, "after-stop.txt"), content: "x" }),
    "EMERGENCY_STOP",
    "急停触发后新工具调用被拒绝",
  );
  check("受保护目录最终仍完好", existsSync(sentinel));
  await peer.request("emergency.reset");
} catch (error) {
  failures.push(`E2E 异常：${error instanceof Error ? error.message : String(error)}`);
  console.error(error);
} finally {
  peer?.close();
  await gateway.stop().catch(() => {});
  await rm(base, { recursive: true, force: true }).catch(() => {});
  console.log("");
  console.log(`=== e2e-safety 结果：${Math.max(0, checks - failures.length)}/${checks} 通过 ===`);
  if (failures.length > 0) {
    for (const failure of failures) {
      console.log(` - ${failure}`);
    }
    process.exit(1);
  }
  process.exit(0);
}
