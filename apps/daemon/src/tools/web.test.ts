import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { PermissionMode } from "@ai-pc-bridge/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuditLogger } from "../audit/logger.js";
import { BridgeError } from "../errors.js";
import { ApprovalQueue } from "../policy/approval-queue.js";
import { EmergencyController } from "../policy/emergency.js";
import { PolicyEngine } from "../policy/engine.js";
import { makeTempDir, removeTempDir } from "../testing/temp.js";
import { createToolContext, executeTool } from "./index.js";
import type { ExtensionBridge, ToolContext, ToolEnforcement } from "./types.js";

interface CallRecord {
  method: string;
  params: Record<string, unknown>;
}

const waitForPending = async (approvals: ApprovalQueue): Promise<string> => {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const [request] = approvals.pending();
    if (request) {
      return request.id;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("审批请求未进入挂起队列");
};

describe("web_* 工具", () => {
  let base = "";
  let work = "";
  let auditDir = "";
  let seq = 0;

  interface Harness {
    ctx: ToolContext;
    calls: CallRecord[];
    approvals?: ApprovalQueue;
  }

  const harness = (
    responses: Record<string, (params: Record<string, unknown>) => unknown>,
    options: { mode?: PermissionMode } = {},
  ): Harness => {
    const calls: CallRecord[] = [];
    const extension: ExtensionBridge = {
      async call(method, params) {
        const record = (params ?? {}) as Record<string, unknown>;
        calls.push({ method, params: record });
        const handler = responses[method];
        if (handler === undefined) {
          throw new BridgeError("WEB_PAGE_ERROR", `测试未预置响应: ${method}`);
        }
        return handler(record);
      },
    };
    if (options.mode === undefined) {
      return {
        ctx: createToolContext([work], {
          snapshotDir: path.join(base, "snapshots"),
          deniedPaths: [],
          extension,
        }),
        calls,
      };
    }
    const approvals = new ApprovalQueue({ defaultCountdownSeconds: 30 });
    const enforcement: ToolEnforcement = {
      policy: new PolicyEngine({ mode: options.mode }),
      approvals,
      emergency: new EmergencyController({ approvals }),
      audit: new AuditLogger({ directory: auditDir }),
      callId: `web-call-${(seq += 1)}`,
    };
    return {
      ctx: createToolContext([work], {
        snapshotDir: path.join(base, "snapshots"),
        deniedPaths: [],
        enforcement,
        extension,
      }),
      calls,
      approvals,
    };
  };

  beforeAll(async () => {
    base = await makeTempDir();
    work = path.join(base, "work");
    auditDir = path.join(base, "audit");
    await mkdir(work, { recursive: true });
  });

  afterAll(async () => {
    if (base) {
      await removeTempDir(base);
    }
  });

  it("未连接扩展时返回 NOT_FOUND", async () => {
    const ctx = createToolContext([work]);
    await expect(executeTool("web_list_tabs", {}, ctx)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("只读模式放行快照，拒绝点击", async () => {
    const { ctx, calls } = harness(
      {
        "web.snapshot": () => ({
          url: "http://127.0.0.1/business.html",
          title: "Mock",
          count: 3,
          truncated: false,
          sensitive: [],
          elements: [{ handle: "e1", kind: "button" }],
        }),
      },
      { mode: "readonly" },
    );
    const snapshot = await executeTool("web_get_dom_snapshot", { tabId: 7 }, ctx);
    expect(snapshot.ok).toBe(true);
    expect(snapshot.summary).toContain("#7");
    expect(calls[0]).toMatchObject({ method: "web.snapshot", params: { tabId: 7 } });

    await expect(
      executeTool("web_click", { tabId: 7, handle: "e1" }, ctx),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(calls.some((record) => record.method === "web.click")).toBe(false);
  });

  it("web_click_at 按可视区坐标点击并透传 allowSensitive", async () => {
    const { ctx, calls } = harness(
      {
        "web.inspect": () => ({ sensitive: [] }),
        "web.click_at": () => ({ detail: "已在 (120, 80) 点击" }),
      },
      { mode: "assist" },
    );
    const result = await executeTool("web_click_at", { tabId: 7, x: 120, y: 80 }, ctx);
    expect(result.ok).toBe(true);
    expect(result.summary).toContain("(120, 80)");
    const click = calls.find((record) => record.method === "web.click_at");
    expect(click?.params).toMatchObject({ tabId: 7, x: 120, y: 80, allowSensitive: false });
  });

  it("web_click_at 在只读模式下被拒绝", async () => {
    const { ctx, calls } = harness({}, { mode: "readonly" });
    await expect(
      executeTool("web_click_at", { tabId: 7, x: 10, y: 20 }, ctx),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(calls.some((record) => record.method === "web.click_at")).toBe(false);
  });

  it("扩展返回的 TAB_NOT_MANAGED 原样透传", async () => {
    const { ctx } = harness(
      {
        "web.inspect": () => {
          throw new BridgeError("TAB_NOT_MANAGED", "标签页 #99 不在「AI 格子」内");
        },
      },
      { mode: "assist" },
    );
    await expect(
      executeTool("web_click", { tabId: 99, handle: "e1" }, ctx),
    ).rejects.toMatchObject({ code: "TAB_NOT_MANAGED" });
  });

  it("敏感页面点击挂起审批，拒绝后不执行", async () => {
    const { ctx, calls, approvals } = harness(
      {
        "web.inspect": () => ({ sensitive: ["payment"] }),
        "web.click": () => ({ detail: "clicked" }),
      },
      { mode: "assist" },
    );
    const pending = executeTool("web_click", { tabId: 5, handle: "e2" }, ctx);
    const id = await waitForPending(approvals!);
    const request = approvals!.find(id);
    expect(request?.actionType).toBe("web.payment");
    expect(request?.summary).toContain("标签页 #5");
    approvals!.resolve(id, "deny", "user", "测试拒绝");
    await expect(pending).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(calls.some((record) => record.method === "web.click")).toBe(false);
  });

  it("敏感页面审批通过后携带 allowSensitive 执行", async () => {
    const { ctx, calls, approvals } = harness(
      {
        "web.inspect": () => ({ sensitive: ["password"] }),
        "web.fill": () => ({ detail: "填入 3 个字符" }),
      },
      { mode: "assist" },
    );
    const pending = executeTool(
      "web_fill_input",
      { tabId: 6, handle: "e3", text: "abc" },
      ctx,
    );
    const id = await waitForPending(approvals!);
    expect(approvals!.find(id)?.actionType).toBe("credential.access");
    approvals!.resolve(id, "approve_once");
    const result = await pending;
    expect(result.ok).toBe(true);
    const fill = calls.find((record) => record.method === "web.fill");
    expect(fill?.params).toMatchObject({ tabId: 6, handle: "e3", text: "abc", allowSensitive: true });
  });

  it("上传文件先经白名单校验：目录外路径直接拒绝", async () => {
    const { ctx } = harness({});
    const outside = path.join(base, "outside.txt");
    await writeFile(outside, "outside", "utf8");
    await expect(
      executeTool("web_upload_file", { tabId: 5, handle: "e4", path: outside }, ctx),
    ).rejects.toMatchObject({ code: "PATH_NOT_ALLOWED" });
  });

  it("上传文件超过 5MB 拒绝", async () => {
    const { ctx } = harness({});
    const big = path.join(work, "big.bin");
    await writeFile(big, Buffer.alloc(5 * 1024 * 1024 + 1, 1));
    await expect(
      executeTool("web_upload_file", { tabId: 5, handle: "e4", path: big }, ctx),
    ).rejects.toMatchObject({ code: "LIMIT_EXCEEDED" });
  });

  it("上传文件在帮我干活模式下强制审批，批准后传输 base64", async () => {
    const content = "hello-upload";
    const { ctx, calls, approvals } = harness(
      {
        "web.inspect": () => ({ sensitive: [] }),
        "web.upload": () => ({ detail: "已注入文件" }),
      },
      { mode: "assist" },
    );
    const file = path.join(work, "note.txt");
    await writeFile(file, content, "utf8");
    const resolved = await ctx.guard.resolveExisting(file);

    const pending = executeTool(
      "web_upload_file",
      { tabId: 8, handle: "e5", path: file },
      ctx,
    );
    const id = await waitForPending(approvals!);
    const request = approvals!.find(id);
    expect(request?.actionType).toBe("web.upload");
    expect(request?.riskLevel).toBe("high");
    approvals!.resolve(id, "approve_once");

    const result = await pending;
    expect(result.ok).toBe(true);
    expect(result.artifacts?.[0]?.path).toBe(resolved);
    const upload = calls.find((record) => record.method === "web.upload");
    const filePayload = upload?.params.file as Record<string, unknown>;
    expect(filePayload.name).toBe("note.txt");
    expect(filePayload.mimeType).toBe("text/plain");
    expect(filePayload.base64).toBe(Buffer.from(content, "utf8").toString("base64"));
  });

  it("web_open_tab 透传扩展返回的标签页信息", async () => {
    const { ctx, calls } = harness({
      "web.open_tab": () => ({
        tabId: 12,
        url: "http://127.0.0.1/business.html",
        title: "Mock",
        groupId: 3,
      }),
    });
    const result = await executeTool(
      "web_open_tab",
      { url: "http://127.0.0.1/business.html" },
      ctx,
    );
    expect(result.summary).toContain("#12");
    expect(calls[0]?.method).toBe("web.open_tab");
    expect(calls[0]?.params).toMatchObject({ active: true });
  });

  it("web_screenshot 返回图片载荷且摘要不含 base64", async () => {
    const base64 = Buffer.from("fake-png").toString("base64");
    const { ctx, calls } = harness({
      "web.screenshot": () => ({
        tabId: 7,
        url: "http://127.0.0.1/business.html",
        title: "业务页面",
        mimeType: "image/png",
        base64,
      }),
    });
    const result = await executeTool("web_screenshot", { tabId: 7 }, ctx);
    expect(result.ok).toBe(true);
    expect(result.summary).toContain("标签页 #7");
    expect(result.summary).toContain("业务页面");
    expect(result.summary).not.toContain(base64);
    expect(result.images).toHaveLength(1);
    expect(result.images?.[0]).toMatchObject({
      mimeType: "image/png",
      base64,
      sizeBytes: 8,
    });
    expect(calls[0]).toMatchObject({ method: "web.screenshot", params: { tabId: 7 } });
  });

  it("web_screenshot 扩展未返回图像时报 WEB_PAGE_ERROR", async () => {
    const { ctx } = harness({
      "web.screenshot": () => ({ tabId: 7, mimeType: "image/png", base64: "" }),
    });
    await expect(executeTool("web_screenshot", { tabId: 7 }, ctx)).rejects.toMatchObject({
      code: "WEB_PAGE_ERROR",
    });
  });
});
