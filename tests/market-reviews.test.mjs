// Відгуки Розетки: відгук із будь-якого магазину ставиться в замовлення за номером (і коли прийшов раніше за замовлення),
// журнал нагадувань і зарахування останньому менеджеру, шаблони, статистика, завантаження успішних замовлень з Excel.
import assert from 'node:assert/strict';
import { openDb } from '../src/core/db-node.js';
import { migrate } from '../src/migrate.js';
import { createApp } from '../src/app.js';
import { writeBlocked } from '../src/modules/mcp/index.js';
import { schema } from '../src/modules/market/schema.js';

const db = openDb(':memory:');
await migrate(db);
const now = new Date().toISOString();
await db.run(`INSERT INTO rz_accounts (id, name, username, password, token, token_at, active, created_at) VALUES (1, 'Новий', 'u', 'p', 'tok1', ?, 1, ?), (3, 'Старий', 'u3', 'p', 'tok3', ?, 1, ?)`, [now, now, now, now]);
await db.run(`INSERT INTO mp_sync (mp, account_id) VALUES ('rozetka', 1), ('rozetka', 3)`);
let REVIEWS = [];
let ORDERS = [];
const fetchFn = async (url, opts = {}) => {
  const u = new URL(url);
  const first = String(opts.headers?.Authorization || '').includes('tok1');
  const ok = (content) => new Response(JSON.stringify({ success: true, content }));
  if (u.pathname.endsWith('/item-comments/search')) return ok({ itemComments: first ? REVIEWS : [], _meta: { pageCount: 1 } });
  if (u.pathname.endsWith('/order-statuses/search')) return ok({ orderStatus: [{ id: 6 }] });
  if (u.pathname.endsWith('/orders/search')) return ok({ orders: first ? ORDERS : [], _meta: { pageCount: 1 } });
  return ok({});
};
const call = async (m, path, body, cookie) => {
  const r = await createApp({ db, fetchFn }).request(path, { method: m, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, j: await r.json().catch(() => ({})), r };
};
const H = (await call('POST', '/api/auth/setup', { login: 'o', password: 'secret123' })).r.headers.get('set-cookie').split(';')[0];
const { key } = (await call('POST', '/api/jobs/key', null, H)).j;
const cron = async (name) => (await (await createApp({ db, fetchFn }).request(`/api/cron/run/${name}`, { method: 'POST', headers: { 'X-Cron-Key': key } })).json()).result;
const login = async (l) => {
  assert.equal((await call('POST', '/api/users', { login: l, name: l, password: 'secret123', role: 'manager' }, H)).status, 200);
  return (await call('POST', '/api/auth/login', { login: l, password: 'secret123' })).r.headers.get('set-cookie').split(';')[0];
};
const A = await login('anna');
const B = await login('borys');
const kyiv = (ms) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv', dateStyle: 'short', timeStyle: 'medium' }).format(new Date(ms));
const DAY = 864e5;
const T = Date.now();

// 1) Excel: лише виконані й лише відсутні; давні не видаляє чистка; наявне повніше замовлення не перезаписується
await db.run(`INSERT INTO mp_orders (mp, account_id, id, number, created_at, changed_at, status, status_name, status_group, customer, recipient) VALUES
  ('rozetka', 3, '900000001', '900000001', '2026-09-01 10:00:00', '2026-09-05 10:00:00', '6', 'Виконано', 2, 'З API', 'Отримувач'),
  ('rozetka', 3, '900000002', '900000002', '2026-09-01 10:00:00', '2026-09-05 10:00:00', '3', 'В дорозі', 1, 'У дорозі', '')`);
const row = (id, at, x = {}) => ({ id, created_at: at, status_name: 'Замовлення виконано', customer: 'Прикладна Анна Іванівна', phone: '380500000001', total: 2841, delivery: 'Нова Пошта', ttn: '20450000000001', pay_type: 'Готівкова',
  address: 'Київ, 1', comment: 'к', items: [{ id: '11', name: 'Вентилятор', qty: 1, price: 2990, paid: 2841, article: 'A1' }], ...x });
const rows = [row('900000001', '2026-09-01 10:00:00', { customer: 'З файлу' }), row('900000002', '2026-09-01 10:00:00'), row('900000003', '2026-09-02 10:00:00'), row('100000004', '2019-06-13 19:51:48'),
  row('900000005', '2026-09-02 10:00:00', { status_name: 'Відновлено під час продзвонювання' }), row('x', '2026-09-02 10:00:00')];
assert.equal((await call('POST', '/api/mp/orders/import', { account: 3, rows }, A)).status, 403, 'менеджеру — ні');
let r = await call('POST', '/api/mp/orders/import', { account: 3, rows }, H);
assert.deepEqual(r.j, { added: 2, updated: 1, existed: 1, skipped: 2 });
assert.deepEqual((await call('POST', '/api/mp/orders/import', { account: 3, rows }, H)).j, { added: 0, updated: 0, existed: 4, skipped: 2 }, 'повторно — без дублів');
assert.equal((await db.get(`SELECT customer FROM mp_orders WHERE id = '900000001'`)).customer, 'З API');
const list = async (q = '', who = H) => (await call('GET', `/api/mp/orders?mp=rozetka&account=3&grp=success${q}`, null, who)).j;
let d = await list();
assert.deepEqual(d.rows.map((x) => x.id), ['900000003', '900000001', '900000002', '100000004'].sort((a, b) => { const at = (i) => d.rows.find((x) => x.id === i).created_at; return at(a) < at(b) ? 1 : at(a) > at(b) ? -1 : d.rows.findIndex((x) => x.id === a) - d.rows.findIndex((x) => x.id === b); }), 'новіші зверху');
const old = d.rows.at(-1);
assert.deepEqual([old.id, old.total, old.ttn, old.pay_type, old.address, old.items[0].paid, old.ok], ['100000004', 2841, '20450000000001', 'Готівкова', 'Київ, 1', 2841, 1]);
assert.equal((await db.get(`SELECT keep_from FROM mp_sync WHERE account_id = 3`)).keep_from, '2019-06-13');

// 2) відгук прийшов у новий акаунт — позначка в замовленні старого; повторний збіг у двох магазинах — один відгук
assert.equal((await list('&rv=none')).total.n, 4);
const rev = (id, order, ms, mark = 5) => ({ id, parent_id: 0, type: 'comment', orders_id: order, mark, name: 'П', text: 'ок', status: 'active', created: kyiv(ms), changed: kyiv(ms), record: { id: '11', title: 'Вентилятор' } });
REVIEWS = [rev(1, 900000001, T - 10 * DAY, 4), rev(2, 100000004, T - 5 * DAY), rev(3, 777000111, T - 3 * DAY)];
await db.run(`INSERT INTO mp_reviews (mp, account_id, id, order_id, goods, mark, created_at) VALUES ('rozetka', 3, '1', '900000001', 'Вентилятор', 4, ?)`, [kyiv(T - 10 * DAY)]);
await cron('market-reviews');
d = await list('&rv=has');
assert.deepEqual(d.rows.map((x) => [x.id, x.review_n, x.review_mark, x.reviews.length]), [['900000001', 1, 4, 1], ['100000004', 1, 5, 1]]);
assert.deepEqual((await list('&rv=none')).rows.map((x) => x.id).sort(), ['900000002', '900000003']);

// 3) відгук раніше за замовлення: щойно замовлення з'явиться — воно вже з відгуком
ORDERS = [{ id: 777000111, created: kyiv(T - 9 * DAY), changed: kyiv(T - 4 * DAY), cost: '100', status: 6, status_group: 2, status_data: { name_uk: 'Виконано' }, user_phone: '380500000002', user_title: { full_name: 'Т' }, purchases: [] }];
await cron('market');
assert.deepEqual({ ...(await db.get(`SELECT account_id, review_n FROM mp_orders WHERE id = '777000111'`)) }, { account_id: 1, review_n: 1 });

// 4) нагадування: два менеджери — зараховано останньому перед відгуком; подвійне натискання — один запис
const ask = (id, who, via = 'viber', x = {}) => call('POST', '/api/mp/review/ask', { account: 3, id, via, tpl: 'Давнє', ...x }, who);
r = await ask('900000003', A);
assert.equal(r.status, 200, JSON.stringify(r.j));
assert.equal((await ask('900000003', A)).j.ask_id, r.j.ask_id, 'подвійне натискання');
const second = (await ask('900000003', B, 'telegram')).j;
assert.equal((await ask('900000003', A, 'viber', { undo: true, ask: second.ask_id })).status, 403, 'чуже нагадування не зняти');
await db.run(`UPDATE mp_review_asks SET at = ? WHERE by_name = 'anna'`, [kyiv(T - 3 * DAY)]);
await db.run(`UPDATE mp_review_asks SET at = ? WHERE by_name = 'borys'`, [kyiv(T - 2 * DAY)]);
assert.equal((await list('&rv=asked')).total.n, 1);
assert.deepEqual([(await list('&asker=anna')).total.n, (await list('&asker=borys')).total.n, (await list('&asker=nema')).total.n], [1, 1, 0], 'фільтр — усі, хто нагадував');
REVIEWS.push(rev(4, 900000003, T - DAY, 5));
await db.run(`UPDATE mp_sync SET rv_at = '2026-01-01T00:00:00Z'`);
await cron('market-reviews');
d = await list('&asker=anna');
assert.deepEqual(d.rows[0].asks.map((a) => [a.who, a.via, a.got]), [['anna', 'viber', false], ['borys', 'telegram', true]]);
// нагадали вже після відгуку — нікому не зараховано
await ask('900000001', A, 'phone');
let s = (await call('GET', `/api/mp/review/stats?account=3&from=${kyiv(T - 20 * DAY).slice(0, 10)}`, null, H)).j;
assert.deepEqual(s.total, { clients: 2, reviews: 3, after: 1, self: 2 });
const m = Object.fromEntries(s.managers.map((x) => [x.who, x]));
assert.deepEqual([m.anna.clients, m.anna.answered, m.anna.reviews, m.anna.via.phone], [2, 0, 0, 1]);
assert.deepEqual([m.borys.clients, m.borys.answered, m.borys.reviews, m.borys.avg], [1, 1, 1, 5]);
assert.equal(s.rows[0].ask.who, 'borys');
s = (await call('GET', '/api/mp/review/stats?who=borys', null, A)).j;
assert.deepEqual([s.total, s.rows.map((x) => x.order_id)], [{ clients: 1, reviews: 1, after: 1, self: 0 }, ['900000003']]);
assert.equal((await call('GET', '/api/mp/review/stats?account=1', null, H)).j.total.reviews, 1, 'відгук — у магазині замовлення, а не там, куди прийшов');
// зняти своє: останнім стає попереднє
await ask('900000003', B, 'telegram', { undo: true, ask: second.ask_id });
assert.equal((await db.get(`SELECT asked_by FROM mp_orders WHERE id = '900000003'`)).asked_by, 'anna');

// 5) шаблони: початковий — з наявного тексту; змінює будь-який менеджер
let t = (await call('GET', '/api/mp/review/templates', null, A)).j;
assert.equal(t.length, 1);
assert.match(t[0].text, /чесний відгук/);
assert.equal((await call('DELETE', `/api/mp/review/templates/${t[0].id}`, null, A)).status, 400, 'останній не видалити');
r = await call('POST', '/api/mp/review/templates', { name: 'Давнє', text: 'Вітаю, {ПІБ}', main: true }, B);
assert.deepEqual(r.j.list.map((x) => [x.name, x.main]), [['Давнє', 1], ['Після отримання', 0]]);
assert.equal((await call('PUT', `/api/mp/review/templates/${r.j.id}`, { name: '', text: 'x' }, A)).status, 400);
assert.equal((await call('PUT', `/api/mp/review/templates/${r.j.id}`, { name: 'Давнє 2', text: 'x' }, A)).j.list[0].updated_by, 'anna');
assert.deepEqual((await call('DELETE', `/api/mp/review/templates/${r.j.id}`, null, A)).j.list.map((x) => x.main), [1], 'основним стає інший');

// 6) чистка не чіпає давні замовлення старого магазину; міграція переносить давні позначки один раз
await db.run(`UPDATE mp_orders SET asked_at = '2026-12-01T10:00:00.000Z', asked_by = 'давній', asked_via = 'viber' WHERE id = '900000002'`);
for (let i = 0; i < 2; i++) for (const q of schema.after) await db.run(q);
assert.deepEqual((await db.all(`SELECT at, by_name FROM mp_review_asks WHERE order_id = '900000002'`)).map((x) => ({ ...x })), [{ at: '2026-12-01 12:00:00', by_name: 'давній' }]);

// 7) ШІ через конектор покупцям не пише
assert.ok(writeBlocked('/api/mp/review/chat'));

// 8) розбір файлу й вставки шаблону (код сторінки)
globalThis.document = { querySelector: () => null, addEventListener() {}, body: {} };
globalThis.MutationObserver = class { observe() {} disconnect() {} };
globalThis.window = { addEventListener() {} };
const { ordersFromSheet, fillTemplate, unknownVars } = await import('../public/pages/mpreviews.js');
const head = ['Номер замовлення', 'Дата додавання товару в замовлення', 'Спосіб доставки + адреса', 'Спосіб оплати', 'Коментар покупця', 'ПІБ покупця', 'Телефон покупця', 'Статус замовлення', 'Назва товару', 'Артикул', 'Код товару', 'Кількість', 'Ціна од.товару, грн.', 'Фінальна сума, грн.', 'Населений пункт/Місто', 'Область', 'Номер ТТН', 'ID товару в прайсі'];
const xl = ordersFromSheet([head,
  ['900000101.0', '2026-09-18 12:30:00', 'Нова Пошта (відділення) 21000 Вінниця вул. Прикладна 1', 'Готівкова', '', 'Прикладна Анна Іванівна', '3.80500000001E11', 'Замовлення виконано', 'Вентилятор', '00123', '11.0', '2', '3400', '6460', 'Вінниця', 'Вінницька', '20450000000001.0', '5.0'],
  ['900000101.0', '2026-09-18 12:30:00', 'Нова Пошта (відділення) 21000 Вінниця вул. Прикладна 1', 'Готівкова', '', 'Прикладна Анна Іванівна', '3.80500000001E11', 'Замовлення виконано', 'Фільтр', '', '12.0', '1', '100', '100', 'Вінниця', 'Вінницька', '20450000000001.0', '6.0']]);
assert.equal(xl.length, 1);
assert.deepEqual([xl[0].id, xl[0].phone, xl[0].ttn, xl[0].total, xl[0].delivery, xl[0].items.length, xl[0].items[0].paid, xl[0].items[0].article], ['900000101', '380500000001', '20450000000001', 6560, 'Нова Пошта (відділення)', 2, 3230, '00123']);
assert.throws(() => ordersFromSheet([['a']]), /Номер замовлення/);
const x = { o: { number: '1', created_at: '2026-09-18 12:30:00', total: 6900, items: [{ name: 'Фен' }] }, person: 'Прикладна Анна', shop: 'Ековент', user: 'Олена' };
assert.equal(fillTemplate('{ІМ’Я} {по батькові}, №{замовлення} від {дата замовлення}: {товар}. {прізвище}/{менеджер}/{магазин}', x), 'Анна, №1 від 18.09.2026: Фен. Прикладна/Олена/Ековент');
assert.deepEqual(unknownVars("{ім'я} {імя}"), ['{імя}']);
// вставка {посилання на відгук}: адреса картки товару з довідника + «comments/» (будь-який магазин Розетки); чужі адреси — ні
await db.run(`INSERT INTO mp_items (mp, account_id, item_id, name, url) VALUES ('rozetka', 1, '349911375', 'Осушувач', 'https://rozetka.com.ua/ua/evoair-comfodry-12/p349911375/?utm=x'),
  ('rozetka', 2, '555', 'Інший', 'https://example.com/p555/')`);
r = await call('GET', '/api/mp/review/links?goods=349911375,555,abc,777', null, A);
assert.equal(r.status, 200, JSON.stringify(r.j));
assert.deepEqual(r.j.values, { 349911375: 'https://rozetka.com.ua/ua/evoair-comfodry-12/p349911375/comments/', 555: '' }, 'сторінка відгуків; без utm; не Розетка — порожньо');

console.log('OK — відгуки: звірка між магазинами, нагадування, зарахування, шаблони, статистика, Excel');
