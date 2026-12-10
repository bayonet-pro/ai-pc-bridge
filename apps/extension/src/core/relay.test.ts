import { describe, expect, it, vi } from "vitest";
import { RelayController } from "./relay.js";
import type { ParsedCall } from "../protocol/call-block.js";
import type { ExecuteResult } from "../protocol/result.js";
import { MemoryStorage, RelayStateStore } from "../protocol/state.js";

function message(tool: string, args: Record<string, unknown> = {}): string {
  return `好的，我先处理。\n\n\`\`\`pc-bridge-call\n${JSON.stringify({ tool, args })}\n\`\`\``;
}

function createRelay(
  execute: (call: ParsedCall) => Promise<ExecuteResult>,
  options: { maxRounds?: number | null; storage?: MemoryStorage } = {},
): { relay: RelayController; store: RelayStateStore; storage: MemoryStorage } {
  const storage = options.storage ?? new MemoryStorage();
  const store = new RelayStateStore(storage);
  const relay = new RelayController({
    store,
    execute,
    maxRounds: options.maxRounds ?? null,
  });
  return { relay, store, storage };
}

const okResult: ExecuteResult = { ok: true, summary: "成功", data: { entries: [] } };

describe("RelayController", () => {
  it("解析并执行一次调用", async () => {
    const execute = vi.fn(async () => okResult);
    const { relay } = createRelay(execute);
    await relay.store.load();
    const outcome = await relay.handleMessage("conv", message("fs_list_dir", { path: "D:/data" }));
    expect(outcome.executed).toHaveLength(1);
    expect(outcome.executed[0]?.call.tool).toBe("fs_list_dir");
    expect(outcome.skipped).toHaveLength(0);
    expect(outcome.roundsUsed).toBe(1);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("同一指令块重复出现时只执行一次", async () => {
    const execute = vi.fn(async () => okResult);
    const { relay } = createRelay(execute);
    await relay.store.load();
    const text = message("fs_list_dir", { path: "D:/data" });
    await relay.handleMessage("conv", text);
    const second = await relay.handleMessage("conv", text);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(second.executed).toHaveLength(0);
    expect(second.skipped.map((item) => item.reason)).toEqual(["duplicate"]);
    expect(second.roundsUsed).toBe(1);
  });

  it("执行前即写入去重台账：执行抛错也不会被重跑", async () => {
    const execute = vi.fn(async () => {
      throw new Error("网关断开");
    });
    const { relay } = createRelay(execute);
    await relay.store.load();
    const text = message("fs_list_dir");
    const first = await relay.handleMessage("conv", text);
    expect(first.executed[0]?.result.ok).toBe(false);
    expect(first.executed[0]?.result.error?.code).toBe("EXECUTION_FAILED");
    const second = await relay.handleMessage("conv", text);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(second.skipped[0]?.reason).toBe("duplicate");
  });

  it("暂停时不执行任何调用", async () => {
    const execute = vi.fn(async () => okResult);
    const { relay } = createRelay(execute);
    await relay.store.load();
    await relay.setPaused(true);
    const outcome = await relay.handleMessage("conv", message("fs_list_dir"));
    expect(execute).not.toHaveBeenCalled();
    expect(outcome.skipped.map((item) => item.reason)).toEqual(["paused"]);
    await relay.setPaused(false);
    const resumed = await relay.handleMessage("conv", message("fs_list_dir"));
    expect(resumed.executed).toHaveLength(1);
  });

  it("达到连续回合上限后停止接力", async () => {
    const execute = vi.fn(async () => okResult);
    const { relay } = createRelay(execute, { maxRounds: 2 });
    await relay.store.load();
    await relay.handleMessage("conv", message("fs_list_dir", { path: "a" }));
    await relay.handleMessage("conv", message("fs_list_dir", { path: "b" }));
    const third = await relay.handleMessage("conv", message("fs_list_dir", { path: "c" }));
    expect(execute).toHaveBeenCalledTimes(2);
    expect(third.executed).toHaveLength(0);
    expect(third.skipped[0]?.reason).toBe("round_limit");
    expect(third.limitReached).toBe(true);
  });

  it("重置回合后可继续接力", async () => {
    const execute = vi.fn(async () => okResult);
    const { relay } = createRelay(execute, { maxRounds: 1 });
    await relay.store.load();
    await relay.handleMessage("conv", message("fs_list_dir", { path: "a" }));
    await relay.resetRounds("conv");
    const outcome = await relay.handleMessage("conv", message("fs_list_dir", { path: "b" }));
    expect(outcome.executed).toHaveLength(1);
    expect(outcome.roundsUsed).toBe(1);
  });

  it("同一调用块在新消息中重试时再次执行", async () => {
    const execute = vi.fn(async () => okResult);
    const { relay } = createRelay(execute);
    await relay.store.load();
    const block = `\`\`\`pc-bridge-call\n${JSON.stringify({ tool: "web_screenshot", args: { tabId: 7 } })}\n\`\`\``;
    await relay.handleMessage("conv", `我先截图。\n\n${block}`);
    const retry = await relay.handleMessage("conv", `刚才截图失败，我重试一次。\n\n${block}`);
    expect(retry.executed).toHaveLength(1);
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it("默认不限回合，超过 10 轮仍继续接力", async () => {
    const execute = vi.fn(async () => okResult);
    const { relay } = createRelay(execute);
    await relay.store.load();
    let last: Awaited<ReturnType<RelayController["handleMessage"]>> | null = null;
    for (let round = 0; round < 12; round += 1) {
      last = await relay.handleMessage("conv", message("fs_list_dir", { path: `p${round}` }));
    }
    expect(execute).toHaveBeenCalledTimes(12);
    expect(last?.roundsUsed).toBe(12);
    expect(last?.limitReached).toBe(false);
  });

  it("不同会话互不影响去重与回合", async () => {
    const execute = vi.fn(async () => okResult);
    const { relay } = createRelay(execute, { maxRounds: 1 });
    await relay.store.load();
    const text = message("fs_list_dir", { path: "a" });
    await relay.handleMessage("conv-1", text);
    const other = await relay.handleMessage("conv-2", text);
    expect(other.executed).toHaveLength(1);
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it("非法块被跳过并保留原因", async () => {
    const execute = vi.fn(async () => okResult);
    const { relay } = createRelay(execute);
    await relay.store.load();
    const text = "```pc-bridge-call\n{ 坏掉的 JSON\n```";
    const outcome = await relay.handleMessage("conv", text);
    expect(execute).not.toHaveBeenCalled();
    expect(outcome.skipped[0]?.reason).toBe("invalid");
    expect(outcome.skipped[0]?.detail).toContain("JSON");
  });

  it("去重记录跨实例持久化（刷新页面不会重跑旧指令）", async () => {
    const storage = new MemoryStorage();
    const execute = vi.fn(async () => okResult);
    const first = createRelay(execute, { storage });
    await first.store.load();
    const text = message("fs_list_dir", { path: "a" });
    await first.relay.handleMessage("conv", text);

    const second = createRelay(execute, { storage });
    await second.store.load();
    const outcome = await second.relay.handleMessage("conv", text);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(outcome.skipped[0]?.reason).toBe("duplicate");
    expect(outcome.roundsUsed).toBe(1);
  });

  it("没有调用块时不消耗回合", async () => {
    const execute = vi.fn(async () => okResult);
    const { relay } = createRelay(execute);
    await relay.store.load();
    const outcome = await relay.handleMessage("conv", "普通回答，没有调用块");
    expect(outcome.executed).toHaveLength(0);
    expect(outcome.roundsUsed).toBe(0);
    expect(execute).not.toHaveBeenCalled();
  });
});
