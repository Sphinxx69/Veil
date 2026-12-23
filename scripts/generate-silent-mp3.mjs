import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = fileURLToPath(new URL('..', import.meta.url));
const assetsDir = resolve(rootDir, 'public/assets');
mkdirSync(assetsDir, { recursive: true });

// 20 MPEG-1 Layer III frames at 44.1 kHz, 128 kbps, Stereo, no CRC, no padding.
// Each frame is floor(144 * 128000 / 44100) = 417 bytes (~26.12 ms/frame -> ~0.522 s total).
// Zeroed side-info (main_data_begin=0, part2_3_length=0) and main data decode to exact silence.
const FRAME_COUNT = 20;
const FRAME_BYTES = 417;
const HEADER = Buffer.from([0xff, 0xfb, 0x90, 0x04]);

const frame = Buffer.alloc(FRAME_BYTES, 0);
HEADER.copy(frame, 0);

const output = Buffer.concat(Array.from({ length: FRAME_COUNT }, () => frame));
const outPath = resolve(assetsDir, 'noop-0.5s.mp3');
writeFileSync(outPath, output);
console.log(`Generated silent MP3 (${output.length} bytes, ${FRAME_COUNT} frames) at public/assets/noop-0.5s.mp3.`);
