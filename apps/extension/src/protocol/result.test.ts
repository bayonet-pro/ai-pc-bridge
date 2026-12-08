import { describe, expect, it } from "vitest";
import { parseCallBlocks } from "./call-block.js";
import type { ParsedCall } from "./call-block.js";
import { buildResultMessage } from "./result.js";

function call(tool: string, args: Record<string, unknown> = {}): ParsedCall {
  const raw = `\`\`\`pc-bridge-call\n${JSON.stringify({ tool, args })}\n\`\`\``;
  const parsed = parseCallBlocks(raw).calls[0];
  if (parsed === undefined) {
    throw new Error("测试数据解析失败");
  }
  return parsed;
}

describe("buildResultMessage", () => {
  it("单个结果输出单个对象并带围栏标记", () => {
    const message = buildResultMessage([
      { call: call("fs_list_dir", { path: "D:/data" }), result: { ok: true, summary: "共 3 项", data: { entries: [1, 2, 3] } } },
    ]);
    expect(message).toContain("```pc-bridge-result");
    const body = message.split("```pc-bridge-result\n")[1]?.split("\n```")[0] ?? "";
    const payload = JSON.parse(body) as Record<string, unknown>;
    expect(payload.tool).toBe("fs_list_dir");
    expect(payload.ok).toBe(true);
    expect(payload.summary).toBe("共 3 项");
    expect(payload.data).toEqual({ entries: [1, 2, 3] });
  });

  it("多个结果输出数组", () => {
    const message = buildResultMessage([
      { call: call("fs_list_dir"), result: { ok: true, summary: "a" } },
      { call: call("fs_read_text"), result: { ok: true, summary: "b" } },
    ]);
    const body = message.split("```pc-bridge-result\n")[1]?.split("\n```")[0] ?? "";
    const payload = JSON.parse(body) as Array<Record<string, unknown>>;
    expect(Array.isArray(payload)).toBe(true);
    expect(payload.map((item) => item.tool)).toEqual(["fs_list_dir", "fs_read_text"]);
  });

  it("失败结果只回传错误码与消息", () => {
    const message = buildResultMessage([
      {
        call: call("shell_run", { command: "rm -rf /" }),
        result: { ok: false, error: { code: "PERMISSION_DENIED", message: "被拒绝" } },
      },
    ]);
    const body = message.split("```pc-bridge-result\n")[1]?.split("\n```")[0] ?? "";
    const payload = JSON.parse(body) as Record<string, unknown>;
    expect(payload.ok).toBe(false);
    expect(payload.error).toEqual({ code: "PERMISSION_DENIED", message: "被拒绝" });
    expect(payload.data).toBeUndefined();
  });

  it("超大 data 被截断为字符串并标记", () => {
    const big = { content: "x".repeat(10_000) };
    const message = buildResultMessage([
      { call: call("fs_read_text"), result: { ok: true, summary: "读取成功", data: big } },
    ]);
    const body = message.split("```pc-bridge-result\n")[1]?.split("\n```")[0] ?? "";
    const payload = JSON.parse(body) as { data: string };
    expect(typeof payload.data).toBe("string");
    expect(payload.data).toContain("数据过大已截断");
  });

  it("结果消息可被解析器识别为非调用块", () => {
    const message = buildResultMessage([
      { call: call("fs_list_dir"), result: { ok: true, summary: "ok" } },
    ]);
    expect(parseCallBlocks(message).calls).toHaveLength(0);
  });
});
