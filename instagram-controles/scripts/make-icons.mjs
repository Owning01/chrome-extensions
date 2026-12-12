/**
 * Genera los PNG del ícono sin dependencias (zlib de Node).
 *   node scripts/make-icons.mjs
 *
 * Diseño: cuadrado redondeado con el degradado de Instagram, un triángulo de
 * reproducir blanco y una barra de progreso abajo. La barra es el producto;
 * el triángulo lo hace legible a 16 px.
 */
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const OUT_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "icons");
const SIZES = [16, 32, 48, 128];
const DESIGN = 128;
const SS = 4;

const STOPS = [
  { at: 0, color: [245, 133, 41] },
  { at: 0.46, color: [221, 42, 123] },
  { at: 1, color: [129, 52, 175] },
];

const PLAY = [
  { x: 49, y: 35 },
  { x: 49, y: 87 },
  { x: 88, y: 61 },
];
const BAR = { left: 32, top: 95, right: 96, bottom: 102, radius: 3.5 };
const FILLED_UNTIL = 71;

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let c = -1;
  for (let i = 0; i < buffer.length; i += 1) {
    c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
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

function insideRounded(x, y, left, top, right, bottom, radius) {
  if (x < left || x > right || y < top || y > bottom) return false;
  const cx = Math.min(Math.max(x, left + radius), right - radius);
  const cy = Math.min(Math.max(y, top + radius), bottom - radius);
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= radius * radius;
}

function side(x, y, a, b) {
  return (x - b.x) * (a.y - b.y) - (a.x - b.x) * (y - b.y);
}

function insideTriangle(x, y, a, b, c) {
  const d1 = side(x, y, a, b);
  const d2 = side(x, y, b, c);
  const d3 = side(x, y, c, a);
  const negative = d1 < 0 || d2 < 0 || d3 < 0;
  const positive = d1 > 0 || d2 > 0 || d3 > 0;
  return !(negative && positive);
}

function gradientAt(t) {
  const value = Math.min(1, Math.max(0, t));
  for (let i = 1; i < STOPS.length; i += 1) {
    const a = STOPS[i - 1];
    const b = STOPS[i];
    if (value <= b.at) {
      const k = (value - a.at) / (b.at - a.at || 1);
      return a.color.map((channel, index) =>
        Math.round(channel + (b.color[index] - channel) * k),
      );
    }
  }
  return STOPS[STOPS.length - 1].color.slice();
}

function mixToWhite(color, amount) {
  return color.map((channel) => Math.round(channel + (255 - channel) * amount));
}

function render(size) {
  const high = size * SS;
  const pixels = new Uint8Array(high * high * 4);

  for (let y = 0; y < high; y += 1) {
    for (let x = 0; x < high; x += 1) {
      const dx = ((x + 0.5) / high) * DESIGN;
      const dy = ((y + 0.5) / high) * DESIGN;
      if (!insideRounded(dx, dy, 3, 3, 125, 125, 29)) continue;

      let color = gradientAt((dx + (DESIGN - dy)) / (DESIGN * 2));
      if (insideTriangle(dx, dy, PLAY[0], PLAY[1], PLAY[2])) {
        color = [255, 255, 255];
      } else if (insideRounded(dx, dy, BAR.left, BAR.top, BAR.right, BAR.bottom, BAR.radius)) {
        color = mixToWhite(color, dx <= FILLED_UNTIL ? 1 : 0.45);
      }

      const offset = (y * high + x) * 4;
      pixels[offset] = color[0];
      pixels[offset + 1] = color[1];
      pixels[offset + 2] = color[2];
      pixels[offset + 3] = 255;
    }
  }

  const out = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < SS; sy += 1) {
        for (let sx = 0; sx < SS; sx += 1) {
          const offset = ((y * SS + sy) * high + (x * SS + sx)) * 4;
          const alpha = pixels[offset + 3] / 255;
          r += pixels[offset] * alpha;
          g += pixels[offset + 1] * alpha;
          b += pixels[offset + 2] * alpha;
          a += alpha;
        }
      }
      const total = SS * SS;
      const offset = (y * size + x) * 4;
      if (a === 0) continue;
      out[offset] = Math.round(r / a);
      out[offset + 1] = Math.round(g / a);
      out[offset + 2] = Math.round(b / a);
      out[offset + 3] = Math.round((a / total) * 255);
    }
  }
  return out;
}

mkdirSync(OUT_DIR, { recursive: true });
for (const size of SIZES) {
  const file = join(OUT_DIR, "icon" + size + ".png");
  writeFileSync(file, encodePng(size, render(size)));
  console.log("✔ " + file);
}
