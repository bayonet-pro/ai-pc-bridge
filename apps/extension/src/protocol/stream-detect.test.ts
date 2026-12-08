import { describe, expect, it } from "vitest";
import { GenerationWatch } from "./stream-detect.js";

function createClock(start = 0): { now: () => number; advance: (ms: number) => void } {
  let current = start;
  return {
    now: () => current,
    advance: (ms: number) => {
      current += ms;
    },
  };
}

describe("GenerationWatch", () => {
  it("生成中一律视为未结束", () => {
    const clock = createClock();
    const watch = new GenerationWatch({ settleMs: 800, now: clock.now });
    expect(watch.update({ text: "正在输出", generating: true })).toBe("streaming");
    clock.advance(5_000);
    expect(watch.update({ text: "正在输出", generating: true })).toBe("streaming");
  });

  it("文本变化后需稳定满 settleMs 才算结束", () => {
    const clock = createClock();
    const watch = new GenerationWatch({ settleMs: 800, now: clock.now });
    expect(watch.update({ text: "第一段", generating: false })).toBe("streaming");
    clock.advance(400);
    expect(watch.update({ text: "第一段", generating: false })).toBe("streaming");
    clock.advance(400);
    expect(watch.update({ text: "第一段", generating: false })).toBe("settled");
  });

  it("内容继续增长时重新计时", () => {
    const clock = createClock();
    const watch = new GenerationWatch({ settleMs: 800, now: clock.now });
    watch.update({ text: "A", generating: false });
    clock.advance(700);
    expect(watch.update({ text: "AB", generating: false })).toBe("streaming");
    clock.advance(700);
    expect(watch.update({ text: "AB", generating: false })).toBe("streaming");
    clock.advance(200);
    expect(watch.update({ text: "AB", generating: false })).toBe("settled");
  });

  it("reset 后需要重新稳定", () => {
    const clock = createClock();
    const watch = new GenerationWatch({ settleMs: 800, now: clock.now });
    watch.update({ text: "A", generating: false });
    clock.advance(1_000);
    expect(watch.update({ text: "A", generating: false })).toBe("settled");
    watch.reset();
    expect(watch.update({ text: "A", generating: false })).toBe("streaming");
  });
});
