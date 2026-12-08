import { describe, expect, it } from "vitest";
import type { KeyValueStorage } from "../protocol/state.js";
import { AI_GROUP_COLOR, AI_GROUP_TITLE, MANAGED_TABS_KEY, TabRegistry } from "./tabs.js";
import type { TabLike, TabsApi } from "./tabs.js";

function memoryStorage(seed: Record<string, unknown> = {}): KeyValueStorage & {
  data: Map<string, unknown>;
} {
  const data = new Map<string, unknown>(Object.entries(seed));
  return {
    data,
    async get<T>(key: string): Promise<T | undefined> {
      return data.get(key) as T | undefined;
    },
    async set(key: string, value: unknown): Promise<void> {
      data.set(key, value);
    },
  };
}

function fakeTabs() {
  const tabs = new Map<number, TabLike>();
  const groups = new Map<number, { title: string; color: string }>();
  let tabSeq = 100;
  let groupSeq = 1;
  const api: TabsApi = {
    async get(tabId) {
      const tab = tabs.get(tabId);
      if (tab === undefined) {
        throw new Error(`No tab with id: ${tabId}`);
      }
      return { ...tab };
    },
    async create({ url, active }) {
      tabSeq += 1;
      const tab: TabLike = {
        id: tabSeq,
        url,
        title: `tab-${tabSeq}`,
        active: active === true,
        groupId: -1,
      };
      tabs.set(tabSeq, tab);
      return { ...tab };
    },
    async group({ tabIds, groupId }) {
      const id = groupId ?? (groupSeq += 1);
      if (!groups.has(id)) {
        groups.set(id, { title: "", color: "grey" });
      }
      for (const tabId of tabIds) {
        const tab = tabs.get(tabId);
        if (tab !== undefined) {
          tab.groupId = id;
        }
      }
      return id;
    },
    async updateGroup(groupId, options) {
      const group = groups.get(groupId);
      if (group === undefined) {
        throw new Error(`No group: ${groupId}`);
      }
      if (options.title !== undefined) {
        group.title = options.title;
      }
      if (options.color !== undefined) {
        group.color = options.color;
      }
    },
    async queryGroups({ title }) {
      return [...groups.entries()]
        .filter(([, group]) => title === undefined || group.title === title)
        .map(([id]) => ({ id }));
    },
  };
  return { api, tabs, groups };
}

describe("TabRegistry", () => {
  it("打开标签页时创建高亮的「AI 格子」分组并持久化", async () => {
    const storage = memoryStorage();
    const { api, groups } = fakeTabs();
    const registry = new TabRegistry(storage, api);

    const info = await registry.openTab("http://127.0.0.1/business.html", true);
    expect(info.tabId).toBe(101);
    expect(info.groupId).toBe(2);
    const group = groups.get(2);
    expect(group).toEqual({ title: AI_GROUP_TITLE, color: AI_GROUP_COLOR });
    expect(storage.data.get(MANAGED_TABS_KEY)).toEqual([{ tabId: 101, groupId: 2 }]);
    expect(registry.has(101)).toBe(true);
  });

  it("重复打开时复用已有分组", async () => {
    const storage = memoryStorage();
    const { api, groups } = fakeTabs();
    const registry = new TabRegistry(storage, api);

    const first = await registry.openTab("http://127.0.0.1/business.html", true);
    const second = await registry.openTab("http://127.0.0.1/sensitive.html", false);
    expect(second.groupId).toBe(first.groupId);
    expect(groups.size).toBe(1);
    expect((await registry.list()).map((item) => item.tabId)).toEqual([101, 102]);
  });

  it("拒绝操作不在格子内的标签页", async () => {
    const { api } = fakeTabs();
    const registry = new TabRegistry(memoryStorage(), api);
    await expect(registry.assertManaged(999)).rejects.toMatchObject({
      code: "TAB_NOT_MANAGED",
    });
  });

  it("标签页被关闭后拒绝操作并清理记录", async () => {
    const storage = memoryStorage();
    const { api, tabs } = fakeTabs();
    const registry = new TabRegistry(storage, api);
    const info = await registry.openTab("http://127.0.0.1/business.html", true);
    tabs.delete(info.tabId);

    await expect(registry.assertManaged(info.tabId)).rejects.toMatchObject({
      code: "TAB_NOT_MANAGED",
    });
    expect(registry.has(info.tabId)).toBe(false);
    expect(storage.data.get(MANAGED_TABS_KEY)).toEqual([]);
  });

  it("标签页被移出分组后拒绝操作", async () => {
    const { api, tabs } = fakeTabs();
    const registry = new TabRegistry(memoryStorage(), api);
    const info = await registry.openTab("http://127.0.0.1/business.html", true);
    const tab = tabs.get(info.tabId);
    if (tab === undefined) {
      throw new Error("测试标签页缺失");
    }
    tab.groupId = -1;

    await expect(registry.assertManaged(info.tabId)).rejects.toMatchObject({
      code: "TAB_NOT_MANAGED",
    });
    expect(registry.has(info.tabId)).toBe(false);
  });

  it("加载持久化状态时剔除已失效的标签页", async () => {
    const { api } = fakeTabs();
    const storage = memoryStorage({
      [MANAGED_TABS_KEY]: [
        { tabId: 101, groupId: 1 },
        { tabId: 202, groupId: 1 },
      ],
    });
    const registry = new TabRegistry(storage, api);
    await registry.load();
    expect(registry.has(101)).toBe(false);
    expect(registry.has(202)).toBe(false);
    expect(storage.data.get(MANAGED_TABS_KEY)).toEqual([]);
  });
});
