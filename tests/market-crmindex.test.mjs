// «Знайти в LP-CRM»: індекс замовлень LP-CRM (crmindex.js) — статус «Новый», телефон у будь-якому з статусів, ТТН, дописана
// пізніше, поділ періоду при 300+ замовленнях, бронь від одночасного оновлення, помилка LP-CRM не губить місце.
import assert from 'node:assert/strict';
import { openDb } from '../src/core/db-node.js';
import { migrate } from '../src/migrate.js';
import { createApp } from '../src/app.js';
import { createCrmIndex, INDEX_STATUSES } from '../src/modules/market/crmindex.js';

const db = openDb(':memory:');
await migrate(db);
const now = new Date().toISOString();
const dayAgo = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
await db.batch([
  [`UPDATE settings SET value = 'k' WHERE key = 'lpcrm_key'`, []],
  [`INSERT INTO settings (key, value) VALUES ('an_status_names', '{"3":"Новый","14":"Отправлен"}') ON CONFLICT(key) DO UPDATE SET value = excluded.value`, []],
  [`INSERT INTO rz_accounts (id, name, username, password, token, token_at, active, created_at) VALUES (1, 'Ековент', 'u', 'p', 'rztok', ?, 1, ?)`, [now, now]],
]);
const ins = (id, phone, ttn = '') => db.run(`INSERT INTO mp_orders (mp, account_id, id, number, created_at, changed_at, status, status_name, customer, phone, total, items, status_group, ttn)
  VALUES ('rozetka', 1, ?, ?, ?, ?, '26', 'x', 'Покупець', ?, 1000, '[]', 1, ?)`, [id, id, `${dayAgo(1)} 10:00:00`, `${dayAgo(1)} 10:00:00`, phone, ttn]);
await ins('B1', '380671000001', '20450000000001'); // LP-CRM: «Новый», та сама ТТН
await ins('B2', '380671000002'); // LP-CRM: «Отправлен», інша ТТН — лише телефон (і давнє замовлення того ж покупця)
await ins('B3', '380671000003', '20450000000003'); // LP-CRM: «Новый», ТТН ще не вписано
await ins('B4', '380671000004'); // немає в LP-CRM

const o = (id, status, phone, ttn, ago = 1) => ({ id, status: String(status), phone, ttn, datetime: `${dayAgo(ago)} 12:00:00`, bayer_name: 'Покупець', products: [] });
const CRM = new Map([
  ['C-1', o('1001', 3, '0671000001', '20450000000001')],
  ['C-2-old', o('1000', 14, '0671000002', '20450000000098', 40)],
  ['C-2', o('1002', 14, '0671000002', '20450000000099')],
  ['C-3', o('1003', 3, '0500000000', '')],
]);
for (let i = 0; i < 320; i++) CRM.set(`M-${i}`, o(String(5000 + i), 18, `0930000${String(i).padStart(3, '0')}`, '', i % 50));
const calls = [];
let broken = false;
const fetchFn = async (url, opts = {}) => {
  const u = new URL(url);
  assert.ok(u.hostname.endsWith('lp-crm.biz'), `неочікуваний запит ${url}`);
  const method = u.pathname.match(/\/api\/(\w+)\.html/)[1];
  const p = Object.fromEntries(new URLSearchParams(opts.body));
  calls.push({ method, p });
  if (broken) return new Response('<html>502</html>', { status: 502 });
  const json = (x) => new Response(JSON.stringify(x));
  if (method === 'getOrdersByID') return json({ status: 'ok', data: p.order_id.split(',').filter((c) => CRM.has(c)).map((c) => ({ order_id: c, ...CRM.get(c) })) });
  if (method === 'getOrdersIdByStatus') {
    const list = [...CRM].filter(([, x]) => x.status === p.status && x.datetime.slice(0, 10) >= p.date_start && x.datetime.slice(0, 10) <= p.date_end).map(([c]) => c);
    return json(list.length ? { status: 'ok', data: list.slice(0, 300) } : { status: 'error', message: 'Заказы не найдены' });
  }
  return json({ status: 'ok', data: {} });
};
// пауза 1,5 с між запитами до LP-CRM — у тесті без неї
const realTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...a) => realTimeout(fn, ms > 1000 && ms < 10000 ? 0 : ms, ...a);

const mk = () => createApp({ db, fetchFn });
const setup = await mk().request('/api/auth/setup', { method: 'POST', body: JSON.stringify({ login: 'owner', password: 'secret123' }), headers: { 'Content-Type': 'application/json' } });
const H = { 'Content-Type': 'application/json', Cookie: setup.headers.get('set-cookie').split(';')[0] };
const post = async (path, body = {}) => { const r = await mk().request(path, { method: 'POST', headers: H, body: JSON.stringify(body) }); return { status: r.status, j: await r.json() }; };
const runIndex = async () => { for (let i = 0; i < 40; i++) { const r = await post('/api/mp/crm/index'); assert.equal(r.status, 200, JSON.stringify(r.j)); if (r.j.done) return r.j; } throw new Error('індекс не завершився'); };
const find = async () => (await post('/api/mp/crm/find', { orders: ['B1', 'B2', 'B3', 'B4'].map((id) => ({ account: 1, id })) })).j;

// 1) Помилка LP-CRM — зрозуміла відповідь, бронь знято, наступний крок продовжує.
broken = true;
assert.equal((await post('/api/mp/crm/index')).status, 502);
broken = false;
let r = await runIndex();
assert.deepEqual(r.warnings, [], '«не знайдено» для порожнього статусу — не попередження');
const asked = new Set(calls.filter((x) => x.method === 'getOrdersIdByStatus').map((x) => Number(x.p.status)));
assert.deepEqual([...INDEX_STATUSES].filter((x) => !asked.has(x)), [], 'усі статуси перевірено');
assert.ok(asked.has(3) && asked.has(60) && asked.has(56), '«Новый», «Ведеться переписка», «Обработано менеджером»');
assert.equal((await db.get(`SELECT COUNT(*) AS n FROM mp_crm_index`)).n, CRM.size, 'понад 300 замовлень одного статусу — прочитано всі');

// 2) Свіжий індекс — без запитів до LP-CRM.
let n = calls.length;
assert.equal((await post('/api/mp/crm/index')).j.done, true);
assert.equal(calls.length, n);

// 3) Пошук: «Новый» за ТТН — одразу; «Отправлен» за телефоном — пропозиція, ближче за датою першим, зі статусом.
r = await find();
assert.deepEqual(r.linked.map((x) => [x.number, x.crm_id]), [['B1', '1001']]);
assert.deepEqual(r.suggest.map((x) => x.number), ['B2']);
assert.deepEqual(r.suggest[0].crm.map((x) => [x.id, x.by, x.status]), [['1002', 'телефон', 'Отправлен'], ['1000', 'телефон', 'Отправлен']]);
assert.equal(r.notFound, 2);
assert.equal((await db.get(`SELECT crm_id FROM mp_orders WHERE id = 'B2'`)).crm_id, '', 'за телефоном сам не прив\'язує');

// 4) ТТН дописали в LP-CRM, статус той самий — наступне оновлення її бачить; незмінені не перечитуються.
CRM.get('C-3').ttn = '20450000000003';
await db.run(`UPDATE settings SET value = json_set(value, '$.at', ?) WHERE key = 'mp_crm_index'`, [new Date(Date.now() - 11 * 60e3).toISOString()]);
n = calls.length;
await runIndex();
const reread = calls.slice(n).filter((x) => x.method === 'getOrdersByID').flatMap((x) => x.p.order_id.split(','));
assert.deepEqual(reread, ['C-3'], 'перечитано лише відкрите без ТТН');
r = await find();
assert.deepEqual(r.linked.map((x) => [x.number, x.crm_id]), [['B3', '1003']]);

// 5) Хтось уже оновлює — busy, без запитів до LP-CRM.
await db.run(`UPDATE settings SET value = json_set(value, '$.at', '2020-01-01T00:00:00.000Z') WHERE key = 'mp_crm_index'`);
await db.run(`UPDATE settings SET value = ? WHERE key = 'mp_crm_index_lock'`, [new Date(Date.now() + 60e3).toISOString()]);
n = calls.length;
const busy = await createCrmIndex({ db, fetchFn }).step({ subdomain: 'x', key: 'k' });
assert.equal(busy.busy, true);
assert.equal(calls.length, n);

console.log('market-crmindex: ok');
