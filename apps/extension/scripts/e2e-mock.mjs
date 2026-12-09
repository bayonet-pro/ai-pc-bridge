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

const base = await mkdtemp(path.join(tmpdir(), "ai-pc-bridge-e2e-"));
const workDir = path.join(base, "work");
await mkdir(path.join(workDir, "sub"), { recursive: true });
await writeFile(path.join(workDir, "a.txt"), "hello", "utf8");
await writeFile(path.join(workDir, "b.md"), "# notes", "utf8");
await writeFile(path.join(workDir, "sub", "c.txt"), "nested", "utf8");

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

try {
  console.log(`[1] 启动本地环境：网关 ${gateway.port} / Mock 页面 ${mock.url} / Chrome 调试 ${debugPort}`);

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

  const version = await waitFor("Chrome 调试端口", async () => {
    try {
      return await httpJson(`http://127.0.0.1:${debugPort}/json/version`);
    } catch {
      return null;
    }
  }, 25_000);
  check("Chrome 已启动并可调试", typeof version.webSocketDebuggerUrl === "string", chromeStderr);

  cdp = new Cdp(new WebSocket(version.webSocketDebuggerUrl, { perMessageDeflate: false }));
  await new Promise((resolve, reject) => {
    cdp.socket.once("open", resolve);
    cdp.socket.once("error", reject);
  });

  console.log("[2] 加载已解压扩展");
  let extensionId = null;
  try {
    const loaded = await cdp.send("Extensions.loadUnpacked", { path: distDir });
    extensionId = loaded.id;
  } catch (error) {
    console.log(`  · Extensions.loadUnpacked 不可用（${String(error.message).slice(0, 120)}），尝试回退`);
    extensionId = await waitFor("扩展 Service Worker", async () => {
      const targets = await cdp.send("Target.getTargets");
      const found = targets.targetInfos.find(
        (info) => info.type === "service_worker" && info.url.startsWith("chrome-extension://"),
      );
      return found ? found.url.split("/")[2] : null;
    }, 10_000).catch(() => null);
  }
  check("扩展已加载", typeof extensionId === "string" && extensionId.length > 0, String(extensionId));
  if (typeof extensionId !== "string" || extensionId === "") {
    throw new Error("扩展未加载，无法继续");
  }

  console.log("[3] 通过扩展弹窗完成配对");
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
    evaluate(cdp, popupSession, `document.readyState === "complete" && !!document.querySelector("#save")`).catch(() => false),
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
  const popupStatus = await waitFor("弹窗显示已连接", async () => {
    const text = await evaluate(cdp, popupSession, `document.querySelector("#status").textContent`).catch(() => "");
    return text === "已连接" ? text : null;
  }, 15_000);
  check("弹窗状态显示已连接", popupStatus === "已连接", String(popupStatus));

  const extensionOnline = await waitFor("daemon 感知扩展在线", async () => {
    const state = gateway.getState();
    return state.clients.extension >= 1 ? state : null;
  }, 10_000);
  check("daemon 已接受扩展连接", extensionOnline.clients.extension === 1, JSON.stringify(extensionOnline.clients));
  check("网关权限档位同步为 assist", extensionOnline.mode === "assist", extensionOnline.mode);

  console.log("[4] 打开 Mock 网页并启用本机桥梁");
  const pageTarget = await cdp.send("Target.createTarget", { url: mock.url });
  const pageSession = (
    await cdp.send("Target.attachToTarget", { targetId: pageTarget.targetId, flatten: true })
  ).sessionId;
  await waitFor("Mock 页面就绪", async () =>
    evaluate(cdp, pageSession, `!!document.getElementById("mock-send")`).catch(() => false),
  );
  const uiReady = await waitFor("Shadow DOM 控制条挂载", async () =>
    evaluate(
      cdp,
      pageSession,
      `(() => { const host = document.getElementById("pc-bridge-root"); return !!(host && host.shadowRoot && host.shadowRoot.querySelector("#pc-bridge-panel, .panel")); })()`,
    ).catch(() => false),
  );
  check("控制条挂载在 Shadow DOM 中", uiReady === true);

  const enabled = await evaluate(
    cdp,
    pageSession,
    `(() => {
      const host = document.getElementById("pc-bridge-root");
      const shadow = host && host.shadowRoot;
      const box = shadow && shadow.querySelector('input[type="checkbox"]');
      if (!box) return "missing";
      box.checked = true;
      box.dispatchEvent(new Event("change", { bubbles: true }));
      return "ok";
    })()`,
  );
  check("点击「启用本机桥梁」开关", enabled === "ok", String(enabled));

  await waitFor("控制条同步状态", async () => {
    const text = await evaluate(
      cdp,
      pageSession,
      `(() => { const host = document.getElementById("pc-bridge-root"); const shadow = host && host.shadowRoot; const box = shadow && shadow.querySelector('input[type="checkbox"]'); return box && box.checked ? shadow.textContent : ""; })()`,
    ).catch(() => "");
    return typeof text === "string" && text.includes("权限档位") ? text : null;
  }, 10_000);
  check("扩展开关已持久化到后台", gateway.getState().clients.extension === 1);

  console.log("[5] 发送自然语言指令，等待自动闭环");
  await evaluate(
    cdp,
    pageSession,
    `(() => {
      const input = document.getElementById("mock-input");
      input.value = "帮我看看授权目录下有哪些文件并统计数量";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      document.getElementById("mock-send").click();
      return true;
    })()`,
  );

  const snapshot = await waitFor(
    "网页指令 → 本机工具 → 结果回填",
    async () => {
      const raw = await evaluate(
        cdp,
        pageSession,
        `(() => {
          const nodes = document.querySelectorAll('[data-role="assistant"]');
          const last = nodes[nodes.length - 1];
          const host = document.getElementById("pc-bridge-root");
          const shadow = host && host.shadowRoot;
          return JSON.stringify({
            replies: nodes.length,
            text: last ? last.textContent : "",
            generating: !!document.getElementById("mock-stop"),
            log: window.__mockLog || [],
            cards: shadow ? shadow.querySelectorAll("details.card").length : -1,
          });
        })()`,
      );
      const parsed = JSON.parse(raw);
      const hasResult = parsed.log.some((entry) => entry.type === "result" && entry.ok === true);
      const answered = parsed.text.includes("个文件") && !parsed.generating;
      return hasResult && answered ? parsed : null;
    },
    60_000,
    400,
  );

  check(
    "网页 AI 发起了工具调用",
    snapshot.log.filter((entry) => entry.type === "call").length === 1,
    JSON.stringify(snapshot.log),
  );
  check(
    "本机 daemon 读取真实目录并回传结果",
    snapshot.log.filter((entry) => entry.type === "result" && entry.ok === true).length === 1,
    JSON.stringify(snapshot.log),
  );
  check(
    "最终回答包含真实统计（2 个文件 / 1 个文件夹）",
    snapshot.text.includes("2 个文件") && snapshot.text.includes("1 个文件夹"),
    snapshot.text.slice(0, 200),
  );
  check("最终回答不再包含原始调用块", !snapshot.text.includes("pc-bridge-call"));
  check("Shadow DOM 中渲染了折叠执行卡片", snapshot.cards >= 1, String(snapshot.cards));
  check("指令只执行一次（无重复执行/死循环）", snapshot.log.filter((entry) => entry.type === "result").length === 1);

  console.log("[6] 图片回填：fs_read_image → DataTransfer 注入 → Mock 预览");
  const pngBase64 =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  await writeFile(path.join(workDir, "sample.png"), Buffer.from(pngBase64, "base64"));
  await evaluate(
    cdp,
    pageSession,
    `(() => {
      const input = document.getElementById("mock-input");
      input.value = "看一下本地这张图片";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      document.getElementById("mock-send").click();
      return true;
    })()`,
  );

  const imagePhase = await waitFor(
    "图片工具执行 → 附件注入 → 结果回填",
    async () => {
      const raw = await evaluate(
        cdp,
        pageSession,
        `(() => {
          const nodes = document.querySelectorAll('[data-role="assistant"]');
          const last = nodes[nodes.length - 1];
          return JSON.stringify({
            text: last ? last.textContent : "",
            generating: !!document.getElementById("mock-stop"),
            log: window.__mockLog || [],
          });
        })()`,
      );
      const parsed = JSON.parse(raw);
      const attach = parsed.log.find((entry) => entry.type === "attach");
      const imageResult = parsed.log.find(
        (entry) => entry.type === "result" && entry.tool === "fs_read_image",
      );
      const answered = parsed.text.includes("已收到图片") && !parsed.generating;
      return attach && imageResult && answered ? parsed : null;
    },
    120_000,
    500,
  );

  const imageResult = imagePhase.log.find(
    (entry) => entry.type === "result" && entry.tool === "fs_read_image",
  );
  const attach = imagePhase.log.find((entry) => entry.type === "attach");
  check("fs_read_image 读取本地 PNG 并回传成功", imageResult?.ok === true, JSON.stringify(imageResult));
  check(
    "图片经 DataTransfer 注入站点文件框",
    attach?.files?.[0]?.name === "sample.png" && attach?.files?.[0]?.size > 0,
    JSON.stringify(attach),
  );
  check(
    "回填文本不含原始 base64",
    imagePhase.log
      .filter((entry) => entry.type === "result")
      .every((entry) => entry.hasRawBase64 === false),
    JSON.stringify(imagePhase.log.filter((entry) => entry.type === "result")),
  );
  check("网页 AI 确认收到图片附件", imagePhase.text.includes("已收到图片"), imagePhase.text.slice(0, 200));
} catch (error) {
  failures.push("端到端流程");
  console.log(`\n执行失败：${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
} finally {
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
console.log("\n端到端验收全部通过");
