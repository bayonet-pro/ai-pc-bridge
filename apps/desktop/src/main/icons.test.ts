import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { createIconPng, encodePng } from "./icons.js";

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

describe("托盘图标生成", () => {
  it("生成合法 PNG（签名 + IHDR 尺寸正确）", () => {
    const png = createIconPng(32);
    expect([...png.subarray(0, 8)]).toEqual(SIGNATURE);
    expect(png.subarray(12, 16).toString("ascii")).toBe("IHDR");
    expect(png.readUInt32BE(16)).toBe(32);
    expect(png.readUInt32BE(20)).toBe(32);
    expect(png[24]).toBe(8);
    expect(png[25]).toBe(6);
  });

  it("图标不是空白（四角透明、中心有内容）", () => {
    const png = createIconPng(32);
    const rgba = decodeRgba(png, 32);
    const alphaAt = (x: number, y: number): number => rgba[(y * 32 + x) * 4 + 3] ?? 0;
    expect(alphaAt(0, 0)).toBe(0);
    expect(alphaAt(16, 16)).toBe(255);
  });

  it("急停图标与普通图标颜色不同", () => {
    const normal = decodeRgba(createIconPng(32), 32);
    const emergency = decodeRgba(createIconPng(32, "emergency"), 32);
    const index = (16 * 32 + 4) * 4;
    expect([normal[index], normal[index + 1], normal[index + 2]]).not.toEqual([
      emergency[index],
      emergency[index + 1],
      emergency[index + 2],
    ]);
  });

  it("缓冲区尺寸不匹配时抛错", () => {
    expect(() => encodePng(2, 2, new Uint8Array(4))).toThrow();
  });
});

function decodeRgba(png: Buffer, size: number): Uint8Array {
  const idatStart = png.indexOf("IDAT", 0, "ascii") + 4;
  const length = png.readUInt32BE(idatStart - 8);
  const raw = inflateSync(png.subarray(idatStart, idatStart + length));
  const rgba = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    raw.copy(rgba, y * size * 4, y * (size * 4 + 1) + 1, (y + 1) * (size * 4 + 1));
  }
  return rgba;
}
