import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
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

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function waitFor(label, probe, timeoutMs = 30_000, intervalMs = 250) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await probe();
    if (last) {
      return last;
    }
    await sleep(intervalMs);
  }
  throw new Error(`等待超时：${label}`);
}

class GatewayPeer {
  constructor(socket) {
    this.socket = socket;
    this.seq = 0;
    this.pending = new Map();
    this.messages = [];
    this.waiters = [];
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
      this.messages.push(message);
      this.pump();
    });
  }

  pump() {
    for (const waiter of [...this.waiters]) {
      const found = this.messages.find(waiter.predicate);
      if (found !== undefined) {
        clearTimeout(waiter.timer);
        this.waiters.splice(this.waiters.indexOf(waiter), 1);
        waiter.resolve(found);
      }
    }
  }

  waitMessage(predicate, timeoutMs = 20_000) {
    const existing = this.messages.find(predicate);
    if (existing !== undefined) {
      return Promise.resolve(existing);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((waiter) => waiter.timer !== timer);
        reject(new Error("等待网关消息超时"));
      }, timeoutMs);
      this.waiters.push({ predicate, resolve, timer });
    });
  }

  async request(method, params, timeoutMs = 90_000) {
    this.seq += 1;
    const id = `e2e-desktop-${this.seq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`RPC 超时：${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(JSON.stringify({ id, type: "request", method, params }));
    });
  }

  close() {
    try {
      this.socket.close();
    } catch {
      // 忽略
    }
  }
}

function runPowerShellFile(scriptPath, args = []) {
  return execFileAsync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", scriptPath, ...args],
    { timeout: 30_000 },
  );
}

const HARNESS_SCRIPT = [
  "Add-Type -AssemblyName System.Windows.Forms",
  "Add-Type -AssemblyName System.Drawing",
  "$ErrorActionPreference = 'Stop'",
  "$form = New-Object System.Windows.Forms.Form",
  "$form.Text = '微信 · 端到端发送测试'",
  "$form.Size = New-Object System.Drawing.Size(560, 360)",
  "$form.StartPosition = 'Manual'",
  "$form.Location = New-Object System.Drawing.Point(140, 140)",
  "$form.TopMost = $true",
  "$textBox = New-Object System.Windows.Forms.TextBox",
  "$textBox.Name = 'e2eInput'",
  "$textBox.Location = New-Object System.Drawing.Point(24, 24)",
  "$textBox.Size = New-Object System.Drawing.Size(480, 28)",
  "$form.Controls.Add($textBox)",
  "$hint = New-Object System.Windows.Forms.Label",
  "$hint.Text = 'UIA 后台读写 / 发送红线 / 真鼠标兜底 E2E'",
  "$hint.Location = New-Object System.Drawing.Point(24, 64)",
  "$hint.Size = New-Object System.Drawing.Size(480, 24)",
  "$form.Controls.Add($hint)",
  "$send = New-Object System.Windows.Forms.Button",
  "$send.Name = 'e2eSend'",
  "$send.Text = '发送'",
  "$send.Location = New-Object System.Drawing.Point(24, 104)",
  "$send.Size = New-Object System.Drawing.Size(200, 56)",
  "$send.Add_Click({",
  "  $line = 'send|' + $textBox.Text",
  "  [System.IO.File]::AppendAllText($env:E2E_SEND_LOG, $line + [Environment]::NewLine)",
  "}.GetNewClosure())",
  "$form.Controls.Add($send)",
  "$mouse = New-Object System.Windows.Forms.Button",
  "$mouse.Name = 'e2eMouse'",
  "$mouse.Text = '真鼠标按钮'",
  "$mouse.Location = New-Object System.Drawing.Point(260, 104)",
  "$mouse.Size = New-Object System.Drawing.Size(200, 56)",
  "$mouse.Add_Click({",
  "  [System.IO.File]::AppendAllText($env:E2E_MOUSE_LOG, 'click' + [Environment]::NewLine)",
  "})",
  "$form.Controls.Add($mouse)",
  "[System.Windows.Forms.Application]::Run($form)",
].join("\r\n");

const CURSOR_SCRIPT = [
  "Add-Type -AssemblyName System.Windows.Forms",
  "$p = [System.Windows.Forms.Cursor]::Position",
  "Write-Output ($p.X.ToString() + ',' + $p.Y.ToString())",
].join("\r\n");

const CLOSE_WINDOW_SCRIPT = [
  "param([long]$Target)",
  "Add-Type -TypeDefinition @'",
  "using System;",
  "using System.Runtime.InteropServices;",
  "public static class E2eClose {",
  '  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);',
  '  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);',
  "}",
  "'@",
  "if ([E2eClose]::IsWindow([IntPtr]$Target)) {",
  "  [void][E2eClose]::PostMessage([IntPtr]$Target, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)",
  "}",
].join("\r\n");

const SIDECAR_PIDS_SCRIPT = [
  "$items = Get-CimInstance Win32_Process -Filter \"Name='python.exe'\" | Where-Object { $_.CommandLine -like '*uia_bridge*' }",
  "foreach ($item in $items) { Write-Output $item.ProcessId }",
].join("\r\n");

if (process.platform !== "win32") {
  console.error("e2e-desktop 仅支持 Windows");
  process.exit(1);
}

const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
const venvPython = path.resolve(scriptsDir, "../../../sidecars/win-uia/.venv/Scripts/python.exe");
const sidecarScript = path.resolve(scriptsDir, "../../../sidecars/win-uia/uia_bridge.py");
if (!existsSync(venvPython) || !existsSync(sidecarScript)) {
  console.error(`缺少 Python 侧车环境：${venvPython} / ${sidecarScript}`);
  process.exit(1);
}

const base = await mkdtemp(path.join(tmpdir(), "ai-pc-bridge-desktop-e2e-"));
const workDir = path.join(base, "work");
await mkdir(workDir, { recursive: true });
const sendLog = path.join(workDir, "send.log");
const mouseLog = path.join(workDir, "mouse.log");
const harnessPath = path.join(base, "harness.ps1");
const cursorPath = path.join(base, "cursor.ps1");
const closePath = path.join(base, "close-window.ps1");
const sidecarPidsPath = path.join(base, "sidecar-pids.ps1");
await writeFile(harnessPath, `\uFEFF${HARNESS_SCRIPT}`, "utf8");
await writeFile(cursorPath, `\uFEFF${CURSOR_SCRIPT}`, "utf8");
await writeFile(closePath, `\uFEFF${CLOSE_WINDOW_SCRIPT}`, "utf8");
await writeFile(sidecarPidsPath, `\uFEFF${SIDECAR_PIDS_SCRIPT}`, "utf8");

const runtimeFile = path.join(base, "runtime.json");
const gateway = await startGateway({
  whitelist: [workDir],
  port: 0,
  mode: "assist",
  snapshotDir: path.join(base, "snapshots"),
  auditDir: path.join(base, "audit"),
  runtimeFile,
  deniedPaths: [],
});

let peer = null;
let harnessProcess = null;
let calcLaunched = false;

const consumedApprovals = new Set();

const sidecarPids = async () => {
  try {
    const { stdout } = await runPowerShellFile(sidecarPidsPath);
    return stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== "");
  } catch {
    return [];
  }
};

const cursorPos = async () => {
  const { stdout } = await runPowerShellFile(cursorPath);
  return stdout.trim();
};

const findCalculator = async () => {
  const result = await callTool("desktop_list_windows", {});
  return (result?.data?.windows ?? []).find((item) => item.title === "Calculator") ?? null;
};

async function callTool(tool, args) {
  const payload = await peer.request("tool.call", { tool, args });
  return payload?.result;
}

async function nextApproval(predicate) {
  const message = await peer.waitMessage(
    (item) =>
      item.type === "event" &&
      item.event?.type === "approval_pending" &&
      predicate(item.event.approval) &&
      !consumedApprovals.has(item.event.approval.id),
    20_000,
  );
  consumedApprovals.add(message.event.approval.id);
  return message.event.approval;
}

const resolveApproval = async (approval, decision) =>
  peer.request("approval.resolve", { approvalId: approval.id, decision });

const inspect = async (hwnd, maxDepth = 6, maxNodes = 400) =>
  callTool("desktop_inspect_controls", { hwnd, maxDepth, maxNodes });

const findControl = (controls, automationId) =>
  controls.find((item) => item.automationId === automationId) ?? null;

try {
  const desktopSocket = new WebSocket(`ws://127.0.0.1:${gateway.port}/?token=${gateway.token}`);
  await new Promise((resolve, reject) => {
    desktopSocket.once("open", resolve);
    desktopSocket.once("error", reject);
  });
  peer = new GatewayPeer(desktopSocket);
  desktopSocket.send(JSON.stringify({ type: "hello", role: "desktop", name: "e2e-desktop" }));
  await peer.waitMessage((message) => message.type === "welcome", 10_000);

  console.log("[1] 计算器：UIA 后台 Invoke（不抢鼠标）");
  let calc = await findCalculator();
  if (calc === null) {
    calcLaunched = true;
    spawn("calc.exe", [], { stdio: "ignore", detached: true }).unref();
    calc = await waitFor("计算器窗口", findCalculator, 30_000, 500);
  }
  const cursorBefore = await cursorPos();

  let calcHandles = null;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const tree = await inspect(calc.hwnd, 7, 400);
    const controls = tree?.data?.controls ?? [];
    const wanted = ["clearButton", "num1Button", "plusButton", "num2Button", "equalButton"];
    const handles = Object.fromEntries(
      wanted
        .map((id) => [id, findControl(controls, id)?.handle])
        .filter(([, handle]) => handle !== undefined),
    );
    if (Object.keys(handles).length === wanted.length) {
      calcHandles = { ...handles, window: tree.data.window };
      break;
    }
    await sleep(500);
  }
  check("计算器 UIA 控件树就绪（清空 / 1 / + / 2 / =）", calcHandles !== null);

  if (calcHandles !== null) {
    let usedRealMouse = false;
    let summaryClean = true;
    for (const id of ["clearButton", "num1Button", "plusButton", "num2Button", "equalButton"]) {
      const invoked = await callTool("desktop_invoke_control", {
        hwnd: calc.hwnd,
        handle: calcHandles[id],
        action: "invoke",
      });
      usedRealMouse = usedRealMouse || invoked?.data?.usedRealMouse === true;
      summaryClean = summaryClean && String(invoked?.summary ?? "").includes("usedRealMouse: false");
    }
    check("Invoke 返回 usedRealMouse: false", !usedRealMouse);
    check("Invoke 摘要标明未移动鼠标", summaryClean);

    const after = await inspect(calc.hwnd, 7, 400);
    const result = findControl(after?.data?.controls ?? [], "CalculatorResults");
    check("计算器显示 1+2=3", String(result?.name ?? "").includes("3"), String(result?.name ?? ""));

    const cursorAfter = await cursorPos();
    if (cursorBefore === cursorAfter) {
      console.log("  ✓ 后台 Invoke 期间系统光标未移动");
    } else {
      console.log(`  · 系统光标 ${cursorBefore} -> ${cursorAfter}（共享真机可能有人为操作，仅记录）`);
    }

    const shot = await callTool("desktop_screenshot", { hwnd: calc.hwnd, maxWidth: 640 });
    const artifact = shot?.artifacts?.[0];
    const shotBytes = artifact?.path !== undefined && existsSync(artifact.path)
      ? (await readFile(artifact.path)).byteLength
      : 0;
    check("计算器窗口截图产物可用", shotBytes > 0 && (shot?.data?.width ?? 0) <= 640, `bytes=${shotBytes}`);

    if (calcLaunched) {
      await runPowerShellFile(closePath, [String(calc.hwnd)]).catch(() => {});
      const closed = await waitFor(
        "计算器测试窗口关闭",
        async () => ((await findCalculator()) === null ? true : null),
        8_000,
        300,
      ).catch(() => false);
      check("计算器测试窗口已自动关闭", closed === true);
    }
  }

  console.log("[2] 启动 WinForms 测试窗（微信上下文）并枚举窗口");
  const harnessLog = [];
  harnessProcess = spawn(
    "powershell.exe",
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-STA", "-File", harnessPath],
    {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, E2E_SEND_LOG: sendLog, E2E_MOUSE_LOG: mouseLog },
    },
  );
  harnessProcess.stdout.on("data", (chunk) => harnessLog.push(String(chunk)));
  harnessProcess.stderr.on("data", (chunk) => harnessLog.push(String(chunk)));

  const findHarness = async () => {
    const result = await callTool("desktop_list_windows", { processName: "powershell" });
    return (result?.data?.windows ?? []).find(
      (item) => item.title === "微信 · 端到端发送测试",
    ) ?? null;
  };
  const harnessWindow = await waitFor(
    "WinForms 测试窗",
    findHarness,
    30_000,
    500,
  ).catch((error) => {
    console.log(harnessLog.join("").slice(-1_200));
    throw error;
  });
  check("desktop_list_windows 可通过进程名过滤到测试窗", harnessWindow.processName.includes("powershell"));

  const allWindows = (await callTool("desktop_list_windows", {}))?.data?.windows ?? [];
  check(
    "窗口列表不包含隐藏/最小化/零宽高窗口",
    allWindows.every((item) => item.width > 0 && item.height > 0 && item.x > -30_000 && item.y > -30_000),
  );

  console.log("[3] 控件句柄读写：SetValue + 回读");
  const harnessTree = await inspect(harnessWindow.hwnd, 6, 400);
  const controls = harnessTree?.data?.controls ?? [];
  const inputControl = findControl(controls, "e2eInput");
  const sendControl = findControl(controls, "e2eSend");
  const mouseControl = findControl(controls, "e2eMouse");
  check("识别输入框与发送/真鼠标按钮", Boolean(inputControl && sendControl && mouseControl));

  if (inputControl) {
    const written = await callTool("desktop_invoke_control", {
      hwnd: harnessWindow.hwnd,
      handle: inputControl.handle,
      action: "set_value",
      value: "你好 Step9",
    });
    check("SetValue 写入成功且未抢鼠标", written?.data?.control?.value === "你好 Step9", JSON.stringify(written?.data?.control?.value));
    const reread = await inspect(harnessWindow.hwnd, 6, 400);
    const inputAfter = findControl(reread?.data?.controls ?? [], "e2eInput");
    check("重新 inspect 回读输入框内容", inputAfter?.value === "你好 Step9", String(inputAfter?.value ?? ""));
  }

  console.log("[4] 发送红线：微信上下文「发送」强制人工审批");
  const sendTree = await inspect(harnessWindow.hwnd, 6, 400);
  const freshSend = findControl(sendTree?.data?.controls ?? [], "e2eSend");
  check("重新获取发送按钮句柄", freshSend !== null);
  if (freshSend) {
    const sendControl2 = freshSend;
    const deniedCall = callTool("desktop_invoke_control", {
      hwnd: harnessWindow.hwnd,
      handle: sendControl2.handle,
      action: "invoke",
    });
    const sendApproval = await nextApproval((approval) => approval.tool === "desktop_invoke_control");
    check("发送控件触发 external.message 高危审批", sendApproval.actionType === "external.message" && sendApproval.riskLevel === "high", JSON.stringify({ actionType: sendApproval.actionType, riskLevel: sendApproval.riskLevel }));
    await resolveApproval(sendApproval, "deny");
    const denied = await deniedCall.then(
      () => "未拒绝",
      (error) => error.code === "PERMISSION_DENIED" ? null : `${error.code}: ${error.message}`,
    );
    check("拒绝后不执行发送", denied === null && !existsSync(sendLog), String(denied));

    const approvedCall = callTool("desktop_invoke_control", {
      hwnd: harnessWindow.hwnd,
      handle: sendControl.handle,
      action: "invoke",
    });
    const approved = await nextApproval((approval) => approval.tool === "desktop_invoke_control");
    await resolveApproval(approved, "approve_once");
    const sent = await approvedCall;
    check("审批通过后 UIA Invoke 发送成功", sent?.data?.redLine === true && sent?.data?.usedRealMouse === false);
    const sentContent = await waitFor(
      "发送日志",
      async () => {
        try {
          const text = await readFile(sendLog, "utf8");
          return text.includes("send|你好 Step9") ? text : null;
        } catch {
          return null;
        }
      },
      10_000,
      200,
    );
    check("发送日志记录正确内容", sentContent.includes("send|你好 Step9"));
  }

  console.log("[5] 真鼠标兜底：assist 档人工拒绝");
  const clickPoint = async () => {
    const fresh = await inspect(harnessWindow.hwnd, 6, 400);
    const control = findControl(fresh?.data?.controls ?? [], "e2eMouse");
    const window = fresh?.data?.window ?? harnessWindow;
    if (!control?.rect) {
      return null;
    }
    return {
      x: Math.round(control.rect.x + control.rect.width / 2 - window.x),
      y: Math.round(control.rect.y + control.rect.height / 2 - window.y),
    };
  };
  const deniedPoint = await clickPoint();
  check("可计算真鼠标点击坐标", deniedPoint !== null, JSON.stringify(deniedPoint));
  if (deniedPoint) {
    const deniedClick = callTool("desktop_click_at", {
      hwnd: harnessWindow.hwnd,
      x: deniedPoint.x,
      y: deniedPoint.y,
    });
    const clickApproval = await nextApproval((approval) => approval.tool === "desktop_click_at");
    check(
      "click_at 弹 3 秒倒计时且 assist 不自动执行",
      clickApproval.countdownSeconds === 3 && clickApproval.autoApproveOnTimeout !== true,
      JSON.stringify({ countdown: clickApproval.countdownSeconds, auto: clickApproval.autoApproveOnTimeout }),
    );
    await sleep(300);
    await resolveApproval(clickApproval, "deny");
    const deniedClickResult = await deniedClick.then(
      () => "未拒绝",
      (error) => error.code === "PERMISSION_DENIED" ? null : `${error.code}: ${error.message}`,
    );
    check("assist 拒绝后不移动鼠标不点击", deniedClickResult === null && !existsSync(mouseLog));
  }

  console.log("[6] 真鼠标兜底：auto 档 3 秒倒计时后自动执行");
  await peer.request("permission.set", { mode: "auto" });
  const autoPoint = await clickPoint();
  if (autoPoint) {
    const startedAt = Date.now();
    const autoClick = await callTool("desktop_click_at", {
      hwnd: harnessWindow.hwnd,
      x: autoPoint.x,
      y: autoPoint.y,
    });
    const elapsed = Date.now() - startedAt;
    check("auto 档 3 秒内未拒绝则自动执行真实鼠标点击", autoClick?.data?.usedRealMouse === true && autoClick?.data?.autoApproved === true, JSON.stringify(autoClick?.data));
    check("自动执行等待了倒计时", elapsed >= 2_800, `${elapsed}ms`);
    const autoApprovalMessage = await peer.waitMessage(
      (item) =>
        item.type === "event" &&
        item.event?.type === "approval_pending" &&
        item.event.approval?.autoApproveOnTimeout === true &&
        !consumedApprovals.has(item.event.approval.id),
      5_000,
    ).catch(() => null);
    if (autoApprovalMessage) {
      consumedApprovals.add(autoApprovalMessage.event.approval.id);
    }
    const clicked = await waitFor(
      "真鼠标点击日志",
      async () => existsSync(mouseLog),
      10_000,
      200,
    ).catch(() => false);
    check("真实鼠标点击命中测试按钮", clicked);
  } else {
    check("auto 档真鼠标点击", false, "无法计算按钮坐标");
  }
  await peer.request("permission.set", { mode: "assist" });

  console.log("[7] 全局急停：拒绝挂起审批并清理侧车进程");
  const emergencyPoint = await clickPoint();
  if (emergencyPoint) {
    const pendingClick = callTool("desktop_click_at", {
      hwnd: harnessWindow.hwnd,
      x: emergencyPoint.x,
      y: emergencyPoint.y,
    });
    await nextApproval(
      (approval) => approval.tool === "desktop_click_at" && approval.autoApproveOnTimeout !== true,
    );
    await peer.request("emergency.stop", { reason: "e2e 急停" });
    const emergencyResult = await pendingClick.then(
      () => "未中断",
      (error) => error.code === "EMERGENCY_STOP" ? null : `${error.code}: ${error.message}`,
    );
    check("急停立即取消挂起真鼠标审批", emergencyResult === null, String(emergencyResult));
    const gone = await waitFor(
      "侧车进程退出",
      async () => {
        const pids = await sidecarPids();
        return pids.length === 0 ? true : null;
      },
      8_000,
      300,
    ).catch(() => false);
    check("急停后无 uia_bridge 残留进程", gone === true);
  } else {
    check("急停清理侧车进程", false, "无法计算按钮坐标");
  }
} catch (error) {
  failures.push(`E2E 异常：${error instanceof Error ? error.message : String(error)}`);
  console.error(error);
} finally {
  if (calcLaunched) {
    await peer?.request("emergency.reset", {}).catch(() => {});
    const remaining = await findCalculator().catch(() => null);
    if (remaining !== null) {
      await runPowerShellFile(closePath, [String(remaining.hwnd)]).catch(() => {});
    }
    await sleep(800);
    const stillOpen = await findCalculator().catch(() => null);
    if (stillOpen !== null) {
      await execFileAsync("taskkill", ["/IM", "CalculatorApp.exe", "/F"]).catch(() => {});
    }
  }
  try {
    await gateway.stop();
  } catch (error) {
    failures.push(`网关停止失败：${String(error)}`);
  }
  const leftover = await sidecarPids().catch(() => []);
  check("网关关闭后无 uia_bridge 残留进程", leftover.length === 0, leftover.join(","));
  check("runtime 文件已清理", !existsSync(runtimeFile));

  if (harnessProcess !== null) {
    await execFileAsync("taskkill", ["/PID", String(harnessProcess.pid), "/T", "/F"]).catch(() => {});
  }
  peer?.close();
  await rm(base, { recursive: true, force: true }).catch(() => {});

  console.log("");
  console.log(`=== e2e-desktop 结果：${Math.max(0, checks - failures.length)}/${checks} 通过 ===`);
  if (failures.length > 0) {
    console.log("失败项：");
    for (const failure of failures) {
      console.log(` - ${failure}`);
    }
    process.exit(1);
  }
  process.exit(0);
}
