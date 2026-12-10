import { describe, expect, it, vi } from "vitest";
import { TAKEOVER_TTL_MS } from "../automation/protocol.js";
import type { AutomationAction } from "../automation/protocol.js";
import type { TabRegistry } from "./tabs.js";
import { WebController } from "./web.js";

function createController() {
  let clock = 1_000;
  const send = vi.fn(async (_tabId: number, _action: AutomationAction) => ({ ok: true, data: {} }));
  const notifications: { tabId: number; action: string }[] = [];
  const tabs = {
    assertManaged: async (tabId: number) => ({
      id: tabId,
      url: "https://example.com/",
      windowId: 1,
    }),
    list: async () => [
      { tabId: 7, url: "https://example.com/", title: "Example", active: true, groupId: null },
    ],
  } as unknown as TabRegistry;
  const controller = new WebController({
    tabs,
    send,
    notify: (event) => {
      notifications.push({ tabId: event.tabId, action: event.action });
    },
    now: () => clock,
  });
  return {
    controller,
    send,
    notifications,
    advance(ms: number): void {
      clock += ms;
    },
  };
}

describe("WebController 接管状态", () => {
  it("接管后拒绝操作，超过 TTL 后自动放行", async () => {
    const { controller, advance } = createController();
    controller.markTakeover(7, "takeover");
    await expect(controller.handle("inspect", { tabId: 7 })).rejects.toMatchObject({
      code: "TAKEN_OVER",
    });
    advance(TAKEOVER_TTL_MS + 1);
    await expect(controller.handle("inspect", { tabId: 7 })).resolves.toEqual({});
  });

  it("终止后不会因 TTL 放行", async () => {
    const { controller, advance } = createController();
    controller.markTakeover(7, "abort");
    advance(TAKEOVER_TTL_MS * 10);
    await expect(controller.handle("inspect", { tabId: 7 })).rejects.toMatchObject({
      code: "TAKEN_OVER",
    });
  });

  it("新一轮指令自动恢复接管，并通知页面解除暂停", async () => {
    const { controller, send, notifications } = createController();
    controller.markTakeover(7, "takeover");
    await controller.resumeForNewRound();
    expect(send).toHaveBeenCalledWith(7, "resume", {});
    expect(notifications[notifications.length - 1]).toEqual({ tabId: 7, action: "resume" });
    await expect(controller.handle("inspect", { tabId: 7 })).resolves.toEqual({});
  });

  it("终止与暂停不会被新一轮指令自动恢复", async () => {
    for (const action of ["abort", "pause"] as const) {
      const { controller, send } = createController();
      controller.markTakeover(7, action);
      await controller.resumeForNewRound();
      expect(send).not.toHaveBeenCalled();
      await expect(controller.handle("inspect", { tabId: 7 })).rejects.toMatchObject({
        code: "TAKEN_OVER",
      });
    }
  });

  it("手动恢复后立即放行", async () => {
    const { controller } = createController();
    controller.markTakeover(7, "pause");
    controller.markTakeover(7, "resume");
    await expect(controller.handle("inspect", { tabId: 7 })).resolves.toEqual({});
  });
});
