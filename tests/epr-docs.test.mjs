// Епіцентр: PDF замовлення → замовлення з товарами й точкою → запит у «Фінансові питання» → рахунок і накладна
// бухгалтера звіряються й прикріплюються; PDF у групі → пропозиція створити; друк за номером LP-CRM.
import assert from 'node:assert/strict';
import { openDb } from '../src/core/db-node.js';
import { migrate } from '../src/migrate.js';
import { createApp } from '../src/app.js';
import { parseEpcOrder, pdfText } from '../src/integrations/pdftext.js';
import { miniPdf, basDoc } from './helpers/mini-pdf.mjs';

const db = openDb(':memory:');
await migrate(db);
const FIN = '-700';
await db.batch([
  ...[['tg_token', '1:x'], ['tg_bot', 'ecobot'], ['tg_secret', 'sec'], ['tg_hook_v', '2'], ['b2b_fin_chat', FIN], ['lpcrm_key', 'k']].map(([k, v]) => [`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [k, v]]),
  ...[[559, 'Осушувач EvoAir NovaDry 16 (NOVADRY16IV) [31452]', '31452', 'NOVADRY16IV', 'novadry16iv'], [567, 'Осушувач EvoAir HUMIX 560 (HUMIX560) [31582]', '31582', 'HUMIX560', 'humix560'], [600, 'Вентилятор Zefir (ZF700) [31999]', '31999', 'ZF700', 'zf700']]
    .map(([id, name, code, sku, skun]) => [`INSERT INTO crm_products (product_id, name, code, sku, skun, price, active) VALUES (?, ?, ?, ?, ?, 1000, 1)`, [id, name, code, sku, skun]]),
]);
const files = new Map();
const calls = [];
let msgId = 5000;
let tgDown = false;
const CODE = '1761400000000999';
const crm = { order_id: CODE, id: '120000', products: [], ttn: '20451234567890', status: '1', bayer_name: 'Тестова Олена' };
const fetchFn = async (url, opts = {}) => {
  url = String(url);
  if (url.startsWith('https://api.telegram.org/file/')) return new Response(files.get(decodeURIComponent(url.split('/').pop())));
  if (url.startsWith('https://api.telegram.org/')) {
    if (tgDown) return new Response(JSON.stringify({ ok: false, description: 'down' }), { status: 500 });
    const method = url.split('/').pop();
    const body = opts.body instanceof FormData ? Object.fromEntries(opts.body) : JSON.parse(opts.body || '{}');
    calls.push([method, body]);
    if (method === 'getFile') return new Response(JSON.stringify({ ok: true, result: { file_path: encodeURIComponent(body.file_id) } }));
    if (method === 'getChatMember') return new Response(JSON.stringify({ ok: true, result: { status: body.user_id === 900 ? 'administrator' : 'member' } }));
    return new Response(JSON.stringify({ ok: true, result: { message_id: ++msgId } }));
  }
  if (/getStatuses/.test(url)) return new Response(JSON.stringify({ status: 'ok', data: { 1: { name: 'Прийнято' } } }));
  return new Response(JSON.stringify({ status: 'ok', data: /getOrdersByID/.test(url) ? [crm] : [] }));
};
const mk = () => createApp({ db, fetchFn });
const J = { 'Content-Type': 'application/json' };
const setup = await mk().request('/api/auth/setup', { method: 'POST', headers: J, body: JSON.stringify({ login: 'owner', password: 'secret123' }) });
const H = { ...J, Cookie: setup.headers.get('set-cookie').split(';')[0] };
const call = (method, path, body, h = H) => mk().request(path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
const req = async (...a) => { const r = await call(...a); const j = await r.json(); if (r.status >= 400) throw Object.assign(new Error(j.error), { status: r.status }); return j; };
const hook = (upd) => mk().request('/api/tg/hook', { method: 'POST', headers: { ...J, 'x-telegram-bot-api-secret-token': 'sec' }, body: JSON.stringify(upd) });
let docMsg = 100;
const post = async (bytes, id, { replyTo = null, replyText = '' } = {}) => {
  files.set(id, bytes);
  const message_id = ++docMsg;
  await hook({ message: { message_id, chat: { id: Number(FIN), type: 'supergroup' }, from: { id: 55, first_name: 'Інна' }, document: { file_id: id, file_name: `${id}.pdf`, mime_type: 'application/pdf', file_size: bytes.length },
    ...(replyTo ? { reply_to_message: { message_id: replyTo, from: { is_bot: true, username: 'ecobot' }, text: replyText } } : {}) } });
  return message_id;
};
const press = (data, from = 900) => hook({ callback_query: { id: 'cq', from: { id: from }, data, message: { message_id: 1, chat: { id: Number(FIN) } } } });
const last = (method) => calls.filter(([m]) => m === method).at(-1)?.[1];
const btns = (m) => m.reply_markup.inline_keyboard.flat();
const b64 = (b) => Buffer.from(b).toString('base64');
const fm = (n) => n.toFixed(2).replace('.', ',');

const LINES = [
  { barcode: '0634474731452', name: ['Осушувач повітря', 'EvoAir NovaDry 16', 'novadry16iv'], net: 6317.62, price: 7581.15, qty: 1 },
  { barcode: '0634474731582', name: ['Осушувач повітря', 'EvoAir HUMIX 560'], net: 2478.46, price: 2974.15, qty: 2 },
];
const orderPdf = ({ num, gln = '9860000000003', lines = LINES, total }) => {
  const sum = total ?? lines.reduce((t, l) => t + l.price * l.qty, 0);
  return miniPdf(['Всього', 'Кількість позицій', String(lines.length), 'Сумма з ПДВ', sum.toFixed(3), 'Замовлення №', num, 'від: 21.12.2026', 'Дата поставки: 24.12.2026',
    'Постачальник:', 'Покупець:', 'Місце доставки:', '9860000000001', '9860000000002', gln, 'ТОВАРИСТВО З ОБМЕЖЕНОЮ', 'ВІДПОВІДАЛЬНІСТЮ «ТЕСТ-ДИСТРИБ’ЮШН»', 'Епіцентр Online', 'Епі.Тестове', '№', 'Штрихкод', 'Сума з', 'ПДВ',
    ...lines.flatMap((l, i) => [String(i + 1), l.barcode, ...l.name, `00503146${i}`, `3013132${i}`, `${fm(l.net)}0`, fm(l.price), '20%', String(l.qty), 'шт.', fm(l.net * l.qty), fm(l.price * l.qty)]), '1']);
};
const EPC = 'ТОВАРИСТВО З ОБМЕЖЕНОЮ ВІДПОВІДАЛЬНІСТЮ «ЕПІЦЕНТР К»';
const items = LINES.map((l) => ({ name: l.name.join(' '), qty: l.qty, price: l.price }));
const bas = (kind, number, x = {}) => miniPdf(basDoc({ kind, number, date: '21 грудня 2026', buyer: EPC, items, ...x }));

// ---------- читання PDF
const parsed = parseEpcOrder(await pdfText(orderPdf({ num: '29040000001' }), { tight: true }));
assert.deepEqual([parsed.num, parsed.num_date, parsed.delivery_date, parsed.gln, parsed.total, parsed.lines.length], ['29040000001', '2026-12-21', '2026-12-24', '9860000000003', 13529.45, 2]);
assert.deepEqual([parsed.lines[1].barcode, parsed.lines[1].qty, parsed.lines[1].price], ['0634474731582', 2, 2974.15]);
assert.equal(parseEpcOrder(await pdfText(bas('invoice', '1'))), null, 'рахунок — не замовлення');

// ---------- портал: завантаження, підбір, запит
const acc = await req('POST', '/api/epr/accounts', { name: 'Тест-Дистриб’юшн', points: [{ name: 'Тестове', gln: '9860000000003', type: 'warehouse', city: { ref: 'c1', name: 'Вінниця' }, wh: { ref: 'w1', name: 'Відділення №1' } }] }).catch((e) => e);
assert.ok(acc.id, `договір: ${acc.message || ''}`);
const pdf = { name: 'ORDERS.pdf', data: b64(orderPdf({ num: '29040000001' })) };
const r = await req('POST', '/api/epr/pdf', pdf);
assert.equal(r.point?.name, 'Тестове');
assert.deepEqual(r.lines.map((l) => [l.product?.id, l.how]), [['559', 'barcode'], ['567', 'barcode']]);
assert.ok(r.sum_ok && r.count_ok && !r.dup);
assert.equal((await call('POST', '/api/epr/pdf', { name: 'x.pdf', data: b64(Buffer.from('hello')) })).status, 400);
assert.equal((await call('POST', '/api/epr/pdf', { name: 'x.pdf', data: b64(bas('invoice', '1')) })).status, 400);
const body = (x, p, extra = {}) => ({ account_id: acc.id, num: x.num, num_date: x.num_date, delivery_date: x.delivery_date, gln: x.gln, point_id: x.point?.id, pdf: p, request: true,
  products: x.lines.map((l) => ({ product_id: l.product.id, name: l.product.name, sku: l.product.sku, qty: l.qty, price: l.price, barcode: l.barcode })), ...extra });
const o = await req('POST', '/api/epr/orders', body(r, pdf));
assert.equal(o.warning, '');
assert.deepEqual([o.total, o.delivery_date, o.point_id], [13529.45, '2026-12-24', r.point.id]);
const ask = last('sendDocument');
assert.equal(String(ask.chat_id), FIN);
assert.match(ask.caption, /Сформуйте рахунок і накладну[\s\S]*29040000001[\s\S]*NovaDry[\s\S]*13\s529,45/);
const { fin_msg: finMsg } = await db.get(`SELECT fin_msg FROM epr_orders WHERE id = ?`, [o.id]);
assert.ok(finMsg);
assert.equal((await call('POST', '/api/epr/orders', body(r, pdf))).status, 409, 'номер без повторів');
assert.equal((await call('POST', `/api/epr/orders/${o.id}/fin-request`)).status, 409, 'нагадування — не частіше ніж раз на 5 хв');
await db.run(`UPDATE epr_orders SET fin_at = '2026-12-21T00:00:00.000Z' WHERE id = ?`, [o.id]);
await req('POST', `/api/epr/orders/${o.id}/fin-request`);
assert.match(last('sendMessage').text, /Нагадування[\s\S]*рахунок і накладна/);

// ---------- відповіді бухгалтера
const say = ask.caption;
let m = await post(bas('invoice', '77'), 'inv77', { replyTo: finMsg, replyText: say });
assert.deepEqual([last('setMessageReaction').message_id, last('setMessageReaction').reaction[0].emoji], [m, '👌']);
// чужий покупець і сума — питає, звичайний учасник не підтвердить
await post(bas('waybill', '88', { buyer: 'ТОВ «ІНША ФІРМА»', items: [items[0]] }), 'bad', { replyTo: finMsg, replyText: say });
const warn = last('sendMessage');
assert.match(warn.text, /покупець[\s\S]*сума[\s\S]*немає в документі/);
await press(btns(warn)[0].callback_data, 55);
assert.equal(last('answerCallbackQuery').text, 'Лише для адміністраторів.');
await press(btns(warn).at(-1).callback_data);
const kinds = async (id) => (await db.all(`SELECT kind, number FROM epr_files WHERE order_id = ? ORDER BY kind`, [id])).map((x) => `${x.kind}:${x.number}`);
assert.deepEqual(await kinds(o.id), ['invoice:77', 'order:29040000001']);
// відповідь на нагадування (інше повідомлення, але з номером замовлення)
await post(bas('waybill', '88'), 'way88', { replyTo: 9999, replyText: '⏰ Нагадування: Епіцентр № 29040000001, …' });
assert.deepEqual(await kinds(o.id), ['invoice:77', 'order:29040000001', 'waybill:88']);
assert.match(last('sendMessage').text, /рахунок № 77 і накладну № 88 додано/);
assert.equal((await call('POST', `/api/epr/orders/${o.id}/fin-request`)).status, 400, 'усе вже є');

// ---------- друк за номером LP-CRM
await db.run(`UPDATE epr_orders SET ttn = '20451234567890', crm_id = '120000' WHERE id = ?`, [o.id]);
const today = new Date().toISOString().slice(0, 10);
await db.batch([
  [`INSERT INTO orders_index (code, datetime, ttn) VALUES (?, ?, '20451234567890')`, [CODE, `${today} 12:00:00`]],
  [`INSERT INTO order_keys (k, code, day) VALUES ('120000', ?, ?)`, [CODE, today]],
]);
const inv = await req('GET', '/api/invoice/120000');
assert.deepEqual(inv.epr.files.map((f) => `${f.kind}:${f.number}`), ['invoice:77', 'waybill:88']);
assert.equal((await db.get(`SELECT COUNT(*) AS n FROM versions`)).n, 0, 'накладна ФОП не формується');
const f = inv.epr.files[1];
const file = await call('GET', `/api/epr/files/${f.id}`);
assert.equal(file.headers.get('content-type'), 'application/pdf');
assert.deepEqual(new Uint8Array(await file.arrayBuffer()), files.get('way88'));
await req('POST', `/api/epr/files/${f.id}/printed`);
const log = await db.get(`SELECT * FROM order_log WHERE act = 'print' ORDER BY id DESC LIMIT 1`);
assert.match(log.text, /надруковано накладну № 88/);
assert.equal((await mk().request(`/api/epr/files/${f.id}`)).status, 401);

// ---------- PDF замовлення кинули в групу
m = await post(orderPdf({ num: '29040000002' }), 'ord2');
let offer = last('sendMessage');
assert.match(offer.text, /Нове замовлення Епіцентру № 29040000002[\s\S]*Тестове[\s\S]*знайдено 2 з 2/);
await press(btns(offer)[0].callback_data, 55);
assert.equal(await db.get(`SELECT id FROM epr_orders WHERE num = '29040000002'`) ?? null, null, 'не адміністратор не створює');
await press(btns(offer)[0].callback_data);
await press(btns(offer)[0].callback_data); // друге натискання — без повтору
const o2 = await db.get(`SELECT * FROM epr_orders WHERE num = '29040000002'`);
assert.ok(o2.fin_msg && o2.total === 13529.45);
assert.match(last('editMessageText').text, /Сформуйте рахунок і накладну/);
assert.deepEqual(await kinds(o2.id), ['order:29040000002']);
// документ без відповіді: точний збіг — питає, до якого замовлення
await post(bas('invoice', '79'), 'inv79');
offer = last('sendMessage');
assert.match(offer.text, /Рахунок № <b>79<\/b>[\s\S]*Прикріпити/);
await press(btns(offer)[0].callback_data);
assert.deepEqual(await kinds(o2.id), ['invoice:79', 'order:29040000002']);
// той самий номер рахунку вдруге в іншому замовленні — розбіжність
m = await post(orderPdf({ num: '29040000001' }), 'dup');
assert.match(last('sendMessage').text, /уже є на порталі/);

// ---------- незнайомий товар і точка: лише портал, вибір запам'ятовується
const odd = [{ barcode: '4820000000017', name: ['Щось невідоме'], net: 100, price: 120, qty: 3 }];
await post(orderPdf({ num: '29040000003', gln: '9860000000099', lines: odd }), 'ord3');
offer = last('sendMessage');
assert.match(offer.text, /точки з GLN[\s\S]*не знайдено товарів: 1/);
const link = btns(offer).find((b) => b.url).url;
assert.ok(!btns(offer).some((b) => /Створити/.test(b.text)));
const tg = await req('GET', `/api/epr/tg/${link.split('/').pop()}`);
assert.equal(tg.lines[0].product, null);
tg.lines[0].product = { id: '600', name: 'Вентилятор Zefir', sku: 'ZF700' };
const b3 = body(tg, tg.pdf, { tg_id: tg.tg_id });
b3.products[0].remember = true;
const o3 = await req('POST', '/api/epr/orders', b3);
assert.ok(o3.fin_at && o3.warning === '');
assert.deepEqual((await req('POST', '/api/epr/pdf', { name: 'a.pdf', data: b64(orderPdf({ num: '29040000004', lines: odd })) })).lines.map((l) => [l.product.id, l.how]), [['600', 'saved']]);
// код збігся, а модель інша — просить перевірити
assert.equal((await req('POST', '/api/epr/pdf', { name: 'a.pdf', data: b64(orderPdf({ num: '29040000004', lines: [{ ...odd[0], barcode: '0634474731999', name: ['Осушувач AB123'] }] })) })).lines[0].how, 'check');

// ---------- вручну на порталі, скан, скасування, Telegram недоступний
await assert.rejects(req('POST', `/api/epr/orders/${o3.id}/files`, { kind: 'invoice', name: 'w.pdf', data: b64(bas('waybill', '5')) }), /накладна/);
const up = await req('POST', `/api/epr/orders/${o3.id}/files`, { kind: 'invoice', name: 'i.pdf', data: b64(bas('invoice', '90')) });
assert.ok(up.problems.some((x) => /сума/.test(x)) && !up.problems.join().includes('<'));
await post(miniPdf(['скан']), 'scan', { replyTo: o3.id && (await db.get(`SELECT fin_msg FROM epr_orders WHERE id = ?`, [o3.id])).fin_msg, replyText: '' });
offer = last('sendMessage');
await press(btns(offer).find((b) => /накладна/.test(b.text)).callback_data);
assert.deepEqual(await kinds(o3.id), ['invoice:90', 'order:29040000003', 'waybill:']);
await req('POST', `/api/epr/orders/${o3.id}/cancel`);
assert.match(last('sendMessage').text, /скасовано/);
tgDown = true;
const p5 = { name: 'a.pdf', data: b64(orderPdf({ num: '29040000005' })) };
const o5 = await req('POST', '/api/epr/orders', body(await req('POST', '/api/epr/pdf', p5), p5));
assert.match(o5.warning, /Фінансові питання/);
assert.equal(o5.fin_at, '');
console.log('OK — Епіцентр: PDF замовлення, запит бухгалтеру, рахунок і накладна з Telegram, друк за номером LP-CRM');
