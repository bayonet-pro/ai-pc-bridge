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

  it("声明为状态说明，要求模型待命而非开始执行", () => {
    const prompt = buildProtocolPrompt(TOOLS);
    expect(prompt).toContain("非任务说明");
    expect(prompt).toContain("不要调用工具");
    expect(prompt).toContain("等待指令");
    expect(prompt).toContain("不要揣测用户还没提出的问题");
  });

  it("写入权限档位与授权目录状态", () => {
    const prompt = buildProtocolPrompt(TOOLS, {
      mode: "readonly",
      whitelist: ["C:\\docs", "D:\\data"],
    });
    expect(prompt).toContain("只看");
    expect(prompt).toContain("2 个");
    expect(prompt).toContain("当前档位不可用");
  });

  it("注册 fs_read_image 并明确禁止用 fs_read_text 读图", () => {
    const prompt = buildProtocolPrompt([
      { name: "fs_read_image", riskLevel: "low", readOnly: true },
      { name: "fs_read_text", riskLevel: "low", readOnly: true },
    ]);
    expect(prompt).toContain("- fs_read_image：args");
    expect(prompt).toContain("附件回填");
    expect(prompt).toContain("读取本地图片必须调用 fs_read_image");
    expect(prompt).toContain("不要用 fs_read_text");
  });

  it("注册 web_screenshot 并明确截网页不要用 desktop_screenshot", () => {
    const prompt = buildProtocolPrompt([
      { name: "web_screenshot", riskLevel: "low", readOnly: true },
      { name: "desktop_screenshot", riskLevel: "low", readOnly: true },
    ]);
    expect(prompt).toContain("- web_screenshot：args");
    expect(prompt).toContain("截网页请用它，不要用 desktop_screenshot");
    expect(prompt).toContain("看图用 web_screenshot");
    expect(prompt).toContain("目标为浏览器窗口会被直接拒绝");
  });

  it("注册 web_click_at 并给出 canvas 坐标点击流程", () => {
    const prompt = buildProtocolPrompt([
      { name: "web_click_at", riskLevel: "medium", readOnly: false },
      { name: "web_screenshot", riskLevel: "low", readOnly: true },
      { name: "desktop_click_at", riskLevel: "high", readOnly: false },
    ]);
    expect(prompt).toContain("web_click_at");
    expect(prompt).toContain("按网页可视区 CSS 像素坐标点击");
    expect(prompt).toContain("canvas");
    expect(prompt).toContain("会被直接拒绝");
    expect(prompt).toContain("截图尺寸与可视区不同按比例换算");
    expect(prompt).toContain("网页请用 web_click_at");
  });

  it("无授权目录时给出明确提示", () => {
    const prompt = buildProtocolPrompt(TOOLS, { mode: "assist", whitelist: [] });
    expect(prompt).toContain("暂无");
  });
});
