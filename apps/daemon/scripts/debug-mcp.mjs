import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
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

const postMcp = (port, { token, origin }) =>
  new Promise((resolve, reject) => {
    const headers = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    };
    if (token) headers.authorization = `Bearer ${token}`;
    if (origin) headers.origin = origin;
    const req = httpRequest({ host: "127.0.0.1", port, method: "POST", path: "/mcp", headers }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode ?? 0));
    });
    req.on("error", reject);
    req.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "debug-raw", version: "1.0.0" },
        },
      }),
    );
    req.end();
  });

const postJson = (port, route, token, body) =>
  new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port,
        method: "POST",
        path: route,
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          "content-length": Buffer.byteLength(payload, "utf8"),
        },
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          resolve({ status: res.statusCode ?? 0, json: text === "" ? null : JSON.parse(text) });
        });
      },
    );
    req.on("error", reject);
    req.write(payload);
    req.end();
  });

const parsePayload = (result) => JSON.parse(result.content?.[0]?.text ?? "{}");

const waitForPendingApproval = async (gateway, timeoutMs = 8000) => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const [request] = gateway.safety.approvals.pending();
    if (request) {
      return request;
    }
    if (Date.now() > deadline) {
      throw new Error("审批请求未进入挂起队列");
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
};

const base = await mkdtemp(path.join(tmpdir(), "ai-pc-bridge-debug-mcp-"));
const work = path.join(base, "work");
await mkdir(work, { recursive: true });
const target = path.join(work, "note.txt");
await writeFile(target, "old", "utf8");

const gateway = await startGateway({
  whitelist: [work],
  port: 0,
  mode: "assist",
  snapshotDir: path.join(base, "snapshots"),
  auditDir: path.join(base, "audit"),
  runtimeFile: path.join(base, "runtime.json"),
  deniedPaths: [],
});

let client = null;
try {
  console.log(`[1] 网关已启动 http://127.0.0.1:${gateway.port}/mcp`);

  console.log("[2] /mcp 同样受网关鉴权保护");
  const evil = await postMcp(gateway.port, { token: gateway.token, origin: "https://evil.example" });
  check("外部网页 Origin 返回 403", evil === 403, `实际 ${evil}`);
  const noToken = await postMcp(gateway.port, {});
  check("缺少 token 返回 401", noToken === 401, `实际 ${noToken}`);
  const badToken = await postMcp(gateway.port, { token: "0".repeat(64) });
  check("错误 token 返回 401", badToken === 401, `实际 ${badToken}`);

  console.log("[3] 标准 MCP Client 通过 Streamable HTTP 连接");
  const transport = new StreamableHTTPClientTransport(
    new URL(`http://127.0.0.1:${gateway.port}/mcp`),
    { requestInit: { headers: { authorization: `Bearer ${gateway.token}` } } },
  );
  client = new Client({ name: "debug-mcp-client", version: "1.0.0" });
  await client.connect(transport);

  const { tools } = await client.listTools();
  const names = tools.map((tool) => tool.name);
  check("已注册全部本地工具与 chain_run", ["fs_read_text", "fs_write_text", "shell_run", "chain_run"].every((name) => names.includes(name)), names.join(", "));
  check("工具暴露 JSON Schema 与注解", tools.every((tool) => tool.inputSchema?.type === "object") && tools.find((tool) => tool.name === "fs_read_text")?.annotations?.readOnlyHint === true);

  console.log("[4] 通过 MCP 调用只读工具");
  const read = await client.callTool({ name: "fs_read_text", arguments: { path: target } });
  check("fs_read_text 返回结构化结果", read.isError !== true && parsePayload(read).data.content === "old");

  console.log("[5] MCP 工具调用同样走审批流（assist 档覆盖已有文件）");
  const pendingWrite = client.callTool({
    name: "fs_write_text",
    arguments: { path: target, content: "new" },
  });
  const approval = await waitForPendingApproval(gateway);
  check("触发挂起审批", approval.tool === "fs_write_text", approval.summary);
  const resolved = await postJson(gateway.port, "/approval", gateway.token, {
    approvalId: approval.id,
    decision: "approve_once",
  });
  check("经 HTTP 控制面批准", resolved.status === 200 && resolved.json?.resolved === true);
  const approved = await pendingWrite;
  check("批准后写入成功", approved.isError !== true && (await readFile(target, "utf8")) === "new");

  const deniedWrite = client.callTool({
    name: "fs_write_text",
    arguments: { path: target, content: "again" },
  });
  const secondApproval = await waitForPendingApproval(gateway);
  await postJson(gateway.port, "/approval", gateway.token, {
    approvalId: secondApproval.id,
    decision: "deny",
  });
  const denied = await deniedWrite;
  check("拒绝后返回结构化错误且文件未变", denied.isError === true && parsePayload(denied).error?.code === "PERMISSION_DENIED" && (await readFile(target, "utf8")) === "new", JSON.stringify(parsePayload(denied)));

  console.log("[6] chain_run 省流模式");
  const chainFile = path.join(work, "chain.txt");
  const chain = await client.callTool({
    name: "chain_run",
    arguments: {
      steps: [
        { id: "write", tool: "fs_write_text", args: { path: chainFile, content: "chain" } },
        { id: "read", tool: "fs_read_text", args: { path: "{{write.data.path}}" } },
      ],
      compact: true,
    },
  });
  const chainPayload = parsePayload(chain);
  check("串联成功且不回传中间 data", chainPayload.ok === true && chainPayload.compact === true && chainPayload.steps.every((step) => step.status === "succeeded") && chainPayload.steps[0].data === undefined, JSON.stringify(chainPayload.steps?.map((step) => step.status)));
} finally {
  if (client) {
    await client.close().catch(() => {});
  }
  await gateway.stop();
  await rm(base, { recursive: true, force: true });
}

if (failures.length > 0) {
  console.log(`\n调试失败 ${failures.length} 项：\n${failures.map((item) => `  - ${item}`).join("\n")}`);
  process.exit(1);
}
console.log("\nMCP 调试脚本全部通过");
