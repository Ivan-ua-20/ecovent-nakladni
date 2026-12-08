// Збирає локальну версію в папку dist/: server.mjs (один файл), public/, start.bat
import { build } from 'esbuild';
import { cpSync, rmSync, mkdirSync, writeFileSync, readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

// Версія сайту — відбиток файлів public/ (без різниці в кінцях рядків Windows/Linux). Браузер порівнює її з тією,
// з якою відкрив сторінку, і після викладки сам перезавантажується при переході між розділами (див. public/app.js).
const files = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]));
const hash = createHash('sha256');
for (const f of files('public').map((x) => x.split('\\').join('/')).sort()) hash.update(f).update('|').update(readFileSync(f).toString('latin1').replace(/\r\n/g, '\n')).update('|');
const SITE_VERSION = hash.digest('hex').slice(0, 12);

rmSync('dist', { recursive: true, force: true });
mkdirSync('dist', { recursive: true });
await build({
  entryPoints: ['src/server-node.js'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  outfile: 'dist/server.mjs',
  define: { __SITE_VERSION__: JSON.stringify(SITE_VERSION) },
  external: ['node:*'],
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});
cpSync('public', 'dist/public', { recursive: true });

// Cloudflare Pages Functions: один готовий файл (без залежностей під час збірки на Cloudflare).
mkdirSync('functions/api', { recursive: true });
await build({
  entryPoints: ['src/pages-entry.js'],
  bundle: true,
  platform: 'neutral',
  format: 'esm',
  target: 'es2022',
  mainFields: ['module', 'main'],
  conditions: ['workerd', 'worker', 'browser'],
  outfile: 'functions/api/[[path]].js',
  define: { __SITE_VERSION__: JSON.stringify(SITE_VERSION) },
  banner: { js: '// ЗГЕНЕРОВАНО: npm run build (src/pages-entry.js). Не редагуйте вручну.' },
});
cpSync('local', 'dist', { recursive: true });
console.log('dist/ готово');
