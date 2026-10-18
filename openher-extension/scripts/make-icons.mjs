/**
 * Genera los íconos PNG de la extensión sin dependencias (zlib de Node).
 *   node scripts/make-icons.mjs
 * Diseño: cuadrado redondeado con degradado indigo→violeta y burbuja de chat
 * blanca con tres puntos.
 */
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'icons');
const SIZES = [16, 32, 48, 128];
const SS = 4; // supersampling
const DESIGN = 128; // lienzo lógico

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
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodePng(size, rgba) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y += 1) {
    raw[y * (size * 4 + 1)] = 0; // filtro None
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const px = (n) => n; // `sample` ya recibe coordenadas del lienzo lógico (0..128)

function roundedRect(x, y, left, top, right, bottom, radius) {
  if (x < left || x > right || y < top || y > bottom) return false;
  const cx = Math.max(left + radius, Math.min(x, right - radius));
  const cy = Math.max(top + radius, Math.min(y, bottom - radius));
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= radius * radius;
}

const mix = (a, b, t) => a + (b - a) * t;

/** Devuelve [r, g, b, a] por submuestra (0..1). */
function sample(x, y) {
  const background = roundedRect(x, y, px(2), px(2), px(126), px(126), px(30));
  if (!background) return [0, 0, 0, 0];
  const t = Math.min(1, Math.max(0, (x / DESIGN + y / DESIGN) / 2));
  const gradient = [mix(0.42, 0.67, t), mix(0.37, 0.27, t), mix(0.99, 0.97, t)];

  const bubble = roundedRect(x, y, px(28), px(30), px(100), px(84), px(20));
  const tailX = x - px(42);
  const tailY = y - px(84);
  const inTail = tailY >= 0 && tailY <= px(22) && tailX >= 0 && tailX <= (1 - tailY / px(22)) * px(20);
  if (!bubble && !inTail) return [...gradient, 1];

  for (const cx of [px(44), px(64), px(84)]) {
    const dx = x - cx;
    const dy = y - px(57);
    if (dx * dx + dy * dy <= px(6) * px(6)) return [...gradient, 1];
  }
  return [1, 1, 1, 1];
}

function render(size) {
  const n = size * SS;
  const acc = new Float32Array(size * size * 4);
  for (let py = 0; py < n; py += 1) {
    for (let pxi = 0; pxi < n; pxi += 1) {
      const [r, g, b, a] = sample((pxi * DESIGN) / n, (py * DESIGN) / n);
      const i = (Math.floor((py * size) / n) * size + Math.floor((pxi * size) / n)) * 4;
      acc[i] += r * a;
      acc[i + 1] += g * a;
      acc[i + 2] += b * a;
      acc[i + 3] += a;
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
