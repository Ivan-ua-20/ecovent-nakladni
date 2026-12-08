// Версія сайту: /api/public/version відкритий без входу й не кешується; у зібраному бандлі — відбиток public/,
// який змінюється разом із файлами сторінок (браузер після викладки сам оновлює сторінку — public/app.js).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openDb } from '../src/core/db-node.js';
import { migrate } from '../src/migrate.js';
import { createApp } from '../src/app.js';

const db = openDb(':memory:');
await migrate(db);
const app = createApp({ db, fetchFn: async () => new Response('{}'), shared: {} });

// 1. Без входу, без кешу; без збірки — 'dev' (браузер тоді нічого не перевіряє).
const r = await app.request('/api/public/version');
assert.equal(r.status, 200);
assert.equal(r.headers.get('cache-control'), 'no-store');
assert.deepEqual(await r.json(), { v: 'dev' });

// 2. Збірка вбудовує відбиток public/ у бандл Cloudflare.
const build = readFileSync(new URL('../scripts/build.mjs', import.meta.url), 'utf8');
assert.match(build, /files\('public'\)/, 'відбиток рахується з файлів public/');
assert.match(build, /replace\(\/\\r\\n\/g, '\\n'\)/, 'кінці рядків Windows не змінюють версію');
assert.equal((build.match(/__SITE_VERSION__/g) || []).length, 2, 'версія — і в бандлі Cloudflare, і в локальній версії');

// 3. Сторінка: перевірка версії, перезавантаження при переході між розділами (не з відкритим вікном).
const shell = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
assert.match(shell, /\/api\/public\/version/);
assert.match(shell, /if \(reloadIfNew\(\)\) return;/, 'route() відкриває розділ уже в новій версії');
assert.match(shell, /querySelector\('\.modal-bg'\)/, 'з відкритим вікном не перезавантажуємо');

// 4. Маркування: якщо перевірка адресного забору не вдалась — не друкуємо мовчки.
const nk = readFileSync(new URL('../public/pages/nakladna.js', import.meta.url), 'utf8');
assert.match(nk, /pre\.error && !\(await confirmDanger\(/);

console.log('site-version: ok');
