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
  const calls: string[] = [];
  let captureError: Error | null = null;
  const captureFailures: Error[] = [];
  let tabSeq = 100;
  let groupSeq = 1;
  const activate = (tab: TabLike): void => {
    for (const other of tabs.values()) {
      if (other.windowId === tab.windowId) {
        other.active = false;
      }
    }
    tab.active = true;
  };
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
        active: false,
        groupId: -1,
        windowId: 1,
      };
      tabs.set(tabSeq, tab);
      if (active === true) {
        activate(tab);
      }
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
    async update(tabId, props) {
      const tab = tabs.get(tabId);
      if (tab === undefined) {
        throw new Error(`No tab with id: ${tabId}`);
      }
      if (props.active === true) {
        activate(tab);
      }
      calls.push(`update:${tabId}`);
      return { ...tab };
    },
    async queryActive(windowId) {
      return [...tabs.values()].find(
        (tab) => tab.windowId === windowId && tab.active === true,
      );
    },
    async captureVisibleTab(windowId) {
      const activeIds = [...tabs.values()]
        .filter((tab) => tab.windowId === windowId && tab.active === true)
        .map((tab) => tab.id)
        .join(",");
      calls.push(`capture:${windowId}:${activeIds}`);
      if (captureError !== null) {
        throw captureError;
      }
      const nextFailure = captureFailures.shift();
      if (nextFailure !== undefined) {
        throw nextFailure;
      }
      return "data:image/png;base64,ZmFrZQ==";
    },
  };
  return {
    api,
    tabs,
    groups,
    calls,
    setCaptureError(error: Error | null) {
      captureError = error;
    },
    setCaptureFailures(errors: Error[]) {
      captureFailures.push(...errors);
    },
  };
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

  it("截取非活动标签页时临时激活并在截图后切回原标签", async () => {
    const { api, tabs, calls } = fakeTabs();
    tabs.set(55, {
      id: 55,
      url: "https://example.com",
      title: "个人标签页",
      active: true,
      windowId: 1,
    });
    const registry = new TabRegistry(memoryStorage(), api, async () => {});
    const info = await registry.openTab("http://127.0.0.1/business.html", false);

    const shot = await registry.captureScreenshot(info.tabId);

    expect(shot.mimeType).toBe("image/png");
    expect(shot.base64).toBe("ZmFrZQ==");
    expect(calls).toEqual([`update:${info.tabId}`, `capture:1:${info.tabId}`, "update:55"]);
    expect(tabs.get(55)?.active).toBe(true);
  });

  it("截取已在前台的标签页时不切换标签", async () => {
    const { api, calls } = fakeTabs();
    const registry = new TabRegistry(memoryStorage(), api, async () => {});
    const info = await registry.openTab("http://127.0.0.1/business.html", true);

    await registry.captureScreenshot(info.tabId);

    expect(calls).toEqual([`capture:1:${info.tabId}`]);
  });

  it("截图失败时报错并切回原标签", async () => {
    const { api, tabs, calls, setCaptureError } = fakeTabs();
    tabs.set(55, {
      id: 55,
      url: "https://example.com",
      title: "个人标签页",
      active: true,
      windowId: 1,
    });
    const registry = new TabRegistry(memoryStorage(), api, async () => {});
    const info = await registry.openTab("http://127.0.0.1/business.html", false);
    setCaptureError(new Error("window minimized"));

    await expect(registry.captureScreenshot(info.tabId)).rejects.toMatchObject({
      code: "WEB_PAGE_ERROR",
    });
    expect(calls.at(-1)).toBe("update:55");
    expect(tabs.get(55)?.active).toBe(true);
    expect(calls.filter((call) => call.startsWith("capture:"))).toHaveLength(1);
  });

  it("拖动标签页导致截图被拒时自动重试", async () => {
    const { api, calls, setCaptureFailures } = fakeTabs();
    const registry = new TabRegistry(memoryStorage(), api, async () => {});
    const info = await registry.openTab("http://127.0.0.1/business.html", true);
    setCaptureFailures([
      new Error("Tabs cannot be edited right now (user may be dragging a tab)"),
    ]);

    const shot = await registry.captureScreenshot(info.tabId);

    expect(shot.base64).toBe("ZmFrZQ==");
    expect(calls.filter((call) => call.startsWith("capture:"))).toHaveLength(2);
  });

  it("拒绝截取不在格子内的标签页", async () => {
    const { api } = fakeTabs();
    const registry = new TabRegistry(memoryStorage(), api, async () => {});
    await expect(registry.captureScreenshot(999)).rejects.toMatchObject({
      code: "TAB_NOT_MANAGED",
    });
  });
});
