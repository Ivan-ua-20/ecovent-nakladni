// Маркетплейси → «Покупці»: синхронізація переписки й відгуків Розетки (без позначки «прочитано»), списки по розділах,
// порада ШІ через конектор (черга → чернетка, застаріла порада не приймається), надсилання відповіді менеджером
// (у потрібний метод Розетки, без контактів), «не потрібна відповідь», доступ лише до своїх магазинів,
// конектору надсилати заборонено.
import assert from 'node:assert/strict';
import { openDb } from '../src/core/db-node.js';
import { migrate } from '../src/migrate.js';
import { createApp } from '../src/app.js';
import { writeBlocked } from '../src/modules/mcp/index.js';
import { INBOX_FORBIDDEN, inboxForbidden } from '../src/modules/market/inbox.js';

const db = openDb(':memory:');
await migrate(db);
const rz = [];
const posted = [];
let CHATS = {
  orders: [{ id: 501, order_id: 910492503, user_id: 777, updated: '2026-11-09 10:05:00', created: '2026-11-09 09:00:00', user_fio: 'Марія Т.', messages: [
    { id: 1, sender: 3, body: 'Коли відправите?', created: '2026-11-09 09:00:00' }] }],
  items: [{ id: 601, item_id: 586009156, user_id: 778, item: { id: 586009156, name: 'Очищувач Levoit Core 300' }, updated: '2026-11-09 08:15:00', created: '2026-11-09 08:15:00', user_fio: 'Ірина', messages: [
    { id: 21, sender: 3, body: 'Який фільтр на заміну?', created: '2026-11-09 08:15:00' }] }],
};
const COMMENTS = {
  question: [{ id: 9001, parent_id: null, type: 'question', name: 'Андрій', text: 'Можна підключити<br />\nзлив?', created: '2026-11-09 09:42:00', status: 'active', record: { id: '451', title: 'Осушувач NovaDry 12' }, children: [] },
    { id: 9002, parent_id: null, type: 'question', name: 'Олег', text: 'Підійде на 100 мм?', created: '2026-11-08 12:30:00', status: 'active', record: '{"id":"452","title":"DECORA 100"}',
      children: [{ id: 9003, is_market: 1, text: 'Так, підійде.', created: '2026-11-08 13:00:00', name: 'Ековент' }] }],
  comment: [{ id: 9101, parent_id: null, type: 'comment', name: 'Наталія', text: 'Шумить на максимумі', mark: 3, dignity: 'компактний', shortcomings: 'шум', orders_id: 869000111, from_buyer: 1,
    created: '2026-11-08 21:40:00', status: 'active', record: { id: '453', title: 'Levoit Core 300' }, children: [] }],
};
const SHOP = [
  { id: 7002, order_id: 866000333, user: 'Віра', vote: 'like', vote_delivery: 'excellent', comment: null, created_at: '2026-11-08 11:00:00', status: 'active', reply: [] },
  { id: 7003, order_id: 866000444, user: 'Петро', vote: 'middle', comment: 'Нормально', created_at: '2026-11-08 12:00:00', status: 'active', reply: [{ comment: 'Дякуємо!', created_at: '2026-11-08 13:00:00', status: 4 }],
    order: { items_photos: [{ id: 451, item_name: 'Осушувач NovaDry 12' }] } },
  { id: 7001, order_id: 866000222, user: 'Ігор', vote: 'dislike', vote_delivery: 'bad', review_delivery: 'Чекав 5 днів', comment: null, created_at: '2026-11-08 10:00:00', status: 'active' }];
const TICKETS = [{ id: 412887, text: 'Прошу перевірити фото', ticket_created: '2026-11-08 10:00:00', updated_at: '2026-11-09 10:40:00', status: 'open', theme: 'Модерація', parent_theme: 'Товари', fio: 'Олена',
  comments: [{ id: 1, comment: 'Замініть головне фото протягом 3 днів', created_at: '2026-11-09 10:40:00', seller: null }] }];

const fetchFn = async (url, opts = {}) => {
  const u = new URL(url);
  if (u.host !== 'api-seller.rozetka.com.ua') return new Response('{"ok":true,"result":{}}');
  rz.push(`${opts.method || 'GET'} ${u.pathname}${u.search}`);
  const ok = (content) => new Response(JSON.stringify({ success: true, content }));
  if (u.pathname === '/sites') return ok({ access_token: 'tok', market: { id: 1, title: 'Ековент' } });
  if (u.pathname === '/messages/search') { assert.equal(u.searchParams.get('read'), null, 'усі чати, не лише непрочитані'); return ok({ chats: CHATS[u.searchParams.get('msgType')] || [], _meta: { pageCount: 1 } }); }
  if (u.pathname === '/item-comments/search') return ok({ itemComments: COMMENTS[u.searchParams.get('type')] || [], _meta: { pageCount: 1 } });
  if (u.pathname === '/market-reviews/search') return ok({ marketReviews: SHOP, _meta: { pageCount: 1 } });
  if (u.pathname === '/market-review-replies/search') return ok({ marketReviewReplies: [] });
  if (u.pathname === '/feedbacks/search') return ok({ feedbacks: TICKETS, _meta: { pageCount: 1 } });
  if (opts.method === 'POST') { posted.push({ path: u.pathname, body: JSON.parse(opts.body) }); return ok({ id: 1 }); }
  throw new Error(`неочікуваний запит ${url}`);
};
let now = Date.parse('2026-11-09T09:00:00Z');
const shared = { clock: () => now };
const call = async (m, path, body, cookie) => {
  const r = await createApp({ db, fetchFn, shared }).request(path, { method: m, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, j: await r.json().catch(() => ({})), r };
};
const H = (await call('POST', '/api/auth/setup', { login: 'o', password: 'secret123' })).r.headers.get('set-cookie').split(';')[0];
const { key } = (await call('POST', '/api/jobs/key', null, H)).j;
const run = async () => (await (await createApp({ db, fetchFn, shared }).request('/api/cron/run/market-inbox', { method: 'POST', headers: { 'X-Cron-Key': key } })).json()).result;
await db.run(`INSERT INTO rz_accounts (id, name, username, password) VALUES (1, 'Ековент', 'u', 'p'), (2, 'OneDay', 'u2', 'p')`);
await db.run(`INSERT INTO mp_orders (mp, account_id, id, created_at, status, status_name, ttn, items) VALUES ('rozetka', 1, '910492503', '2026-11-08 20:00:00', '3', 'Передано до відправки', '20451000000001', '[{"id":"453","name":"Levoit Core 300"}]')`);

// 1) синхронізація: усі розділи, нічого не позначаємо прочитаним (лише search-запити)
let r = await run();
assert.equal(r.errors, 0, JSON.stringify(r));
assert.ok(!rz.some((x) => /^GET \/messages\/\d+|mark-as-read|update-read|mass/.test(x)), rz.join('\n'));
let cnt = (await call('GET', '/api/mp/inbox/counts', null, H)).j;
const waits = Object.fromEntries(Object.entries(cnt.kinds).map(([k, v]) => [k, v.wait]));
// по 2 магазини з однаковими даними → кожне звернення двічі; питання 9002 вже з відповіддю магазину
assert.deepEqual(waits, { order: 2, item: 2, review: 2, question: 2, shop: 2, support: 2 }, JSON.stringify(waits));
let list = (await call('GET', '/api/mp/inbox?kind=question&f=all&account=1', null, H)).j;
assert.deepEqual(list.rows.map((x) => [x.id, x.state]), [['9001', 'wait'], ['9002', 'done']]);
const one = (await call('GET', '/api/mp/inbox/one?account=1&kind=order&id=501', null, H)).j;
assert.equal(one.order.ttn, '20451000000001');
assert.equal(one.msgs[0].who, 'buyer');
const sup = (await call('GET', '/api/mp/inbox/one?account=1&kind=support&id=412887', null, H)).j;
assert.deepEqual(sup.msgs.map((m) => m.who), ['shop', 'rz']);
assert.equal(sup.state, 'wait');
const shop = (await call('GET', '/api/mp/inbox/one?account=1&kind=shop&id=7001', null, H)).j;
assert.equal(shop.extra.areas[0].bad, 1);
const s3 = (await call('GET', '/api/mp/inbox/one?account=1&kind=shop&id=7003', null, H)).j;
assert.deepEqual([s3.state, s3.item_name, s3.msgs.length], ['done', 'Осушувач NovaDry 12', 2], 'відповідь уже у списку');
assert.equal((await call('GET', '/api/mp/inbox/one?account=1&kind=shop&id=7002', null, H)).j.state, 'done', 'позитивний без тексту — відповідь не потрібна');
assert.equal((await call('GET', '/api/mp/inbox/one?account=1&kind=question&id=9001', null, H)).j.msgs[0].text, 'Можна підключити\nзлив?');

// 2) повторна синхронізація без змін — без записів (підпис), чати — лише нові
const before = (await db.get(`SELECT synced_at FROM mp_inbox WHERE account_id = 1 AND kind = 'order' AND id = '501'`)).synced_at;
now += 4 * 60e3;
await run();
assert.equal((await db.get(`SELECT synced_at FROM mp_inbox WHERE account_id = 1 AND kind = 'order' AND id = '501'`)).synced_at, before);

// 3) ШІ лише за запитом менеджера: без запиту черга порожня; запит (один / кілька) → черга з контекстом → чернетка
assert.equal((await call('GET', '/api/mp/inbox/ai/queue?limit=30', null, H)).j.items.length, 0, 'без запиту ШІ нічого не бере');
assert.equal((await call('POST', '/api/mp/inbox/ai-ask', { account: 1, kind: 'order', id: '501' }, H)).status, 200);
const many = await call('POST', '/api/mp/inbox/ai-ask-many', { items: [{ account: 1, kind: 'item', id: '601' }, { account: 1, kind: 'question', id: '9001' }, { account: 1, kind: 'nope', id: '1' }] }, H);
assert.equal(many.j.n, 2);
assert.equal((await call('GET', '/api/mp/inbox?kind=item&f=asked&account=1', null, H)).j.rows.length, 1);
const q = (await call('GET', '/api/mp/inbox/ai/queue?limit=30', null, H)).j;
assert.ok(q.items.length === 3 && q.total === 3 && q.settings.tone && q.how);
assert.ok(q.items[0].ask.startsWith('чернетка відповіді'));
const it = q.items.find((x) => x.kind === 'order' && x.account === 1);
assert.equal(it.order.ttn, '20451000000001');
let d = await call('POST', '/api/mp/inbox/ai/draft', { account: 1, kind: 'order', id: '501', for: it.for, text: 'Добрий день! ТТН 20451000000001, посилка поїде сьогодні.', note: { summary: 'ТТН є' }, sources: ['Портал: ТТН'] }, H);
assert.equal(d.status, 200, JSON.stringify(d.j));
assert.deepEqual(d.j.flags, [], 'номер ТТН — не телефон');
assert.ok(!(await call('GET', '/api/mp/inbox/ai/queue?limit=30', null, H)).j.items.find((x) => x.id === '501'), 'після пропозиції запит знято');
await call('POST', '/api/mp/inbox/ai-ask', { account: 1, kind: 'item', id: '601', cancel: 1 }, H);
assert.ok(!(await call('GET', '/api/mp/inbox/ai/queue?limit=30', null, H)).j.items.find((x) => x.id === '601'), 'запит скасовано');
d = await call('POST', '/api/mp/inbox/ai/draft', { account: 1, kind: 'item', id: '601', for: '2000-01-01 00:00:00', text: 'x' }, H);
assert.equal(d.status, 409, 'застаріла порада');
d = await call('POST', '/api/mp/inbox/ai/draft', { account: 1, kind: 'question', id: '9001', for: (await call('GET', '/api/mp/inbox/one?account=1&kind=question&id=9001', null, H)).j.buyer_at, text: 'Пишіть на 067 123 45 67', human: false }, H);
assert.deepEqual(d.j.flags, ['contacts']);
d = await call('POST', '/api/mp/inbox/ai/draft', { account: 1, kind: 'review', id: '9101', for: '2026-11-08 21:40:00', text: '', human: true, note: { todo: 'Запропонувати нічний режим' } }, H);
assert.equal(d.status, 200);
list = (await call('GET', '/api/mp/inbox?kind=order&f=ai&account=1', null, H)).j;
assert.ok(list.rows[0].ai.text.startsWith('Добрий день'));
assert.equal((await call('GET', '/api/mp/inbox?kind=review&f=human&account=1', null, H)).j.rows.length, 1);

// 4) надсилання: заборонені контакти; чат замовлення → /messages/create; питання → create-comment; відгук про магазин → reply; тікет → v1
assert.equal((await call('POST', '/api/mp/inbox/send', { account: 1, kind: 'question', id: '9001', text: 'Дзвоніть +380671234567' }, H)).status, 400);
assert.equal((await call('POST', '/api/mp/inbox/send', { account: 1, kind: 'question', id: '9001', text: 'Наш сайт ecovent-expert.com.ua' }, H)).status, 400);
let s = await call('POST', '/api/mp/inbox/send', { account: 1, kind: 'order', id: '501', text: 'Добрий день! ТТН 20451000000001, посилка поїде сьогодні.' }, H);
assert.equal(s.status, 200, JSON.stringify(s.j));
assert.deepEqual([s.j.state, s.j.sent.ai], ['done', 1], 'порада без змін');
assert.deepEqual(posted.at(-1), { path: '/messages/create', body: { chat_id: 501, receiver_id: 777, order_id: 910492503, body: 'Добрий день! ТТН 20451000000001, посилка поїде сьогодні.', sendEmailUser: 1 } });
s = await call('POST', '/api/mp/inbox/send', { account: 1, kind: 'question', id: '9001', text: 'Так, є дренажний шланг 1 м: https://bt.rozetka.com.ua/ua/602005456/p602005456/' }, H);
assert.equal(s.status, 200, 'посилання на товар Розетки — можна');
assert.deepEqual(posted.at(-1), { path: '/item-comments/create-comment', body: { parent_id: 9001, text: 'Так, є дренажний шланг 1 м: https://bt.rozetka.com.ua/ua/602005456/p602005456/', is_reade: 1 } });
assert.equal(s.j.sent.ai, 2, 'порада змінена менеджером');
await call('POST', '/api/mp/inbox/send', { account: 1, kind: 'shop', id: '7001', text: 'Вибачте за затримку.' }, H);
assert.deepEqual(posted.at(-1), { path: '/market-review-replies/reply', body: { comment: 'Вибачте за затримку.', market_review_id: 7001, order_id: 866000222 } });
await call('POST', '/api/mp/inbox/send', { account: 1, kind: 'support', id: '412887', text: 'Фото замінили: https://example.com/a.jpg' }, H);
assert.equal(posted.at(-1).path, '/v1/feedbacks/create-comment', 'Розетці можна з посиланням');
// надіслане тримається «відповіли», поки покупець не напише ще
now += 4 * 60e3;
await run();
assert.equal((await db.get(`SELECT state FROM mp_inbox WHERE account_id = 1 AND kind = 'order' AND id = '501'`)).state, 'done');
CHATS.orders[0].messages.push({ id: 2, sender: 3, body: 'А до суботи буде?', created: '2026-11-09 11:20:00' });
CHATS.orders[0].updated = '2026-11-09 11:20:00';
now += 4 * 60e3;
await run();
const back = (await call('GET', '/api/mp/inbox/one?account=1&kind=order&id=501', null, H)).j;
assert.equal(back.state, 'wait', 'нове повідомлення — знову чекає');
assert.equal(back.ai, null, 'стара порада не для нового повідомлення');
assert.equal(back.ai_old, true);

// 5) «Не потрібна відповідь», «Інший варіант», статистика
await call('POST', '/api/mp/inbox/skip', { account: 1, kind: 'item', id: '601' }, H);
assert.equal((await call('GET', '/api/mp/inbox?kind=item&f=done&account=1', null, H)).j.rows[0].skip.by, 'o');
await call('POST', '/api/mp/inbox/ai-ask', { account: 1, kind: 'order', id: '501', ask: 'коротше' }, H);
assert.ok((await call('GET', '/api/mp/inbox/ai/queue?limit=30', null, H)).j.items.find((x) => x.id === '501' && x.account === 1).ask.startsWith('коротше'));
const st = (await call('GET', '/api/mp/inbox/ai-settings', null, H)).j;
assert.equal(st.stats.sent, 4);
assert.equal((await call('PUT', '/api/mp/inbox/ai-settings', { on: true, every: 60, tone: 'Привітно', rules: 'Гарантія 2 роки' }, H)).status, 200);

// 6) менеджер бачить лише свій магазин
await call('POST', '/api/users', { login: 'm1', password: 'pass1234', role: 'manager', access: { b2b: 'none', retail: 'none', market: 'work', returns: 'none', shops: ['rozetka:2'], tg: [] } }, H);
const M = (await call('POST', '/api/auth/login', { login: 'm1', password: 'pass1234' })).r.headers.get('set-cookie').split(';')[0];
assert.ok((await call('GET', '/api/mp/inbox?kind=order&f=all', null, M)).j.rows.every((x) => x.account === 2));
assert.equal((await call('GET', '/api/mp/inbox/one?account=1&kind=order&id=501', null, M)).status, 403);

// 7) конектор (MCP) не надсилає і не змінює налаштувань ШІ; чернетку записувати може
assert.ok(writeBlocked('/api/mp/inbox/send') && writeBlocked('/api/mp/inbox/skip') && writeBlocked('/api/mp/inbox/ai-settings'));
assert.ok(!writeBlocked('/api/mp/inbox/ai/draft'));
assert.ok(INBOX_FORBIDDEN.test('0671234567') && INBOX_FORBIDDEN.test('mail@ukr.net') && !INBOX_FORBIDDEN.test('ТТН 20451000000001') && !INBOX_FORBIDDEN.test('Core 300-RF, 12 л/добу'));
for (const t of ['Фільтр: https://bt.rozetka.com.ua/ua/602005456/p602005456/', 'rozetka.com.ua/p1/.', '(https://rozetka.com.ua/ua/p1/?a=1)']) assert.ok(!inboxForbidden(t), t);
for (const t of ['https://rozetka.com.ua.evil.com/x', 'https://evil.com/rozetka.com.ua', 'my-shop.com.ua', 'a@rozetka.com.ua', 'https://rozetka.com.ua@evil.com', 'https://rozetka.com.ua/p1/ і 067 123 45 67']) assert.ok(inboxForbidden(t), t);

console.log('OK — «Покупці»: переписка й відгуки Розетки, поради ШІ, відповіді менеджера');

// 8) Головна → «Потребує дій»: звернення покупців, що чекають відповіді
const home = (await call('GET', '/api/home', null, H)).j.items.find((x) => x.key === 'mp_inbox');
assert.ok(home && home.count > 0 && home.link === '#/mpinbox', JSON.stringify(home));
console.log('OK — «Покупці» на головній');
