import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = fileURLToPath(new URL('..', import.meta.url));
const iconsDir = resolve(rootDir, 'public/icons');
mkdirSync(iconsDir, { recursive: true });

// Precompute CRC32 lookup table for valid PNG chunks.
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  crcTable[n] = c >>> 0;
}

function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    c = crcTable[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  const crcVal = crc32(Buffer.concat([typeBuf, data]));
  crcBuf.writeUInt32BE(crcVal, 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // no filter
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }

  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function roundedRectSdf(px, py, cx, cy, hw, hh, r) {
  const dx = Math.abs(px - cx) - hw + r;
  const dy = Math.abs(py - cy) - hh + r;
  const out = Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
  const inside = Math.min(Math.max(dx, dy), 0);
  return out + inside - r;
}

function distToSegment(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const denom = vx * vx + vy * vy;
  const t = denom > 0 ? Math.max(0, Math.min(1, (wx * vx + wy * vy) / denom)) : 0;
  return Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
}

function blend(dst, r, g, b, a) {
  if (a <= 0) return;
  const inv = 1 - a;
  dst[0] = r * a + dst[0] * inv;
  dst[1] = g * a + dst[1] * inv;
  dst[2] = b * a + dst[2] * inv;
  dst[3] = a + dst[3] * inv;
}

function sampleIcon(u, v) {
  // Normalized coordinates in [0, 1].
  const out = [0, 0, 0, 0];

  // Outer machined obsidian rounded square.
  const bodyDist = roundedRectSdf(u, v, 0.5, 0.5, 0.46, 0.46, 0.21);
  if (bodyDist <= 0.01) {
    const bodyAlpha = Math.max(0, Math.min(1, (0.008 - bodyDist) / 0.016));
    // Subtle vertical tonal shift matching hardware anodized finish.
    const shade = 1 - v * 0.25;
    const bgR = 13 * shade + 5;
    const bgG = 15 * shade + 5;
    const bgB = 19 * shade + 6;
    blend(out, bgR, bgG, bgB, bodyAlpha);

    // Crisp hairline border.
    const borderHalf = 0.016;
    const borderDist = Math.abs(bodyDist + borderHalf) - borderHalf;
    if (borderDist < 0.01) {
      const borderAlpha = Math.max(0, Math.min(1, (0.008 - borderDist) / 0.016)) * bodyAlpha;
      const highlight = v < 0.22 ? 0.35 : 0;
      blend(out, 42 + highlight * 36, 47 + highlight * 38, 56 + highlight * 42, borderAlpha);
    }

    // Subtle inner bevel ring.
    const innerDist = roundedRectSdf(u, v, 0.5, 0.5, 0.41, 0.41, 0.17);
    if (innerDist > -0.015 && innerDist < 0.005) {
      const innerAlpha = Math.max(0, Math.min(1, 1 - Math.abs(innerDist + 0.005) / 0.01)) * 0.08 * bodyAlpha;
      blend(out, 255, 255, 255, innerAlpha);
    }
  }

  // Precision geometric "V" shutter mark.
  const leftStroke = distToSegment(u, v, 0.285, 0.305, 0.5, 0.725);
  const rightStroke = distToSegment(u, v, 0.715, 0.305, 0.5, 0.725);
  const vDist = Math.min(leftStroke, rightStroke);
  const strokeHalf = 0.044;
  if (vDist < strokeHalf + 0.014) {
    const vAlpha = Math.max(0, Math.min(1, (strokeHalf + 0.007 - vDist) / 0.014));
    blend(out, 242, 244, 247, vAlpha);
  }

  // Small horizontal shutter slit above the V apex (architectural reticle cue).
  const slitDist = distToSegment(u, v, 0.425, 0.305, 0.575, 0.305);
  if (slitDist < 0.022 + 0.012) {
    const slitAlpha = Math.max(0, Math.min(1, (0.022 + 0.006 - slitDist) / 0.012));
    blend(out, 126, 134, 148, slitAlpha * 0.55);
  }

  // Precision emerald aperture indicator dot.
  const dotDist = Math.hypot(u - 0.5, v - 0.435);
  const dotRadius = 0.048;
  if (dotDist < dotRadius + 0.012) {
    const dotAlpha = Math.max(0, Math.min(1, (dotRadius + 0.006 - dotDist) / 0.012));
    blend(out, 16, 185, 129, dotAlpha);
  }

  return out;
}

function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  // 4x4 supersampling for razor-sharp anti-aliasing down to 16x16.
  const ss = size <= 32 ? 6 : 4;
  const invTotal = 1 / (ss * ss);

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < ss; sy += 1) {
        for (let sx = 0; sx < ss; sx += 1) {
          const u = (x + (sx + 0.5) / ss) / size;
          const v = (y + (sy + 0.5) / ss) / size;
          const px = sampleIcon(u, v);
          r += px[0];
          g += px[1];
          b += px[2];
          a += px[3];
        }
      }
      const idx = (y * size + x) * 4;
      rgba[idx] = Math.round(Math.max(0, Math.min(255, r * invTotal)));
      rgba[idx + 1] = Math.round(Math.max(0, Math.min(255, g * invTotal)));
      rgba[idx + 2] = Math.round(Math.max(0, Math.min(255, b * invTotal)));
      rgba[idx + 3] = Math.round(Math.max(0, Math.min(255, a * invTotal * 255)));
    }
  }

  return encodePng(size, size, rgba);
}

for (const size of [16, 32, 48, 128]) {
  const png = renderIcon(size);
  writeFileSync(resolve(iconsDir, `icon${size}.png`), png);
}

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" fill="none">
  <rect x="5" y="5" width="118" height="118" rx="26" fill="#0D0F13" stroke="#282D37" stroke-width="3"/>
  <rect x="12" y="12" width="104" height="104" rx="20" stroke="rgba(255,255,255,0.06)" stroke-width="1.5"/>
  <line x1="54" y1="39" x2="74" y2="39" stroke="#7E8694" stroke-opacity="0.55" stroke-width="5" stroke-linecap="round"/>
  <path d="M36.5 39L64 92.8L91.5 39" stroke="#F2F4F7" stroke-width="11" stroke-linecap="round" stroke-linejoin="round"/>
  <circle cx="64" cy="55.6" r="6.2" fill="#10B981"/>
</svg>
`;
writeFileSync(resolve(iconsDir, 'icon.svg'), svg, 'utf8');
console.log('Generated Veil PNG icons (16, 32, 48, 128) and icon.svg.');
