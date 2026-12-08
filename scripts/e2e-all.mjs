import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const isWindows = process.platform === "win32";
const pnpmBin = isWindows ? "pnpm.cmd" : "pnpm";

function run(label, command, args, timeoutMs) {
  return new Promise((resolve) => {
    console.log("");
    console.log(`──────── ${label} ────────`);
    console.log(`$ ${command} ${args.join(" ")}`);
    const child = spawn(command, args, {
      cwd: rootDir,
      stdio: "inherit",
      shell: isWindows,
    });
    const timer = setTimeout(() => {
      console.log(`[超时] ${label} 超过 ${Math.round(timeoutMs / 1000)}s，强制终止`);
      child.kill("SIGKILL");
    }, timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ ok: false, detail: error.message });
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, detail: `退出码 ${code}` });
    });
  });
}

const suites = [
  {
    label: "构建全部工作区（pnpm -r build）",
    command: pnpmBin,
    args: ["-r", "build"],
    timeoutMs: 10 * 60_000,
  },
  {
    label: "批量报表汇总：12 份 CSV → 串联汇总 → Excel（Compact 省流）",
    command: process.execPath,
    args: ["apps/daemon/scripts/e2e-office.mjs"],
    timeoutMs: 6 * 60_000,
  },
  {
    label: "安全红线压测：只看/白名单/高危审批/急停子进程清理",
    command: process.execPath,
    args: ["apps/daemon/scripts/e2e-safety.mjs"],
    timeoutMs: 6 * 60_000,
  },
  {
    label: "跨网页协同：AI 格子填表 / 上传白名单文件 / 敏感页强制审批",
    command: process.execPath,
    args: ["apps/extension/scripts/e2e-web.mjs"],
    timeoutMs: 12 * 60_000,
  },
  {
    label: "Windows 桌面 UIA 协同：无鼠标下发 / 发送红线 / 真鼠标倒计时 / 急停",
    command: process.execPath,
    args: ["apps/daemon/scripts/e2e-desktop.mjs"],
    timeoutMs: 12 * 60_000,
  },
];

const results = [];
let failed = false;

for (const suite of suites) {
  if (failed) {
    results.push({ label: suite.label, ok: false, detail: "前序失败，已跳过" });
    continue;
  }
  const outcome = await run(suite.label, suite.command, suite.args, suite.timeoutMs);
  results.push({ label: suite.label, ok: outcome.ok, detail: outcome.detail });
  if (!outcome.ok) {
    failed = true;
  }
}

console.log("");
console.log("════════ e2e:all 汇总 ════════");
for (const item of results) {
  console.log(`${item.ok ? "✓" : "✗"} ${item.label}（${item.detail}）`);
}
const passed = results.filter((item) => item.ok).length;
console.log(`\n共 ${results.length} 个环节，通过 ${passed} 个`);
process.exit(failed ? 1 : 0);
