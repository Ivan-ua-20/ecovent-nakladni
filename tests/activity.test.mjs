// «Історія обробки»: дії з усіх розділів в одному журналі — накладні, B2B, рітейл, маркетплейси, друк; доступ і фільтри.
import assert from 'node:assert/strict';
import { openDb } from '../src/core/db-node.js';
import { migrate } from '../src/migrate.js';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/core/auth.js';

const db = openDb(':memory:');
await migrate(db);
const ago = (d) => new Date(Date.now() - d * 86400000).toISOString();
const kyiv = (iso) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv', dateStyle: 'short', timeStyle: 'medium' }).format(new Date(iso));
// ---- дані «до оновлення»: версії накладних, історія B2B, рітейл, маркетплейси
await db.run(`INSERT INTO versions (order_id, created_at, reason, fop_name, total, data_hash, data, user_name) VALUES
  ('777', ?, 'Перше відкриття', 'ФОП А', 100, 'h', '{"order":{"orderId":"777","buyer":{"name":"Іван Петренко"},"delivery":{"ttn":"20450000000001"}}}', 'Юлія'),
  ('777', ?, 'Друк', 'ФОП А', 100, 'h', '{"order":{"buyer":{"name":"Іван Петренко"},"delivery":{"ttn":"20450000000001"}}}', 'Юлія'),
  ('700', ?, 'Друк', 'ФОП Б', 50, 'h', '{}', 'Юлія'), ('demo', ?, 'Друк', '', 1, 'h', '{}', 'Юлія')`, [ago(3), ago(3), ago(40), ago(1)]);
await db.run(`INSERT INTO b2b_partners (id, name, created_at) VALUES (1, 'Клімат', ?)`, [ago(50)]);
await db.run(`INSERT INTO b2b_orders (id, partner_id, kind, status, total, client_name, ttn, created_at) VALUES (5, 1, 'client', 'new', 900, 'Олег', '20450000000005', ?)`, [ago(5)]);
await db.run(`INSERT INTO b2b_order_log (order_id, at, user_name, action) VALUES (5, ?, 'Партнер', 'створено замовлення'), (5, ?, 'авто', 'статус: Нове → В роботі')`, [ago(5), ago(4)]);
await db.run(`INSERT INTO b2b_files (id, order_id, kind, name, mime, created_at) VALUES (9, 5, 'label', 'l.pdf', 'application/pdf', ?)`, [ago(4)]).catch((e) => assert.fail(e.message));
await db.run(`INSERT INTO rzs_accounts (id, name, token, active, created_at) VALUES (1, 'Розетка', 'tok', 1, ?)`, [ago(50)]);
await db.run(`INSERT INTO rzs_orders (id, account_id, order_num, status, customer, created_at, confirmed_at, ttn, ttn_at, note, products) VALUES
  ('u1', 1, 'РОЗ1', 'shipping', 'Марія', ?, ?, '20450000000011', ?, 'ТТН створив(ла) Данило · Київ', '[]'),
  ('u2', 1, 'РОЗ2', 'new', 'Світлана', ?, '', '', '', '', '[{"supplierCode":"EV-1","quantity":1}]')`, [ago(6), ago(6), ago(5), ago(1)]);
await db.run(`INSERT INTO rz_accounts (id, name, username, password, active, created_at) VALUES (1, 'Магазин 1', 'a', 'b', 1, ?), (2, 'Магазин 2', 'c', 'd', 1, ?)`, [ago(50), ago(50)]).catch((e) => assert.fail(e.message));
const mp = (id, acc, by) => db.run(`INSERT INTO mp_orders (mp, account_id, id, number, created_at, status, status_name, status_group, customer, total, called_at, called_by) VALUES ('rozetka', ?, ?, ?, ?, '26', 'Обробляється', 1, 'Покупець', 300, ?, ?)`,
  [acc, id, id, kyiv(ago(2)), by ? ago(2) : '', by]);
await mp('900001', 1, 'Дмитро');
await mp('900002', 2, 'Дмитро');

const json = (o, status = 200) => new Response(JSON.stringify(o), { status });
const fetchFn = async (url) => {
  const p = new URL(url).pathname;
  if (p.startsWith('/dropshipping/orders/confirm/')) return json({ data: { orderStatus: 'confirmed' } });
  if (/marking/i.test(p)) return new Response(new TextEncoder().encode('%PDF-1.4'), { status: 200, headers: { 'Content-Type': 'application/pdf' } });
  return json({ message: 'unexpected' }, 500);
};
const app = createApp({ db, fetchFn });
const J = { 'Content-Type': 'application/json' };
const setup = await app.request('/api/auth/setup', { method: 'POST', body: JSON.stringify({ login: 'owner', password: 'secret123', name: 'Власник' }), headers: J });
const H = { ...J, Cookie: setup.headers.get('set-cookie').split(';')[0] };
const req = async (m, p, b, h = H) => { const r = await app.request(p, { method: m, headers: h, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, j: await r.json().catch(() => null) }; };
const list = async (q = '', h = H) => (await req('GET', `/api/activity${q ? `?${q}` : ''}`, null, h)).j;
const row = (l, t) => l.rows.find((r) => r.okey === t);
const chain = async (key, h = H) => (await req('GET', `/api/activity/order?key=${encodeURIComponent(key)}`, null, h)).j.rows;

// 1) минулі 30 днів підтягнуто з усіх розділів
let l = await list();
assert.deepEqual(l.rows.map((r) => r.okey).sort(), ['777', '900001', '900002', 'B2B-5', 'РОЗ1'].sort(), 'старіше 30 днів і demo — ні');
assert.equal(l.total, 5);
assert.deepEqual([row(l, '777').type, row(l, '777').party, row(l, '777').fop, row(l, '777').users.join(), row(l, '777').prints], ['fop', 'Іван Петренко', 'ФОП А', 'Юлія', 1]);
assert.equal(row(l, 'B2B-5').party, 'Клімат · Олег');
let ch = await chain('РОЗ1');
assert.deepEqual(ch.map((x) => [x.act, x.user_name]), [['ttn', 'Данило'], ['confirm', '']], 'хто підтвердив раніше — невідомо, хто створив ТТН — збереглося');
assert.ok((await chain('777'))[0].version_id);
assert.ok((await chain('B2B-5'))[0].auto);
// повторне читання нічого не дублює
const count = async () => (await db.get(`SELECT COUNT(*) AS n FROM order_log`)).n;
const n0 = await count();
await list(); await list();
assert.equal(await count(), n0);

// 2) нові дії
assert.equal((await req('POST', '/api/rzs/orders/u2/confirm', {})).status, 200);
assert.equal((await req('POST', '/api/mp/called', { account: 1, id: '900001' })).status, 200);
assert.equal((await req('POST', '/api/rzs/orders/u1/doc-opened', {})).status, 200);
const v = await db.get(`SELECT id FROM versions WHERE order_id = '777' ORDER BY id DESC`);
assert.equal((await req('POST', `/api/versions/${v.id}/printed`, { how: 'print' })).status, 200);
await app.request('/api/b2b/label/5', { headers: H });
await app.request('/api/b2b/label/5', { headers: H });
await db.run(`INSERT INTO b2b_order_log (order_id, at, user_name, action) VALUES (5, ?, 'Власник', 'зміни: Fan 1 → 2 шт')`, [new Date().toISOString()]);
l = await list();
assert.deepEqual([row(l, 'РОЗ2').last_text, row(l, 'РОЗ2').last_by], ['підтверджено замовлення', 'Власник']);
assert.equal(row(l, 'B2B-5').prints, 2, 'кожен друк записано');
assert.ok(row(l, 'B2B-5').acts.includes('edit'), 'зміна B2B видна одразу');
assert.equal(row(l, '777').prints, 2);
assert.ok(row(l, 'РОЗ1').acts.includes('print'));

// 3) передано в LP-CRM — уся історія під одним номером
assert.equal((await req('PUT', '/api/rzs/orders/u2/crm-link', { crm: '108500' })).status, 200);
l = await list();
assert.ok(!row(l, 'РОЗ2') && row(l, '108500').type === 'rzs');
assert.deepEqual((await chain('108500')).map((x) => x.act), ['crm', 'confirm']);
// № LP-CRM з'явився сам (статус оновлено) — щогодинна прив'язка
await db.run(`UPDATE b2b_orders SET crm_id = '108600' WHERE id = 5`);
const { key } = (await req('POST', '/api/jobs/key')).j;
const cr = await req('POST', '/api/cron/run/history', null, { 'X-Cron-Key': key });
assert.ok(cr.j.result.relinked, JSON.stringify(cr.j));
l = await list();
assert.ok(row(l, '108600') && !row(l, 'B2B-5'));

// 4) фільтри
const keys = async (q) => (await list(q)).rows.map((r) => r.okey).sort();
assert.deepEqual(await keys('type=mp'), ['900001', '900002']);
assert.deepEqual(await keys(`user=${encodeURIComponent('Юлія')}`), ['777']);
assert.deepEqual(await keys('act=confirm'), ['108500', 'РОЗ1']);
assert.deepEqual(await keys(`act=confirm&user=${encodeURIComponent('Власник')}`), ['108500']);
assert.deepEqual(await keys(`q=${encodeURIComponent('петренко')}`), ['777'], 'малими літерами');
assert.deepEqual(await keys(`q=${encodeURIComponent('іван петренко')}`), ['777']);
assert.deepEqual(await keys('q=20450000000011'), ['РОЗ1']);
assert.deepEqual(await keys(`fop=${encodeURIComponent('ФОП А')}`), ['777']);
const day = (d) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv' }).format(new Date(Date.now() - d * 86400000));
assert.deepEqual(await keys(`from=${day(3)}&to=${day(3)}`), ['777']);
assert.ok((await req('GET', '/api/activity/users')).j.some((u) => u.name === 'Юлія' && u.orders === 1));

// 4а) «Склад: друк» — що надруковано, коли й ким
const kinds = (r) => r.printed.map((x) => `${x.kind}:${x.user}:${x.n}`).sort();
l = await list();
assert.deepEqual(kinds(row(l, '108600')), ['mark:Власник:2']);
assert.deepEqual(kinds(row(l, 'РОЗ1')), ['doc:Власник:1']);
assert.deepEqual(kinds(row(l, '777')), ['inv:Власник:1', 'inv:Юлія:1']);
assert.deepEqual(kinds(row(l, '900001')), []);
assert.equal((await req('POST', '/api/rzs/markings', { ids: ['u1'] })).status, 200);
assert.deepEqual(kinds(row(await list(), 'РОЗ1')), ['doc:Власник:1', 'mark:Власник:1']);
assert.deepEqual(await keys('print=mark'), ['108600', 'РОЗ1']);
assert.deepEqual(await keys('print=inv'), ['777']);
assert.deepEqual(await keys(`print=inv&user=${encodeURIComponent('Юлія')}`), ['777']);
assert.deepEqual(await keys(`print=mark&user=${encodeURIComponent('Юлія')}`), []);
assert.deepEqual(await keys('print=none'), ['108500', '900001', '900002']);
assert.deepEqual(await keys(`from=${day(3)}&to=${day(3)}&print=any`), ['777']);
assert.deepEqual(kinds(row(await list(`from=${day(3)}&to=${day(3)}`), '777')), ['inv:Власник:1', 'inv:Юлія:1'], 'друк — за весь час, не лише за період');

// 5) доступ: менеджер без B2B і рітейлу, лише магазин 1 — бачить свій магазин і друк, але не внутрішні дії B2B
await db.run(`INSERT INTO users (login, name, role, password_hash, active, created_at, access) VALUES ('m', 'Менеджер', 'manager', ?, 1, ?, ?)`,
  [await hashPassword('secret123'), ago(1), JSON.stringify({ b2b: 'none', retail: 'none', market: 'work', returns: 'none', shops: ['rozetka:1'], tg: [] })]);
const lr = await app.request('/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ login: 'm', password: 'secret123' }) });
assert.equal(lr.status, 200, await lr.clone().text());
const M = { ...J, Cookie: lr.headers.get('set-cookie').split(';')[0] };
l = await list('', M);
assert.deepEqual(l.rows.map((r) => r.okey).sort(), ['108600', '777', '900001', 'РОЗ1'].sort());
assert.ok((await chain('108600', M)).every((x) => x.area === 'nakl'), 'лише друк');
assert.equal((await chain('900002', M)).length, 0);
assert.equal((await app.request('/api/activity', {})).status, 401);

// 6) збій журналу не ламає саму дію
await db.run(`ALTER TABLE order_log RENAME TO order_log_x`);
const err = console.error; console.error = () => {};
assert.equal((await req('POST', '/api/mp/called', { account: 1, id: '900001', undo: true })).status, 200);
console.error = err;
console.log('OK — історія обробки: усі розділи, минулі 30 днів, друк, прив\'язка до LP-CRM, фільтри, доступ');
