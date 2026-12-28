// Ціни партнера для XML-фідів сайту: окремий ключ, лише читання, ті самі ціни, що в каталозі партнера (з акціями).
import assert from 'node:assert/strict';
import { openDb } from '../src/core/db-node.js';
import { migrate } from '../src/migrate.js';
import { createApp } from '../src/app.js';
import { writeBlocked } from '../src/modules/mcp/index.js';

const db = openDb(':memory:');
await migrate(db);
const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv' }).format(new Date());
await db.batch([
  [`INSERT INTO an_brands (id, name, keywords, sort) VALUES (901, 'Evoair', 'evoair', 98), (902, 'Ergovent', 'ergovent', 99)`, []],
  [`INSERT INTO b2b_catalog (product_id, name, article, rrp, brand_id, manual) VALUES (11, 'Warmix (WARMIX) [30111]', 'WARMIX', 1000, 901, 1), (12, 'Yuvo без коду', '', 2000, 901, 1),
    (13, 'Без ціни [30113]', '', 0, 901, 1), (21, 'Дифузор [40021]', '', 500, 902, 1)`, []],
]);
const mk = () => createApp({ db, fetchFn: async () => new Response(JSON.stringify({ ok: true, result: {} })) });
const J = { 'Content-Type': 'application/json' };
const setup = await mk().request('/api/auth/setup', { method: 'POST', body: JSON.stringify({ login: 'owner', password: 'secret123' }), headers: J });
const H = { ...J, Cookie: setup.headers.get('set-cookie').split(';')[0] };
const call = async (method, path, body, headers = H) => {
  const r = await mk().request(path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, j: await r.json().catch(() => ({})) };
};
const p = (await call('POST', '/api/b2b/partners', { name: 'МТА' })).j;
await call('POST', `/api/b2b/partners/${p.id}/users`, { login: 'pa', password: 'pass1234' });
await call('PUT', `/api/b2b/partners/${p.id}/margins`, [{ brand_id: 901, margin: 20 }]);
const url = `/api/public/b2b-prices/${p.id}`;
const withKey = (k) => ({ Authorization: `Bearer ${k}` });

// без ключа й доки ключа не створено — нічого не віддаємо
assert.equal((await call('GET', url, null, {})).status, 401);
assert.equal((await call('GET', url, null, withKey('ecf_x'))).status, 401);
assert.equal((await call('GET', url)).status, 401, 'навіть з входом на сайт — потрібен ключ');
assert.equal((await call('GET', '/api/b2b/feed-prices/key')).j.exists, false);

// ключ створює лише адмін; повністю видно один раз
const pa = { ...J, Cookie: (await mk().request('/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ login: 'pa', password: 'pass1234' }) })).headers.get('set-cookie').split(';')[0] };
assert.equal((await call('POST', '/api/b2b/feed-prices/key', null, pa)).status, 403);
assert.equal((await call('GET', '/api/b2b/feed-prices/key', null, pa)).status, 403);
const { key } = (await call('POST', '/api/b2b/feed-prices/key')).j;
assert.match(key, /^ecf_[0-9a-f]{48}$/);
const info = (await call('GET', '/api/b2b/feed-prices/key')).j;
assert.ok(info.exists && !JSON.stringify(info).includes(key));
assert.ok(!(await db.all(`SELECT value FROM settings`)).some((r) => String(r.value).includes(key)), 'у базі — лише відбиток');
assert.ok(writeBlocked('/api/b2b/feed-prices/key'), 'через Claude ключ не створюється');

// ціни: лише відкриті бренди, лише з РРЦ; код — з назви
const r = await call('GET', url, null, withKey(key));
assert.equal(r.status, 200);
assert.deepEqual(r.j.products, [
  { id: 11, name: 'Warmix (WARMIX) [30111]', article: 'WARMIX', code: '30111', price: 800 },
  { id: 12, name: 'Yuvo без коду', article: '', code: '', price: 1600 },
]);
assert.ok((await call('GET', '/api/b2b/feed-prices/key')).j.used_at);
assert.equal((await call('GET', '/api/public/b2b-prices/999', null, withKey(key))).status, 404);
// ключ не відкриває нічого іншого
assert.equal((await call('GET', '/api/v1/products', null, withKey(key))).status, 401);
assert.equal((await call('GET', '/api/b2b/partners', null, withKey(key))).status, 401);

// акція: та сама ціна, що бачить партнер у каталозі
const promo = await call('POST', '/api/b2b/promos', { name: 'Акція', date_from: today, date_to: today, min_margin: 15, partners: [p.id], items: [{ level: 'product', ref_id: 11, sale_price: 700 }] });
assert.equal(promo.status, 200, promo.j.error);
const now = (await call('GET', url, null, withKey(key))).j.products.find((x) => x.id === 11).price;
assert.equal(now, 595);
assert.equal(now, (await call('GET', '/api/b2b/p/catalog', null, pa)).j.products.find((x) => x.id === 11).price);

// новий ключ вимикає старий; вимкнений партнер — без цін
const k2 = (await call('POST', '/api/b2b/feed-prices/key')).j.key;
assert.equal((await call('GET', url, null, withKey(key))).status, 401);
assert.equal((await call('GET', url, null, withKey(k2))).status, 200);
await db.run(`UPDATE b2b_partners SET active = 0 WHERE id = ?`, [p.id]);
assert.equal((await call('GET', url, null, withKey(k2))).status, 404);
console.log('b2b-feedprices: OK');
