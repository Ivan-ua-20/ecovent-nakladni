// Маркетплейси → Розетка і «Сайт iHunt» ↔ LP-CRM (як у «Ритейлі»). mp = 'rozetka' (типово) або 'site':
// • прив'язка до замовлення LP-CRM — сама за ТТН (однозначний збіг) і пропозиції за телефоном, або вручну за номером;
// • «Створити в LP-CRM» — для замовлень у статусі Розетки «Обробляється менеджером» (26): нове замовлення в LP-CRM
//   (статус «Нові») з покупцем, телефоном, товарами й цінами Розетки, доставкою та оплатою в коментарі;
// • статус замовлення в LP-CRM для прив'язаних (фоном, раз на 10 хв).
// Сайт iHunt: ТТН у замовленнях немає, тож сама прив'язка — за телефоном і номером у коментарі або за телефоном, сумою й датою
//   (лише єдиний збіг); створювати можна будь-яке не скасоване замовлення (менеджери часто вносять і після «Виконано»).
// Товар Розетки → товар LP-CRM: довідник mp_items і правила прив'язки — в items.js (лише однозначний збіг, інакше порожньо).
import { fail, need, nowIso, loadSettings } from '../../core/common.js';
import { shopAllowed, accessOf } from '../../core/auth.js';
import { addNewOrder, getOrdersBatch, getStatuses } from '../../integrations/lpcrm.js';
import { ttnOf, normalizeAnOrder } from '../analytics/index.js';
import { createCrmIndex } from './crmindex.js';

const newCode = () => `${Math.round(Date.now() / 100)}${String(Math.floor(10000 + Math.random() * 90000))}`;
const normTtn = (v) => String(v ?? '').replace(/\s/g, '').toUpperCase();
const phone9 = (v) => String(v ?? '').replace(/\D/g, '').slice(-9);
const J = (a) => JSON.stringify(a);
const CHECK_MS = 10 * 60e3;
export const CRM_FROM_STATUS = '26'; // «Обробляється менеджером»
export const MP_OFFICE = '5'; // відділ LP-CRM «Маркетплейси» — для всіх замовлень з вкладки «Маркетплейси»
// Вид оплати LP-CRM (довідник «Способи оплати» в LP-CRM):
//   14 RozetkaPay — оплата на Розетці (картка, Apple / Google Pay, оплата частинами, кредит);
//   15 Післяплата Rozetka — оплата при отриманні, ROZETKA Delivery (і «Rozetka Delivery + Meest»);
//   16 Післяплата NovaPay — оплата при отриманні, Нова пошта; 17 — Укрпошта; 18 — Meest;
//   1 Оплачено — безготівковий розрахунок на рахунок продавця, коли менеджер підтвердив оплату у вікні передачі;
//   2 Передоплата — безготівковий, оплату ще не підтверджено.
export const PAY_NAMES = { 1: 'Оплачено', 2: 'Передоплата', 14: 'RozetkaPay', 15: 'Післяплата Rozetka', 16: 'Післяплата NovaPay', 17: 'Післяплата Укрпошта', 18: 'Післяплата Meest' };
const COD_RE = /отриман|післяплат|наложен|готівк|cash/i;
const NOCASH_RE = /безготівк|на рахунок|no_cash|рахунок продавця/i;
const fmtAt = (s) => { const v = String(s || ''); return v.length >= 16 ? `${v.slice(8, 10)}.${v.slice(5, 7)}.${v.slice(0, 4)} ${v.slice(11, 19)}` : v; };
const money = (n) => `${(Math.round((Number(n) || 0) * 100) / 100).toLocaleString('uk-UA').replace(/ /g, ' ')} грн`;
// Служба доставки замовлення маркетплейсу → ключ: rd ROZETKA Delivery, np Нова пошта, ukr Укрпошта, me Meest.
// «Rozetka Delivery + Meest» і «Партнерські відділення» — це ROZETKA Delivery (гроші збирає Розетка).
export const DELIVERY_NAMES = { np: 'Нова пошта', rd: 'ROZETKA Delivery', ukr: 'Укрпошта', me: 'Meest' };
export function deliveryKey(delivery) {
  const s = String(delivery || '');
  if (/rozetka|розетк/i.test(s)) return 'rd';
  if (/нов[аі]\s*(пошт|почт)|nova\s*po/i.test(s)) return 'np';
  if (/укр\s*(пошт|почт)|ukr\s*po/i.test(s)) return 'ukr';
  if (/meest|міст|мист/i.test(s)) return 'me';
  return '';
}
const COD_BY = { rd: ['15', 'ROZETKA Delivery'], np: ['16', 'NovaPay (Нова пошта)'], ukr: ['17', 'Укрпошта'], me: ['18', 'Meest'] };
// Сайт iHunt: види оплати, які менеджер може обрати у вікні перевірки (номери — з LP-CRM).
export const SITE_PAY_NAMES = { 1: 'Оплачено', 2: 'Передоплата', 6: 'Оплата на картку', 7: 'Передоплата на картку', 30: 'LiqPay', 26: 'Оплата частинами', 34: 'monobank', 32: 'ПриватБанк',
  4: 'Післяплата', 16: 'Післяплата NovaPay', 17: 'Післяплата Укрпошта', 18: 'Післяплата Meest', 9: 'Оплата готівкою' };
const PICKUP_RE = /самовив/i;
export function sitePayment(o, { accountPaid = false, by = '' } = {}) {
  const how = String(o.pay_type || '').trim() || 'спосіб не вказано';
  const sum = money(o.total);
  if (o.pay_kind === 'cod' || (!o.pay_kind && COD_RE.test(how))) {
    if (PICKUP_RE.test(o.delivery)) return { payment: '9', cod: true, account: false, text: `Оплата при отриманні (самовивіз), ${sum}` };
    const k = deliveryKey(o.delivery);
    const [payment, via] = COD_BY[k === 'rd' || !k ? 'np' : k];
    return { payment, cod: true, account: false, text: `Післяплата (наложка) ${sum} — оплата при отриманні, ${via}` };
  }
  // гроші на рахунку (Opendatabot) або сайт сам отримав підтвердження оплати карткою / частинами
  if (o.bank_state === 'ok') return { payment: '1', cod: false, account: false, text: `Оплачено (${how}), ${sum} — гроші надійшли на рахунок: ${money(o.bank_sum)}` };
  if (o.paid && o.pay_kind === 'online') return { payment: '1', cod: false, account: false, text: `Оплачено на сайті (${how}), ${sum}` };
  if (accountPaid) return { payment: '1', cod: false, account: true, text: `Оплачено (${how}), ${sum} — оплату підтвердив(ла) ${by || 'менеджер'}` };
  return { payment: '2', cod: false, account: true, text: `${how}, ${sum} — оплату ще не підтверджено` };
}
const payOf = (o, opts) => (o.mp === 'site' ? sitePayment(o, opts) : crmPayment(o, opts));
// Адреса сайту для поля «Сайт» у LP-CRM — з посилання на замовлення.
const siteHost = (o) => { try { return new URL(o.url).host.replace(/^www\./, ''); } catch { return ''; } };
// Вид оплати й текст для коментаря. info — дані оплати з Розетки (спосіб, коли оплачено), якщо вдалося отримати;
// accountPaid — менеджер підтвердив, що клієнт оплатив на рахунок (лише для безготівкового).
export function crmPayment(o, { info = null, accountPaid = false, by = '' } = {}) {
  const type = String(o.pay_type || '').trim();
  const code = String(info?.code || '');
  const method = String(info?.method || '').trim();
  const status = String(info?.status || o.pay_status || '').trim();
  const paid = Boolean(o.paid) || /^оплачен/i.test(status);
  const how = [type, method && method !== type ? method : ''].filter(Boolean).join(', ') || 'спосіб не вказано';
  if (code === 'no_cash' || (!code && NOCASH_RE.test(type))) {
    return accountPaid
      ? { payment: '1', cod: false, account: true, text: `Безготівковий розрахунок на рахунок продавця (${how}), ${money(o.total)} — оплату підтвердив(ла) ${by || 'менеджер'}` }
      : { payment: '2', cod: false, account: true, text: `Безготівковий розрахунок на рахунок продавця (${how}), ${money(o.total)} — оплату ще не підтверджено` };
  }
  if (!paid && (code === 'cash' || (!code && COD_RE.test(type)))) {
    const [payment, via] = COD_BY[deliveryKey(o.delivery)] || COD_BY.rd;
    return { payment, cod: true, account: false, text: `Післяплата (наложка) ${money(o.total)} — оплата при отриманні, ${via}. Спосіб на Розетці: ${how}${status ? `, ${status}` : ''}` };
  }
  const when = paid && info?.paid_at ? ` ${fmtAt(info.paid_at)}` : '';
  return { payment: '14', cod: false, account: false,
    text: `${paid ? `Оплачено на Розетці${when}` : 'Оплата на Розетці, ще не оплачено'} (RozetkaPay): ${how}, ${money(o.total)}, статус оплати: ${status || (paid ? 'Оплачено' : 'немає')}` };
}
// Оплата з «сирого» замовлення Розетки (expand=payment): тип, назва способу, статус і коли змінився статус оплати.
export function payInfoOf(raw) {
  const p = raw?.payment;
  if (!p || typeof p !== 'object') return null;
  const st = p.payment_status || null;
  return { code: String(p.payment_type || ''), method: String(p.payment_method_name || '').trim().slice(0, 120), status: String(st?.title || '').trim().slice(0, 80),
    paid_at: st?.name === 'paid' || /^оплачен/i.test(String(st?.title || '')) ? String(st?.created_at || '').slice(0, 19) : '' };
}

// Коментар до замовлення LP-CRM: номер і магазин, дата й точний час, повна інформація про оплату, доставка, отримувач, коментар покупця.
export function crmComment(o, shop = '', pay = payOf(o)) {
  return [o.mp === 'site' ? `Сайт ${shop || 'iHunt'}, замовлення ${o.number}` : `Rozetka ${o.number}${shop ? ` · ${shop}` : ''}`, `Замовлення від ${fmtAt(o.created_at)}`, `Оплата: ${pay.text}`,
    o.delivery ? `Доставка: ${o.delivery}` : '', o.recipient && o.recipient !== o.customer ? `Отримувач: ${o.recipient}${o.recipient_phone ? ` ${o.recipient_phone}` : ''}` : '',
    o.comment ? `Коментар покупця: ${o.comment}` : ''].filter(Boolean).join('\n');
}
// Вікна перед передачею в LP-CRM («Маркетплейси → Налаштування»): check — перевірка всіх даних, newItem — підтвердження нового товару.
export const FLOW_DEFAULT = { check: true, newItem: true };
export const DELIVERY_DEFAULT = { np: '1', rd: '', ukr: '', me: '' };
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
// Рядки товарів LP-CRM для одного товару маркетплейсу: склад на 1 шт × кількість; основний отримує решту ціни.
export function partsToLines(parts, qty, price) {
  const q = Math.max(1, Number(qty) || 1);
  const [head, ...extra] = parts;
  if (!head) return [];
  const rest = extra.reduce((a, p) => a + (Number(p.price) || 0) * (Number(p.qty) || 1), 0);
  const headPrice = r2((Number(price) - rest) / (Number(head.qty) || 1));
  return [{ product_id: head.product_id, count: r2((Number(head.qty) || 1) * q), price: headPrice },
    ...extra.map((p) => ({ product_id: p.product_id, count: r2((Number(p.qty) || 1) * q), price: r2(p.price) }))];
}

export function mountMarketCrm(app, { ev = () => ({}), db, fetchFn, services = {}, onCron = () => {}, onCleanup = () => {}, orderOf, items, shopsOf = async () => ({}), payInfo = async () => null }) {
  const flowOf = async () => {
    try { return { ...FLOW_DEFAULT, ...JSON.parse((await db.get(`SELECT value FROM settings WHERE key = 'mp_crm_flow'`))?.value || '{}') }; } catch { return { ...FLOW_DEFAULT }; }
  };
  const MPS = ['rozetka', 'site'];
  const mpOf = (v) => (v === 'site' ? 'site' : 'rozetka');
  const mpName = (mp) => (mp === 'site' ? 'сайту iHunt' : 'Розетки');
  // ключ налаштувань магазину: Розетка — ID кабінету (як було), сайт — «site:ID»
  const cfgKey = (o) => (o.mp === 'site' ? `site:${o.account_id}` : String(o.account_id));
  const cfgOf = (all, o, shop) => { const x = all[cfgKey(o)] || {}; return o.mp === 'site' ? { ...x, site: x.site || siteHost(o), field1: x.field1 || shop } : x; };
  const shopName = async (mp, acc) => String(((await shopsOf())[mp] || []).find((a) => String(a.id) === String(acc))?.name || '');
  const userName = (u) => String(u?.name || u?.login || '').slice(0, 80);
  const creds = async () => {
    const s = await loadSettings(db);
    return s.lpcrm_subdomain && s.lpcrm_key ? { subdomain: s.lpcrm_subdomain, key: s.lpcrm_key, inKey: s.lpcrm_in_key || s.lpcrm_key } : null;
  };
  // Налаштування LP-CRM для кожного магазину Розетки й сайту: ID відділу, сайт, служба доставки, «Додаткове поле 1» (канал продажу).
  const shopCfgAll = async () => {
    try { return JSON.parse((await db.get(`SELECT value FROM settings WHERE key = 'mp_crm_shops'`))?.value || '{}') || {}; } catch { return {}; }
  };
  const key = (o) => `${o.account_id}:${o.id}`;
  // ID служб доставки в LP-CRM (довідник «Служби доставки» в LP-CRM): Нова пошта — 1; решту задає власник.
  const delivMap = async () => {
    try { return { ...DELIVERY_DEFAULT, ...JSON.parse((await db.get(`SELECT value FROM settings WHERE key = 'mp_crm_delivery'`))?.value || '{}') }; } catch { return { ...DELIVERY_DEFAULT }; }
  };
  // Служба доставки LP-CRM для замовлення: за службою в замовленні, інакше — з налаштувань магазину.
  const crmDelivery = (o, map, cfg = {}) => {
    const k = deliveryKey(o.delivery);
    const id = (k && map[k]) || cfg.delivery || '';
    return { key: k, name: DELIVERY_NAMES[k] || String(o.delivery || ''), id: String(id), missing: Boolean(k && !map[k] && !cfg.delivery) };
  };
  // Оплата з Розетки (спосіб, коли оплачено) — свіжим запитом; не вдалося — працюємо з тим, що є в базі.
  const freshPay = async (o) => { if (o.mp === 'site') return null; try { return await payInfo(o); } catch (e) { if (e.pending) throw e; return null; } };

  app.get('/api/mp/crm/settings', async (c) => {
    need(c, 'market.view');
    return c.json({ configured: Boolean(await creds()), shops: await shopCfgAll() });
  });
  app.get('/api/mp/crm/flow', async (c) => {
    need(c, 'market.view');
    return c.json(await flowOf());
  });
  app.put('/api/mp/crm/flow', async (c) => {
    need(c, 'api');
    const b = await c.req.json().catch(() => ({}));
    const cur = await flowOf();
    const next = { check: b.check === undefined ? cur.check : Boolean(b.check), newItem: b.newItem === undefined ? cur.newItem : Boolean(b.newItem) };
    await db.run(`INSERT INTO settings (key, value) VALUES ('mp_crm_flow', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [J(next)]);
    return c.json(next);
  });
  app.put('/api/mp/crm/settings/:account', async (c) => {
    need(c, 'api');
    const b = await c.req.json().catch(() => ({}));
    const m = /^(site:)?(\d{1,10})$/.exec(c.req.param('account'));
    const acc = m && Number(m[2]) ? `${m[1] || ''}${Number(m[2])}` : '';
    if (!acc) throw fail(400, 'Невідомий магазин.');
    const office = String(b.office ?? '').trim();
    if (office && !/^\d{1,10}$/.test(office)) throw fail(400, 'ID відділу LP-CRM — лише цифри.');
    const all = await shopCfgAll();
    all[acc] = { office, site: String(b.site ?? '').trim().slice(0, 120), delivery: String(b.delivery ?? '').trim().slice(0, 20), field1: String(b.field1 ?? '').trim().slice(0, 120) };
    await db.run(`INSERT INTO settings (key, value) VALUES ('mp_crm_shops', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [J(all)]);
    return c.json({ ok: true, shops: all });
  });
  app.get('/api/mp/crm/delivery', async (c) => {
    need(c, 'market.view');
    return c.json(await delivMap());
  });
  app.put('/api/mp/crm/delivery', async (c) => {
    need(c, 'api');
    const b = await c.req.json().catch(() => ({}));
    const next = await delivMap();
    for (const k of Object.keys(DELIVERY_NAMES)) {
      if (b[k] === undefined) continue;
      const v = String(b[k] ?? '').trim();
      if (v && !/^\d{1,10}$/.test(v)) throw fail(400, `ID служби доставки «${DELIVERY_NAMES[k]}» — лише цифри (як у LP-CRM → Налаштування → Служби доставки).`);
      next[k] = v;
    }
    await db.run(`INSERT INTO settings (key, value) VALUES ('mp_crm_delivery', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [J(next)]);
    return c.json(next);
  });

  // ---------- товари: Розетка → LP-CRM ----------
  // Зв'язок із замовленням LP-CRM вивчає товар: однозначно лише для замовлення з одним товаром (не чіпає наявні прив'язки).
  const learn = async (mp, o, crmOrder) => {
    const list = JSON.parse(o.items || '[]');
    const prods = Array.isArray(crmOrder?.products) ? crmOrder.products : Object.values(crmOrder?.products || {});
    if (list.length !== 1 || prods.length !== 1 || !list[0].id) return;
    const pid = Number(prods[0].product_id ?? prods[0].id);
    if (!pid) return;
    await items.linkMany(mp, o.account_id, [{ ...list[0], item_id: String(list[0].id), product_id: pid, source: 'learned' }], 'за замовленням LP-CRM', { onlyEmpty: true });
  };
  // Пошук товару LP-CRM для форми: словник каталогу, а також товари з аналітики й рітейлу (поки каталог не повний).
  const searchProducts = async (q, limit = 20) => {
    const words = String(q || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 2).slice(0, 6);
    if (!words.length) return [];
    const like = words.map(() => `LOWER(name) LIKE ?`).join(' AND ');
    const args = words.map((w) => `%${w}%`);
    const [k, a, b] = await Promise.all([
      services.catalog?.search(q, 60) ?? [],
      db.all(`SELECT product_id AS id, name FROM an_products WHERE ${like} LIMIT 60`, args).catch(() => []),
      db.all(`SELECT product_id AS id, name FROM rzs_products WHERE product_id IS NOT NULL AND ${like} LIMIT 60`, args).catch(() => []),
    ]);
    const seen = new Set();
    return [...k, ...a, ...b].filter((p) => p.id && !seen.has(p.id) && seen.add(p.id)).map((p) => ({ id: p.id, name: p.name, price: Number(p.price) || 0 })).slice(0, limit);
  };
  const userAllowed = (c, mp, acc) => { const u = c.get('user'); return !u || shopAllowed(u, mp, Number(acc)); };
  // Склад товарів замовлення для LP-CRM: підтверджений раніше або підказка довідника (основний товар, решта ціни).
  async function orderGoods(o) {
    const list = JSON.parse(o.items || '[]');
    const [found, rec] = await Promise.all([items.resolve(o.mp, o.account_id, list), items.recipes(o.mp, o.account_id, list.map((it) => String(it.id || '')))]);
    const out = list.map((it) => {
      const id = String(it.id || '');
      const r = rec.get(id);
      const f = found.find((x) => x.item_id === id);
      const parts = r?.parts?.length ? r.parts : f?.product_id ? [{ product_id: f.product_id, qty: 1, price: null }] : [];
      return { item_id: id, name: String(it.name || ''), article: String(it.article || ''), offer: String(it.offer || ''), photo: String(it.photo || ''),
        qty: Number(it.qty) || 1, price: Number(it.price) || 0, confirmed: Boolean(r?.confirmed && parts.length), from: r?.confirmed ? 'confirmed' : f?.from || '', parts };
    });
    const ids = out.flatMap((x) => x.parts.map((p) => p.product_id));
    const [names, cat] = await Promise.all([items.namesOf(ids), services.catalog?.byIds(ids) ?? []]);
    const priceOf = new Map(cat.map((p) => [p.id, p.price]));
    for (const x of out) for (const p of x.parts) Object.assign(p, { name: names.get(p.product_id) || '', list_price: priceOf.get(p.product_id) || 0 });
    return out;
  }
  app.get('/api/mp/crm/products', async (c) => {
    need(c, 'market.edit');
    return c.json({ products: await searchProducts(c.req.query('q')) });
  });
  // Що піде в LP-CRM: товари Розетки зі складом LP-CRM (підтверджений раніше або підказка довідника — прив'язаний,
  // дубль у цьому ж магазині, за кодом чи артикулом; інакше порожньо), покупець, доставка, оплата й коментар.
  app.get('/api/mp/crm/prefill/:account/:id', async (c) => {
    need(c, 'market.edit');
    const o = await orderOf({ mp: mpOf(c.req.query('mp')), account: c.req.param('account'), id: c.req.param('id') }, c);
    const [goods, all, flow, configured, shop, dmap, info] = await Promise.all([orderGoods(o), shopCfgAll(), flowOf(), creds(), shopName(o.mp, o.account_id), delivMap(), freshPay(o)]);
    const cfg = cfgOf(all, o, shop);
    const pay = payOf(o, { info });
    const paid = pay.account ? payOf(o, { info, accountPaid: true, by: userName(c.get('user')) }) : null;
    return c.json({
      items: goods, shop: cfg, shop_name: shop, configured: Boolean(configured), flow,
      pay: { id: pay.payment, name: PAY_NAMES[pay.payment] || SITE_PAY_NAMES[pay.payment], cod: pay.cod, account: pay.account, text: pay.text, ...(paid ? { paid: { id: paid.payment, name: PAY_NAMES[paid.payment], text: paid.text } } : {}),
        ...(o.mp === 'site' ? { options: Object.entries(SITE_PAY_NAMES).map(([id, name]) => ({ id, name })) } : {}) },
      delivery: crmDelivery(o, dmap, cfg),
      office: { id: MP_OFFICE, name: 'Маркетплейси' }, created_at: o.created_at, total: Number(o.total) || 0,
      send: { bayer_name: o.customer || o.recipient || '', phone: String(o.phone || o.recipient_phone || '').replace(/\D/g, ''), delivery: o.delivery || '',
        address: [o.address, o.ttn ? `ТТН ${o.ttn}` : ''].filter(Boolean).join(', '), site: cfg.site || new URL(c.req.url).host, field1: cfg.field1 || '', comment: crmComment(o, shop, pay) },
    });
  });

  // Підтвердити товари (вікно «Підтвердіть товари для LP-CRM»): склад запам'ятовується лише для цього магазину.
  app.post('/api/mp/crm/confirm', async (c) => {
    need(c, 'market.edit');
    const b = await c.req.json().catch(() => ({}));
    const mp = mpOf(b.mp);
    const acc = Number(b.account) || 0;
    if (!acc) throw fail(400, 'Невідомий магазин.');
    if (!userAllowed(c, mp, acc)) throw fail(403, 'Немає доступу до цього магазину.');
    const list = (Array.isArray(b.items) ? b.items : []).slice(0, 50);
    if (!list.length) throw fail(400, 'Немає товарів.');
    if (list.some((x) => !Array.isArray(x.parts) || !x.parts.length || x.parts.some((p) => !Number(p.product_id)))) throw fail(400, 'Оберіть товар LP-CRM для кожного товару маркетплейсу.');
    const n = await items.confirm(mp, acc, list, userName(c.get('user')));
    return c.json({ ok: true, confirmed: n });
  });

  // Довідник товарів магазинів для «Маркетплейси → Налаштування → Товари».
  app.get('/api/mp/items', async (c) => {
    need(c, 'market.view');
    const u = c.get('user');
    const all = await shopsOf();
    const shops = MPS.flatMap((mp) => (all[mp] || []).filter((a) => !u || shopAllowed(u, mp, a.id)).map((a) => ({ mp, id: a.id, name: a.name, key: cfgKey({ mp, account_id: a.id }) })));
    const acc = String(c.req.query('account') || '');
    const pick = acc ? shops.filter((a) => a.key === acc) : shops;
    const r = await items.list({ scopes: MPS.map((mp) => ({ mp, accounts: pick.filter((a) => a.mp === mp).map((a) => a.id) })), q: c.req.query('q') || '', only: c.req.query('only') || '', limit: Number(c.req.query('limit')) || 100, offset: Number(c.req.query('offset')) || 0 });
    return c.json({ ...r, shops });
  });

  // ---------- створити в LP-CRM ----------
  app.post('/api/mp/crm/create', async (c) => {
    need(c, 'market.edit');
    const b = await c.req.json().catch(() => ({}));
    const o = await orderOf(b, c);
    if (o.crm_id || o.crm_code) throw fail(400, `Уже в LP-CRM${o.crm_id ? `: № ${o.crm_id}` : ''}.`);
    if (o.mp === 'site') {
      if (Number(o.status_group) === 3) throw fail(400, `Замовлення на сайті у статусі «${o.status_name || o.status}» — у LP-CRM його не створюємо.`);
    } else if (String(o.status) !== CRM_FROM_STATUS) throw fail(400, 'Створити в LP-CRM можна лише замовлення в статусі «Обробляється менеджером».');
    const cr = await creds();
    if (!cr) throw fail(400, 'Не налаштовано LP-CRM у «Налаштуваннях».');
    const shop = (await shopName(o.mp, o.account_id)) || String(b.shop_name || '').slice(0, 80);
    const cfg = cfgOf(await shopCfgAll(), o, shop);
    // оплата з Розетки — до того, як «зайняти» замовлення (запит може перерватися лімітом і повторитися)
    const [info, dmap] = await Promise.all([freshPay(o), delivMap()]);
    // Рядки LP-CRM: з форми (кілька рядків на один товар Розетки — комплект) або, якщо не передано, — зі складу в довіднику.
    let lines = (Array.isArray(b.items) ? b.items : []).slice(0, 50).map((x) => ({
      item_id: String(x.item_id || ''), product_id: Number(x.product_id) || 0, price: r2(x.price), count: Math.max(0.001, r2(x.qty) || 1),
      name: String(x.product_name || '').slice(0, 300),
    }));
    if (!lines.length && b.auto) {
      const goods = await orderGoods(o);
      if (goods.some((g) => !g.parts.length)) throw fail(400, 'Не для всіх товарів обрано товар LP-CRM — відкрийте «Створити в LP-CRM» і оберіть.');
      lines = goods.flatMap((g) => partsToLines(g.parts, g.qty, g.price).map((l) => ({ ...l, item_id: g.item_id })));
    }
    if (!lines.length) throw fail(400, 'Немає товарів.');
    if (lines.some((l) => !l.product_id || l.price < 0) || !lines.some((l) => l.price > 0)) throw fail(400, 'Оберіть товар LP-CRM і вкажіть ціну для кожного рядка (ціна основного товару не може бути менше нуля).');
    const over = (k, max) => (typeof b[k] === 'string' ? b[k].trim().slice(0, max) : null);
    const code = newCode();
    const claim = await db.run(`UPDATE mp_orders SET crm_code = ? WHERE mp = ? AND account_id = ? AND id = ? AND crm_code = '' AND crm_id = ''`, [code, o.mp, o.account_id, o.id]);
    if (!claim.changes) throw fail(409, 'Замовлення вже передається в LP-CRM.');
    const by = userName(c.get('user'));
    // Безготівковий: «Оплачено» (1) — лише коли менеджер підтвердив у вікні, що клієнт оплатив на рахунок.
    const pay = payOf(o, { info, accountPaid: b.account_paid === true, by });
    // сайт: вид оплати можна змінити у вікні перевірки
    const payId = o.mp === 'site' && SITE_PAY_NAMES[b.payment] ? String(b.payment) : pay.payment;
    // Покупця, телефон, адресу й коментар можна виправити у вікні перевірки перед передачею.
    let comment = over('comment', 3000) || crmComment(o, shop, pay);
    // коментар виправили у вікні, а менеджер щойно підтвердив оплату на рахунок — дописати підтвердження
    if (pay.payment === '1' && (o.mp !== 'site' || pay.account) && !comment.includes(pay.text)) comment = `${comment}\nОплата: ${pay.text}`.slice(0, 3000);
    const phone = (over('phone', 30) ?? '').replace(/\D/g, '') || String(o.phone || o.recipient_phone || '').replace(/\D/g, '');
    const host = cfg.site || new URL(c.req.url).host;
    let res;
    try {
      res = await addNewOrder(fetchFn, { subdomain: cr.subdomain, key: cr.inKey }, {
        code, office: MP_OFFICE, payment: payId, bayer_name: over('bayer_name', 120) || o.customer || o.recipient || '', phone, comment,
        delivery: crmDelivery(o, dmap, cfg).id, delivery_adress: over('address', 300) || [o.address, o.ttn ? `ТТН ${o.ttn}` : ''].filter(Boolean).join(', '), site: host, additional_1: cfg.field1 || '',
        products: lines.map((l) => ({ product_id: l.product_id, price: l.price, count: l.count })),
      });
    } catch (e) {
      await db.run(`UPDATE mp_orders SET crm_code = '' WHERE mp = ? AND account_id = ? AND id = ?`, [o.mp, o.account_id, o.id]);
      if (e.pending) throw e;
      throw fail(502, e.message);
    }
    if (!res.ok) {
      await db.run(`UPDATE mp_orders SET crm_code = '' WHERE mp = ? AND account_id = ? AND id = ?`, [o.mp, o.account_id, o.id]);
      throw fail(400, `LP-CRM не прийняла замовлення: ${res.error}`);
    }
    let crmId = res.crmId || '';
    if (!crmId) {
      const found = await getOrdersBatch(fetchFn, cr, [code]).catch(() => []);
      crmId = String(found.find((x) => String(x.order_id) === code)?.id || '');
    }
    const st = [[`UPDATE mp_orders SET crm_id = ?, crm_at = ?, crm_by = ?, crm_status = 'Нові', crm_checked_at = ? WHERE mp = ? AND account_id = ? AND id = ?`,
      [crmId, nowIso(), `створив(ла) ${by}`, nowIso(), o.mp, o.account_id, o.id]]];
    await db.batch(st);
    // товар без прив'язки, якому обрали товар LP-CRM (вікно підтвердження вимкнене) — запам'ятати як підказку для цього магазину
    const ordered = JSON.parse(o.items || '[]');
    const single = lines.filter((l) => l.item_id && lines.filter((x) => x.item_id === l.item_id).length === 1 && ordered.some((i) => String(i.id) === l.item_id));
    await items.linkMany(o.mp, o.account_id, single.map((l) => { const it = ordered.find((i) => String(i.id) === l.item_id); return { item_id: l.item_id, name: it?.name || '', article: it?.article || '', offer: it?.offer || '', product_id: l.product_id, source: 'manual' }; }), by, { onlyEmpty: true });
    await services.activity?.log(c, ev(o, 'crm', `створено в LP-CRM${crmId ? `: № ${crmId}` : ''}`, { crm: crmId }));
    return c.json({ ok: true, crm_id: crmId, code });
  });

  // ---------- знайти в LP-CRM ----------
  // Перед пошуком браузер освіжає індекс замовлень LP-CRM (нові й прийняті, відправлені, завершені… — див. crmindex.js).
  const index = createCrmIndex({ db, fetchFn });
  onCleanup(() => index.cleanup());
  app.post('/api/mp/crm/index', async (c) => {
    need(c, 'market.edit');
    const cr = await creds();
    if (!cr) throw fail(400, 'Не налаштовано LP-CRM у «Налаштуваннях».');
    return c.json(await index.step(cr));
  });
  // Замовлення LP-CRM для замовлення сайту — лише єдиний збіг: телефон + номер замовлення сайту в коментарі, або
  // телефон + та сама сума + внесено протягом SITE_DAYS днів після замовлення (і це не замовлення з іншого каналу).
  const SITE_DAYS = 5;
  const dayNo = (d) => Date.parse(`${String(d).slice(0, 10)}T00:00:00Z`) / 864e5;
  function siteHit(r, ps, cand, twins) {
    const num = new RegExp(`(?<!\\d)${String(r.number).replace(/[^\w-]/g, '')}(?!\\d)`);
    const byNum = String(r.number).length >= 4 ? cand.filter((o) => num.test(String(o.raw.comment || ''))) : [];
    if (byNum.length === 1) return { o: byNum[0], by: 'за номером замовлення й телефоном' };
    const bySum = cand.filter((o) => { const d = dayNo(o.day) - dayNo(r.created_at); const ch = String(o.raw.additional_1 || '');
      return Math.abs(o.total - Number(r.total)) < 0.01 && d >= 0 && d <= SITE_DAYS && (!ch.trim() || /hunt/i.test(ch)); });
    if (bySum.length !== 1) return null;
    const twin = twins.some((x) => !(x.account_id === r.account_id && x.id === r.id) && ps.includes(x.p9) && Math.abs(Number(x.total) - Number(r.total)) < 0.01
      && Math.abs(dayNo(x.created_at) - dayNo(r.created_at)) <= SITE_DAYS && !(Number(x.status_group) === 3 && Number(r.status_group) !== 3));
    return twin ? null : { o: bySum[0], by: 'за телефоном і сумою' };
  }
  const FIND_BATCH = 150; // замовлень за одне звернення (LP-CRM — один пакетний запит)
  async function findCrm(rows, by = null) {
    rows = rows.filter((r) => !r.crm_id && !r.crm_code);
    const out = { checked: rows.length, linked: [], suggest: [], notFound: 0 };
    if (!rows.length) return out;
    const cr = await creds();
    if (!cr) throw fail(400, 'Не налаштовано LP-CRM у «Налаштуваннях».');
    if (rows.some((r) => r.ttn)) await services.analytics?.ttnQuick?.().catch(() => 0);
    const ttns = [...new Set(rows.map((r) => normTtn(r.ttn)).filter(Boolean))];
    const phones = [...new Set(rows.flatMap((r) => [phone9(r.phone), phone9(r.recipient_phone)]).filter((p) => p.length === 9))];
    const [a, b, k, x] = await Promise.all([
      ttns.length ? db.all(`SELECT code FROM an_ttn_recent WHERE ttn IN (SELECT value FROM json_each(?))`, [J(ttns)]).catch(() => []) : [],
      ttns.length ? db.all(`SELECT code FROM an_orders WHERE ttn IN (SELECT value FROM json_each(?))`, [J(ttns)]).catch(() => []) : [],
      db.all(`SELECT code FROM order_keys WHERE k IN (SELECT value FROM json_each(?))`, [J([...ttns, ...phones.map((p) => `p:${p}`)])]).catch(() => []),
      index.codesFor(ttns, phones),
    ]);
    let codes = [...new Set([...a, ...b, ...k, ...x].map((r) => String(r.code)))];
    const used = new Set(codes.length ? (await db.all(`SELECT crm_code FROM mp_orders WHERE crm_code IN (SELECT value FROM json_each(?))`, [J(codes)])).map((r) => r.crm_code) : []);
    codes = codes.filter((x) => !used.has(x)).slice(0, 300);
    const crm = codes.length ? await getOrdersBatch(fetchFn, cr, codes).catch((e) => { throw fail(502, `LP-CRM: ${e.message}`); }) : [];
    let names = {};
    try { names = JSON.parse((await db.get(`SELECT value FROM settings WHERE key = 'an_status_names'`))?.value || '{}') || {}; } catch { /* без назв */ }
    const statusName = (id) => String(names[id]?.name ?? names[id] ?? '').trim();
    const list = crm.map((o) => ({ id: String(o.id ?? ''), code: String(o.order_id ?? ''), ttn: ttnOf(o), phone: phone9(o.phone), name: String(o.bayer_name ?? ''),
      day: String(o.datetime || '').slice(0, 10), total: normalizeAnOrder(o)?.total || 0, status: statusName(o.status), raw: o }))
      .filter((o) => /^\d+$/.test(o.id) && o.code);
    // сайт: інші неприв'язані замовлення тих самих покупців — щоб не прив'язати замовлення LP-CRM не до того з двох однакових
    const sp = list.length ? [...new Set(rows.filter((x) => x.mp === 'site').map((x) => phone9(x.phone)).filter((p) => p.length === 9))] : [];
    const twins = sp.length ? await db.all(`SELECT account_id, id, substr(phone, -9) AS p9, total, created_at, status_group FROM mp_orders
      WHERE mp = 'site' AND crm_id = '' AND crm_code = '' AND status != 'trash' AND substr(phone, -9) IN (SELECT value FROM json_each(?))`, [J(sp)]) : [];
    const linkedEv = [];
    const taken = new Set();
    const now = nowIso();
    const st = [];
    for (const r of rows) {
      const t = normTtn(r.ttn);
      const hit = t ? list.filter((o) => o.ttn === t && !taken.has(o.code)) : [];
      if (hit.length === 1) {
        taken.add(hit[0].code);
        st.push([`UPDATE mp_orders SET crm_id = ?, crm_code = ?, crm_at = ?, crm_by = ?, crm_checked_at = '' WHERE mp = ? AND account_id = ? AND id = ? AND crm_id = '' AND crm_code = ''`,
          [hit[0].id, hit[0].code, now, `знайдено за ТТН ${t}`, r.mp, r.account_id, r.id]]);
        linkedEv.push(ev(r, 'crm', `знайдено в LP-CRM за ТТН: № ${hit[0].id}`, { crm: hit[0].id }));
        out.linked.push({ key: key(r), number: r.number, crm_id: hit[0].id });
        await learn(r.mp, r, hit[0].raw).catch(() => {});
        continue;
      }
      const ps = [phone9(r.phone), phone9(r.recipient_phone)].filter((p) => p.length === 9);
      const own = r.mp === 'site' ? siteHit(r, ps, list.filter((o) => ps.includes(o.phone) && !taken.has(o.code)), twins) : null;
      if (own) {
        taken.add(own.o.code);
        st.push([`UPDATE mp_orders SET crm_id = ?, crm_code = ?, crm_at = ?, crm_by = ?, crm_checked_at = '' WHERE mp = ? AND account_id = ? AND id = ? AND crm_id = '' AND crm_code = ''`,
          [own.o.id, own.o.code, now, `знайдено ${own.by}`, r.mp, r.account_id, r.id]]);
        linkedEv.push(ev(r, 'crm', `знайдено в LP-CRM ${own.by}: № ${own.o.id}`, { crm: own.o.id }));
        out.linked.push({ key: key(r), number: r.number, crm_id: own.o.id });
        await learn(r.mp, r, own.o.raw).catch(() => {});
        continue;
      }
      // у постійного покупця замовлень кілька — першими ті, що ближчі за датою до замовлення Розетки
      const gap = (o) => Math.abs(Date.parse(o.day) - Date.parse(String(r.created_at).slice(0, 10))) || 0;
      const maybe = [...hit, ...list.filter((o) => ps.includes(o.phone) && !hit.includes(o)).sort((p, q) => gap(p) - gap(q))].filter((o) => !taken.has(o.code)).slice(0, 5);
      if (maybe.length) out.suggest.push({ key: key(r), number: r.number, customer: r.customer, crm: maybe.map((o) => ({ id: o.id, name: o.name, ttn: o.ttn, day: o.day, status: o.status, ...(r.mp === 'site' ? { total: o.total } : {}), by: o.ttn && o.ttn === t ? 'ТТН' : 'телефон' })) });
      else out.notFound++;
    }
    if (st.length) await db.batch(st);
    if (linkedEv.length) await services.activity?.logMany(by, linkedEv);
    return out;
  }
  app.post('/api/mp/crm/find', async (c) => {
    need(c, 'market.edit');
    const b = await c.req.json().catch(() => ({}));
    // За період: усі не прив'язані замовлення Розетки (або сайту) за датою створення (від нових до давніших), порціями;
    // before — курсор (created_at останнього перевіреного), браузер повторює запит, поки next не порожній.
    if (b.period) {
      const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
      const mp = mpOf(b.mp);
      const where = ['mp = ?', `crm_id = ''`, `crm_code = ''`];
      const params = [mp];
      if (mp === 'site') where.push(`status != 'trash'`);
      const acc = Number(b.account) || 0;
      if (acc) {
        if (!shopAllowed(c.get('user'), mp, acc)) throw fail(403, 'Немає доступу до цього магазину.');
        where.push('account_id = ?'); params.push(acc);
      } else {
        const a = accessOf(c.get('user'));
        if (a?.shops) { where.push('account_id IN (SELECT value FROM json_each(?))'); params.push(J(a.shops.filter((x) => x.startsWith(`${mp}:`)).map((x) => Number(x.split(':')[1])))); }
      }
      if (isDay(b.from)) { where.push('created_at >= ?'); params.push(b.from); }
      if (isDay(b.to)) { where.push('created_at < ?'); params.push(`${b.to} 99`); }
      if (b.before) { where.push('created_at < ?'); params.push(String(b.before).slice(0, 19)); }
      const rows = await db.all(`SELECT * FROM mp_orders WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT ?`, [...params, FIND_BATCH]);
      const r = await findCrm(rows, c);
      return c.json({ ...r, next: rows.length === FIND_BATCH ? rows[rows.length - 1].created_at : '' });
    }
    const list = Array.isArray(b.orders) ? b.orders.slice(0, 300) : [];
    if (!list.length) throw fail(400, 'Оберіть замовлення.');
    const rows = [];
    for (const x of list) {
      try { rows.push(await orderOf({ mp: b.mp, ...x }, c)); } catch (e) { if (e.status === 403) throw e; }
    }
    return c.json(await findCrm(rows, c));
  });

  // Ручна прив'язка: № замовлення LP-CRM (як у картці) або його код; порожньо — відв'язати.
  app.put('/api/mp/crm/link', async (c) => {
    need(c, 'market.edit');
    const b = await c.req.json().catch(() => ({}));
    const o = await orderOf(b, c);
    const val = String(b.crm ?? '').replace(/\s/g, '');
    const by = userName(c.get('user'));
    if (!val) {
      await db.run(`UPDATE mp_orders SET crm_id = '', crm_code = '', crm_at = '', crm_status = '', crm_by = ? WHERE mp = ? AND account_id = ? AND id = ?`, [`відв'язав(ла) ${by}`, o.mp, o.account_id, o.id]);
      await services.activity?.log(c, ev(o, 'crm', `відв'язано від LP-CRM${o.crm_id ? ` (було № ${o.crm_id})` : ''}`));
      return c.json({ ok: true, crm_id: '' });
    }
    if (!/^\d{1,20}$/.test(val)) throw fail(400, 'Номер замовлення LP-CRM — лише цифри.');
    let id = val.length <= 10 ? val : '';
    let code = val.length > 10 ? val : '';
    if (!code) {
      code = String((await db.get(`SELECT code FROM an_orders WHERE id = ?`, [Number(id)]).catch(() => null))?.code
        || (await db.get(`SELECT code FROM order_keys WHERE k = ? LIMIT 1`, [id]).catch(() => null))?.code || '');
    }
    const cr = await creds();
    let crmRaw = null;
    if (code && cr) {
      crmRaw = (await getOrdersBatch(fetchFn, cr, [code]).catch(() => [])).find((x) => String(x.order_id) === code) || null;
      if (crmRaw && /^\d+$/.test(String(crmRaw.id ?? ''))) id = String(crmRaw.id);
      else if (!id) throw fail(404, 'Замовлення з таким кодом у LP-CRM не знайдено.');
    }
    const other = await db.get(`SELECT mp, number FROM mp_orders WHERE NOT (mp = ? AND account_id = ? AND id = ?) AND ((crm_id != '' AND crm_id = ?) OR (crm_code != '' AND crm_code = ?)) LIMIT 1`,
      [o.mp, o.account_id, o.id, id, code]);
    if (other) throw fail(400, `Це замовлення LP-CRM уже прив'язане до замовлення ${other.mp === 'prom' ? 'Prom' : other.mp === 'epc' ? 'Епіцентру' : mpName(other.mp)} №${other.number}.`);
    await db.run(`UPDATE mp_orders SET crm_id = ?, crm_code = ?, crm_at = ?, crm_by = ?, crm_status = '', crm_checked_at = '' WHERE mp = ? AND account_id = ? AND id = ?`,
      [id, code, nowIso(), `прив'язав(ла) ${by}`, o.mp, o.account_id, o.id]);
    await services.activity?.log(c, ev(o, 'crm', `прив'язано до LP-CRM: № ${id || code}`, { crm: id }));
    if (crmRaw) await learn(o.mp, o, crmRaw).catch(() => {});
    if (code) await refreshStatus({ force: true, only: [{ mp: o.mp, account_id: o.account_id, id: o.id, crm_id: id, crm_code: code }] }).catch(() => 0);
    const fresh = await db.get(`SELECT crm_id, crm_status FROM mp_orders WHERE mp = ? AND account_id = ? AND id = ?`, [o.mp, o.account_id, o.id]);
    return c.json({ ok: true, crm_id: fresh.crm_id, crm_status: fresh.crm_status, code });
  });

  // ---------- статус у LP-CRM ----------
  async function statusNames(cr) {
    const row = await db.get(`SELECT value FROM settings WHERE key = 'statuses_cache'`);
    let cache = null;
    try { cache = row?.value ? JSON.parse(row.value) : null; } catch { /* */ }
    if (cache?.map && cache.sub === cr.subdomain && Date.now() - cache.at < 86400000) return cache.map;
    const map = await getStatuses(fetchFn, cr);
    await db.run(`INSERT INTO settings (key, value) VALUES ('statuses_cache', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [J({ at: Date.now(), sub: cr.subdomain, map })]);
    return map;
  }
  async function refreshStatus({ force = false, only = null } = {}) {
    const cr = await creds();
    if (!cr) return 0;
    const border = new Date(Date.now() - (force ? 0 : CHECK_MS)).toISOString();
    const since = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
    const rows = only || await db.all(`SELECT mp, account_id, id, crm_id, crm_code FROM mp_orders WHERE mp IN ('rozetka', 'site') AND (crm_code != '' OR crm_id != '')
      AND created_at >= ? AND crm_checked_at < ? ORDER BY crm_checked_at LIMIT 100`, [since, border]);
    if (!rows.length) return 0;
    for (const r of rows.filter((x) => !x.crm_code && x.crm_id)) {
      r.crm_code = String((await db.get(`SELECT code FROM an_orders WHERE id = ?`, [Number(r.crm_id)]).catch(() => null))?.code
        || (await db.get(`SELECT code FROM order_keys WHERE k = ? LIMIT 1`, [r.crm_id]).catch(() => null))?.code || '');
    }
    const known = rows.filter((r) => r.crm_code);
    const [found, names] = await Promise.all([known.length ? getOrdersBatch(fetchFn, cr, known.map((r) => r.crm_code)) : [], statusNames(cr).catch(() => ({}))]);
    const now = nowIso();
    const st = rows.filter((r) => !r.crm_code).map((r) => [`UPDATE mp_orders SET crm_checked_at = ? WHERE mp = ? AND account_id = ? AND id = ?`, [now, r.mp, r.account_id, r.id]]);
    for (const r of known) {
      const o = found.find((x) => String(x.order_id) === r.crm_code);
      const sid = o ? String(o.status ?? o.status_id ?? '') : '';
      const name = o ? String((names[sid]?.name ?? names[sid]) || sid || '').trim() : 'не знайдено в LP-CRM';
      const num = o && /^\d+$/.test(String(o.id ?? '')) ? String(o.id) : r.crm_id;
      st.push([`UPDATE mp_orders SET crm_status = ?, crm_checked_at = ?, crm_code = ?, crm_id = ? WHERE mp = ? AND account_id = ? AND id = ?`,
        [name.slice(0, 80), now, r.crm_code, num || '', r.mp, r.account_id, r.id]]);
    }
    if (st.length) await db.batch(st);
    return known.length;
  }
  onCron('market-crm', 'Статус у LP-CRM для замовлень Розетки (маркетплейс) і сайту iHunt, прив\'язаних до LP-CRM', () => refreshStatus());

  return { refreshStatus, findCrm };
}
