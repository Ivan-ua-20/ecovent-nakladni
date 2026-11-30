// B2B: акт звірки взаєморозрахунків. Постачальник (наша юрособа) і дата накладної — з PDF BAS (сайт), вручну — у формі;
// дебет — накладна за її датою (поки її немає — рахунок), замовлення клієнта «без закупівлі» з рахунком — теж документ;
// фільтри: юрособа партнера, наша юрособа, «не вказана»; PDF документів періоду — для .zip; рахунки й накладні не видаляються
// через 30 днів (маркування — так); акт партнеру в Telegram (особисто і в групу).
import assert from 'node:assert/strict';
import { openDb } from '../src/core/db-node.js';
import { migrate } from '../src/migrate.js';
import { createApp } from '../src/app.js';
import { miniPdf, basDoc } from './helpers/mini-pdf.mjs';

const db = openDb(':memory:');
await migrate(db);
await db.batch([
  ...[['tg_token', '1:x'], ['tg_bot', 'ecobot'], ['tg_secret', 'sec'], ['tg_hook_v', '2']].map(([k, v]) => [`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [k, v]]),
  [`INSERT INTO an_brands (id, name, keywords, sort) VALUES (901, 'TestBrand', 'testbrand', 98)`, []],
  [`INSERT INTO b2b_catalog (product_id, name, article, rrp, brand_id) VALUES (11, 'Осушувач 20', 'D-20', 1000, 901)`, []],
]);
const tgDocs = [];
const fetchFn = async (url, opts = {}) => {
  if (url.startsWith('https://api.telegram.org/')) {
    if (/sendDocument/.test(url) && opts.body?.get) tgDocs.push({ chat: opts.body.get('chat_id'), caption: opts.body.get('caption'), name: opts.body.get('document')?.name });
    return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }));
  }
  return new Response(JSON.stringify({ status: 'ok', data: [] }));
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
const upload = (id, kind, bytes, name) => mk().request(`/api/b2b/orders/${id}/files?kind=${kind}`, { method: 'POST', headers: { Cookie: H.Cookie, 'Content-Type': 'application/pdf', 'X-File-Name': encodeURIComponent(name) }, body: bytes });

const pa = await req('POST', '/api/b2b/partners', { name: 'ventbazar' });
await req('POST', `/api/b2b/partners/${pa.id}/users`, { login: 'pa', password: 'pass1234' });
await req('PUT', `/api/b2b/partners/${pa.id}/margins`, [{ brand_id: 901, margin: 10 }]);
const A = await login('pa', 'pass1234');
await req('POST', '/api/b2b/p/entities', { name: 'ФОП Сакаль С.', code: '3012345678' }, A);
await req('POST', '/api/b2b/p/entities', { name: 'ТОВ «Вентбазар»', code: '41234567', kind: 'tov' }, A);
const [eA, eB] = (await req('GET', '/api/b2b/p/entities', null, A)).sort((x, y) => x.id - y.id);

// s1 — ФОП: рахунок + накладна PDF (ТОВ «ЕКОВЕНТ-…», ЄДРПОУ 44556677, від 3 листопада) → оплачено вручну
const s1 = await req('POST', '/api/b2b/p/orders', { entity_id: eA.id, items: [{ product_id: 11, qty: 2 }] }, A);
const t1 = (await req('GET', `/api/b2b/orders/${s1.id}`)).order.total;
await req('PUT', `/api/b2b/orders/${s1.id}`, { invoice_no: 'СФ-1', invoice_date: '2026-11-01', waybill_no: '' });
let up = await upload(s1.id, 'waybill', miniPdf(basDoc({ kind: 'waybill', number: '412', date: '3 листопада 2026', buyer: 'ФОП Сакаль С.', items: [{ name: 'Осушувач 20', qty: 2, price: t1 / 2 }], sellerCode: '44556677' })), 'Накладна 412.pdf');
assert.equal(up.status, 200, await up.text());
await req('PUT', `/api/b2b/orders/${s1.id}`, { waybill_no: '412' });
let o1 = (await req('GET', `/api/b2b/orders/${s1.id}`)).order;
assert.deepEqual([o1.seller, o1.seller_code, o1.waybill_date], ['ТОВАРИСТВО З ОБМЕЖЕНОЮ ВІДПОВІДАЛЬНІСТЮ «ЕКОВЕНТ-ДИСТРИБ’ЮШН»', '44556677', '2026-11-03'], 'постачальник і дата накладної — з PDF');
await req('POST', `/api/b2b/orders/${s1.id}/status`, { status: 'paid', note: 'готівкою' });
await db.run(`UPDATE b2b_orders SET paid_at = '2026-11-05T10:00:00Z' WHERE id = ?`, [s1.id]);

// s2 — ТОВ партнера: лише рахунок; постачальника вписано вручну (ФОП Ековенту)
const s2 = await req('POST', '/api/b2b/p/orders', { entity_id: eB.id, items: [{ product_id: 11, qty: 1 }] }, A);
const t2 = (await req('GET', `/api/b2b/orders/${s2.id}`)).order.total;
assert.match(await errOf(() => req('PUT', `/api/b2b/orders/${s2.id}`, { seller_code: '123' })), /8 цифр/);
await req('PUT', `/api/b2b/orders/${s2.id}`, { invoice_no: 'СФ-2', invoice_date: '2026-11-20', seller: 'ФОП Іваненко І.І.', seller_code: '2900112233' });
// замовлення клієнта «без закупівлі» з власним рахунком (ФОП партнера), постачальника не вказано
const k = await db.run(`INSERT INTO b2b_orders (partner_id, kind, status, entity_id, entity, total, invoice_no, invoice_date, created_at, client_name) VALUES (?, 'client', 'crm', ?, 'ФОП Сакаль С.', 700, 'К-7', '2026-11-25', '2026-11-25T09:00:00Z', 'Клієнт')`, [pa.id, eA.id]);

// ---------- усі документи ----------
const url = (q = '') => `/api/b2b/partners/${pa.id}/statement?from=2026-11-01&to=2026-11-30${q}`;
let st = await req('GET', url());
assert.deepEqual(st.rows.map((r) => [r.date, r.kind, r.debit || 0, r.credit || 0]),
  [['2026-11-03', 'waybill', t1, 0], ['2026-11-05', 'manual', 0, t1], ['2026-11-20', 'invoice', t2, 0], ['2026-11-25', 'invoice', 700, 0]], 'дебет — накладна за її датою; рахунок, поки накладної немає');
assert.match(st.rows[0].doc, /Видаткова накладна № 412/);
assert.match(st.rows[2].doc, /накладної ще немає/);
assert.equal(st.rows[0].seller, 'ТОВ «ЕКОВЕНТ-ДИСТРИБ’ЮШН»', 'назва скорочена');
assert.deepEqual([st.opening, st.debit, st.credit, st.closing], [0, t1 + t2 + 700, t1, t2 + 700]);
assert.deepEqual(st.sellers.map((x) => [x.key, x.code]).sort(), [['2900112233', '2900112233'], ['44556677', '44556677'], ['none', '']].sort());
assert.deepEqual(st.entities.map((e) => e.id).sort((x, y) => x - y), [eA.id, eB.id].sort((x, y) => x - y), 'юрособи партнера для вибору');
assert.equal(st.seller, null, 'кілька наших юросіб — не обрано');
assert.deepEqual(st.files.map((f) => [f.order_id, f.kind]), [[s1.id, 'waybill']], 'PDF документів періоду');

// ---------- фільтри ----------
st = await req('GET', url(`&entity=${eA.id}`));
assert.deepEqual(st.rows.map((r) => r.order_id), [s1.id, s1.id, k.lastId], 'юрособа партнера: ФОП — s1 і замовлення клієнта');
assert.deepEqual([st.entity.name, st.entity.code], ['ФОП Сакаль С.', '3012345678']);
st = await req('GET', url(`&entity=${eA.id}&seller=44556677`));
assert.deepEqual([st.rows.length, st.closing, st.seller.name, st.seller.code], [2, 0, 'ТОВ «ЕКОВЕНТ-ДИСТРИБ’ЮШН»', '44556677'], 'пара юросіб — розрахунки закрито');
st = await req('GET', url('&seller=none'));
assert.deepEqual(st.rows.map((r) => r.order_id), [k.lastId], '«не вказана»');
st = await req('GET', `/api/b2b/partners/${pa.id}/statement?from=2026-11-10&to=2026-11-30&entity=${eA.id}`);
assert.deepEqual([st.opening, st.rows.length], [0, 1], 'сальдо на початок — з попередніх документів (s1 закрито)');
// партнер бачить своє, з тими ж фільтрами
const ps = await req('GET', `/api/b2b/p/statement?from=2026-11-01&to=2026-11-30&entity=${eB.id}`, null, A);
assert.deepEqual([ps.rows.length, ps.closing, ps.files.length], [1, t2, 0]);
assert.equal((await mk().request(`/api/b2b/p/files/${st.files[0]?.id || (await req('GET', url())).files[0].id}`, { headers: { Cookie: A.Cookie } })).status, 200, 'партнер завантажує свій PDF');

// ---------- архів: рахунки й накладні не видаляються через 30 днів, маркування — так ----------
up = await upload(s1.id, 'label', miniPdf(['x']), 'Маркування.pdf');
await db.run(`UPDATE b2b_files SET created_at = '2020-01-01T00:00:00Z'`);
await db.run(`DELETE FROM settings WHERE key = 'cleanup_at'`);
await req('GET', '/api/b2b/p/orders', null, A);
assert.deepEqual((await db.all(`SELECT kind FROM b2b_files ORDER BY id`)).map((f) => f.kind), ['waybill'], 'накладна лишилась, маркування видалено');

// ---------- акт партнеру в Telegram ----------
const send = (headers = H) => mk().request(`/api/b2b/partners/${pa.id}/act-send`, { method: 'POST', headers: { Cookie: headers.Cookie, 'x-file-name': encodeURIComponent('Акт звірки.docx'), 'x-caption': encodeURIComponent('Акт звірки 01.11–30.11') }, body: new Uint8Array([80, 75, 3, 4, 1, 2]) });
let r = await send();
assert.equal(r.status, 400, 'ніхто не підключив Telegram');
assert.match((await r.json()).error, /Telegram/);
await db.run(`UPDATE users SET tg_chat_id = '200' WHERE login = 'pa'`);
await db.run(`UPDATE b2b_partners SET tg_group = '-100500' WHERE id = ?`, [pa.id]);
r = await send();
assert.equal(r.status, 200, await r.text());
assert.deepEqual(tgDocs.map((x) => x.chat).sort(), ['-100500', '200'], 'особисто і в групу');
assert.ok(tgDocs.every((x) => x.name === 'Акт звірки.docx' && /Акт звірки 01\.11–30\.11/.test(x.caption)));
assert.equal((await send(A)).status, 403, 'партнер — ні');
console.log('OK — B2B: акт звірки (постачальник з PDF, накладні, фільтри юросіб, архів PDF, Telegram)');
