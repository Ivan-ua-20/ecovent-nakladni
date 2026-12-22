// Модуль «Рітейл → Епіцентр»: відправки на склади Епіцентру (ТОВ «ЕПІЦЕНТР К»).
// Порядок, як просив власник:
//  1) менеджер завантажує PDF замовлення (або вписує номер і дату) — точка й товари підбираються самі, бухгалтеру
//     йде запит на рахунок і накладну (docs.js); номер — без повторів;
//  2) одразу створює ТТН Нової пошти за шаблоном договору (відправник, забір з адреси складу, отримувач-юрособа й склад
//     Епіцентру з контактною особою, платить відправник безготівкою, опис «Замовлення № … від …») — через модуль npttn;
//  3) ПІБ і телефон покупця для LP-CRM беруться з ТТН (контактна особа отримувача);
//  4) товари й ціни — з каталогу LP-CRM;
//  5) «Передати в LP-CRM» (addNewOrder: ТТН — у полі адреси доставки, номер Епіцентру — у коментарі).
// Для складу: у «Накладних» таке замовлення позначене «обов'язково роздрукуйте експрес-накладну НП (A4)» (orderInfo нижче).
import { fail, need, nowIso, loadSettings } from '../../core/common.js';
import { can } from '../../core/auth.js';
import { logAudit } from '../../core/requisites.js';
import { mountEprDocs, pdfOf } from './docs.js';
import { addNewOrder, getOrdersBatch, phpSerialize, phpUrlencode } from '../../integrations/lpcrm.js';

const s = (v, n = 200) => String(v ?? '').trim().slice(0, n);
const num = (v) => { const x = Number(String(v ?? '').replace(/\s/g, '').replace(',', '.')); return Number.isFinite(x) ? Math.round(x * 100) / 100 : 0; };
const parse = (v, d) => { try { return v ? JSON.parse(v) : d; } catch { return d; } };
const newCode = () => `${Math.round(Date.now() / 100)}${String(Math.floor(10000 + Math.random() * 90000))}`;
const uaDate = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(d || '') ? d.split('-').reverse().join('.') : d || '');
const ref = (o) => (o && typeof o === 'object' && s(o.ref, 40) ? { ref: s(o.ref, 40), name: s(o.name, 300) } : null);
// Опис відправлення з шаблону договору: «Замовлення № {номер} від {дата}» (дата — як у Епіцентрі: 2026-12-18).
export const descOf = (tpl, o) => s(String(tpl || 'Замовлення № {номер} від {дата}').replace(/\{номер\}/g, o.num).replace(/\{дата\}/g, o.num_date || ''), 100);

// Отримувач ТТН рітейлу — завжди Епіцентр (вимога власника): код і назва не залежать від форми й налаштувань.
export const EPC = { edrpou: '32490244', orgName: 'ТОВ «ЕПІЦЕНТР К»' };
const NAME_RE = /^[А-ЩЬЮЯҐЄІЇа-щьюяґєії'’ʼ-]{2,40}$/u;
const phoneNorm = (v) => { const d = String(v ?? '').replace(/\D/g, ''); return (d.length === 10 && d[0] === '0' ? `38${d}` : d).slice(0, 12); };
const newId = () => `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

// Точка (склад) Епіцентру: куди везти й кому. name — необов'язкова позначка, адреса показується завжди.
export function pointOf(p) {
  const x = p && typeof p === 'object' ? p : {};
  const type = ['doors', 'warehouse'].includes(x.type) ? x.type : 'doors';
  return {
    id: s(x.id, 30) || newId(), gln: String(x.gln ?? '').replace(/\D/g, '').slice(0, 14), upd: x.upd?.at ? { at: s(x.upd.at, 30), who: s(x.upd.who, 80) } : null,
    name: s(x.name, 80), type, city: ref(x.city), street: type === 'doors' ? ref(x.street) : null, house: s(x.house, 20), flat: s(x.flat, 20),
    warehouse: type === 'warehouse' ? ref(x.warehouse) : null,
    last: s(x.last, 40), first: s(x.first, 40), middle: s(x.middle, 40), phone: phoneNorm(x.phone),
  };
}
// Точки договору з бази (старі записи без id отримують номер за порядком).
const pointsOf = (a) => parse(a?.points, []).map((p, i) => ({ ...pointOf({ ...p, id: p.id || `p${i}` }) }));
const pointAddr = (p) => [p.city?.name, p.type === 'warehouse' ? p.warehouse?.name : [p.street?.name, p.house, p.flat && `оф. ${p.flat}`].filter(Boolean).join(' ')].filter(Boolean).join(', ');
const pointWho = (p) => [p.last, p.first, p.middle].filter(Boolean).join(' ');
// Що змінилося в точці — для історії: «телефон: … → …».
export function pointDiff(a, b) {
  return [['ПІБ', pointWho], ['телефон', (p) => p.phone], ['адреса', pointAddr], ['позначка', (p) => p.name], ['GLN', (p) => p.gln]]
    .map(([t, f]) => [t, f(a), f(b)]).filter(([, x, y]) => x !== y).map(([t, x, y]) => `${t}: ${x || '—'} → ${y || '—'}`);
}
function checkPoint(p) {
  if (!p.city) throw fail(400, 'Оберіть населений пункт точки зі списку Нової пошти.');
  if (p.type === 'doors' && !p.street) throw fail(400, 'Оберіть вулицю точки зі списку Нової пошти.');
  if (p.type === 'doors' && !p.house) throw fail(400, 'Вкажіть будинок точки.');
  if (p.type === 'warehouse' && !p.warehouse) throw fail(400, 'Оберіть відділення точки зі списку Нової пошти.');
  if (!NAME_RE.test(p.last) || !NAME_RE.test(p.first) || (p.middle && !NAME_RE.test(p.middle))) throw fail(400, 'Прізвище, ім’я й по батькові — українськими літерами.');
  if (!/^380\d{9}$/.test(p.phone)) throw fail(400, 'Телефон точки: 0XXXXXXXXX.');
  return p;
}
function tplOf(t) {
  const x = t && typeof t === 'object' ? t : {};
  const sn = x.sender || {};
  return {
    sender: { contact: s(sn.contact, 40), from: sn.from === 'warehouse' ? 'warehouse' : 'doors', city: ref(sn.city), warehouse: ref(sn.warehouse), address: ref(sn.address) },
    payer: ['Sender', 'Recipient', 'ThirdPerson'].includes(x.payer) ? x.payer : 'Sender', method: x.method === 'Cash' ? 'Cash' : 'NonCash',
    ...EPC, desc: s(x.desc, 100) || 'Замовлення № {номер} від {дата}',
  };
}
const pubAcc = (a) => ({
  id: a.id, name: a.name, np_account: a.np_account, tpl: tplOf(parse(a.tpl, {})), points: pointsOf(a), crm_office: a.crm_office, crm_site: a.crm_site,
  crm_delivery: a.crm_delivery, crm_field1: a.crm_field1, require_doc: !!a.require_doc, active: !!a.active,
});
const pubOrder = (o, a) => ({
  id: o.id, account_id: o.account_id, account: a?.name || '', num: o.num, num_date: o.num_date, status: o.status, ttn: o.ttn, ttn_id: o.ttn_id, ttn_at: o.ttn_at,
  place: o.place, customer: o.customer, phone: o.phone, declared: o.declared, products: parse(o.products, []), total: o.total, crm_id: o.crm_id, crm_at: o.crm_at,
  doc_printed_at: o.doc_printed_at, mark_printed_at: o.mark_printed_at, log: parse(o.log, []), user: o.user_name, created_at: o.created_at,
  require_doc: a ? !!a.require_doc : true, np_account: a?.np_account || null,
  delivery_date: o.delivery_date || '', gln: o.gln || '', point_id: o.point_id || '', fin_at: o.fin_at || '', docs: o.docs ? String(o.docs).split(',') : [],
});

export function mountEpr(app, { db, fetchFn, services = {}, onCleanup }) {
  const who = (c) => s(c.get('user')?.name || c.get('user')?.login, 80);
  const accOf = async (id) => {
    const a = await db.get(`SELECT * FROM epr_accounts WHERE id = ?`, [Number(id)]);
    if (!a) throw fail(404, 'Договір Епіцентру не знайдено.');
    return a;
  };
  const orderOf = async (id) => {
    const o = await db.get(`SELECT * FROM epr_orders WHERE id = ?`, [Number(id)]);
    if (!o) throw fail(404, 'Замовлення Епіцентру не знайдено.');
    return o;
  };
  // Подія: у коротку історію замовлення і в «Історію обробки» порталу.
  async function note(c, o, act, text, more = {}) {
    const log = [...parse(o.log, []), { at: nowIso(), who: who(c), text }].slice(-60);
    await db.run(`UPDATE epr_orders SET log = ?, updated_at = ? WHERE id = ?`, [JSON.stringify(log), nowIso(), o.id]);
    await services.activity?.log(c, { area: 'rzs', act, text, otype: 'epr', ref: `EPC-${o.num}`, refId: o.id, crm: more.crm ?? o.crm_id, ttn: more.ttn ?? o.ttn, party: `Епіцентр · ${o.customer || o.num}`, total: o.total || o.declared });
  }

  // ================================================================ договори Епіцентру (налаштування)
  app.get('/api/epr/accounts', async (c) => {
    need(c, 'retail.view');
    return c.json((await db.all(`SELECT * FROM epr_accounts ORDER BY active DESC, name`)).map(pubAcc));
  });
  async function saveAcc(c, cur) {
    need(c, 'api');
    const b = await c.req.json().catch(() => ({}));
    const f = {
      name: s(b.name ?? cur?.name, 100), np_account: Number(b.np_account ?? cur?.np_account) || null,
      tpl: JSON.stringify(tplOf(b.tpl ?? parse(cur?.tpl, {}))),
      points: JSON.stringify((Array.isArray(b.points) ? b.points : pointsOf(cur)).slice(0, 200).map(pointOf).filter((p) => p.city)),
      crm_office: String(b.crm_office ?? cur?.crm_office ?? '').replace(/\D/g, '').slice(0, 10), crm_site: s(b.crm_site ?? cur?.crm_site, 100),
      crm_delivery: s(b.crm_delivery ?? cur?.crm_delivery, 40), crm_field1: s(b.crm_field1 ?? cur?.crm_field1, 120),
      require_doc: (b.require_doc ?? (cur ? !!cur.require_doc : true)) ? 1 : 0, active: (b.active ?? (cur ? !!cur.active : true)) ? 1 : 0,
    };
    if (!f.name) throw fail(400, 'Вкажіть назву договору.');
    if (cur) {
      await db.run(`UPDATE epr_accounts SET name = ?, np_account = ?, tpl = ?, points = ?, crm_office = ?, crm_site = ?, crm_delivery = ?, crm_field1 = ?, require_doc = ?, active = ? WHERE id = ?`,
        [f.name, f.np_account, f.tpl, f.points, f.crm_office, f.crm_site, f.crm_delivery, f.crm_field1, f.require_doc, f.active, cur.id]);
      return cur.id;
    }
    const r = await db.run(`INSERT INTO epr_accounts (name, np_account, tpl, points, crm_office, crm_site, crm_delivery, crm_field1, require_doc, active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [f.name, f.np_account, f.tpl, f.points, f.crm_office, f.crm_site, f.crm_delivery, f.crm_field1, f.require_doc, f.active, nowIso()]);
    return r.lastId;
  }
  app.post('/api/epr/accounts', async (c) => c.json(pubAcc(await accOf(await saveAcc(c, null)))));
  app.put('/api/epr/accounts/:id', async (c) => c.json(pubAcc(await accOf(await saveAcc(c, await accOf(c.req.param('id')))))));

  // ---------- точки Епіцентру (адресна книга): змінює той, хто створює ТТН; зміна діє для всіх ----------
  const needPoints = (c) => { need(c, 'retail.edit'); need(c, 'np.ttn.create'); };
  // Змінити список точок договору: fn(список) → новий список. Якщо його тим часом змінив хтось інший — повторюємо на свіжих даних.
  async function editPoints(accId, fn) {
    for (let i = 0; i < 4; i++) {
      const a = await accOf(accId);
      const next = fn(pointsOf(a));
      const r = await db.run(`UPDATE epr_accounts SET points = ? WHERE id = ? AND points = ?`, [JSON.stringify(next), a.id, a.points]);
      if (r.changes) return;
    }
    throw fail(409, 'Список точок щойно змінив хтось інший — спробуйте ще раз.');
  }
  const stamp = (c) => ({ at: nowIso(), who: who(c) });
  // Зберегти точку: pid — змінити наявну, без pid — додати. Повертає { point, diff, added }.
  async function savePoint(c, accId, pid, data) {
    let out;
    await editPoints(accId, (list) => {
      if (!pid) {
        if (list.length >= 200) throw fail(400, 'Не більше 200 точок в одному договорі.');
        const point = checkPoint(pointOf({ ...data, id: '', upd: stamp(c) }));
        if (list.some((x) => pointAddr(x) === pointAddr(point))) throw fail(409, `Точка з цією адресою вже є: ${pointAddr(point)}.`);
        out = { point, diff: [], added: true };
        return [...list, point];
      }
      const cur = list.find((x) => x.id === pid);
      if (!cur) throw fail(404, 'Точку Епіцентру не знайдено — можливо, її прибрали.');
      const point = checkPoint(pointOf({ ...cur, ...data, id: cur.id, upd: stamp(c) }));
      const diff = pointDiff(cur, point);
      out = { point: diff.length ? point : cur, diff, added: false };
      return diff.length ? list.map((x) => (x.id === pid ? point : x)) : list;
    });
    if (out.added) await logPoint(c, accId, `додано точку: ${pointWho(out.point)}, ${out.point.phone}`, out.point);
    else if (out.diff.length) await logPoint(c, accId, out.diff.join('; '), out.point);
    return out;
  }
  // Журнал змін точок — у спільному журналі порталу (audit_log).
  const logPoint = (c, accId, action, p) => logAudit(db, { user: c.get('user'), kind: 'epr_point', refId: String(accId), action: s(action, 600), changes: [{ field: 'Точка', from: '', to: pointAddr(p) }] });
  app.get('/api/epr/accounts/:id{[0-9]+}/points-log', async (c) => {
    need(c, 'retail.view');
    const rows = await db.all(`SELECT at, user_name, action, changes FROM audit_log WHERE kind = 'epr_point' AND ref_id = ? ORDER BY id DESC LIMIT 50`, [c.req.param('id')]);
    return c.json({ rows: rows.map((x) => ({ at: x.at, who: x.user_name, text: x.action, addr: parse(x.changes, [])[0]?.to || '' })) });
  });
  app.post('/api/epr/accounts/:id{[0-9]+}/points', async (c) => {
    needPoints(c);
    const r = await savePoint(c, c.req.param('id'), '', await c.req.json().catch(() => ({})));
    return c.json(r.point);
  });
  app.put('/api/epr/accounts/:id{[0-9]+}/points/:pid', async (c) => {
    needPoints(c);
    const r = await savePoint(c, c.req.param('id'), c.req.param('pid'), await c.req.json().catch(() => ({})));
    return c.json(r.point);
  });
  app.delete('/api/epr/accounts/:id{[0-9]+}/points/:pid', async (c) => {
    needPoints(c);
    const pid = c.req.param('pid');
    let gone = null;
    await editPoints(c.req.param('id'), (list) => { gone = list.find((x) => x.id === pid); if (!gone) throw fail(404, 'Точку вже прибрали.'); return list.filter((x) => x.id !== pid); });
    await logPoint(c, c.req.param('id'), `прибрано точку: ${pointWho(gone)}, ${gone.phone}`, gone);
    return c.json({ ok: true });
  });

  // ================================================================ замовлення
  const FILTERS = {
    nottn: `o.ttn = ''`, noprod: `o.products = '[]'`, nodocs: `o.fin_at != '' AND (SELECT COUNT(DISTINCT f.kind) FROM epr_files f WHERE f.order_id = o.id AND f.kind != 'order') < 2`, nocrm: `o.crm_id = '' AND o.products != '[]'`,
    noprint: `o.ttn != '' AND o.doc_printed_at = '' AND a.require_doc = 1`,
  };
  app.get('/api/epr/orders', async (c) => {
    need(c, 'retail.view');
    const f = c.req.query('f');
    const q = s(c.req.query('q'), 60).replace(/\s/g, '');
    const w = [c.req.query('cancelled') === '1' ? `o.status = 'cancelled'` : `o.status != 'cancelled'`];
    const p = [];
    if (FILTERS[f]) w.push(FILTERS[f]);
    if (q) { w.push(`(o.num LIKE ? OR o.ttn LIKE ? OR o.phone LIKE ? OR o.customer LIKE ? OR o.crm_id = ?)`); p.push(`%${q}%`, `%${q}%`, `%${q.replace(/\D/g, '') || q}%`, `%${q}%`, q); }
    const rows = await db.all(`SELECT o.*, a.name AS acc_name, a.require_doc AS acc_doc, a.np_account AS acc_np, (SELECT GROUP_CONCAT(DISTINCT f.kind) FROM epr_files f WHERE f.order_id = o.id) AS docs FROM epr_orders o LEFT JOIN epr_accounts a ON a.id = o.account_id WHERE ${w.join(' AND ')} ORDER BY o.created_at DESC LIMIT 300`, p);
    const counts = await db.get(`SELECT COUNT(*) AS all_n, ${Object.entries(FILTERS).map(([k, x]) => `SUM(CASE WHEN ${x} THEN 1 ELSE 0 END) AS ${k}`).join(', ')}
      FROM epr_orders o LEFT JOIN epr_accounts a ON a.id = o.account_id WHERE o.status != 'cancelled' AND o.created_at >= ?`, [new Date(Date.now() - 60 * 86400000).toISOString()]);
    return c.json({ rows: rows.map((o) => pubOrder(o, { name: o.acc_name, require_doc: o.acc_doc ?? 1, np_account: o.acc_np })), counts });
  });
  app.get('/api/epr/orders/:id{[0-9]+}', async (c) => {
    need(c, 'retail.view');
    const o = await orderOf(c.req.param('id'));
    const a = await db.get(`SELECT * FROM epr_accounts WHERE id = ?`, [o.account_id]);
    return c.json({ ...pubOrder(o, a), files: await docs.filesOf(o.id), acc: a ? pubAcc(a) : null, ttn_row: o.ttn_id ? await services.npttn?.byId?.(o.ttn_id).then((r) => (r ? { id: r.id, service: r.service, cost: r.cost, estimated: r.estimated, send_date: r.send_date, account_id: r.account_id, seats: r.seats, weight: r.weight, recipient: r.recipient, deleted_at: r.deleted_at } : null)) : null });
  });
  // Рядки товарів з форми чи PDF: товар LP-CRM, кількість, ціна; barcode — штрихкод Епіцентру (якщо замовлення з PDF).
  function productsOf(raw) {
    const list = (Array.isArray(raw) ? raw : []).slice(0, 50).map((p) => ({
      product_id: String(p?.product_id ?? '').replace(/\D/g, '').slice(0, 12), name: s(p?.name, 200), sku: s(p?.sku, 60),
      qty: Math.max(0, Math.round(num(p?.qty))), price: num(p?.price), ...(/^\d{8,14}$/.test(String(p?.barcode || '')) ? { barcode: String(p.barcode) } : {}),
    }));
    const bad = list.findIndex((p) => !p.product_id || !(p.qty > 0) || !(p.price > 0));
    if (bad >= 0) throw fail(400, `Рядок ${bad + 1}: оберіть товар LP-CRM, кількість і ціну.`);
    return { list, total: Math.round(list.reduce((t, p) => t + p.qty * p.price, 0) * 100) / 100 };
  }
  const itemsText = (list, total) => `товари: ${list.map((p) => `${p.name || `ID ${p.product_id}`} × ${p.qty} по ${p.price}`).join('; ')} — разом ${total} грн`;
  async function createOrder(c, b, how = '') {
    const a = await accOf(b.account_id);
    if (!a.active) throw fail(400, 'Цей договір Епіцентру вимкнено.');
    const n = s(b.num, 40).replace(/\s/g, '');
    if (!/^[0-9A-Za-zА-Яа-я-]{4,40}$/u.test(n)) throw fail(400, 'Вкажіть номер замовлення Епіцентру (цифри, без пробілів).');
    const d = /^\d{4}-\d{2}-\d{2}$/.test(String(b.num_date || '')) ? String(b.num_date) : '';
    if (!d) throw fail(400, 'Вкажіть дату замовлення Епіцентру.');
    const dup = await db.get(`SELECT id, status FROM epr_orders WHERE num = ?`, [n]);
    if (dup) throw Object.assign(fail(409, `Замовлення Епіцентру № ${n} уже додано${dup.status === 'cancelled' ? ' (скасоване)' : ''}.`), { extra: { id: dup.id } });
    const { list, total } = productsOf(b.products);
    const day = /^\d{4}-\d{2}-\d{2}$/.test(String(b.delivery_date || '')) ? String(b.delivery_date) : '';
    const pt = pointsOf(a).find((p) => p.id === s(b.point_id, 30));
    const r = await db.run(`INSERT INTO epr_orders (account_id, num, num_date, delivery_date, gln, point_id, products, total, user_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(num) DO NOTHING`,
      [a.id, n, d, day, String(b.gln ?? '').replace(/\D/g, '').slice(0, 14), pt?.id || '', JSON.stringify(list), total, who(c), nowIso(), nowIso()]);
    if (!r.changes) throw fail(409, `Замовлення Епіцентру № ${n} уже додано.`);
    await note(c, await db.get(`SELECT * FROM epr_orders WHERE num = ?`, [n]), 'create', `додано замовлення Епіцентру № ${n} від ${uaDate(d)}${how}${list.length ? `; ${itemsText(list, total)}` : ''}`);
    // Товар, який портал не впізнав, а менеджер обрав, — запам'ятовуємо за штрихкодом.
    const learn = (Array.isArray(b.products) ? b.products : []).slice(0, 50).filter((p) => p?.remember && /^\d{8,14}$/.test(String(p.barcode || '')));
    if (learn.length) await db.batch(learn.map((p) => [`INSERT INTO epr_barcodes (barcode, product_id, user_name, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(barcode) DO UPDATE SET product_id = excluded.product_id, user_name = excluded.user_name, updated_at = excluded.updated_at`, [String(p.barcode), Number(String(p.product_id).replace(/\D/g, '')), who(c), nowIso()]]));
    return db.get(`SELECT * FROM epr_orders WHERE num = ?`, [n]);
  }
  const docs = mountEprDocs(app, { db, services, onCleanup, orderOf, note, createOrder, pointsOf, epc: EPC });
  // pdf — файл замовлення, request — одразу запит у «Фінансові питання», tg_id — PDF узято з групи (посилання бота).
  app.post('/api/epr/orders', async (c) => {
    need(c, 'retail.edit');
    const b = await c.req.json().catch(() => ({}));
    const pdf = b.pdf ? pdfOf(b.pdf) : null;
    const o = await createOrder(c, b, pdf ? ' з PDF' : '');
    // Замовлення вже є: збій файлу чи Telegram його не скасовує, лише попереджаємо.
    let warning = '';
    try {
      if (pdf) await docs.store(c, o, 'order', pdf, { number: o.num, date: o.num_date, total: o.total });
      if (!(b.tg_id && await docs.fromTg(c, b.tg_id, o, !!b.request)) && b.request) await docs.request(c, o.id);
    } catch (e) { warning = e.message; }
    const o2 = await orderOf(o.id);
    return c.json({ ...pubOrder(o2, await accOf(o2.account_id)), warning });
  });
  app.post('/api/epr/orders/:id{[0-9]+}/cancel', async (c) => {
    need(c, 'retail.edit');
    const o = await orderOf(c.req.param('id'));
    if (o.crm_id) throw fail(400, 'Замовлення вже в LP-CRM — скасовуйте там.');
    if (o.ttn) throw fail(400, 'Спершу видаліть ТТН (кнопка «Видалити ТТН»), потім скасовуйте замовлення.');
    await db.run(`UPDATE epr_orders SET status = 'cancelled', updated_at = ? WHERE id = ?`, [nowIso(), o.id]);
    await note(c, o, 'cancel', 'замовлення скасовано');
    await docs.cancelled(o);
    return c.json({ ok: true });
  });

  // ---------- крок 2: ТТН (форма — як у розділі «Нова пошта», дані з шаблону договору) ----------
  app.post('/api/epr/orders/:id{[0-9]+}/ttn', async (c) => {
    need(c, 'retail.edit');
    need(c, 'np.ttn.create');
    const o = await orderOf(c.req.param('id'));
    if (o.status === 'cancelled') throw fail(400, 'Замовлення скасоване.');
    if (o.ttn) throw fail(400, `У замовленні вже є ТТН ${o.ttn}.`);
    if (!services.npttn?.create) throw fail(400, 'Модуль створення ТТН не підключено.');
    const body = await c.req.json().catch(() => ({}));
    // Отримувач — завжди Епіцентр, хоч би що прийшло з форми.
    const recipient = { ...(body.recipient || {}), kind: 'org', ...EPC };
    const r = await services.npttn.create(c, { ...body, recipient, order_ref: o.num, remember: false }, { source: 'epr', sourceId: String(o.id), log: false });
    const info = r.recipient_info;
    await db.run(`UPDATE epr_orders SET ttn = ?, ttn_id = ?, ttn_at = ?, place = ?, customer = ?, phone = ?, declared = ?, updated_at = ? WHERE id = ?`,
      [r.ttn, r.id, nowIso(), s(`${r.recipient} · ${r.place}`, 300), s(info.contact, 120), info.phone, r.declared, nowIso(), o.id]);
    const o2 = await orderOf(o.id);
    await note(c, o2, 'ttn', `створено ТТН ${r.ttn} (Нова пошта, ${r.recipient}, ${r.place})`, { ttn: r.ttn });
    // Виправлене у формі зберігаємо в точку (save_point). ТТН уже створена, тож збій тут її не скасовує — лише попереджаємо.
    let point = null;
    if (body.save_point && ['doors', 'warehouse'].includes(body.to?.type)) {
      try {
        const { last, first, middle, phone } = recipient;
        const { type, city, street, house, flat, warehouse } = body.to;
        const sp = await savePoint(c, o.account_id, s(body.point_id, 30), { last, first, middle, phone, type, city, street, house, flat, warehouse });
        point = { saved: sp.added || sp.diff.length > 0, added: sp.added };
        if (point.saved) await note(c, await orderOf(o.id), 'edit', sp.added ? `додано точку Епіцентру: ${pointAddr(sp.point)}` : `оновлено точку Епіцентру — ${sp.diff.join('; ')}`);
      } catch (e) { point = { saved: false, error: e.message }; }
    }
    return c.json({ ok: true, ttn: r.ttn, id: r.id, cost: r.cost, estimated: r.estimated, service: r.service, account: r.account_id, point });
  });
  app.delete('/api/epr/orders/:id{[0-9]+}/ttn', async (c) => {
    need(c, 'retail.edit');
    need(c, 'np.ttn.create');
    const o = await orderOf(c.req.param('id'));
    if (!o.ttn) throw fail(400, 'У замовленні немає ТТН.');
    if (o.crm_id) throw fail(400, 'Замовлення вже в LP-CRM — ТТН видаляйте в кабінеті Нової пошти.');
    if (o.ttn_id) await services.npttn.remove(c, o.ttn_id, { log: false });
    await db.run(`UPDATE epr_orders SET ttn = '', ttn_id = NULL, ttn_at = '', place = '', customer = '', phone = '', doc_printed_at = '', mark_printed_at = '', updated_at = ? WHERE id = ?`, [nowIso(), o.id]);
    await note(c, o, 'ttn', `видалено ТТН ${o.ttn}`, { ttn: o.ttn });
    return c.json({ ok: true });
  });

  // ---------- крок 4: товари й ціни (товари LP-CRM) ----------
  app.put('/api/epr/orders/:id{[0-9]+}/products', async (c) => {
    need(c, 'retail.edit');
    const o = await orderOf(c.req.param('id'));
    if (o.crm_id) throw fail(400, 'Замовлення вже в LP-CRM — товари змінюйте там.');
    const b = await c.req.json().catch(() => ({}));
    const { list, total } = productsOf(b.products);
    if (!list.length) throw fail(400, 'Додайте хоча б один товар.');
    await db.run(`UPDATE epr_orders SET products = ?, total = ?, updated_at = ? WHERE id = ?`, [JSON.stringify(list), total, nowIso(), o.id]);
    await note(c, { ...o, total }, 'edit', itemsText(list, total));
    return c.json({ ok: true, total });
  });

  // Пошук товару LP-CRM (довідник модуля «Каталог») — для менеджерів Рітейлу без доступу до маркетплейсів.
  app.get('/api/epr/products', async (c) => {
    need(c, 'retail.view');
    return c.json({ products: await (services.catalog?.search?.(c.req.query('q'), 20) ?? []) });
  });

  // ---------- крок 5: передати в LP-CRM ----------
  function senderOf(c, site) {
    const host = site || new URL(c.req.url).host;
    return phpUrlencode(phpSerialize({ HTTP_HOST: host, SERVER_NAME: host, REQUEST_URI: '/epicentr', HTTP_REFERER: `https://${host}/epicentr`,
      REMOTE_ADDR: c.req.header('cf-connecting-ip') || '127.0.0.1', HTTP_USER_AGENT: 'Ecovent Retail', REQUEST_SCHEME: 'https', HTTPS: 'on' }));
  }
  app.post('/api/epr/orders/:id{[0-9]+}/crm', async (c) => {
    need(c, 'retail.edit');
    const o = await orderOf(c.req.param('id'));
    if (o.crm_id || o.crm_code) throw fail(400, `Уже в LP-CRM${o.crm_id ? `: № ${o.crm_id}` : ''}.`);
    if (o.status === 'cancelled') throw fail(400, 'Замовлення скасоване.');
    if (!o.ttn) throw fail(400, 'Спершу створіть ТТН — з неї беруться ПІБ і телефон покупця.');
    const products = parse(o.products, []);
    if (!products.length) throw fail(400, 'Спершу додайте товари й ціни.');
    const a = await accOf(o.account_id);
    if (!a.crm_office) throw fail(400, 'Власник ще не вказав ID відділу LP-CRM у «Рітейл → Епіцентр: налаштування».');
    const st = await loadSettings(db);
    if (!st.lpcrm_subdomain || !st.lpcrm_key) throw fail(400, 'Не налаштовано LP-CRM у «Налаштуваннях».');
    const code = newCode();
    const claim = await db.run(`UPDATE epr_orders SET crm_code = ? WHERE id = ? AND crm_code = '' AND crm_id = ''`, [code, o.id]);
    if (!claim.changes) throw fail(409, 'Замовлення вже передається в LP-CRM.');
    const comment = [`Епіцентр ${o.num} від ${uaDate(o.num_date)} · ${a.name}`, `ТТН: ${o.ttn}`].join('\n');
    let res;
    try {
      res = await addNewOrder(fetchFn, { subdomain: st.lpcrm_subdomain, key: st.lpcrm_in_key || st.lpcrm_key }, {
        code, office: a.crm_office, bayer_name: o.customer, phone: o.phone, comment, delivery: a.crm_delivery || '', delivery_adress: o.ttn,
        sender: senderOf(c, a.crm_site), site: a.crm_site || new URL(c.req.url).host, additional_1: a.crm_field1 || '',
        products: products.map((p) => ({ product_id: p.product_id, price: p.price, count: p.qty })),
      });
    } catch (e) {
      await db.run(`UPDATE epr_orders SET crm_code = '' WHERE id = ?`, [o.id]);
      if (e.pending) throw e;
      throw fail(502, e.message);
    }
    if (!res.ok) {
      await db.run(`UPDATE epr_orders SET crm_code = '' WHERE id = ?`, [o.id]);
      throw fail(400, `LP-CRM не прийняла замовлення: ${res.error}`);
    }
    let crmId = res.crmId || '';
    if (!crmId) {
      const found = await getOrdersBatch(fetchFn, { subdomain: st.lpcrm_subdomain, key: st.lpcrm_key }, [code]).catch(() => []);
      crmId = String(found.find((x) => String(x.order_id) === code)?.id || '');
    }
    await db.run(`UPDATE epr_orders SET crm_id = ?, crm_at = ?, updated_at = ? WHERE id = ?`, [crmId, nowIso(), nowIso(), o.id]);
    await note(c, { ...o, crm_id: crmId }, 'crm', `передано в LP-CRM${crmId ? `: № ${crmId}` : ''}`, { crm: crmId });
    return c.json({ ok: true, crm_id: crmId, code });
  });

  // ---------- друк: позначка, що експрес-накладну / маркування надруковано ----------
  app.post('/api/epr/orders/:id{[0-9]+}/printed', async (c) => {
    need(c, 'docs.view');
    const o = await orderOf(c.req.param('id'));
    const kind = c.req.query('kind') === 'mark' ? 'mark' : 'doc';
    await db.run(`UPDATE epr_orders SET ${kind === 'doc' ? 'doc_printed_at' : 'mark_printed_at'} = ?, updated_at = ? WHERE id = ?`, [nowIso(), nowIso(), o.id]);
    return c.json({ ok: true });
  });

  // Для «Накладних»: замовлення LP-CRM (або ТТН) — це Рітейл Епіцентру? Тоді складу обов'язково друкувати експрес-накладну.
  async function orderInfo({ ids = [], ttn = '' } = {}) {
    const list = [...new Set(ids.map((x) => String(x ?? '').trim()).filter((x) => /^\d+$/.test(x)))];
    let o = null;
    if (list.length) o = await db.get(`SELECT * FROM epr_orders WHERE status != 'cancelled' AND ((crm_id != '' AND crm_id IN (SELECT value FROM json_each(?))) OR (crm_code != '' AND crm_code IN (SELECT value FROM json_each(?)))) ORDER BY created_at DESC LIMIT 1`, [JSON.stringify(list), JSON.stringify(list)]);
    const t = String(ttn || '').replace(/\D/g, '');
    if (!o && t.length >= 10) o = await db.get(`SELECT * FROM epr_orders WHERE status != 'cancelled' AND ttn = ? ORDER BY created_at DESC LIMIT 1`, [t]);
    if (!o) return null;
    const a = await db.get(`SELECT name, require_doc, np_account FROM epr_accounts WHERE id = ?`, [o.account_id]);
    return { id: o.id, num: o.num, num_date: o.num_date, ttn: o.ttn, account: a?.name || '', require_doc: a ? !!a.require_doc : true, np_account: a?.np_account || null, doc_printed_at: o.doc_printed_at, mark_printed_at: o.mark_printed_at, place: o.place, crm_id: o.crm_id, total: o.total, products: parse(o.products, []), fin_at: o.fin_at || '',
      files: (await docs.filesOf(o.id)).filter((f) => f.kind !== 'order') };
  }
  // Для головної сторінки: що в Епіцентрі чекає дій.
  async function attention(u) {
    if (u && !can(u, 'retail.view')) return [];
    const since = new Date(Date.now() - 45 * 86400000).toISOString();
    const r = await db.get(`SELECT SUM(ttn = '') AS nottn, SUM(ttn != '' AND crm_id = '') AS nocrm FROM epr_orders WHERE status != 'cancelled' AND created_at >= ?`, [since]);
    return [
      { key: 'epr_nottn', level: 'warn', count: r?.nottn || 0, label: 'Епіцентр: замовлення без ТТН', link: '#/eprorders' },
      { key: 'epr_nocrm', level: 'info', count: r?.nocrm || 0, label: 'Епіцентр: ще не передано в LP-CRM', link: '#/eprorders' },
    ].filter((x) => x.count > 0);
  }
  return { orderInfo, attention, tgFile: docs.tgFile, tgCallback: docs.tgCallback };
}
