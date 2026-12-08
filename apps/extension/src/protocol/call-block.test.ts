import { describe, expect, it } from "vitest";
import {
  CALL_FENCE,
  containsCallBlock,
  extractCallBlocks,
  fingerprintBlock,
  hasIncompleteCallBlock,
  parseCallBlocks,
  stripCallBlocks,
} from "./call-block.js";

function block(body: string, fence = "```"): string {
  return `${fence}${CALL_FENCE}\n${body}\n${fence}`;
}

describe("parseCallBlocks", () => {
  it("解析单个调用块", () => {
    const text = `我先看看目录。\n\n${block('{ "tool": "fs_list_dir", "args": { "path": "D:/data" } }')}\n`;
    const { calls, invalid } = parseCallBlocks(text);
    expect(invalid).toHaveLength(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.tool).toBe("fs_list_dir");
    expect(calls[0]?.args).toEqual({ path: "D:/data" });
    expect(calls[0]?.index).toBe(0);
  });

  it("忽略普通围栏代码块与裸尖括号标签", () => {
    const text = [
      "```json",
      '{ "tool": "fs_list_dir" }',
      "```",
      "<pc-bridge-call>{\"tool\":\"fs_list_dir\"}</pc-bridge-call>",
    ].join("\n");
    expect(parseCallBlocks(text).calls).toHaveLength(0);
    expect(containsCallBlock(text)).toBe(false);
  });

  it("支持四个反引号与 CRLF 换行", () => {
    const text = block('{ "tool": "fs_read_text", "args": {} }', "````").replace(/\n/g, "\r\n");
    const { calls } = parseCallBlocks(text);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.tool).toBe("fs_read_text");
  });

  it("args 缺省时视为空对象", () => {
    const { calls } = parseCallBlocks(block('{ "tool": "fs_list_dir" }'));
    expect(calls[0]?.args).toEqual({});
  });

  it("收集非法块并给出原因", () => {
    const text = [
      block("{ not json }"),
      block('[1, 2, 3]'),
      block('{ "args": {} }'),
      block('{ "tool": "x", "args": [] }'),
    ].join("\n\n");
    const { calls, invalid } = parseCallBlocks(text);
    expect(calls).toHaveLength(0);
    expect(invalid.map((item) => item.reason)).toEqual([
      "调用块内容不是合法 JSON",
      "调用块必须是 JSON 对象",
      "缺少 tool 字段",
      "args 必须是 JSON 对象",
    ]);
  });

  it("多个调用块按顺序编号", () => {
    const text = [block('{ "tool": "a", "args": {} }'), block('{ "tool": "b", "args": {} }')].join(
      "\n",
    );
    const { calls } = parseCallBlocks(text);
    expect(calls.map((call) => [call.tool, call.index])).toEqual([
      ["a", 0],
      ["b", 1],
    ]);
  });

  it("指纹对同一块稳定、对不同块不同", () => {
    const raw = block('{ "tool": "fs_list_dir", "args": {} }');
    expect(fingerprintBlock(raw, 0)).toBe(fingerprintBlock(raw, 0));
    expect(fingerprintBlock(raw, 0)).not.toBe(fingerprintBlock(raw, 1));
    expect(fingerprintBlock(raw, 0)).not.toBe(
      fingerprintBlock(block('{ "tool": "fs_read_text", "args": {} }'), 0),
    );
  });
});

describe("辅助函数", () => {
  it("extractCallBlocks 只返回合法块", () => {
    const text = `${block("{ bad }")}\n${block('{ "tool": "ok", "args": {} }')}`;
    expect(extractCallBlocks(text).map((call) => call.tool)).toEqual(["ok"]);
  });

  it("stripCallBlocks 移除调用块并压缩空行", () => {
    const text = `前言\n\n${block('{ "tool": "x", "args": {} }')}\n\n后记`;
    expect(stripCallBlocks(text)).toBe("前言\n\n后记");
  });

  it("hasIncompleteCallBlock 识别未闭合的调用块", () => {
    expect(hasIncompleteCallBlock(`\`\`\`${CALL_FENCE}\n{ "tool": "x"`)).toBe(true);
    expect(hasIncompleteCallBlock(block('{ "tool": "x", "args": {} }'))).toBe(false);
  });
});
