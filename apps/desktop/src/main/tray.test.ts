import { describe, expect, it, vi } from "vitest";
import type { DesktopSnapshot } from "../shared/ipc.js";
import { buildTrayMenu, trayTooltip } from "./tray.js";

const baseSnapshot = (patch: Partial<DesktopSnapshot> = {}): DesktopSnapshot => ({
  status: "connected",
  mode: "assist",
  whitelist: ["D:\\work"],
  emergency: { triggered: false },
  extensionOnline: false,
  desktopClients: 1,
  runtime: { port: 12345, pid: 42 },
  token: "a".repeat(64),
  hotkey: { accelerator: "CommandOrControl+Shift+X", registered: true },
  autoLaunch: false,
  autoApproveHighRisk: false,
  pendingApprovals: [],
  steps: [],
  audit: [],
  ...patch,
});

const handlers = {
  setMode: vi.fn(),
  openPanel: vi.fn(),
  emergencyStop: vi.fn(),
  emergencyReset: vi.fn(),
  quit: vi.fn(),
};

describe("托盘菜单", () => {
  it("显示当前权限档位与三档切换项", () => {
    const menu = buildTrayMenu(baseSnapshot(), handlers);
    expect(menu[0]?.label).toContain("帮我干活");
    const modes = menu.filter((item) => item.type === "radio");
    expect(modes.map((item) => item.label)).toEqual(["只看", "帮我干活", "完全放手"]);
    expect(modes.filter((item) => item.checked)).toHaveLength(1);
  });

  it("包含扩展在线状态、打开主面板与退出", () => {
    const menu = buildTrayMenu(baseSnapshot({ extensionOnline: true }), handlers);
    expect(menu.some((item) => item.label === "浏览器扩展：在线")).toBe(true);
    expect(menu.some((item) => item.label === "打开主面板")).toBe(true);
    expect(menu.at(-1)?.label).toBe("退出");
  });

  it("未急停时提供紧急停止，急停后切换为解除急停", () => {
    const normal = buildTrayMenu(baseSnapshot(), handlers);
    const stopItem = normal.find((item) => item.label?.startsWith("紧急停止"));
    expect(stopItem?.label).toContain("CommandOrControl+Shift+X");

    const emergency = buildTrayMenu(
      baseSnapshot({ emergency: { triggered: true, since: "2026-01-01T00:00:00.000Z" } }),
      handlers,
    );
    expect(emergency.some((item) => item.label === "解除急停")).toBe(true);
    expect(emergency.some((item) => item.label?.startsWith("紧急停止"))).toBe(false);
  });

  it("点击菜单项会触发对应回调", () => {
    const menu = buildTrayMenu(baseSnapshot(), handlers);
    const openItem = menu.find((item) => item.label === "打开主面板");
    openItem?.click?.(undefined as never, undefined as never, undefined as never);
    expect(handlers.openPanel).toHaveBeenCalled();

    const quitItem = menu.at(-1);
    quitItem?.click?.(undefined as never, undefined as never, undefined as never);
    expect(handlers.quit).toHaveBeenCalled();
  });

  it("托盘提示包含权限与连接状态", () => {
    expect(trayTooltip(baseSnapshot())).toBe("AI PC Bridge · 帮我干活 · 已连接");
    expect(trayTooltip(baseSnapshot({ status: "unconfigured" }))).toContain("未配置白名单");
    expect(
      trayTooltip(baseSnapshot({ emergency: { triggered: true, since: "2026-01-01T00:00:00.000Z" } })),
    ).toContain("急停中");
  });
});
