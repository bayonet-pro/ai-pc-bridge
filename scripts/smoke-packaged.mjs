import { execFile, spawn } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(label, probe, timeoutMs = 40_000, intervalMs = 250) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await probe();
    if (value !== null && value !== undefined && value !== false) {
      return value;
    }
    await sleep(intervalMs);
  }
  throw new Error(`等待超时：${label}`);
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function listSidecarProcesses() {
  const script =
    "@(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -like 'uia_bridge*' } | ForEach-Object { $_.Id }) -join ','";
  const result = await execFileAsync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    { windowsHide: true },
  );
  return new Set(
    result.stdout
      .trim()
      .split(",")
      .map((value) => Number.parseInt(value, 10))
      .filter((value) => Number.isInteger(value) && value > 0),
  );
}

const releaseRoot = path.join(rootDir, "release");
const outDirs = existsSync(releaseRoot)
  ? readdirSync(releaseRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name.startsWith("out-"))
      .map((entry) => entry.name)
  : [];
const exeCandidates = ["", "build", "bundle", "dist", ...outDirs].map((dir) =>
  path.join(releaseRoot, dir, "win-unpacked", "AI PC Bridge.exe"),
);
const freshest = exeCandidates
  .filter((candidate) => existsSync(candidate))
  .sort((left, right) => statSync(right).mtimeMs - statSync(left).mtimeMs);
const exePath = process.argv[2] ?? freshest[0] ?? exeCandidates[0];
if (!existsSync(exePath)) {
  console.error(`找不到打包产物：${exePath}\n请先运行 pnpm package:win`);
  process.exit(1);
}

const base = await mkdtemp(path.join(tmpdir(), "ai-pc-bridge-smoke-"));
const userDataDir = path.join(base, "user-data");
const workDir = path.join(base, "work");
const configFile = path.join(base, "desktop-config.json");
const runtimeFile = path.join(base, "runtime.json");
await mkdir(workDir, { recursive: true });
await mkdir(userDataDir, { recursive: true });
await writeFile(
  configFile,
  `${JSON.stringify({ mode: "assist", whitelist: [workDir], emergencyAccelerator: "" }, null, 2)}\n`,
  "utf8",
);

// 用户可能正开着旧实例（它的侧车也在跑），残留检查只统计本次 smoke 派生出来的侧车
const baselineSidecars = await listSidecarProcesses();

const logs = [];
const child = spawn(exePath, [`--user-data-dir=${userDataDir}`], {
  env: {
    ...process.env,
    AI_PC_BRIDGE_DESKTOP_CONFIG: configFile,
    AI_PC_BRIDGE_RUNTIME_FILE: runtimeFile,
    AI_PC_BRIDGE_SMOKE_EXIT_MS: "12000",
  },
  stdio: ["ignore", "pipe", "pipe"],
  windowsHide: true,
});

child.stdout.on("data", (chunk) => {
  for (const line of chunk.toString("utf8").split(/\r?\n/)) {
    if (line.trim() !== "") {
      logs.push(line);
      console.log(`  [app] ${line}`);
    }
  }
});
child.stderr.on("data", (chunk) => {
  for (const line of chunk.toString("utf8").split(/\r?\n/)) {
    if (line.trim() !== "") {
      logs.push(line);
      console.log(`  [app:err] ${line}`);
    }
  }
});
const exited = new Promise((resolve) => {
  child.on("exit", (code) => resolve(code));
});

let runtime = null;

try {
  console.log(`启动打包产物：${exePath}`);
  runtime = await waitFor(
    "runtime.json 生成",
    async () => {
      try {
        const parsed = JSON.parse(await readFile(runtimeFile, "utf8"));
        return typeof parsed.port === "number" && typeof parsed.token === "string" ? parsed : null;
      } catch {
        return null;
      }
    },
    40_000,
  );
  check("托盘进程拉起本地网关（runtime.json 已生成）", true);
  check("runtime.json 由本进程派生的 daemon 写入", isAlive(runtime.pid));

  const healthResponse = await fetch(`http://127.0.0.1:${runtime.port}/health?token=${runtime.token}`);
  const health = await healthResponse.json().catch(() => null);
  check("HTTP /health 鉴权通过并返回 200", healthResponse.ok, `HTTP ${healthResponse.status}`);
  check("健康检查返回网关 pid 与版本", health?.ok === true && health?.pid === runtime.pid && typeof health?.version === "string", JSON.stringify(health));

  const toolResponse = await fetch(`http://127.0.0.1:${runtime.port}/tools?token=${runtime.token}`);
  const tools = await toolResponse.json().catch(() => null);
  check("网关工具清单可用（含 office_write_excel）", Array.isArray(tools?.tools) && tools.tools.some((tool) => tool.name === "office_write_excel"));

  const bypassRoundTrip = await (async () => {
    const on = await fetch(`http://127.0.0.1:${runtime.port}/approval-bypass?token=${runtime.token}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: true }),
    }).catch(() => null);
    const state = await fetch(`http://127.0.0.1:${runtime.port}/state?token=${runtime.token}`)
      .then((response) => response.json())
      .catch(() => null);
    const ok = on !== null && on.ok && state?.highRiskBypass === true;
    await fetch(`http://127.0.0.1:${runtime.port}/approval-bypass?token=${runtime.token}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    }).catch(() => null);
    return ok;
  })();
  check("高危自动通过开关可开启并反映在 /state", bypassRoundTrip);

  check(
    "控制台日志显示网关启动",
    logs.some((line) => line.includes("网关已启动")),
    logs.slice(-5).join(" | "),
  );

  const exitCode = await Promise.race([
    exited,
    waitFor("自动优雅退出", async () => false, 45_000).catch(() => "timeout"),
  ]);
  check("smoke 计时结束后进程自行退出", exitCode !== "timeout", `code=${exitCode}`);
  check("退出码为 0", exitCode === 0, `code=${exitCode}`);

  check("退出后 runtime.json 已清理", !existsSync(runtimeFile));
  check("daemon 子进程已退出", !isAlive(runtime.pid), `pid=${runtime.pid}`);
  let leftovers = 0;
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const current = await listSidecarProcesses();
    leftovers = [...current].filter((pid) => !baselineSidecars.has(pid)).length;
    if (leftovers === 0) {
      break;
    }
    await sleep(250);
  }
  check("无 uia_bridge 残留进程", leftovers === 0, `残留 ${leftovers} 个`);
} catch (error) {
  failures.push(`冒烟异常：${error instanceof Error ? error.message : String(error)}`);
  console.error(error);
} finally {
  if (child.exitCode === null) {
    child.kill();
  }
  if (runtime !== null && isAlive(runtime.pid)) {
    try {
      process.kill(runtime.pid);
    } catch {
      // 忽略
    }
  }
  await rm(base, { recursive: true, force: true }).catch(() => {});
  console.log("");
  console.log(`=== smoke:win 结果：${Math.max(0, checks - failures.length)}/${checks} 通过 ===`);
  if (failures.length > 0) {
    for (const failure of failures) {
      console.log(` - ${failure}`);
    }
    process.exit(1);
  }
  process.exit(0);
}
