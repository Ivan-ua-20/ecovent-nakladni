// Модуль «Перевірка»: автоматична звірка оплат, наложки й чеків відправлених замовлень LP-CRM (окрема вкладка).
//
// Дані збирає фонова задача (раз на 10 хв, частинами — ліміт запитів Cloudflare):
//  1) LP-CRM: номери замовлень у статусах «Отправлен / Ожидает выкупа / Завершено» за CHECK_DAYS днів, повні дані — лише нових
//     і тих, у кого змінився статус (вид оплати, сума, відділ, поле 1, ТТН, коментар);
//  2) ТТН: Нова пошта — відстеження пакетами по 100 (контроль оплати / грошовий переказ і сума); ROZETKA Delivery — сума
//     накладеного платежу (по кожному кабінету Розетки, поки не знайдемо ТТН); Prom — замовлення Prom з тією самою ТТН
//     (з уже завантажених замовлень маркетплейсів) і його оплата через API Prom: Пром-оплата (оплачено чи ні) або при отриманні.
//     ТТН «PRM-…» (Розетка Делівері, створені в Prom) перевіряємо саме так;
//  3) Checkbox: усі чеки кожного ФОП за ці дні (день, що минув, читаємо один раз; сьогодні й учора — повторно);
//  4) номер чека, прив'язаного до замовлення, — з вебінтерфейсу LP-CRM (API його не віддає) окремим користувачем LP-CRM:
//     тоді чек звіряємо точно, без підбору за товаром і сумою.
// Надходження на рахунки беремо з модуля платежів (Opendatabot) — він уже збирає їх сам.
// Сповіщень у Telegram модуль не надсилає (сповіщення про дублі ТТН / телефонів, як і раніше, надсилає аналітика).
// Висновки (що не так із замовленням) не зберігаємо: рахуємо під час показу сторінки з rules.js — завжди за свіжими даними.
import { need, fail, nowIso, kyivDay, num, round2, loadSettings, userName } from '../../core/common.js';
import { randomToken } from '../../core/auth.js';
import { getOrderCodesByStatus, getOrdersBatch, getStatuses, lpcrmBusy } from '../../integrations/lpcrm.js';
import { npTrackMany } from '../../integrations/novaposhta.js';
import { rzDeliveryList } from '../../integrations/rozetka.js';
import { promOrder, promPayment } from '../../integrations/prom.js';
import { hasCheckbox, listReceipts, getReceipt, cashierMe } from '../../integrations/checkbox.js';
import { lpWebLogin, lpWebReceipts, mainReceipt } from '../../integrations/lpcrm-web.js';
import { ttnOf } from '../analytics/index.js';
import { payRules, carrierOf, matchReceipts, findPayment, evaluate, partialOf, CLASSES, CARRIERS, PAY_DEFAULTS } from './rules.js';

export const CHECK_DAYS = 14; // замовлення, створені за останні 14 днів
const EVERY_MS = 10 * 60e3;
const RECEIPT_KEEP_DAYS = 45;
const LP_MAX = 5; // запитів до LP-CRM за крок (кожен — з паузою 1,5 с)
const CB_MAX = 12; // запитів до Checkbox за крок
const RD_MAX = 8; // запитів до Розетки за крок
const PROM_MAX = 8; // запитів до Prom за крок
const WEB_MAX = 4; // запитів до вебінтерфейсу LP-CRM за крок (вхід — 2 запити)
const WEB_BATCH = 150; // замовлень за запит до списку LP-CRM
const WEB_RECHECK_NONE_MS = 30 * 60e3; // замовлення без чека перечитуємо щопівгодини
const WEB_RECHECK_MS = 12 * 3600e3; // з чеком — раз на 12 год (могли пробити повернення / інший чек)
const WEB_FAIL_MS = 6 * 3600e3; // LP-CRM не пустила — не пробуємо 6 год (після кількох невдалих входів вона вимагає капчу)
const PROM_RECHECK_MS = 3600e3; // неоплачену Пром-оплату перевіряємо щогодини
const NP_RECHECK_MS = 12 * 3600e3; // наложку в ТТН НП перечитуємо раз на 12 год (ТТН могли змінити)
// Статуси, які перевіряємо (за назвою LP-CRM; запасні номери — як у LP-CRM Ековенту).
const STATUS_RE = /^(отправлен|відправлен|ожидает выкупа|очікує викупу|завершено|виконано)/i;
const STATUS_FALLBACK = [14, 53, 18];

const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const kyivDayOf = (iso) => (/(Z|[+-]\d\d:\d\d)$/.test(String(iso)) ? kyivDay(new Date(iso)) : String(iso || '').slice(0, 10));
const nameOf = (v) => String(v && typeof v === 'object' ? v.name ?? '' : v ?? '').trim();
const p9 = (v) => String(v || '').replace(/\D/g, '').slice(-9);

// Номер чека Checkbox (UUID), прив'язаний до замовлення в LP-CRM: шукаємо в усіх полях замовлення (крім товарів),
// бо назва поля в API може відрізнятися.
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;
export function receiptRefOf(raw, depth = 0) {
  if (!raw || typeof raw !== 'object' || depth > 2) return '';
  for (const [k, v] of Object.entries(raw)) {
    if (k === 'products' || k === 'goods' || k === 'items') continue;
    if (typeof v === 'string') { const m = v.match(UUID_RE); if (m) return m[0].toLowerCase(); }
    else if (v && typeof v === 'object') { const r = receiptRefOf(v, depth + 1); if (r) return r; }
  }
  return '';
}

// Замовлення LP-CRM → рядок chk_orders.
export function normalizeCheckOrder(raw) {
  const code = String(raw.order_id || '').trim();
  const day = String(raw.datetime || '').slice(0, 10);
  if (!code || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const ttn = ttnOf(raw);
  const delivery = String(raw.delivery_name || raw.delivery || '').trim().slice(0, 60);
  return {
    code, id: String(raw.id || ''), day, status: parseInt(raw.status, 10) || 0,
    payment: String(raw.payment ?? raw.payment_id ?? '').trim(),
    total: round2(num(raw.total)), office: String(raw.office ?? ''), channel: String(raw.additional_1 || '').trim().slice(0, 80),
    site: String(raw.site || '').trim().slice(0, 80), delivery, ttn, carrier: carrierOf(ttn, delivery),
    phone: p9(raw.phone), buyer: String(raw.bayer_name || '').trim().slice(0, 120), user: String(raw.user || '').trim().slice(0, 40),
    comment: String(raw.comment || '').trim().slice(0, 500),
    receipt_ref: receiptRefOf(raw),
    prepayment: round2(num(raw.prepayment)),
    dt: String(raw.datetime || '').slice(0, 19),
    goods: (Array.isArray(raw.products) ? raw.products : Object.values(raw.products || {})).map((p) => String(p?.product_id || '').trim()).filter((x) => /^\d+$/.test(x)).slice(0, 30).join(' '),
  };
}

export function mountChecks(app, { db, fetchFn, onCron, services = {} }) {
  const getJson = async (key, dflt = {}) => { try { return JSON.parse((await db.get(`SELECT value FROM settings WHERE key = ?`, [key]))?.value || 'null') ?? dflt; } catch { return dflt; } };
  // Те саме з уже прочитаних налаштувань (loadSettings) — без зайвого звернення до бази.
  const fromJson = (v, dflt = {}) => { try { return JSON.parse(v || 'null') ?? dflt; } catch { return dflt; } };
  const fromS = (s, key, dflt = {}) => { try { return JSON.parse(s[key] || 'null') ?? dflt; } catch { return dflt; } };
  const setJson = (key, v) => db.run(`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [key, JSON.stringify(v)]);
  const rules = async () => payRules(await getJson('chk_pay', {}));

  // Статуси LP-CRM, які перевіряємо, і їхні назви (раз на добу).
  async function statuses(cr, budget, s) {
    const st = fromS(s, 'chk_statuses');
    if (st.day === kyivDay() && st.ids?.length) return st;
    if (budget.lp >= LP_MAX) return st.ids?.length ? st : { ids: STATUS_FALLBACK, names: {} };
    budget.lp++;
    const data = await getStatuses(fetchFn, cr).catch(() => ({}));
    const names = Object.fromEntries(Object.entries(data).map(([id, v]) => [id, nameOf(v)]).filter(([, n]) => n));
    const ids = Object.entries(names).filter(([, n]) => STATUS_RE.test(n)).map(([id]) => Number(id));
    const out = { day: kyivDay(), ids: ids.length ? ids : STATUS_FALLBACK, names };
    await setJson('chk_statuses', out);
    return out;
  }

  // ---------------------------------------------------------------- 1) LP-CRM
  async function syncCrm(cr, budget, state, s) {
    const st = await statuses(cr, budget, s);
    const today = kyivDay();
    const from = addDays(today, -CHECK_DAYS);
    // Список номерів — раз на EVERY_MS (по статусу за запит); повні дані — нових і зі зміненим статусом.
    if (!state.listed || Date.now() - Date.parse(state.listed) >= EVERY_MS - 30e3) {
      const pass = state.pass && state.pass.at && Date.now() - Date.parse(state.pass.at) < EVERY_MS ? state.pass : { at: nowIso(), done: [] };
      const stmts = [];
      for (const sid of st.ids) {
        if (pass.done.includes(sid)) continue;
        if (budget.lp >= LP_MAX) { await db.batch(stmts); state.pass = pass; return { more: true }; }
        budget.lp++;
        const codes = await getOrderCodesByStatus(fetchFn, cr, sid, from, today);
        for (let i = 0; i < codes.length; i += 200) {
          stmts.push([`INSERT INTO chk_orders (code, status, listed_at) SELECT value, ?, ? FROM json_each(?) WHERE true
            ON CONFLICT(code) DO UPDATE SET status = excluded.status, listed_at = excluded.listed_at`, [sid, pass.at, JSON.stringify(codes.slice(i, i + 200))]]);
        }
        pass.done.push(sid);
      }
      await db.batch(stmts);
      state.listed = pass.at;
      state.pass = null;
    }
    const todo = (await db.all(`SELECT code FROM chk_orders WHERE listed_at >= ? AND fetched_status != status ORDER BY listed_at DESC LIMIT 300`, [state.listed])).map((r) => r.code);
    const room = Math.min(todo.length, (LP_MAX - budget.lp) * 100);
    if (room > 0) {
      budget.lp += Math.ceil(room / 100);
      const got = (await getOrdersBatch(fetchFn, cr, todo.slice(0, room))).map(normalizeCheckOrder).filter(Boolean);
      if (got.length) {
        await db.batch(got.map((o) => [`UPDATE chk_orders SET id = ?, day = ?, fetched_status = status, payment = ?, total = ?, office = ?, channel = ?, site = ?,
          delivery = ?, phone = ?, buyer = ?, user = ?, comment = ?,
          ref_state = CASE WHEN ? = '' OR receipt_ref = ? THEN ref_state ELSE '' END, receipt_ref = CASE WHEN ? = '' THEN receipt_ref ELSE ? END,
          web_at = '', prepayment = ?, dt = ?, goods = ?,
          ttn_at = CASE WHEN ttn = ? THEN ttn_at ELSE '' END, cod = CASE WHEN ttn = ? THEN cod ELSE 0 END, cod_kind = CASE WHEN ttn = ? THEN cod_kind ELSE '' END,
          ttn_err = CASE WHEN ttn = ? THEN ttn_err ELSE '' END, ttn = ?, carrier = ? WHERE code = ?`,
        [o.id, o.day, o.payment, o.total, o.office, o.channel, o.site, o.delivery, o.phone, o.buyer, o.user, o.comment, o.receipt_ref, o.receipt_ref, o.receipt_ref, o.receipt_ref, o.prepayment, o.dt, o.goods, o.ttn, o.ttn, o.ttn, o.ttn, o.ttn, o.carrier, o.code]]));
      }
      // Замовлення, яких LP-CRM не віддала (видалені тощо), — щоб не просити їх щоразу.
      const seen = new Set(got.map((o) => o.code));
      const lost = todo.slice(0, room).filter((c) => !seen.has(c));
      if (lost.length) await db.run(`UPDATE chk_orders SET fetched_status = status WHERE code IN (SELECT value FROM json_each(?))`, [JSON.stringify(lost)]);
      if (todo.length > room) return { more: true };
    } else if (todo.length) return { more: true };
    return {};
  }

  // ---------------------------------------------------------------- 2) ТТН
  async function syncNp(budget) {
    const acc = await db.get(`SELECT api_key FROM np_accounts WHERE active = 1 ORDER BY id LIMIT 1`).catch(() => null);
    if (!acc?.api_key) return { skipped: 'немає кабінету Нової пошти' };
    const border = new Date(Date.now() - NP_RECHECK_MS).toISOString();
    const rows = await db.all(`SELECT code, ttn, phone FROM chk_orders WHERE carrier = 'np' AND listed_at != '' AND (ttn_at = '' OR ttn_at < ?)
      ORDER BY ttn_at, day DESC LIMIT 200`, [border]);
    for (let i = 0; i < rows.length && budget.np < 2; i += 100) {
      budget.np++;
      const part = rows.slice(i, i + 100);
      const map = await npTrackMany(fetchFn, acc.api_key, part.map((r) => ({ ttn: r.ttn, phone: r.phone })));
      const now = nowIso();
      await db.batch(part.map((r) => {
        const t = map.get(r.ttn);
        if (!t) return [`UPDATE chk_orders SET ttn_at = ?, ttn_err = 'Нова пошта не знайшла ТТН' WHERE code = ?`, [now, r.code]];
        const kind = t.ctrl > 0 ? 'ctrl' : t.redelivery > 0 ? 'redelivery' : '';
        return [`UPDATE chk_orders SET ttn_at = ?, ttn_err = '', cod = ?, cod_kind = ? WHERE code = ?`, [now, t.ctrl || t.redelivery || 0, kind, r.code]];
      }));
    }
    return {};
  }

  async function syncRd(budget, s) {
    const accs = await db.all(`SELECT * FROM rz_accounts WHERE active = 1 ORDER BY id`).catch(() => []);
    if (!accs.length || !services.marking?.rozetkaToken) return { skipped: 'немає кабінетів Розетки' };
    const rows = await db.all(`SELECT code, ttn FROM chk_orders WHERE carrier = 'rd' AND listed_at != '' AND ttn_at = '' AND ttn_err = '' ORDER BY day DESC LIMIT 10`);
    const tried = fromS(s, 'chk_rd_tried'); // ТТН → кабінети, де вже шукали
    const ups = [];
    for (const r of rows) {
      let found = null;
      for (const a of accs) {
        if ((tried[r.ttn] || []).includes(a.id)) continue;
        if (budget.rd >= RD_MAX) { await db.batch(ups); await setJson('chk_rd_tried', tried); return { more: true }; }
        budget.rd++;
        try {
          const tok = await services.marking.rozetkaToken(a);
          found = (await rzDeliveryList(fetchFn, tok, { ttn: r.ttn })).rows.find((x) => x.ttn.toUpperCase() === r.ttn.toUpperCase()) || null;
        } catch (e) { if (e.pending) throw e; }
        (tried[r.ttn] ||= []).push(a.id);
        if (found) break;
      }
      const now = nowIso();
      if (found) ups.push([`UPDATE chk_orders SET ttn_at = ?, ttn_err = '', cod = ?, cod_kind = ? WHERE code = ?`, [now, found.cod || 0, found.cod > 0 ? 'cod' : '', r.code]]);
      else ups.push([`UPDATE chk_orders SET ttn_at = ?, ttn_err = 'ТТН не знайдено в жодному кабінеті Розетки' WHERE code = ?`, [now, r.code]]);
      delete tried[r.ttn];
    }
    await db.batch(ups);
    await setJson('chk_rd_tried', tried);
    return {};
  }

  // Prom: замовлення з тією самою ТТН (серед уже завантажених замовлень маркетплейсів) → оплата через API Prom.
  async function syncProm(budget) {
    const accs = new Map((await db.all(`SELECT id, token FROM prom_accounts WHERE active = 1`).catch(() => [])).map((a) => [a.id, a.token]));
    if (!accs.size) return { skipped: 'немає магазинів Prom' };
    const from = addDays(kyivDay(), -CHECK_DAYS - 30);
    const mp = await db.all(`SELECT account_id, id, ttn FROM mp_orders WHERE mp = 'prom' AND created_at >= ? AND ttn != ''`, [from]).catch(() => []);
    const byTtn = new Map(mp.map((m) => [String(m.ttn).replace(/\s/g, '').toUpperCase(), m]));
    if (!byTtn.size) return {};
    const hourAgo = new Date(Date.now() - PROM_RECHECK_MS).toISOString();
    const rows = (await db.all(`SELECT code, ttn, carrier, total FROM chk_orders WHERE listed_at != '' AND ttn != '' AND (mp_at = '' OR (mp_pay = 'prosale_unpaid' AND mp_at < ?))
      ORDER BY day DESC LIMIT 400`, [hourAgo])).filter((r) => byTtn.has(String(r.ttn).replace(/\s/g, '').toUpperCase()));
    const ups = [];
    let more = false;
    for (const r of rows) {
      const m = byTtn.get(String(r.ttn).replace(/\s/g, '').toUpperCase());
      const token = accs.get(m.account_id);
      if (!token) continue;
      if (budget.prom >= PROM_MAX) { more = true; break; }
      budget.prom++;
      let o = null;
      try { o = await promOrder(fetchFn, token, m.id); } catch (e) { if (e.pending) { await db.batch(ups); throw e; } continue; }
      if (!o) continue;
      const p = promPayment(o);
      const pay = p.kind === 'prosale' ? (p.paid ? 'prosale_paid' : 'prosale_unpaid') : p.kind;
      const now = nowIso();
      ups.push([`UPDATE chk_orders SET mp_pay = ?, mp_pay_name = ?, mp_at = ? WHERE code = ?`, [pay, p.name.slice(0, 80), now, r.code]]);
      // ТТН «PRM-…»: наложку бачимо лише через спосіб оплати в Prom (при отриманні — наложка на суму замовлення Prom).
      if (r.carrier === 'prm') ups.push([`UPDATE chk_orders SET ttn_at = ?, ttn_err = '', cod = ?, cod_kind = ? WHERE code = ?`, [now, p.kind === 'cod' ? (p.total || r.total) : 0, p.kind === 'cod' ? 'prom' : '', r.code]]);
    }
    await db.batch(ups);
    return { more };
  }

  // ---------------------------------------------------------------- 3) Checkbox
  // Каси Checkbox для перевірки («Перевірка → Налаштування», як у модулі Checkbox LP-CRM). Для клієнта Checkbox каса —
  // об'єкт із полями доступу; токен кешується за id `k<id>` (окремо від ФОП накладних).
  const asCb = (k) => ({ id: `k${k.id}`, dbId: k.id, short_name: k.org_title || k.name, checkbox_login: k.login, checkbox_password: k.password, checkbox_license: k.license, checkbox_pin: k.pin });
  const canSign = (k) => k.active && hasCheckbox(asCb(k));
  // Ключ організації каси: код з Checkbox (ІПН / ЄДРПОУ), поки його немає — назва без пробілів і розділових знаків.
  const orgKey = (k) => String(k.org_code || '').trim() || String(k.org_title || k.name || '').toLowerCase().replace(/[^a-zа-яіїєґ0-9]/gi, '');
  // Каси, до яких Checkbox не пускає (за останні 6 год): { id каси: { at, msg } }.
  const cbFails = (s) => Object.fromEntries(Object.entries(fromS(s, 'chk_cb_fail')).filter(([, v]) => Date.now() - Date.parse(v.at) < 6 * 3600e3));
  // Чеки читаємо по одному касиру на організацію: через нього видно чеки всіх кас цього ФОП / ТОВ.
  const readers = (list, fails) => {
    const reps = new Map();
    for (const k of list) if (canSign(k) && !fails[k.id] && !reps.has(orgKey(k))) reps.set(orgKey(k), k);
    return [...reps.values()].map(asCb);
  };
  async function syncReceipts(budget, s) {
    const fops = readers(await db.all(`SELECT * FROM chk_cashiers ORDER BY lp_active DESC, id`), cbFails(s));
    if (!fops.length) return { skipped: 'немає кас Checkbox з доступом' };
    const today = kyivDay();
    const from = addDays(today, -CHECK_DAYS);
    const days = (await db.all(`SELECT fop_id, day, done, at FROM chk_days WHERE day >= ?`, [from]));
    const have = new Map(days.map((d) => [`${d.fop_id}|${d.day}`, d]));
    const errors = {};
    const fails = cbFails(s);
    budget.cbFail = fails; // той самий об'єкт — щоб пошук чеків за номером у цьому ж кроці теж оминув цю касу
    const stmts = []; // усе — одним пакетом наприкінці (ліміт звернень до бази на запит)
    const keepFails = () => stmts.push([`INSERT INTO settings (key, value) VALUES ('chk_cb_fail', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [JSON.stringify(fails)]]);
    const flush = async () => { for (let i = 0; i < stmts.length; i += 100) await db.batch(stmts.slice(i, i + 100)); stmts.length = 0; };
    for (const f of fops) {
      for (let d = today; d >= from; d = addDays(d, -1)) {
        const h = have.get(`${f.dbId}|${d}`);
        if (h?.done) continue;
        // сьогодні й учора — не частіше разу на EVERY_MS
        if (h && d >= addDays(today, -1) && Date.now() - Date.parse(h.at || 0) < EVERY_MS - 30e3) continue;
        // Межі дня за Києвом: шукаємо з запасом у 3 год з обох боків, а день чека визначаємо за його часом.
        const fromIso = new Date(Date.parse(`${d}T00:00:00Z`) - 3 * 3600e3).toISOString();
        const toIso = new Date(Date.parse(`${d}T00:00:00Z`) + 27 * 3600e3).toISOString();
        let offset = 0;
        let rows = [];
        try {
          for (;;) {
            if (budget.cb >= CB_MAX) { keepFails(); await flush(); return { more: true, errors }; }
            budget.cb++;
            const page = await listReceipts(fetchFn, f, fromIso, toIso, offset);
            rows.push(...page.rows);
            if (!page.more) break;
            offset += 100;
          }
        } catch (e) {
          if (e.pending) { await flush(); throw e; }
          errors[f.short_name] = e.message;
          // Checkbox не пускає (невірний логін / пароль, забагато спроб) — не стукаємо 6 год, щоб не заблокувати касу.
          if (e.status === 401 || e.status === 403) {
            fails[f.dbId] = { at: nowIso(), msg: e.message.replace(/^Checkbox \d+: /, '') };
            stmts.push([`UPDATE chk_cashiers SET error = ? WHERE id = ?`, [fails[f.dbId].msg.slice(0, 200), f.dbId]]);
          }
          break; // ця каса — наступного разу
        }
        rows = rows.filter((r) => kyivDayOf(r.at) === d);
        stmts.push(...rows.map((r) => [`INSERT INTO chk_receipts (id, fop_id, day, at, type, total, fiscal, pays, refs, goods) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET type = excluded.type, total = excluded.total, pays = excluded.pays, refs = excluded.refs, goods = excluded.goods`,
        [r.id, f.dbId, d, r.at, r.type, r.total, r.fiscal, JSON.stringify(r.pays), r.refs, r.goods || '']]));
        stmts.push([`INSERT INTO chk_days (fop_id, day, done, at) VALUES (?, ?, ?, ?) ON CONFLICT(fop_id, day) DO UPDATE SET done = excluded.done, at = excluded.at`,
          [f.dbId, d, d < addDays(today, -1) ? 1 : 0, nowIso()]]);
      }
    }
    keepFails();
    await flush();
    return { errors };
  }

  // ---------------------------------------------------------------- 4) чек, прив'язаний у LP-CRM
  // API LP-CRM номера чека не віддає — читаємо його зі списку замовлень вебінтерфейсу (той самий, що бачить менеджер),
  // окремим користувачем LP-CRM (логін і пароль — у «Перевірка → Налаштування»). У LP-CRM нічого не змінюємо.
  async function syncLpWeb(budget, s) {
    const login = s.chk_lp_login; const pass = s.chk_lp_pass;
    if (!login || !pass) return { skipped: 'немає входу в LP-CRM' };
    const web = fromS(s, 'chk_lp_web');
    if (web.error_at && Date.now() - Date.parse(web.error_at) < WEB_FAIL_MS) return { skipped: web.error };
    // Захист сайту LP-CRM заблокував адресу — сам більше не пробуємо (кожна спроба продовжує блокування), лише кнопка «Перевірити вхід».
    if (web.blocked) return { skipped: web.error };
    const rows = await db.all(`SELECT code, id FROM chk_orders WHERE listed_at != '' AND id != '' AND day != ''
      AND (web_at = '' OR (web_refs IN ('', '[]', '?') AND web_at < ?) OR web_at < ?)
      ORDER BY web_at != '', web_at, day DESC LIMIT ?`,
    [new Date(Date.now() - WEB_RECHECK_NONE_MS).toISOString(), new Date(Date.now() - WEB_RECHECK_MS).toISOString(), WEB_BATCH * 3]);
    if (!rows.length) return {};
    let cookie = web.cookie || '';
    const ups = [];
    let more = false; let err = '';
    try {
      for (let i = 0; i < rows.length; i += WEB_BATCH) {
        if (budget.web >= WEB_MAX - (cookie ? 0 : 2)) { more = true; break; }
        const part = rows.slice(i, i + WEB_BATCH);
        let got = null;
        for (let attempt = 0; !got; attempt++) {
          if (!cookie) { budget.web += 2; cookie = await lpWebLogin(fetchFn, s.lpcrm_subdomain, login, pass); web.login_at = nowIso(); }
          budget.web++;
          try { got = await lpWebReceipts(fetchFn, s.lpcrm_subdomain, cookie, part.map((r) => r.id)); } catch (e) {
            if (!e.expired || attempt > 0) throw e;
            cookie = ''; // сесія скінчилась — увійти ще раз
            if (budget.web > WEB_MAX - 3) { more = true; break; }
          }
        }
        if (!got) break;
        cookie = got.mergeCookie(cookie);
        const seen = new Set(got.seen);
        const at = nowIso();
        for (const r of part) {
          // Замовлення, якого цей користувач LP-CRM не бачить (немає доступу до відділу), — позначаємо «?».
          if (!seen.has(String(r.id))) { ups.push([`UPDATE chk_orders SET web_at = ?, web_refs = '?' WHERE code = ?`, [at, r.code]]); continue; }
          const list = got.byCode[r.code] || [];
          const main = mainReceipt(list);
          const ref = main ? main.uuid : '';
          ups.push([`UPDATE chk_orders SET web_at = ?, web_refs = ?, ref_state = CASE WHEN receipt_ref = ? THEN ref_state ELSE '' END, receipt_ref = ? WHERE code = ?`,
            [at, JSON.stringify(list), ref, ref, r.code]]);
        }
      }
      Object.assign(web, { ok_at: nowIso(), error: '', error_at: '' });
    } catch (e) {
      if (e.pending) more = true;
      else {
        err = e.message;
        web.error = e.message.slice(0, 200);
        // Невірний логін / пароль — пауза, щоб LP-CRM не заблокувала вхід капчею; збій мережі — спробуємо наступного разу.
        if (e.auth) { web.error_at = nowIso(); cookie = ''; }
        // Захист сайту не пропустив — пароль не перевірявся; спробуємо через годину, а не через 6.
        if (e.blocked) { web.blocked = true; cookie = ''; }
      }
    }
    web.cookie = cookie;
    ups.push([`INSERT INTO settings (key, value) VALUES ('chk_lp_web', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [JSON.stringify(web)]]);
    for (let i = 0; i < ups.length; i += 100) await db.batch(ups.slice(i, i + 100));
    if (rows.length >= WEB_BATCH * 3) more = true;
    return { more, error: err ? `LP-CRM (номери чеків): ${err}` : undefined };
  }

  // Чеки, прив'язані до замовлень у LP-CRM, яких немає серед завантажених (інший день, інша каса): беремо за номером
  // з кожної каси з доступом. Жодна не бачить — каса цього ФОП не підключена в сервісі (ref_state = nofop).
  async function syncReceiptRefs(budget, s) {
    const mark = [`UPDATE chk_orders SET ref_state = 'ok' WHERE ref_state = '' AND receipt_ref != '' AND receipt_ref IN (SELECT id FROM chk_receipts)`, []];
    if (budget.cb >= CB_MAX) { await db.batch([mark]); return { more: true }; }
    const rows = await db.all(`SELECT o.code, o.receipt_ref FROM chk_orders o WHERE o.listed_at != '' AND o.receipt_ref != '' AND o.ref_state = ''
      AND NOT EXISTS (SELECT 1 FROM chk_receipts r WHERE r.id = o.receipt_ref) ORDER BY o.day DESC LIMIT 20`);
    if (!rows.length) { await db.batch([mark]); return {}; }
    const failed = { ...cbFails(s), ...(budget.cbFail || {}) };
    const fops = readers(await db.all(`SELECT * FROM chk_cashiers ORDER BY lp_active DESC, id`), failed);
    const tried = fromS(s, 'chk_ref_tried'); // чек → каси, де вже шукали
    const ups = [mark];
    let more = false;
    for (const r of rows) {
      let got = null; let fopId = null;
      for (const f of fops) {
        if ((tried[r.receipt_ref] || []).includes(f.dbId)) continue;
        if (budget.cb >= CB_MAX) { more = true; break; }
        budget.cb++;
        try { got = await getReceipt(fetchFn, f, r.receipt_ref); } catch (e) { if (e.pending) { more = true; break; } }
        (tried[r.receipt_ref] ||= []).push(f.dbId);
        if (got) { fopId = f.dbId; break; }
      }
      if (more) break;
      if (got) {
        ups.push([`INSERT INTO chk_receipts (id, fop_id, day, at, type, total, fiscal, pays, refs, goods) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
          [got.id, fopId, kyivDayOf(got.at) || kyivDay(), got.at, got.type, got.total, got.fiscal, JSON.stringify(got.pays), got.refs, got.goods || '']]);
        ups.push([`UPDATE chk_orders SET ref_state = 'ok' WHERE code = ?`, [r.code]]);
      } else ups.push([`UPDATE chk_orders SET ref_state = 'nofop' WHERE code = ?`, [r.code]]);
      delete tried[r.receipt_ref];
    }
    ups.push([`INSERT INTO settings (key, value) VALUES ('chk_ref_tried', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [JSON.stringify(tried)]]);
    await db.batch(ups);
    return { more };
  }

  // Один крок збору (фонова задача або кнопка «Оновити зараз»). Замок — щоб два звернення не робили одне й те саме.
  async function step({ force = false } = {}) {
    const s = await loadSettings(db);
    if (!s.lpcrm_subdomain || !s.lpcrm_key) return { skipped: 'LP-CRM не налаштовано' };
    const state = fromS(s, 'chk_state');
    if (!force && state.finished && Date.now() - Date.parse(state.finished) < EVERY_MS - 30e3 && !state.more) return { fresh: true };
    const lock = await db.run(`INSERT INTO settings (key, value) VALUES ('chk_lock', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE settings.value < ?`,
      [nowIso(), new Date(Date.now() - 5 * 60e3).toISOString()]);
    if (!lock.changes) return { busy: true };
    // Нові поля замовлення (версія даних) — один раз перечитати повні дані всіх замовлень.
    if (state.data_v !== 5) { await db.run(`UPDATE chk_orders SET fetched_status = 0`); state.data_v = 5; } // + товари й час замовлення
    // З версії 5 чеки прив'язані до кас «Перевірки» (не ФОП накладних) — кеш чеків один раз очищуємо й читаємо заново.
    if (state.cash_v !== 2) { // 2 — у чеках з'явилися товари: кеш чеків читаємо заново
      await db.batch([[`DELETE FROM chk_receipts`, []], [`DELETE FROM chk_days`, []], [`UPDATE chk_orders SET ref_state = ''`, []],
        [`DELETE FROM settings WHERE key IN ('chk_cb_fail', 'chk_ref_tried')`, []]]);
      state.cash_v = 2;
      for (const k of ['chk_cb_fail', 'chk_ref_tried']) delete s[k];
    }
    if (state.prom_v !== 2) { await db.run(`UPDATE chk_orders SET mp_at = '' WHERE mp_pay = 'other'`); state.prom_v = 2; }
    const budget = { lp: 0, np: 0, rd: 0, prom: 0, cb: 0, web: 0 };
    const res = {};
    try {
      const cr = { subdomain: s.lpcrm_subdomain, key: s.lpcrm_key };
      if (!force && lpcrmBusy()) res.crm = { busy: true }; // хтось зараз формує накладну — LP-CRM наступного разу
      else res.crm = await syncCrm(cr, budget, state, s).catch((e) => { if (e.pending) throw e; return { error: e.message }; });
      res.np = await syncNp(budget).catch((e) => { if (e.pending) throw e; return { error: e.message }; });
      res.rd = await syncRd(budget, s).catch((e) => { if (e.pending) throw e; return { error: e.message }; });
      res.prom = await syncProm(budget).catch((e) => { if (e.pending) throw e; return { error: e.message }; });
      res.cb = await syncReceipts(budget, s).catch((e) => { if (e.pending) throw e; return { error: e.message }; });
      res.web = await syncLpWeb(budget, s).catch((e) => { if (e.pending) throw e; return { error: e.message }; });
      res.refs = await syncReceiptRefs(budget, s).catch((e) => { if (e.pending) throw e; return { error: e.message }; });
    } catch (e) {
      if (!e.pending) throw e;
      res.more = true;
    } finally {
      const more = Boolean(res.more || res.crm?.more || res.rd?.more || res.prom?.more || res.cb?.more || res.web?.more || res.refs?.more);
      const errs = [res.crm?.error, res.np?.error, res.rd?.error, res.prom?.error && `Prom: ${res.prom.error}`, res.cb?.error, res.web?.error, ...Object.entries(res.cb?.errors || {}).map(([k, v]) => `Checkbox ${k}: ${v}`)].filter(Boolean);
      Object.assign(state, { more, finished: more ? state.finished : nowIso(), at: nowIso(), errors: errs.slice(0, 5) });
      // Стан, зняття замка і (раз на добу) чистка старих даних — одним пакетом.
      const fin = [];
      if (state.pruned !== kyivDay()) {
        const border = addDays(kyivDay(), -RECEIPT_KEEP_DAYS);
        fin.push([`DELETE FROM chk_orders WHERE (day != '' AND day < ?) OR listed_at < ?`, [addDays(kyivDay(), -CHECK_DAYS - 7), border]], [`DELETE FROM chk_receipts WHERE day < ?`, [border]], [`DELETE FROM chk_days WHERE day < ?`, [border]]);
        state.pruned = kyivDay();
      }
      fin.push([`INSERT INTO settings (key, value) VALUES ('chk_state', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [JSON.stringify(state)]],
        [`UPDATE settings SET value = '' WHERE key = 'chk_lock'`, []]);
      await db.batch(fin);
      res.more = more;
    }
    res.budget = budget;
    return res;
  }
  onCron('checks', 'Перевірка: оплати, наложка й чеки відправлених замовлень (раз на 10 хв)', () => step());

  // ---------------------------------------------------------------- показ
  // Усе для оцінки за період: замовлення, чеки, надходження, ФОП, відділи. Відповідь рахується тут, з rules.js.
  async function build(from, to) {
    const recFrom = addDays(kyivDay(), -CHECK_DAYS - 7); const recTo = addDays(kyivDay(), 1);
    // Останній завершений прохід списків (state.listed): замовлення, яких у ньому немає, вийшли з цих статусів.
    const listed = (await getJson('chk_state', {})).listed || '';
    const cbFailRaw = (await db.get(`SELECT value FROM settings WHERE key = 'chk_cb_fail'`))?.value || '{}';
    const [rs, orders, receipts, fopsAll, offices, channels, accounts, txs, stNames, cashList] = await Promise.all([
      rules(),
      // Чеки підбираємо по ВСІХ зібраних замовленнях (не лише за обраний період) — щоб результат не залежав від періоду
      // на екрані; показуємо потім лише замовлення періоду.
      db.all(`SELECT * FROM chk_orders WHERE listed_at != '' AND listed_at >= ? AND day != '' ORDER BY day DESC, code DESC`, [listed]),
      // чеки за період + прив'язані в LP-CRM до замовлень періоду (можуть бути з іншого дня)
      db.all(`SELECT * FROM chk_receipts WHERE day BETWEEN ? AND ? OR id IN (SELECT receipt_ref FROM chk_orders WHERE receipt_ref != '')`, [recFrom, recTo]),
      db.all(`SELECT id, short_name, ipn, iban, active, checkbox_login, checkbox_password, checkbox_license, checkbox_pin FROM fops`),
      db.all(`SELECT office_id, name, fop_id FROM offices`),
      db.all(`SELECT name, fop_id FROM channels`),
      db.all(`SELECT iban, code, name, alias FROM odb_accounts`).catch(() => []),
      db.all(`SELECT id, date, amount, purpose, iban, payer_name, our_code FROM odb_tx WHERE date >= ? AND date < ?`, [addDays(from, -7), addDays(to, 3)]).catch(() => []),
      getJson('chk_statuses', {}),
      db.all(`SELECT id, name, login, password, license, pin, offices, lp_active, active, org_title, org_code FROM chk_cashiers ORDER BY lp_active DESC, id`),
    ]);
    const marks = new Map((await db.all(`SELECT * FROM chk_marks`)).map((m) => [m.code, m]));
    // Каси: назва (організація з Checkbox або як у LP-CRM), організація, відділи LP-CRM.
    const fops = Object.fromEntries(cashList.map((k) => [String(k.id), k.org_title || k.name]));
    const orgOf = new Map(cashList.map((k) => [String(k.id), orgKey(k)]));
    const sameOrg = (a, b) => a != null && b != null && orgOf.get(String(a)) === orgOf.get(String(b));
    const failed = cbFails(Object.fromEntries([['chk_cb_fail', cbFailRaw]]));
    const readable = new Set(readers(cashList, failed).map((f) => orgOf.get(String(f.dbId))));
    // Каси відділу — усі, де цей відділ вказано (і ввімкнені, і вимкнені в LP-CRM; ввімкнені — першими).
    // Чек будь-якої з цих організацій для відділу правильний.
    const cashByOffice = new Map();
    for (const k of cashList) {
      let offs = []; try { offs = JSON.parse(k.offices || '[]'); } catch { /* порожньо */ }
      for (const off of offs) { if (!cashByOffice.has(String(off))) cashByOffice.set(String(off), []); cashByOffice.get(String(off)).push(k.id); }
    }
    const cashByCode = new Map(cashList.filter((k) => k.org_code).map((k) => [String(k.org_code).trim(), k.id]));
    const fopByIpn = new Map(fopsAll.filter((f) => f.ipn).map((f) => [String(f.ipn).trim(), f.id]));
    const fopByIban = new Map(fopsAll.filter((f) => f.iban).map((f) => [String(f.iban).replace(/\s/g, '').toUpperCase(), f.id]));
    const fopName = Object.fromEntries(fopsAll.map((f) => [String(f.id), f.short_name]));
    const accByIban = new Map(accounts.map((a) => [String(a.iban).toUpperCase(), a]));
    const officeName = new Map(offices.map((o) => [String(o.office_id), o.name]));
    const names = stNames.names || {};
    // Яка каса має пробити чек — як у модулі Checkbox LP-CRM: за відділом замовлення.
    for (const o of orders) {
      o.status_name = names[o.status] || '';
      const ids = cashByOffice.get(String(o.office)) || [];
      const orgs = new Set(ids.map((id) => orgOf.get(String(id))));
      o.fopId = ids[0] ?? null; // для показу «каса відділу»
      o.fopOk = ids.length ? (id) => orgs.has(orgOf.get(String(id))) : null; // чек цієї каси підходить відділу?
      o.canRead = ids.some((id) => readable.has(orgOf.get(String(id))));
      // Чеки з LP-CRM (вебінтерфейс): webSeen — перевірено й замовлення видно; webList — усі прив'язані чеки.
      o.webSeen = Boolean(o.web_at) && o.web_refs !== '?';
      try { o.webList = o.webSeen ? JSON.parse(o.web_refs || '[]') : []; } catch { o.webList = []; }
    }
    // Коди товарів LP-CRM (довідник «Каталог»: product_id → код у квадратних дужках назви) — для зіставлення з чеком за товарами.
    const pids = [...new Set(orders.flatMap((o) => String(o.goods || '').split(' ').filter(Boolean)))];
    const codeOf = new Map();
    for (let i = 0; i < pids.length; i += 500) {
      const part = await db.all(`SELECT product_id, code FROM crm_products WHERE product_id IN (SELECT value FROM json_each(?))`, [JSON.stringify(pids.slice(i, i + 500).map(Number))]).catch(() => []);
      for (const p of part) codeOf.set(String(p.product_id), String(p.code || ''));
    }
    for (const o of orders) o.goodsKeys = String(o.goods || '').split(' ').filter(Boolean).map((id) => [id, codeOf.get(id)].filter(Boolean));
    const recs = receipts.map((r) => ({ ...r, pays: (() => { try { return JSON.parse(r.pays); } catch { return []; } })() }));
    const matched = matchReceipts(orders, recs, sameOrg, (o) => rs[String(o.payment)]?.cb || '');
    const txRows = txs.map((t) => {
      const iban = String(t.iban || '').toUpperCase();
      const acc = accByIban.get(iban);
      const code = String(t.our_code || acc?.code || '').trim();
      const fid = fopByIban.get(iban) || fopByIpn.get(code);
      // fop_id — каса тієї ж організації (для порівняння з чеком); account — куди прийшли гроші, для людини.
      return { ...t, day: String(t.date).slice(0, 10), fop_id: cashByCode.get(code) ?? null, account: (fid && fopName[String(fid)]) || acc?.alias || acc?.name || iban.slice(-8) };
    });
    // Надходження за сумою (до гривні) — щоб не перебирати всі для кожного замовлення.
    const txByAmount = new Map();
    for (const t of txRows) for (const k of [Math.round(t.amount), Math.round(t.amount) - 1, Math.round(t.amount) + 1]) { if (!txByAmount.has(k)) txByAmount.set(k, []); txByAmount.get(k).push(t); }
    // Можливі дублі: той самий телефон у кількох відправлених замовленнях, створених у межах 3 днів.
    const byPhone = new Map();
    for (const o of orders) if (o.phone.length === 9) { if (!byPhone.has(o.phone)) byPhone.set(o.phone, []); byPhone.get(o.phone).push(o); }
    const byTtn = new Map();
    for (const o of orders) { const t = String(o.ttn || '').replace(/\s/g, '').toUpperCase(); if (t) { if (!byTtn.has(t)) byTtn.set(t, []); byTtn.get(t).push(o); } }
    const today = kyivDay();
    const rows = orders.filter((o) => o.day >= from && o.day <= to).map((o) => {
      const rule = rs[String(o.payment)];
      const part = rule?.cls === 'cod' ? (o.prepayment > 0 || partialOf(o.comment)) : null;
      const dup = (byPhone.get(o.phone) || []).filter((x) => x !== o && Math.abs(Date.parse(x.day) - Date.parse(o.day)) <= 3 * 86400e3).map((x) => x.id || x.code);
      const receipt = matched.get(o.code) || null;
      const payment = rule?.cls === 'bank' ? findPayment(o, txByAmount.get(Math.round(o.total)) || [], o.total) : null;
      const dupTtn = (byTtn.get(String(o.ttn || '').replace(/\s/g, '').toUpperCase()) || []).filter((x) => x !== o).map((x) => x.id || x.code);
      // Чек можна вимагати, лише якщо касу відділу внесено й до неї є доступ.
      const canReceipt = o.fopId != null && o.canRead;
      const ev = evaluate(o, { rules: rs, receipt, similar: receipt ? null : matched.similar?.get(o.code) || null, fops, expectedFop: o.fopId, payment, today, dup: dup.filter((x) => !dupTtn.includes(x)), dupTtn, canReceipt, sameOrg, fopOk: o.fopOk, noCashier: o.fopId == null });
      return {
        code: o.code, id: o.id, day: o.day, status: o.status_name || String(o.status), total: o.total,
        payment: rule?.name || (o.payment ? `Оплата ${o.payment}` : '—'), cls: rule?.cls || '', partial: Boolean(part),
        office: officeName.get(String(o.office)) || o.office, channel: o.channel, site: o.site, buyer: o.buyer, phone: o.phone, user: o.user, comment: o.comment,
        ttn: o.ttn, carrier: CARRIERS[o.carrier] || '', cod: o.cod, cod_kind: o.cod_kind, mp_pay: o.mp_pay ? o.mp_pay_name || o.mp_pay : '',
        receipt: receipt ? { id: receipt.id, total: receipt.total, fop: fops[String(receipt.fop_id)] || '', at: receipt.at, pays: receipt.pays.map((p) => p.label || p.type).filter(Boolean), bySum: Boolean(receipt.bySum), url: `https://check.checkbox.ua/${receipt.id}` }
          : o.receipt_ref ? { id: o.receipt_ref, total: null, fop: '', at: '', pays: [], bySum: false, url: `https://check.checkbox.ua/${o.receipt_ref}`, crmOnly: true } : null,
        expected_fop: o.fopId ? fops[String(o.fopId)] || '' : '',
        // Рішення людини: «усе добре» / «не зважати» — замовлення більше не рахується проблемою; «надіслано в групу» — лишається.
        check_level: ev.level,
        level: marks.get(o.code)?.mark === 'ok' && ev.level !== 'skip' ? 'ok' : marks.get(o.code)?.mark === 'skip' ? 'skip' : ev.level,
        mark: marks.get(o.code) ? { mark: marks.get(o.code).mark, who: marks.get(o.code).who, at: marks.get(o.code).at, sent_at: marks.get(o.code).sent_at, sent_by: marks.get(o.code).sent_by } : null,
        items: ev.items,
      };
    });
    return { rows, recs, matched, orders, fops, failed: Object.entries(failed).map(([id, v]) => `${fops[id] || id} — ${v.msg}`), cashList };
  }

  const period = (c) => {
    const today = kyivDay();
    const ok = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '');
    let from = ok(c.req.query('from')) ? c.req.query('from') : addDays(today, -6); // типово — останні 7 днів
    let to = ok(c.req.query('to')) ? c.req.query('to') : today;
    if (from < addDays(today, -CHECK_DAYS - 7)) from = addDays(today, -CHECK_DAYS - 7);
    if (to < from) to = from;
    return { from, to };
  };

  app.get('/api/checks', async (c) => {
    need(c, 'users');
    const { from, to } = period(c);
    const { rows, failed, cashList } = await build(from, to);
    const counts = rows.reduce((a, r) => { a[r.level] = (a[r.level] || 0) + 1; return a; }, {});
    // Увімкнені в LP-CRM каси без пароля / ключа — чеки їхніх відділів не звіряємо.
    const noCb = cashList.filter((k) => k.lp_active && k.active && !canSign(k)).map((k) => k.name);
    const state = await getJson('chk_state', {});
    return c.json({ from, to, rows, counts, no_checkbox: noCb, cb_failed: failed, state: { at: state.at || '', finished: state.finished || '', more: Boolean(state.more), errors: state.errors || [] } });
  });

  // Чеки за день по ФОП (замість зошита): кожен чек — з яким замовленням зіставлено; без замовлення — окремо.
  app.get('/api/checks/receipts', async (c) => {
    need(c, 'users');
    const day = /^\d{4}-\d{2}-\d{2}$/.test(c.req.query('day') || '') ? c.req.query('day') : kyivDay();
    const { recs, matched, orders, fops } = await build(addDays(day, -20), day);
    const byReceipt = new Map([...matched].map(([code, r]) => [r.id, orders.find((o) => o.code === code)]));
    const list = recs.filter((r) => r.day === day).sort((a, b) => String(a.at).localeCompare(String(b.at)));
    const groups = new Map();
    for (const r of list) {
      const k = String(r.fop_id);
      if (!groups.has(k)) groups.set(k, { fop: fops[k] || `Каса ${k}`, rows: [], sum: 0, ret: 0, free: 0 });
      const g = groups.get(k);
      const o = byReceipt.get(r.id);
      const isRet = /RETURN/i.test(r.type);
      g.rows.push({ id: r.id, at: r.at, total: r.total, fiscal: r.fiscal, ret: isRet, pays: r.pays.map((p) => p.label || p.type).filter(Boolean), order: o ? { id: o.id, code: o.code, total: o.total, buyer: o.buyer } : null, url: `https://check.checkbox.ua/${r.id}` });
      if (isRet) g.ret = round2(g.ret + r.total); else g.sum = round2(g.sum + r.total);
      if (!o && !isRet) g.free++;
    }
    const done = await db.all(`SELECT fop_id, done, at FROM chk_days WHERE day = ?`, [day]);
    return c.json({ day, groups: [...groups.values()], loaded: done.length });
  });

  // Види оплат: клас і слово для способу оплати в чеку. Зберігаємо лише відмінності від типових.
  app.get('/api/checks/pay', async (c) => {
    need(c, 'users');
    const rs = await rules();
    return c.json({ classes: CLASSES, rows: Object.entries(rs).map(([id, r]) => ({ id, ...r, changed: JSON.stringify(PAY_DEFAULTS[id] || {}) !== JSON.stringify({ name: r.name, cls: r.cls, ...(r.cb ? { cb: r.cb } : {}) }) })).sort((a, b) => Number(a.id) - Number(b.id)) });
  });
  app.put('/api/checks/pay', async (c) => {
    need(c, 'users');
    const b = await c.req.json();
    const saved = {};
    for (const x of Array.isArray(b.rows) ? b.rows.slice(0, 200) : []) {
      const id = String(x.id || '').trim();
      if (!/^\d{1,4}$/.test(id) || !CLASSES[x.cls]) continue;
      const row = { name: String(x.name || PAY_DEFAULTS[id]?.name || `Оплата ${id}`).trim().slice(0, 60), cls: x.cls, cb: String(x.cb || '').trim().slice(0, 40) };
      const d = PAY_DEFAULTS[id];
      if (d && d.name === row.name && d.cls === row.cls && (d.cb || '') === row.cb) continue;
      saved[id] = row;
    }
    await setJson('chk_pay', saved);
    return c.json({ ok: true });
  });

  // ---------------------------------------------------------------- каси Checkbox (налаштування)
  // Секрети (пароль, ключ ліцензії, PIN) назовні не віддаємо — лише ознаку, що їх внесено.
  const pubCashier = (k) => {
    let offices = []; try { offices = JSON.parse(k.offices || '[]'); } catch { /* порожньо */ }
    return { id: k.id, name: k.name, login: k.login, offices, lp_active: Boolean(k.lp_active), active: Boolean(k.active), org_title: k.org_title, org_code: k.org_code,
      checked_at: k.checked_at, error: k.error, has_password: Boolean(k.password), has_license: Boolean(k.license), has_pin: Boolean(k.pin), ready: canSign(k) };
  };
  const cashierBody = (b, cur = {}) => {
    const keep = (v, old) => (v === undefined || v === null || v === '' ? old || '' : String(v).trim()); // порожнє поле секрету — без змін
    const offices = (Array.isArray(b.offices) ? b.offices : String(b.offices ?? '').split(/[\s,;]+/)).map((x) => String(x).trim()).filter((x) => /^\d{1,4}$/.test(x));
    const row = {
      name: String(b.name ?? cur.name ?? '').trim().slice(0, 120),
      login: String(b.login ?? cur.login ?? '').trim().slice(0, 120),
      password: b.clear_password ? '' : keep(b.password, cur.password).slice(0, 200),
      license: b.clear_license ? '' : keep(b.license, cur.license).slice(0, 200),
      pin: b.clear_pin ? '' : keep(b.pin, cur.pin).slice(0, 40),
      offices: JSON.stringify([...new Set(b.offices === undefined && cur.offices ? JSON.parse(cur.offices) : offices)]),
      lp_active: b.lp_active === undefined ? (cur.lp_active ?? 1) : (b.lp_active ? 1 : 0),
      active: b.active === undefined ? (cur.active ?? 1) : (b.active ? 1 : 0),
    };
    if (!row.name) throw fail(400, 'Вкажіть назву каси (ФОП / ТОВ).');
    return row;
  };
  app.get('/api/checks/cashiers', async (c) => {
    need(c, 'users');
    return c.json((await db.all(`SELECT * FROM chk_cashiers ORDER BY lp_active DESC, name`)).map(pubCashier));
  });
  app.post('/api/checks/cashiers', async (c) => {
    need(c, 'users');
    const r = cashierBody(await c.req.json());
    const res = await db.run(`INSERT INTO chk_cashiers (name, login, password, license, pin, offices, lp_active, active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [r.name, r.login, r.password, r.license, r.pin, r.offices, r.lp_active, r.active, nowIso()]);
    return c.json(pubCashier(await db.get(`SELECT * FROM chk_cashiers WHERE id = ?`, [res.lastId])));
  });
  app.put('/api/checks/cashiers/:id', async (c) => {
    need(c, 'users');
    const cur = await db.get(`SELECT * FROM chk_cashiers WHERE id = ?`, [c.req.param('id')]);
    if (!cur) throw fail(404, 'Касу не знайдено.');
    const r = cashierBody(await c.req.json(), cur);
    const secretChanged = r.login !== cur.login || r.password !== cur.password || r.license !== cur.license || r.pin !== cur.pin;
    await db.run(`UPDATE chk_cashiers SET name = ?, login = ?, password = ?, license = ?, pin = ?, offices = ?, lp_active = ?, active = ?${secretChanged ? ", error = '', checked_at = ''" : ''} WHERE id = ?`,
      [r.name, r.login, r.password, r.license, r.pin, r.offices, r.lp_active, r.active, cur.id]);
    if (secretChanged) { // новий доступ — знову пробуємо цю касу одразу
      const f = fromJson((await db.get(`SELECT value FROM settings WHERE key = 'chk_cb_fail'`))?.value);
      delete f[cur.id];
      await db.run(`INSERT INTO settings (key, value) VALUES ('chk_cb_fail', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [JSON.stringify(f)]);
    }
    return c.json(pubCashier(await db.get(`SELECT * FROM chk_cashiers WHERE id = ?`, [cur.id])));
  });
  app.delete('/api/checks/cashiers/:id', async (c) => {
    need(c, 'users');
    await db.run(`DELETE FROM chk_cashiers WHERE id = ?`, [c.req.param('id')]);
    return c.json({ ok: true });
  });
  // Перевірити вхід: Checkbox пускає? чия каса (організація, ІПН / ЄДРПОУ)?
  app.post('/api/checks/cashiers/:id/test', async (c) => {
    need(c, 'users');
    const k = await db.get(`SELECT * FROM chk_cashiers WHERE id = ?`, [c.req.param('id')]);
    if (!k) throw fail(404, 'Касу не знайдено.');
    if (!hasCheckbox(asCb({ ...k, active: 1 }))) throw fail(400, 'Внесіть пароль касира (або ключ ліцензії й PIN), тоді можна перевірити вхід.');
    try {
      const me = await cashierMe(fetchFn, asCb(k));
      await db.run(`UPDATE chk_cashiers SET org_title = ?, org_code = ?, checked_at = ?, error = '' WHERE id = ?`, [me.org_title.slice(0, 160), me.org_code.slice(0, 20), nowIso(), k.id]);
    } catch (e) {
      if (e.pending) throw e;
      await db.run(`UPDATE chk_cashiers SET checked_at = ?, error = ? WHERE id = ?`, [nowIso(), e.message.replace(/^Checkbox \d+: /, '').slice(0, 200), k.id]);
    }
    return c.json(pubCashier(await db.get(`SELECT * FROM chk_cashiers WHERE id = ?`, [k.id])));
  });

  // ---------------------------------------------------------------- рішення людини і група «Маркетплейс»
  // ✓ «Усе добре» (mark = ok) і ✕ «Не зважати» (mark = skip); mark = '' — скасувати рішення.
  // Рішення по замовленню — у загальну «Історію».
  async function checked(c, code, text) {
    const o = await db.get(`SELECT id, buyer, total, ttn FROM chk_orders WHERE code = ?`, [code]).catch(() => null);
    if (o) await services.activity?.log(c, { area: 'chk', act: 'check', text: `перевірка: ${text}`, crm: o.id, ref: o.id ? '' : code, party: o.buyer, total: o.total, ttn: o.ttn });
  }
  app.put('/api/checks/orders/:code/mark', async (c) => {
    need(c, 'users');
    const b = await c.req.json();
    const code = String(c.req.param('code'));
    const mark = ['ok', 'skip', ''].includes(b.mark) ? b.mark : null;
    if (mark === null) throw fail(400, 'Невідоме рішення.');
    if (!await db.get(`SELECT 1 FROM chk_orders WHERE code = ?`, [code])) throw fail(404, 'Замовлення не знайдено серед перевірених.');
    await db.run(`INSERT INTO chk_marks (code, mark, note, who, at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(code) DO UPDATE SET mark = excluded.mark, note = excluded.note, who = excluded.who, at = excluded.at`,
    [code, mark, String(b.note || '').slice(0, 500), userName(c), nowIso()]);
    await checked(c, code, `${{ ok: 'позначено «Усе добре»', skip: 'позначено «Не зважати»', '': 'скасовано рішення перевірки' }[mark]}${b.note ? `: ${String(b.note).slice(0, 300)}` : ''}`);
    return c.json({ ok: true });
  });
  // ! — надіслати замовлення з проблемами в групу «Маркетплейс» у Telegram.
  const h = (x) => String(x ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  app.post('/api/checks/orders/:code/send', async (c) => {
    need(c, 'users');
    const s = await loadSettings(db);
    if (!s.tg_token) throw fail(400, 'Telegram-бота ще не підключено (Налаштування → Telegram).');
    if (!s.chk_tg_chat) throw fail(400, 'Групу «Маркетплейс» ще не підключено: «Перевірка → Налаштування → Група в Telegram».');
    const code = String(c.req.param('code'));
    const o = await db.get(`SELECT day FROM chk_orders WHERE code = ?`, [code]);
    if (!o) throw fail(404, 'Замовлення не знайдено серед перевірених.');
    const { rows } = await build(o.day, o.day);
    const r = rows.find((x) => x.code === code);
    if (!r) throw fail(404, 'Замовлення не знайдено серед перевірених.');
    const probs = r.items.filter((i) => i.level === 'bad' || i.level === 'warn');
    const site = new URL(c.req.url).origin;
    const text = [`⚠️ <b>Перевірка: замовлення № ${h(r.id || r.code)}</b> від ${h(r.day.split('-').reverse().join('.'))}`,
      `${h(r.buyer || '')}${r.channel || r.office ? ` · ${h(r.channel || r.office)}` : ''}`,
      `Сума ${h(r.total)} грн · ${h(r.payment)}${r.ttn ? ` · ТТН ${h(r.ttn)}` : ''}${r.user ? ` · менеджер ${h(r.user)}` : ''}`,
      '', ...(probs.length ? probs : r.items.filter((i) => i.level !== 'ok')).slice(0, 8).map((i) => `${i.level === 'bad' ? '❌' : '❗'} ${h(i.text)}`),
      '', `Надіслав: ${h(userName(c))}`, /^https:/.test(site) ? `<a href="${h(site)}/#/checks">Відкрити «Перевірку»</a>` : ''].filter((x, i, a) => x !== '' || a[i - 1] !== '').join('\n');
    const sent = await services.notify?.sendText?.({ chatIds: [s.chk_tg_chat] }, text).catch(() => 0);
    if (!sent) throw fail(502, 'Telegram не прийняв повідомлення. Перевірте, що бот є в групі «Маркетплейс».');
    await db.run(`INSERT INTO chk_marks (code, mark, sent_at, sent_by) VALUES (?, '', ?, ?)
      ON CONFLICT(code) DO UPDATE SET sent_at = excluded.sent_at, sent_by = excluded.sent_by`, [code, nowIso(), userName(c)]);
    await checked(c, code, 'надіслано в групу «Маркетплейс» у Telegram');
    return c.json({ ok: true });
  });
  // Група в Telegram: код → бота додають у групу і пишуть там «/link КОД» (код діє 30 хв).
  app.get('/api/checks/tg', async (c) => {
    need(c, 'users');
    const s = await loadSettings(db);
    return c.json({ bot: s.tg_bot || '', linked: Boolean(s.chk_tg_chat), title: s.chk_tg_title || '' });
  });
  app.post('/api/checks/tg/code', async (c) => {
    need(c, 'users');
    const s = await loadSettings(db);
    if (!s.tg_token || !s.tg_bot) throw fail(400, 'Telegram-бота ще не підключено (Налаштування → Telegram).');
    const code = randomToken(6);
    await db.run(`INSERT INTO settings (key, value) VALUES ('chk_tg_code', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [`${code}|${Date.now() + 30 * 60000}`]);
    return c.json({ code, bot: s.tg_bot });
  });
  app.delete('/api/checks/tg', async (c) => {
    need(c, 'users');
    await db.run(`DELETE FROM settings WHERE key IN ('chk_tg_chat', 'chk_tg_title', 'chk_tg_code')`);
    return c.json({ ok: true });
  });
  // Викликає модуль Telegram, коли в групі написали «/link КОД».
  async function tgGroupLink(code, chat, title) {
    const v = (await db.get(`SELECT value FROM settings WHERE key = 'chk_tg_code'`))?.value || '';
    const [want, exp] = v.split('|');
    if (!want || want !== code || (Number(exp) || 0) < Date.now()) return '';
    await db.batch([[`INSERT INTO settings (key, value) VALUES ('chk_tg_chat', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [String(chat)]],
      [`INSERT INTO settings (key, value) VALUES ('chk_tg_title', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [String(title).slice(0, 120)]],
      [`DELETE FROM settings WHERE key = 'chk_tg_code'`, []]]);
    return '✅ Групу прив\'язано до <b>«Перевірки»</b>: сюди надходитимуть замовлення, які на сайті позначили знаком «!».';
  }
  const tgGroupMoved = (from, to) => db.run(`UPDATE settings SET value = ? WHERE key = 'chk_tg_chat' AND value = ?`, [String(to), String(from)]);
  const tgGroupLeft = (chat) => db.run(`DELETE FROM settings WHERE key IN ('chk_tg_chat', 'chk_tg_title') AND (SELECT value FROM settings WHERE key = 'chk_tg_chat') = ?`, [String(chat)]);

  // Вхід у LP-CRM для номерів чеків (окремий користувач LP-CRM, лише перегляд). Пароль назовні не віддаємо.
  const lpWebInfo = async () => {
    const s = await loadSettings(db);
    const web = fromS(s, 'chk_lp_web');
    const n = await db.get(`SELECT SUM(web_at != '' AND web_refs != '?') AS seen, SUM(web_refs = '?') AS hidden, SUM(receipt_ref != '') AS linked
      FROM chk_orders WHERE listed_at != '' AND day != ''`);
    return { login: s.chk_lp_login || '', has_pass: Boolean(s.chk_lp_pass), ok_at: web.ok_at || '', error: web.error || '', error_at: web.error_at || '',
      seen: n?.seen || 0, hidden: n?.hidden || 0, linked: n?.linked || 0 };
  };
  app.get('/api/checks/lpweb', async (c) => { need(c, 'users'); return c.json(await lpWebInfo()); });
  app.put('/api/checks/lpweb', async (c) => {
    need(c, 'users');
    const b = await c.req.json().catch(() => ({}));
    const login = String(b.login ?? '').trim().slice(0, 100);
    const pass = String(b.password ?? '');
    if (!login) throw fail(400, 'Вкажіть логін користувача LP-CRM.');
    const s = await loadSettings(db);
    if (!pass && !s.chk_lp_pass) throw fail(400, 'Вкажіть пароль користувача LP-CRM.');
    const stmts = [[`INSERT INTO settings (key, value) VALUES ('chk_lp_login', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [login]],
      // новий логін / пароль — нова сесія й нова спроба входу
      [`DELETE FROM settings WHERE key = 'chk_lp_web'`, []]];
    if (pass) stmts.push([`INSERT INTO settings (key, value) VALUES ('chk_lp_pass', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [pass.slice(0, 200)]]);
    await db.batch(stmts);
    return c.json(await lpWebInfo());
  });
  app.delete('/api/checks/lpweb', async (c) => {
    need(c, 'users');
    await db.batch([[`DELETE FROM settings WHERE key IN ('chk_lp_login', 'chk_lp_pass', 'chk_lp_web')`, []],
      [`UPDATE chk_orders SET web_at = '', web_refs = ''`, []]]);
    return c.json({ ok: true });
  });
  // «Перевірити вхід»: увійти й прочитати чеки 20 останніх замовлень.
  app.post('/api/checks/lpweb/test', async (c) => {
    need(c, 'users');
    const s = await loadSettings(db);
    if (!s.chk_lp_login || !s.chk_lp_pass) throw fail(400, 'Спершу збережіть логін і пароль.');
    const web = fromS(s, 'chk_lp_web');
    if (web.error_at && Date.now() - Date.parse(web.error_at) < 15 * 60e3 && !/захист сайту/.test(web.error || '')) throw fail(400, `Остання спроба входу не вдалася (${web.error}). Перевірте логін і пароль і збережіть їх ще раз — повторити можна через 15 хв (інакше LP-CRM попросить капчу).`);
    const ids = (await db.all(`SELECT id FROM chk_orders WHERE id != '' AND listed_at != '' ORDER BY day DESC, id DESC LIMIT 20`)).map((r) => r.id);
    try {
      const cookie = await lpWebLogin(fetchFn, s.lpcrm_subdomain, s.chk_lp_login, s.chk_lp_pass);
      const got = ids.length ? await lpWebReceipts(fetchFn, s.lpcrm_subdomain, cookie, ids) : { byCode: {}, seen: [], mergeCookie: (x) => x };
      Object.assign(web, { cookie: got.mergeCookie(cookie), ok_at: nowIso(), login_at: nowIso(), error: '', error_at: '', blocked: false });
      await setJson('chk_lp_web', web);
      return c.json({ ok: true, orders: ids.length, seen: got.seen.length, with_receipt: Object.keys(got.byCode).length });
    } catch (e) {
      if (e.pending) throw e;
      Object.assign(web, { cookie: '', error: e.message.slice(0, 200), error_at: e.auth ? nowIso() : web.error_at || '', blocked: Boolean(e.blocked) });
      await setJson('chk_lp_web', web);
      throw fail(400, e.message);
    }
  });

  // «Оновити зараз»: один крок збору; сторінка повторює, доки more = true.
  app.post('/api/checks/refresh', async (c) => {
    need(c, 'users');
    const r = await step({ force: true });
    return c.json({ more: Boolean(r.more), busy: Boolean(r.busy), skipped: r.skipped || '' });
  });

  return { step, tgGroupLink, tgGroupMoved, tgGroupLeft };
}
