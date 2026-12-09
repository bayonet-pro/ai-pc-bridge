import { beforeEach, describe, expect, it } from "vitest";
import { clickAt } from "./actions.js";

describe("clickAt", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("在可视区坐标派发点击并把坐标带到事件里", () => {
    const surface = document.createElement("canvas");
    surface.setAttribute("aria-label", "游戏画面");
    document.body.append(surface);
    const events: Array<{ type: string; x: number; y: number }> = [];
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
      surface.addEventListener(type, (event) => {
        const mouse = event as MouseEvent;
        events.push({ type, x: mouse.clientX, y: mouse.clientY });
      });
    }
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: () => surface,
    });

    const result = clickAt(120, 80);

    expect(result.detail).toContain("canvas");
    expect(result.detail).toContain("游戏画面");
    expect(events.map((event) => event.type)).toEqual(
      expect.arrayContaining(["pointerdown", "mousedown", "pointerup", "mouseup", "click"]),
    );
    expect(events.every((event) => event.x === 120 && event.y === 80)).toBe(true);
  });

  it("超出可视区坐标直接拒绝", () => {
    expect(() => clickAt(-1, 10)).toThrow(/超出网页可视区域/);
    expect(() => clickAt(10, Number.NaN)).toThrow(/超出网页可视区域/);
  });
});
