import { describe, expect, it } from "vitest";
import { parseCallBlocks } from "./call-block.js";
import type { ParsedCall } from "./call-block.js";
import { buildResultMessage, collectImages, imageToFile } from "./result.js";
import type { ExecuteImage } from "./result.js";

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

  it("图片载荷不会把 base64 写进文本结果，并列出附件", () => {
    const image: ExecuteImage = {
      fileName: "pixel.png",
      mimeType: "image/png",
      base64: "QUJDRA==",
      sizeBytes: 4,
    };
    const message = buildResultMessage([
      {
        call: call("fs_read_image", { path: "D:/pixel.png" }),
        result: {
          ok: true,
          summary: "读取图片 pixel.png（4 B，image/png）",
          data: { ...image },
          images: [image],
        },
      },
    ]);
    expect(message).not.toContain("QUJDRA==");
    expect(message).toContain("pixel.png");
    expect(message).toContain("图片已作为附件一并发送");
    const body = message.split("```pc-bridge-result\n")[1]?.split("\n```")[0] ?? "";
    const payload = JSON.parse(body) as {
      data: { base64: string };
      attachments: string[];
    };
    expect(payload.data.base64).toContain("已省略");
    expect(payload.attachments).toEqual(["pixel.png"]);
  });

  it("collectImages 支持 data.image 并去重", () => {
    const image: ExecuteImage = {
      fileName: "shot.png",
      mimeType: "image/png",
      base64: "QUJDRA==",
      sizeBytes: 4,
    };
    const images = collectImages([
      { result: { ok: true, data: { image } } },
      { result: { ok: true, images: [image] } },
      { result: { ok: true, images: [{ ...image, base64: "" }] } },
    ]);
    expect(images).toHaveLength(1);
    expect(images[0]?.fileName).toBe("shot.png");
  });

  it("imageToFile 还原可注入的文件对象", () => {
    const file = imageToFile({
      fileName: "a.png",
      mimeType: "image/png",
      base64: "QUJDRA==",
      sizeBytes: 4,
    });
    expect(file).not.toBeNull();
    expect(file?.name).toBe("a.png");
    expect(file?.type).toBe("image/png");
    expect(file?.size).toBe(4);
  });

  it("结果消息可被解析器识别为非调用块", () => {
    const message = buildResultMessage([
      { call: call("fs_list_dir"), result: { ok: true, summary: "ok" } },
    ]);
    expect(parseCallBlocks(message).calls).toHaveLength(0);
  });
});
