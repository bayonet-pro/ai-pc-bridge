import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_EMERGENCY_ACCELERATOR,
  isReservedAccelerator,
  registerEmergencyHotkey,
  resolveAccelerator,
} from "./hotkey.js";

describe("全局急停快捷键", () => {
  it("默认使用 CommandOrControl+Shift+X", () => {
    expect(DEFAULT_EMERGENCY_ACCELERATOR).toBe("CommandOrControl+Shift+X");
    expect(resolveAccelerator(undefined)).toBe(DEFAULT_EMERGENCY_ACCELERATOR);
  });

  it("拒绝 Windows 保留的 Ctrl+Shift+Esc 并回退到默认组合", () => {
    expect(isReservedAccelerator("CommandOrControl+Shift+Esc")).toBe(true);
    expect(isReservedAccelerator("Ctrl+Shift+Escape")).toBe(true);
    expect(isReservedAccelerator("Alt+F4")).toBe(true);
    expect(resolveAccelerator("CommandOrControl+Shift+Esc")).toBe(DEFAULT_EMERGENCY_ACCELERATOR);
    expect(isReservedAccelerator("CommandOrControl+Shift+X")).toBe(false);
  });

  it("注册成功时返回已注册状态", () => {
    const register = vi.fn(() => true);
    const onTrigger = vi.fn();
    const state = registerEmergencyHotkey(undefined, register, onTrigger);
    expect(register).toHaveBeenCalledWith(DEFAULT_EMERGENCY_ACCELERATOR, onTrigger);
    expect(state).toEqual({ accelerator: DEFAULT_EMERGENCY_ACCELERATOR, registered: true });
  });

  it("注册失败时给出降级提示", () => {
    const state = registerEmergencyHotkey(
      undefined,
      () => false,
      () => undefined,
    );
    expect(state.registered).toBe(false);
    expect(state.message).toContain(DEFAULT_EMERGENCY_ACCELERATOR);
  });

  it("注册抛错时不崩溃并给出原因", () => {
    const state = registerEmergencyHotkey(
      undefined,
      () => {
        throw new Error("已被占用");
      },
      () => undefined,
    );
    expect(state.registered).toBe(false);
    expect(state.message).toContain("已被占用");
  });
});
