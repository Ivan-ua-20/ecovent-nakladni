// B2B: юрособи партнера, закупівлі, файли (рахунок, накладна), історія замовлення.
// Закупівля: партнер обирає товари й юрособу → «Очікує рахунок» → бухгалтер (власник/адмін) вносить номер рахунку
// (і файл) → «Очікує оплату» → «Оплачено» (Opendatabot або вручну) → «Завершено». Доки рахунку немає, партнер може
// змінити або скасувати закупівлю. Ціни фіксуються в момент оформлення (зміна маржі не чіпає наявних замовлень).
// Відкрита закупівля (status 'open'): замовлення клієнтів «без закупівлі» автоматично складаються в одну таку закупівлю
// партнера (ліміт open_limit, типово 20 000); партнер будь-коли обирає юрособу і «Формує рахунок» — вона стає звичайною.
// Ліміт неоплачених закупівель (unpaid_limit, типово 100 000): понад нього нові закупівлі й поповнення відкритої — ні.
import { SITE_JOIN, siteCols, siteSnapshot } from './sitestock.js';
import { fail, need, nowIso, round2, kyivDay } from '../../core/common.js';
import { listFilter, kyivDayOf } from './filters.js';
import { pdfText, parseNpLabel, parseBasDoc } from '../../integrations/pdftext.js';
import { can } from '../../core/auth.js';
import { safeFileType, fileHeaders } from '../../core/validate.js';

export const ORDER_STATUS = {
  draft: 'Чернетка',
  confirm: 'Очікує підтвердження партнера',
  open: 'Відкрита (рахунок не сформовано)',
  invoice_wait: 'Очікує рахунок',
  pay_wait: 'Очікує оплату',
  partial: 'Частково оплачено',
  paid: 'Оплачено',
  done: 'Завершено',
  cancelled: 'Скасовано',
};
// Замовлення для клієнта партнера (етап 3): нове → передано в CRM (або скасовано).
export const CLIENT_STATUS = {
  new: 'Нове',
  crm: 'Передано в CRM',
  returned: 'Повернуто',
  cancelled: 'Скасовано',
};
// Повернення замовлення клієнта: на кого їде посилка до нас.
export const RETURN_TO = { partner: 'на юрособу партнера', warranty: 'на номер гарантійного відділу Ековент' };
const ANY_STATUS = { ...ORDER_STATUS, ...CLIENT_STATUS };
// Стан оплати замовлення клієнта: за закупівлею, з якої воно зібране; «без закупівлі» — оплачено вручну адміністратором.
export function payState(o) {
  if (o.kind !== 'client') return '';
  if (!o.supply_id) return o.paid_at ? 'paid' : 'unpaid'; // старі «без закупівлі»: оплату ставить адмін
  if (['paid', 'done'].includes(o.supply_status)) return 'paid';
  if (o.supply_status === 'partial') return 'partial';
  return 'unpaid';
}
export const PAY_NAME = { paid: 'Оплачено', partial: 'Частково оплачено', unpaid: 'В процесі оплати' };
export const DEFAULT_LIMITS = { open: 20000, unpaid: 100000 };
export const limitsOf = (p) => ({
  open: Number(p?.open_limit) > 0 ? Number(p.open_limit) : DEFAULT_LIMITS.open,
  unpaid: Number(p?.unpaid_limit) > 0 ? Number(p.unpaid_limit) : DEFAULT_LIMITS.unpaid,
});
const UNPAID = `('open', 'invoice_wait', 'pay_wait', 'partial')`;
// Борг партнера: рахунок виставлено, а оплати (повної) ще немає.
export const DEBT = `('pay_wait', 'partial')`;
// Маржа партнера на товар (знижка від РРЦ). Звичайна маржа — перше, що знайшлося:
//  1) особлива маржа на товар (b2b_product_margins, до дати until);
//  2) постійне правило на товар → на категорію (b2b_margin_rules без дат);
//  3) маржа бренду (b2b_margins).
// Акція (правило з датами; серед акцій — товар → категорія → бренд) важливіша, але не зменшує маржу: партнер отримує
// більшу з двох — акційну чи свою звичайну. Якщо акція фіксує РРЦ (b2b_promos.fix_rrp), відсоток рахується від РРЦ
// на початок акції (b2b_promo_rrp): ефективна знижка від поточної РРЦ = 100 − (100 − %) × РРЦ_старт / РРЦ_зараз (не менше 0).
// Правило — для всіх партнерів (partners = '') або для перелічених. margin_wh порожня — та сама, що «клієнтам».
// PM_JOIN підставляється після JOIN b2b_margins m і b2b_catalog c; його єдиний параметр — дата розрахунку (kyivDay()).
export const PM_JOIN = `CROSS JOIN (SELECT ? AS d) td
  LEFT JOIN b2b_product_margins pm ON pm.partner_id = m.partner_id AND pm.product_id = c.product_id AND (pm.until = '' OR pm.until >= td.d)`;
const RULE_CAT = `(SELECT COALESCE(ap.cat_manual, ap.category_id) FROM an_products ap WHERE ap.product_id = c.product_id)`;
export const ruleSub = (col, promo) => `(SELECT ${col} FROM b2b_margin_rules r
    LEFT JOIN b2b_promo_rrp fx ON r.promo_id > 0 AND fx.promo_id = r.promo_id AND fx.product_id = c.product_id
    WHERE r.deleted_at = ''
    AND ${promo ? `(r.date_from != '' OR r.date_to != '') AND (r.date_from = '' OR r.date_from <= td.d) AND (r.date_to = '' OR r.date_to >= td.d)` : `r.date_from = '' AND r.date_to = ''`}
    AND (r.partners = '' OR EXISTS (SELECT 1 FROM json_each(r.partners) WHERE CAST(value AS INTEGER) = m.partner_id))
    AND ((r.level = 'product' AND r.ref_id = c.product_id) OR (r.level = 'category' AND r.ref_id = ${RULE_CAT}) OR (r.level = 'brand' AND r.ref_id = c.brand_id))
    ORDER BY CASE r.level WHEN 'product' THEN 0 WHEN 'category' THEN 1 ELSE 2 END, r.id DESC LIMIT 1)`;
const NORMAL = `COALESCE(pm.margin, ${ruleSub('r.margin', false)}, m.margin)`;
const NORMAL_WH = `COALESCE(pm.margin_wh, pm.margin, ${ruleSub('COALESCE(r.margin_wh, r.margin)', false)}, m.margin_wh, m.margin)`;
const FIX = ruleSub('fx.rrp', true);
// x — відсоток від РРЦ на старт акції → відсоток від поточної РРЦ
const fixed = (x) => `CASE WHEN ${FIX} > 0 AND c.rrp > 0 THEN MAX(0, ROUND(100 - (100 - (${x})) * ${FIX} / c.rrp, 6)) ELSE (${x}) END`;
const withPromo = (promo, normal) => `CASE WHEN ${promo} IS NULL THEN ${normal} ELSE ${fixed(`MAX(${promo}, COALESCE(${normal}, ${promo}))`)} END`;
// margin — для відправки клієнтам (і самовивозу), margin_wh — для закупівлі на склад партнера.
// special / special_until — акція чи особлива ціна (партнер бачить «акція до …»); promo_name — назва акції.
export const PM_COLS = `${withPromo(ruleSub('r.margin', true), NORMAL)} AS margin,
  ${withPromo(ruleSub('COALESCE(r.margin_wh, r.margin)', true), NORMAL_WH)} AS margin_wh,
  (${ruleSub('r.id', true)} IS NOT NULL OR pm.margin IS NOT NULL) AS special,
  COALESCE(${ruleSub('r.date_to', true)}, pm.until, '') AS special_until,
  COALESCE(${ruleSub('r.name', true)}, '') AS promo_name`;
// Які способи отримання беруть ціну «на склад партнера» (решта — «відправка клієнтам»).
// Щоб самовивіз рахувався як «на склад партнера», додайте сюди 'pickup' — більше нічого міняти не треба.
export const WH_PRICE = new Set(['warehouse']);
export const priceKind = (delivery) => (WH_PRICE.has(delivery) ? 'wh' : 'np');
// Маржа рядка каталогу (з PM_COLS) для способу отримання.
export const marginFor = (r, delivery) => (priceKind(delivery) === 'wh' ? (r.margin_wh ?? r.margin) : r.margin);
// Відстрочка підвищення цін: після того як РРЦ зросла (оновлення з LP-CRM), партнер ще N годин замовляє за старою РРЦ.
// N — у картці партнера (price_grace_hours), порожньо — загальна (settings.b2b_price_grace_hours), 0 — без відстрочки.
// Зниження ціни діє одразу. Рядки з product_id і rrp → rrp на час відстрочки — стара; rrp_new і grace_until — що й коли.
export async function graceHoursOf(db, p) {
  if (p?.price_grace_hours != null && p.price_grace_hours !== '') return Math.max(0, Number(p.price_grace_hours) || 0);
  const g = await db.get(`SELECT value FROM settings WHERE key = 'b2b_price_grace_hours'`);
  return Math.max(0, Number(g?.value) || 0);
}
export async function withGrace(db, p, rows) {
  const hours = rows.length ? await graceHoursOf(db, p) : 0;
  if (!hours) return rows;
  const since = new Date(Date.now() - hours * 3600e3).toISOString();
  const logs = await db.all(`SELECT product_id, old_rrp, at FROM b2b_price_log WHERE at > ? AND product_id IN (SELECT value FROM json_each(?)) ORDER BY id`,
    [since, JSON.stringify([...new Set(rows.map((r) => r.product_id))])]);
  const first = new Map(); // найраніша зміна у вікні: її «було» — ціна до підвищення
  for (const l of logs) if (!first.has(l.product_id)) first.set(l.product_id, l);
  return rows.map((r) => {
    const l = first.get(r.product_id);
    if (!l || !(l.old_rrp > 0) || !(l.old_rrp < r.rrp)) return r;
    return { ...r, rrp: l.old_rrp, rrp_new: r.rrp, grace_until: new Date(Date.parse(l.at) + hours * 3600e3).toISOString() };
  });
}
// Закупівлі без рахунку, з яких уже могли відвантажити замовлення клієнтів.
export const SHIP_NOINV = `('open', 'invoice_wait')`;
const today = () => kyivDayOf(new Date().toISOString());
const addDaysTo = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
// Скільки днів прострочено (0 — не прострочено або вже оплачено).
export const overdueDays = (o) => (o.due_date && ['pay_wait', 'partial'].includes(o.status) && o.due_date < today()
  ? Math.round((Date.parse(`${today()}T12:00:00Z`) - Date.parse(`${o.due_date}T12:00:00Z`)) / 86400000) : 0);
// «Закрито»: усі товари закупівлі розписано на замовлення клієнтів (не скасовані) — залишку немає.
// Одиниці, повернуті в закупівлю після відмови клієнта (b2b_order_items.restocked), розписаними не вважаються.
export const CLOSED_SQL = `(o.kind = 'supply' AND o.status NOT IN ('open', 'cancelled', 'draft', 'confirm')
  AND EXISTS (SELECT 1 FROM b2b_order_items i WHERE i.order_id = o.id)
  AND NOT EXISTS (SELECT 1 FROM b2b_order_items i WHERE i.order_id = o.id AND i.qty > COALESCE((SELECT SUM(ci.qty - COALESCE(ci.restocked, 0)) FROM b2b_order_items ci
    JOIN b2b_orders co ON co.id = ci.order_id WHERE co.supply_id = o.id AND co.kind = 'client' AND co.status != 'cancelled' AND ci.product_id = i.product_id), 0)))`;
// Спосіб отримання закупівлі: товари розписуються на замовлення клієнтів (Нова пошта) або партнер забирає все сам.
export const DELIVERY = { np: 'Відправка клієнтам (Нова пошта)', pickup: 'Самовивіз — партнер забирає всю закупівлю зі складу',
  warehouse: 'Відправка всієї закупівлі на склад партнера (Нова пошта)' };
// Закупівлі «самовивіз» і «на склад партнера» не розписуються на замовлення клієнтів.
export const WHOLE = `('pickup', 'warehouse')`;
export const parseShipTo = (v) => { try { const x = JSON.parse(v || ''); return x && typeof x === 'object' ? { name: String(x.name || ''), phone: String(x.phone || ''), address: String(x.address || '') } : null; } catch { return null; } };
const deliveryOf = (v) => (DELIVERY[v] ? v : 'np');
const LIST_STATUSES = { ...ORDER_STATUS, closed: 'Закрито (усе розписано)' };
const ENTITY_KIND = { fop: 'ФОП', tov: 'ТОВ', other: 'Інша юрособа' };
const FILE_KIND = { invoice: 'Рахунок', waybill: 'Накладна', label: 'Маркування', doc: 'Документ', claim: 'Фото/відео браку', other: 'Файл' };
const MAX_FILE = 5 * 1024 * 1024;
const PART = 600 * 1024; // байтів у частині (у base64 ≈ 800 КБ — менше за обмеження рядка D1)
const KEEP_FILES_DAYS = 30; // маркування й інші файли; рахунки й накладні — назавжди (акти звірки, архів)
const KEEP_KINDS = `('invoice', 'waybill')`;

const h = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const nf = new Intl.NumberFormat('uk-UA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const uah = (n) => `${nf.format(Number(n) || 0)} грн`;
export const orderNo = (id) => `B2B-${id}`;

function toB64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
const fromB64 = (s) => Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0));
const userName = (u) => u?.name || u?.login || '';

export function mountB2bOrders(app, { db, services, myPartner, partnerPrice, onCleanup, hooks = {} }) {
  // Нагадування про відстрочку: за день до строку і при простроченні (потім — раз на тиждень). Партнеру й адмінам.
  onCleanup(async () => {
    const t = today();
    const rows = await db.all(`SELECT o.*, p.name AS partner FROM b2b_orders o JOIN b2b_partners p ON p.id = o.partner_id
      WHERE o.kind = 'supply' AND o.status IN ${DEBT} AND o.due_date != '' AND o.due_date <= ? LIMIT 50`, [addDaysTo(t, 1)]);
    for (const o of rows) {
      const left = round2(o.total - o.paid_amount);
      const late = overdueDays(o);
      const last = String(o.due_notified || '');
      let text = '';
      if (!late && o.due_date > t && last !== 'pre') text = `⏰ <b>Завтра строк оплати</b> закупівлі ${orderNo(o.id)}${o.invoice_no ? ` (рахунок № ${h(o.invoice_no)})` : ''}: ${uah(left)}`;
      else if (late && (!last.startsWith('over:') || addDaysTo(last.slice(5), 7) <= t)) text = `🔴 <b>Прострочено оплату</b> закупівлі ${orderNo(o.id)}${o.invoice_no ? ` (рахунок № ${h(o.invoice_no)})` : ''} на ${late} дн.: ${uah(left)}`;
      if (!text) continue;
      await db.run(`UPDATE b2b_orders SET due_notified = ? WHERE id = ?`, [late ? `over:${t}` : 'pre', o.id]);
      await tgPartner(o.partner_id, text);
      await tgAdmins(`${text} — «${h(o.partner)}»`);
    }
  });

  // Файли старші за 30 днів видаляються (номери рахунків і накладних у замовленні лишаються).
  onCleanup(async () => {
    const border = new Date(Date.now() - KEEP_FILES_DAYS * 86400000).toISOString();
    await db.batch([
      [`DELETE FROM b2b_file_parts WHERE file_id IN (SELECT id FROM b2b_files WHERE created_at < ? AND kind NOT IN ${KEEP_KINDS})`, [border]],
      [`DELETE FROM b2b_files WHERE created_at < ? AND kind NOT IN ${KEEP_KINDS}`, [border]],
    ]);
  });

  const log = (orderId, user, action) => db.run(`INSERT INTO b2b_order_log (order_id, at, user_name, action) VALUES (?, ?, ?, ?)`,
    [orderId, nowIso(), userName(user), String(action).slice(0, 2000)]);
  // Для історії: що саме — «Назва × 2 по 7 182,50 грн; …» і різниця складу «+ Назва × 1; − Назва × 2; Назва: 1 → 3 шт».
  const itemsTxt = (items) => items.filter((i) => i.qty > 0).map((i) => `${i.name} × ${i.qty}${i.price != null ? ` по ${uah(i.price)}` : ''}`).join('; ');
  const itemsDiff = (before, after) => {
    const was = new Map(before.map((i) => [i.product_id, i]));
    const now = new Map(after.map((i) => [i.product_id, i]));
    const out = [];
    for (const i of after) {
      const x = was.get(i.product_id);
      if (!x) out.push(`+ ${i.name} × ${i.qty}${i.price != null ? ` по ${uah(i.price)}` : ''}`);
      else {
        if (x.qty !== i.qty) out.push(`${i.name}: ${x.qty} → ${i.qty} шт`);
        if (i.price != null && x.price != null && Math.round(x.price * 100) !== Math.round(i.price * 100)) out.push(`${i.name}: ціна ${uah(x.price)} → ${uah(i.price)}`);
      }
    }
    for (const x of before) if (!now.has(x.product_id)) out.push(`− ${x.name} × ${x.qty}`);
    return out.join('; ') || 'склад без змін';
  };
  const tgAdmins = (text) => services.notify?.sendText({ admins: true, section: 'b2b' }, text).catch(() => 0);
  // Партнеру — лише особисто його користувачам. У Telegram-групу партнера (tgGroup) — тільки головне: нова закупівля,
  // рахунок і накладна (файлами) і «усі замовлення закупівлі взято в роботу складом».
  const groupOf = async (partnerId) => (await db.get(`SELECT tg_group FROM b2b_partners WHERE id = ?`, [partnerId]))?.tg_group || '';
  const tgPartner = async (partnerId, text) => services.notify?.sendText({ partnerId }, text).catch(() => 0);
  const tgGroup = async (partnerId, text) => {
    const g = await groupOf(partnerId);
    return g ? services.notify?.sendText({ chatIds: [g] }, text).catch(() => 0) : 0;
  };
  // «Сформував(ла)» у повідомленнях про закупівлю: ім'я; якщо підключено Telegram — відмітка (tg://user — сповіщення людині).
  async function authorLine(userId) {
    const u = userId ? await db.get(`SELECT name, login, tg_chat_id FROM users WHERE id = ?`, [userId]) : null;
    if (!u) return '';
    const name = h(u.name || u.login || '');
    const chat = String(u.tg_chat_id || '');
    return `\n👤 Сформував(ла): ${/^\d+$/.test(chat) ? `<a href="tg://user?id=${chat}">${name}</a>` : `<b>${name}</b>`}`;
  }
  // Самовивіз: хто забирає зі складу — ПІБ, телефон, примітка (авто, номер, коли приїде).
  const parsePickup = (v) => { try { const x = typeof v === 'string' ? JSON.parse(v || 'null') : v; return x?.name ? x : null; } catch { return null; } };
  const pickupTxt = (x) => (x ? [x.name, x.phone ? `+${x.phone}`.replace(/^\+\+/, '+') : '', x.note].filter(Boolean).join(', ') : '');
  function pickupIn(b) {
    const name = String(b?.name ?? '').trim().replace(/\s+/g, ' ').slice(0, 120);
    let phone = String(b?.phone ?? '').replace(/\D/g, '');
    if (phone.length === 10 && phone.startsWith('0')) phone = `38${phone}`;
    const note = String(b?.note ?? '').trim().slice(0, 300);
    if (name.length < 3) throw fail(400, 'Хто забирає: вкажіть ПІБ (прізвище та ім’я).');
    if (phone.length < 10 || phone.length > 13) throw fail(400, 'Хто забирає: вкажіть телефон, напр. 067 123 45 67.');
    return { name, phone, note };
  }

  // Хто забирає: обраний кур'єр зі списку партнера ({ courier_id, note? }) або вписаний вручну ({ name, phone, note, save? } —
  // save: додати в «Кур'єри»). required — без цього самовивіз не оформити.
  async function resolvePickup(partnerId, b, user, { required = true } = {}) {
    const cid = parseInt(b?.courier_id, 10);
    if (cid) {
      const k = await db.get(`SELECT * FROM b2b_couriers WHERE id = ? AND partner_id = ? AND active = 1`, [cid, partnerId]);
      if (!k) throw fail(400, 'Цього кур’єра вже немає в списку — оберіть іншого або впишіть вручну.');
      const note = String(b?.note ?? '').trim().slice(0, 300) || k.note || '';
      return { name: k.name, phone: k.phone, note, courier_id: k.id };
    }
    if (!String(b?.name || '').trim() && !String(b?.phone || '').trim()) {
      if (required) throw fail(400, 'Самовивіз: вкажіть, хто забирає зі складу — оберіть кур’єра зі списку або впишіть ПІБ і телефон.');
      return null;
    }
    const x = pickupIn(b);
    if (b.save) {
      const have = await db.get(`SELECT id FROM b2b_couriers WHERE partner_id = ? AND phone = ? AND active = 1`, [partnerId, x.phone]);
      if (have) x.courier_id = have.id;
      else {
        const n = (await db.get(`SELECT COUNT(*) AS n FROM b2b_couriers WHERE partner_id = ? AND active = 1`, [partnerId])).n;
        if (n < 50) x.courier_id = (await db.run(`INSERT INTO b2b_couriers (partner_id, name, phone, note, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
          [partnerId, x.name, x.phone, '', userName(user), nowIso()])).lastId;
      }
    }
    return x;
  }

  // Детально про закупівлю: на кого рахунок і накладна, товари «назва — кількість — ціна партнера».
  const orderText = (title, o, p, items) => {
    const lines = items.slice(0, 60).map((i) => `${h(i.name)}${i.article ? ` (${h(i.article)})` : ''} — ${i.qty} шт — ${uah(i.price)}`);
    if (items.length > 60) lines.push(`…і ще ${items.length - 60} поз.`);
    return `${title} <b>${orderNo(o.id)}</b> від «${h(p.name)}»\n\n`
      + `<b>Рахунок і накладна на:</b>\n${h(o.entity || '—')}\n`
      + `<b>Доставка:</b> ${o.delivery === 'pickup' ? `🚗 <b>САМОВИВІЗ</b> — партнер забирає всю закупівлю зі складу${parsePickup(o.pickup_by) ? `\n<b>Забирає:</b> ${h(pickupTxt(parsePickup(o.pickup_by)))}` : ''}`
        : o.delivery === 'warehouse' ? `🏬 <b>НА СКЛАД ПАРТНЕРА</b> (Нова пошта)${parseShipTo(o.ship_to) ? `: ${h([parseShipTo(o.ship_to).name, parseShipTo(o.ship_to).phone, parseShipTo(o.ship_to).address].filter(Boolean).join(', '))}` : ''}` : 'відправка клієнтам (Нова пошта)'}\n`
      + `${o.pay_terms === 'postpay' ? `<b>Оплата:</b> ⏳ <b>ВІДСТРОЧКА ${o.pay_days} дн.</b> від дати рахунку\n` : ''}\n`
      + `<b>Товари:</b>\n${lines.join('\n')}\n\n<b>Разом: ${uah(o.total)}</b> (з ПДВ)`
      + `${o.comment ? `\n\n<i>Коментар: ${h(String(o.comment).slice(0, 300))}</i>` : ''}`;
  };
  const link = (c, hash) => `${typeof c === 'string' ? c : new URL(c.req.url).origin}/#/${hash}`;

  // ================================================================ ЮРОСОБИ ПАРТНЕРА
  function entityFields(b) {
    const kind = ENTITY_KIND[b.kind] ? b.kind : 'fop';
    const code = String(b.code ?? '').replace(/\s/g, '');
    const iban = String(b.iban ?? '').replace(/\s/g, '').toUpperCase();
    const f = {
      kind, code, iban,
      name: String(b.name ?? '').trim().slice(0, 200),
      address: String(b.address ?? '').trim().slice(0, 300),
      phone: String(b.phone ?? '').trim().slice(0, 40),
      email: String(b.email ?? '').trim().slice(0, 120),
      vat: b.vat ? 1 : 0,
    };
    if (!f.name) throw fail(400, 'Вкажіть назву юрособи (як у документах).');
    if (!/^(\d{8}|\d{10})$/.test(code)) throw fail(400, 'Код: ЄДРПОУ — 8 цифр, ІПН (РНОКПП) ФОП — 10 цифр.');
    if (iban && !/^UA\d{27}$/.test(iban)) throw fail(400, 'IBAN: UA і 27 цифр (можна залишити порожнім).');
    return f;
  }

  // Юрособа за замовчуванням (b2b_partners.default_entity) — першою в списку й вибрана в нових закупівлях.
  app.get('/api/b2b/p/entities', async (c) => {
    const p = await myPartner(c);
    const rows = await db.all(`SELECT * FROM b2b_entities WHERE partner_id = ? AND active = 1 ORDER BY name`, [p.id]);
    const def = Number(p.default_entity) || 0;
    return c.json(rows.map((e) => ({ ...e, is_default: e.id === def })).sort((a, b) => Number(b.is_default) - Number(a.is_default)));
  });
  app.post('/api/b2b/p/entities/:id/default', async (c) => {
    const p = await myPartner(c);
    const e = await myEntity(p, c.req.param('id'));
    const on = (await c.req.json().catch(() => ({}))).on !== false;
    await db.run(`UPDATE b2b_partners SET default_entity = ? WHERE id = ?`, [on ? e.id : null, p.id]);
    return c.json({ ok: true });
  });

  // Код юрособи — за ним Opendatabot зараховує оплати, тож один код не може належати двом партнерам.
  async function codeFree(p, code) {
    const other = await db.get(`SELECT e.id FROM b2b_entities e JOIN b2b_partners p ON p.id = e.partner_id
      WHERE e.code = ? AND e.active = 1 AND e.partner_id != ? AND COALESCE(p.deleted_at, '') = '' LIMIT 1`, [code, p.id]);
    if (other) throw fail(400, 'Юрособа з цим кодом уже є в іншого партнера — зверніться до вашого менеджера.');
  }

  app.post('/api/b2b/p/entities', async (c) => {
    const p = await myPartner(c);
    const f = entityFields(await c.req.json());
    if ((await db.get(`SELECT COUNT(*) AS n FROM b2b_entities WHERE partner_id = ? AND active = 1`, [p.id])).n >= 50) throw fail(400, 'Не більше 50 юросіб.');
    await codeFree(p, f.code);
    const r = await db.run(`INSERT INTO b2b_entities (partner_id, kind, name, code, address, iban, phone, email, vat, active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      [p.id, f.kind, f.name, f.code, f.address, f.iban, f.phone, f.email, f.vat, nowIso()]);
    return c.json({ id: r.lastId });
  });

  async function myEntity(p, id) {
    const e = await db.get(`SELECT * FROM b2b_entities WHERE id = ? AND partner_id = ? AND active = 1`, [id, p.id]);
    if (!e) throw fail(404, 'Юрособу не знайдено.');
    return e;
  }

  app.put('/api/b2b/p/entities/:id', async (c) => {
    const p = await myPartner(c);
    const e = await myEntity(p, c.req.param('id'));
    const f = entityFields(await c.req.json());
    if (f.code !== e.code) await codeFree(p, f.code);
    await db.run(`UPDATE b2b_entities SET kind = ?, name = ?, code = ?, address = ?, iban = ?, phone = ?, email = ?, vat = ? WHERE id = ?`,
      [f.kind, f.name, f.code, f.address, f.iban, f.phone, f.email, f.vat, e.id]);
    return c.json({ ok: true });
  });

  // Видалення: якщо юрособа вже є в замовленнях — лише приховується (документи лишаються як були).
  app.delete('/api/b2b/p/entities/:id', async (c) => {
    const p = await myPartner(c);
    const e = await myEntity(p, c.req.param('id'));
    const used = await db.get(`SELECT id FROM b2b_orders WHERE entity_id = ? LIMIT 1`, [e.id]);
    if (used) await db.run(`UPDATE b2b_entities SET active = 0 WHERE id = ?`, [e.id]);
    else await db.run(`DELETE FROM b2b_entities WHERE id = ?`, [e.id]);
    return c.json({ ok: true });
  });

  // Підпис юрособи для замовлення (знімок — щоб зміна реквізитів не міняла старі замовлення).
  const entityText = (e) => `${e.name}, ${e.code.length === 8 ? 'ЄДРПОУ' : 'ІПН'} ${e.code}${e.vat ? ', платник ПДВ' : ''}`
    + `${e.address ? `\n${e.address}` : ''}${e.iban ? `\nIBAN ${e.iban}` : ''}${e.phone ? `\nТел. ${e.phone}` : ''}${e.email ? `\n${e.email}` : ''}`;

  // ================================================================ ЗАКУПІВЛІ (партнер)
  // Позиції за поточними цінами партнера: лише видимі йому товари (увімкнений бренд, не прихований, є РРЦ).
  // delivery — спосіб отримання закупівлі: від нього залежить, яка маржа (клієнтам чи на склад партнера).
  async function priceItems(p, items, delivery = 'np') {
    const want = new Map();
    for (const it of Array.isArray(items) ? items : []) {
      const id = parseInt(it.product_id, 10);
      const qty = Number(it.qty);
      if (!id || !Number.isInteger(qty) || qty <= 0) continue;
      if (qty > 100000) throw fail(400, 'Кількість завелика.');
      want.set(id, (want.get(id) || 0) + qty);
    }
    if (!want.size) throw fail(400, 'Додайте хоча б один товар із кількістю.');
    if (want.size > 300) throw fail(400, 'Не більше 300 позицій в одному замовленні.');
    const rows = await withGrace(db, p, await db.all(
      `SELECT c.product_id, c.name, c.article, c.rrp, ${PM_COLS} FROM b2b_catalog c JOIN b2b_margins m ON m.brand_id = c.brand_id AND m.partner_id = ? ${PM_JOIN}
       WHERE c.product_id IN (SELECT value FROM json_each(?)) AND c.hidden = 0 AND c.rrp > 0`,
      [p.id, kyivDay(), JSON.stringify([...want.keys()])],
    ));
    if (rows.length !== want.size) throw fail(400, 'Деякі товари більше недоступні — оновіть сторінку каталогу.');
    return rows.map((r) => ({ product_id: r.product_id, name: r.name, article: r.article || '', qty: want.get(r.product_id), price: partnerPrice(r.rrp, marginFor(r, delivery)), rrp: r.rrp }));
  }
  const totalOf = (items) => round2(items.reduce((t, i) => t + round2(i.price * i.qty), 0));
  const itemRows = (orderId, items) => items.map((i) => [
    `INSERT INTO b2b_order_items (order_id, product_id, name, article, qty, price, rrp) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [orderId, i.product_id, i.name, i.article, i.qty, i.price, i.rrp],
  ]);

  // Чернетка закупівлі: менеджери партнера збирають товари (можна в одну спільну — товари додаються),
  // керівник партнера відправляє її нам («Відправити закупівлю»). Чернетки бачить лише команда партнера.
  const isHead = (c) => can(c.get('user'), 'b2b.team');
  // Відправити / оформити / підтвердити закупівлю: керівник, або менеджер, якому керівник це дозволив (b2b_team_send).
  const canSend = async (c, p) => isHead(c) || (can(c.get('user'), 'b2b.order')
    && Boolean(await db.get(`SELECT 1 AS ok FROM b2b_team_send WHERE user_id = ? AND partner_id = ?`, [c.get('user').id, p.id])));
  app.post('/api/b2b/p/orders', async (c) => {
    const p = await myPartner(c);
    const b = await c.req.json();
    const toDraft = parseInt(b.to_draft, 10) || 0;
    if (toDraft) {
      // Додати товари до наявної чернетки (кількості сумуються).
      const d = await orderOf(toDraft, p.id);
      if (d.kind !== 'supply' || d.status !== 'draft') throw fail(400, 'Чернетку вже відправлено або видалено — оновіть сторінку.');
      const have = await db.all(`SELECT product_id, qty FROM b2b_order_items WHERE order_id = ?`, [d.id]);
      const sum = new Map(have.map((i) => [i.product_id, i.qty]));
      const add = (Array.isArray(b.items) ? b.items : []).filter((i) => Number(i.qty) > 0);
      if (!add.length) throw fail(400, 'Вкажіть кількість хоча б одного товару.');
      for (const i of add) sum.set(Number(i.product_id), (sum.get(Number(i.product_id)) || 0) + Math.floor(Number(i.qty)));
      const items = await priceItems(p, [...sum].map(([product_id, qty]) => ({ product_id, qty })), deliveryOf(d.delivery));
      const total = totalOf(items);
      await db.batch([[`DELETE FROM b2b_order_items WHERE order_id = ?`, [d.id]], ...itemRows(d.id, items),
        [`UPDATE b2b_orders SET total = ?, updated_at = ? WHERE id = ?`, [total, nowIso(), d.id]]]);
      const byId = new Map(items.map((i) => [i.product_id, i]));
      await log(d.id, c.get('user'), `додано до чернетки: ${itemsTxt(add.map((a) => ({ ...(byId.get(Number(a.product_id)) || { name: `ID ${a.product_id}` }), qty: Math.floor(Number(a.qty)) })))} — разом у чернетці ${uah(total)}`);
      return c.json({ id: d.id, number: orderNo(d.id), total, draft: true });
    }
    const draft = Boolean(b.draft) || !await canSend(c, p); // менеджер партнера — лише чернетка (якщо відправку менеджерам не дозволено)
    const e = await myEntity(p, b.entity_id);
    const delivery = deliveryOf(b.delivery);
    const ship = delivery === 'warehouse' ? shipToOf(b.ship_to, p) : null; // на свій склад — отримувач, телефон, відділення
    const items = await priceItems(p, b.items, delivery);
    const total = totalOf(items);
    const terms = termsOf(b);
    if (terms === 'postpay' && !(Number(p.postpay_days) > 0)) throw fail(403, 'Відстрочку оплати вам ще не відкрито — зверніться до менеджера.');
    if (!draft) await checkTerms(p, terms, total);
    const payDays = terms === 'postpay' ? Number(p.postpay_days) : 0;
    const now = nowIso();
    // Самовивіз — одразу хто забирає (кур'єр зі списку або вручну).
    const pk = deliveryOf(b.delivery) === 'pickup' ? await resolvePickup(p.id, b.pickup_by, c.get('user')) : null;
    const pkRows = (id) => [
      ...(pk ? [[`UPDATE b2b_orders SET pickup_by = ? WHERE id = ?`, [JSON.stringify(pk), id]], [`UPDATE b2b_partners SET pickup_last = ? WHERE id = ?`, [JSON.stringify(pk), p.id]]] : []),
      ...(ship ? [[`UPDATE b2b_orders SET ship_to = ? WHERE id = ?`, [JSON.stringify(ship), id]], [`UPDATE b2b_partners SET wh_name = ?, wh_phone = ?, wh_address = ? WHERE id = ?`, [ship.name, ship.phone, ship.address, p.id]]] : []),
    ];
    if (draft) {
      const r = await db.run(
        `INSERT INTO b2b_orders (partner_id, kind, status, entity_id, entity, total, comment, created_by, created_at, updated_at, delivery, pay_terms, pay_days) VALUES (?, 'supply', 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [p.id, e.id, entityText(e), total, String(b.comment || '').trim().slice(0, 1000), userName(c.get('user')), now, now, deliveryOf(b.delivery), terms, payDays],
      );
      await db.batch([...itemRows(r.lastId, items), ...pkRows(r.lastId), [`INSERT INTO b2b_order_log (order_id, at, user_name, action) VALUES (?, ?, ?, ?)`, [r.lastId, now, userName(c.get('user')),
        `створено чернетку на ${uah(total)}${pk ? ` (самовивіз, забирає: ${pickupTxt(pk)})` : ''}: ${itemsTxt(items)}`.slice(0, 2000)]]]);
      return c.json({ id: r.lastId, number: orderNo(r.lastId), total, draft: true });
    }
    const r = await db.run(
      `INSERT INTO b2b_orders (partner_id, kind, status, entity_id, entity, total, comment, created_by, created_at, updated_at, delivery, pay_terms, pay_days, author_id) VALUES (?, 'supply', 'invoice_wait', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [p.id, e.id, entityText(e), total, String(b.comment || '').trim().slice(0, 1000), userName(c.get('user')), now, now, deliveryOf(b.delivery), terms, payDays, c.get('user')?.id || null],
    );
    if (pk || ship) await db.batch(pkRows(r.lastId));
    await db.batch([...itemRows(r.lastId, items), siteSnapshot(r.lastId), [`INSERT INTO b2b_order_log (order_id, at, user_name, action) VALUES (?, ?, ?, ?)`,
      [r.lastId, now, userName(c.get('user')), `оформлено закупівлю на ${uah(total)}${deliveryOf(b.delivery) === 'pickup' ? ` (самовивіз${pk ? `, забирає: ${pickupTxt(pk)}` : ''})` : ''}: ${itemsTxt(items)}`.slice(0, 2000)]]]);
    const full = orderText('🆕 Нова закупівля', { id: r.lastId, entity: entityText(e), total, comment: b.comment, delivery: deliveryOf(b.delivery), ship_to: ship ? JSON.stringify(ship) : '', pay_terms: terms, pay_days: payDays, pickup_by: pk ? JSON.stringify(pk) : '' }, p, items)
      + await authorLine(c.get('user')?.id);
    await tgAdmins(`${full}\n\n${link(c, `b2borders/${r.lastId}`)}`);
    await tgGroup(p.id, full);
    await hooks.finRequest?.(r.lastId).catch(() => 0); // запит рахунку в групу «Фінансові питання»
    return c.json({ id: r.lastId, number: orderNo(r.lastId), total });
  });

  // ---------------------------------------------------------------- ліміти й відкрита закупівля
  // Неоплачені закупівлі з передоплатою (з відстрочкою — окремий ліміт відстрочки).
  async function unpaidTotal(partnerId, exceptId = 0) {
    const r = await db.get(`SELECT COALESCE(SUM(total - paid_amount), 0) AS t FROM b2b_orders WHERE partner_id = ? AND kind = 'supply' AND status IN ${UNPAID}
      AND COALESCE(pay_terms, 'prepay') != 'postpay' AND id != ?`, [partnerId, exceptId]);
    return round2(r?.t || 0);
  }
  // Відстрочка оплати: дозволена, якщо адмін задав партнеру кількість днів; ліміт (порожньо — без окремого ліміту);
  // з простроченою оплатою — нових закупівель з відстрочкою не можна.
  async function postpayInfo(p, exceptId = 0) {
    const days = Number(p.postpay_days) || 0;
    const [used, overdue] = await Promise.all([
      db.get(`SELECT COALESCE(SUM(total - paid_amount), 0) AS t FROM b2b_orders WHERE partner_id = ? AND kind = 'supply' AND status IN ${UNPAID}
        AND pay_terms = 'postpay' AND id != ?`, [p.id, exceptId]),
      db.all(`SELECT id, total, paid_amount, due_date, status FROM b2b_orders WHERE partner_id = ? AND kind = 'supply' AND status IN ${DEBT}
        AND due_date != '' AND due_date < ?`, [p.id, today()]),
    ]);
    return { days, limit: Number(p.postpay_limit) > 0 ? Number(p.postpay_limit) : null, used: round2(used?.t || 0),
      overdue: overdue.map((o) => ({ id: o.id, number: orderNo(o.id), due: round2(o.total - o.paid_amount), due_date: o.due_date, days: overdueDays(o) })) };
  }
  async function checkTerms(p, terms, total, exceptId = 0) {
    if (terms !== 'postpay') return checkUnpaid(p, total, exceptId);
    const pi = await postpayInfo(p, exceptId);
    if (!pi.days) throw fail(403, 'Відстрочку оплати вам ще не відкрито — зверніться до менеджера.');
    if (pi.overdue.length) throw fail(400, `Є прострочена оплата (${pi.overdue.map((x) => x.number).join(', ')}) — нові закупівлі з відстрочкою після її оплати.`);
    if (pi.limit != null && pi.used + total > pi.limit + 0.004) {
      throw fail(400, `Ліміт відстрочки — ${uah(pi.limit)}: зараз за відстрочкою ${uah(pi.used)}, нова сума ${uah(total)}.`);
    }
    return null;
  }
  const termsOf = (b, o = null) => (b.pay_terms === undefined ? (o?.pay_terms === 'postpay' ? 'postpay' : 'prepay') : (b.pay_terms === 'postpay' ? 'postpay' : 'prepay'));
  // Нова сума неоплачених закупівель (exceptId — закупівля, що змінюється) не має перевищити ліміт партнера.
  async function checkUnpaid(p, addTotal, exceptId = 0) {
    const lim = limitsOf(p).unpaid;
    const cur = await unpaidTotal(p.id, exceptId);
    if (cur + addTotal > lim + 0.004) {
      throw fail(400, `Ліміт неоплачених закупівель — ${uah(lim)}: зараз неоплачено ${uah(cur)}, нова сума ${uah(addTotal)}. Спершу оплатіть закупівлі або зверніться до менеджера.`);
    }
  }
  // Заборгованість партнера: закупівлі з рахунком без повної оплати — сума, оплачено, залишок, строк, прострочення.
  // + «відвантажено без рахунку»: замовлення клієнтів, уже передані в CRM, із закупівель без рахунку (відкрита / очікує рахунок).
  async function debtOf(partnerId) {
    const [rows, ship] = await Promise.all([
      db.all(`SELECT id, status, total, paid_amount, invoice_no, invoice_date, due_date, pay_terms, created_at FROM b2b_orders
        WHERE partner_id = ? AND kind = 'supply' AND status IN ${DEBT} ORDER BY COALESCE(NULLIF(due_date, ''), invoice_date, created_at), id`, [partnerId]),
      db.all(`SELECT s.id, s.status, COUNT(co.id) AS n, SUM(co.total) AS sum FROM b2b_orders s
        JOIN b2b_orders co ON co.supply_id = s.id AND co.kind = 'client' AND co.status = 'crm'
        WHERE s.partner_id = ? AND s.kind = 'supply' AND s.status IN ${SHIP_NOINV} GROUP BY s.id ORDER BY s.id`, [partnerId]),
    ]);
    const list = rows.map((o) => ({ ...o, number: orderNo(o.id), due: round2(o.total - o.paid_amount), overdue: overdueDays(o) }));
    const shipped = ship.map((s) => ({ id: s.id, number: orderNo(s.id), status: s.status, open: s.status === 'open', orders: s.n, sum: round2(s.sum || 0) }));
    const invoiced = round2(list.reduce((t, o) => t + o.due, 0));
    const shippedTotal = round2(shipped.reduce((t, s) => t + s.sum, 0));
    return { total: round2(invoiced + shippedTotal), invoiced, shippedTotal, overdue: round2(list.filter((o) => o.overdue).reduce((t, o) => t + o.due, 0)), rows: list, shipped };
  }
  const getOpen = (partnerId) => db.get(`SELECT * FROM b2b_orders WHERE partner_id = ? AND kind = 'supply' AND status = 'open' ORDER BY id LIMIT 1`, [partnerId]);
  // Товари відкритої закупівлі = товари її замовлень клієнтів (без скасованих). Порожня — видаляється.
  async function rebuildOpen(supplyId) {
    const s = await db.get(`SELECT id, status FROM b2b_orders WHERE id = ?`, [supplyId]);
    if (!s || s.status !== 'open') return;
    const rows = await db.all(
      `SELECT i.product_id, MAX(i.name) AS name, MAX(i.article) AS article, i.price, MAX(i.rrp) AS rrp, SUM(i.qty) AS qty
       FROM b2b_order_items i JOIN b2b_orders co ON co.id = i.order_id
       WHERE co.supply_id = ? AND co.kind = 'client' AND co.status != 'cancelled' GROUP BY i.product_id, i.price ORDER BY MIN(i.id)`, [s.id],
    );
    if (!rows.length) {
      await db.batch([
        [`DELETE FROM b2b_order_items WHERE order_id = ?`, [s.id]], [`DELETE FROM b2b_order_log WHERE order_id = ?`, [s.id]],
        [`UPDATE b2b_orders SET supply_id = NULL WHERE supply_id = ?`, [s.id]], [`DELETE FROM b2b_orders WHERE id = ?`, [s.id]],
      ]);
      return;
    }
    await db.batch([
      [`DELETE FROM b2b_order_items WHERE order_id = ?`, [s.id]],
      ...itemRows(s.id, rows),
      [`UPDATE b2b_orders SET total = ?, updated_at = ? WHERE id = ?`, [totalOf(rows), nowIso(), s.id]],
    ]);
  }

  app.get('/api/b2b/p/limits', async (c) => {
    const p = await myPartner(c);
    const lim = limitsOf(p);
    const open = await getOpen(p.id);
    const cnt = open ? (await db.get(`SELECT COUNT(*) AS n FROM b2b_orders WHERE supply_id = ? AND kind = 'client' AND status != 'cancelled'`, [open.id])).n : 0;
    const drafts = (await hooks.draftsOf?.(p.id)) || [];
    return c.json({
      can_send: await canSend(c, p), // може відправляти закупівлі (керівник або менеджер з дозволом)
      ttn_by_us: Boolean(p.ttn_by_us), // ТТН створює Ековент — замість ТТН і маркування партнер заповнює отримувача НП
      open: { id: open?.id || null, number: open ? orderNo(open.id) : '', total: open?.total || 0, limit: lim.open, orders: cnt },
      // чернетки закупівель, куди за замовчуванням ідуть замовлення клієнтів без закупівлі (найновіша — першою)
      drafts: drafts.map((d) => ({ id: d.id, number: orderNo(d.id), total: d.total, entity: String(d.entity || '').split('\n')[0].split(',')[0] })),
      unpaid: { total: await unpaidTotal(p.id), limit: lim.unpaid },
      postpay: await postpayInfo(p),
      debt: await debtOf(p.id),
      paused: p.paused ? { note: p.pause_note || '' } : null,
      pickup_last: parsePickup(p.pickup_last), // хто забирав минулого разу — підказка у формі самовивозу
      warehouse: { name: p.wh_name || '', phone: p.wh_phone || '', address: p.wh_address || '' }, // склад партнера — підказка в запиті «на склад»
    });
  });

  // Самовивіз: хто забирає зі складу — вносить партнер (або наш менеджер). Уже передано на склад (LP-CRM) —
  // адмінам нагадування оновити дані в LP-CRM (змінити створене замовлення API не дає).
  async function setPickup(c, o, b) {
    if (o.kind !== 'supply' || deliveryOf(o.delivery) !== 'pickup') throw fail(400, 'Це не самовивіз.');
    if (o.status === 'cancelled') throw fail(400, 'Закупівлю скасовано.');
    const x = await resolvePickup(o.partner_id, b, c.get('user'));
    return storePickup(c, o, x);
  }
  async function storePickup(c, o, x) {
    const prev = parsePickup(o.pickup_by);
    if (prev && pickupTxt(prev) === pickupTxt(x)) return { ok: true, pickup_by: x };
    await db.batch([
      [`UPDATE b2b_orders SET pickup_by = ?, updated_at = ? WHERE id = ?`, [JSON.stringify(x), nowIso(), o.id]],
      [`UPDATE b2b_partners SET pickup_last = ? WHERE id = ?`, [JSON.stringify(x), o.partner_id]],
    ]);
    await log(o.id, c.get('user'), `хто забирає зі складу: ${pickupTxt(x)}${prev ? ` (було: ${pickupTxt(prev)})` : ''}`);
    if (!['draft'].includes(o.status)) {
      const p = await db.get(`SELECT name FROM b2b_partners WHERE id = ?`, [o.partner_id]);
      const inCrm = o.crm_id || o.crm_ext;
      await tgAdmins(`🚗 <b>Самовивіз ${orderNo(o.id)}</b> («${h(p?.name || '')}»): ${prev ? 'змінено, хто забирає' : 'забирає'} — <b>${h(pickupTxt(x))}</b>`
        + `${inCrm ? `\n⚠️ Уже на складі (LP-CRM${o.crm_id ? ` № ${h(o.crm_id)}` : ''}) — оновіть отримувача там вручну.` : ''}\n${link(c, `b2borders/${o.id}`)}`);
    }
    return { ok: true, pickup_by: x };
  }
  // Кур'єри партнера (хто забирає самовивіз): список, додати, змінити, прибрати.
  const courierIn = (b) => { const x = pickupIn(b); return { name: x.name, phone: x.phone, note: x.note }; };
  app.get('/api/b2b/p/couriers', async (c) => {
    const p = await myPartner(c);
    return c.json(await db.all(`SELECT id, name, phone, note, created_by, created_at FROM b2b_couriers WHERE partner_id = ? AND active = 1 ORDER BY name`, [p.id]));
  });
  app.get('/api/b2b/partners/:id/couriers', async (c) => {
    need(c, 'b2b.admin');
    return c.json(await db.all(`SELECT id, name, phone, note FROM b2b_couriers WHERE partner_id = ? AND active = 1 ORDER BY name`, [c.req.param('id')]));
  });
  app.post('/api/b2b/p/couriers', async (c) => {
    const p = await myPartner(c);
    if (!can(c.get('user'), 'b2b.order')) throw fail(403, 'Недостатньо прав.');
    const x = courierIn(await c.req.json());
    if (await db.get(`SELECT id FROM b2b_couriers WHERE partner_id = ? AND phone = ? AND active = 1`, [p.id, x.phone])) throw fail(400, 'Кур’єр із цим телефоном уже є в списку.');
    if ((await db.get(`SELECT COUNT(*) AS n FROM b2b_couriers WHERE partner_id = ? AND active = 1`, [p.id])).n >= 50) throw fail(400, 'У списку вже 50 кур’єрів — приберіть тих, хто більше не забирає.');
    const r = await db.run(`INSERT INTO b2b_couriers (partner_id, name, phone, note, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)`, [p.id, x.name, x.phone, x.note, userName(c.get('user')), nowIso()]);
    return c.json({ id: r.lastId });
  });
  app.put('/api/b2b/p/couriers/:id', async (c) => {
    const p = await myPartner(c);
    if (!can(c.get('user'), 'b2b.order')) throw fail(403, 'Недостатньо прав.');
    const x = courierIn(await c.req.json());
    const r = await db.run(`UPDATE b2b_couriers SET name = ?, phone = ?, note = ? WHERE id = ? AND partner_id = ? AND active = 1`, [x.name, x.phone, x.note, c.req.param('id'), p.id]);
    if (!r.changes) throw fail(404, 'Кур’єра не знайдено.');
    return c.json({ ok: true });
  });
  app.delete('/api/b2b/p/couriers/:id', async (c) => {
    const p = await myPartner(c);
    if (!can(c.get('user'), 'b2b.order')) throw fail(403, 'Недостатньо прав.');
    await db.run(`UPDATE b2b_couriers SET active = 0 WHERE id = ? AND partner_id = ?`, [c.req.param('id'), p.id]);
    return c.json({ ok: true });
  });
  app.put('/api/b2b/p/orders/:id/pickup', async (c) => {
    const p = await myPartner(c);
    if (!can(c.get('user'), 'b2b.order')) throw fail(403, 'Недостатньо прав.');
    return c.json(await setPickup(c, await orderOf(c.req.param('id'), p.id), await c.req.json()));
  });
  app.put('/api/b2b/orders/:id/pickup', async (c) => {
    need(c, 'b2b.admin');
    return c.json(await setPickup(c, await orderOf(c.req.param('id')), await c.req.json()));
  });

  // «Сформувати рахунок»: відкрита закупівля → звичайна («Очікує рахунок») на обрану юрособу.
  app.post('/api/b2b/p/open/form', async (c) => {
    const p = await myPartner(c);
    const open = await getOpen(p.id);
    if (!open) throw fail(400, 'Відкритої закупівлі немає.');
    const b = await c.req.json();
    const e = await myEntity(p, b.entity_id);
    const now = nowIso();
    const claim = await db.run(`UPDATE b2b_orders SET status = 'invoice_wait', entity_id = ?, entity = ?, comment = ?, updated_at = ? WHERE id = ? AND status = 'open'`,
      [e.id, entityText(e), String(b.comment || '').trim().slice(0, 1000), now, open.id]);
    if (!claim.changes) throw fail(409, 'Закупівлю вже сформовано — оновіть сторінку.');
    await db.batch([siteSnapshot(open.id)]);
    await log(open.id, c.get('user'), `сформовано рахунок на відкриту закупівлю: ${uah(open.total)}, юрособа ${e.name}`);
    const items = await db.all(`SELECT product_id, name, article, qty, price FROM b2b_order_items WHERE order_id = ? ORDER BY id`, [open.id]);
    const full = orderText('🆕 Сформовано закупівлю (з замовлень клієнтів)', { id: open.id, entity: entityText(e), total: open.total, comment: b.comment }, p, items);
    await tgAdmins(`${full}\n\n${link(c, `b2borders/${open.id}`)}`);
    await tgGroup(p.id, full);
    await hooks.finRequest?.(open.id).catch(() => 0);
    return c.json({ ok: true, id: open.id, number: orderNo(open.id) });
  });

  // Те саме з нашого боку: адмін формує відкриту закупівлю на юрособу партнера (і, за потреби, з відстрочкою оплати).
  app.post('/api/b2b/orders/:id/form', async (c) => {
    need(c, 'b2b.admin');
    const open = await orderOf(c.req.param('id'));
    if (open.kind !== 'supply' || open.status !== 'open') throw fail(400, 'Це не відкрита закупівля — її вже сформовано.');
    const p = await db.get(`SELECT * FROM b2b_partners WHERE id = ?`, [open.partner_id]);
    const b = await c.req.json().catch(() => ({}));
    const e = await db.get(`SELECT * FROM b2b_entities WHERE id = ? AND partner_id = ? AND active = 1`, [b.entity_id, p.id]);
    if (!e) throw fail(400, 'Оберіть юрособу партнера (якщо їх немає — партнер додає юрособу в кабінеті, «Мої юрособи»).');
    const terms = b.pay_terms === 'postpay' ? 'postpay' : 'prepay';
    const payDays = terms === 'postpay' ? parseInt(b.pay_days, 10) || 0 : 0;
    if (terms === 'postpay' && !(payDays >= 1 && payDays <= 90)) throw fail(400, 'Відстрочка — від 1 до 90 днів.');
    const comment = b.comment === undefined ? (open.comment || '') : String(b.comment).trim().slice(0, 1000);
    const claim = await db.run(`UPDATE b2b_orders SET status = 'invoice_wait', entity_id = ?, entity = ?, comment = ?, pay_terms = ?, pay_days = ?, updated_at = ? WHERE id = ? AND status = 'open'`,
      [e.id, entityText(e), comment, terms, payDays, nowIso(), open.id]);
    if (!claim.changes) throw fail(409, 'Закупівлю вже сформовано — оновіть сторінку.');
    await db.batch([siteSnapshot(open.id)]);
    await log(open.id, c.get('user'), `менеджер сформував закупівлю із замовлень клієнтів: ${uah(open.total)}, юрособа ${e.name}${terms === 'postpay' ? `, відстрочка ${payDays} дн.` : ''}`);
    const items = await db.all(`SELECT product_id, name, article, qty, price FROM b2b_order_items WHERE order_id = ? ORDER BY id`, [open.id]);
    const full = orderText('🆕 Сформовано закупівлю (з замовлень клієнтів)', { id: open.id, entity: entityText(e), total: open.total, comment, pay_terms: terms, pay_days: payDays }, p, items);
    await tgPartner(p.id, `${full}\n\nЗакупівлю сформував наш менеджер — рахунок надійде сюди.\n${link(c, `porders/${open.id}`)}`);
    await tgGroup(p.id, full);
    await hooks.finRequest?.(open.id).catch(() => 0);
    return c.json({ ok: true, id: open.id, number: orderNo(open.id) });
  });

  async function orderOf(id, partnerId = null) {
    const o = await db.get(`SELECT * FROM b2b_orders WHERE id = ? ${partnerId ? 'AND partner_id = ?' : ''}`, partnerId ? [id, partnerId] : [id]);
    if (!o) throw fail(404, 'Замовлення не знайдено.');
    return o;
  }
  // Запит партнера на зміну способу отримання (b2b_orders.delivery_req, JSON) — чинним стає лише після підтвердження менеджера.
  // Діє, поки закупівля в роботі й не передана в LP-CRM; інакше запит вважаємо знятим.
  const REQ_STATUSES = ['invoice_wait', 'pay_wait', 'partial', 'paid'];
  const deliveryReq = (o) => {
    if (!o.delivery_req || o.kind !== 'supply' || !REQ_STATUSES.includes(o.status) || o.crm_id || o.crm_ext) return null;
    try {
      const x = JSON.parse(o.delivery_req);
      if (!DELIVERY[x?.delivery]) return null;
      return { from: x.from === 'admin' ? 'admin' : 'partner', delivery: x.delivery, delivery_name: DELIVERY[x.delivery], ship_to: x.delivery === 'warehouse' ? parseShipTo(JSON.stringify(x.ship_to || null)) : null,
        pickup_by: x.delivery === 'pickup' ? parsePickup(x.pickup_by) : null, by: String(x.by || ''), at: String(x.at || ''),
        total_now: Number.isFinite(x.total_now) ? x.total_now : null, total_new: Number.isFinite(x.total_new) ? x.total_new : null, kept: Number(x.kept) || 0 };
    } catch { return null; }
  };
  const deliveryLine = (delivery, ship, pk) => `${DELIVERY[delivery]}${delivery === 'warehouse' && ship ? `: ${[ship.name, ship.phone, ship.address].filter(Boolean).join(', ')}` : ''}${delivery === 'pickup' && pk ? `; забирає ${pickupTxt(pk)}` : ''}`;
  // Чи можна зараз змінити спосіб отримання (однаково для менеджера й для запиту партнера).
  async function deliveryGuard(o, delivery) {
    if (o.crm_ext || o.crm_id) throw fail(400, 'Закупівлю вже передано в LP-CRM на відправку — спосіб отримання не змінити.');
    if (delivery !== 'np' && await db.get(`SELECT id FROM b2b_orders WHERE supply_id = ? AND kind = 'client' AND status != 'cancelled' LIMIT 1`, [o.id])) {
      throw fail(400, 'З цієї закупівлі вже є замовлення клієнтів — спершу скасуйте їх, потім ставте самовивіз або відправку на склад.');
    }
  }
  const publicOrder = (o) => {
    const out = { ...o, number: orderNo(o.id), status_name: ANY_STATUS[o.status] || o.status };
    delete out.site_stock; // службове: наявність на момент оформлення (віддається в товарах — site_was)
    if (o.kind === 'supply') { out.delivery = deliveryOf(o.delivery); out.delivery_name = DELIVERY[out.delivery]; out.ship_to = parseShipTo(o.ship_to); out.pickup_by = parsePickup(o.pickup_by); out.delivery_req = deliveryReq(o); }
    if (o.kind === 'supply' && ['partial', 'pay_wait'].includes(o.status)) out.due = round2(o.total - (o.paid_amount || 0));
    if (o.kind === 'supply' && o.status === 'partial') out.status_name = `Частково оплачено · ще ${uah(out.due)}`;
    if (o.kind === 'supply' && o.closed) { out.closed = true; out.status_name = `${out.status_name} · Закрито`; }
    if (o.kind === 'supply') {
      out.pay_terms = o.pay_terms === 'postpay' ? 'postpay' : 'prepay';
      out.overdue = overdueDays(o);
      if (out.overdue) out.status_name = `${out.status_name} · прострочено ${out.overdue} дн.`;
    }
    if (o.kind === 'client') {
      let pend = null;
      if (o.pending) { try { const x = JSON.parse(o.pending); pend = { changes: x.changes || [], by: x.by || '', at: x.at || '', crm_old: x.crm_old || '' }; } catch { pend = { changes: [] }; } }
      out.pending = pend;
    }
    if (o.kind === 'client') { out.np = (() => { try { return o.np_recipient ? JSON.parse(o.np_recipient) : null; } catch { return null; } })(); out.np_meta = (() => { try { return o.np_meta && !String(o.np_meta).startsWith('creating:') ? JSON.parse(o.np_meta) : null; } catch { return null; } })(); delete out.np_recipient; delete out.np_doc_ref; }
    if (o.kind === 'client') Object.assign(out, { no_supply: !o.supply_id || o.supply_status === 'open', open_supply: o.supply_status === 'open', draft_supply: o.supply_status === 'draft', pay: payState(o), pay_name: PAY_NAME[payState(o)], supply_number: o.supply_id ? orderNo(o.supply_id) : '' });
    return out;
  };
  // Залишок товарів закупівлі для замовлень клієнтів (без скасованих; exceptId — замовлення, що зараз змінюється).
  // Товар може стояти в закупівлі кількома рядками з різною ціною (менеджер додав ще одиниці за іншою ціною).
  // Залишок рахуємо по товару загалом; ціна наступних одиниць для замовлень клієнтів — з рядків по черзі.
  function linePrice(lines, from, n) {
    let skip = Math.max(0, from || 0); let got = 0; let sum = 0; let rrp = null;
    const need = Math.max(1, n || 1);
    for (const l of lines) {
      const off = Math.min(skip, l.qty); skip -= off;
      const take = Math.min(l.qty - off, need - got);
      if (take <= 0) continue;
      if (rrp === null) rrp = l.rrp;
      sum += take * l.price; got += take;
      if (got >= need) break;
    }
    if (!got) { const l = lines[lines.length - 1] || {}; return { price: l.price, rrp: l.rrp }; } // понад залишок — ціна останнього рядка
    return { price: round2(sum / got), rrp };
  }
  // Рядки закупівлі → по одному на товар: qty — разом, used — розписано на замовлення клієнтів, price — ціна наступної одиниці.
  function aggLines(rows) {
    const m = new Map();
    for (const r of rows) {
      const a = m.get(r.product_id);
      if (a) { a.qty += r.qty; a.lines.push({ qty: r.qty, price: r.price, rrp: r.rrp }); } else m.set(r.product_id, { ...r, lines: [{ qty: r.qty, price: r.price, rrp: r.rrp }] });
    }
    return [...m.values()].map((a) => {
      const used = Number(a.used) || 0;
      const next = linePrice(a.lines, used, 1);
      return { ...a, used, left: a.qty - used, price: next.price, rrp: next.rrp };
    });
  }
  async function supplyLeft(supplyId, exceptId = 0) {
    return db.all(
      `SELECT i.product_id, i.name, i.article, i.price, i.rrp, i.qty,
        COALESCE((SELECT SUM(ci.qty - COALESCE(ci.restocked, 0)) FROM b2b_order_items ci JOIN b2b_orders co ON co.id = ci.order_id
          WHERE co.supply_id = i.order_id AND co.kind = 'client' AND co.status != 'cancelled' AND co.id != ? AND ci.product_id = i.product_id), 0) AS used,
        COALESCE((SELECT SUM(ci.restocked) FROM b2b_order_items ci JOIN b2b_orders co ON co.id = ci.order_id
          WHERE co.supply_id = i.order_id AND co.kind = 'client' AND co.status != 'cancelled' AND ci.product_id = i.product_id), 0) AS restocked
       FROM b2b_order_items i WHERE i.order_id = ? ORDER BY i.id`, [exceptId, supplyId],
    ).then(aggLines);
  }
  // partner — для кабінету партнера (наявність із сайту партнеру можна вимкнути в налаштуваннях).
  async function orderDetail(o, { partner = false } = {}) {
    if (o.kind === 'client' && o.supply_id && o.supply_status === undefined) {
      o = { ...o, supply_status: (await db.get(`SELECT status FROM b2b_orders WHERE id = ?`, [o.supply_id]))?.status || '' };
    }
    const [items, files, history, clients] = await Promise.all([
      db.all(`SELECT i.product_id, i.name, i.article, i.qty, i.price, i.rrp, COALESCE(i.restocked, 0) AS restocked, ${siteCols(partner)}
        FROM b2b_order_items i LEFT JOIN b2b_catalog c ON c.product_id = i.product_id ${SITE_JOIN} WHERE i.order_id = ? ORDER BY i.id`, [o.id]),
      db.all(`SELECT f.id, f.kind, f.name, f.mime, f.size, f.created_by, f.created_at, f.doc_type, f.ttn, t.name AS doc_name
        FROM b2b_files f LEFT JOIN b2b_doc_types t ON t.id = f.doc_type WHERE f.order_id = ? ORDER BY f.id`, [o.id]),
      db.all(`SELECT at, user_name, action FROM b2b_order_log WHERE order_id = ? ORDER BY id DESC LIMIT 100`, [o.id]),
      o.kind === 'supply' ? db.all(`SELECT id, status, client_name, total, created_at, restock_state FROM b2b_orders WHERE supply_id = ? AND kind = 'client' ORDER BY id DESC`, [o.id]) : [],
    ]);
    const out = { order: publicOrder(o), items, files: files.map((f) => ({ ...f, kind_name: f.doc_name || FILE_KIND[f.kind] || f.kind })), history };
    // Для нас: чи був товар у наявності на сайті, коли партнер оформив закупівлю.
    if (!partner && o.site_stock) {
      let was = {};
      try { was = JSON.parse(o.site_stock) || {}; } catch { /* пошкоджений запис — без позначок */ }
      for (const i of items) i.site_was = was[i.product_id] ?? null;
    }
    if (o.kind === 'supply') {
      out.clients = clients.map((x) => ({ ...x, number: orderNo(x.id), status_name: CLIENT_STATUS[x.status] || x.status }));
      out.left = clients.length ? await supplyLeft(o.id) : aggLines(items.map((i) => ({ ...i, used: 0 })));
      if (!['open', 'cancelled'].includes(o.status) && out.left.length && out.left.every((l) => l.left <= 0)) out.order = publicOrder({ ...o, closed: 1 });
    }
    return out;
  }

  app.get('/api/b2b/p/orders', async (c) => {
    const p = await myPartner(c);
    const f = listFilter(c);
    const st = c.req.query('status');
    if (st === 'closed') f.where.push(CLOSED_SQL);
    else if (st && ORDER_STATUS[st]) { f.where.push('o.status = ?'); f.params.push(st); }
    const rows = await db.all(
      `SELECT o.*, (SELECT COUNT(*) FROM b2b_files f WHERE f.order_id = o.id) AS files, ${CLOSED_SQL} AS closed FROM b2b_orders o
       WHERE o.partner_id = ? AND o.kind = 'supply' ${f.where.map((w) => `AND ${w}`).join(' ')} ORDER BY o.id DESC LIMIT 300`, [p.id, ...f.params],
    );
    return c.json({ rows: rows.map(publicOrder), statuses: LIST_STATUSES });
  });

  app.get('/api/b2b/p/orders/:id', async (c) => {
    const p = await myPartner(c);
    const o = await orderOf(c.req.param('id'), p.id);
    if (o.kind !== 'supply') throw fail(404, 'Замовлення не знайдено.');
    return c.json({ ...await orderDetail(o, { partner: true }), can_send: await canSend(c, p) });
  });

  // Зміна закупівлі партнером — доки бухгалтер не вніс рахунок. Ціни перераховуються за поточними.
  app.put('/api/b2b/p/orders/:id', async (c) => {
    const p = await myPartner(c);
    const o = await orderOf(c.req.param('id'), p.id);
    if (o.kind !== 'supply') throw fail(404, 'Замовлення не знайдено.');
    if (o.status === 'confirm') throw fail(400, 'Цю закупівлю підготував менеджер — підтвердіть її або відхиліть; змінити склад може менеджер.');
    if (!['invoice_wait', 'draft'].includes(o.status)) throw fail(400, 'Рахунок уже виставлено — змінити замовлення може лише менеджер.');
    const isDraft = o.status === 'draft';
    const b = await c.req.json();
    if (await db.get(`SELECT product_id FROM b2b_order_items WHERE order_id = ? GROUP BY product_id HAVING COUNT(*) > 1 LIMIT 1`, [o.id])) {
      throw fail(400, 'У закупівлі є товар у кількох рядках з різною ціною — змінити її може лише менеджер. Напишіть йому, що потрібно змінити.');
    }
    const e = await myEntity(p, b.entity_id ?? o.entity_id);
    const delivery = b.delivery === undefined ? deliveryOf(o.delivery) : deliveryOf(b.delivery);
    const ship = delivery === 'warehouse' ? (b.ship_to ? shipToOf(b.ship_to, p) : parseShipTo(o.ship_to) || shipToOf(null, p)) : null;
    const items = await priceItems(p, b.items, delivery);
    const total = totalOf(items);
    const terms = termsOf(b, o);
    if (terms === 'postpay' && !(Number(p.postpay_days) > 0)) throw fail(403, 'Відстрочку оплати вам ще не відкрито — зверніться до менеджера.');
    if (!isDraft) await checkTerms(p, terms, total, o.id);
    const payDays = terms === 'postpay' ? (o.pay_terms === 'postpay' && o.pay_days ? o.pay_days : Number(p.postpay_days)) : 0;
    // Не менше, ніж уже розписано на замовлення клієнтів.
    const want = new Map(items.map((i) => [i.product_id, i.qty]));
    const left = await supplyLeft(o.id);
    for (const r of left) {
      if (r.used > (want.get(r.product_id) || 0)) throw fail(400, `«${r.name}»: на замовлення клієнтів уже розписано ${r.used} шт. — менше зменшити не можна.`);
    }
    const wasItems = await db.all(`SELECT product_id, name, qty, price FROM b2b_order_items WHERE order_id = ? ORDER BY id`, [o.id]);
    if (delivery !== 'np' && left.some((r) => r.used > 0)) throw fail(400, `З цієї закупівлі вже є замовлення клієнтів — ${delivery === 'pickup' ? 'самовивіз' : 'відправка на ваш склад'} неможлив${delivery === 'pickup' ? 'ий' : 'а'}.`);
    const pk = delivery === 'pickup' ? await resolvePickup(p.id, b.pickup_by, c.get('user'), { required: !parsePickup(o.pickup_by) }) : null;
    await db.batch([
      [`DELETE FROM b2b_order_items WHERE order_id = ?`, [o.id]],
      ...itemRows(o.id, items),
      ...(isDraft ? [] : [siteSnapshot(o.id)]),
      [`UPDATE b2b_orders SET entity_id = ?, entity = ?, total = ?, comment = ?, delivery = ?, ship_to = ?, pay_terms = ?, pay_days = ?, updated_at = ? WHERE id = ?`,
        [e.id, entityText(e), total, String(b.comment ?? o.comment ?? '').trim().slice(0, 1000), delivery, ship ? JSON.stringify(ship) : '', terms, payDays, nowIso(), o.id]],
      ...(ship ? [[`UPDATE b2b_partners SET wh_name = ?, wh_phone = ?, wh_address = ? WHERE id = ?`, [ship.name, ship.phone, ship.address, p.id]]] : []),
    ]);
    await log(o.id, c.get('user'), `змінено ${isDraft ? 'чернетку' : 'закупівлю'}: ${itemsDiff(wasItems, items)} — разом ${uah(total)}`);
    if (pk) await storePickup(c, { ...o, delivery }, pk);
    if (isDraft) return c.json({ ok: true, total });
    const full = orderText('✏️ Змінено закупівлю', { id: o.id, entity: entityText(e), total, comment: b.comment ?? o.comment, delivery, pay_terms: terms, pay_days: payDays }, p, items);
    await tgAdmins(`${full}\n\n${link(c, `b2borders/${o.id}`)}`);
    await hooks.finRequest?.(o.id, 'changed').catch(() => 0);
    return c.json({ ok: true, total });
  });

  // Чернетку відправляє керівник партнера або наш адмін: тепер це звичайна закупівля («Очікує рахунок»), з усіма сповіщеннями.
  app.post('/api/b2b/p/orders/:id/send', async (c) => {
    const p = await myPartner(c);
    if (!await canSend(c, p)) throw fail(403, 'Відправити закупівлю може лише керівник вашої команди (або попросіть його дозволити це менеджерам у «Налаштуваннях»).');
    return c.json(await sendDraft(c, p, await orderOf(c.req.param('id'), p.id)));
  });
  app.post('/api/b2b/orders/:id/send', async (c) => {
    need(c, 'b2b.admin');
    const o = await orderOf(c.req.param('id'));
    const p = await db.get(`SELECT * FROM b2b_partners WHERE id = ?`, [o.partner_id]);
    return c.json(await sendDraft(c, p, o));
  });
  async function sendDraft(c, p, o) {
    if (o.kind !== 'supply' || o.status !== 'draft') throw fail(400, 'Це не чернетка — її вже відправлено.');
    const items = await db.all(`SELECT product_id, name, article, qty, price FROM b2b_order_items WHERE order_id = ? ORDER BY id`, [o.id]);
    if (!items.length) throw fail(400, 'Чернетка порожня — додайте товари.');
    if (deliveryOf(o.delivery) === 'pickup' && !parsePickup(o.pickup_by)) throw fail(400, 'Самовивіз: спершу вкажіть, хто забирає зі складу («Змінити» або картка «Хто забирає»).');
    const e = await myEntity(p, o.entity_id).catch(() => { throw fail(400, 'Юрособу чернетки видалено — оберіть іншу («Змінити»).'); });
    await checkTerms(p, o.pay_terms === 'postpay' ? 'postpay' : 'prepay', o.total, o.id);
    const claim = await db.run(`UPDATE b2b_orders SET status = 'invoice_wait', entity = ?, created_at = ?, updated_at = ?, author_id = ? WHERE id = ? AND status = 'draft'`, [entityText(e), nowIso(), nowIso(), c.get('user')?.id || null, o.id]);
    if (!claim.changes) throw fail(409, 'Чернетку вже відправлено.');
    await db.batch([siteSnapshot(o.id)]);
    await log(o.id, c.get('user'), `відправлено закупівлю на ${uah(o.total)}: ${itemsTxt(items)}`);
    const full = orderText('🆕 Нова закупівля', { id: o.id, entity: entityText(e), total: o.total, comment: o.comment, delivery: o.delivery, pay_terms: o.pay_terms, pay_days: o.pay_days, pickup_by: o.pickup_by }, p, items)
      + await authorLine(c.get('user')?.id);
    await tgAdmins(`${full}\n\n${link(c, `b2borders/${o.id}`)}`);
    await tgGroup(p.id, full);
    await hooks.finRequest?.(o.id).catch(() => 0);
    return { ok: true, id: o.id, number: orderNo(o.id) };
  }

  app.post('/api/b2b/p/orders/:id/cancel', async (c) => {
    const p = await myPartner(c);
    const o = await orderOf(c.req.param('id'), p.id);
    if (o.kind !== 'supply') throw fail(404, 'Замовлення не знайдено.');
    if (o.status === 'draft') { // чернетку — видаляємо (у кошик: видно, хто видалив)
      // її замовлення клієнтів повертаються «без закупівлі» — у відкриту закупівлю
      const moved = (await hooks.detachDraft?.(o, c.get('user'))) || 0;
      await hooks.toTrash(await orderOf(o.id, p.id), c.get('user'), { byPartner: true });
      return c.json({ ok: true, deleted: true, moved });
    }
    if (o.status === 'confirm') { // закупівля від менеджера — партнер відхиляє
      const claim = await db.run(`UPDATE b2b_orders SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'confirm'`, [nowIso(), o.id]);
      if (!claim.changes) throw fail(409, 'Закупівлю вже підтверджено або скасовано — оновіть сторінку.');
      const why = String((await c.req.json().catch(() => ({}))).reason || '').trim().slice(0, 300);
      await log(o.id, c.get('user'), `партнер відхилив закупівлю${why ? `: ${why}` : ''}`);
      await tgAdmins(`❌ «${h(p.name)}» <b>відхилив</b> закупівлю ${orderNo(o.id)} на ${uah(o.total)}${why ? `\nПричина: ${h(why)}` : ''}\n${link(c, `b2borders/${o.id}`)}`);
      return c.json({ ok: true });
    }
    if (o.status !== 'invoice_wait') throw fail(400, 'Рахунок уже виставлено — скасувати замовлення може лише менеджер.');
    if (Number(o.paid_amount) > 0) throw fail(400, 'За закупівлею вже є оплата — скасувати її може лише менеджер.');
    if (await db.get(`SELECT id FROM b2b_orders WHERE supply_id = ? AND kind = 'client' AND status != 'cancelled' LIMIT 1`, [o.id])) {
      throw fail(400, 'З цієї закупівлі вже є замовлення клієнтів — спершу скасуйте їх.');
    }
    const gone = await db.run(`UPDATE b2b_orders SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'invoice_wait'`, [nowIso(), o.id]);
    if (!gone.changes) throw fail(409, 'Закупівля щойно змінилася — оновіть сторінку.');
    await log(o.id, c.get('user'), 'партнер скасував замовлення');
    await tgAdmins(`❌ <b>Скасовано закупівлю ${orderNo(o.id)}</b> («${h(p.name)}»)\n${link(c, `b2borders/${o.id}`)}`);
    await hooks.finClosed?.(o.id, '❌ скасовано партнером').catch(() => 0);
    return c.json({ ok: true });
  });

  // ================================================================ ЗАКУПІВЛЯ ВІД НАС (адмін створює → партнер підтверджує)
  // Адмін обирає партнера (бренди й маржа — його), товари й кількість, оплату (передоплата / відстрочка N днів, ліміти не
  // перевіряються — це наше рішення), отримання (на склад партнера — уся закупівля одним замовленням LP-CRM; клієнтам; самовивіз).
  // Партнер отримує сповіщення (особисто й у групу) і підтверджує, обираючи юрособу для рахунку, — далі звичайний шлях.
  const clean = (v, n) => String(v ?? '').trim().slice(0, n);
  function shipToOf(b, p) {
    const x = b && typeof b === 'object' ? b : {};
    const r = { name: clean(x.name ?? p?.wh_name, 120), phone: clean(x.phone ?? p?.wh_phone, 40).replace(/[^\d+]/g, ''), address: clean(x.address ?? p?.wh_address, 300) };
    if (!r.name || !r.address) throw fail(400, 'Склад партнера: вкажіть отримувача (ПІБ) і адресу — місто й відділення Нової пошти.');
    if (!/^\+?\d{10,13}$/.test(r.phone)) throw fail(400, 'Склад партнера: телефон отримувача — 10–12 цифр.');
    return r;
  }
  app.get('/api/b2b/partners/:id/supply-options', async (c) => {
    need(c, 'b2b.admin');
    const p = await db.get(`SELECT * FROM b2b_partners WHERE id = ? AND COALESCE(deleted_at, '') = ''`, [c.req.param('id')]);
    if (!p) throw fail(404, 'Партнера не знайдено.');
    const [rows, brands, ents] = await Promise.all([
      db.all(`SELECT c.product_id, c.name, c.article, c.rrp, c.brand_id, ${PM_COLS} FROM b2b_margins m JOIN b2b_catalog c ON c.brand_id = m.brand_id ${PM_JOIN}
        WHERE m.partner_id = ? AND c.hidden = 0 AND c.rrp > 0 ORDER BY c.name`, [kyivDay(), p.id]),
      db.all(`SELECT id, name FROM an_brands`).catch(() => []),
      db.get(`SELECT COUNT(*) AS n FROM b2b_entities WHERE partner_id = ? AND active = 1`, [p.id]),
    ]);
    const bn = new Map(brands.map((b) => [b.id, b.name]));
    const used = new Map();
    for (const r of rows) used.set(r.brand_id, { id: r.brand_id, name: bn.get(r.brand_id) || 'Інші', margin: r.margin, products: (used.get(r.brand_id)?.products || 0) + 1 });
    return c.json({
      partner: { id: p.id, name: p.name, active: !!p.active, paused: !!p.paused, postpay_days: Number(p.postpay_days) || 0, tg_group: !!p.tg_group, entities: ents?.n || 0,
        warehouse: { name: p.wh_name || '', phone: p.wh_phone || '', address: p.wh_address || '' } },
      brands: [...used.values()].sort((a, b) => a.name.localeCompare(b.name, 'uk')),
      products: rows.map((r) => ({ product_id: r.product_id, name: r.name, article: r.article || '', brand_id: r.brand_id, rrp: r.rrp, margin: r.margin, price: partnerPrice(r.rrp, r.margin),
        margin_wh: r.margin_wh, price_wh: partnerPrice(r.rrp, r.margin_wh) })),
      wh_price: [...WH_PRICE], // способи отримання з ціною «на склад партнера»
    });
  });
  app.post('/api/b2b/orders', async (c) => {
    need(c, 'b2b.admin');
    const b = await c.req.json();
    const p = await db.get(`SELECT * FROM b2b_partners WHERE id = ? AND COALESCE(deleted_at, '') = ''`, [parseInt(b.partner_id, 10) || 0]);
    if (!p) throw fail(400, 'Оберіть партнера.');
    if (!p.active) throw fail(400, 'Кабінет партнера вимкнено — він не зможе підтвердити закупівлю.');
    const delivery = deliveryOf(b.delivery);
    const items = await priceItems(p, b.items, delivery);
    const total = totalOf(items);
    const terms = b.pay_terms === 'postpay' ? 'postpay' : 'prepay';
    const payDays = terms === 'postpay' ? parseInt(b.pay_days, 10) || 0 : 0;
    if (terms === 'postpay' && !(payDays >= 1 && payDays <= 90)) throw fail(400, 'Відстрочка — від 1 до 90 днів.');
    const ship = delivery === 'warehouse' ? shipToOf(b.ship_to, p) : null;
    const now = nowIso();
    const u = c.get('user');
    const r = await db.run(
      `INSERT INTO b2b_orders (partner_id, kind, status, entity_id, entity, total, comment, created_by, created_at, updated_at, delivery, pay_terms, pay_days, ship_to)
       VALUES (?, 'supply', 'confirm', NULL, '', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [p.id, total, clean(b.comment, 1000), userName(u), now, now, delivery, terms, payDays, ship ? JSON.stringify(ship) : ''],
    );
    await db.batch([...itemRows(r.lastId, items),
      [`INSERT INTO b2b_order_log (order_id, at, user_name, action) VALUES (?, ?, ?, ?)`, [r.lastId, now, userName(u),
        `менеджер створив закупівлю на ${uah(total)} (${terms === 'postpay' ? `відстрочка ${payDays} дн.` : 'передоплата'}; ${DELIVERY[delivery]}) — чекає підтвердження партнера: ${itemsTxt(items)}`.slice(0, 2000)]],
      ...(ship ? [[`UPDATE b2b_partners SET wh_name = ?, wh_phone = ?, wh_address = ? WHERE id = ?`, [ship.name, ship.phone, ship.address, p.id]]] : [])]);
    const o = { id: r.lastId, entity: 'партнер обере при підтвердженні', total, comment: b.comment, delivery, pay_terms: terms, pay_days: payDays, ship_to: ship ? JSON.stringify(ship) : '' };
    const full = orderText('📝 Ми підготували для вас закупівлю', o, p, items);
    const ask = `\n\n👉 <b>Підтвердіть</b> її в кабінеті партнера (оберіть юрособу для рахунку) або відхиліть:\n${link(c, `porders/${r.lastId}`)}`;
    await tgPartner(p.id, `${full}${ask}`);
    await tgGroup(p.id, `${full}${ask}`);
    return c.json({ id: r.lastId, number: orderNo(r.lastId), total });
  });
  // Партнер (керівник команди) підтверджує закупівлю від менеджера: юрособа → «Очікує рахунок», запит рахунку.
  app.post('/api/b2b/p/orders/:id/confirm', async (c) => {
    const p = await myPartner(c);
    if (!await canSend(c, p)) throw fail(403, 'Підтвердити закупівлю може керівник вашої команди.');
    const o = await orderOf(c.req.param('id'), p.id);
    if (o.kind !== 'supply' || o.status !== 'confirm') throw fail(400, 'Цю закупівлю вже підтверджено або скасовано — оновіть сторінку.');
    const b = await c.req.json().catch(() => ({}));
    const e = await myEntity(p, b.entity_id);
    const now = nowIso();
    const claim = await db.run(`UPDATE b2b_orders SET status = 'invoice_wait', entity_id = ?, entity = ?, updated_at = ? WHERE id = ? AND status = 'confirm'`, [e.id, entityText(e), now, o.id]);
    if (!claim.changes) throw fail(409, 'Закупівлю вже підтверджено.');
    await db.batch([siteSnapshot(o.id)]);
    await log(o.id, c.get('user'), `партнер підтвердив закупівлю; рахунок на ${e.name}`);
    const items = await db.all(`SELECT product_id, name, article, qty, price FROM b2b_order_items WHERE order_id = ? ORDER BY id`, [o.id]);
    const full = orderText('✅ Партнер підтвердив закупівлю', { ...o, entity: entityText(e) }, p, items);
    await tgAdmins(`${full}${o.delivery === 'warehouse' ? '\n\n🏬 Можна передати в LP-CRM на відправку на склад партнера (кнопка в закупівлі).' : ''}\n\n${link(c, `b2borders/${o.id}`)}`);
    await tgGroup(p.id, full);
    await hooks.finRequest?.(o.id).catch(() => 0);
    return c.json({ ok: true });
  });

  // ================================================================ ЗАМОВЛЕННЯ ПАРТНЕРІВ (адмін / бухгалтер)
  app.get('/api/b2b/orders', async (c) => {
    need(c, 'b2b.admin');
    const f = listFilter(c);
    const where = [`o.kind = 'supply'`, ...f.where];
    const params = [...f.params];
    const st = c.req.query('status');
    const pid = parseInt(c.req.query('partner'), 10);
    if (st === 'closed') where.push(CLOSED_SQL);
    else if (st && ORDER_STATUS[st]) { where.push('o.status = ?'); params.push(st); }
    if (st !== 'draft') where.push(`o.status != 'draft'`); // чернетки партнерів — лише у фільтрі «Чернетка»
    if (pid) { where.push('o.partner_id = ?'); params.push(pid); }
    const rows = await db.all(
      `SELECT o.*, p.name AS partner, (SELECT COUNT(*) FROM b2b_files f WHERE f.order_id = o.id) AS files, ${CLOSED_SQL} AS closed
       FROM b2b_orders o JOIN b2b_partners p ON p.id = o.partner_id WHERE ${where.join(' AND ')} ORDER BY o.id DESC LIMIT 300`, params,
    );
    const [counts, closed] = await Promise.all([
      db.all(`SELECT status, COUNT(*) AS n FROM b2b_orders WHERE kind = 'supply' GROUP BY status`),
      // «Закрито» — лише серед закупівель за пів року (щоб лічильник не переглядав усю історію при кожному відкритті списку).
      db.get(`SELECT COUNT(*) AS n FROM b2b_orders o WHERE o.kind = 'supply' AND o.created_at > ? AND ${CLOSED_SQL}`, [new Date(Date.now() - 183 * 86400000).toISOString()]),
    ]);
    return c.json({ rows: rows.map(publicOrder), statuses: LIST_STATUSES, counts: { ...Object.fromEntries(counts.map((r) => [r.status, r.n])), closed: closed?.n || 0 } });
  });

  app.get('/api/b2b/orders/:id', async (c) => {
    need(c, 'b2b.admin');
    const o = await orderOf(c.req.param('id'));
    const p = await db.get(`SELECT id, name, phone, email FROM b2b_partners WHERE id = ?`, [o.partner_id]);
    const missing = o.kind === 'client' && o.status === 'new' ? await hooks.missingDocs?.(o) || [] : [];
    return c.json({ ...(await orderDetail(o)), partner: p, missing });
  });

  // Бухгалтер вносить номер рахунку (і накладної): «Очікує рахунок» → «Очікує оплату».
  app.put('/api/b2b/orders/:id', async (c) => {
    need(c, 'b2b.admin');
    const o = await orderOf(c.req.param('id'));
    if (o.status === 'cancelled') throw fail(400, 'Замовлення скасовано.');
    const b = await c.req.json();
    const status = await applyNumbers(o, b, c.get('user'), c);
    return c.json({ ok: true, status });
  });

  // Закупівлю змінено після рахунку: менеджер сам вирішує, коли просити бухгалтера переробити рахунок/накладну.
  app.post('/api/b2b/orders/:id/reinvoice-request', async (c) => {
    need(c, 'b2b.admin');
    const o = await orderOf(c.req.param('id'));
    if (!o.reinvoice) throw fail(400, 'Переробляти рахунок не потрібно — закупівлю після рахунку не змінювали.');
    try { await hooks.finRequest?.(o.id, 'reinvoice'); } catch (e) { throw fail(400, e.message); }
    const now = nowIso();
    await db.run(`UPDATE b2b_orders SET reinvoice_sent = ? WHERE id = ?`, [now, o.id]);
    await log(o.id, c.get('user'), `запит переробити рахунок № ${o.reinvoice} надіслано у «Фінансові питання»`);
    return c.json({ ok: true, sent: now });
  });
  // Рахунок і накладну перероблено з тим самим номером (новий номер знімає позначку сам, коли його внесуть).
  app.post('/api/b2b/orders/:id/reinvoice-done', async (c) => {
    need(c, 'b2b.admin');
    const o = await orderOf(c.req.param('id'));
    if (!o.reinvoice) return c.json({ ok: true });
    await db.run(`UPDATE b2b_orders SET reinvoice = '', reinvoice_sent = '', updated_at = ? WHERE id = ?`, [nowIso(), o.id]);
    await log(o.id, c.get('user'), `рахунок/накладну перероблено (№ ${o.reinvoice})`);
    return c.json({ ok: true });
  });

  // № і дата рахунку, № накладної (з сайту або з Telegram-бота): статус закупівлі, історія, сповіщення партнеру.
  async function applyNumbers(o, b, user, c, how = '') {
    const next = {
      invoice_no: b.invoice_no !== undefined ? String(b.invoice_no).trim().slice(0, 40) : o.invoice_no,
      invoice_date: b.invoice_date !== undefined ? String(b.invoice_date).trim().slice(0, 10) : o.invoice_date,
      waybill_no: b.waybill_no !== undefined ? String(b.waybill_no).trim().slice(0, 40) : o.waybill_no,
    };
    if (next.invoice_date && !/^\d{4}-\d{2}-\d{2}$/.test(next.invoice_date)) throw fail(400, 'Дата рахунку — у форматі РРРР-ММ-ДД.');
    await sellerFields(o, b, user);
    let status = o.status;
    // Новий рахунок: статус за вже отриманою оплатою (після зміни закупівлі оплата лишається).
    const paid = Number(o.paid_amount) || 0;
    if (o.kind === 'supply' && next.invoice_no && status === 'invoice_wait') status = paid > 0 && paid >= o.total - 0.004 ? 'paid' : paid > 0 ? 'partial' : 'pay_wait';
    if (o.kind === 'supply' && !next.invoice_no && status === 'pay_wait') status = 'invoice_wait';
    // Відстрочка: строк оплати — від дати рахунку (або від сьогодні) + днів, зафіксованих у закупівлі.
    const dueDate = o.pay_terms === 'postpay' && next.invoice_no ? addDaysTo(next.invoice_date || today(), Number(o.pay_days) || 0) : (o.due_date || '');
    const reinvoice = next.invoice_no && next.invoice_no !== o.invoice_no ? '' : (o.reinvoice || '');
    await db.run(`UPDATE b2b_orders SET invoice_no = ?, invoice_date = ?, waybill_no = ?, status = ?, due_date = ?, reinvoice = ?, ${reinvoice ? '' : "reinvoice_sent = '', "}updated_at = ? WHERE id = ?`,
      [next.invoice_no, next.invoice_date, next.waybill_no, status, dueDate, reinvoice, nowIso(), o.id]);
    if (o.reinvoice && !reinvoice) await log(o.id, user, `рахунок перевиставлено: № ${next.invoice_no} замість ${o.reinvoice}`);
    if (o.reinvoice && !reinvoice && status === 'paid') await hooks.finPaid?.(o.id).catch(() => 0);
    if (dueDate && dueDate !== o.due_date) await log(o.id, user, `строк оплати (відстрочка): до ${dueDate.split('-').reverse().join('.')}`);
    const changes = [];
    if (next.invoice_no !== o.invoice_no) changes.push(`рахунок № ${next.invoice_no || '—'}${next.invoice_date ? ` від ${next.invoice_date}` : ''}`);
    if (next.waybill_no !== o.waybill_no) changes.push(`накладна № ${next.waybill_no || '—'}`);
    if (changes.length) await log(o.id, user, `${changes.join('; ')}${how}`);
    if (next.invoice_no !== o.invoice_no || next.waybill_no !== o.waybill_no) await hooks.finNumbers?.(o.id, how).catch(() => 0);
    if (next.invoice_no && next.invoice_no !== o.invoice_no) {
      await tgPartner(o.partner_id, `🧾 <b>Рахунок № ${h(next.invoice_no)}</b> на ${o.kind === 'client' ? 'замовлення' : 'закупівлю'} ${orderNo(o.id)} — <b>${uah(o.total)}</b>\nОчікує оплату. Файл рахунку — у кабінеті партнера.\n${link(c, `${o.kind === 'client' ? 'pclients' : 'porders'}/${o.id}`)}`);
    }
    return status;
  }

  // Адмін змінює спосіб отримання (партнер помилився): самовивіз — лише якщо з закупівлі ще немає замовлень клієнтів.
  // ---------------------------------------------------------------- зміна способу отримання й ціни
  // Ціни закупівлі залежать від способу отримання (маржа «клієнтам» чи «на склад партнера»). Коли спосіб змінюється,
  // перераховуються лише позиції з автоматичною ціною (= ціна за маржею старого способу); ручні ціни менеджера лишаються.
  async function repriceFor(o, delivery) {
    const items = await db.all(`SELECT id, product_id, name, qty, price, rrp FROM b2b_order_items WHERE order_id = ? ORDER BY id`, [o.id]);
    const k0 = priceKind(deliveryOf(o.delivery));
    const k1 = priceKind(delivery);
    if (k0 === k1 || !items.length) return { items, total: round2(o.total), changed: [], kept: 0 };
    const cat = new Map((await db.all(
      `SELECT c.product_id, ${PM_COLS} FROM b2b_margins m JOIN b2b_catalog c ON c.brand_id = m.brand_id ${PM_JOIN}
       WHERE m.partner_id = ? AND c.product_id IN (SELECT value FROM json_each(?))`, [kyivDay(), o.partner_id, JSON.stringify([...new Set(items.map((i) => i.product_id))])],
    )).map((r) => [r.product_id, r]));
    const mOf = (r, k) => (k === 'wh' ? (r.margin_wh ?? r.margin) : r.margin);
    let kept = 0;
    const changed = [];
    const out = items.map((i) => {
      const r = cat.get(i.product_id);
      if (!r || round2(i.price) !== partnerPrice(i.rrp, mOf(r, k0))) { kept++; return i; } // ручна ціна або бренд уже вимкнено
      const price = partnerPrice(i.rrp, mOf(r, k1));
      if (price === round2(i.price)) return i;
      changed.push({ name: i.name, qty: i.qty, from: i.price, to: price });
      return { ...i, price };
    });
    return { items: out, total: totalOf(out), changed, kept };
  }
  const repriceTxt = (o, rp) => (rp.changed.length
    ? `ціни перераховано (${rp.changed.length} поз.): ${rp.changed.slice(0, 10).map((x) => `${x.name} ${uah(x.from)} → ${uah(x.to)}`).join('; ')} — разом ${uah(o.total)} → ${uah(rp.total)}${rp.kept ? `; ${rp.kept} поз. з окремою ціною — без змін` : ''}`
    : '');
  // Застосувати новий спосіб отримання: спосіб, склад/хто забирає, перерахунок цін; з рахунком — позначка «переробити рахунок».
  async function applyDelivery(c, o, { delivery, ship = null, pk = null }, how) {
    await deliveryGuard(o, delivery);
    const rp = await repriceFor(o, delivery);
    const invoiced = Boolean(o.invoice_no) && ['pay_wait', 'partial', 'paid', 'done'].includes(o.status);
    const paid = Number(o.paid_amount) || 0;
    const moved = rp.changed.length > 0;
    const status = moved && invoiced && paid > 0 && ['pay_wait', 'partial', 'paid'].includes(o.status) ? (paid >= rp.total - 0.004 ? 'paid' : 'partial') : o.status;
    const now = nowIso();
    const redo = `${o.invoice_no}${o.waybill_no ? ` (і накладну № ${o.waybill_no})` : ''}`;
    await db.batch([
      [`UPDATE b2b_orders SET delivery = ?, ship_to = ?, delivery_req = '', total = ?, status = ?, updated_at = ? WHERE id = ?`,
        [delivery, ship ? JSON.stringify(ship) : '', rp.total, status, now, o.id]],
      ...(moved ? rp.items.map((i) => [`UPDATE b2b_order_items SET price = ? WHERE id = ?`, [i.price, i.id]]) : []),
      ...(moved && invoiced ? [[`UPDATE b2b_orders SET reinvoice = CASE WHEN COALESCE(reinvoice, '') = '' THEN ? ELSE reinvoice END, reinvoiced_at = ?, reinvoice_sent = '', group_done = 0 WHERE id = ?`, [redo, now, o.id]]] : []),
      ...(pk ? [[`UPDATE b2b_orders SET pickup_by = ? WHERE id = ?`, [JSON.stringify(pk), o.id]], [`UPDATE b2b_partners SET pickup_last = ? WHERE id = ?`, [JSON.stringify(pk), o.partner_id]]] : []),
      ...(ship ? [[`UPDATE b2b_partners SET wh_name = ?, wh_phone = ?, wh_address = ? WHERE id = ?`, [ship.name, ship.phone, ship.address, o.partner_id]]] : []),
    ]);
    const pr = repriceTxt(o, rp);
    await log(o.id, c.get('user'), `спосіб отримання: «${deliveryLine(delivery, ship, pk)}» (${how})${pr ? `; ${pr}` : ''}${moved && invoiced ? ` · рахунок № ${redo} треба переробити` : ''}${status !== o.status ? ` · статус: ${status === 'partial' ? '«Частково оплачено»' : '«Оплачено»'}` : ''}`.slice(0, 1800));
    if (moved && !invoiced && o.status === 'invoice_wait') await hooks.finRequest?.(o.id, 'changed').catch(() => 0); // рахунку ще немає — оновлюємо запит рахунку
    return { rp, status, invoiced };
  }
  const moneyLine = (o, rp) => (rp.changed.length ? `\nСума: ${uah(o.total)} → <b>${uah(rp.total)}</b>${rp.kept ? ` (${rp.kept} поз. з окремою ціною — без змін)` : ''}` : '\nСума не змінюється.');

  // Менеджер змінює спосіб отримання. Закупівля в роботі (є рахунок або чекає його) — це пропозиція партнеру:
  // діє лише після його підтвердження (бо можуть змінитися ціни). Чернетку, «чекає підтвердження» й завершену — одразу.
  app.post('/api/b2b/orders/:id/delivery', async (c) => {
    need(c, 'b2b.admin');
    const o = await orderOf(c.req.param('id'));
    if (o.kind !== 'supply' || o.status === 'open') throw fail(400, 'Спосіб отримання — лише для звичайної закупівлі.');
    if (o.status === 'cancelled') throw fail(400, 'Закупівлю скасовано.');
    const { delivery, ship_to: shipIn } = await c.req.json();
    if (!DELIVERY[delivery]) throw fail(400, 'Невідомий спосіб отримання.');
    const p = await db.get(`SELECT * FROM b2b_partners WHERE id = ?`, [o.partner_id]);
    const ship = delivery === 'warehouse' ? shipToOf(shipIn, p) : null;
    if (delivery === deliveryOf(o.delivery) && (delivery !== 'warehouse' || JSON.stringify(ship) === JSON.stringify(parseShipTo(o.ship_to)))) return c.json({ ok: true });
    await deliveryGuard(o, delivery);
    const prev = deliveryReq(o);
    if (!REQ_STATUSES.includes(o.status)) {
      const r = await applyDelivery(c, o, { delivery, ship }, 'змінив менеджер');
      await tgPartner(o.partner_id, `🔁 Закупівля ${orderNo(o.id)}: спосіб отримання — «${h(deliveryLine(delivery, ship, null))}».${moneyLine(o, r.rp)}\n${link(c, `porders/${o.id}`)}`);
      return c.json({ ok: true, applied: true, total: r.rp.total });
    }
    const rp = await repriceFor(o, delivery);
    const req = { from: 'admin', delivery, ship_to: ship, by: userName(c.get('user')), at: nowIso(), total_now: round2(o.total), total_new: rp.total, changed: rp.changed.length, kept: rp.kept };
    await db.run(`UPDATE b2b_orders SET delivery_req = ?, updated_at = ? WHERE id = ?`, [JSON.stringify(req), nowIso(), o.id]);
    await log(o.id, c.get('user'), `запропоновано змінити спосіб отримання на «${deliveryLine(delivery, ship, null)}»${rp.changed.length ? ` (сума ${uah(o.total)} → ${uah(rp.total)})` : ''} — чекає підтвердження партнера${prev && prev.from === 'partner' ? '; запит партнера знято' : ''}`);
    const text = `🔁 <b>Зміна способу отримання — потрібне ваше підтвердження</b>\nЗакупівля ${orderNo(o.id)}: менеджер пропонує «<b>${h(deliveryLine(delivery, ship, null))}</b>» замість «${h(DELIVERY[deliveryOf(o.delivery)])}».${moneyLine(o, rp)}\nДо підтвердження все лишається як було. Підтвердіть або відхиліть у кабінеті:\n${link(c, `porders/${o.id}`)}`;
    await tgPartner(o.partner_id, text);
    await tgGroup(o.partner_id, text);
    return c.json({ ok: true, pending: true, total_new: rp.total });
  });
  // Менеджер відкликає свою пропозицію.
  app.delete('/api/b2b/orders/:id/delivery-request', async (c) => {
    need(c, 'b2b.admin');
    const o = await orderOf(c.req.param('id'));
    const req = deliveryReq(o);
    if (!req || req.from !== 'admin') return c.json({ ok: true });
    await db.run(`UPDATE b2b_orders SET delivery_req = '', updated_at = ? WHERE id = ?`, [nowIso(), o.id]);
    await log(o.id, c.get('user'), 'пропозицію змінити спосіб отримання відкликано');
    await tgPartner(o.partner_id, `↩️ Закупівля ${orderNo(o.id)}: менеджер відкликав пропозицію змінити спосіб отримання — лишається «${h(DELIVERY[deliveryOf(o.delivery)])}».`);
    return c.json({ ok: true });
  });
  // Партнер відповідає на пропозицію менеджера: підтвердити (самовивіз — хто забирає) або відхилити.
  app.post('/api/b2b/p/orders/:id/delivery-request/answer', async (c) => {
    const p = await myPartner(c);
    if (!can(c.get('user'), 'b2b.order')) throw fail(403, 'Недостатньо прав.');
    const o = await orderOf(c.req.param('id'), p.id);
    const req = deliveryReq(o);
    if (!req || req.from !== 'admin') throw fail(400, 'Пропозиції змінити спосіб отримання вже немає — оновіть сторінку.');
    const b = await c.req.json().catch(() => ({}));
    const note = String(b.note ?? '').trim().slice(0, 300);
    if (!b.ok) {
      await db.run(`UPDATE b2b_orders SET delivery_req = '', updated_at = ? WHERE id = ?`, [nowIso(), o.id]);
      await log(o.id, c.get('user'), `партнер відхилив зміну способу отримання на «${req.delivery_name}»${note ? `: ${note}` : ''}`);
      await tgAdmins(`✖️ Партнер «${h(p.name)}» відхилив зміну способу отримання на «${h(req.delivery_name)}» — закупівля ${orderNo(o.id)} лишається «${h(DELIVERY[deliveryOf(o.delivery)])}».${note ? `\n💬 ${h(note)}` : ''}\n${link(c, `b2borders/${o.id}`)}`);
      return c.json({ ok: true });
    }
    const pk = req.delivery === 'pickup' ? await resolvePickup(p.id, b.pickup_by, c.get('user')) : null;
    const ship = req.delivery === 'warehouse' ? shipToOf(b.ship_to || req.ship_to, p) : null;
    const r = await applyDelivery(c, o, { delivery: req.delivery, ship, pk }, 'запропонував менеджер, підтвердив партнер');
    await tgAdmins(`✅ Партнер «${h(p.name)}» підтвердив спосіб отримання «${h(deliveryLine(req.delivery, ship, pk))}» — закупівля ${orderNo(o.id)}.${moneyLine(o, r.rp)}${r.rp.changed.length && r.invoiced ? '\n🔁 Рахунок треба переробити.' : ''}\n${link(c, `b2borders/${o.id}`)}`);
    return c.json({ ok: true, total: r.rp.total });
  });

  // Партнер просить змінити спосіб отримання (після рахунку сам уже не змінить): запит зберігаємо, закупівля лишається як була,
  // доки менеджер не підтвердить. Самовивіз — одразу хто забирає; на склад — отримувач, телефон, відділення.
  app.post('/api/b2b/p/orders/:id/delivery-request', async (c) => {
    const p = await myPartner(c);
    if (!can(c.get('user'), 'b2b.order')) throw fail(403, 'Недостатньо прав.');
    const o = await orderOf(c.req.param('id'), p.id);
    if (o.kind !== 'supply') throw fail(404, 'Замовлення не знайдено.');
    if (o.status === 'draft') throw fail(400, 'Це чернетка — спосіб отримання змініть через «Змінити».');
    if (!REQ_STATUSES.includes(o.status)) throw fail(400, 'У цьому статусі спосіб отримання вже не змінити — напишіть менеджеру.');
    if (deliveryReq(o)?.from === 'admin') throw fail(400, 'Менеджер уже запропонував змінити спосіб отримання — спершу підтвердіть або відхиліть його пропозицію.');
    const b = await c.req.json();
    const delivery = DELIVERY[b.delivery] ? b.delivery : '';
    if (!delivery) throw fail(400, 'Оберіть спосіб отримання.');
    const cur = deliveryOf(o.delivery);
    const ship = delivery === 'warehouse' ? shipToOf(b.ship_to, p) : null;
    if (delivery === cur && (delivery !== 'warehouse' || JSON.stringify(ship) === JSON.stringify(parseShipTo(o.ship_to)))) throw fail(400, 'Цей спосіб отримання вже встановлено.');
    await deliveryGuard(o, delivery);
    const pk = delivery === 'pickup' ? await resolvePickup(p.id, b.pickup_by, c.get('user')) : null;
    const rp = await repriceFor(o, delivery);
    const req = { from: 'partner', delivery, ship_to: ship, pickup_by: pk, by: userName(c.get('user')), at: nowIso(), total_now: round2(o.total), total_new: rp.total, changed: rp.changed.length, kept: rp.kept };
    await db.run(`UPDATE b2b_orders SET delivery_req = ?, updated_at = ? WHERE id = ?`, [JSON.stringify(req), nowIso(), o.id]);
    await log(o.id, c.get('user'), `запит на зміну способу отримання: «${deliveryLine(delivery, ship, pk)}»${rp.changed.length ? ` (сума ${uah(o.total)} → ${uah(rp.total)})` : ''} — чекає підтвердження менеджера`);
    await tgAdmins(`🔁 <b>Запит на зміну способу отримання</b> — закупівля ${orderNo(o.id)} («${h(p.name)}»)\nЗараз: ${h(DELIVERY[cur])}\nПросить: <b>${h(deliveryLine(delivery, ship, pk))}</b>${moneyLine(o, rp)}\nПідтвердіть або відхиліть:\n${link(c, `b2borders/${o.id}`)}`);
    return c.json({ ok: true, total_new: rp.total });
  });
  app.delete('/api/b2b/p/orders/:id/delivery-request', async (c) => {
    const p = await myPartner(c);
    if (!can(c.get('user'), 'b2b.order')) throw fail(403, 'Недостатньо прав.');
    const o = await orderOf(c.req.param('id'), p.id);
    const req = deliveryReq(o);
    if (!req || req.from !== 'partner') return c.json({ ok: true });
    await db.run(`UPDATE b2b_orders SET delivery_req = '', updated_at = ? WHERE id = ?`, [nowIso(), o.id]);
    await log(o.id, c.get('user'), 'запит на зміну способу отримання відкликано');
    await tgAdmins(`↩️ Партнер «${h(p.name)}» відкликав запит на зміну способу отримання — закупівля ${orderNo(o.id)}.`);
    return c.json({ ok: true });
  });
  // Менеджер підтверджує (зміна набирає чинності, ціни перераховуються) або відхиляє запит партнера (з необов'язковим коментарем).
  app.post('/api/b2b/orders/:id/delivery-request', async (c) => {
    need(c, 'b2b.admin');
    const o = await orderOf(c.req.param('id'));
    const req = deliveryReq(o);
    if (!req || req.from !== 'partner') throw fail(400, 'Запиту партнера на зміну способу отримання немає — можливо, його відкликали.');
    const b = await c.req.json().catch(() => ({}));
    const note = String(b.note ?? '').trim().slice(0, 300);
    if (!b.ok) {
      await db.run(`UPDATE b2b_orders SET delivery_req = '', updated_at = ? WHERE id = ?`, [nowIso(), o.id]);
      await log(o.id, c.get('user'), `запит на зміну способу отримання відхилено${note ? `: ${note}` : ''}`);
      await tgPartner(o.partner_id, `✖️ Закупівля ${orderNo(o.id)}: запит на зміну способу отримання на «${h(req.delivery_name)}» відхилено — лишається «${h(DELIVERY[deliveryOf(o.delivery)])}».${note ? `\n💬 ${h(note)}` : ''}\n${link(c, `porders/${o.id}`)}`);
      return c.json({ ok: true });
    }
    const ship = req.delivery === 'warehouse' ? shipToOf(req.ship_to, null) : null;
    const r = await applyDelivery(c, o, { delivery: req.delivery, ship, pk: req.pickup_by }, 'запит партнера підтверджено');
    await tgPartner(o.partner_id, `✅ Закупівля ${orderNo(o.id)}: зміну способу отримання підтверджено — тепер «${h(deliveryLine(req.delivery, ship, req.pickup_by))}».${moneyLine(o, r.rp)}${r.rp.changed.length && r.invoiced ? '\n🔁 Рахунок буде перероблено — нові документи надійдуть сюди.' : ''}\n${link(c, `porders/${o.id}`)}`);
    return c.json({ ok: true, total: r.rp.total });
  });

  // Ручна зміна статусу: «Оплачено» (якщо Opendatabot не побачив оплату — або оплати й не буде: гарантійна заміна тощо;
  // лише з коментарем, рахунок не обов'язковий), «Завершено», «Скасовано», повернути «Очікує оплату».
  app.post('/api/b2b/orders/:id/status', async (c) => {
    need(c, 'b2b.admin');
    const o = await orderOf(c.req.param('id'));
    if (o.kind !== 'supply') throw fail(400, 'Статус замовлення клієнта змінюється на його сторінці.');
    const { status, note: rawNote } = await c.req.json();
    if (!['paid', 'done', 'cancelled', 'pay_wait'].includes(status)) throw fail(400, 'Невідомий статус.');
    if (o.status === 'open') throw fail(400, 'Це відкрита закупівля: вона складається із замовлень клієнтів. Спершу партнер формує на неї рахунок.');
    if (o.status === 'draft') throw fail(400, 'Це чернетка — спершу її відправляють.');
    if (status === 'paid' && ['cancelled', 'confirm'].includes(o.status)) throw fail(400, o.status === 'cancelled' ? 'Закупівлю скасовано.' : 'Закупівля ще чекає підтвердження партнера.');
    if (status === 'pay_wait' && !o.invoice_no && !['paid', 'partial'].includes(o.status)) throw fail(400, 'Спершу внесіть номер рахунку.');
    const note = String(rawNote ?? '').trim().slice(0, 500);
    const u = c.get('user');
    const now = nowIso();
    if (status === 'paid' && o.status === 'done') { // повернути «Оплачено» із «Завершено» — оплата та сама
      await db.run(`UPDATE b2b_orders SET status = 'paid', updated_at = ? WHERE id = ?`, [now, o.id]);
      await log(o.id, u, 'статус: «Оплачено» (повернуто із «Завершено»)');
    } else if (status === 'paid') {
      if (note.length < 3) throw fail(400, 'Вкажіть коментар: чому оплату підтверджено вручну (напр., «гарантійна заміна — товар повернуто»).');
      await db.run(`UPDATE b2b_orders SET status = 'paid', paid_amount = total, paid_at = ?, paid_by = ?, paid_note = ?, updated_at = ? WHERE id = ?`, [now, userName(u), note, now, o.id]);
      await log(o.id, u, `позначено «Оплачено» вручну: ${note}`);
      const msg = `✅ <b>Оплату підтверджено</b>: закупівля ${orderNo(o.id)}${o.invoice_no ? `, рахунок № ${h(o.invoice_no)}` : ''} — ${uah(o.total)}\n💬 ${h(note)}`;
      await tgPartner(o.partner_id, msg); // оплата — лише особисто, не в групу
      await hooks.finPaid?.(o.id).catch(() => 0); // запит накладної в «Фінансові питання»
      await hooks.crmPaid?.(o.id, new URL(c.req.url).origin).catch(() => 0); // замовлення вже в CRM — підказка адмінам
    } else if (status === 'pay_wait') {
      // Повернути «Очікує оплату» (або зняти часткову оплату): платежі Opendatabot відв'язуються.
      if (!['paid', 'partial'].includes(o.status)) throw fail(400, 'Закупівля й так очікує оплату.');
      await hooks.payReset?.(o.id);
      const back = o.invoice_no ? 'pay_wait' : 'invoice_wait'; // оплачено вручну без рахунку — знову «Очікує рахунок»
      await db.run(`UPDATE b2b_orders SET status = ?, paid_amount = 0, paid_at = '', paid_by = '', paid_note = '', updated_at = ? WHERE id = ?`, [back, now, o.id]);
      await log(o.id, u, o.status === 'partial' ? 'знято часткову оплату — «Очікує оплату»' : `статус: «${ORDER_STATUS[back]}» (оплату знято)`);
    } else {
      await db.run(`UPDATE b2b_orders SET status = ?, ${status === 'cancelled' ? 'cancel_note = ?, ' : ''}updated_at = ? WHERE id = ?`, status === 'cancelled' ? [status, note, now, o.id] : [status, now, o.id]);
      await log(o.id, u, `статус: «${ORDER_STATUS[status]}»${status === 'cancelled' && note ? `: ${note}` : ''}`);
      if (status === 'cancelled') {
        await tgPartner(o.partner_id, `❌ Закупівлю ${orderNo(o.id)} скасовано менеджером.${note ? `\n💬 ${h(note)}` : ''}`);
        await hooks.finClosed?.(o.id, '❌ скасовано').catch(() => 0);
      }
    }
    return c.json({ ok: true });
  });

  // ================================================================ ФАЙЛИ
  // Завантаження: тіло запиту — сам файл; назва — у заголовку X-File-Name (encodeURIComponent).
  app.post('/api/b2b/orders/:id/files', async (c) => {
    need(c, 'b2b.admin');
    const o = await orderOf(c.req.param('id'));
    const kind = FILE_KIND[c.req.query('kind')] ? c.req.query('kind') : 'other';
    const f = await saveFile(c, o, kind);
    if (kind === 'label') { const r = await hooks.afterLabel?.(o, f, c.get('user')); return c.json({ id: f.id, warnings: r?.warnings || [] }); }
    // Рахунок і накладну бот дублює файлом у Telegram-групу партнера.
    const g = ['invoice', 'waybill'].includes(kind) ? await groupOf(o.partner_id) : '';
    let toGroup = 0;
    if (g) {
      const caption = `${kind === 'invoice' ? '🧾 Рахунок' : '📦 Накладна'}${kind === 'invoice' && o.invoice_no ? ` № ${h(o.invoice_no)}` : ''}${kind === 'waybill' && o.waybill_no ? ` № ${h(o.waybill_no)}` : ''} — ${o.kind === 'client' ? 'замовлення' : 'закупівля'} <b>${orderNo(o.id)}</b> на ${uah(o.total)}`;
      toGroup = await services.notify?.sendFile?.({ chatIds: [g] }, f, caption).catch(() => 0) || 0;
      if (toGroup) await log(o.id, c.get('user'), `файл «${f.name}» надіслано в Telegram-групу партнера`);
    }
    return c.json({ id: f.id, toGroup: !!toGroup });
  });

  async function saveFile(c, o, kind, bytes = null, extra = {}) {
    bytes = bytes || new Uint8Array(await c.req.arrayBuffer());
    let name = 'file';
    try { name = decodeURIComponent(c.req.header('x-file-name') || 'file'); } catch { /* */ }
    return storeFile(o, kind, { bytes, name, mime: c.req.header('content-type'), ...extra }, c.get('user'));
  }

  // Маркування: відбиток файлу (SHA-256) і ТТН з етикетки Нової пошти — щоб те саме маркування не потрапило у два замовлення.
  async function labelInfo(bytes) {
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((x) => x.toString(16).padStart(2, '0')).join('');
    let np = null;
    if (bytes[0] === 0x25 && bytes[1] === 0x50) np = parseNpLabel(await pdfText(bytes).catch(() => '')); // %P — PDF
    return { hash, ttn: np?.ttn || '', np };
  }
  // Інше (не скасоване) замовлення клієнта з цим маркуванням: той самий файл, ТТН у файлі маркування або ТТН замовлення.
  // Лише за індексами (відбиток файлу, ТТН у файлі, ТТН замовлення) — без перегляду всіх замовлень.
  async function labelDup({ hash, ttn }, exceptId = 0) {
    if (!hash && !ttn) return null;
    const row = await db.get(
      `SELECT o.id, o.client_name FROM b2b_orders o WHERE o.id IN (
         SELECT f.order_id FROM b2b_files f WHERE ? != '' AND f.hash = ? AND f.kind = 'label'
         UNION SELECT f.order_id FROM b2b_files f WHERE ? != '' AND f.ttn = ? AND f.kind = 'label'
         UNION SELECT x.id FROM b2b_orders x WHERE ? != '' AND x.ttn = ?)
       AND +o.kind = 'client' AND o.status != 'cancelled' AND o.id != ? ORDER BY o.id LIMIT 1`,
      [hash || '', hash || '', ttn || '', ttn || '', ttn || '', ttn || '', exceptId],
    );
    return row ? { id: row.id, number: orderNo(row.id), client_name: row.client_name } : null;
  }
  const dupText = (d) => `Таке маркування вже є в замовленні ${d.number} (${d.client_name}) — те саме маркування двічі додати не можна.`;

  // Зберегти файл у замовленні (частинами в D1). user — користувач сайту або { name } для Telegram.
  // Акт звірки: наша юрособа-постачальник і дата накладної — вручну (форма «Рахунок і накладна»). Лише передані поля.
  async function sellerFields(o, b, user) {
    const set = {};
    if (b.seller !== undefined) set.seller = String(b.seller ?? '').trim().replace(/\s+/g, ' ').slice(0, 200);
    if (b.seller_code !== undefined) {
      set.seller_code = String(b.seller_code ?? '').replace(/\D/g, '');
      if (set.seller_code && !/^(\d{8}|\d{10})$/.test(set.seller_code)) throw fail(400, 'Код постачальника — 8 цифр (ЄДРПОУ) або 10 (ІПН).');
    }
    if (b.waybill_date !== undefined) {
      set.waybill_date = String(b.waybill_date ?? '').trim().slice(0, 10);
      if (set.waybill_date && !/^\d{4}-\d{2}-\d{2}$/.test(set.waybill_date)) throw fail(400, 'Дата накладної — у форматі РРРР-ММ-ДД.');
    }
    const keys = Object.keys(set).filter((k) => set[k] !== (o[k] || ''));
    if (!keys.length) return;
    await db.run(`UPDATE b2b_orders SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`, [...keys.map((k) => set[k]), nowIso(), o.id]);
    const lbl = { seller: 'постачальник', seller_code: 'код постачальника', waybill_date: 'дата накладної' };
    await log(o.id, user, keys.map((k) => `${lbl[k]}: ${set[k] || '—'}`).join('; '));
  }
  // Рахунок / накладна PDF з BAS: постачальник (наша юрособа) і дата накладної — для акта звірки. Не вийшло прочитати — не заважає.
  async function docMeta(o, kind, bytes, u) {
    if (!o.id || !['invoice', 'waybill'].includes(kind) || !(bytes[0] === 0x25 && bytes[1] === 0x50)) return;
    const d = parseBasDoc(await pdfText(bytes).catch(() => '')) || null;
    if (!d) return;
    const cur = await db.get(`SELECT seller, seller_code, waybill_date FROM b2b_orders WHERE id = ?`, [o.id]);
    const set = {};
    if (d.seller && d.seller !== cur?.seller) set.seller = d.seller;
    if (d.seller_code && d.seller_code !== cur?.seller_code) set.seller_code = d.seller_code;
    if (kind === 'waybill' && d.date && d.date !== cur?.waybill_date) set.waybill_date = d.date;
    const keys = Object.keys(set);
    if (!keys.length) return;
    await db.run(`UPDATE b2b_orders SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, [...keys.map((k) => set[k]), o.id]);
    if (set.seller || set.seller_code) await log(o.id, u, `постачальник з ${FILE_KIND[kind].toLowerCase()}: ${d.seller || cur?.seller || ''}${d.seller_code ? ` (${d.seller_code})` : ''}`);
  }
  async function storeFile(o, kind, { bytes, name, mime, hash = '', ttn = '' }, u, how = '') {
    if (!bytes?.length) throw fail(400, 'Порожній файл.');
    if (bytes.length > MAX_FILE) throw fail(400, 'Файл завеликий (до 5 МБ).');
    name = String(name || 'file').replace(/[\\/:*?"<>|\r\n]+/g, '_').slice(0, 150) || 'file';
    mime = String(mime || 'application/octet-stream').split(';')[0].trim().toLowerCase().slice(0, 100);
    if (safeFileType(mime, bytes) === 'application/octet-stream' && /html|svg|xml|script/.test(mime)) throw fail(400, 'Такий файл додати не можна. Додайте PDF, фото або документ Word / Excel.');
    const parts = Math.ceil(bytes.length / PART);
    const r = await db.run(`INSERT INTO b2b_files (order_id, kind, name, mime, size, parts, created_by, created_at, hash, ttn) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [o.id, kind, name, mime, bytes.length, parts, userName(u), nowIso(), hash, ttn]);
    const st = [];
    for (let n = 0; n < parts; n++) st.push([`INSERT INTO b2b_file_parts (file_id, n, data) VALUES (?, ?, ?)`, [r.lastId, n, toB64(bytes.subarray(n * PART, (n + 1) * PART))]]);
    await db.batch(st);
    if (o.id) await log(o.id, u, `додано файл: ${FILE_KIND[kind]} «${name}»${how}`); // id 0 — файл заявки на обмін (не в замовленні)
    await docMeta(o, kind, bytes, u).catch(() => 0);
    // Після зміни закупівлі новий рахунок (накладна) замінює старі файли того ж виду.
    if (['invoice', 'waybill'].includes(kind) && o.reinvoiced_at) {
      const old = await db.all(`SELECT id FROM b2b_files WHERE order_id = ? AND kind = ? AND created_at < ? AND id != ?`, [o.id, kind, o.reinvoiced_at, r.lastId]);
      for (const f of old) await deleteFile(f.id);
      if (old.length) await log(o.id, u, `старий файл (${FILE_KIND[kind].toLowerCase()}) замінено новим`);
      // Нові рахунок (і накладна, якщо вона була) після зміни — позначку «переробити» знято.
      if (o.reinvoice) {
        const fresh = new Set((await db.all(`SELECT DISTINCT kind FROM b2b_files WHERE order_id = ? AND kind IN ('invoice', 'waybill') AND created_at >= ?`, [o.id, o.reinvoiced_at])).map((x) => x.kind));
        if (fresh.has('invoice') && (!o.waybill_no || fresh.has('waybill'))) {
          await db.run(`UPDATE b2b_orders SET reinvoice = '', reinvoice_sent = '', updated_at = ? WHERE id = ?`, [nowIso(), o.id]);
          await log(o.id, u, `рахунок${o.waybill_no ? ' і накладну' : ''} перероблено — додано нові файли`);
        }
      }
    }
    return { id: r.lastId, bytes, name, mime };
  }
  async function deleteFile(fileId) {
    await db.batch([[`DELETE FROM b2b_file_parts WHERE file_id = ?`, [fileId]], [`DELETE FROM b2b_files WHERE id = ?`, [fileId]]]);
  }

  async function fileBytes(f) {
    const parts = await db.all(`SELECT data FROM b2b_file_parts WHERE file_id = ? ORDER BY n`, [f.id]);
    if (parts.length !== f.parts) throw fail(410, 'Файл видалено (маркування й інші файли зберігаються 30 днів).');
    const chunks = parts.map((p) => fromB64(p.data));
    const out = new Uint8Array(chunks.reduce((t, x) => t + x.length, 0));
    let off = 0;
    for (const ch of chunks) { out.set(ch, off); off += ch.length; }
    return out;
  }
  async function sendFile(f) {
    const out = await fileBytes(f);
    return new Response(out, {
      headers: {
        ...fileHeaders(f.name, f.mime, out),
        'Cache-Control': 'private, max-age=300',
      },
    });
  }

  // Адмін вручну позначає документ замовлення клієнта як маркування. Сервіс перевіряє сам файл: це PDF Нової пошти
  // з номером ТТН (14 цифр), ТТН збігається із замовленням і не використана в іншому замовленні.
  app.post('/api/b2b/files/:id/label', async (c) => {
    need(c, 'b2b.admin');
    const f = await db.get(`SELECT * FROM b2b_files WHERE id = ?`, [c.req.param('id')]);
    if (!f) throw fail(404, 'Файл не знайдено — оновіть сторінку.');
    const o = await orderOf(f.order_id);
    if (o.kind !== 'client') throw fail(400, 'Маркування буває лише в замовленні клієнта.');
    if (['cancelled', 'returned'].includes(o.status)) throw fail(400, 'Замовлення закрите.');
    if (f.kind === 'label') throw fail(400, 'Цей файл уже позначено як маркування.');
    const bytes = await fileBytes(f);
    if (!(bytes[0] === 0x25 && bytes[1] === 0x50)) throw fail(400, 'Це не PDF. Маркування Нової пошти — PDF-файл з номером ТТН.');
    const info = await labelInfo(bytes);
    if (!info.ttn) throw fail(400, `У файлі «${f.name}» не знайдено номера ТТН Нової пошти — це не схоже на маркування. Перевірте файл або попросіть партнера надіслати маркування.`);
    if (o.ttn && info.ttn !== o.ttn) throw fail(400, `У файлі ТТН ${info.ttn}, а в замовленні — ${o.ttn}. Це маркування іншої посилки.`);
    const dup = await labelDup(info, o.id);
    if (dup) throw fail(409, dupText(dup));
    await db.run(`UPDATE b2b_files SET kind = 'label', doc_type = NULL, hash = ?, ttn = ? WHERE id = ?`, [info.hash, info.ttn, f.id]);
    await log(o.id, c.get('user'), `файл «${f.name}» позначено як маркування (перевірено: ТТН ${info.ttn})`);
    const r = await hooks.afterLabel?.(o, { ...f, kind: 'label', bytes }, c.get('user'));
    return c.json({ ok: true, ttn: info.ttn, warnings: r?.warnings || [] });
  });

  // Повторна перевірка вже завантаженого маркування, у якому раніше не знайшли ТТН (наприклад, повна експрес-накладна НП).
  // Лише оновлює ТТН файлу; невідповідність замовленню чи інше замовлення з цим маркуванням — попередження, не помилка.
  app.post('/api/b2b/files/:id/recheck', async (c) => {
    need(c, 'b2b.admin');
    const f = await db.get(`SELECT * FROM b2b_files WHERE id = ?`, [c.req.param('id')]);
    if (!f) throw fail(404, 'Файл не знайдено — оновіть сторінку.');
    if (f.kind !== 'label') throw fail(400, 'Повторно перевіряється лише маркування.');
    const bytes = await fileBytes(f);
    const info = await labelInfo(bytes);
    if (!info.ttn) throw fail(400, `У файлі «${f.name}» і далі не знайдено номера ТТН Нової пошти. Відкрийте файл і перевірте, що це маркування або експрес-накладна НП.`);
    const o = await orderOf(f.order_id);
    await db.run(`UPDATE b2b_files SET hash = ?, ttn = ? WHERE id = ?`, [info.hash, info.ttn, f.id]);
    await log(o.id, c.get('user'), `маркування «${f.name}» перевірено повторно: ТТН ${info.ttn}`);
    const warnings = [];
    if (o.ttn && info.ttn !== o.ttn) warnings.push(`у файлі ТТН ${info.ttn}, а в замовленні — ${o.ttn}`);
    const dup = await labelDup(info, o.id);
    if (dup) warnings.push(dupText(dup));
    return c.json({ ok: true, ttn: info.ttn, warnings });
  });

  // Друк і відкриття документів — у загальну «Історію» (зміни замовлень вона бере з b2b_order_log).
  async function printed(c, orderId, text, more = {}) {
    const o = await db.get(`SELECT o.id, o.crm_id, o.ttn, o.client_name, o.total, p.name AS partner FROM b2b_orders o LEFT JOIN b2b_partners p ON p.id = o.partner_id WHERE o.id = ?`, [orderId]).catch(() => null);
    if (o) await services.activity?.log(c, { area: 'nakl', act: 'print', text, otype: 'b2b', crm: o.crm_id, ref: `B2B-${o.id}`, refId: o.id, party: [o.partner, o.client_name].filter(Boolean).join(' · '), ttn: o.ttn, ...more });
  }
  app.get('/api/b2b/files/:id', async (c) => {
    need(c, 'b2b.admin');
    const f = await db.get(`SELECT * FROM b2b_files WHERE id = ?`, [c.req.param('id')]);
    if (!f) throw fail(404, 'Файл не знайдено (маркування й інші файли зберігаються 30 днів).');
    await printed(c, f.order_id, `відкрито файл «${f.name}»`, { area: 'b2b', act: 'file', once: `file${f.id}` });
    return sendFile(f);
  });

  app.delete('/api/b2b/files/:id', async (c) => {
    need(c, 'b2b.admin');
    const f = await db.get(`SELECT * FROM b2b_files WHERE id = ?`, [c.req.param('id')]);
    if (!f) throw fail(404, 'Файл не знайдено.');
    await db.batch([[`DELETE FROM b2b_file_parts WHERE file_id = ?`, [f.id]], [`DELETE FROM b2b_files WHERE id = ?`, [f.id]]]);
    await log(f.order_id, c.get('user'), `видалено файл «${f.name}»`);
    return c.json({ ok: true });
  });

  // Маркування партнера для сторінки накладної (менеджери, що друкують): останній файл маркування замовлення клієнта.
  app.get('/api/b2b/label/:id', async (c) => {
    need(c, 'docs.view');
    const f = await db.get(`SELECT f.* FROM b2b_files f JOIN b2b_orders o ON o.id = f.order_id WHERE f.order_id = ? AND f.kind = 'label' AND o.kind = 'client' ORDER BY f.id DESC LIMIT 1`, [c.req.param('id')]);
    if (!f) throw fail(404, 'Партнер ще не додав маркування (або файл старший за 30 днів).');
    await printed(c, f.order_id, `надруковано маркування партнера`);
    return sendFile(f);
  });
  // Документи партнера до замовлення клієнта для сторінки накладної (менеджери, що друкують).
  app.get('/api/b2b/client-doc/:id', async (c) => {
    need(c, 'docs.view');
    const f = await db.get(`SELECT f.* FROM b2b_files f JOIN b2b_orders o ON o.id = f.order_id WHERE f.id = ? AND o.kind = 'client'`, [c.req.param('id')]);
    if (!f) throw fail(404, 'Файл не знайдено (маркування й інші файли зберігаються 30 днів).');
    await printed(c, f.order_id, `відкрито документ партнера «${f.name}»`);
    return sendFile(f);
  });
  // Рахунок / накладна закупівлі B2B для сторінки накладної (склад видає їх кур'єру партнера при самовивозі).
  app.get('/api/b2b/supply-doc/:id', async (c) => {
    need(c, 'docs.view');
    const f = await db.get(`SELECT f.* FROM b2b_files f JOIN b2b_orders o ON o.id = f.order_id
      WHERE f.id = ? AND f.kind IN ('invoice', 'waybill') AND o.kind = 'supply' AND (o.crm_id != '' OR COALESCE(o.crm_ext, '') != '')`, [c.req.param('id')]);
    if (!f) throw fail(404, 'Файл не знайдено (маркування й інші файли зберігаються 30 днів).');
    await printed(c, f.order_id, `відкрито документ закупівлі «${f.name}»`);
    return sendFile(f);
  });
  // Закупівля B2B, передана в LP-CRM (самовивіз або на склад партнера): за «B2B-… · САМОВИВІЗ / закупівля B2B» у коментарі або за № / кодом.
  async function supplyCrmInfo(ids, comment) {
    const m = /B2B-(\d+)\s*·\s*(?:САМОВИВІЗ|закупівля B2B)/.exec(String(comment || ''));
    let o = m ? await db.get(`SELECT * FROM b2b_orders WHERE id = ? AND kind = 'supply'`, [Number(m[1])]) : null;
    if (!o && ids.length) {
      o = await db.get(`SELECT * FROM b2b_orders WHERE kind = 'supply' AND ((crm_id != '' AND crm_id IN (SELECT value FROM json_each(?)))
        OR (COALESCE(crm_ext, '') != '' AND crm_ext IN (SELECT value FROM json_each(?)))) ORDER BY id DESC LIMIT 1`, [JSON.stringify(ids), JSON.stringify(ids)]);
    }
    if (!o) return null;
    const [p, files, items] = await Promise.all([
      db.get(`SELECT name FROM b2b_partners WHERE id = ?`, [o.partner_id]),
      db.all(`SELECT id, kind, name, created_at FROM b2b_files WHERE order_id = ? AND kind IN ('invoice', 'waybill') ORDER BY id DESC`, [o.id]),
      db.all(`SELECT name, article, qty, price FROM b2b_order_items WHERE order_id = ? ORDER BY id`, [o.id]),
    ]);
    const last = (k) => files.find((f) => f.kind === k) || null;
    const paid = ['paid', 'done'].includes(o.status);
    return {
      kind: 'supply', id: o.id, number: orderNo(o.id), partner: p?.name || '', status: o.status, status_name: ORDER_STATUS[o.status] || o.status,
      delivery: deliveryOf(o.delivery), entity: o.entity || '', pickup_by: parsePickup(o.pickup_by), ship_to: parseShipTo(o.ship_to),
      invoice_no: o.invoice_no || '', invoice_date: o.invoice_date || '', waybill_no: o.waybill_no || '', total: o.total,
      paid, postpay: o.pay_terms === 'postpay', due: paid ? 0 : round2(o.total - (o.paid_amount || 0)),
      invoice: last('invoice'), waybill: last('waybill'), items,
    };
  }
  // Чи замовлення LP-CRM — від B2B-партнера: за «B2B-…» у коментарі (так ми передаємо в CRM), інакше за № / кодом у CRM.
  async function crmOrderInfo({ ids = [], comment = '' } = {}) {
    const sup = await supplyCrmInfo([...new Set(ids.map((x) => String(x || '').trim()).filter(Boolean))], comment);
    if (sup) return sup;
    const m = /B2B-(\d+)\s*·\s*B2B «/.exec(String(comment || ''));
    let o = m ? await db.get(`SELECT * FROM b2b_orders WHERE id = ? AND kind = 'client'`, [Number(m[1])]) : null;
    const list = [...new Set(ids.map((x) => String(x || '').trim()).filter(Boolean))];
    if (!o && list.length) {
      o = await db.get(`SELECT * FROM b2b_orders WHERE kind = 'client' AND id IN (
          SELECT id FROM b2b_orders WHERE crm_id != '' AND crm_id IN (SELECT value FROM json_each(?))
          UNION SELECT id FROM b2b_orders WHERE crm_ext != '' AND crm_ext IN (SELECT value FROM json_each(?))) ORDER BY id DESC LIMIT 1`,
      [JSON.stringify(list), JSON.stringify(list)]);
    }
    if (!o) return null;
    const [p, label, files] = await Promise.all([
      db.get(`SELECT name FROM b2b_partners WHERE id = ?`, [o.partner_id]),
      db.get(`SELECT id, name, mime, created_at FROM b2b_files WHERE order_id = ? AND kind = 'label' ORDER BY id DESC LIMIT 1`, [o.id]),
      // Усі документи партнера до замовлення (крім маркування): вид документа, чи друкувати («Чек для клієнта» тощо).
      db.all(`SELECT f.id, f.kind, f.name, f.created_at, t.name AS type_name, COALESCE(t.print, 1) AS print
        FROM b2b_files f LEFT JOIN b2b_doc_types t ON t.id = f.doc_type WHERE f.order_id = ? AND f.kind != 'label' ORDER BY COALESCE(t.sort, 99), f.id`, [o.id]),
    ]);
    // Обов'язкові види документів, яких ще немає.
    const types = await db.all(`SELECT id, name FROM b2b_doc_types WHERE partner_id = ? AND active = 1 AND required = 1 ORDER BY sort, id`, [o.partner_id]);
    const have = new Set(files.map((f) => f.type_name).filter(Boolean));
    return { id: o.id, number: orderNo(o.id), partner: p?.name || '', client_name: o.client_name, ttn: o.ttn || '', status: o.status, label: label || null,
      docs: files.map((f) => ({ id: f.id, name: f.name, created_at: f.created_at, title: f.type_name || FILE_KIND[f.kind] || 'Документ', print: Boolean(f.print) })),
      missing: types.filter((t) => !have.has(t.name)).map((t) => t.name) };
  }

  // Партнер — лише файли своїх замовлень.
  app.get('/api/b2b/p/files/:id', async (c) => {
    const p = await myPartner(c);
    const f = await db.get(`SELECT f.* FROM b2b_files f JOIN b2b_orders o ON o.id = f.order_id WHERE f.id = ? AND o.partner_id = ?`, [c.req.param('id'), p.id]);
    if (!f) throw fail(404, 'Файл не знайдено (маркування й інші файли зберігаються 30 днів).');
    return sendFile(f);
  });

  // Видалення замовлень і кошик — у edits.js.

  return { authorLine, parsePickup, pickupTxt, itemsTxt, itemsDiff, WHOLE, parseShipTo, crmOrderInfo, entityText, myEntity, orderText, deliveryOf, DELIVERY, debtOf, postpayInfo, overdueDays, labelInfo, labelDup, dupText, getOpen, rebuildOpen, unpaidTotal, limitsOf, applyNumbers, storeFile, sendFile, deleteFile, groupOf, FILE_KIND, ORDER_STATUS, priceItems, totalOf, itemRows, orderOf, orderDetail, publicOrder, supplyLeft, linePrice, aggLines, saveFile, log, tgAdmins, tgPartner, tgGroup, link, uah, h };
}
