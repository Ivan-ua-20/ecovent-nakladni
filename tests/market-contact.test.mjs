// Маркетплейси → Розетка: «Контакт з покупцем» (дзвінок Binotel / «Подзвонив» / повідомлення магазину в чаті Розетки),
// фонова задача market-chats (чати замовлень → chat_at), лічильники фільтрів за період, «Знайти в LP-CRM» за період порціями.
import assert from 'node:assert/strict';
import { openDb } from '../src/core/db-node.js';
import { migrate } from '../src/migrate.js';
import { createApp } from '../src/app.js';

const db = openDb(':memory:');
await migrate(db);
const now = new Date().toISOString();
const kyiv = (ms) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(new Date(ms));
const at = (daysAgo, hh = '10:00:00') => `${kyiv(Date.now() - daysAgo * 864e5).slice(0, 10)} ${hh}`;
const day = (daysAgo) => at(daysAgo).slice(0, 10);
await db.batch([
  [`UPDATE settings SET value = 'k' WHERE key = 'lpcrm_key'`, []],
  [`INSERT INTO settings (key, value) VALUES ('binotel_key', 'bk'), ('binotel_secret', 'bs')`, []],
  [`INSERT INTO rz_accounts (id, name, username, password, token, token_at, active, created_at) VALUES (1, 'Ековент', 'u', 'p', 'rztok', ?, 1, ?)`, [now, now]],
]);
const ins = (id, created, phone, extra = {}) => db.run(`INSERT INTO mp_orders (mp, account_id, id, number, created_at, changed_at, status, status_name, customer, phone, total, items, status_group, ttn, called_at)
  VALUES ('rozetka', 1, ?, ?, ?, ?, ?, 'x', 'Покупець', ?, 1000, '[]', ?, ?, ?)`,
[id, id, created, created, extra.status || '26', phone, extra.group || 1, extra.ttn || '', extra.called || '']);
await ins('A1', at(1), '380671000001'); // був дзвінок Binotel
await ins('A2', at(2), '380671000002'); // писали в чат Розетки (з синхронізації)
await ins('A3', at(3), '380671000003'); // нічого — без контакту
await ins('A4', at(3, '11:00:00'), '380671000004', { called: now }); // позначка «Подзвонив»
await ins('A5', at(4), '380671000005', { status: '45', group: 3 }); // скасоване — не в «без контакту»
await ins('A6', at(5), '380671000006', { ttn: '20450000000006' }); // у LP-CRM за ТТН (внесено вручну)
await ins('A7', at(40), '380671000007'); // поза 30 днями
await db.run(`INSERT INTO tel_calls (id, ts, at, dir, phone9, disp, billsec, who) VALUES ('c1', ?, ?, 'out', '671000001', 'NOANSWER', 0, 'Оля')`, [Math.floor(Date.now() / 1000) - 86400, at(1, '12:00:00')]);
await db.batch([
  [`INSERT INTO an_orders (id, code, day, status, ttn) VALUES (90006, 'C-6', ?, 1, '20450000000006')`, [day(5)]],
]);

// Розетка: усі чати замовлень, дві сторінки; sender 2 — магазин.
const CHATS = {
  1: [{ id: 11, order_id: 'A2', updated: at(2, '15:00:00'), messages: [{ id: 1, sender: 3, body: 'Коли відправка?', created: at(2, '14:00:00') }, { id: 2, sender: 2, body: 'Сьогодні', created: at(2, '15:00:00') }] },
    { id: 12, order_id: 'A3', updated: at(3, '12:00:00'), messages: [{ id: 3, sender: 3, body: 'Є в наявності?', created: at(3, '12:00:00') }] }],
  2: [{ id: 13, order_id: 'A7', updated: at(40, '12:00:00'), messages: [{ id: 4, sender: 2, body: 'Дякуємо', created: at(40, '12:00:00') }] }],
};
const rz = [];
const lp = [];
const fetchFn = async (url, opts = {}) => {
  const u = new URL(url);
  const ok = (content) => new Response(JSON.stringify({ success: true, content }));
  if (u.hostname === 'api-seller.rozetka.com.ua') {
    rz.push(u.pathname + u.search);
    if (u.pathname === '/messages/search') {
      assert.equal(u.searchParams.get('msgType'), 'orders');
      assert.equal(u.searchParams.get('read'), null, 'усі чати, не лише непрочитані');
      return ok({ chats: CHATS[u.searchParams.get('page')] || [], _meta: { pageCount: 2 } });
    }
  }
  if (u.hostname.endsWith('lp-crm.biz')) {
    const method = u.pathname.match(/\/api\/(\w+)\.html/)[1];
    const p = Object.fromEntries(new URLSearchParams(opts.body));
    lp.push(method);
    if (method === 'getOrdersByID') return new Response(JSON.stringify({ status: 'ok', data: p.order_id.split(',').filter((c) => c === 'C-6').map((c) => ({ order_id: c, id: '90006', ttn: '20450000000006', phone: '0671000006', bayer_name: 'Покупець' })) }));
    return new Response(JSON.stringify({ status: 'ok', data: [] }));
  }
  if (u.hostname.includes('binotel')) return new Response(JSON.stringify({ status: 'success', callDetails: {} }));
  throw new Error(`неочікуваний запит ${url}`);
};
const mk = () => createApp({ db, fetchFn });
const setup = await mk().request('/api/auth/setup', { method: 'POST', body: JSON.stringify({ login: 'owner', password: 'secret123' }), headers: { 'Content-Type': 'application/json' } });
const H = { Cookie: setup.headers.get('set-cookie').split(';')[0], 'Content-Type': 'application/json' };
const call = async (m, path, body) => { const r = await mk().request(path, { method: m, headers: H, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
const { key } = (await call('POST', '/api/jobs/key')).j;
const cron = async (t) => (await (await mk().request(`/api/cron/run/${t}`, { method: 'POST', headers: { 'X-Cron-Key': key } })).json()).result;
const list = async (q) => (await call('GET', `/api/mp/orders?${new URLSearchParams({ mp: 'rozetka', from: day(30), ...q })}`)).j;
const ids = (d) => d.rows.map((r) => r.id).sort();

// 1) Чати: перший запуск — перша сторінка (нові) і історія з другої; повідомлення магазину → chat_at, лише покупця → chat_buyer_at.
let r = await cron('market-chats');
assert.equal(r.shops, 1, JSON.stringify(r));
const o = Object.fromEntries((await db.all(`SELECT id, chat_at, chat_buyer_at FROM mp_orders`)).map((x) => [x.id, x]));
assert.equal(o.A2.chat_at, at(2, '15:00:00'));
assert.equal(o.A2.chat_buyer_at, at(2, '14:00:00'));
assert.equal(o.A3.chat_at, '', 'писав лише покупець — магазин не писав');
assert.equal(o.A3.chat_buyer_at, at(3, '12:00:00'));
assert.equal(o.A7.chat_at, at(40, '12:00:00'), 'історія — з другої сторінки');
assert.ok(!rz.some((p) => /read=|mark|delete/.test(p)), 'нічого не позначаємо прочитаним');
// Повторно: історію пройдено, нових чатів немає — лише перша сторінка.
rz.length = 0;
r = await cron('market-chats');
assert.equal(rz.length, 1, rz.join('\n'));

// 2) Список за 30 днів: лічильники контакту і LP-CRM.
let d = await list({});
assert.deepEqual(ids(d), ['A1', 'A2', 'A3', 'A4', 'A5', 'A6']);
assert.deepEqual(d.contact, { all: 6, none: 2, call: 2, chat: 1 }, JSON.stringify(d.contact));
assert.deepEqual(d.crm, { all: 6, no: 6, yes: 0 });
assert.equal(d.rows.find((x) => x.id === 'A2').chat_at, at(2, '15:00:00'), 'chat_at віддається в рядку');
assert.deepEqual(ids(await list({ contact: 'none' })), ['A3', 'A6'], 'без дзвінка і без чату; скасоване — ні');
assert.deepEqual(ids(await list({ contact: 'call' })), ['A1', 'A4'], 'дзвінок Binotel (без відповіді теж) або «Подзвонив»');
assert.deepEqual(ids(await list({ contact: 'chat' })), ['A2']);
// За «увесь час» лічильники не рахуємо (важкий запит), фільтр працює.
d = (await call('GET', `/api/mp/orders?${new URLSearchParams({ mp: 'rozetka', contact: 'chat' })}`)).j;
assert.equal(d.contact, undefined);
assert.deepEqual(ids(d), ['A2', 'A7']);

// 3) «Знайти в LP-CRM» за період: A6 знайдено за ТТН і прив'язано; фільтр «Не в LP-CRM» його більше не показує.
r = await call('POST', '/api/mp/crm/find', { period: true, from: day(7), to: day(0) });
assert.equal(r.status, 200, JSON.stringify(r.j));
assert.equal(r.j.checked, 6, 'лише за період і лише не прив\'язані (скасоване теж перевіряємо)');
assert.deepEqual(r.j.linked.map((x) => x.number), ['A6']);
assert.equal(r.j.next, '');
d = await list({ crm: 'no' });
assert.ok(!ids(d).includes('A6'));
assert.deepEqual(d.crm, { all: 6, no: 5, yes: 1 });
assert.deepEqual(d.contact, { all: 5, none: 1, call: 2, chat: 1 }, 'лічильники контакту — з урахуванням фільтра LP-CRM');
// Без періоду для старої кнопки — як раніше (список замовлень).
assert.equal((await call('POST', '/api/mp/crm/find', {})).status, 400);

// 4) Пошук за товаром: слова назви в будь-якому порядку й регістрі, код товару; довга назва (D1 не приймає довгих LIKE) — без LIKE.
const LONG = 'Осушувач повітря Evoair Aquaquid, 1 л/24 год, до 20 м², цифровий дисплей, RGB-підсвітка, таймер';
const goods = (id, items) => db.run(`UPDATE mp_orders SET items = ? WHERE id = ?`, [JSON.stringify(items), id]);
await goods('A1', [{ id: '634277000', name: LONG, qty: 1, price: 3599 }]);
await goods('A2', [{ id: '453463376', name: 'Зволожувач повітря LEVOIT OasisMist', qty: 1, price: 9899 }, { id: '602005459', name: 'ФІЛЬТР Core 300', qty: 2, price: 100 }]);
await db.run(`UPDATE mp_orders SET review_n = 1 WHERE id = 'A1'`);
for (const [q, want] of [['осушувач', ['A1']], ['ПОВІТРЯ', ['A1', 'A2']], ['evoair осушувач', ['A1']], [LONG, ['A1']], ['фільтр core', ['A2']], ['634277000', ['A1']],
  ['levoit фільтр', []], ['name', []], ["д'артаньян", []], ['380671000003', ['A3']], ['Покупець', ['A1', 'A2', 'A3', 'A4', 'A5', 'A6']]]) assert.deepEqual(ids(await list({ q })), want, q);
assert.deepEqual(ids(await list({ q: 'повітря', rv: 'has' })), ['A1'], 'товар + є відгук');
assert.equal((await list({ q: 'повітря' })).total.n, 2);

console.log('market-contact: ok');
