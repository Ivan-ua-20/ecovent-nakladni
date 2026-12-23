// Маркетплейси → Сайт iHunt ↔ LP-CRM: пошук (номер у коментарі, телефон + сума — одразу; лише телефон — пропозиція),
// ручна прив'язка, «Створити в LP-CRM» (оплата, товар за кодом, сайт, канал), фільтр, довідник товарів, налаштування, доступи.
import assert from 'node:assert/strict';
import { openDb } from '../src/core/db-node.js';
import { migrate } from '../src/migrate.js';
import { createApp } from '../src/app.js';
import { sitePayment } from '../src/modules/market/crm.js';

// ---------- вид оплати ----------
const base = { mp: 'site', total: 3000, delivery: 'Нова Пошта' };
assert.deepEqual([sitePayment({ ...base, pay_kind: 'cod', pay_type: 'Оплата при отриманні' }).payment, sitePayment({ ...base, delivery: 'Самовивіз', pay_kind: 'cod' }).payment, sitePayment({ ...base, delivery: 'Укрпошта', pay_kind: 'cod' }).payment], ['16', '9', '17']);
const online = { ...base, pay_kind: 'online', pay_type: 'Оплата картою (Visa, MasterCard)' };
assert.equal(sitePayment({ ...online, paid: 1 }).payment, '1');
assert.equal(sitePayment({ ...online, bank_state: 'ok', bank_sum: 2940 }).payment, '1');
assert.deepEqual([sitePayment(online).payment, sitePayment(online).account], ['2', true]);
assert.equal(sitePayment({ ...online, bank_state: 'maybe' }).payment, '2', 'схожий платіж — ще не оплата');
assert.equal(sitePayment(online, { accountPaid: true, by: 'Олег' }).payment, '1');
assert.equal(sitePayment({ ...base, pay_kind: 'bank', paid: 1, pay_type: 'Оплата за реквізитами на рахунок' }).payment, '2', 'переказ — лише коли гроші на рахунку');

const db = openDb(':memory:');
await migrate(db);
const now = new Date().toISOString();
const dayOf = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
await db.batch([
  [`UPDATE settings SET value = 'k' WHERE key = 'lpcrm_key'`, []],
  [`INSERT INTO site_accounts (id, name, url, token, active, created_at) VALUES (1, 'iHunt', 'https://www.ihunt.com.ua', 't', 1, ?)`, [now]],
  [`INSERT INTO rz_accounts (id, name, username, password, active, created_at) VALUES (1, 'Ековент', 'u', 'p', 1, ?)`, [now]],
  [`INSERT INTO crm_products (product_id, name, namel, code, price, active, checked_at, updated_at) VALUES (536, 'Телефон iHunt Survivor 4G [03156]', 'телефон ihunt survivor 4g [03156]', '03156', 3500, 1, ?, ?)`, [now, now]],
  [`INSERT INTO mp_items (mp, account_id, item_id, name) VALUES ('rozetka', 1, '31140', 'Товар Розетки з тим самим ID')`, []],
]);
const ins = (id, phone, total, x = {}) => db.run(`INSERT INTO mp_orders (mp, account_id, id, number, created_at, changed_at, status, status_name, status_group, customer, phone, total, delivery, address, items, pay_kind, pay_type, paid, url)
  VALUES ('site', 1, ?, ?, ?, ?, ?, ?, ?, 'Фесун Інна', ?, ?, 'Нова Пошта', 'Кривий Ріг, Відділення №21', ?, ?, ?, ?, ?)`,
[id, id, `${dayOf(x.ago ?? 3)} 10:00:00`, `${dayOf(1)} 10:00:00`, x.status || 'completed', x.status || 'Виконано', x.group ?? 2, phone, total,
  JSON.stringify([{ id: '31140', name: 'Протиударний телефон', qty: 1, price: total, article: '03156' }]), x.kind || 'cod', x.pay || 'Оплата при отриманні', x.paid || 0, `https://www.ihunt.com.ua/wp-admin/post.php?post=${id}&action=edit`]);
await ins('45001', '380671110001', 3399); // номер у коментарі LP-CRM (сума інша)
await ins('45002', '380671110002', 3399); // телефон + сума
await ins('45003', '380671110003', 3399); // телефон, сума інша — пропозиція
await ins('45004', '380671110004', 3399, { ago: 4 }); // два однакові замовлення, у LP-CRM одне — не вгадуємо
await ins('45005', '380671110004', 3399, { ago: 3 });
await ins('45006', '380671110006', 3399); // те саме, але в LP-CRM це замовлення з Розетки
await ins('45007', '380671110007', 3399, { status: 'processing', group: 1 }); // створимо
await ins('45008', '380671110008', 3399, { status: 'cancelled', group: 3 });
await ins('45009', '380671110009', 4500, { status: 'processing', group: 1, kind: 'online', pay: 'Оплата картою (Visa, MasterCard)' });
await ins('45010', '380671110010', 3399, { status: 'trash', group: 3 });
await ins('45011', '380671110011', 3399, { ago: 3 }); // спершу невдала спроба, потім живе замовлення — прив'язуємо живе
await ins('45012', '380671110011', 3399, { ago: 3, status: 'failed', group: 3 });

const crm = (id, phone, total, x = {}) => ({ id, phone, bayer_name: 'Фесун', status: '2', total: String(total), datetime: `${dayOf(x.ago ?? 2)} 12:00:00`, comment: x.comment || '', additional_1: x.ch ?? 'Ihunt', products: [{ product_id: x.pid || '536', name: 'Т', count: 1, price: total }] });
const CRM = new Map([
  ['C1', crm('120001', '0671110001', 3000, { comment: 'сайт 45001 передзвонити' })],
  ['C2', crm('120002', '0671110002', 3399)],
  ['C3', crm('120003', '0671110003', 2000)],
  ['C4', crm('120004', '0671110004', 3399)],
  ['C6', crm('120006', '0671110006', 3399, { ch: 'Rozetka(oneday)' })],
  ['C11', crm('120011', '0671110011', 3399)],
]);
for (const [code, o] of CRM) await db.run(`INSERT INTO mp_crm_index (code, status, day, ttn, phone) VALUES (?, 2, ?, '', ?)`, [code, dayOf(2), o.phone.slice(-9)]);
const calls = [];
const fetchFn = async (url, opts = {}) => {
  const u = new URL(url);
  if (!u.hostname.endsWith('lp-crm.biz')) throw new Error(`неочікуваний запит ${url}`);
  const method = u.pathname.match(/\/api\/(\w+)\.html/)[1];
  const p = Object.fromEntries(new URLSearchParams(opts.body));
  calls.push({ method, p });
  const json = (x) => new Response(JSON.stringify(x));
  if (method === 'addNewOrder') { CRM.set(p.order_id, crm('125555', p.phone, 3399)); return json({ status: 'ok', data: { order_id: p.order_id }, message: 'ok' }); }
  if (method === 'getStatuses') return json({ status: 'ok', data: { 1: { name: 'Прийнято' }, 2: { name: 'Нові' } } });
  if (method === 'getOrdersByID') return json({ status: 'ok', data: p.order_id.split(',').filter((c) => CRM.has(c)).map((c) => ({ order_id: c, ...CRM.get(c) })) });
  return json({ status: 'ok', data: [] });
};
const mk = () => createApp({ db, fetchFn });
const setup = await mk().request('/api/auth/setup', { method: 'POST', body: JSON.stringify({ login: 'owner', password: 'secret123' }), headers: { 'Content-Type': 'application/json' } });
const own = setup.headers.get('set-cookie').split(';')[0];
const req = async (method, path, body, cookie = own) => {
  const r = await mk().request(path, { method, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, j: await r.json().catch(() => ({})), cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
};
const row = (id) => db.get(`SELECT * FROM mp_orders WHERE mp = 'site' AND id = ?`, [id]);

// ---------- пошук за період ----------
let r = await req('POST', '/api/mp/crm/find', { mp: 'site', period: true, from: dayOf(10) });
assert.equal(r.status, 200, JSON.stringify(r.j));
assert.equal(r.j.checked, 11, 'видалені на сайті не шукаємо');
assert.deepEqual(r.j.linked.map((x) => [x.number, x.crm_id]).sort(), [['45001', '120001'], ['45002', '120002'], ['45011', '120011']]);
assert.match((await row('45001')).crm_by, /номером замовлення/);
assert.match((await row('45002')).crm_by, /телефоном і сумою/);
assert.deepEqual(r.j.suggest.map((x) => x.number).sort(), ['45003', '45004', '45005', '45006']);
assert.equal(r.j.suggest.find((x) => x.number === '45003').crm[0].total, 2000);
assert.equal((await db.get(`SELECT product_id FROM mp_items WHERE mp = 'site' AND item_id = '31140'`)).product_id, 536, 'товар вивчено');
assert.equal((await db.get(`SELECT product_id FROM mp_items WHERE mp = 'rozetka' AND item_id = '31140'`)).product_id, null, 'товар Розетки з тим самим ID не зачеплено');
assert.ok(await db.get(`SELECT id FROM order_log WHERE shop = 'site:1' AND act = 'crm' AND crm = '120002'`).catch(() => 1), 'запис в «Історії»');

// ---------- вручну ----------
r = await req('PUT', '/api/mp/crm/link', { mp: 'site', account: 1, id: '45003', crm: '120002' });
assert.equal(r.status, 400); assert.match(r.j.error, /сайту iHunt №45002/);
r = await req('PUT', '/api/mp/crm/link', { mp: 'site', account: 1, id: '45002', crm: '' });
assert.equal(r.status, 200); assert.equal((await row('45002')).crm_id, '');

// ---------- список ----------
r = (await req('GET', `/api/mp/orders?mp=site&from=${dayOf(10)}&crm=yes`)).j;
assert.deepEqual(r.rows.map((x) => x.id).sort(), ['45001', '45011']);
assert.deepEqual(r.crm, { all: 12, no: 10, yes: 2 });

// ---------- створення ----------
assert.equal((await req('GET', '/api/mp/crm/prefill/1/45007')).status, 404, 'без mp — це замовлення Розетки');
r = await req('GET', '/api/mp/crm/prefill/1/45007?mp=site');
assert.equal(r.status, 200, JSON.stringify(r.j));
assert.equal(r.j.pay.id, '16');
assert.ok(r.j.pay.options.some((x) => x.id === '30'));
assert.deepEqual([r.j.send.site, r.j.send.field1, r.j.delivery.id, r.j.office.id], ['ihunt.com.ua', 'iHunt', '1', '5']);
assert.match(r.j.send.comment, /^Сайт iHunt, замовлення 45007\n/);
assert.ok(!/Rozetka|Розетк/.test(r.j.send.comment));
assert.equal(r.j.items[0].parts[0].product_id, 536);
const items = [{ item_id: '31140', product_id: 536, price: 3399, qty: 1 }];
r = await req('POST', '/api/mp/crm/create', { mp: 'site', account: 1, id: '45008', items });
assert.equal(r.status, 400, 'скасоване не створюємо');
r = await req('POST', '/api/mp/crm/create', { mp: 'site', account: 1, id: '45007', items });
assert.equal(r.status, 200, JSON.stringify(r.j)); assert.equal(r.j.crm_id, '125555');
let add = calls.findLast((x) => x.method === 'addNewOrder').p;
assert.deepEqual([add.office, add.payment, add.site, add.additional_1, add.phone, add.delivery], ['5', '16', 'ihunt.com.ua', 'iHunt', '380671110007', '1']);
assert.equal((await req('POST', '/api/mp/crm/create', { mp: 'site', account: 1, id: '45007', items })).status, 400, 'двічі не створюємо');
// оплата карткою: менеджер змінив вид оплати й підтвердив гроші
r = await req('POST', '/api/mp/crm/create', { mp: 'site', account: 1, id: '45009', items: [{ ...items[0], price: 4500 }], payment: '6', account_paid: true });
assert.equal(r.status, 200, JSON.stringify(r.j));
add = calls.findLast((x) => x.method === 'addNewOrder').p;
assert.equal(add.payment, '6'); assert.match(add.comment, /оплату підтвердив/);

// ---------- довідник і налаштування ----------
r = (await req('GET', '/api/mp/items')).j;
assert.deepEqual(r.shops.map((x) => x.key), ['1', 'site:1']); assert.equal(r.total, 2);
r = (await req('GET', '/api/mp/items?account=site:1')).j;
assert.deepEqual([r.total, r.items[0].mp, r.items[0].parts[0].product_id], [1, 'site', 536]);
assert.equal((await req('POST', '/api/mp/crm/confirm', { mp: 'site', account: 1, items: [{ item_id: '31140', name: 'Т', parts: [{ product_id: 536, qty: 1 }] }] })).j.confirmed, 1);
assert.ok(!(await db.get(`SELECT confirmed_at FROM mp_items WHERE mp = 'rozetka' AND item_id = '31140'`)).confirmed_at);
r = await req('PUT', '/api/mp/crm/settings/site:1', { office: '', site: 'shop.ua', delivery: '', field1: 'Ihunt' });
assert.equal(r.j.shops['site:1'].field1, 'Ihunt'); assert.equal(r.j.shops['1'], undefined, 'налаштування Розетки не зачеплено');
assert.equal((await req('PUT', '/api/mp/crm/settings/foo:1', {})).status, 400);
assert.equal((await req('GET', '/api/mp/crm/prefill/1/45003?mp=site')).j.send.site, 'shop.ua');

// ---------- доступ: менеджер лише з Розеткою ----------
await req('POST', '/api/users', { login: 'm1', password: 'password-1', name: 'm1', role: 'manager' });
await db.run(`UPDATE users SET access = ? WHERE login = 'm1'`, [JSON.stringify({ market: 'work', shops: ['rozetka:1'] })]);
const M = (await req('POST', '/api/auth/login', { login: 'm1', password: 'password-1' }, '')).cookie;
for (const [m, p, b] of [['GET', '/api/mp/crm/prefill/1/45003?mp=site'], ['PUT', '/api/mp/crm/link', { mp: 'site', account: 1, id: '45003', crm: '' }], ['POST', '/api/mp/crm/create', { mp: 'site', account: 1, id: '45003', items }],
  ['POST', '/api/mp/crm/find', { mp: 'site', period: true, account: 1 }], ['POST', '/api/mp/crm/confirm', { mp: 'site', account: 1, items: [{ item_id: '1', parts: [{ product_id: 1 }] }] }]]) assert.equal((await req(m, p, b, M)).status, 403, p);
assert.equal((await req('POST', '/api/mp/crm/find', { mp: 'site', period: true }, M)).j.checked, 0);
assert.deepEqual((await req('GET', '/api/mp/items', null, M)).j.shops.map((x) => x.key), ['1']);

// ---------- статус LP-CRM оновлює фонова задача ----------
CRM.get('C1').status = '1';
await db.run(`UPDATE mp_orders SET crm_checked_at = '' WHERE id = '45001'`);
const jobKey = (await req('POST', '/api/jobs/key', {})).j.key;
await mk().request('/api/cron/run/market-crm', { method: 'POST', headers: { 'X-Cron-Key': jobKey } });
assert.equal((await row('45001')).crm_status, 'Прийнято');
console.log('OK — сайт iHunt ↔ LP-CRM: пошук, прив\'язка, створення, товари, налаштування, доступи');
process.exit(0);
