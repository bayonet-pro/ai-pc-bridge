import { describe, expect, it } from "vitest";
import { MemoryStorage, RELAY_STATE_KEY, RelayStateStore } from "./state.js";
import type { KeyValueStorage } from "./state.js";

describe("RelayStateStore", () => {
  it("未加载时返回默认值，加载后读取持久化内容", async () => {
    const storage = new MemoryStorage();
    await storage.set(RELAY_STATE_KEY, {
      ledger: ["conv|abc"],
      rounds: { conv: 3 },
      paused: true,
    });
    const store = new RelayStateStore(storage);
    expect(store.paused).toBe(false);
    await store.load();
    expect(store.paused).toBe(true);
    expect(store.isProcessed("conv|abc")).toBe(true);
    expect(store.getRounds("conv")).toBe(3);
  });

  it("损坏的持久化数据被安全归一化", async () => {
    const storage = new MemoryStorage();
    await storage.set(RELAY_STATE_KEY, { ledger: ["ok", 42], rounds: { a: -1, b: 2.5, c: 4 }, paused: "yes" });
    const store = new RelayStateStore(storage);
    await store.load();
    expect(store.isProcessed("ok")).toBe(true);
    expect(store.isProcessed("42")).toBe(false);
    expect(store.getRounds("a")).toBe(0);
    expect(store.getRounds("b")).toBe(0);
    expect(store.getRounds("c")).toBe(4);
    expect(store.paused).toBe(false);
  });

  it("去重台账按最近使用排序并裁剪到上限", async () => {
    const store = new RelayStateStore(new MemoryStorage(), { limit: 3 });
    await store.load();
    for (const key of ["a", "b", "c", "d"]) {
      await store.markProcessed(key);
    }
    expect(store.isProcessed("a")).toBe(false);
    expect(store.isProcessed("b")).toBe(true);
    await store.markProcessed("b");
    expect(store.isProcessed("b")).toBe(true);
    expect(store.isProcessed("c")).toBe(true);
    expect(store.isProcessed("d")).toBe(true);
  });

  it("状态写入后可被新实例读取（刷新页面不丢去重记录）", async () => {
    const storage: KeyValueStorage = new MemoryStorage();
    const first = new RelayStateStore(storage);
    await first.load();
    await first.markProcessed("conv|fp1");
    await first.setRounds("conv", 2);
    await first.setPaused(true);

    const second = new RelayStateStore(storage);
    await second.load();
    expect(second.isProcessed("conv|fp1")).toBe(true);
    expect(second.getRounds("conv")).toBe(2);
    expect(second.paused).toBe(true);
  });

  it("clear(conversation) 只清理该会话，clear() 清空全部", async () => {
    const store = new RelayStateStore(new MemoryStorage());
    await store.load();
    await store.markProcessed("conv1|fp");
    await store.markProcessed("conv2|fp");
    await store.setRounds("conv1", 5);
    await store.setRounds("conv2", 6);
    await store.setPaused(true);

    await store.clear("conv1");
    expect(store.isProcessed("conv1|fp")).toBe(false);
    expect(store.isProcessed("conv2|fp")).toBe(true);
    expect(store.getRounds("conv1")).toBe(0);
    expect(store.getRounds("conv2")).toBe(6);
    expect(store.paused).toBe(true);

    await store.clear();
    expect(store.isProcessed("conv2|fp")).toBe(false);
    expect(store.getRounds("conv2")).toBe(0);
    expect(store.paused).toBe(false);
  });

  it("持久化失败不影响内存状态", async () => {
    const failing: KeyValueStorage = {
      get: async () => undefined,
      set: async () => {
        throw new Error("存储不可用");
      },
    };
    const store = new RelayStateStore(failing);
    await store.load();
    await store.markProcessed("conv|fp");
    expect(store.isProcessed("conv|fp")).toBe(true);
  });
});
