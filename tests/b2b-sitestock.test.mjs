// Наявність із сайту: фід раз на годину, пари товарів, позначки партнеру й нам, знімок у закупівлі, збої фіду.
import assert from 'node:assert/strict';
import { openDb } from '../src/core/db-node.js';
import { migrate } from '../src/migrate.js';
import { createApp } from '../src/app.js';
import { writeBlocked } from '../src/modules/mcp/index.js';
import { autoPair } from '../src/modules/b2b/sitestock.js';

const db = openDb(':memory:');
await migrate(db);
await db.batch([
  [`INSERT INTO an_brands (id, name, keywords, sort) VALUES (901, 'Evoair', 'evoair', 98)`, []],
  // 313 — у початковому зіставленні (8069); 11 — за кодом, 12 — за артикулом, 13 — без пари, 14 — неоднозначний код
  [`INSERT INTO b2b_catalog (product_id, name, article, rrp, brand_id, manual) VALUES (313, 'Core 300', '', 1000, 901, 1), (11, 'Warmix (WARMIX) [30111]', 'WARMIX', 1000, 901, 1),
    (12, 'Yuvo', 'YUVOWH', 2000, 901, 1), (13, 'Стержень [39999]', 'SILICA', 500, 901, 1), (14, 'Classic [77164]', '', 500, 901, 1)`, []],
]);
const KEY = 'test-feed-key-0123456789';
const P = (id, model, in_stock, x = {}) => ({ id, name: `Сайт ${id}`, model, sku: '', ean: '', on: 1, in_stock, url: `https://ecovent-expert.com.ua/p${id}`, ...x });
let feed = [P(8069, 'X', 1), P(501, '30111  WARMIX', 0), P(502, '30222 YUVOWH', 1), P(503, '77164 A', 1), P(504, '77164 B', 1), P(505, 'OFF', 1, { on: 0, url: '' })];
let mode = 'ok';
const sent = [];
const urls = [];
const fetchFn = async (url, opt) => {
  const u = String(url);
  if (u.includes('ecovent-expert')) {
    urls.push(u);
    if (mode === 'off') return new Response("<div>Выгрузка portal выключена в настройках</div>");
    if (mode === 'down') throw new Error(`fetch failed ${u}`);
    if (new URL(u).searchParams.get('key') !== KEY) return new Response('Невірний ключ');
    return new Response(JSON.stringify({ products: feed }));
  }
  if (u.includes('telegram')) sent.push(JSON.parse(opt?.body || '{}').text || '');
  return new Response(JSON.stringify({ ok: true, result: {} }));
};
const mk = () => createApp({ db, fetchFn });
const JH = { 'Content-Type': 'application/json' };
const setup = await mk().request('/api/auth/setup', { method: 'POST', body: JSON.stringify({ login: 'owner', password: 'secret123' }), headers: JH });
const H = { ...JH, Cookie: setup.headers.get('set-cookie').split(';')[0] };
const call = async (method, path, body, headers = H) => {
  const r = await mk().request(path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, j: await r.json().catch(() => ({})) };
};
const ok = async (...a) => { const r = await call(...a); assert.equal(r.status, 200, `${a[0]} ${a[1]}: ${JSON.stringify(r.j)}`); return r.j; };
const p = await ok('POST', '/api/b2b/partners', { name: 'МТА' });
await call('POST', `/api/b2b/partners/${p.id}/users`, { login: 'pa', password: 'pass1234' });
await ok('PUT', `/api/b2b/partners/${p.id}/margins`, [{ brand_id: 901, margin: 20 }]);
const PA = { ...JH, Cookie: (await mk().request('/api/auth/login', { method: 'POST', headers: JH, body: JSON.stringify({ login: 'pa', password: 'pass1234' }) })).headers.get('set-cookie').split(';')[0] };
const cat = async () => new Map((await ok('GET', '/api/b2b/p/catalog', null, PA)).products.map((x) => [x.id, x]));

// до підключення — каталог як був, без позначок; фід не запитуємо
assert.equal((await cat()).get(11).site_stock, null);
const { key: cron } = await ok('POST', '/api/jobs/key');
const tick = () => ok('POST', '/api/cron/run/b2b-site', null, { 'X-Cron-Key': cron });
await tick();
assert.equal(urls.length, 0);
assert.equal((await call('POST', '/api/b2b/site-stock/sync')).status, 400);

// налаштування: лише адмін, лише наш сайт, ключ не віддається ні тут, ні в загальних налаштуваннях
for (const [m, u] of [['GET', ''], ['PUT', '/settings'], ['POST', '/sync'], ['GET', '/products?q='], ['PUT', '/pair/11']]) assert.equal((await call(m, `/api/b2b/site-stock${u}`, m === 'PUT' ? {} : null, PA)).status, 403, u);
for (const url of ['http://ecovent-expert.com.ua/x', 'https://evil.com/', 'https://ecovent-expert.com.ua.evil.com/', 'https://a@ecovent-expert.com.ua/', 'x']) assert.equal((await call('PUT', '/api/b2b/site-stock/settings', { url })).status, 400, url);
assert.equal((await call('PUT', '/api/b2b/site-stock/settings', { key: 'short' })).status, 400);
await ok('PUT', '/api/b2b/site-stock/settings', { key: KEY, show: true });
await ok('PUT', '/api/b2b/site-stock/settings', { key: '••••••', show: true });
assert.equal((await db.get(`SELECT value FROM settings WHERE key = 'b2b_site_key'`)).value, KEY, 'маска не затирає ключ');
await db.run(`INSERT INTO settings (key, value) VALUES ('an_ai_key', 'sk-secret-ai')`);
for (const u of ['/api/b2b/site-stock', '/api/bootstrap']) { const t = JSON.stringify(await ok('GET', u)); assert.ok(!t.includes(KEY) && !t.includes('sk-secret-ai') && !t.includes(cron), u); }
assert.ok(writeBlocked('/api/b2b/site-stock/settings'));

// перше оновлення: пари — з початкового списку, за кодом і за артикулом; неоднозначне не вгадуємо
await tick();
assert.equal(urls.length, 1);
const pair = async (id) => (await db.get(`SELECT site_id FROM b2b_catalog WHERE product_id = ?`, [id])).site_id;
assert.deepEqual([await pair(313), await pair(11), await pair(12), await pair(13), await pair(14)], [8069, 501, 502, null, null]);
let c = await cat();
assert.deepEqual([c.get(313).site_stock, c.get(11).site_stock, c.get(13).site_stock], [1, 0, null]);
assert.equal(c.get(11).site_url, 'https://ecovent-expert.com.ua/p501');
assert.equal(c.get(13).site_url, '');
let d = await ok('GET', '/api/b2b/site-stock');
assert.deepEqual([d.paired, d.out_open, d.unpaired.map((x) => x.product_id).sort(), d.stale, d.error], [3, 1, [13, 14], false, '']);

// не частіше ніж раз на годину; без змін у фіді товари не перезаписуються
await tick();
assert.equal(urls.length, 1);
assert.deepEqual(await ok('POST', '/api/b2b/site-stock/sync'), { count: 6, changed: 0, gone: 0, paired: 0 });

// закупівля з товаром, якого немає в наявності, оформлюється; нам видно стан тоді й зараз
const e = await ok('POST', '/api/b2b/p/entities', { kind: 'fop', name: 'ФОП Тест', code: '1234567899' }, PA);
const o = await ok('POST', '/api/b2b/p/orders', { entity_id: e.id, items: [{ product_id: 11, qty: 1 }, { product_id: 313, qty: 2 }, { product_id: 13, qty: 1 }], delivery: 'np' }, PA);
feed = feed.map((x) => (x.id === 501 ? { ...x, in_stock: 1 } : x));
assert.equal((await ok('POST', '/api/b2b/site-stock/sync')).changed, 1);
const items = new Map((await ok('GET', `/api/b2b/orders/${o.id}`)).items.map((i) => [i.product_id, i]));
assert.deepEqual([items.get(11).site_was, items.get(11).site_stock], [0, 1]);
assert.deepEqual([items.get(313).site_was, items.get(13).site_was, items.get(13).site_stock], [1, null, null]);
const po = await ok('GET', `/api/b2b/p/orders/${o.id}`, null, PA);
assert.ok(po.items.every((i) => !('site_was' in i)) && !('site_stock' in po.order));
assert.equal(po.items.find((i) => i.product_id === 11).site_stock, 1);

// чернетка: стан фіксується під час відправлення
const dr = await ok('POST', '/api/b2b/p/orders', { entity_id: e.id, items: [{ product_id: 12, qty: 1 }], delivery: 'np', draft: true }, PA);
assert.equal((await db.get(`SELECT site_stock FROM b2b_orders WHERE id = ?`, [dr.id])).site_stock, '');
await ok('POST', `/api/b2b/p/orders/${dr.id}/send`, {}, PA);
assert.equal((await db.get(`SELECT site_stock FROM b2b_orders WHERE id = ?`, [dr.id])).site_stock, '{"12":1}');

// пара вручну, «на сайті немає», автоматично
assert.equal((await ok('GET', '/api/b2b/site-stock/products?q=77164%20a')).rows[0].id, 503);
await ok('PUT', '/api/b2b/site-stock/pair/14', { site_id: 503 });
await ok('PUT', '/api/b2b/site-stock/pair/13', { site_id: 0 });
assert.equal((await call('PUT', '/api/b2b/site-stock/pair/13', { site_id: 99999 })).status, 404);
assert.equal((await ok('GET', '/api/b2b/site-stock')).unpaired.length, 0);
await ok('PUT', '/api/b2b/site-stock/pair/11', { site_id: null });
assert.equal((await ok('POST', '/api/b2b/site-stock/sync')).paired, 1);
assert.deepEqual([await pair(11), await pair(13), await pair(14)], [501, 0, 503], 'вибране вручну не змінюється');

// товар зник із сайту — без посилання й позначки
feed = feed.filter((x) => x.id !== 503);
await ok('POST', '/api/b2b/site-stock/sync');
c = await cat();
assert.deepEqual([c.get(14).site_url, c.get(14).site_stock], ['', null]);
assert.deepEqual((await ok('GET', '/api/b2b/site-stock')).unpaired.map((x) => x.product_id), [14]);

// партнеру наявність можна вимкнути — посилання лишаються, нам видно
await ok('PUT', '/api/b2b/site-stock/settings', { show: false });
c = await cat();
assert.deepEqual([c.get(313).site_stock, c.get(313).site_url], [null, 'https://ecovent-expert.com.ua/p8069']);
assert.equal((await ok('GET', '/api/b2b/catalog')).rows.find((r) => r.product_id === 313).site_stock, 1);
await ok('PUT', '/api/b2b/site-stock/settings', { show: true });

// збої: дані лишаються, помилка зрозуміла, ключа в ній немає
for (const [m, re] of [['off', /вимкнено/], ['down', /не відповідає/]]) {
  mode = m;
  const r = await call('POST', '/api/b2b/site-stock/sync');
  assert.equal(r.status, 502); assert.match(JSON.stringify(r.j), re); assert.ok(!JSON.stringify(r.j).includes(KEY));
}
mode = 'ok';
const full = feed; feed = [];
assert.equal((await call('POST', '/api/b2b/site-stock/sync')).status, 502);
feed = full;
assert.equal((await cat()).get(313).site_stock, 1);
// понад 6 годин без оновлення — позначки ховаються, посилання лишаються
await db.run(`UPDATE settings SET value = ? WHERE key = 'b2b_site_ok_at'`, [new Date(Date.now() - 7 * 3600000).toISOString()]);
c = await cat();
assert.deepEqual([c.get(313).site_stock, c.get(313).site_url], [null, 'https://ecovent-expert.com.ua/p8069']);
assert.equal((await ok('GET', '/api/b2b/site-stock')).stale, true);
mode = 'down';
await call('POST', '/api/b2b/site-stock/sync'); await call('POST', '/api/b2b/site-stock/sync');
assert.equal(JSON.parse((await db.get(`SELECT value FROM settings WHERE key = 'b2b_site_run'`)).value).warned, true);
mode = 'ok';
await ok('POST', '/api/b2b/site-stock/sync');
assert.equal((await cat()).get(313).site_stock, 1);

// обірваний фід не знімає пів каталогу
feed = [...full, ...Array.from({ length: 40 }, (_, i) => P(9000 + i, `M${i}`, 1))];
await ok('POST', '/api/b2b/site-stock/sync');
feed = full;
assert.equal((await call('POST', '/api/b2b/site-stock/sync')).status, 502);

// автопошук: зайнятий товар не беремо; короткий артикул не вгадуємо
const S = [{ id: 1, model: '30111 AB', sku: '', ean: '', enabled: 1 }];
assert.equal(autoPair({ name: 'A [30111]' }, S), 1);
assert.equal(autoPair({ name: 'A [30111]' }, S, new Set([1])), null);
assert.equal(autoPair({ name: 'A', article: 'AB' }, S), null);
console.log('OK — наявність із сайту');
