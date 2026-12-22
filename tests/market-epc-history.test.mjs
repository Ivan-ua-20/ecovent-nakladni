// Епіцентр: старі замовлення для «Реклами Епіцентру» — разове завантаження (market-epc-history) по сторінках з продовженням,
// помилка → повтор за годину, «Усі замовлення» кампанії від старту, зберігання 2 роки.
import assert from 'node:assert/strict';
import { openDb } from '../src/core/db-node.js';
import { migrate } from '../src/migrate.js';
import { createApp } from '../src/app.js';

const DAY = 86400e3;
const iso = (ago) => new Date(Date.now() - ago * DAY).toISOString();
const day = (ago) => iso(ago).slice(0, 10);
const TITLE = 'Осушувач NovaDry (2662799600)';
// 7 сторінок по 2 замовлення: від сьогодні до ~2 років тому; останнє — створене раніше за межу зберігання (змінене пізніше)
const ORDERS = Array.from({ length: 14 }, (_, i) => ({ id: `o${i}`, number: String(100 + i), createdAt: iso(i * 50 + 1), updatedAt: iso(i * 50), statusCode: i === 3 ? 'canceled' : 'completed',
  subtotal: 1000, address: { firstName: 'Олег', lastName: 'Мельник', phone: '380931112233', shipment: {} }, items: [{ id: `g${i}`, title: TITLE, quantity: 1, price: 1000 }] }));
ORDERS.push({ ...ORDERS[0], id: 'old', number: '999', createdAt: iso(800), updatedAt: iso(720) });

let fail = false;
const calls = [];
const fetchFn = async (url, opts = {}) => {
  const u = new URL(url);
  assert.equal(u.host, 'merchant-api.epicentrm.com.ua');
  const from = u.searchParams.get('filter[updatedAt][from]');
  const at = Number(u.searchParams.get('cursor')) || 0;
  calls.push({ from, at, token: opts.headers.Authorization });
  if (fail) return new Response('{"message":"збій"}', { status: 500 });
  const list = ORDERS.filter((o) => o.updatedAt >= from);
  return new Response(JSON.stringify({ current: String(at), next: at + 2 < list.length ? String(at + 2) : '', items: list.slice(at, at + 2) }));
};

const db = openDb(':memory:');
await migrate(db);
await db.run(`INSERT INTO epc_accounts (id, name, token, active, created_at) VALUES (1, 'Ековент', 't', 1, '2026-01-01'), (2, 'Вимкнений', 'off', 0, '2026-01-01')`);
const mk = () => createApp({ db, fetchFn });
const setup = await mk().request('/api/auth/setup', { method: 'POST', body: JSON.stringify({ login: 'owner', password: 'secret123' }), headers: { 'Content-Type': 'application/json' } });
const H = { 'Content-Type': 'application/json', Cookie: setup.headers.get('set-cookie').split(';')[0] };
const req = async (method, path, body, headers = H) => {
  const r = await mk().request(path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, j: await r.json().catch(() => ({})) };
};
const { key } = (await req('POST', '/api/jobs/key')).j;
const run = async () => (await req('POST', '/api/cron/run/market-epc-history', null, { 'X-Cron-Key': key })).j;
const count = async () => (await db.get(`SELECT COUNT(*) AS n FROM mp_orders WHERE mp = 'epc'`)).n;
const state = async () => JSON.parse((await db.get(`SELECT value FROM settings WHERE key = 'mp_epc_hist'`)).value)[1];

// помилка Епіцентру: записано, до години — без нових запитів
fail = true;
let r = await run();
assert.ok(r.ok && r.result.errors === 1, JSON.stringify(r));
assert.match((await state()).error, /збій/);
fail = false; calls.length = 0;
r = await run();
assert.ok(r.result.skipped && !calls.length, 'повтор — лише за годину');
const all = { 1: { ...(await state()), error_at: iso(1) } };
await db.run(`UPDATE settings SET value = ? WHERE key = 'mp_epc_hist'`, [JSON.stringify(all)]);

// перший прохід — 5 сторінок, другий — продовження до кінця; вимкнений магазин не чіпаємо
r = await run();
assert.deepEqual([r.result.shops, r.result.saved, r.result.done], [1, 10, 0], JSON.stringify(r));
assert.equal((await state()).cursor, '10');
r = await run();
assert.deepEqual([r.result.saved, r.result.done], [4, 1], JSON.stringify(r));
assert.deepEqual(calls.map((c) => c.at), [0, 2, 4, 6, 8, 10, 12, 14]);
assert.ok(calls.every((c) => c.from.slice(0, 10) === day(731) && c.token === 'Bearer t'));
assert.equal(await count(), 14, 'замовлення, створене до межі зберігання, не записуємо');
assert.equal((await db.get(`SELECT COUNT(*) AS n FROM mp_items WHERE mp = 'epc'`)).n, 0, 'довідник товарів старими позиціями не засмічуємо');
calls.length = 0;
r = await run();
assert.ok(r.result.skipped && !calls.length, 'завантажено — більше без запитів');

// чистка: Епіцентр — 2 роки, а не 45 днів
await db.run(`UPDATE mp_orders SET created_at = '2020-01-01 10:00:00' WHERE id = 'o13'`);
await db.run(`INSERT INTO settings (key, value) VALUES ('cleanup_at', '2000-01-01T00:00:00Z') ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
await req('GET', '/api/mp/shops');
assert.equal(await count(), 13, 'прибрано лише давніше за 2 роки');

// «Усі замовлення» — від старту кампанії (o0…o5 — до 251 дня тому; o3 скасоване)
const CSV = `Дані кампанії\nІдентифікатор,Ім'я,Кількість показів,Кількість кліків,Кількість замовлень,Сума замовлень\n7,NovaDry,10,1,0,0\n\nДані товарів\n#,Ідентифікатор,Ім'я,Ціна,Витрати,Сума замовлень\n1,0,${TITLE},1000,5,0\n`;
r = await req('POST', '/api/mp/epc-ads/upload', { account: 1, text: CSV, start: day(260) });
assert.equal(r.status, 200, JSON.stringify(r.j));
r = await req('GET', '/api/mp/epc-ads?account=1');
assert.deepEqual(r.j.campaigns[0].stat.all, { orders: 5, sum: 5000 });

console.log('market-epc-history: OK');
