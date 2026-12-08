import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { deflateSync } from "node:zlib";

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) === 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc = (CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)) >>> 0;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeAndData = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typeAndData), 0);
  return Buffer.concat([length, typeAndData, crc]);
}

function encodePng(width, height, pixels) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  header[10] = 0;
  header[11] = 0;
  header[12] = 0;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (width * 4 + 1);
    raw[rowStart] = 0;
    pixels.copy(raw, rowStart + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function drawIcon(size) {
  const pixels = Buffer.alloc(size * size * 4);
  const radius = size * 0.22;
  const background = [47, 111, 237, 255];
  const foreground = [255, 255, 255, 255];
  const setPixel = (x, y, color) => {
    if (x < 0 || y < 0 || x >= size || y >= size) {
      return;
    }
    const offset = (y * size + x) * 4;
    pixels[offset] = color[0];
    pixels[offset + 1] = color[1];
    pixels[offset + 2] = color[2];
    pixels[offset + 3] = color[3];
  };
  const insideRounded = (x, y) => {
    const dx = Math.max(radius - x, x - (size - 1 - radius), 0);
    const dy = Math.max(radius - y, y - (size - 1 - radius), 0);
    return dx * dx + dy * dy <= radius * radius;
  };
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (insideRounded(x, y)) {
        setPixel(x, y, background);
      }
    }
  }
  const barTop = Math.round(size * 0.44);
  const barBottom = Math.round(size * 0.56);
  const barLeft = Math.round(size * 0.24);
  const barRight = Math.round(size * 0.76);
  for (let y = barTop; y < barBottom; y += 1) {
    for (let x = barLeft; x < barRight; x += 1) {
      setPixel(x, y, foreground);
    }
  }
  const dotRadius = size * 0.11;
  const centers = [
    [size * 0.24, size * 0.5],
    [size * 0.76, size * 0.5],
  ];
  for (const [cx, cy] of centers) {
    for (let y = Math.floor(cy - dotRadius); y <= Math.ceil(cy + dotRadius); y += 1) {
      for (let x = Math.floor(cx - dotRadius); x <= Math.ceil(cx + dotRadius); x += 1) {
        const dx = x - cx;
        const dy = y - cy;
        if (dx * dx + dy * dy <= dotRadius * dotRadius) {
          setPixel(x, y, foreground);
        }
      }
    }
  }
  return encodePng(size, size, pixels);
}

export async function generateIcons(outputDir) {
  await mkdir(outputDir, { recursive: true });
  for (const size of [16, 48, 128]) {
    await writeFile(path.join(outputDir, `icon${size}.png`), drawIcon(size));
  }
}
