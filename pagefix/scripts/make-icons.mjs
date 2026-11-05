/**
 * Genera los íconos PNG de PageFix sin dependencias (zlib de Node).
 *   node scripts/make-icons.mjs
 * Diseño: cuadrado redondeado verde azulado, página blanca y check naranja.
 */
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const OUT_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "icons");
const SIZES = [16, 32, 48, 128];
const SS = 4;
const DESIGN = 128;

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodePng(size, rgba) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y += 1) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function roundedRect(x, y, left, top, right, bottom, radius) {
  if (x < left || x > right || y < top || y > bottom) return false;
  const cx = Math.max(left + radius, Math.min(x, right - radius));
  const cy = Math.max(top + radius, Math.min(y, bottom - radius));
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= radius * radius;
}

function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const length = dx * dx + dy * dy;
  if (!length) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / length;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

const mix = (a, b, t) => a + (b - a) * t;

function sample(x, y) {
  if (!roundedRect(x, y, 2, 2, 126, 126, 30)) return [0, 0, 0, 0];

  const t = Math.min(1, Math.max(0, (x / DESIGN + y / DESIGN) / 2));
  const background = [mix(0.04, 0.05, t), mix(0.42, 0.67, t), mix(0.4, 0.6, t)];

  if (!roundedRect(x, y, 33, 22, 95, 106, 11)) return [...background, 1];

  // Líneas de la página.
  for (const lineY of [40, 55, 70]) {
    if (roundedRect(x, y, 44, lineY, lineY === 70 ? 70 : 84, lineY + 5, 2.5)) {
      return [0.04, 0.45, 0.42, 1];
    }
  }

  // Check naranja.
  const dx = x - 94;
  const dy = y - 94;
  if (dx * dx + dy * dy <= 21 * 21) {
    const d = Math.min(
      distToSegment(x, y, 85, 94, 91, 101),
      distToSegment(x, y, 91, 101, 106, 83),
    );
    if (d <= 4.4) return [1, 1, 1, 1];
    return [0.98, 0.45, 0.09, 1];
  }

  return [1, 1, 1, 1];
}

function render(size) {
  const n = size * SS;
  const acc = new Float32Array(size * size * 4);
  for (let py = 0; py < n; py += 1) {
    for (let px = 0; px < n; px += 1) {
      const [r, g, b, a] = sample((px * DESIGN) / n, (py * DESIGN) / n);
      const index = (Math.floor((py * size) / n) * size + Math.floor((px * size) / n)) * 4;
      acc[index] += r * a;
      acc[index + 1] += g * a;
      acc[index + 2] += b * a;
      acc[index + 3] += a;
    }
  }
  const out = Buffer.alloc(size * size * 4);
  const total = SS * SS;
  for (let i = 0; i < size * size; i += 1) {
    const alpha = acc[i * 4 + 3] / total;
    const norm = alpha > 0 ? acc[i * 4 + 3] : 1;
    out[i * 4] = Math.round((acc[i * 4] / norm) * 255);
    out[i * 4 + 1] = Math.round((acc[i * 4 + 1] / norm) * 255);
    out[i * 4 + 2] = Math.round((acc[i * 4 + 2] / norm) * 255);
    out[i * 4 + 3] = Math.round(alpha * 255);
  }
  return encodePng(size, out);
}

mkdirSync(OUT_DIR, { recursive: true });
for (const size of SIZES) {
  const file = join(OUT_DIR, `icon${size}.png`);
  writeFileSync(file, render(size));
  process.stdout.write(`${file} ok\n`);
}
