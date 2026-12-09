import { describe, expect, it } from "vitest";
import { parseCallBlocks } from "./call-block.js";
import { buildProtocolPrompt } from "./prompt.js";

const TOOLS = [
  { name: "fs_list_dir", riskLevel: "low", readOnly: true },
  { name: "fs_write_text", riskLevel: "high", readOnly: false },
];

describe("buildProtocolPrompt", () => {
  it("包含围栏语言标记与工具清单", () => {
    const prompt = buildProtocolPrompt(TOOLS);
    expect(prompt).toContain("```pc-bridge-call");
    expect(prompt).toContain("```pc-bridge-result");
    expect(prompt).toContain("- fs_list_dir：args");
    expect(prompt).toContain("写操作");
    expect(prompt).toContain("最推荐的方案");
    expect(prompt).not.toContain("<pc-bridge-call>");
  });

  it("引导词中的示例调用块可被解析器识别", () => {
    const prompt = buildProtocolPrompt(TOOLS);
    const { calls } = parseCallBlocks(prompt);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.tool).toBe("工具名");
  });

  it("未知工具只列出名称", () => {
    const prompt = buildProtocolPrompt([{ name: "custom_tool" }]);
    expect(prompt).toContain("- custom_tool");
    expect(prompt).not.toContain("- custom_tool：args");
  });
});
