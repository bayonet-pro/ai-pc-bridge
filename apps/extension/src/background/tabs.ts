import type { KeyValueStorage } from "../protocol/state.js";
import { WebFault } from "../shared/errors.js";

export const MANAGED_TABS_KEY = "pc-bridge:tabs";
export const AI_GROUP_TITLE = "AI 格子";
export const AI_GROUP_COLOR = "orange";

export interface TabLike {
  id?: number;
  url?: string;
  title?: string;
  active?: boolean;
  groupId?: number;
  windowId?: number;
}

export const CAPTURE_SETTLE_MS = 350;
// 用户拖动标签页时 Chrome 会临时拒绝标签操作（Tabs cannot be edited right now），稍等后自动重试
const CAPTURE_MAX_ATTEMPTS = 3;
const CAPTURE_RETRY_DELAY_MS = 700;
const TAB_DRAG_ERROR = /cannot be edited right now|dragging a tab/i;

export interface ScreenshotPayload {
  base64: string;
  mimeType: "image/png";
}

export interface ManagedTabInfo {
  tabId: number;
  url: string;
  title: string;
  active: boolean;
  groupId: number | null;
}

export interface TabsApi {
  get: (tabId: number) => Promise<TabLike>;
  create: (options: { url: string; active?: boolean }) => Promise<TabLike>;
  group: (options: { tabIds: number[]; groupId?: number }) => Promise<number>;
  updateGroup: (
    groupId: number,
    options: { title?: string; color?: string; collapsed?: boolean },
  ) => Promise<void>;
  queryGroups: (options: { title?: string }) => Promise<Array<{ id: number }>>;
  update: (tabId: number, props: { active?: boolean }) => Promise<TabLike>;
  queryActive: (windowId: number) => Promise<TabLike | undefined>;
  captureVisibleTab: (windowId: number, options: { format: "png" }) => Promise<string>;
}

interface StoredTab {
  tabId: number;
  groupId: number | null;
}

function normalizeStored(value: unknown): StoredTab[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const result: StoredTab[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null) {
      continue;
    }
    const record = item as { tabId?: unknown; groupId?: unknown };
    if (typeof record.tabId !== "number" || !Number.isInteger(record.tabId) || record.tabId <= 0) {
      continue;
    }
    result.push({
      tabId: record.tabId,
      groupId: typeof record.groupId === "number" ? record.groupId : null,
    });
  }
  return result;
}

function toInfo(tabId: number, tab: TabLike, groupId: number | null): ManagedTabInfo {
  return {
    tabId,
    url: typeof tab.url === "string" ? tab.url : "",
    title: typeof tab.title === "string" ? tab.title : "",
    active: tab.active === true,
    groupId,
  };
}

export class TabRegistry {
  private readonly managed = new Map<number, StoredTab>();
  private readonly storage: KeyValueStorage;
  private readonly api: TabsApi;
  private readonly wait: (ms: number) => Promise<void>;

  constructor(
    storage: KeyValueStorage,
    api: TabsApi,
    wait: (ms: number) => Promise<void> = (ms) =>
      new Promise((resolve) => setTimeout(resolve, ms)),
  ) {
    this.storage = storage;
    this.api = api;
    this.wait = wait;
  }

  async load(): Promise<void> {
    const stored = normalizeStored(await this.storage.get<unknown>(MANAGED_TABS_KEY));
    this.managed.clear();
    let pruned = false;
    for (const entry of stored) {
      try {
        const tab = await this.api.get(entry.tabId);
        if (entry.groupId !== null && tab.groupId !== undefined && tab.groupId !== entry.groupId) {
          pruned = true;
          continue;
        }
        this.managed.set(entry.tabId, entry);
      } catch {
        pruned = true;
      }
    }
    if (pruned) {
      await this.persist();
    }
  }

  async list(): Promise<ManagedTabInfo[]> {
    const infos: ManagedTabInfo[] = [];
    const stale: number[] = [];
    for (const entry of this.managed.values()) {
      try {
        const tab = await this.api.get(entry.tabId);
        if (
          entry.groupId !== null &&
          tab.groupId !== undefined &&
          tab.groupId !== entry.groupId
        ) {
          stale.push(entry.tabId);
          continue;
        }
        infos.push(toInfo(entry.tabId, tab, entry.groupId));
      } catch {
        stale.push(entry.tabId);
      }
    }
    if (stale.length > 0) {
      for (const tabId of stale) {
        this.managed.delete(tabId);
      }
      await this.persist();
    }
    return infos;
  }

  async openTab(url: string, active: boolean): Promise<ManagedTabInfo> {
    let tab: TabLike;
    try {
      tab = await this.api.create({ url, active });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new WebFault("WEB_PAGE_ERROR", `无法打开标签页：${message}`);
    }
    if (typeof tab.id !== "number") {
      throw new WebFault("WEB_PAGE_ERROR", "浏览器未返回标签页编号");
    }
    const tabId = tab.id;
    const groupId = await this.ensureGroup(tabId);
    this.managed.set(tabId, { tabId, groupId });
    await this.persist();
    return toInfo(tabId, tab, groupId);
  }

  async assertManaged(tabId: number): Promise<TabLike> {
    const entry = this.managed.get(tabId);
    if (entry === undefined) {
      throw new WebFault(
        "TAB_NOT_MANAGED",
        `标签页 #${tabId} 不在「AI 格子」内，已拒绝操作（不会触碰用户个人标签页）`,
      );
    }
    let tab: TabLike;
    try {
      tab = await this.api.get(tabId);
    } catch {
      this.managed.delete(tabId);
      await this.persist();
      throw new WebFault("TAB_NOT_MANAGED", `标签页 #${tabId} 已关闭或不可访问`);
    }
    if (entry.groupId !== null && tab.groupId !== undefined && tab.groupId !== entry.groupId) {
      this.managed.delete(tabId);
      await this.persist();
      throw new WebFault("TAB_NOT_MANAGED", `标签页 #${tabId} 已被移出「AI 格子」，已拒绝操作`);
    }
    return tab;
  }

  async captureScreenshot(tabId: number): Promise<ScreenshotPayload> {
    const tab = await this.assertManaged(tabId);
    const windowId = tab.windowId;
    if (typeof windowId !== "number") {
      throw new WebFault("WEB_PAGE_ERROR", "浏览器未返回标签页所在窗口，无法截图");
    }
    let lastError: unknown = null;
    for (let attempt = 0; attempt < CAPTURE_MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 0) {
        await this.wait(CAPTURE_RETRY_DELAY_MS);
      }
      try {
        return await this.captureOnce(tabId, windowId);
      } catch (error) {
        if (error instanceof WebFault) {
          throw error;
        }
        lastError = error;
        const message = error instanceof Error ? error.message : String(error);
        if (!TAB_DRAG_ERROR.test(message)) {
          break;
        }
      }
    }
    const message = lastError instanceof Error ? lastError.message : String(lastError);
    throw new WebFault(
      "WEB_PAGE_ERROR",
      `无法截取标签页画面：${message}（浏览器窗口可能已最小化或被系统隐藏）`,
    );
  }

  private async captureOnce(tabId: number, windowId: number): Promise<ScreenshotPayload> {
    const current = await this.api.get(tabId);
    const wasActive = current.active === true;
    let previousId: number | undefined;
    if (!wasActive) {
      try {
        const previous = await this.api.queryActive(windowId);
        if (typeof previous?.id === "number" && previous.id !== tabId) {
          previousId = previous.id;
        }
      } catch {
        // 查不到上一个活动标签也无妨，截完不切换即可
      }
      await this.api.update(tabId, { active: true });
      await this.wait(CAPTURE_SETTLE_MS);
    }
    let dataUrl = "";
    let failure: unknown = null;
    try {
      dataUrl = await this.api.captureVisibleTab(windowId, { format: "png" });
    } catch (error) {
      failure = error;
    } finally {
      if (!wasActive && previousId !== undefined) {
        await this.api.update(previousId, { active: true }).catch(() => undefined);
      }
    }
    if (failure !== null) {
      throw failure instanceof Error ? failure : new Error(String(failure));
    }
    const comma = dataUrl.indexOf(",");
    const base64 = comma >= 0 ? dataUrl.slice(comma + 1) : "";
    if (base64 === "") {
      throw new WebFault("WEB_PAGE_ERROR", "浏览器未返回截图图像数据");
    }
    return { base64, mimeType: "image/png" };
  }

  has(tabId: number): boolean {
    return this.managed.has(tabId);
  }

  async forget(tabId: number): Promise<void> {
    if (this.managed.delete(tabId)) {
      await this.persist();
    }
  }

  private async ensureGroup(tabId: number): Promise<number> {
    try {
      const groups = await this.api.queryGroups({ title: AI_GROUP_TITLE });
      const existing = groups[0]?.id;
      const groupId =
        existing !== undefined
          ? await this.api.group({ tabIds: [tabId], groupId: existing })
          : await this.api.group({ tabIds: [tabId] });
      await this.api.updateGroup(
        groupId,
        existing !== undefined
          ? { collapsed: false }
          : { title: AI_GROUP_TITLE, color: AI_GROUP_COLOR, collapsed: false },
      );
      return groupId;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new WebFault("WEB_PAGE_ERROR", `无法创建「AI 格子」标签组：${message}`);
    }
  }

  private async persist(): Promise<void> {
    await this.storage.set(MANAGED_TABS_KEY, [...this.managed.values()]);
  }
}
