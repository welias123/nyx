// Erzeugt die App-Icons (PNG) ohne zusätzliche Pakete: node scripts/make-icon.mjs
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const CRC = new Uint32Array(256).map((_, n) => {
  let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0;
});
const crc32 = buf => { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(w, h, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4); }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

const lerp = (a, b, t) => a + (b - a) * t;
const A = [167, 139, 250], B = [232, 121, 249], BG = [17, 14, 26];

// Liefert Farbe [r,g,b,a] an Punkt (x,y) im 64er-Koordinatensystem
function sample(x, y, withBg) {
  // abgerundetes Quadrat
  const r = 15, inRect = (() => {
    const cx = Math.min(Math.max(x, r), 64 - r), cy = Math.min(Math.max(y, r), 64 - r);
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
  })();
  // Stern
  const sx = Math.abs(x - 45.5), sy = Math.abs(y - 18.5);
  if (Math.sqrt(sx / 7.5) + Math.sqrt(sy / 7.5) <= 1) return [255, 255, 255, 255];
  // Mond (Kreis minus versetzter Kreis)
  const inMoon = (x - 30) ** 2 + (y - 35) ** 2 <= 23 ** 2 && (x - 44) ** 2 + (y - 23) ** 2 > 17 ** 2;
  if (inMoon) { const t = Math.min(1, Math.max(0, (x + y - 16) / 80)); return [lerp(A[0], B[0], t), lerp(A[1], B[1], t), lerp(A[2], B[2], t), 255]; }
  if (withBg && inRect) return [...BG, 255];
  return [0, 0, 0, 0];
}

function render(size, withBg = true) { return png(size, size, rawPixels(size, withBg)); }
function rawPixels(size, withBg = true) {
  const SS = 4, out = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py++) for (let px = 0; px < size; px++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let j = 0; j < SS; j++) for (let i = 0; i < SS; i++) {
      const c = sample(((px + (i + 0.5) / SS) / size) * 64, ((py + (j + 0.5) / SS) / size) * 64, withBg);
      r += c[0] * c[3]; g += c[1] * c[3]; b += c[2] * c[3]; a += c[3];
    }
    const o = (py * size + px) * 4;
    out[o] = a ? r / a : 0; out[o + 1] = a ? g / a : 0; out[o + 2] = a ? b / a : 0; out[o + 3] = a / (SS * SS);
  }
  return out;
}
// klassisches 32-Bit-Bitmap (BGRA, von unten nach oben + leere AND-Maske) für kleine Icon-Größen
function dib(size) {
  const px = rawPixels(size), maskRow = Math.ceil(size / 32) * 4;
  const h = Buffer.alloc(40);
  h.writeUInt32LE(40, 0); h.writeInt32LE(size, 4); h.writeInt32LE(size * 2, 8); h.writeUInt16LE(1, 12); h.writeUInt16LE(32, 14);
  h.writeUInt32LE(size * size * 4 + maskRow * size, 20);
  const body = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const s = (y * size + x) * 4, d = ((size - 1 - y) * size + x) * 4;
    body[d] = px[s + 2]; body[d + 1] = px[s + 1]; body[d + 2] = px[s]; body[d + 3] = px[s + 3];
  }
  return Buffer.concat([h, body, Buffer.alloc(maskRow * size)]);
}

function badge(size = 16) {
  const out = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const d = Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2), a = Math.max(0, Math.min(1, size / 2 - d));
    const o = (y * size + x) * 4; out[o] = 239; out[o + 1] = 68; out[o + 2] = 68; out[o + 3] = a * 255;
  }
  return png(size, size, out);
}

const write = (p, buf) => { const f = join(ROOT, p); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, buf); console.log('✓', p); };
// Windows-Icon (.ico) mit allen Größen – für .exe, Verknüpfung, Taskleiste & Fenster
function ico(sizes) {
  const imgs = sizes.map(sz => (sz >= 256 ? render(sz) : dib(sz)));
  const head = Buffer.alloc(6); head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4);
  let off = 6 + 16 * sizes.length;
  const dir = sizes.map((sz, i) => {
    const e = Buffer.alloc(16);
    e[0] = sz >= 256 ? 0 : sz; e[1] = sz >= 256 ? 0 : sz; e[2] = 0; e[3] = 0;
    e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6); e.writeUInt32LE(imgs[i].length, 8); e.writeUInt32LE(off, 12);
    off += imgs[i].length; return e;
  });
  return Buffer.concat([head, ...dir, ...imgs]);
}
const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256];

write('build/icon.png', render(512));
write('build/icon.ico', ico(ICO_SIZES));
write('app/assets/icon.ico', ico(ICO_SIZES));
write('app/assets/icon.png', render(256));
write('app/assets/tray.png', render(32));
write('app/assets/badge.png', badge(16));
