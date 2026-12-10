import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ConfigStore, DEFAULT_CONFIG, normalizeConfig } from "./config-store.js";

const dirs: string[] = [];

const makeStore = async (): Promise<ConfigStore> => {
  const dir = await mkdtemp(path.join(tmpdir(), "desktop-config-"));
  dirs.push(dir);
  return new ConfigStore(path.join(dir, "desktop-config.json"));
};

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("DesktopConfig", () => {
  it("配置文件不存在时返回默认值", async () => {
    const store = await makeStore();
    const config = await store.load();
    expect(config).toEqual(DEFAULT_CONFIG);
  });

  it("持久化后再次启动可恢复白名单与权限档位", async () => {
    const store = await makeStore();
    await store.save({
      mode: "auto",
      whitelist: ["D:\\work"],
      emergencyAccelerator: "CommandOrControl+Shift+X",
      gatewayPort: 47821,
      gatewayToken: "a".repeat(64),
      autoApproveHighRisk: true,
    });

    const reopened = new ConfigStore(store.path);
    const restored = await reopened.load();
    expect(restored.mode).toBe("auto");
    expect(restored.whitelist).toEqual(["D:\\work"]);
    expect(restored.gatewayPort).toBe(47821);
    expect(restored.gatewayToken).toBe("a".repeat(64));
    expect(restored.autoApproveHighRisk).toBe(true);
  });

  it("高危自动通过默认关闭，非法值回退为关闭", async () => {
    const store = await makeStore();
    expect((await store.load()).autoApproveHighRisk).toBe(false);
    const config = normalizeConfig({ autoApproveHighRisk: "yes" });
    expect(config.autoApproveHighRisk).toBe(false);
  });

  it("写入内容为可读 JSON", async () => {
    const store = await makeStore();
    await store.update({ mode: "readonly" });
    const raw = JSON.parse(await readFile(store.path, "utf8")) as { mode: string };
    expect(raw.mode).toBe("readonly");
  });

  it("非法字段与保留快捷键会被纠正", () => {
    const config = normalizeConfig({
      mode: "superuser",
      whitelist: ["D:\\a", "D:\\a", "  ", 42],
      emergencyAccelerator: "Ctrl+Shift+Esc",
    });
    expect(config.mode).toBe(DEFAULT_CONFIG.mode);
    expect(config.whitelist).toEqual(["D:\\a"]);
    expect(config.emergencyAccelerator).toBe("CommandOrControl+Shift+X");
  });

  it("配对端口与 Token 非法时回退为 null", () => {
    const config = normalizeConfig({
      gatewayPort: 70000,
      gatewayToken: "not-hex",
    });
    expect(config.gatewayPort).toBeNull();
    expect(config.gatewayToken).toBeNull();
  });
});
