import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { WebSocket } from "ws";
import { readRuntimeFile, startGateway } from "../../daemon/dist/index.js";
import { startMockServer } from "./mock-server.mjs";

const execFileAsync = promisify(execFile);
const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.resolve(scriptsDir, "..");
const workspaceRoot = path.resolve(packageRoot, "../..");
const distDir = path.join(packageRoot, "dist");
const daemonEntry = path.join(workspaceRoot, "apps/daemon/dist/index.js");
const chromePath =
  process.env.CHROME_PATH ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
const headless = process.env.E2E_HEADLESS !== "0";

const failures = [];

function check(label, ok, detail = "") {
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

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function httpJson(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(3_000) });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  return response.json();
}

class Cdp {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 1;
    this.pending = new Map();
    socket.on("message", (raw) => {
      let frame;
      try {
        frame = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (typeof frame.id !== "number") {
        return;
      }
      const entry = this.pending.get(frame.id);
      if (entry === undefined) {
        return;
      }
      this.pending.delete(frame.id);
      if (frame.error) {
        entry.reject(new Error(JSON.stringify(frame.error)));
      } else {
        entry.resolve(frame.result);
      }
    });
  }

  send(method, params = {}, sessionId) {
    const id = this.nextId;
    this.nextId += 1;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      const payload = { id, method, params };
      if (sessionId !== undefined) {
        payload.sessionId = sessionId;
      }
      this.socket.send(JSON.stringify(payload));
    });
  }

  close() {
    this.socket.close();
  }
}

async function evaluate(cdp, sessionId, expression) {
  const result = await cdp.send(
    "Runtime.evaluate",
    { expression, returnByValue: true, awaitPromise: true },
    sessionId,
  );
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.text ?? "页面脚本执行异常");
  }
  return result.result ? result.result.value : undefined;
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
    const id = `e2e-${this.seq}`;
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

async function stopChrome(child) {
  if (child.exitCode !== null) {
    return;
  }
  if (process.platform === "win32") {
    await execFileAsync("taskkill", ["/PID", String(child.pid), "/T", "/F"]).catch(() => {});
  } else {
    child.kill("SIGKILL");
  }
  await new Promise((resolve) => {
    child.once("exit", resolve);
    setTimeout(resolve, 5_000);
  });
}

if (!existsSync(daemonEntry)) {
  console.error(`缺少 daemon 构建产物：${daemonEntry}`);
  console.error("请先运行 pnpm --filter @ai-pc-bridge/daemon build");
  process.exit(1);
}
if (!existsSync(distDir)) {
  console.error(`缺少扩展构建产物：${distDir}`);
  console.error("请先运行 pnpm --filter @ai-pc-bridge/extension build");
  process.exit(1);
}
if (!existsSync(chromePath)) {
  console.error(`找不到 Chrome：${chromePath}（可用 CHROME_PATH 环境变量指定）`);
  process.exit(1);
}

const base = await mkdtemp(path.join(tmpdir(), "ai-pc-bridge-web-e2e-"));
const workDir = path.join(base, "work");
await mkdir(workDir, { recursive: true });
const uploadContent = "e2e-upload-content";
const uploadPath = path.join(workDir, "upload.txt");
await writeFile(uploadPath, uploadContent, "utf8");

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
const mock = await startMockServer({ dir: workDir });
const debugPort = await freePort();
const profileDir = path.join(base, "chrome-profile");
let chrome = null;
let cdp = null;
let peer = null;

const consumedApprovals = new Set();

try {
  console.log(
    `[1] 启动本地环境：网关 ${gateway.port} / Mock ${mock.url} / Chrome 调试 ${debugPort}`,
  );

  chrome = spawn(
    chromePath,
    [
      `--user-data-dir=${profileDir}`,
      `--remote-debugging-port=${debugPort}`,
      "--enable-unsafe-extension-debugging",
      `--load-extension=${distDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-sync",
      "--disable-gpu",
      "--window-size=1280,900",
      ...(headless ? ["--headless=new"] : []),
      "about:blank",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  let chromeStderr = "";
  chrome.stderr.on("data", (chunk) => {
    chromeStderr = `${chromeStderr}${String(chunk)}`.slice(-4_000);
  });

  const version = await waitFor(
    "Chrome 调试端口",
    async () => {
      try {
        return await httpJson(`http://127.0.0.1:${debugPort}/json/version`);
      } catch {
        return null;
      }
    },
    25_000,
  );
  check("Chrome 已启动并可调试", typeof version.webSocketDebuggerUrl === "string", chromeStderr);

  cdp = new Cdp(new WebSocket(version.webSocketDebuggerUrl, { perMessageDeflate: false }));
  await new Promise((resolve, reject) => {
    cdp.socket.once("open", resolve);
    cdp.socket.once("error", reject);
  });

  console.log("[2] 加载扩展并通过弹窗配对");
  let extensionId = null;
  try {
    const loaded = await cdp.send("Extensions.loadUnpacked", { path: distDir });
    extensionId = loaded.id;
  } catch (error) {
    console.log(
      `  · Extensions.loadUnpacked 不可用（${String(error.message).slice(0, 120)}），尝试回退`,
    );
    extensionId = await waitFor(
      "扩展 Service Worker",
      async () => {
        const targets = await cdp.send("Target.getTargets");
        const found = targets.targetInfos.find(
          (info) => info.type === "service_worker" && info.url.startsWith("chrome-extension://"),
        );
        return found ? found.url.split("/")[2] : null;
      },
      10_000,
    ).catch(() => null);
  }
  check("扩展已加载", typeof extensionId === "string" && extensionId.length > 0, String(extensionId));
  if (typeof extensionId !== "string" || extensionId === "") {
    throw new Error("扩展未加载，无法继续");
  }

  const runtime = await readRuntimeFile(runtimeFile);
  if (runtime === null) {
    throw new Error(`未读取到网关运行时信息：${runtimeFile}`);
  }
  const popupUrl = `chrome-extension://${extensionId}/popup/index.html`;
  const popupTarget = await cdp.send("Target.createTarget", { url: popupUrl });
  const popupSession = (
    await cdp.send("Target.attachToTarget", { targetId: popupTarget.targetId, flatten: true })
  ).sessionId;
  await waitFor("弹窗页面就绪", async () =>
    evaluate(
      cdp,
      popupSession,
      'document.readyState === "complete" && !!document.querySelector("#save")',
    ).catch(() => false),
  );
  await evaluate(
    cdp,
    popupSession,
    `(() => {
      const port = document.querySelector("#port");
      port.value = ${JSON.stringify(String(runtime.port))};
      port.dispatchEvent(new Event("input", { bubbles: true }));
      const token = document.querySelector("#token");
      token.value = ${JSON.stringify(runtime.token)};
      token.dispatchEvent(new Event("input", { bubbles: true }));
      document.querySelector("#save").click();
      return true;
    })()`,
  );
  const popupStatus = await waitFor(
    "弹窗显示已连接",
    async () => {
      const text = await evaluate(
        cdp,
        popupSession,
        'document.querySelector("#status").textContent',
      ).catch(() => "");
      return text === "已连接" ? text : null;
    },
    15_000,
  );
  check("弹窗状态显示已连接", popupStatus === "已连接", String(popupStatus));
  await waitFor("daemon 感知扩展在线", async () => gateway.getState().clients.extension >= 1, 10_000);

  console.log("[3] 桌面端连接网关");
  const desktopSocket = new WebSocket(
    `ws://127.0.0.1:${gateway.port}/?token=${gateway.token}`,
  );
  await new Promise((resolve, reject) => {
    desktopSocket.once("open", resolve);
    desktopSocket.once("error", reject);
  });
  peer = new GatewayPeer(desktopSocket);
  desktopSocket.send(JSON.stringify({ type: "hello", role: "desktop", name: "e2e-web" }));
  await peer.waitMessage((message) => message.type === "welcome", 10_000);

  const callTool = async (tool, args) => {
    const payload = await peer.request("tool.call", { tool, args });
    return payload?.result;
  };
  const expectToolError = async (tool, args, code) => {
    try {
      await callTool(tool, args);
      return `未抛错（期望 ${code}）`;
    } catch (error) {
      return error.code === code ? null : `${error.code ?? "unknown"}: ${error.message}`;
    }
  };
  const nextApproval = async (predicate) => {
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
  };
  const approve = async (approval, decision) =>
    peer.request("approval.resolve", { approvalId: approval.id, decision });

  console.log("[4] web_open_tab：在「AI 格子」打开业务页面");
  const businessUrl = `${mock.url}business.html`;
  const opened = await callTool("web_open_tab", { url: businessUrl });
  const businessTabId = opened?.data?.tabId;
  check(
    "web_open_tab 返回格子内标签页",
    typeof businessTabId === "number" && String(opened.summary).includes("AI 格子"),
    JSON.stringify(opened),
  );

  const businessTarget = await waitFor("业务页目标出现", async () => {
    const targets = await cdp.send("Target.getTargets");
    return (
      targets.targetInfos.find(
        (info) => info.type === "page" && info.url.includes("business.html"),
      ) ?? null
    );
  });
  const businessSession = (
    await cdp.send("Target.attachToTarget", { targetId: businessTarget.targetId, flatten: true })
  ).sessionId;
  await waitFor("业务页加载完成", async () =>
    evaluate(cdp, businessSession, 'document.readyState === "complete" && !!document.getElementById("order-form")'),
  );

  const groups = await evaluate(
    cdp,
    popupSession,
    'chrome.tabGroups.query({ title: "AI 格子" }).then((items) => items.map((item) => ({ id: item.id, title: item.title, color: item.color })))',
  );
  check(
    "Chrome 中存在橙色的「AI 格子」标签组",
    Array.isArray(groups) && groups.length === 1 && groups[0].color === "orange",
    JSON.stringify(groups),
  );

  console.log("[5] 标签页硬隔离：个人标签页不可见、不可操作");
  const personalTarget = await cdp.send("Target.createTarget", {
    url: `${mock.url}business.html?personal=1`,
  });
  const personalSession = (
    await cdp.send("Target.attachToTarget", { targetId: personalTarget.targetId, flatten: true })
  ).sessionId;
  await waitFor("个人页面加载完成", async () =>
    evaluate(cdp, personalSession, 'document.readyState === "complete"'),
  );
  const personalTabIds = await evaluate(
    cdp,
    popupSession,
    `chrome.tabs.query({}).then((tabs) => tabs.filter((tab) => (tab.url || "").includes("personal=1")).map((tab) => tab.id))`,
  );
  const personalTabId = Array.isArray(personalTabIds) ? personalTabIds[0] : undefined;
  check("个人标签页已打开", typeof personalTabId === "number", JSON.stringify(personalTabIds));

  const listed = await callTool("web_list_tabs", {});
  const listedIds = (listed?.data?.tabs ?? []).map((tab) => tab.tabId);
  check(
    "web_list_tabs 只返回 AI 格子内标签页",
    listedIds.length === 1 && listedIds[0] === businessTabId,
    JSON.stringify(listed),
  );
  check("web_list_tabs 不包含个人标签页", !listedIds.includes(personalTabId));

  console.log("[6] 极简快照：句柄 + 语义属性");
  let businessSnapshot = await callTool("web_get_dom_snapshot", {
    tabId: businessTabId,
    maxElements: 60,
  });
  check(
    "快照返回可视元素与短句柄",
    businessSnapshot?.data?.count > 0 &&
      businessSnapshot.data.elements.every((element, index) => element.handle === `e${index + 1}`),
    JSON.stringify(businessSnapshot),
  );
  const snapshotJson = JSON.stringify(businessSnapshot?.data?.elements ?? []);
  check("快照不含原始 HTML", snapshotJson.length < 8_000 && !snapshotJson.includes("<button"));
  const barVisible = await evaluate(
    cdp,
    businessSession,
    `(() => { const host = document.getElementById("pc-bridge-ai-bar"); const root = host && host.shadowRoot; const label = root && root.querySelector(".label"); return label ? label.textContent : ""; })()`,
  );
  check(
    "页面顶部 Shadow DOM 状态条提示 AI 操作中",
    String(barVisible).includes("AI 正在操作此页面"),
    String(barVisible),
  );

  const findHandle = (snapshot, matcher) =>
    (snapshot?.data?.elements ?? []).find((element) => matcher(element))?.handle;
  const nameHandle = findHandle(businessSnapshot, (element) => element.label === "请输入姓名");
  const planHandle = findHandle(businessSnapshot, (element) => element.kind === "select");
  const noteHandle = findHandle(businessSnapshot, (element) => element.label === "补充说明");
  const fileHandle = findHandle(businessSnapshot, (element) => element.type === "file");
  const submitHandle = findHandle(
    businessSnapshot,
    (element) => element.kind === "button" && element.text === "提交表单",
  );
  check(
    "快照识别表单 / 下拉 / 文件框 / 按钮",
    [nameHandle, planHandle, noteHandle, fileHandle, submitHandle].every(
      (handle) => typeof handle === "string",
    ),
    JSON.stringify(businessSnapshot?.data?.elements),
  );

  console.log("[7] 填表 / 选择 / 上传（审批）/ 点击");
  await callTool("web_fill_input", { tabId: businessTabId, handle: nameHandle, text: "张三" });
  await callTool("web_select", { tabId: businessTabId, handle: planHandle, value: "pro" });
  await callTool("web_fill_input", { tabId: businessTabId, handle: noteHandle, text: "测试备注" });

  const uploadPromise = callTool("web_upload_file", {
    tabId: businessTabId,
    handle: fileHandle,
    path: uploadPath,
  });
  const uploadApproval = await nextApproval(
    (approval) => approval.tool === "web_upload_file" && approval.actionType === "web.upload",
  );
  check("上传触发 web.upload 红线审批", uploadApproval.actionType === "web.upload");
  await approve(uploadApproval, "approve_once");
  const uploaded = await uploadPromise;
  check(
    "上传完成并返回快照/工件信息",
    uploaded?.data?.bytes === Buffer.byteLength(uploadContent),
    JSON.stringify(uploaded),
  );
  const uploadState = await waitFor(
    "页面收到文件",
    async () => {
      const state = await evaluate(cdp, businessSession, "JSON.stringify(window.__bizState)");
      const parsed = JSON.parse(state);
      return parsed.uploaded?.name === "upload.txt" ? parsed : null;
    },
    10_000,
  );
  check(
    "DataTransfer 注入文件并触发 change",
    uploadState.uploaded.text === uploadContent,
    JSON.stringify(uploadState.uploaded),
  );

  await callTool("web_click", { tabId: businessTabId, handle: submitHandle });
  const submitted = await waitFor(
    "表单提交生效",
    async () => {
      const state = await evaluate(cdp, businessSession, "JSON.stringify(window.__bizState)");
      const parsed = JSON.parse(state);
      return parsed.submitted ? parsed : null;
    },
    10_000,
  );
  check(
    "点击提交后表单状态为张三 / 专业版 / 测试备注",
    submitted.submitted.name === "张三" &&
      submitted.submitted.plan === "pro" &&
      submitted.submitted.note === "测试备注",
    JSON.stringify(submitted.submitted),
  );

  console.log("[7b] 坐标点击：web_click_at（canvas 兜底路径）");
  await evaluate(
    cdp,
    businessSession,
    `(() => { document.getElementById("click-target").scrollIntoView({ block: "center" }); return true; })()`,
  );
  await new Promise((resolve) => setTimeout(resolve, 300));
  const clickPoint = JSON.parse(
    await evaluate(
      cdp,
      businessSession,
      `(() => { const rect = document.getElementById("click-target").getBoundingClientRect(); return JSON.stringify({ x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) }); })()`,
    ),
  );
  const clickAtResult = await callTool("web_click_at", {
    tabId: businessTabId,
    x: clickPoint.x,
    y: clickPoint.y,
  });
  check(
    "web_click_at 返回可视区坐标摘要",
    String(clickAtResult?.summary ?? "").includes(`(${clickPoint.x}, ${clickPoint.y})`),
    JSON.stringify(clickAtResult),
  );
  const clickAtState = await waitFor(
    "坐标点击计数生效",
    async () => {
      const state = await evaluate(cdp, businessSession, "JSON.stringify(window.__bizState)");
      const parsed = JSON.parse(state);
      return parsed.clicks >= 1 ? parsed : null;
    },
    10_000,
  );
  check("坐标点击触发页面按钮回调", clickAtState.clicks === 1, JSON.stringify(clickAtState.clicks));

  console.log("[8] 滚动长页面");
  await callTool("web_scroll", { tabId: businessTabId, direction: "bottom" });
  await waitFor(
    "页面已滚动",
    async () => (await evaluate(cdp, businessSession, "window.scrollY")) > 100,
    10_000,
  );
  check("web_scroll 滚动到底部", true);

  console.log("[9] 敏感页面自动急刹：密码 / 支付 / 验证码");
  const sensitiveUrl = `${mock.url}sensitive.html`;
  const sensitiveOpened = await callTool("web_open_tab", { url: sensitiveUrl });
  const sensitiveTabId = sensitiveOpened?.data?.tabId;
  const sensitiveTarget = await waitFor("敏感页目标出现", async () => {
    const targets = await cdp.send("Target.getTargets");
    return (
      targets.targetInfos.find(
        (info) => info.type === "page" && info.url.includes("sensitive.html"),
      ) ?? null
    );
  });
  const sensitiveSession = (
    await cdp.send("Target.attachToTarget", {
      targetId: sensitiveTarget.targetId,
      flatten: true,
    })
  ).sessionId;
  await waitFor("敏感页加载完成", async () =>
    evaluate(cdp, sensitiveSession, 'document.readyState === "complete" && !!document.getElementById("pay")'),
  );

  const sensitiveSnapshot = await callTool("web_get_dom_snapshot", {
    tabId: sensitiveTabId,
    maxElements: 60,
  });
  const sensitiveTags = sensitiveSnapshot?.data?.sensitive ?? [];
  check(
    "快照识别敏感页面特征（password / payment / captcha）",
    ["password", "payment", "captcha"].every((tag) => sensitiveTags.includes(tag)),
    JSON.stringify(sensitiveTags),
  );
  const passwordHandle = findHandle(
    sensitiveSnapshot,
    (element) => element.kind === "input" && element.type === "password",
  );
  const payHandle = findHandle(
    sensitiveSnapshot,
    (element) => element.kind === "button" && element.text === "立即支付",
  );
  check(
    "敏感页句柄齐全",
    typeof passwordHandle === "string" && typeof payHandle === "string",
    JSON.stringify(sensitiveSnapshot?.data?.elements),
  );

  const denyPromise = callTool("web_fill_input", {
    tabId: sensitiveTabId,
    handle: passwordHandle,
    text: "should-not-land",
  });
  const passwordApproval = await nextApproval(
    (approval) =>
      approval.tool === "web_fill_input" &&
      (approval.actionType === "credential.access" || approval.actionType === "web.payment"),
  );
  check(
    "密码框填写触发敏感页红线审批",
    passwordApproval.riskLevel === "high",
    JSON.stringify(passwordApproval),
  );
  await approve(passwordApproval, "deny");
  const deniedCode = await denyPromise.then(
    () => "allow",
    (error) => error.code,
  );
  check("拒绝审批后填写被拦截", deniedCode === "PERMISSION_DENIED", String(deniedCode));
  const passwordValue = await evaluate(
    cdp,
    sensitiveSession,
    'document.getElementById("password").value',
  );
  check("拒绝后密码框保持为空", passwordValue === "", JSON.stringify(passwordValue));

  const payPromise = callTool("web_click", { tabId: sensitiveTabId, handle: payHandle });
  const payApproval = await nextApproval(
    (approval) => approval.tool === "web_click" && approval.actionType === "web.payment",
  );
  check("点击支付按钮触发 web.payment 审批", payApproval.actionType === "web.payment");
  await approve(payApproval, "approve_once");
  await payPromise;
  const paidState = await waitFor(
    "支付点击生效",
    async () => {
      const state = await evaluate(cdp, sensitiveSession, "JSON.stringify(window.__sensState)");
      return JSON.parse(state).paid ? true : null;
    },
    10_000,
  );
  check("人工审批后支付按钮点击生效", paidState === true);

  console.log("[10] 人机瞬时接管（isTrusted 真实点击）");
  await callTool("web_scroll", { tabId: businessTabId, direction: "top" });
  await waitFor(
    "页面回到顶部",
    async () => (await evaluate(cdp, businessSession, "window.scrollY")) === 0,
    10_000,
  );
  await cdp.send(
    "Input.dispatchMouseEvent",
    { type: "mousePressed", x: 5, y: 5, button: "left", clickCount: 1 },
    businessSession,
  );
  await cdp.send(
    "Input.dispatchMouseEvent",
    { type: "mouseReleased", x: 5, y: 5, button: "left", clickCount: 1 },
    businessSession,
  );
  const takeoverEvent = await peer.waitMessage(
    (message) =>
      message.type === "event" &&
      message.event?.type === "web_takeover" &&
      message.event.tabId === businessTabId &&
      message.event.action === "takeover",
    15_000,
  );
  check("用户真实点击触发接管事件", takeoverEvent.event.action === "takeover");
  const takenCode = await expectToolError(
    "web_get_dom_snapshot",
    { tabId: businessTabId, maxElements: 10 },
    "TAKEN_OVER",
  );
  check("接管期间 AI 操作被拒绝", takenCode === null, String(takenCode));

  const resumed = await evaluate(
    cdp,
    businessSession,
    `(() => {
      const host = document.getElementById("pc-bridge-ai-bar");
      const root = host && host.shadowRoot;
      if (!root) return false;
      const button = [...root.querySelectorAll("button")].find((item) => item.textContent === "恢复 AI");
      if (!button) return false;
      button.click();
      return true;
    })()`,
  );
  check("可在状态条点击「恢复 AI」", resumed === true);
  await peer.waitMessage(
    (message) =>
      message.type === "event" &&
      message.event?.type === "web_takeover" &&
      message.event.tabId === businessTabId &&
      message.event.action === "resume",
    10_000,
  );
  const afterResume = await callTool("web_get_dom_snapshot", {
    tabId: businessTabId,
    maxElements: 10,
  });
  check("恢复后 AI 可继续操作", afterResume?.data?.count > 0);

  console.log("[11] 非格子标签页一律拒绝");
  const personalCode = await expectToolError(
    "web_get_dom_snapshot",
    { tabId: personalTabId, maxElements: 10 },
    "TAB_NOT_MANAGED",
  );
  check("个人标签页直接返回 TAB_NOT_MANAGED", personalCode === null, String(personalCode));
  const unknownCode = await expectToolError(
    "web_fill_input",
    { tabId: 999999, handle: "e1", text: "x" },
    "TAB_NOT_MANAGED",
  );
  check("未知 tabId 直接返回 TAB_NOT_MANAGED", unknownCode === null, String(unknownCode));
} catch (error) {
  failures.push("端到端流程");
  console.log(
    `\n执行失败：${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
  );
} finally {
  peer?.close();
  try {
    cdp?.close();
  } catch {
    // 忽略
  }
  if (chrome !== null) {
    await stopChrome(chrome);
  }
  await mock.close();
  await gateway.stop();
  await rm(base, { recursive: true, force: true });
}

if (failures.length > 0) {
  console.log(`\n端到端验收失败 ${failures.length} 项：\n${failures.map((item) => `  - ${item}`).join("\n")}`);
  process.exit(1);
}
console.log("\n端到端验收全部通过（AI 格子 / 快照 / 审批 / 接管 / 隔离）");
