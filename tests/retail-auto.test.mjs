// Рітейл → автоматичне підтвердження нових замовлень Розетки: типово вимкнено; вік, інтервал, години; що лишається менеджеру;
// перед підтвердженням — свіжі статуси; помилка Розетки видна в замовленні й повторюється.
import assert from 'node:assert/strict';
import { openDb } from '../src/core/db-node.js';
import { migrate } from '../src/migrate.js';
import { createApp } from '../src/app.js';
import { autoInHours } from '../src/modules/retail/index.js';
import { rzsDateTime } from '../src/integrations/rozetka-supplier.js';

// години роботи, зокрема через північ
assert.ok(autoInHours('03:00', '', ''));
assert.ok(autoInHours('09:00', '09:00', '18:00') && !autoInHours('18:00', '09:00', '18:00') && !autoInHours('08:59', '09:00', '18:00'));
assert.ok(autoInHours('23:30', '22:00', '06:00') && autoInHours('05:59', '22:00', '06:00') && !autoInHours('12:00', '22:00', '06:00'));

const db = openDb(':memory:');
await migrate(db);
const now = new Date().toISOString();
await db.run(`INSERT INTO rzs_accounts (id, name, token, active, created_at) VALUES (1, 'Розетка', 'tok', 1, ?)`, [now]);
await db.run(`INSERT INTO rzs_products (code, product_id, name) VALUES ('EV-1', 501, 'Осушувач'), ('EV-2', NULL, '')`);
const ago = (min) => rzsDateTime(new Date(Date.now() - min * 60e3));
const ORDERS = new Map();
const add = (n, min, x = {}) => ORDERS.set(`id-${n}`, { orderId: `id-${n}`, orderNum: `РОЗ${n}`, createdAt: ago(min), updatedAt: ago(min), orderStatus: 'new', snRequired: false, customerName: 'Покупець',
  products: [{ supplierCode: 'EV-1', rzCode: 1, quantity: 2 }], ...x });
add(1, 45);
add(2, 10); // ще молоде
add(3, 45, { orderStatus: 'updated' });
add(4, 45, { snRequired: true });
add(5, 45, { products: [{ supplierCode: 'EV-2', rzCode: 2, quantity: 1 }] });
add(6, 60); // Розетка відмовить
add(7, 60); // скасують на Розетці до підтвердження
add(8, 60 * 24 * 5); // давніше за 3 дні
const confirms = [];
let refuse = new Set(['id-6']);
let listFail = false;
const json = (o, status = 200) => new Response(JSON.stringify(o), { status });
const fetchFn = async (url, opts = {}) => {
  const u = new URL(url);
  assert.equal(u.hostname, 'api-cabinet-supplier.rozetka.com.ua');
  if (u.pathname === '/dropshipping/orders') return listFail ? json({ message: 'Internal error' }, 500) : json({ totalCount: ORDERS.size, currentPage: 1, orders: [...ORDERS.values()] });
  const id = u.pathname.match(/^\/dropshipping\/orders\/confirm\/(.+)$/)?.[1];
  assert.ok(id, url);
  confirms.push([id, JSON.parse(opts.body).products]);
  if (refuse.has(id)) return json({ message: 'Order cannot be confirmed' }, 422);
  ORDERS.get(id).orderStatus = 'confirmed';
  return json({ data: { orderStatus: 'confirmed' } });
};
const mk = () => createApp({ db, fetchFn });
const setup = await mk().request('/api/auth/setup', { method: 'POST', body: JSON.stringify({ login: 'owner', password: 'secret123' }), headers: { 'Content-Type': 'application/json' } });
const H = { 'Content-Type': 'application/json', Cookie: setup.headers.get('set-cookie').split(';')[0] };
const req = async (method, path, body, headers = H) => { const r = await mk().request(path, { method, headers, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, j: await r.json() }; };
const { key } = (await req('POST', '/api/jobs/key')).j;
const cron = async () => { const r = await req('POST', '/api/cron/run/rzsconfirm', null, { 'X-Cron-Key': key }); assert.equal(r.status, 200); return r.j.result; };
const order = (n) => db.get(`SELECT * FROM rzs_orders WHERE id = ?`, [`id-${n}`]);
const later = () => db.run(`UPDATE rzs_accounts SET auto_at = ?`, [new Date(Date.now() - 31 * 60e3).toISOString()]);

// 1) типово вимкнено — жодного запиту до Розетки
assert.equal((await cron()).skipped, 'автопідтвердження вимкнено');
assert.equal(confirms.length, 0);

// 2) години: лише обидві разом; увімкнення — в журналі; збереження інших полів налаштування не вимикає
assert.equal((await req('PUT', '/api/rzs/accounts/1', { auto_confirm: true, auto_from: '09:00', auto_to: '' })).status, 400);
assert.equal((await req('PUT', '/api/rzs/accounts/1', { auto_confirm: true, auto_every: '30', auto_delay: '30' })).status, 200);
assert.equal((await req('PUT', '/api/rzs/accounts/1', { name: 'Ековент' })).status, 200);
const acc = (await req('GET', '/api/rzs/accounts')).j[0];
assert.deepEqual([acc.auto_confirm, acc.auto_every, acc.auto_delay, acc.auto_from], [true, 30, 30, '']);
assert.equal((await db.get(`SELECT COUNT(*) AS n FROM audit_log WHERE action LIKE 'увімкнено автопідтвердження%'`)).n, 1);

// 3) Розетка не віддала список — нічого не підтверджуємо
listFail = true;
assert.ok((await cron()).error);
assert.equal(confirms.length, 0);
listFail = false;

// 4) перший запуск: свіжі статуси (7 скасовано), підтверджено лише 1; решта — менеджеру з причиною
await db.run(`INSERT INTO rzs_orders (id, account_id, order_num, status, created_at, products) VALUES ('id-7', 1, 'РОЗ7', 'new', ?, '[{"supplierCode":"EV-1","quantity":1}]')`, [ago(60)]);
ORDERS.get('id-7').orderStatus = 'deleted';
assert.ok((await cron()).fresh, 'інтервал ще не минув');
await later();
let r = await cron();
assert.deepEqual([r.confirmed, r.manual, r.failed], [1, 3, 1], JSON.stringify(r));
assert.deepEqual(confirms.map((x) => x[0]).sort(), ['id-1', 'id-6']);
assert.deepEqual(confirms.find((x) => x[0] === 'id-1')[1], [{ supplierCode: 'EV-1', confirmedQuantity: 2 }], 'повна кількість');
let o = await order(1);
assert.equal(o.status, 'confirmed');
assert.ok(o.auto_at && o.confirmed_at);
assert.equal(o.note, 'підтверджено автоматично');
assert.equal((await order(2)).status, 'new', 'молодше за 30 хв');
assert.match((await order(3)).auto_error, /змінилося/);
assert.match((await order(4)).auto_error, /серійні/);
assert.match((await order(5)).auto_error, /EV-2/);
assert.match((await order(6)).auto_error, /cannot be confirmed/);
assert.equal((await order(8)).status, 'new', 'давніші за 3 дні не чіпаємо');

// 5) інтервал не минув — без запитів; минув — відмова Розетки пробується ще раз, помилка зникає
assert.ok((await cron()).fresh);
refuse = new Set();
await later();
r = await cron();
assert.deepEqual([r.confirmed, r.failed], [1, 0]);
o = await order(6);
assert.deepEqual([o.status, o.auto_error], ['confirmed', '']);

// 6) менеджер підтвердив вручну — позначки «автоматично» немає
assert.equal((await req('POST', '/api/rzs/orders/id-3/confirm', {})).status, 200);
o = await order(3);
assert.deepEqual([o.auto_at, o.auto_error, /^підтвердив/.test(o.note)], ['', '', true]);

// 7) понад 10 за раз — решта наступним запуском, не чекаючи інтервалу
for (let i = 20; i < 32; i++) add(i, 40);
await later();
assert.equal((await cron()).confirmed, 10);
assert.equal((await cron()).confirmed, 2);

// 8) вимкнули — зупинилось
await req('PUT', '/api/rzs/accounts/1', { auto_confirm: false });
add(40, 40);
await later();
assert.ok((await cron()).skipped);
assert.equal(ORDERS.get('id-40').orderStatus, 'new');

console.log('retail-auto: ok');
