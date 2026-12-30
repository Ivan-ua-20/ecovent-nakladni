// «Відгуки» → «Для зарплати»: лише власник; активні відгуки про товари з двох джерел, поділ за правилами, зарахування один раз.
import assert from 'node:assert/strict';
import { openDb } from '../src/core/db-node.js';
import { migrate } from '../src/migrate.js';
import { createApp } from '../src/app.js';
import { goodsMatch, whoOf, payTo } from '../src/modules/market/reviewpay.js';

assert.ok(goodsMatch('Levoit LVAC-200; Air Fryer Dual 11 л', 'Аерогриль iHunt  Air Fryer Dual Stack 11 л, чорний'));
assert.ok(!goodsMatch('Levoit LVAC-200', 'Зволожувач Levoit'));
assert.ok(!goodsMatch(' ; ', 'Будь-що'));
assert.equal(whoOf([{ who: 'Решта', account_id: 1, words: '' }, { who: 'Точно', account_id: 1, words: 'lvac' }], 1, 'Levoit LVAC-200'), 'Точно', 'точна назва важливіша за «решту»');
assert.equal(whoOf([{ who: 'Решта', account_id: 1, words: '' }], 2, 'x'), '');

{
  const R = [{ who: 'Перший', account_id: 1, words: '', user_id: 7 }];
  const r = { account_id: 1, goods: 'x', at: '2026-12-10 10:00:00' };
  const ask = (at, by_id, by_name) => ({ at, by_id, by_name });
  assert.deepEqual(payTo(R, r, []), { who: 'Перший', by_ask: 0 });
  assert.deepEqual(payTo(R, r, [ask('2026-12-01 10:00:00', 7, 'Повне Ім\'я'), ask('2026-12-05 10:00:00', 8, 'Олена')]), { who: 'Олена', by_ask: 1 }, 'останній, хто нагадав');
  assert.deepEqual(payTo(R, { ...r, account_id: 2 }, [ask('2026-12-01 10:00:00', 7, 'Повне Ім\'я')]), { who: 'Перший', by_ask: 1 }, 'за обліковим записом, у будь-якому магазині');
  assert.deepEqual(payTo(R, r, [ask('2026-12-11 10:00:00', 8, 'Олена')]), { who: 'Перший', by_ask: 0 }, 'нагадали вже після відгуку');
}

const db = openDb(':memory:');
await migrate(db);
const now = new Date().toISOString();
await db.run(`INSERT INTO rz_accounts (id, name, username, password, token, token_at, active, created_at) VALUES (1, 'Ековент', 'u', 'p', 't', ?, 1, ?), (2, 'OneDay', 'u2', 'p', 't', ?, 1, ?), (3, 'Старий', 'u3', 'p', 't', ?, 1, ?)`, [now, now, now, now, now, now]);
await db.run(`INSERT INTO mp_sync (mp, account_id, rv_at) VALUES ('rozetka', 1, '2026-12-29T09:00:00.000Z'), ('rozetka', 2, '2026-12-29T08:00:00.000Z'), ('rozetka', 3, '')`);
const kyiv = (ms) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv' }).format(new Date(ms));
const M = kyiv(Date.now()).slice(0, 7) < '2026-12' ? '2026-12' : kyiv(Date.now()).slice(0, 7);
const next = new Date(Date.UTC(Number(M.slice(0, 4)), Number(M.slice(5)), 1)).toISOString().slice(0, 7);
const rv = (acc, id, order, goods, mark, status, at = `${M}-05 10:00:00`) => db.run(`INSERT INTO mp_reviews (mp, account_id, id, order_id, goods, mark, status, created_at, text) VALUES ('rozetka', ?, ?, ?, ?, ?, ?, ?, 'погано')`, [acc, id, order, goods, mark, status, at]);
const ib = (acc, id, goods, mark, status, kind = 'review') => db.run(`INSERT INTO mp_inbox (account_id, kind, id, item_name, last_text, mark, rz_status, created_at, extra) VALUES (?, ?, ?, ?, 'Текст', ?, ?, ?, '{"cons":"шумить"}')`, [acc, kind, id, goods, mark, status, `${M}-06 10:00:00`]);
await db.run(`INSERT INTO mp_orders (mp, account_id, id, number, created_at, changed_at) VALUES ('rozetka', 3, '777', '777', '2026-11-01', '2026-11-01')`);
await rv(1, '11', '501', 'Вентилятор', 5, 'active');
await rv(1, '12', '502', 'Levoit LVAC-200', 5, 'auto_activated');
await rv(1, '13', '503', 'Вентилятор', 5, 'locked');
await rv(1, '14', '777', 'Вентилятор', 5, 'active'); // замовлення старого кабінету
await rv(1, '15', '505', 'Вентилятор', 5, 'active', '2026-11-30 23:59:59');
await rv(2, '21', '601', 'Чайник', 1, 'active');
await rv(3, '11', '501', 'Вентилятор', 5, 'locked'); // той самий відгук у старому кабінеті, який не звіряється
await ib(1, '11', 'Вентилятор', 5, 'active');
await ib(1, '16', 'Вентилятор', 2, 'active');
await ib(1, '17', 'Вентилятор', 5, '');
await ib(1, '18', 'Вентилятор', 5, 'unapproved');
await ib(1, '19', 'Вентилятор', 5, 'active', 'shop');

let calls = 0;
const spy = { ...db, get: (...a) => { calls++; return db.get(...a); }, all: (...a) => { calls++; return db.all(...a); }, run: (...a) => { calls++; return db.run(...a); }, batch: (...a) => { calls++; return db.batch(...a); } };
const call = async (m, path, body, cookie) => {
  const r = await createApp({ db: spy, fetchFn: async () => new Response('{}') }).request(path, { method: m, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, j: await r.json().catch(() => ({})), r };
};
const H = (await call('POST', '/api/auth/setup', { login: 'o', password: 'secret123' })).r.headers.get('set-cookie').split(';')[0];
const login = async (l, role) => {
  assert.equal((await call('POST', '/api/users', { login: l, name: l, password: 'secret123', role }, H)).status, 200);
  return (await call('POST', '/api/auth/login', { login: l, password: 'secret123' })).r.headers.get('set-cookie').split(';')[0];
};
const P = '/api/mp/review/pay';
for (const C of [await login('anna', 'manager'), await login('adm', 'admin')]) {
  assert.equal((await call('GET', P, null, C)).status, 403, 'бачить лише власник');
  assert.equal((await call('PUT', `${P}/rules`, { rules: [] }, C)).status, 403);
  for (const x of ['credit', 'undo', 'note']) assert.equal((await call('POST', `${P}/${x}`, { month: M, id: '11' }, C)).status, 403);
}

// правила
const rules = [{ who: 'Перший', account_id: 1, words: '' }, { who: 'Другий', account_id: 1, words: ' Levoit  LVAC-200 ;' }, { who: 'Третій', account_id: 2, words: '' }];
assert.equal((await call('PUT', `${P}/rules`, { rules: [...rules, { who: 'Ще', account_id: 1, words: ' ' }] }, H)).status, 400, 'дві «решти» в одному магазині');
assert.equal((await call('PUT', `${P}/rules`, { rules: [{ who: '', account_id: 1 }] }, H)).status, 400);
assert.equal((await call('PUT', `${P}/rules`, { rules: [{ who: 'x', account_id: 9 }] }, H)).status, 400);
assert.equal((await call('PUT', `${P}/rules`, { rules }, H)).j.rules[1].words, 'Levoit LVAC-200');

// місяць
calls = 0;
let d = (await call('GET', P, null, H)).j;
assert.ok(calls <= 24, `запитів до бази: ${calls}`);
assert.deepEqual(d.users.map((u) => u.name).sort(), ['adm', 'anna', 'o']);
assert.equal(d.month, M);
const ids = (x) => x.rows.map((r) => `${r.id}:${r.who}`).sort();
assert.deepEqual(ids(d), ['11:Перший', '12:Другий', '16:Перший', '21:Третій'], 'без заблокованих, на модерації, інших місяців, відгуків про магазин і старого кабінету');
assert.deepEqual(d.off.map((o) => `${o.account_id} ${o.why} ${o.n}`).sort(), ['1 Заблоковано Розеткою 1', '1 На модерації 1', '1 Статус невідомий 1', '3 Не вказано, кому рахувати 1']);
assert.equal(d.rows.find((r) => r.id === '16').text, 'Текст\nНедоліки: шумить');
assert.equal(d.rows.find((r) => r.id === '12').text, undefined, 'текст — лише для негативних');
assert.equal((await call('GET', `${P}?month=2026-11`, null, H)).status, 400);

// причина й «не рахувати»
assert.equal((await call('POST', `${P}/note`, { id: '21', tag: 'x' }, H)).status, 400);
await call('POST', `${P}/note`, { id: '21', tag: 'goods' }, H);
await call('POST', `${P}/note`, { id: '16', skip: true }, H);
await call('POST', `${P}/note`, { id: '16', tag: 'sale' }, H);
d = (await call('GET', P, null, H)).j;
assert.deepEqual([d.rows.find((r) => r.id === '21').tag, ids(d).length, d.skipped.map((r) => r.id)], ['goods', 3, ['16']], 'позначка причини не знімає «не рахувати»');
await call('POST', `${P}/note`, { id: '16', skip: false }, H);

// нагадав інший — відгук його; після скасування нагадування — знову за магазином
await db.run(`INSERT INTO mp_review_asks (id, account_id, order_id, at, by_id, by_name, via) VALUES (900, 2, '601', ?, 2, 'anna', 'viber')`, [`${M}-01 10:00:00`]);
d = (await call('GET', P, null, H)).j;
assert.deepEqual([d.rows.find((r) => r.id === '21').who, d.rows.find((r) => r.id === '21').by_ask, d.rows.find((r) => r.id === '11').by_ask], ['anna', 1, 0]);
assert.equal((await call('PUT', `${P}/rules`, { rules: [{ ...rules[0], user_id: 2 }, { ...rules[1], user_id: 2 }, rules[2]] }, H)).status, 400, 'один користувач — одна людина');
await call('PUT', `${P}/rules`, { rules: [{ ...rules[0], user_id: 2 }, { ...rules[0], account_id: 3 }, ...rules.slice(1)] }, H);
d = (await call('GET', P, null, H)).j;
assert.deepEqual([d.rules[1].user_id, d.rows.find((r) => r.id === '21').who, d.rows.find((r) => r.id === '14').who], [2, 'Перший', 'Перший'], 'зв\'язок діє для всіх рядків людини; старий кабінет — за правилом');
await db.run(`DELETE FROM mp_review_asks WHERE id = 900`);
await call('PUT', `${P}/rules`, { rules }, H);

// зарахування: лише те, що на екрані й підходить; усе або нічого
const all = ['11', '12', '16', '21'];
assert.equal((await call('POST', `${P}/credit`, { month: M, ids: [...all, '13'] }, H)).status, 409);
assert.equal((await call('POST', `${P}/credit`, { month: M, ids: [...all, '17'] }, H)).status, 409, 'без статусу — лише перевірені');
assert.equal((await call('POST', `${P}/credit`, { month: M, ids: [...all, '18'], checked: ['18'] }, H)).status, 409, 'на модерації — не можна й перевіреним');
assert.equal((await db.get(`SELECT COUNT(*) AS n FROM mp_review_pay`)).n, 0);
assert.equal((await call('POST', `${P}/credit`, { month: M, ids: [...all, '17'], checked: ['17'] }, H)).j.n, 5);
assert.equal((await call('POST', `${P}/credit`, { month: M, ids: all }, H)).status, 409, 'місяць уже зараховано');
assert.equal((await call('POST', `${P}/note`, { id: '11', skip: true }, H)).status, 409);

// після зарахування: зміна правил нічого не міняє, нові відгуки — у наступний місяць, заблоковані показуємо
await call('PUT', `${P}/rules`, { rules: [{ who: 'Інший', account_id: 1, words: '' }] }, H);
await db.run(`UPDATE mp_reviews SET status = 'locked' WHERE account_id = 1 AND id = '12'`);
await rv(1, '30', '506', 'Вентилятор', 4, 'active', `${M}-28 10:00:00`);
d = (await call('GET', `${P}?month=${M}`, null, H)).j;
assert.deepEqual([d.batch.n, d.rows.length, d.newer, d.late.map((r) => [r.id, r.who])], [5, 5, 1, [['12', 'Другий']]]);
assert.equal((await db.get(`SELECT SUM(by_ask) AS n FROM mp_review_pay`)).n, 0);
assert.equal(d.rows.find((r) => r.id === '11').who, 'Перший');
d = (await call('GET', P, null, H)).j;
assert.equal(d.month, next, 'відкривається наступний місяць');
assert.deepEqual([ids(d), d.late.length], [['30:Інший'], 1]);

// скасування
assert.equal((await call('POST', `${P}/undo`, { month: M }, H)).j.n, 5);
assert.equal((await call('POST', `${P}/undo`, { month: M }, H)).status, 404);
d = (await call('GET', P, null, H)).j;
assert.deepEqual([d.month, d.batch, ids(d).length], [M, null, 3]);
assert.equal((await call('POST', `${P}/credit`, { month: M, ids: ['11'] }, H)).j.n, 1, 'після скасування можна знову');

// текст для повідомлення
globalThis.document = { querySelector: () => null, addEventListener() {}, body: {} };
globalThis.MutationObserver = class { observe() {} disconnect() {} };
globalThis.window = { addEventListener() {} };
const { payText, plural } = await import('../public/pages/mpreviewpay.js');
assert.equal(payText({ month: '2026-12', rules: [{ who: 'А' }], rows: [{ who: 'А', mark: 5, goods: 'Т' }, { who: 'А', mark: 1, goods: 'Фен, білий', text: 'не\nгріє', tag: 'goods' }, { who: 'А', mark: 0, goods: 'Т', text: '' }] }),
  'Відгуки Розетки, грудень 2026\n\nА: 3\n3–5 зірок: 1\n1–2 зірки: 1\nБез зірок: 1\n• Фен, 1★ (товар): не гріє');
assert.deepEqual([1, 2, 5, 11, 12, 21, 293].map((n) => plural(n, 'а', 'б', 'в')), ['а', 'б', 'в', 'в', 'в', 'а', 'б']);
console.log('OK — відгуки для зарплати: доступ, поділ, статуси, зарахування один раз, скасування');
