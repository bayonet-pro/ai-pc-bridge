import { describe, expect, it } from "vitest";
import { isChatOfficeContext, isExternalSendTarget, matchSendControl } from "./send-detect.js";

describe("聊天/办公软件发送控件识别", () => {
  it("识别中文与英文发送类控件名", () => {
    expect(matchSendControl({ controlName: "发送" })).toBe(true);
    expect(matchSendControl({ controlName: "发送(&S)" })).toBe(true);
    expect(matchSendControl({ controlName: "发送消息" })).toBe(true);
    expect(matchSendControl({ controlName: "Send" })).toBe(true);
    expect(matchSendControl({ controlName: "Send message" })).toBe(true);
    expect(matchSendControl({ automationId: "sendButton" })).toBe(true);
  });

  it("不把普通控件误判为发送", () => {
    expect(matchSendControl({ controlName: "保存" })).toBe(false);
    expect(matchSendControl({ controlName: "Sender name" })).toBe(false);
    expect(matchSendControl({ controlName: "设置" })).toBe(false);
  });

  it("通过进程名或窗口标题识别聊天/办公上下文", () => {
    expect(isChatOfficeContext({ processName: "WeChat.exe" })).toBe(true);
    expect(isChatOfficeContext({ processName: "DingTalk.exe" })).toBe(true);
    expect(isChatOfficeContext({ processName: "OUTLOOK.EXE" })).toBe(true);
    expect(isChatOfficeContext({ windowTitle: "飞书 - 工作台" })).toBe(true);
    expect(isChatOfficeContext({ processName: "notepad.exe", windowTitle: "无标题 - 记事本" })).toBe(
      false,
    );
  });

  it("仅在聊天/办公上下文中把发送控件升级为 external_send 红线", () => {
    expect(
      isExternalSendTarget({
        controlName: "发送",
        processName: "WeChat.exe",
        windowTitle: "微信",
      }),
    ).toBe(true);
    expect(
      isExternalSendTarget({
        controlName: "发送",
        processName: "notepad.exe",
        windowTitle: "无标题 - 记事本",
      }),
    ).toBe(false);
    expect(
      isExternalSendTarget({
        controlName: "保存",
        processName: "WeChat.exe",
        windowTitle: "微信",
      }),
    ).toBe(false);
  });
});
