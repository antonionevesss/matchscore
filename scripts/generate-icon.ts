import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { deflateSync } from "node:zlib";

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const typeBuf = Buffer.from(type, "ascii");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function encodePng(size: number, rgba: Uint8Array): Buffer {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0; // filter None
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function drawIcon(size: number): Uint8Array {
  const buf = new Uint8Array(size * size * 4);
  const setPixel = (x: number, y: number, r: number, g: number, b: number, a: number) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const idx = (y * size + x) * 4;
    buf[idx] = r;
    buf[idx + 1] = g;
    buf[idx + 2] = b;
    buf[idx + 3] = a;
  };

  // Rounded square dark background (#101010) with gold border (#D3AE6E) and MC emblem
  const radius = size * 0.22;
  const border = Math.max(1.5, size * 0.08);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      const cx = Math.max(radius, Math.min(size - radius, px));
      const cy = Math.max(radius, Math.min(size - radius, py));
      const dist = Math.hypot(px - cx, py - cy);

      if (dist > radius) continue;

      const isBorder =
        px < border ||
        px > size - border ||
        py < border ||
        py > size - border ||
        dist > radius - border;

      if (isBorder) {
        setPixel(x, y, 0xd3, 0xae, 0x6e, 255); // AAC Gold
      } else {
        setPixel(x, y, 0x10, 0x10, 0x10, 255); // Obsidian
      }
    }
  }

  // Draw crisp gold "MC" geometric glyph inside (normalized 0..1)
  const fillNormRect = (nx0: number, ny0: number, nx1: number, ny1: number, r: number, g: number, b: number) => {
    const x0 = Math.round(nx0 * size);
    const y0 = Math.round(ny0 * size);
    const x1 = Math.round(nx1 * size);
    const y1 = Math.round(ny1 * size);
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        setPixel(x, y, r, g, b, 255);
      }
    }
  };

  // Top gold accent bar (scoreboard header)
  fillNormRect(0.22, 0.22, 0.78, 0.30, 0xd3, 0xae, 0x6e);
  // Left "M" block
  fillNormRect(0.22, 0.38, 0.29, 0.76, 0xff, 0xff, 0xff);
  fillNormRect(0.41, 0.38, 0.48, 0.76, 0xff, 0xff, 0xff);
  fillNormRect(0.29, 0.38, 0.35, 0.56, 0xff, 0xff, 0xff);
  fillNormRect(0.35, 0.46, 0.41, 0.62, 0xff, 0xff, 0xff);
  // Right "C" block in gold
  fillNormRect(0.55, 0.38, 0.62, 0.76, 0xd3, 0xae, 0x6e);
  fillNormRect(0.55, 0.38, 0.78, 0.46, 0xd3, 0xae, 0x6e);
  fillNormRect(0.55, 0.68, 0.78, 0.76, 0xd3, 0xae, 0x6e);

  return buf;
}

function buildIco(sizes: number[]): Buffer {
  const pngs = sizes.map((size) => ({ size, data: encodePng(size, drawIcon(size)) }));
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = ICO
  header.writeUInt16LE(pngs.length, 4);

  const dir = Buffer.alloc(16 * pngs.length);
  let offset = 6 + dir.length;
  for (let i = 0; i < pngs.length; i++) {
    const { size, data } = pngs[i]!;
    const base = i * 16;
    dir[base] = size >= 256 ? 0 : size;
    dir[base + 1] = size >= 256 ? 0 : size;
    dir[base + 2] = 0;
    dir[base + 3] = 0;
    dir.writeUInt16LE(1, base + 4);
    dir.writeUInt16LE(32, base + 6);
    dir.writeUInt32LE(data.length, base + 8);
    dir.writeUInt32LE(offset, base + 12);
    offset += data.length;
  }

  return Buffer.concat([header, dir, ...pngs.map((p) => p.data)]);
}

const outPath = resolve(import.meta.dir, "..", "assets", "matchday.ico");
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, buildIco([16, 32, 48, 256]));
console.log(`[icon] generated ${outPath}`);
