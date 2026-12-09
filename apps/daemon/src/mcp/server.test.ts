import { mkdir, readFile, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { PermissionMode } from "@ai-pc-bridge/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ChainStepUpdate } from "../chain/runner.js";
import { startGateway } from "../gateway/server.js";
import { createSafetyRuntime } from "../policy/index.js";
import type { SafetyRuntime } from "../policy/index.js";
import { makeTempDir, removeTempDir } from "../testing/temp.js";
import { createToolContext } from "../tools/index.js";
import type { ToolContext } from "../tools/types.js";
import { createMcpServer } from "./server.js";

interface McpTestHarness {
  client: Client;
  safety: SafetyRuntime;
  steps: ChainStepUpdate[];
  close: () => Promise<void>;
}

interface RawContent {
  type: string;
  text?: string;
  data?: string;
  mimeType?: string;
}

interface RawToolResult {
  content?: RawContent[];
  isError?: boolean;
}

function asResult(result: unknown): RawToolResult {
  return result as RawToolResult;
}

function isError(result: unknown): boolean {
  return asResult(result).isError === true;
}

function parsePayload(result: unknown): Record<string, unknown> {
  const first = asResult(result).content?.[0];
  return JSON.parse(first?.text ?? "{}") as Record<string, unknown>;
}

const waitForPending = async (safety: SafetyRuntime): Promise<string> => {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const [request] = safety.approvals.pending();
    if (request) {
      return request.id;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("审批请求未进入挂起队列");
};

describe("标准 MCP Server（内存传输）", () => {
  let base = "";
  let work = "";

  const createHarness = async (mode: PermissionMode): Promise<McpTestHarness> => {
    const safety = createSafetyRuntime({
      mode,
      auditDir: path.join(base, "audit"),
      approvalCountdownSeconds: 30,
    });
    const createContext = (ids?: {
      callId?: string;
      chainId?: string;
      stepId?: string;
    }): ToolContext =>
      createToolContext([work], {
        snapshotDir: path.join(base, "snapshots"),
        deniedPaths: [],
        enforcement: {
          policy: safety.policy,
          approvals: safety.approvals,
          emergency: safety.emergency,
          audit: safety.audit,
          callId: ids?.callId,
          chainId: ids?.chainId,
          stepId: ids?.stepId,
        },
      });
    const steps: ChainStepUpdate[] = [];
    const server = createMcpServer({
      createContext,
      onStep: (update) => {
        steps.push(update);
      },
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "mcp-test-client", version: "1.0.0" });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    return {
      client,
      safety,
      steps,
      close: async () => {
        await client.close();
        await server.close();
      },
    };
  };

  beforeAll(async () => {
    base = await makeTempDir();
    work = path.join(base, "work");
    await mkdir(work, { recursive: true });
  });

  afterAll(async () => {
    if (base) {
      await removeTempDir(base);
    }
  });

  it("注册全部本地工具与 chain_run，并暴露输入 Schema", async () => {
    const harness = await createHarness("auto");
    try {
      const { tools } = await harness.client.listTools();
      const names = tools.map((tool) => tool.name);
      expect(names).toEqual(
        expect.arrayContaining([
          "fs_list_dir",
          "fs_search_files",
          "fs_read_text",
          "fs_read_image",
          "fs_write_text",
          "office_read_excel",
          "office_write_excel",
          "office_read_pdf_text",
          "shell_run",
          "csv_aggregate",
          "chain_run",
        ]),
      );
      const writeTool = tools.find((tool) => tool.name === "fs_write_text");
      expect(writeTool?.inputSchema).toMatchObject({ type: "object" });
      expect(writeTool?.annotations?.readOnlyHint).toBe(false);
      const readTool = tools.find((tool) => tool.name === "fs_read_text");
      expect(readTool?.annotations?.readOnlyHint).toBe(true);
    } finally {
      await harness.close();
    }
  });

  it("调用工具返回结构化结果", async () => {
    const harness = await createHarness("auto");
    try {
      const file = path.join(work, "mcp-read.txt");
      await writeFile(file, "mcp content", "utf8");
      const result = await harness.client.callTool({
        name: "fs_read_text",
        arguments: { path: file },
      });
      const payload = parsePayload(result);
      expect((payload.data as { content: string }).content).toBe("mcp content");
      expect(isError(result)).toBe(false);
    } finally {
      await harness.close();
    }
  });

  it("fs_read_image 返回标准 image 内容块，文本载荷不含原始 base64", async () => {
    const harness = await createHarness("auto");
    try {
      const pngBase64 =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
      const file = path.join(work, "mcp-pixel.png");
      await writeFile(file, Buffer.from(pngBase64, "base64"));
      const result = await harness.client.callTool({
        name: "fs_read_image",
        arguments: { path: file },
      });
      expect(isError(result)).toBe(false);
      const content = asResult(result).content ?? [];
      expect(content).toHaveLength(2);
      expect(content[0]?.type).toBe("text");
      expect(content[0]?.text ?? "").not.toContain(pngBase64);
      const payload = JSON.parse(content[0]?.text ?? "{}") as {
        data: { fileName: string; base64: string; sizeBytes: number };
      };
      expect(payload.data.fileName).toBe("mcp-pixel.png");
      expect(payload.data.base64).toContain("已作为 image 内容块返回");
      expect(content[1]).toMatchObject({ type: "image", mimeType: "image/png", data: pngBase64 });
    } finally {
      await harness.close();
    }
  });

  it("chain_run 省流模式不把图片 base64 写进摘要", async () => {
    const harness = await createHarness("auto");
    try {
      const pngBase64 =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
      const file = path.join(work, "mcp-chain-pixel.png");
      await writeFile(file, Buffer.from(pngBase64, "base64"));
      const result = await harness.client.callTool({
        name: "chain_run",
        arguments: {
          steps: [{ id: "img", tool: "fs_read_image", args: { path: file } }],
          compact: true,
        },
      });
      const text = asResult(result).content?.[0]?.text ?? "";
      expect(text).toContain("mcp-chain-pixel.png");
      expect(text).not.toContain(pngBase64);
      const payload = JSON.parse(text) as { steps: Array<{ data?: unknown }> };
      expect(payload.steps[0]?.data).toBeUndefined();
    } finally {
      await harness.close();
    }
  });

  it("参数校验失败（SDK 协议层）与只读模式拒绝（策略层）均以 isError 返回", async () => {
    const harness = await createHarness("readonly");
    try {
      const invalid = await harness.client.callTool({
        name: "fs_read_text",
        arguments: { path: "" },
      });
      expect(isError(invalid)).toBe(true);
      expect(asResult(invalid).content?.[0]?.text ?? "").toMatch(/Input validation error/);

      const denied = await harness.client.callTool({
        name: "fs_write_text",
        arguments: { path: path.join(work, "mcp-denied.txt"), content: "x" },
      });
      expect(isError(denied)).toBe(true);
      expect(parsePayload(denied).error).toMatchObject({ code: "PERMISSION_DENIED" });
    } finally {
      await harness.close();
    }
  });

  it("覆盖已有文件触发审批：批准后写入，拒绝则保持原样", async () => {
    const harness = await createHarness("assist");
    try {
      const file = path.join(work, "mcp-approval.txt");
      await writeFile(file, "old", "utf8");

      const pendingCall = harness.client.callTool({
        name: "fs_write_text",
        arguments: { path: file, content: "new" },
      });
      const approvalId = await waitForPending(harness.safety);
      harness.safety.approvals.resolve(approvalId, "approve_once");
      const approved = await pendingCall;
      expect(isError(approved)).toBe(false);
      expect(await readFile(file, "utf8")).toBe("new");

      const deniedCall = harness.client.callTool({
        name: "fs_write_text",
        arguments: { path: file, content: "again" },
      });
      const secondId = await waitForPending(harness.safety);
      harness.safety.approvals.resolve(secondId, "deny", "user");
      const denied = await deniedCall;
      expect(isError(denied)).toBe(true);
      expect(parsePayload(denied).error).toMatchObject({ code: "PERMISSION_DENIED" });
      expect(await readFile(file, "utf8")).toBe("new");
    } finally {
      await harness.close();
    }
  });

  it("chain_run 以省流模式执行多步并回传进度", async () => {
    const harness = await createHarness("auto");
    try {
      const first = path.join(work, "mcp-chain-1.txt");
      const second = path.join(work, "mcp-chain-2.txt");
      const result = await harness.client.callTool({
        name: "chain_run",
        arguments: {
          steps: [
            { id: "write1", tool: "fs_write_text", args: { path: first, content: "one" } },
            {
              id: "copy",
              tool: "fs_write_text",
              args: { path: second, content: "bytes={{write1.data.bytesWritten}}" },
            },
          ],
          compact: true,
        },
      });
      const payload = parsePayload(result) as {
        ok: boolean;
        compact: boolean;
        steps: Array<{ id: string; status: string; data?: unknown }>;
      };
      expect(payload.ok).toBe(true);
      expect(payload.compact).toBe(true);
      expect(payload.steps.map((step) => step.status)).toEqual(["succeeded", "succeeded"]);
      expect(payload.steps[0]?.data).toBeUndefined();
      expect(await readFile(second, "utf8")).toBe("bytes=3");
      expect(harness.steps.map((step) => `${step.stepId}:${step.status}`)).toEqual([
        "write1:running",
        "write1:succeeded",
        "copy:running",
        "copy:succeeded",
      ]);
    } finally {
      await harness.close();
    }
  });
});

describe("标准 MCP Server（本地 HTTP 传输 + 网关鉴权）", () => {
  let base = "";
  let work = "";

  const postMcp = (
    port: number,
    options: { token?: string; origin?: string },
  ): Promise<number> =>
    new Promise((resolve, reject) => {
      const headers: Record<string, string> = {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      };
      if (options.token) {
        headers.authorization = `Bearer ${options.token}`;
      }
      if (options.origin) {
        headers.origin = options.origin;
      }
      const req = httpRequest(
        { host: "127.0.0.1", port, method: "POST", path: "/mcp", headers },
        (res) => {
          res.resume();
          res.on("end", () => resolve(res.statusCode ?? 0));
        },
      );
      req.on("error", reject);
      req.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "raw", version: "1.0.0" },
          },
        }),
      );
      req.end();
    });

  beforeAll(async () => {
    base = await makeTempDir();
    work = path.join(base, "work");
    await mkdir(work, { recursive: true });
  });

  afterAll(async () => {
    if (base) {
      await removeTempDir(base);
    }
  });

  it("外部来源与错误 token 被网关拒绝，合法客户端可完成工具调用", async () => {
    const gateway = await startGateway({
      whitelist: [work],
      port: 0,
      mode: "auto",
      snapshotDir: path.join(base, "snapshots"),
      auditDir: path.join(base, "audit"),
      runtimeFile: path.join(base, "runtime-mcp.json"),
      deniedPaths: [],
    });
    try {
      expect(await postMcp(gateway.port, { origin: "https://evil.example", token: gateway.token })).toBe(403);
      expect(await postMcp(gateway.port, { token: "0".repeat(64) })).toBe(401);
      expect(await postMcp(gateway.port, {})).toBe(401);

      const transport = new StreamableHTTPClientTransport(
        new URL(`http://127.0.0.1:${gateway.port}/mcp`),
        { requestInit: { headers: { authorization: `Bearer ${gateway.token}` } } },
      );
      const client = new Client({ name: "mcp-http-client", version: "1.0.0" });
      await client.connect(transport);
      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name)).toContain("chain_run");

      const file = path.join(work, "mcp-http.txt");
      const result = await client.callTool({
        name: "fs_write_text",
        arguments: { path: file, content: "via mcp http" },
      });
      expect(isError(result)).toBe(false);
      expect(await readFile(file, "utf8")).toBe("via mcp http");
      await client.close();
    } finally {
      await gateway.stop();
    }
  });
});
