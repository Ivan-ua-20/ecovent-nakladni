// B2B: повернення товару в закупівлю після відмови клієнта. Відправка від ФОП/ТОВ партнера, тож лише коли в LP-CRM
// «Повернуто на склад» — у чергу; адмін перевіряє і повертає (можна частково) → «Розписано» менше, партнер знову може
// відправити товар із закупівлі; Telegram — адмінам (посилка на складі), партнеру особисто і в його групу (повернуто / ні).
import assert from 'node:assert/strict';
import { openDb } from '../src/core/db-node.js';
import { migrate } from '../src/migrate.js';
import { createApp } from '../src/app.js';

const db = openDb(':memory:');
await migrate(db);
await db.batch([
  [`UPDATE settings SET value = 'k' WHERE key = 'lpcrm_key'`, []],
  ...[['tg_token', '1:x'], ['tg_bot', 'ecobot'], ['tg_secret', 'sec'], ['tg_hook_v', '2']].map(([k, v]) => [`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [k, v]]),
  [`INSERT INTO an_brands (id, name, keywords, sort) VALUES (901, 'TestBrand', 'testbrand', 98)`, []],
  [`INSERT INTO b2b_catalog (product_id, name, article, rrp, brand_id) VALUES (11, 'Осушувач 20', 'D-20', 1000, 901), (12, 'Осушувач 10', 'D-10', 500, 901)`, []],
]);
const tg = [];
let crmStatus = '14';
const fetchFn = async (url, opts = {}) => {
  if (url.startsWith('https://api.telegram.org/')) {
    let body = {};
    try { body = JSON.parse(opts.body); } catch { body = {}; }
    tg.push(body);
    return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }));
  }
  const method = url.match(/\/api\/(\w+)\.html/)[1];
  const p = Object.fromEntries(new URLSearchParams(opts.body));
  const json = (o) => new Response(JSON.stringify(o));
  if (method === 'getOrdersByID') return json({ status: 'ok', data: p.order_id.split(',').map((c) => ({ order_id: c, id: '112747', status: crmStatus, products: [], bayer_name: 'x' })) });
  if (method === 'getStatuses') return json({ status: 'ok', data: { 14: 'Отправлен', 54: 'Відмова на пошті', 58: 'Повернуто на склад' } });
  return json({ status: 'ok', data: [] });
};
const mk = () => createApp({ db, fetchFn });
const login = async (l, pw) => {
  const r = await mk().request('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ login: l, password: pw }) });
  return { 'Content-Type': 'application/json', Cookie: r.headers.get('set-cookie').split(';')[0] };
};
const setup = await mk().request('/api/auth/setup', { method: 'POST', body: JSON.stringify({ login: 'owner', password: 'secret123', name: 'Адмін' }), headers: { 'Content-Type': 'application/json' } });
const H = { 'Content-Type': 'application/json', Cookie: setup.headers.get('set-cookie').split(';')[0] };
const req = async (method, path, body, headers = H) => {
  const r = await mk().request(path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (r.status >= 400) throw Object.assign(new Error(j.error || r.status), { status: r.status });
  return j;
};
const errOf = async (fn) => { try { await fn(); return ''; } catch (e) { return e.message; } };

const pa = await req('POST', '/api/b2b/partners', { name: 'ventbazar' });
await req('POST', `/api/b2b/partners/${pa.id}/users`, { login: 'pa', password: 'pass1234' });
await req('PUT', `/api/b2b/partners/${pa.id}/margins`, [{ brand_id: 901, margin: 10 }]);
await db.run(`UPDATE b2b_partners SET tg_group = '-100500' WHERE id = ?`, [pa.id]);
await db.run(`UPDATE users SET tg_chat_id = '200' WHERE login = 'pa'`);
await db.run(`UPDATE users SET tg_chat_id = '100' WHERE login = 'owner'`);
const A = await login('pa', 'pass1234');
await req('POST', '/api/b2b/p/entities', { name: 'ФОП Партнер', code: '1234567890' }, A);
const ent = (await req('GET', '/api/b2b/p/entities', null, A))[0];

// закупівля 2 + 1 → оплачено; замовлення клієнта на все → у CRM («Отправлен»)
const sup = await req('POST', '/api/b2b/p/orders', { entity_id: ent.id, items: [{ product_id: 11, qty: 2 }, { product_id: 12, qty: 1 }] }, A);
await req('PUT', `/api/b2b/orders/${sup.id}`, { invoice_no: 'СФ-1', invoice_date: '2026-11-01', waybill_no: '' });
await req('POST', `/api/b2b/orders/${sup.id}/status`, { status: 'paid', note: 'оплачено' });
const k1 = await req('POST', '/api/b2b/p/clients', { client_name: 'Сакаль Сергій', client_phone: '0664316516', ttn: '20451581406027', supply_id: sup.id, items: [{ product_id: 11, qty: 2 }, { product_id: 12, qty: 1 }] }, A);
await db.run(`UPDATE b2b_orders SET status = 'crm', crm_id = '112747', crm_ext = 'B2B-${k1.id}', crm_status = 'Отправлен', crm_checked_at = '' WHERE id = ?`, [k1.id]);
const leftOf = async () => Object.fromEntries((await req('GET', `/api/b2b/orders/${sup.id}`)).left.map((r) => [r.product_id, [r.used, r.left, r.restocked]]));
assert.deepEqual(await leftOf(), { 11: [2, 0, 0], 12: [1, 0, 0] }, 'усе розписано');
const offer = async () => (await req('GET', '/api/b2b/p/supplies', null, A)).find((s) => s.id === sup.id);
assert.equal(await offer(), undefined, 'закупівлі без залишку партнеру не пропонуємо');

// ---------- відмова на пошті — ще нічого ----------
const cron = () => db.run(`DELETE FROM settings WHERE key = 'b2b_crm_cron_at'`).then(() => db.run(`INSERT INTO settings (key, value) VALUES ('cron_key', 'ck') ON CONFLICT(key) DO UPDATE SET value = excluded.value`))
  .then(() => mk().request('/api/cron/run/b2b-crm-status', { method: 'POST', headers: { 'X-Cron-Key': 'ck' } })).then((r) => r.json());
crmStatus = '54';
await cron();
let o = (await req('GET', `/api/b2b/orders/${k1.id}`)).order;
assert.deepEqual([o.crm_status, o.restock_state], ['Відмова на пошті', ''], 'відмова — посилка ще їде, у чергу не ставимо');
assert.match(await errOf(() => req('POST', `/api/b2b/clients/${k1.id}/restock`, {})), /Повернуто на склад/, 'без складу — повертати не можна');

// ---------- «Повернуто на склад» → черга + адмінам у Telegram ----------
crmStatus = '58';
tg.length = 0;
await cron();
o = (await req('GET', `/api/b2b/orders/${k1.id}`)).order;
assert.equal(o.restock_state, 'wait');
assert.ok(o.restock_seen_at);
assert.ok(tg.some((m) => String(m.chat_id) === '100' && /Посилка повернулась на склад/.test(m.text) && new RegExp(`B2B-${sup.id}`).test(m.text)), 'адміну — у бот');
assert.ok(!tg.some((m) => String(m.chat_id) === '-100500'), 'у групу партнера — ще ні');
let list = await req('GET', '/api/b2b/clients?view=restock');
assert.deepEqual([list.rows.map((r) => r.id), list.counts.restock], [[k1.id], 1], 'фільтр «Повернулись на склад»');
const home = await req('GET', '/api/home');
assert.ok(JSON.stringify(home).includes('повернулись на склад'), 'у «Потребує дій»');
tg.length = 0;
await cron();
assert.ok(!tg.some((m) => /Посилка повернулась/.test(m.text || '')), 'повторно не сповіщаємо');

// ---------- права й перевірки ----------
assert.equal((await errOf(() => req('POST', `/api/b2b/clients/${k1.id}/restock`, {}, A))) !== '', true, 'партнер не може');
assert.match(await errOf(() => req('POST', `/api/b2b/clients/${k1.id}/restock`, { items: [{ product_id: 11, qty: 3 }] })), /лише 2 шт/);
assert.match(await errOf(() => req('POST', `/api/b2b/clients/${k1.id}/restock`, { items: [{ product_id: 11, qty: 0 }] })), /хоча б одну/);

// ---------- адмін повертає 1 з 2 (одна пошкоджена) і 1 інший → партнеру в бот і в групу ----------
tg.length = 0;
await req('POST', `/api/b2b/clients/${k1.id}/restock`, { items: [{ product_id: 11, qty: 1 }, { product_id: 12, qty: 1 }], note: 'одна коробка розбита' });
assert.deepEqual(await leftOf(), { 11: [1, 1, 1], 12: [0, 1, 1] }, 'повернуті одиниці — знову в залишку');
for (const chat of ['200', '-100500']) {
  const m = tg.find((x) => String(x.chat_id) === chat);
  assert.ok(m && /повернувся на склад/.test(m.text) && /Осушувач 20/.test(m.text) && /× 1/.test(m.text) && /розбита/.test(m.text), `повідомлення в ${chat}`);
}
o = (await req('GET', `/api/b2b/orders/${k1.id}`)).order;
assert.deepEqual([o.restock_state, o.restock_by, o.status], ['done', 'Адмін', 'crm']);
assert.equal((await req('GET', '/api/b2b/clients?view=restock')).rows.length, 0, 'з черги прибрано');
assert.ok((await req('GET', `/api/b2b/orders/${k1.id}`)).history.some((x) => /повернуто в закупівлю/.test(x.action)), 'історія замовлення');
assert.ok((await req('GET', `/api/b2b/orders/${sup.id}`)).history.some((x) => /повернуто з замовлення клієнта/.test(x.action)), 'історія закупівлі');
assert.match(await errOf(() => req('PUT', `/api/b2b/clients/${k1.id}/edit`, { items: [] })), /спершу скасуйте повернення/);

// ---------- партнер знову відправляє з закупівлі ----------
const s1 = await offer();
assert.deepEqual(s1.items.map((i) => [i.product_id, i.left]), [[11, 1], [12, 1]], 'закупівля знову в списку з залишком');
assert.match(await errOf(() => req('POST', '/api/b2b/p/clients', { client_name: 'Інший', client_phone: '0501112233', ttn: '20450000000009', supply_id: sup.id, items: [{ product_id: 11, qty: 2 }] }, A)), /залишилось 1/);
const k2 = await req('POST', '/api/b2b/p/clients', { client_name: 'Новий клієнт', client_phone: '0501112233', ttn: '20450000000009', supply_id: sup.id, items: [{ product_id: 11, qty: 1 }] }, A);
assert.deepEqual(await leftOf(), { 11: [2, 0, 1], 12: [0, 1, 1] });

// ---------- скасувати повернення — лише поки одиниці не розписали ----------
assert.match(await errOf(() => req('POST', `/api/b2b/clients/${k1.id}/unrestock`)), /вже розписано/);
await req('POST', `/api/b2b/clients/${k2.id}/cancel`, { note: 'тест' });
await req('POST', `/api/b2b/clients/${k1.id}/unrestock`);
assert.deepEqual(await leftOf(), { 11: [2, 0, 0], 12: [1, 0, 0] }, 'скасовано — знову розписано на k1');
assert.equal((await req('GET', `/api/b2b/orders/${k1.id}`)).order.restock_state, 'wait', 'знову в черзі');

// ---------- «Не повертати» ----------
assert.match(await errOf(() => req('POST', `/api/b2b/clients/${k1.id}/restock-skip`, { note: '' })), /чому не повертаємо/);
tg.length = 0;
await req('POST', `/api/b2b/clients/${k1.id}/restock-skip`, { note: 'брак: пошкоджений корпус' });
assert.ok(['200', '-100500'].every((chat) => tg.some((m) => String(m.chat_id) === chat && /не повернуто/.test(m.text) && /корпус/.test(m.text))), 'партнеру і в групу');
assert.equal((await req('GET', `/api/b2b/orders/${k1.id}`)).order.restock_state, 'skip');
assert.deepEqual(await leftOf(), { 11: [2, 0, 0], 12: [1, 0, 0] }, '«Не повертати» залишок не змінює');
// передумали — повернути все одно можна
await req('POST', `/api/b2b/clients/${k1.id}/restock`, {});
assert.deepEqual(await leftOf(), { 11: [0, 2, 2], 12: [0, 1, 1] }, 'без items — усе замовлення');

// ---------- скасоване замовлення — повертати нічого ----------
assert.match(await errOf(() => req('POST', `/api/b2b/clients/${k2.id}/restock`, {})), /скасовано/);
console.log('OK — B2B: повернення товару в закупівлю після відмови клієнта (LP-CRM «Повернуто на склад» + підтвердження адміна, Telegram)');
