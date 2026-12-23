// Сайт iHunt (WordPress / WooCommerce): підключення кодом, замовлення в «Маркетплейсах», дзвінки, пошук оплати серед
// надходжень Opendatabot (номер замовлення, номер операції, схожий платіж), підтвердження менеджером, доступи.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openDb } from '../src/core/db-node.js';
import { migrate } from '../src/migrate.js';
import { createApp } from '../src/app.js';
import { parseSiteCode } from '../src/integrations/wpshop.js';
import { matchPay, siteRow } from '../src/modules/market/site.js';
import { pluginZip } from '../scripts/wp-plugin.mjs';

// ---------- архів плагіна для завантаження відповідає коду ----------
assert.ok(readFileSync(new URL('../public/files/ecovent-orders.zip', import.meta.url)).equals(pluginZip()), 'Змінили плагін — виконайте: node scripts/wp-plugin.mjs');

// ---------- код підключення ----------
const KEY = 'k'.repeat(48);
assert.deepEqual(parseSiteCode(` https://www.ihunt.com.ua|${KEY} `), { url: 'https://www.ihunt.com.ua', key: KEY });
assert.equal(parseSiteCode(`http://www.ihunt.com.ua|${KEY}`), null, 'лише https');
assert.equal(parseSiteCode('https://www.ihunt.com.ua'), null);

// ---------- правила пошуку платежу ----------
const O = { number: '48211', total: 1500, created_at: '2026-12-20 10:00:00', customer: 'Петренко Іван', pay_kind: 'bank', pay_ref: '' };
const T = (id, amount, purpose, more = {}) => ({ id, amount, purpose, date: '2026-12-20T12:00:00', payer_name: 'ІНША ЛЮДИНА', ...more });
const st = (o, ...txs) => matchPay({ ...O, ...o }, txs).state;
assert.equal(st({}, T('a', 1500, 'Оплата замовлення 48211')), 'ok');
assert.equal(st({}, T('a', 1500, 'за товар 48211')), 'ok', 'номер і сума без слова «замовлення»');
assert.equal(st({}, T('a', 1500, 'рах. 1482110 від 20.12.2026')), '', 'номер усередині іншого числа — не збіг');
assert.equal(st({}, T('a', 1200, 'Оплата замовлення №48211')), 'sum');
assert.equal(st({}, T('a', 700, 'замовлення 48211'), T('b', 800, 'замовлення 48211')), 'ok', 'двома платежами');
assert.equal(st({}, T('a', 1200, 'рахунок 48211')), '', 'інша сума й номер рахунку — не наше');
assert.equal(st({}, T('a', 1500, 'За товар', { payer_name: 'ПЕТРЕНКО ІВАН ІВАНОВИЧ' })), 'maybe');
assert.equal(st({}, T('a', 1500, 'За товар')), '', 'лише сума — не збіг');
assert.equal(st({}, T('a', 1500, 'Оплата замовлення 48211', { date: '2026-12-19T23:00:00' })), '', 'платіж до замовлення');
assert.equal(st({ number: '12' }, T('a', 1500, 'поз. 12 товар')), '', 'короткий номер — лише зі словом «замовлення»');
assert.equal(st({ number: '12' }, T('a', 1500, 'замовлення №12')), 'ok');
assert.equal(st({ pay_kind: 'online', pay_ref: '2412345678' }, T('a', 1458.75, 'LIQPAY ID 2412345678')), 'ok', 'LiqPay: мінус комісія');
assert.equal(st({}, T('a', 1458.75, 'замовлення 48211')), 'sum', 'на рахунок — без знижки на комісію');

assert.equal(st({ pay_kind: 'online', pay_type: 'Оплата за реквізитами на рахунок' }, T('a', 1458.75, 'замовлення 48211')), 'sum', 'власний спосіб «за реквізитами» — без знижки на комісію');

const row = siteRow((v) => v);
const kind = (pay_code, pay_title) => row({ id: 1, status: 'x', pay_code, pay_title }).pay_kind;
assert.deepEqual([kind('x1', 'Оплата за реквізитами на рахунок'), kind('x2', 'Оплата переказом на картку'), kind('x3', 'Оплата картою (Visa, MasterCard)'), kind('x4', 'Покупка частинами monobank'), kind('x5', 'PrivatBank (оплата частинами)'), kind('cod', 'Оплата при отриманні')],
  ['bank', 'bank', 'online', 'online', 'online', 'cod']);
assert.equal(row({ id: 1, status: 'processing', pay_code: 'cod', paid_at: 'x', total: 1 }).paid, 0, 'при отриманні — не «оплачено»');
assert.equal(row({ id: 1, status: 'x', phone: '+38 (050) 111-22-33' }).phone, '380501112233');

// ---------- портал ----------
const db = openDb(':memory:');
await migrate(db);
const iso = (h) => new Date(Date.now() - h * 3600e3).toISOString();
const kyiv = (h, sep = 'T') => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(new Date(Date.now() - h * 3600e3)).replace(' ', sep);
const item = [{ id: 9, name: 'Терморегулятор iHunt', sku: 'IH-1', qty: 2, total: 3000, photo: 'https://www.ihunt.com.ua/p.jpg' }];
const order = (id, more = {}) => ({ id, number: String(id), created: iso(50), modified: iso(49), status: 'on-hold', customer: 'Петренко Іван', phone: '+38 (050) 111-22-33', recipient: '', recipient_phone: '',
  total: 3000, delivery: 'Нова Пошта', address: 'Київ, Відділення №5', pay_code: 'bacs', pay_title: 'На рахунок', paid_at: '', transaction_id: '', note: '', url: `https://www.ihunt.com.ua/wp-admin/post.php?post=${id}&action=edit`, items: item, ...more });
let ORDERS = [order(48211), order(48212, { customer: 'Коваль Олена', phone: '0671112233', total: 777 }), order(48213, { pay_code: 'cod', pay_title: 'Післяплата', paid_at: iso(49), status: 'processing', phone: '0931112233' }), order(48214, { status: 'cancelled', phone: '0941112233', total: 5 })];
let mode = 'ok';
const calls = [];
const fetchFn = async (url, opts = {}) => {
  const u = new URL(url);
  calls.push(u);
  if (u.host !== 'www.ihunt.com.ua') throw new Error(`зайвий запит: ${u.host}`);
  const json = (o, status = 200) => new Response(JSON.stringify(o), { status });
  if (mode === 'noplugin') return json({ code: 'rest_no_route' }, 404);
  if (mode === 'html') return new Response('<html>blocked</html>', { status: 403 });
  assert.equal(u.searchParams.get('rest_route'), '/ecovent/v1/orders');
  if (opts.headers['X-Ecovent-Key'] !== KEY) return json({ code: 'ecovent_key' }, 401);
  if (u.searchParams.get('last')) return json({ shop: 'iHunt', pages: 1, orders: ORDERS });
  const page = Number(u.searchParams.get('page'));
  const list = ORDERS.filter((x) => Date.parse(x.modified) / 1000 >= Number(u.searchParams.get('modified_after')));
  return json({ shop: 'iHunt', pages: Math.max(1, Math.ceil(list.length / 3)), orders: list.slice((page - 1) * 3, page * 3) }); // по 3 на сторінку
};
const app = createApp({ db, fetchFn });
const req = async (method, path, body, cookie = req.cookie) => {
  const r = await app.request(path, { method, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, j: await r.json().catch(() => null), cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
};
const setup = await req('POST', '/api/auth/setup', { login: 'owner', password: 'password-1', name: 'Власник' });
req.cookie = setup.cookie;
assert.ok(req.cookie, JSON.stringify(setup.j));

// підключення: помилки зрозумілі, ключ назад не віддаємо
let r = await req('POST', '/api/site/accounts', { name: 'iHunt', token: 'щось' });
assert.equal(r.status, 400); assert.match(r.j.error, /код підключення/);
mode = 'noplugin';
r = await req('POST', '/api/site/accounts', { name: 'iHunt', token: `https://www.ihunt.com.ua|${KEY}` });
assert.equal(r.status, 400); assert.match(r.j.error, /плагін/);
mode = 'html';
assert.match((await req('POST', '/api/site/accounts', { token: `https://www.ihunt.com.ua|${KEY}` })).j.error, /хостинг/);
mode = 'ok';
assert.match((await req('POST', '/api/site/accounts', { token: `https://www.ihunt.com.ua|${'z'.repeat(48)}` })).j.error, /ключ/);
r = await req('POST', '/api/site/accounts', { name: '', token: `https://www.ihunt.com.ua|${KEY}` });
assert.equal(r.status, 200, JSON.stringify(r.j)); assert.equal(r.j.orders.length, 4);
const list = (await req('GET', '/api/site/accounts')).j;
assert.equal(list[0].name, 'iHunt');
assert.ok(!JSON.stringify(list).includes(KEY), 'ключ не віддаємо');
assert.equal((await req('POST', '/api/site/accounts', { token: `https://www.ihunt.com.ua|${KEY}` })).status, 400, 'двічі не додаємо');

// платежі Opendatabot і дзвінки Binotel
const tx = (id, h, amount, purpose, payer = 'КЛІЄНТ') => db.run(`INSERT INTO odb_tx (id, date, amount, purpose, iban, payer_name) VALUES (?, ?, ?, ?, 'UA1', ?)`, [id, kyiv(h), amount, purpose, payer]);
await tx('t1', 40, 3000, 'Оплата замовлення №48211');
await db.batch([
  [`INSERT INTO settings (key, value) VALUES ('binotel_key', 'a'), ('binotel_secret', 'b')`, []],
]);
const cols = (await db.all(`PRAGMA table_info(tel_calls)`)).filter((x) => x.pk || (x.notnull && x.dflt_value == null)).map((x) => x.name).filter((x) => !['phone9', 'at', 'dir', 'disp', 'billsec', 'who'].includes(x));
await db.run(`INSERT INTO tel_calls (phone9, at, dir, disp, billsec, who${cols.map((x) => `, ${x}`).join('')}) VALUES ('501112233', ?, 'out', 'ANSWER', 65, 'Олег'${cols.map(() => ", '1'").join('')})`, [kyiv(45, ' ')]);

// синхронізація: дві сторінки, далі — лише змінені
r = await req('POST', '/api/mp/sync', { mp: 'site', account: 1 });
assert.equal(r.status, 200, JSON.stringify(r.j)); assert.equal(r.j.saved, 4);
const from = kyiv(24 * 7).slice(0, 10);
const orders = async (q = '', cookie) => (await req('GET', `/api/mp/orders?mp=site&from=${from}${q}`, null, cookie)).j;
let d = await orders();
const by = (n) => d.rows.find((x) => x.number === String(n));
assert.equal(d.rows.length, 4);
assert.equal(by(48211).status_name, 'На утриманні');
assert.equal(by(48211).items[0].price, 1500);
assert.equal(by(48211).items[0].article, 'IH-1');
assert.equal(by(48211).calls.after.answered, 1, 'дзвінок видно');
assert.equal(by(48212).calls.after.n, 0);
assert.equal(by(48211).bank_state, 'ok');
assert.equal(by(48211).bank_tx[0].id, 't1');
assert.equal(by(48211).bank_skip, undefined);
assert.deepEqual(d.contact, { all: 4, none: 2, call: 1, chat: 0 }, 'без дзвінка — без скасованих');
assert.deepEqual(d.bank, { all: 4, no: 1, check: 0, ok: 1 }, 'при отриманні й скасовані не шукаємо');
assert.deepEqual((await orders('&contact=none')).rows.map((x) => x.number).sort(), ['48212', '48213']);
assert.deepEqual((await orders('&bank=no')).rows.map((x) => x.number), ['48212']);

// новий платіж приходить пізніше: схожий → менеджер каже «не той» → потім підтверджує інший
const cron = (await import('../src/modules/cron/index.js')) && (async () => { const key = (await req('POST', '/api/jobs/key', {})).j.key; return (await (await app.request('/api/cron/run/market-sitepay', { method: 'POST', headers: { 'X-Cron-Key': key } })).json()); });
assert.ok((await cron()).ok);
await tx('t2', 3, 777, 'за товар', 'КОВАЛЬ ОЛЕНА');
await cron();
d = await orders();
assert.equal(by(48212).bank_state, 'maybe');
assert.equal(d.bank.check, 1);
let p = (await req('GET', '/api/mp/site/pay?account=1&id=48212')).j;
assert.equal(p.tx[0].payer_name, 'КОВАЛЬ ОЛЕНА');
r = await req('PUT', '/api/mp/site/pay', { account: 1, id: '48212', tx: 't2', no: true });
assert.equal(r.j.row.bank_state, '');
await cron();
d = await orders();
assert.equal(by(48212).bank_state, '', '«не той» більше не пропонуємо');
assert.equal((await req('PUT', '/api/mp/site/pay', { account: 1, id: '48212', tx: 't1' })).status, 400, 'платіж іншого замовлення');
r = await req('PUT', '/api/mp/site/pay', { account: 1, id: '48212', tx: 't2' });
assert.equal(r.j.row.bank_state, 'ok'); assert.equal(r.j.row.bank_by, 'Власник');
assert.ok((await db.get(`SELECT text FROM order_log WHERE shop = 'site:1' AND act = 'pay' ORDER BY id DESC`)).text.includes('777'), 'дія — в «Історії»');

// зміна замовлення на сайті: статус оновлюється; нова сума — оплату перевіряємо знову, підтверджене вручну не чіпаємо
ORDERS = [order(48211, { modified: iso(-0.01), status: 'processing', total: 3500 }), order(48212, { customer: 'Коваль Олена', phone: '0671112233', total: 780, modified: iso(-0.01) })];
await req('POST', '/api/mp/sync', { mp: 'site', account: 1 });
d = await orders();
assert.equal(by(48211).status_name, 'В обробці');
assert.equal(by(48211).bank_state, 'sum', 'прийшло 3000 замість 3500');
assert.equal(by(48212).bank_state, 'ok');
assert.equal((await db.get(`SELECT COUNT(*) AS n FROM mp_orders WHERE mp = 'site'`)).n, 4);

// «Подзвонив»
r = await req('POST', '/api/mp/called', { mp: 'site', account: 1, id: '48213' });
assert.ok(r.j.called_at);
assert.equal((await orders('&contact=call')).rows.length, 2);

// той самий покупець, та сама сума: платіж з номером іде своєму замовленню, «схожий» для другого — інший платіж
ORDERS = [order(48301, { total: 999, modified: iso(-0.02), created: iso(2) }), order(48302, { total: 999, modified: iso(-0.02), created: iso(2) })];
await tx('t5', 1, 999, 'Оплата замовлення 48301', 'ПЕТРЕНКО ІВАН');
await tx('t6', 1, 999, 'за товар', 'ПЕТРЕНКО ІВАН');
await req('POST', '/api/mp/sync', { mp: 'site', account: 1 });
d = await orders();
assert.equal(by(48301).bank_state, 'ok');
assert.deepEqual([by(48302).bank_state, by(48302).bank_tx[0].id], ['maybe', 't6']);

// доступи: менеджер лише з Розеткою сайту не бачить; перегляд не бачить банківських даних
const user = async (login, role, access) => {
  const u = await req('POST', '/api/users', { login, password: 'password-1', name: login, role, access });
  assert.equal(u.status, 200, JSON.stringify(u.j));
  if (access) await db.run(`UPDATE users SET access = ? WHERE login = ?`, [JSON.stringify(access), login]);
  return (await req('POST', '/api/auth/login', { login, password: 'password-1' }, '')).cookie;
};
const M = await user('m1', 'manager', { market: 'work', shops: ['rozetka:1'] });
assert.equal((await orders('', M)).rows.length, 0);
assert.equal((await req('GET', '/api/mp/site/pay?account=1&id=48211', null, M)).status, 403);
assert.equal((await req('GET', '/api/site/accounts', null, M)).status, 403);
const V = await user('v1', 'viewer', null);
p = (await req('GET', '/api/mp/site/pay?account=1&id=48211', null, V)).j;
assert.ok(p.limited && !JSON.stringify(p).includes('КЛІЄНТ'));
assert.equal((await req('PUT', '/api/mp/site/pay', { account: 1, id: '48211', tx: 't1' }, V)).status, 403);

console.log('OK — сайт iHunt: підключення, замовлення, дзвінки, оплата в банку, доступи');
