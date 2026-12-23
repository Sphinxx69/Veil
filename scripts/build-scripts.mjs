import { build } from 'esbuild';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = fileURLToPath(new URL('..', import.meta.url));

const entries = [
  {
    entry: resolve(rootDir, 'src/background/service-worker.ts'),
    outfile: resolve(rootDir, 'dist/service-worker.js'),
  },
  {
    entry: resolve(rootDir, 'src/content/generic-stealth.ts'),
    outfile: resolve(rootDir, 'dist/content/generic-stealth.js'),
  },
  {
    entry: resolve(rootDir, 'src/content/youtube-warp.ts'),
    outfile: resolve(rootDir, 'dist/content/youtube-warp.js'),
  },
  {
    entry: resolve(rootDir, 'src/content/spotify-guard.ts'),
    outfile: resolve(rootDir, 'dist/content/spotify-guard.js'),
  },
  {
    entry: resolve(rootDir, 'src/content/spotify-main-interceptor.ts'),
    outfile: resolve(rootDir, 'dist/content/spotify-main-interceptor.js'),
  },
];

for (const item of entries) {
  mkdirSync(dirname(item.outfile), { recursive: true });
  // MV3 content scripts and non-module service workers require self-contained IIFE output.
  await build({
    entryPoints: [item.entry],
    outfile: item.outfile,
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['chrome114'],
    minify: true,
    legalComments: 'none',
    logLevel: 'info',
  });
}

console.log(`Built ${entries.length} MV3 IIFE scripts into dist/.`);
