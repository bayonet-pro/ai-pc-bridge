import { deflateSync } from "node:zlib";

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let value = n;
    for (let k = 0; k < 8; k += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[n] = value >>> 0;
  }
  return table;
})();

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc = ((CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8)) >>> 0;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeAndData = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typeAndData), 0);
  return Buffer.concat([length, typeAndData, crc]);
}

export function encodePng(width: number, height: number, rgba: Uint8Array): Buffer {
  if (rgba.length !== width * height * 4) {
    throw new Error(`RGBA 缓冲区尺寸不匹配：期望 ${width * height * 4}，实际 ${rgba.length}`);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * stride] = 0;
    Buffer.from(rgba.subarray(y * width * 4, (y + 1) * width * 4)).copy(raw, y * stride + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

type Rgba = readonly [number, number, number, number];

class Canvas {
  readonly data: Uint8Array;

  constructor(
    readonly size: number,
    private readonly scale: number,
  ) {
    this.data = new Uint8Array(size * size * 4);
  }

  private setPixel(x: number, y: number, color: Rgba): void {
    if (x < 0 || y < 0 || x >= this.size || y >= this.size) {
      return;
    }
    const offset = (y * this.size + x) * 4;
    this.data[offset] = color[0];
    this.data[offset + 1] = color[1];
    this.data[offset + 2] = color[2];
    this.data[offset + 3] = color[3];
  }

  roundRect(x0: number, y0: number, x1: number, y1: number, radius: number, color: Rgba): void {
    const s = this.scale;
    const left = x0 * s;
    const top = y0 * s;
    const right = x1 * s;
    const bottom = y1 * s;
    const r = radius * s;
    for (let y = Math.floor(top); y < Math.ceil(bottom); y += 1) {
      for (let x = Math.floor(left); x < Math.ceil(right); x += 1) {
        const px = x + 0.5;
        const py = y + 0.5;
        if (px < left || px > right || py < top || py > bottom) {
          continue;
        }
        const cx = Math.min(Math.max(px, left + r), right - r);
        const cy = Math.min(Math.max(py, top + r), bottom - r);
        const dx = px - cx;
        const dy = py - cy;
        if (dx * dx + dy * dy > r * r) {
          continue;
        }
        this.setPixel(x, y, color);
      }
    }
  }
}

export type IconVariant = "normal" | "emergency";

export function createIconPng(size = 32, variant: IconVariant = "normal"): Buffer {
  const canvas = new Canvas(size, size / 32);
  const background: Rgba = variant === "emergency" ? [220, 38, 38, 255] : [79, 70, 229, 255];
  const white: Rgba = [255, 255, 255, 255];
  const screen: Rgba = variant === "emergency" ? [127, 29, 29, 255] : [30, 27, 75, 255];

  canvas.roundRect(1, 1, 31, 31, 7, background);

  if (variant === "emergency") {
    canvas.roundRect(9, 9, 23, 23, 3, white);
    canvas.roundRect(12, 12, 20, 20, 1.5, screen);
    return encodePng(size, size, canvas.data);
  }

  canvas.roundRect(6, 7, 26, 21, 2.5, white);
  canvas.roundRect(8, 9, 24, 19, 1.5, screen);
  canvas.roundRect(14, 21, 18, 24, 0.5, white);
  canvas.roundRect(10, 24, 22, 26.5, 1, white);
  return encodePng(size, size, canvas.data);
}
