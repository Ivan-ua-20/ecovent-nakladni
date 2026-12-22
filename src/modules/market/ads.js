// Маркетплейси → «Реклама»: рекламні кампанії Розетки (CPC) у нашому порталі — перегляд (етап 1).
// Дані — ті самі адреси, що в кабінеті продавця (у публічній документації їх немає):
//   raising-campaigns/search            — кампанії зі статистикою за весь час (views, clicks, money, transactions, cpo, cpc);
//   raising-campaign-items/search       — товари кампанії: ставка (rate.min/current), статус, статистика, товар;
//   promo-analytics/order/search        — замовлення з реклами за період (кампанія, товар, сума);
//   balances/balance-ads, raising/common/adv-balance-credit-limit — рекламний баланс і ліміт;
//   promo-analytics/widgets/date-for-graph — «Аналітика реклами → Динаміка показників»: покази, кліки, витрати ПО ДНЯХ
//     (date_from, date_to — до вчора, ≤90 днів; interval=day; фільтри campaign, goods_id) → { money: [{ start_period, sum }], clicks, views… }.
// Витрати за період = минулі дні з date-for-graph + сьогодні (бюджет − залишок / наші знімки). Якщо Розетка не віддала графік —
// рахуємо зі щоденних знімків (mp_ads_snap).
// Наша колонка «Усі замовлення за період» — з mp_orders (усі замовлення товару в магазині за обрані дати, без скасованих).
// Доступ: розділ «Маркетплейси» і магазин; запити — особистим входом у Розетку (rzAct), якщо підключено, інакше службовим.
// Розетка відповідає «access_denied» — вхід без прав на рекламу (Налаштування → Менеджери в кабінеті Розетки).
import { fail, need } from '../../core/common.js';
import { shopAllowed, can } from '../../core/auth.js';
import { rzAdsGet, rzAdsPut, rzAdsPost } from '../../integrations/rozetka.js';
import { logAudit } from '../../core/requisites.js';
import { rzNotSale, rzSaleSql } from './rzstatus.js';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const STATUS = { active: '1', exhausted: '1', paused: '0', finished: '2' }; // exhausted — активні з вичерпаним бюджетом (фільтр у браузері)
const TTL = 5 * 60 * 1000;
const PAST_TTL = 30 * 60 * 1000; // витрати за минулі дні не змінюються
const AD_STATUS = { paused: 0, active: 1, finished: 2 }; // як у кабінеті Розетки
const money2 = (v) => Math.round(Number(String(v ?? '').replace(',', '.')) * 100) / 100;

// Київський день (YYYY-MM-DD) для моменту ms.
const kyivDay = (ms = Date.now()) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv' }).format(new Date(ms));
const addDays = (d, k) => new Date(Date.parse(`${d}T12:00:00Z`) + k * 86400e3).toISOString().slice(0, 10);
const nextDay = (d) => addDays(d, 1);
const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;

export function mountMarketAds(app, { db, fetchFn, rzAct, rzCall, accOf, shared = {}, onCron = () => {}, onCleanup = () => {}, now = () => Date.now() }) {
  shared.adsCache ||= new Map();
  const cache = shared.adsCache;
  const cached = async (key, fn, ttl = TTL) => {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < ttl) return hit.value;
    const value = await fn();
    cache.set(key, { at: Date.now(), value });
    if (cache.size > 300) cache.delete(cache.keys().next().value);
    return value;
  };

  async function accFor(c) {
    need(c, 'market.view');
    const acc = await accOf('rozetka', c.req.query('account'));
    if (!shopAllowed(c.get('user'), 'rozetka', acc.id)) throw fail(403, 'У вас немає доступу до цього магазину.');
    return acc;
  }
  // GET до рекламних адрес Розетки → content; помилки — зрозумілим текстом.
  async function get(c, acc, path) {
    const r = await rzAct(c, acc, (t) => rzAdsGet(fetchFn, t, path));
    const j = r?.json;
    if (j?.success) return j.content;
    const e = j?.errors || {};
    if (e.message === 'access_denied') {
      throw fail(403, `Немає доступу до реклами магазину «${acc.name}». Вхід, через який працює сервіс (або ваш особистий — «Розетка» вгорі), має бути з правами на рекламу: у кабінеті Розетки — Налаштування → Менеджери.`);
    }
    throw fail(502, `Розетка (реклама): ${e.description || e.message || `помилка ${r?.status || ''}`}`.trim());
  }
  // Період не раніше старту реклами (до нього немає ні витрат, ні замовлень з реклами) — щоб «Весь час» не перебирав усю історію.
  const clampFrom = (per, starts) => {
    const min = starts.map((x) => String(x || '').slice(0, 10)).filter((x) => DAY_RE.test(x)).sort()[0];
    return min && per.from < min ? { ...per, from: min > per.to ? per.to : min } : per;
  };
  const range = (c) => {
    const to = DAY_RE.test(c.req.query('to') || '') ? c.req.query('to') : new Date(Date.now() + 2 * 3600e3).toISOString().slice(0, 10);
    const from = DAY_RE.test(c.req.query('from') || '') ? c.req.query('from') : new Date(Date.parse(`${to}T12:00:00Z`) - 6 * 86400e3).toISOString().slice(0, 10);
    if (from > to) throw fail(400, 'Дата «з» пізніша за «по».');
    return { from, to };
  };

  // Замовлення з реклами за період (усі сторінки, до 1000): по кампаніях і по товарах кампанії.
  async function adOrders(c, acc, { from, to }) {
    return cached(`ao|${acc.id}|${from}|${to}`, async () => {
      const rows = [];
      const pages = (Date.parse(to) - Date.parse(from)) / 86400e3 > 35 ? 30 : 10;
      for (let page = 1; page <= pages; page++) {
        const r = await get(c, acc, `promo-analytics/order/search?order_created_from=${from}&order_created_to=${to}&page=${page}&pageSize=100&sort=-id`);
        rows.push(...(r?.advertisingOrders || []));
        if (page >= (r?._meta?.pageCount || 1)) break;
      }
      return rows.map((o) => ({ order: String(o.order_id), status: Number(o.order_status) || 0, sum: Number(o.order_cost_with_discount) || 0,
        campaign: Number(o.campaign_id) || 0, item: String(o.item_id || ''), at: String(o.created_at || '') }));
    });
  }
  // Лише продажі: успішні, у дорозі, в обробці. Скасовані, не оплачені, не забрані, повернення — окремо (bad).
  // Статус — з нашої копії замовлень (mp_orders, свіжіша), якщо там немає — з аналітики реклами Розетки.
  async function saleOnly(acc, list) {
    if (!Array.isArray(list)) return { ok: list, bad: { orders: 0, sum: 0 }, badList: [] };
    const ids = [...new Set(list.map((o) => o.order))];
    const ours = new Map();
    for (let i = 0; i < ids.length; i += 500) {
      const rows = await db.all(`SELECT id, status, status_group FROM mp_orders WHERE mp = 'rozetka' AND account_id = ? AND id IN (SELECT value FROM json_each(?))`,
        [acc.id, JSON.stringify(ids.slice(i, i + 500))]).catch(() => []);
      for (const r of rows) ours.set(String(r.id), r);
    }
    const ok = [];
    const badList = [];
    for (const o of list) {
      const m = ours.get(o.order);
      (m ? rzNotSale(m.status, m.status_group) : rzNotSale(o.status, 0)) ? badList.push(o) : ok.push(o);
    }
    return { ok, badList, bad: badOf(badList) };
  }
  const badOf = (list) => ({ orders: new Set(list.map((o) => o.order)).size, sum: Math.round(list.reduce((t, o) => t + o.sum, 0) * 100) / 100 });
  // Рядки наших замовлень за період для набору товарів (одним запитом): { order, item, day, qty, sum }, без скасованих.
  async function ourOrderLines(acc, { from, to }, itemIds) {
    const rows = await db.all(
      `SELECT o.id AS ord, json_extract(j.value, '$.id') AS item, substr(o.created_at, 1, 10) AS day, COALESCE(json_extract(j.value, '$.qty'), 1) AS qty,
         COALESCE(json_extract(j.value, '$.qty'), 1) * COALESCE(json_extract(j.value, '$.paid'), json_extract(j.value, '$.price'), 0) AS sum
       FROM mp_orders o, json_each(o.items) j
       WHERE o.mp = 'rozetka' AND o.account_id = ? AND o.created_at >= ? AND o.created_at <= ? AND ${rzSaleSql('o.')}
         AND json_extract(j.value, '$.id') IN (SELECT value FROM json_each(?))`,
      [acc.id, `${from} 00:00:00`, `${to} 23:59:59`, JSON.stringify(itemIds)],
    );
    return rows.map((r) => ({ order: String(r.ord), item: String(r.item), day: String(r.day), qty: Number(r.qty) || 1, sum: Number(r.sum) || 0 }));
  }
  // «Від старту реклами»: з дня старту реклами товару (немає дати — старту кампанії) до кінця обраного періоду —
  // НЕ залежить від дати «з» (інакше на «Тижні» це було б те саме, що «за період»). Старт пізніше за «по» — з «по».
  const sinceOf = (per, start, fallback = '') => {
    const d = [start, fallback].map((x) => String(x || '').slice(0, 10)).find((x) => DAY_RE.test(x)) || per.from;
    return d > per.to ? per.to : d;
  };
  // Товар → з якої дати рахувати (той самий товар у кампанії двічі — раніша дата).
  const sinceMap = (per, items, fallback = '') => {
    const m = new Map();
    for (const x of items) { const k = String(x.item_id); const d = sinceOf(per, x.start_date, fallback); if (!m.has(k) || d < m.get(k)) m.set(k, d); }
    return m;
  };
  // Наші замовлення по товарах, кожен — від своєї дати: item → { orders, qty, sum }.
  const ordersBySince = (lines, since) => {
    const out = new Map();
    const seen = new Map();
    for (const l of lines) {
      if (!since.has(l.item) || l.day < since.get(l.item)) continue;
      const x = out.get(l.item) || { orders: 0, qty: 0, sum: 0 };
      const ids = seen.get(l.item) || new Set();
      if (!ids.has(l.order)) { ids.add(l.order); x.orders++; }
      x.qty += l.qty; x.sum = Math.round((x.sum + l.sum) * 100) / 100;
      out.set(l.item, x); seen.set(l.item, ids);
    }
    return out;
  };
  const num = (v) => Number(v) || 0;
  const statOf = (s = {}) => ({ views: num(s.views), clicks: num(s.clicks), money: num(s.money), orders: num(s.transactions), cpo: num(s.cpo), cpc: num(s.cpc) });

  // ---------------------------------------------------------------- історія ставок
  // rows: [{ id: оголошення, rate }]. Записуємо лише зміну (або перше спостереження). by — хто змінив через сервіс.
  async function noteRates(acc, rows, by = '') {
    const list = rows.filter((r) => Number(r.id) > 0 && Number.isFinite(Number(r.rate)) && Number(r.rate) > 0);
    if (!list.length) return;
    const last = new Map((await db.all(`SELECT ad_id, rate, MAX(at) AS at FROM mp_ads_rates WHERE account_id = ? AND ad_id IN (SELECT value FROM json_each(?)) GROUP BY ad_id`,
      [acc.id, JSON.stringify(list.map((r) => Number(r.id)))])).map((r) => [Number(r.ad_id), r]));
    const at = new Date(now()).toISOString();
    const st = [];
    for (const r of list) {
      const was = last.get(Number(r.id));
      if (was && Math.abs(Number(was.rate) - Number(r.rate)) < 0.005) continue;
      st.push([`INSERT OR IGNORE INTO mp_ads_rates (account_id, ad_id, at, rate, prev, by) VALUES (?, ?, ?, ?, ?, ?)`,
        [acc.id, Number(r.id), at, r2(Number(r.rate)), was ? Number(was.rate) : null, String(by || '').slice(0, 80)]]);
    }
    if (st.length) await db.batch(st);
  }
  // Остання зміна ставок у кожній кампанії (не перше спостереження): campaign → { at, n, by, prev, rate }.
  // Оголошення ↔ кампанія — зі знімків статистики товарів (mp_ads_snap, kind = 'i'). n — скільки товарів змінили того ж дня.
  async function lastRateChanges(acc, campIds) {
    if (!campIds.length) return new Map();
    const rows = await db.all(`SELECT s.campaign_id AS camp, r.ad_id, r.at, r.rate, r.prev, r.by FROM mp_ads_rates r
      JOIN (SELECT DISTINCT ref_id, campaign_id FROM mp_ads_snap WHERE account_id = ? AND kind = 'i' AND campaign_id IN (SELECT value FROM json_each(?))) s ON s.ref_id = r.ad_id
      WHERE r.account_id = ? AND r.prev IS NOT NULL ORDER BY r.at DESC LIMIT 3000`, [acc.id, JSON.stringify(campIds.map(Number)), acc.id]);
    const m = new Map();
    for (const r of rows) {
      const k = Number(r.camp);
      const cur = m.get(k);
      if (!cur) { m.set(k, { at: r.at, n: 1, by: r.by || '', prev: Number(r.prev), rate: Number(r.rate), ads: new Set([Number(r.ad_id)]), day: kyivDay(Date.parse(r.at)) }); continue; }
      if (kyivDay(Date.parse(r.at)) === cur.day && !cur.ads.has(Number(r.ad_id))) { cur.ads.add(Number(r.ad_id)); cur.n++; }
    }
    return new Map([...m].map(([k, v]) => [k, { at: v.at, n: v.n, by: v.by, prev: v.prev, rate: v.rate }]));
  }
  // Останні 20 записів історії ставки для кожного оголошення: id → [{ at, rate, prev, by }] (новіші першими).
  async function rateHist(acc, ids) {
    if (!ids.length) return new Map();
    const rows = await db.all(`SELECT ad_id, at, rate, prev, by FROM mp_ads_rates WHERE account_id = ? AND ad_id IN (SELECT value FROM json_each(?)) ORDER BY at DESC`,
      [acc.id, JSON.stringify(ids.map(Number))]);
    const m = new Map();
    for (const r of rows) {
      const k = Number(r.ad_id);
      const a = m.get(k) || [];
      if (a.length < 20) a.push({ at: r.at, rate: Number(r.rate), prev: r.prev == null ? null : Number(r.prev), by: r.by || '' });
      m.set(k, a);
    }
    return m;
  }
  const userName = (c) => { const u = c.get('user') || {}; return String(u.name || u.login || 'сервіс'); };

  // ---------------------------------------------------------------- щоденні знімки (витрати за сьогодні / період)
  // Перший знімок дня — «на початок дня» (money); останній — last_money. start_day — коли почалась реклама (до нього витрат 0).
  // Знімаються при кожному перегляді й фоном (cron, кожні 3 хв).
  async function snap(acc, kind, rows) {
    if (!rows.length) return;
    const day = kyivDay(now());
    const at = new Date(now()).toISOString();
    const ago = (m) => new Date(now() - m * 60e3).toISOString();
    const late = kyivMinutes(at) >= 23 * 60 + 30 ? 1 : 0;
    const st = [];
    for (const r of rows) {
      const sd = String(r.start || '').slice(0, 10);
      st.push([`INSERT OR IGNORE INTO mp_ads_snap (account_id, kind, ref_id, day, campaign_id, money, clicks, views, orders, at, last_money, last_clicks, last_at, start_day, last_left, last_budget) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [acc.id, kind, Number(r.id), day, Number(r.campaign) || null, r.stat.money, r.stat.clicks, r.stat.views, r.stat.orders, at, r.stat.money, r.stat.clicks, at, sd,
          r.left != null ? Number(r.left) : null, kind === 'c' && r.budget != null ? Number(r.budget) : null]]);
      // Бюджет на день вичерпано: запам'ятовуємо час першого знімка з залишком ≤ 0 (точно — якщо попередній знімок дня був > 0);
      // бюджет підняли й залишок знову > 0 — позначку знімаємо (наступне вичерпання запишеться заново).
      if (kind === 'c' && r.left != null) {
        const left = Number(r.left);
        if (left <= 0 && r.active !== false) {
          st.push([`UPDATE mp_ads_snap SET exhausted_at = ?, exhausted_exact = CASE WHEN last_left IS NOT NULL AND last_left > 0 THEN 1 ELSE 0 END
            WHERE account_id = ? AND kind = 'c' AND ref_id = ? AND day = ? AND COALESCE(exhausted_at, '') = ''`, [at, acc.id, Number(r.id), day]]);
        } else if (left > 0) {
          st.push([`UPDATE mp_ads_snap SET exhausted_at = '', exhausted_exact = 0 WHERE account_id = ? AND kind = 'c' AND ref_id = ? AND day = ? AND COALESCE(exhausted_at, '') != ''`, [acc.id, Number(r.id), day]]);
        }
      }
      // Останній знімок дня — одним записом і лише коли треба (ліміт D1 — 100 тис. записаних рядків на добу):
      // змінились цифри (не частіше ніж раз на 9 хв), бюджет щойно вичерпано / поповнено, змінилась дата старту,
      // минуло 25 хв від попереднього, або після 23:30 (для «вчора» потрібен залишок на кінець дня). Інакше рядок не чіпаємо.
      const left = r.left != null ? Number(r.left) : null;
      const budget = kind === 'c' && r.budget != null ? Number(r.budget) : null;
      st.push([`UPDATE mp_ads_snap SET last_money = ?, last_clicks = ?, last_at = ?, last_left = ?, last_budget = COALESCE(?, last_budget),
          start_day = CASE WHEN ? != '' THEN ? ELSE start_day END
        WHERE account_id = ? AND kind = ? AND ref_id = ? AND day = ? AND (? = 1 OR COALESCE(last_at, '') = '' OR last_at <= ?
          OR (last_at <= ? AND (last_money IS NOT ? OR last_clicks IS NOT ? OR last_left IS NOT ? OR (? IS NOT NULL AND last_budget IS NOT ?)))
          OR (? IS NOT NULL AND (? <= 0) != (COALESCE(last_left, 1) <= 0))
          OR (? != '' AND COALESCE(start_day, '') != ?))`,
        [r.stat.money, r.stat.clicks, at, left, budget, sd, sd, acc.id, kind, Number(r.id), day, late, ago(25),
          ago(9), r.stat.money, r.stat.clicks, left, budget, budget, left, left, sd, sd]]);
    }
    for (let i = 0; i < st.length; i += 80) await db.batch(st.slice(i, i + 80));
  }
  // Коли сьогодні вичерпано бюджет кампаній: id → { at, exact }.
  async function exhaustedToday(acc, ids) {
    if (!ids.length) return new Map();
    const rows = await db.all(`SELECT ref_id, exhausted_at, exhausted_exact FROM mp_ads_snap WHERE account_id = ? AND kind = 'c' AND day = ? AND COALESCE(exhausted_at, '') != ''
      AND ref_id IN (SELECT value FROM json_each(?))`, [acc.id, kyivDay(now()), JSON.stringify(ids.map(Number))]);
    return new Map(rows.map((r) => [Number(r.ref_id), { at: r.exhausted_at, exact: Boolean(r.exhausted_exact) }]));
  }
  // Значення лічильника (витрати, кліки) на ПОЧАТОК дня D для одного рядка: перший знімок дня D; інакше — останнє відоме
  // до D (після нього не знімали — реклама не працювала); реклама почалась у день D або пізніше — 0; невідомо — null.
  function at(rows, D, startDay) {
    const exact = rows.find((r) => r.day === D);
    if (exact) return { money: num(exact.money), clicks: num(exact.clicks) };
    if (startDay && startDay >= D) return { money: 0, clicks: 0 };
    const before = rows.filter((r) => r.day < D).sort((x, y) => (x.day < y.day ? 1 : -1))[0];
    if (before) return { money: num(before.last_money ?? before.money), clicks: num(before.last_clicks ?? before.clicks) };
    return null;
  }
  // Знімки рядків за [from − 60 днів; to + 1] — для розрахунку на межах періоду.
  async function snapsFor(acc, kind, ids, { from, to }) {
    const lo = new Date(Date.parse(`${from}T12:00:00Z`) - 60 * 86400e3).toISOString().slice(0, 10);
    const rows = ids.length ? await db.all(`SELECT ref_id, day, money, clicks, last_money, last_clicks, start_day, at FROM mp_ads_snap
      WHERE account_id = ? AND kind = ? AND day >= ? AND day <= ? AND ref_id IN (SELECT value FROM json_each(?))`,
    [acc.id, kind, lo, nextDay(to), JSON.stringify(ids.map(Number))]) : [];
    const by = new Map();
    for (const r of rows) { const k = Number(r.ref_id); if (!by.has(k)) by.set(k, []); by.get(k).push(r); }
    const first = await db.get(`SELECT MIN(day) AS d FROM mp_ads_snap WHERE account_id = ? AND kind = ?`, [acc.id, kind]);
    return { by, from, to, today: kyivDay(now()), since: first?.d || kyivDay(now()) };
  }
  // Витрати (і кліки) за сьогодні та період для одного рядка. stat — теперішня статистика (за весь час); start — день старту реклами.
  function spendOf(s, id, stat, start = '') {
    const rows = s.by.get(Number(id)) || [];
    const sd = String(start || rows.find((r) => r.start_day)?.start_day || '').slice(0, 10);
    const t = at(rows, s.today, sd);
    const a = at(rows, s.from, sd);
    const b = nextDay(s.to) > s.today ? { money: stat.money, clicks: stat.clicks } : at(rows, nextDay(s.to), sd);
    // Перший знімок сьогодні зроблено пізно (після 00:40 за Києвом) — «сьогодні» неповне: витрачене до нього не враховано.
    const first = rows.find((r) => r.day === s.today);
    const late = Boolean(first?.at) && kyivMinutes(first.at) > 40;
    return {
      today: t ? r2(Math.max(0, stat.money - t.money)) : null,
      today_from: late ? first.at : '',
      period: a && b ? r2(Math.max(0, b.money - a.money)) : null,
      period_clicks: a && b ? Math.max(0, b.clicks - a.clicks) : null,
    };
  }
  // Хвилини від київської півночі для ISO-моменту.
  function kyivMinutes(iso) {
    const [h, m] = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Kyiv', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso)).split(':').map(Number);
    return (h % 24) * 60 + m;
  }
  // ---------------------------------------------------------------- витрати за вчора (зі знімків; графік Розетки заповнює вчора із запізненням)
  // Кампанія: бюджет на день − залишок на кінець учорашнього дня (останній знімок після 23:30), інакше різниця перших знімків
  // сьогодні і вчора (якщо вчорашній зроблено до 00:40). Товари: різниця перших знімків, або (вчорашній знімок неповний) —
  // розподіл витрат кампанії за вчора пропорційно до витрат товарів між знімками (≈). Невідомо — null (сторінка спитає графік).
  async function yestRows(acc, kind, ids) {
    if (!ids.length) return new Map();
    const t = kyivDay(now());
    const y = addDays(t, -1);
    const rows = await db.all(`SELECT ref_id, day, money, last_money, last_left, last_budget, at, last_at FROM mp_ads_snap WHERE account_id = ? AND kind = ? AND day IN (?, ?)
      AND ref_id IN (SELECT value FROM json_each(?))`, [acc.id, kind, y, t, JSON.stringify(ids.map(Number))]);
    const by = new Map();
    for (const r of rows) {
      const k = Number(r.ref_id);
      const o = by.get(k) || {};
      if (r.day === y) o.y = r; else o.t = r;
      by.set(k, o);
    }
    return by;
  }
  const early = (r) => Boolean(r?.at) && kyivMinutes(r.at) <= 40;
  function campYesterday(o, budget) {
    if (!o?.y) return null;
    if (o.y.last_left != null && o.y.last_at && kyivMinutes(o.y.last_at) >= 23 * 60 + 30) return r2(Math.max(0, (o.y.last_budget != null ? Number(o.y.last_budget) : budget) - Number(o.y.last_left)));
    if (o.t && early(o.y)) return r2(Math.max(0, num(o.t.money) - num(o.y.money)));
    return null;
  }
  // Витрати кампанії за сьогодні: точно — бюджет на день − залишок (активна кампанія). Але після півночі Розетка ще якийсь час
  // не обнуляє залишок (і навіть далі зменшує його вчорашніми кліками): тоді «бюджет − залишок» — це вчорашні витрати.
  // Ознаки: залишок не більший за вчорашній останній, а знімок від початку дня показує набагато менше → беремо знімок.
  function campToday({ active, budget, left, snapToday, y }) {
    if (left == null || !active) return { v: snapToday, exact: false };
    const v = r2(Math.max(0, budget - left));
    const stale = y?.last_left != null && left <= Number(y.last_left) + 0.01 && snapToday != null && snapToday + 5 < v * 0.5;
    return stale ? { v: snapToday, exact: false, stale: true } : { v, exact: true };
  }
  function itemsYesterday(list, by, campY) {
    let need = false;
    for (const x of list) {
      const o = by.get(Number(x.id));
      if (o?.y && o.t && early(o.y)) x.spend = { ...x.spend, yesterday: r2(Math.max(0, num(o.t.money) - num(o.y.money))) };
      else need = true;
    }
    if (campY == null) return list;
    // Усі товари пораховано зі знімків, але сума не збігається з витратами кампанії за вчора (Розетка дописує кліки
    // в лічильник товару із запізненням) — вирівнюємо під витрати кампанії, пропорційно (≈).
    if (!need) {
      const got = list.reduce((t, x) => t + (x.spend.yesterday || 0), 0);
      if (got > 0 && Math.abs(got - campY) > 0.5) for (const x of list) x.spend = { ...x.spend, yesterday: r2((campY * (x.spend.yesterday || 0)) / got), yesterday_est: true };
      return list;
    }
    const diff = (x) => { const o = by.get(Number(x.id)); return o?.y && o.t ? Math.max(0, num(o.t.money) - num(o.y.money)) : 0; };
    const seen = list.reduce((t, x) => t + diff(x), 0);
    const base = seen > 0 ? diff : (x) => x.stat.money || 0;
    const total = list.reduce((t, x) => t + base(x), 0);
    if (!(total > 0)) return list;
    for (const x of list) x.spend = { ...x.spend, yesterday: r2((campY * base(x)) / total), yesterday_est: true };
    return list;
  }

  // Витрати товарів «сьогодні» мають у сумі дорівнювати точним витратам кампанії (бюджет − залишок, exact):
  // знімки товарів почались пізно (неповні) або Розетка дописала в лічильник товару вчорашні кліки після півночі (більші).
  // Розподіляємо витрати кампанії між товарами пропорційно до їхніх витрат від першого знімка (немає — до витрат за весь час).
  function allocateToday(list, campToday, exact = false) {
    if (campToday == null || !(exact || list.some((x) => x.spend.today_from))) return list;
    const seen = list.reduce((t, x) => t + (x.spend.today || 0), 0);
    if (exact ? Math.abs(campToday - seen) <= 0.5 : campToday <= seen + 0.01) return list;
    // товари ще нічого не витратили — пропорційно до витрат за весь час, лише між активними (призупиненим не нараховуємо)
    const act = list.some((x) => x.status === 'active') ? (x) => x.status === 'active' : () => true;
    const base = seen > 0 ? (x) => x.spend.today || 0 : (x) => (act(x) ? x.stat.money || 0 : 0);
    const total = list.reduce((t, x) => t + base(x), 0);
    if (!(total > 0)) return list;
    for (const x of list) x.spend = { ...x.spend, today: r2((campToday * base(x)) / total), today_est: true };
    return list;
  }

  // ---------------------------------------------------------------- витрати за минулі дні — від Розетки (графік «Аналітика реклами»)
  // call(path) → content. Діапазон обрізаємо до вчора; довгий — частинами по 90 днів (як дозволяє кабінет), до 6 частин.
  // Повертає { money, clicks } або кидає помилку (тоді рахуємо зі знімків).
  async function pastSpend(call, accId, { from, to }, { campaign = 0, goods = '' } = {}) {
    const yest = addDays(kyivDay(now()), -1);
    const end = to < yest ? to : yest;
    if (from > end) return { money: 0, clicks: 0 };
    if ((Date.parse(end) - Date.parse(from)) / 86400e3 >= 6 * 90) throw new Error('Завеликий період для графіка Розетки.');
    return cached(`pg|${accId}|${campaign}|${goods}|${from}|${end}`, async () => {
      let money = 0;
      let clicks = 0;
      for (let a = from; a <= end;) {
        const b = addDays(a, 89) < end ? addDays(a, 89) : end;
        const q = new URLSearchParams({ date_from: a, date_to: b, interval: 'day' });
        if (campaign) q.set('campaign', String(campaign));
        if (goods) q.set('goods_id', String(goods));
        const g = await call(`promo-analytics/widgets/date-for-graph?${q}`);
        if (!Array.isArray(g?.money)) throw new Error('Розетка не віддала витрати по днях.');
        money += g.money.reduce((t, x) => t + money2(x?.sum || 0), 0);
        clicks += (Array.isArray(g.clicks) ? g.clicks : []).reduce((t, x) => t + (Number(x?.sum) || 0), 0);
        a = nextDay(b);
      }
      return { money: r2(money), clicks };
    }, PAST_TTL);
  }
  // Витрати за період = минулі дні (past) + сьогодні, якщо період його містить. Захист: більше, ніж за весь час, — фільтр Розетки
  // не спрацював (напр. повернула суму магазину замість кампанії) → не довіряємо.
  function withToday(past, todaySpend, per, allTime) {
    if (!past || past.money > allTime + 1) return null;
    if (per.to < kyivDay(now())) return r2(past.money);
    return todaySpend == null ? null : r2(past.money + todaySpend);
  }

  // Товари кампанії (усі сторінки) — кеш 5 хв.
  // ttl = 0 — перечитати з Розетки й оновити кеш: Розетка додає товари в кампанію із затримкою, і кеш лишився б без них.
  const campaignItems = (c, acc, id, status, ttl = TTL) => cached(`ci|${acc.id}|${id}|${status}`, async () => {
    const out = [];
    for (let page = 1; page <= 5; page++) {
      const r = await get(c, acc, `raising-campaign-items/search?expand=item,rate,advertising_state&page=${page}&pageSize=100&sort=-id&campaign_id=${id}${status ? `&campaign_status=${status}` : ''}`);
      out.push(...(r?.advertisingCampaignItems || []));
      if (page >= (r?._meta?.pageCount || 1)) break;
    }
    return out;
  }, ttl);

  // ---------------------------------------------------------------- керування (етап 2)
  // Зміни йдуть від імені того, хто натиснув (особистий вхід у Розетку, якщо підключено); кожна — в журнал змін.
  async function accEdit(c, b) {
    need(c, 'market.edit');
    const acc = await accOf('rozetka', b.account);
    if (!shopAllowed(c.get('user'), 'rozetka', acc.id)) throw fail(403, 'У вас немає доступу до цього магазину.');
    return acc;
  }
  async function put(c, acc, path, body) {
    const r = await rzAct(c, acc, (t) => rzAdsPut(fetchFn, t, path, body));
    const j = r?.json;
    if (j?.success) return j.content;
    const e = j?.errors || {};
    if (e.message === 'access_denied') throw fail(403, `Немає прав змінювати рекламу магазину «${acc.name}» — потрібен вхід з правами на рекламу (кабінет Розетки → Налаштування → Менеджери).`);
    const det = e.details && typeof e.details === 'object' ? Object.values(e.details).flat().filter((x) => typeof x === 'string').join('; ') : '';
    throw fail(400, `Розетка не прийняла зміну: ${[e.description || e.message || `помилка ${r?.status || ''}`, det].filter(Boolean).join(' — ')}`);
  }
  const forget = (acc, campaignId = null) => { for (const k of [...cache.keys()]) if (k.startsWith(campaignId == null ? `ci|${acc.id}|` : `ci|${acc.id}|${campaignId}|`)) cache.delete(k); };
  const audit = (c, acc, refId, action) => logAudit(db, { user: c.get('user'), kind: 'rz-ads', refId: `${acc.id}:${refId}`, action, changes: [] }).catch(() => 0);

  // Кампанія: пауза / запуск / завершення (finished — назавжди, як «Завершити кампанію» в кабінеті; Розетка завершує у фоні).
  app.post('/api/mp/ads/campaigns/:id{[0-9]+}/status', async (c) => {
    const b = await c.req.json().catch(() => ({}));
    const acc = await accEdit(c, b);
    const id = Number(c.req.param('id'));
    if (!['active', 'paused', 'finished'].includes(b.status)) throw fail(400, 'Невідомий статус.');
    if (b.status === 'finished') await put(c, acc, `raising-campaigns/finish-campaign/${id}`, {});
    else await put(c, acc, `raising-campaigns/${id}`, { id, status: AD_STATUS[b.status] });
    forget(acc, id);
    await audit(c, acc, id, `реклама: кампанію ${b.title ? `«${String(b.title).slice(0, 80)}» ` : ''}${b.status === 'finished' ? 'завершено' : b.status === 'paused' ? 'призупинено' : 'запущено'}`);
    return c.json({ ok: true });
  });
  // Кампанія: бюджет на день (інші поля — як зараз у Розетці).
  app.post('/api/mp/ads/campaigns/:id{[0-9]+}/budget', async (c) => {
    const b = await c.req.json().catch(() => ({}));
    const acc = await accEdit(c, b);
    const id = Number(c.req.param('id'));
    const budget = money2(b.budget);
    if (!(budget >= 1 && budget <= 99999)) throw fail(400, 'Бюджет на день — від 1 до 99 999 грн.');
    const cur = await get(c, acc, `raising-campaigns/${id}`);
    const body = { id, title: cur.title, daily_budget: budget, start_date: cur.start_date, end_date: cur.end_date };
    for (const k of ['auto_activate', 'accept_minbid', 'auto_renewal', 'is_external']) if (cur[k] != null) body[k] = cur[k];
    await put(c, acc, `raising-campaigns/${id}`, body);
    await audit(c, acc, id, `реклама: «${String(cur.title || id).slice(0, 80)}» — бюджет на день ${Number(cur.daily_budget) || 0} → ${budget} грн`);
    return c.json({ ok: true, budget });
  });
  // Оголошення (товар у кампанії): ставка і/або пауза / запуск. Беремо оголошення з Розетки як є і змінюємо лише потрібне.
  app.post('/api/mp/ads/items/:id{[0-9]+}', async (c) => {
    const b = await c.req.json().catch(() => ({}));
    const acc = await accEdit(c, b);
    const id = Number(c.req.param('id'));
    const campaign = Number(b.campaign) || 0;
    if (!campaign) throw fail(400, 'Не вказано кампанію.');
    forget(acc, campaign);
    const [camp, items] = await Promise.all([get(c, acc, `raising-campaigns/${campaign}`), campaignItems(c, acc, campaign, '')]);
    const ad = items.find((x) => Number(x.id) === id);
    if (!ad) throw fail(404, 'Оголошення не знайдено в кампанії — оновіть сторінку.');
    if (ad.is_editable === false) throw fail(400, 'Розетка не дозволяє змінювати це оголошення.');
    const next = JSON.parse(JSON.stringify(ad));
    const was = [];
    if (b.rate != null && b.rate !== '') {
      const rate = money2(b.rate);
      const min = Number(ad.rate?.min) || 0;
      const max = Number(camp.daily_budget) || 0;
      if (!(rate > 0)) throw fail(400, 'Вкажіть ставку числом, напр. 6.50.');
      if (min && rate < min) throw fail(400, `Ставка не може бути меншою за мінімальну (${min} грн).`);
      if (max && rate > max) throw fail(400, `Ставка не може бути більшою за бюджет кампанії на день (${max} грн).`);
      next.max_day_money = rate;
      next.rate = { ...(ad.rate || {}), current: rate };
      was.push(`ставка ${Number(ad.rate?.current ?? ad.max_day_money) || 0} → ${rate}`);
    }
    if (b.status) {
      if (!['active', 'paused'].includes(b.status)) throw fail(400, 'Невідомий статус.');
      next.status = AD_STATUS[b.status];
      was.push(b.status === 'paused' ? 'призупинено' : 'запущено');
    } else if (typeof next.status === 'string') next.status = AD_STATUS[next.status] ?? next.status;
    if (!was.length) throw fail(400, 'Нічого не змінено.');
    await put(c, acc, `raising-campaign-items/${id}`, next);
    if (b.rate != null && b.rate !== '') await noteRates(acc, [{ id, rate: next.max_day_money }], userName(c)).catch(() => 0);
    forget(acc, campaign);
    await audit(c, acc, `${campaign}/${id}`, `реклама: «${String(camp.title || campaign).slice(0, 60)}» → ${String(ad.item?.name_ua || ad.item?.name || ad.item_id).slice(0, 80)}: ${was.join(', ')}`);
    return c.json({ ok: true });
  });

  // ---------------------------------------------------------------- кампанії
  app.get('/api/mp/ads/campaigns', async (c) => {
    const acc = await accFor(c);
    const st = STATUS[c.req.query('status')] ?? '1';
    let per = range(c);
    const list = async () => {
      const out = [];
      for (let page = 1; page <= 3; page++) {
        const r = await get(c, acc, `raising-campaigns/search?expand=items_count,statistics&page=${page}&pageSize=100&status=${st}`);
        out.push(...(r?.advertisingCampaigns || []));
        if (page >= (r?._meta?.pageCount || 1)) break;
      }
      return out;
    };
    const [camps, bal, limit] = await Promise.all([
      list(),
      get(c, acc, 'balances/balance-ads').catch(() => null),
      get(c, acc, 'raising/common/adv-balance-credit-limit').catch(() => null),
    ]);
    const asked = per;
    per = clampFrom(per, camps.map((x) => x.start_date));
    const aoAll = await adOrders(c, acc, per).catch((e) => ({ error: e.message }));
    const { ok: ao, bad: adBad } = await saleOnly(acc, aoAll);
    const byCamp = new Map();
    for (const o of Array.isArray(ao) ? ao : []) {
      const x = byCamp.get(o.campaign) || { orders: 0, sum: 0 };
      x.orders++; x.sum += o.sum;
      byCamp.set(o.campaign, x);
    }
    const rows = camps.map((x) => ({ id: x.id, start: x.start_date, stat: statOf(x.statistics), left: x.current_limit_budget, budget: x.daily_budget, active: x.status === 'active' }));
    await snap(acc, 'c', rows).catch(() => 0);
    const s = await snapsFor(acc, 'c', rows.map((r) => r.id), asked);
    const exh = await exhaustedToday(acc, rows.map((r) => r.id)).catch(() => new Map());
    const yb = await yestRows(acc, 'c', rows.map((r) => r.id)).catch(() => new Map());
    const rc = await lastRateChanges(acc, rows.map((r) => r.id)).catch(() => new Map());
    const today = kyivDay(now());
    return c.json({
      account: { id: acc.id, name: acc.name }, period: per, today, status: c.req.query('status') || 'active', history_since: s.since,
      balance: bal?.balance ?? null, limit: limit?.limit ?? null, adOrdersError: Array.isArray(ao) ? '' : ao.error, ad_not_sale: adBad,
      campaigns: camps.map((x, i) => {
        const stat = rows[i].stat;
        const sp = spendOf(s, x.id, stat, x.start_date);
        const budget = num(x.daily_budget);
        const left = x.current_limit_budget != null ? num(x.current_limit_budget) : null;
        // витрати сьогодні в кампанії — точно з Розетки: бюджет на день − залишок на сьогодні (активна кампанія)
        const todaySpend = campToday({ active: x.status === 'active', budget, left, snapToday: sp.today, y: yb.get(Number(x.id))?.y }).v;
        const adSum = r2(byCamp.get(x.id)?.sum || 0);
        const periodSpend = per.from === today && per.to >= today && todaySpend != null ? todaySpend : sp.period;
        return {
          id: x.id, title: x.title, start: x.start_date, end: x.end_date, budget, left_today: left, exhausted: left != null && left <= 0 ? exh.get(Number(x.id)) || null : null,
          status: x.status, pause_reason: x.pause_reason || 0, type: x.type || 'CPC', items: num(x.items_count), editable: Boolean(x.is_editable), rates_changed: rc.get(Number(x.id)) || null,
          stat, spend: { today: todaySpend, yesterday: campYesterday(yb.get(Number(x.id)), budget), period: periodSpend },
          period: { ad_orders: byCamp.get(x.id)?.orders || 0, ad_sum: adSum, drr: periodSpend != null && adSum > 0 ? r2((periodSpend / adSum) * 100) : null },
        };
      }),
    });
  });

  // Усі замовлення за період для кількох кампаній (колонка в списку): товари кампаній → наші замовлення. До 6 кампаній за запит.
  app.get('/api/mp/ads/campaign-orders', async (c) => {
    const acc = await accFor(c);
    const per = range(c);
    const st = STATUS[c.req.query('status')] ?? '1';
    const ids = String(c.req.query('ids') || '').split(',').map(Number).filter((x) => x > 0).slice(0, 6);
    const items = await Promise.all(ids.map((id) => campaignItems(c, acc, id, st).catch(() => null)));
    // Один прохід по замовленнях для всіх кампаній запиту (раніше — окремий на кожну) + кеш на 5 хв.
    // Кожен товар — від дати старту його реклами (незалежно від дати «з»), до кінця періоду.
    // дата старту кожної кампанії — від сторінки (starts=10:2026-09-22,…), для товарів без власної дати старту
    const starts = new Map(String(c.req.query('starts') || '').split(',').map((x) => x.split(':')).filter(([k, d]) => Number(k) > 0 && DAY_RE.test(d || '')).map(([k, d]) => [Number(k), d]));
    const sinces = ids.map((id, i) => (items[i] ? sinceMap(per, items[i], starts.get(id) || '') : null));
    const p = { ...per, from: sinces.flatMap((m) => (m ? [...m.values()] : [])).sort()[0] || per.from };
    const sets = sinces.map((m) => (m ? [...m.keys()] : null));
    const cache = (shared.adsOrdersCache ||= new Map());
    const key = (i) => `${acc.id}|${p.to}|${ids[i]}|${[...sinces[i]].map(([k, d]) => `${k}:${d}`).join(',')}`;
    const out = {};
    const need = [];
    for (let i = 0; i < ids.length; i++) {
      if (!sets[i]) { out[ids[i]] = null; continue; }
      const hit = cache.get(key(i));
      if (hit && hit.at > now() - 5 * 60e3) out[ids[i]] = hit.v; else need.push(i);
    }
    if (need.length) {
      const all = [...new Set(need.flatMap((i) => sets[i]))];
      const lines = all.length ? await ourOrderLines(acc, p, all) : [];
      if (cache.size > 300) cache.clear();
      for (const i of need) {
        const since = sinces[i];
        const orders = new Set();
        let sum = 0;
        for (const l of lines) if (since.has(l.item) && l.day >= since.get(l.item)) { orders.add(l.order); sum += l.sum; }
        out[ids[i]] = { orders: orders.size, sum: Math.round(sum * 100) / 100 };
        cache.set(key(i), { at: now(), v: out[ids[i]] });
      }
    }
    return c.json({ period: per, campaigns: out });
  });

  // Наші замовлення товарів за весь час, що є в сервісі (лише продажі): goods=111,222 (ID товару Розетки), до 40 за запит; кеш 30 хв.
  // Відповідь: { from: перше замовлення магазину в сервісі, values: { id: { orders, qty, sum } } }.
  app.get('/api/mp/ads/all-orders', async (c) => {
    const acc = await accFor(c);
    const list = [...new Set(String(c.req.query('goods') || '').split(',').map((x) => x.trim()).filter((x) => /^\d+$/.test(x)))].slice(0, 40);
    const cache = (shared.adsAllOrders ||= new Map());
    if (cache.size > 300) cache.clear();
    const key = `${acc.id}|${[...list].sort().join(',')}`;
    const hit = cache.get(key);
    if (hit && hit.at > now() - 30 * 60e3) return c.json(hit.v);
    const first = await db.get(`SELECT MIN(created_at) AS d FROM mp_orders WHERE mp = 'rozetka' AND account_id = ? AND created_at != ''`, [acc.id]);
    const from = String(first?.d || '').slice(0, 10);
    const values = {};
    if (list.length && DAY_RE.test(from)) {
      const by = ordersBySince(await ourOrderLines(acc, { from, to: kyivDay(now()) }, list), new Map(list.map((g) => [g, from])));
      for (const g of list) values[g] = by.get(g) || { orders: 0, qty: 0, sum: 0 };
    }
    const v = { from: DAY_RE.test(from) ? from : null, values };
    cache.set(key, { at: now(), v });
    return c.json(v);
  });

  // Загальна аналітика списку кампаній: усі замовлення магазину за період і замовлення товарів, що в рекламі (у кампаніях
  // списку, крім завершених оголошень) — лише продажі (виконані, у дорозі, в обробці). ids — кампанії списку (до 200);
  // товари кампаній — із кешу (сторінка щойно завантажила їх для «Усі замовл.»). Кеш відповіді — 5 хв.
  app.get('/api/mp/ads/shop-orders', async (c) => {
    const acc = await accFor(c);
    const per = range(c);
    const st = STATUS[c.req.query('status')] ?? '1';
    const ids = [...new Set(String(c.req.query('ids') || '').split(',').map(Number).filter((x) => x > 0))].slice(0, 200);
    const cache = (shared.adsShopOrders ||= new Map());
    if (cache.size > 200) cache.clear();
    const key = `${acc.id}|${per.from}|${per.to}|${st}|${[...ids].sort((x, y) => x - y).join(',')}`;
    const hit = cache.get(key);
    if (hit && hit.at > now() - 5 * 60e3) return c.json(hit.v);
    const goods = new Set();
    const starts = [];
    let missing = 0;
    for (const id of ids) {
      const items = await campaignItems(c, acc, id, st).catch((e) => { if (e.pending) throw e; return null; });
      if (!items) { missing++; continue; }
      for (const x of items) { if (x.status !== 'finished' && x.item_id) goods.add(String(x.item_id)); starts.push(x.start_date); }
    }
    // «Весь час» — від найранішого старту реклами (як решта колонок), а не з 2024 року: менше роботи для бази
    // (лише коли дата старту відома для всіх товарів — інакше міг би відрізатись товар без дати)
    const p = starts.length && starts.every((d) => DAY_RE.test(String(d || '').slice(0, 10))) ? clampFrom(per, starts) : per;
    const r = await db.get(
      `SELECT COUNT(DISTINCT o.id) AS n, SUM(COALESCE(json_extract(j.value, '$.qty'), 1) * COALESCE(json_extract(j.value, '$.paid'), json_extract(j.value, '$.price'), 0)) AS s,
         COUNT(DISTINCT CASE WHEN json_extract(j.value, '$.id') IN (SELECT value FROM json_each(?)) THEN o.id END) AS an,
         SUM(CASE WHEN json_extract(j.value, '$.id') IN (SELECT value FROM json_each(?)) THEN COALESCE(json_extract(j.value, '$.qty'), 1) * COALESCE(json_extract(j.value, '$.paid'), json_extract(j.value, '$.price'), 0) ELSE 0 END) AS asum
       FROM mp_orders o, json_each(o.items) j
       WHERE o.mp = 'rozetka' AND o.account_id = ? AND o.created_at >= ? AND o.created_at <= ? AND ${rzSaleSql('o.')}`,
      [JSON.stringify([...goods]), JSON.stringify([...goods]), acc.id, `${p.from} 00:00:00`, `${p.to} 23:59:59`],
    );
    const v = { period: p, goods: goods.size, missing, all: { orders: num(r?.n), sum: r2(r?.s) }, ad: { orders: num(r?.an), sum: r2(r?.asum) } };
    if (!missing) cache.set(key, { at: now(), v });
    return c.json(v);
  });

  // Відгуки на картці товару Розетки за весь час (як у кабінеті: «Відгуки про товари», пошук за кодом товару).
  // goods=111,222 (ID товару Розетки), до 8 за запит; кеш на 6 год. Відповідь: { values: { id: { all, avg } | null } }.
  app.get('/api/mp/ads/reviews', async (c) => {
    const acc = await accFor(c);
    const list = String(c.req.query('goods') || '').split(',').map((x) => x.trim()).filter((x) => /^\d+$/.test(x)).slice(0, 8);
    const cache = (shared.adsReviews ||= new Map());
    if (cache.size > 2000) cache.clear();
    const values = {};
    await Promise.all(list.map(async (g) => {
      const k = `${acc.id}|${g}`;
      const hit = cache.get(k);
      if (hit && hit.at > now() - 6 * 3600e3) { values[g] = hit.v; return; }
      try {
        const r = await get(c, acc, `item-comments/search?goodsId=${g}&type=comment&page=1&perPage=100&sort=-created`);
        const rows = (Array.isArray(r?.itemComments) ? r.itemComments : []).filter((x) => !Number(x.parent_id));
        const marks = rows.map((x) => Number(x.mark) || 0).filter((m) => m > 0);
        const v = { all: Number(r?._meta?.totalCount ?? rows.length) || 0, avg: marks.length ? Math.round((marks.reduce((t, m) => t + m, 0) / marks.length) * 10) / 10 : null };
        cache.set(k, { at: now(), v });
        values[g] = v;
      } catch (e) { if (e.pending) throw e; values[g] = null; }
    }));
    return c.json({ values });
  });

  // Витрати за минулі дні періоду з графіка Розетки — для рядків, де зі знімків невідомо (сторінка дозавантажує частинами).
  // Кампанії: ids=10,11. Товари кампанії: campaign=10&goods=111,222 (goods — ID товару Розетки). До 8 за запит.
  // Відповідь: { upto: останній день з Розетки, values: { id: { money, clicks } | null } }; сьогоднішні витрати додає сторінка.
  // Прибрати товари зі списку кампанії в сервісі (або повернути). У Розетці: rozetka = 'pause' — призупинити активні,
  // 'complete' — завершити рекламу, '' — нічого не змінювати. Прибрані не показуються й не рахуються в підсумках.
  app.post('/api/mp/ads/hide', async (c) => {
    const b = await c.req.json().catch(() => ({}));
    const acc = await accEdit(c, b);
    const campaign = Number(b.campaign) || 0;
    const ids = [...new Set((Array.isArray(b.ids) ? b.ids : []).map(Number).filter((x) => x > 0))].slice(0, 100);
    if (!campaign || !ids.length) throw fail(400, 'Оберіть товари кампанії.');
    const camp = await get(c, acc, `raising-campaigns/${campaign}`);
    const title = String(camp.title || campaign).slice(0, 60);
    if (b.back) {
      await db.run(`DELETE FROM mp_ads_hidden WHERE account_id = ? AND ad_id IN (SELECT value FROM json_each(?))`, [acc.id, JSON.stringify(ids)]);
      await audit(c, acc, campaign, `реклама: «${title}» — повернуто в список сервісу товарів: ${ids.length}`);
      return c.json({ ok: true, done: ids });
    }
    const mode = ['pause', 'complete'].includes(b.rozetka) ? b.rozetka : '';
    const items = await campaignItems(c, acc, campaign, '');
    const failed = [];
    if (mode === 'complete') {
      const live = ids.filter((id) => items.find((x) => Number(x.id) === id && x.status !== 'finished'));
      if (live.length) await put(c, acc, 'raising-campaign-items/mass/to-complete', { items_id: live });
    } else if (mode === 'pause') {
      for (const id of ids) {
        const ad = items.find((x) => Number(x.id) === id);
        if (!ad || ad.status !== 'active') continue;
        const next = JSON.parse(JSON.stringify(ad));
        next.status = AD_STATUS.paused;
        try { await put(c, acc, `raising-campaign-items/${id}`, next); } catch (e) { if (e.pending) throw e; failed.push({ id, error: String(e.message || e).slice(0, 200) }); }
      }
    }
    const ok = ids.filter((id) => !failed.some((f) => f.id === id));
    const at = new Date(now()).toISOString();
    if (ok.length) await db.batch(ok.map((id) => [`INSERT INTO mp_ads_hidden (account_id, ad_id, at, by) VALUES (?, ?, ?, ?) ON CONFLICT(account_id, ad_id) DO UPDATE SET at = excluded.at, by = excluded.by`, [acc.id, id, at, userName(c)]]));
    forget(acc, campaign);
    const names = ok.map((id) => String(items.find((x) => Number(x.id) === id)?.item?.name_ua || id).slice(0, 50));
    await audit(c, acc, campaign, `реклама: «${title}» — прибрано зі списку сервісу товарів: ${ok.length}${mode === 'pause' ? ' (у Розетці — на паузу)' : mode === 'complete' ? ' (у Розетці — рекламу завершено)' : ''}${ok.length <= 3 ? `: ${names.join(', ')}` : ''}`);
    return c.json({ ok: true, done: ok, failed });
  });

  // Історія змін реклами магазину (або однієї кампанії): дії через сервіс (журнал змін: хто, коли, що)
  // + зміни ставок, помічені в кабінеті Розетки (для кампанії — з назвами товарів). Новіші першими, до 200.
  app.get('/api/mp/ads/history', async (c) => {
    const acc = await accFor(c);
    const campaign = Number(c.req.query('campaign')) || 0;
    const pre = `${acc.id}:`;
    const rows = await db.all(campaign
      ? `SELECT at, user_name, ref_id, action FROM audit_log WHERE kind = 'rz-ads' AND (ref_id = ? OR (ref_id >= ? AND ref_id < ?)) ORDER BY at DESC LIMIT 200`
      : `SELECT at, user_name, ref_id, action FROM audit_log WHERE kind = 'rz-ads' AND ref_id >= ? AND ref_id < ? ORDER BY at DESC LIMIT 200`,
    campaign ? [`${pre}${campaign}`, `${pre}${campaign}/`, `${pre}${campaign}0`] : [pre, `${acc.id};`]);
    const out = rows.map((r) => ({ at: r.at, who: r.user_name || '', what: String(r.action || '').replace(/^реклама(?: \(групово\))?: /, ''), source: 'service' }));
    if (campaign) { // зміни ставок у кабінеті Розетки (помічені сервісом)
      const items = await campaignItems(c, acc, campaign, '').catch(() => []);
      const name = new Map(items.map((x) => [Number(x.id), String(x.item?.name_ua || x.item?.name || x.item_id).slice(0, 80)]));
      if (name.size) {
        const rr = await db.all(`SELECT ad_id, at, rate, prev FROM mp_ads_rates WHERE account_id = ? AND by = '' AND prev IS NOT NULL AND ad_id IN (SELECT value FROM json_each(?)) ORDER BY at DESC LIMIT 100`,
          [acc.id, JSON.stringify([...name.keys()])]);
        for (const r of rr) out.push({ at: r.at, who: '', what: `${name.get(Number(r.ad_id))}: ставка ${r.prev} → ${r.rate}`, source: 'rozetka' });
      }
    }
    out.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
    return c.json({ rows: out.slice(0, 200) });
  });

  app.get('/api/mp/ads/past-spend', async (c) => {
    const acc = await accFor(c);
    const per = range(c);
    const campaign = Number(c.req.query('campaign')) || 0;
    const list = String(c.req.query(campaign ? 'goods' : 'ids') || '').split(',').map((x) => x.trim()).filter((x) => /^\d+$/.test(x)).slice(0, 8);
    const call = (p) => get(c, acc, p);
    const values = {};
    await Promise.all(list.map(async (x) => {
      values[x] = await pastSpend(call, acc.id, per, campaign ? { campaign, goods: x } : { campaign: x }).catch((e) => { if (e.pending) throw e; return null; });
    }));
    const yest = addDays(kyivDay(now()), -1);
    return c.json({ period: per, today: kyivDay(now()), upto: per.to < yest ? per.to : yest, values });
  });

  // ---------------------------------------------------------------- товари кампанії
  app.get('/api/mp/ads/campaigns/:id{[0-9]+}', async (c) => {
    const acc = await accFor(c);
    const per = range(c);
    const id = Number(c.req.param('id'));
    const st = STATUS[c.req.query('status')] ?? '';
    const [camp, items] = await Promise.all([
      get(c, acc, `raising-campaigns/${id}?expand=statistics`),
      campaignItems(c, acc, id, st, 0),
    ]);
    const perO = clampFrom(per, [camp.start_date, ...items.map((x) => x.start_date)]);
    const { ok: ao, badList: adBadList } = await saleOnly(acc, await adOrders(c, acc, perO).catch((e) => ({ error: e.message })));
    const since = sinceMap(per, items, camp.start_date);
    // Один запит за весь обраний період: «від старту реклами» (кожен товар — від своєї дати) і «за період» (від початку періоду).
    // «Весь час» — від старту кампанії (perO), як і решта колонок.
    const pFrom = [perO.from, ...since.values()].sort()[0];
    const pLines = since.size ? await ourOrderLines(acc, { from: pFrom, to: per.to }, [...since.keys()]) : [];
    const ours = ordersBySince(pLines, since);
    const inPer = ordersBySince(pLines, new Map([...since.keys()].map((k) => [k, perO.from])));
    // Замовлення товарів по днях (лише продажі): сьогодні, вчора, 3 дні (сьогодні + 2 попередні) — незалежно від обраного періоду.
    const tday = kyivDay(now());
    const dayKeys = { today: tday, yesterday: addDays(tday, -1), d3: addDays(tday, -2) };
    const dLines = since.size ? await ourOrderLines(acc, { from: dayKeys.d3, to: tday }, [...since.keys()]) : [];
    const byDay = (item, from, to) => {
      const ids = new Set(); let sum = 0;
      for (const l of dLines) if (l.item === item && l.day >= from && l.day <= to) { ids.add(l.order); sum += l.sum; }
      return { orders: ids.size, sum: Math.round(sum * 100) / 100 };
    };
    await noteRates(acc, items.map((x) => ({ id: x.id, rate: x.rate?.current ?? x.max_day_money }))).catch(() => 0);
    const rh = await rateHist(acc, items.map((x) => x.id)).catch(() => new Map());
    const hidden = new Set((await db.all(`SELECT ad_id FROM mp_ads_hidden WHERE account_id = ? AND ad_id IN (SELECT value FROM json_each(?))`,
      [acc.id, JSON.stringify(items.map((x) => Number(x.id)))]).catch(() => [])).map((r) => Number(r.ad_id)));
    const rowsS = items.map((x) => ({ id: x.id, campaign: id, start: x.start_date, stat: statOf(x.stat) }));
    await snap(acc, 'i', rowsS).catch(() => 0);
    await snap(acc, 'c', [{ id, start: camp.start_date, stat: statOf(camp.statistics), left: camp.current_limit_budget, budget: camp.daily_budget, active: camp.status === 'active' }]).catch(() => 0);
    const s = await snapsFor(acc, 'i', rowsS.map((r) => r.id), per);
    const sc = await snapsFor(acc, 'c', [id], per);
    const exhC = (await exhaustedToday(acc, [id]).catch(() => new Map())).get(id) || null;
    // витрати кампанії: сьогодні — бюджет − залишок; за період — зі знімків, а коли їх бракує — минулі дні з графіка Розетки
    const campStat = statOf(camp.statistics);
    const left = camp.current_limit_budget != null ? num(camp.current_limit_budget) : null;
    const spC = spendOf(sc, id, campStat, camp.start_date);
    const ybC = await yestRows(acc, 'c', [id]).catch(() => new Map());
    const ybI = await yestRows(acc, 'i', items.map((x) => x.id)).catch(() => new Map());
    const ct = campToday({ active: camp.status === 'active', budget: num(camp.daily_budget), left, snapToday: spC.today, y: ybC.get(id)?.y });
    const campSpend = { today: ct.v, yesterday: campYesterday(ybC.get(id), num(camp.daily_budget)), period: spC.period };
    if (campSpend.period == null) {
      const past = await pastSpend((p) => get(c, acc, p), acc.id, per, { campaign: id }).catch((e) => { if (e.pending) throw e; return null; });
      campSpend.period = withToday(past, campSpend.today, per, campStat.money);
    }
    const adBy = new Map();
    for (const o of Array.isArray(ao) ? ao : []) {
      if (o.campaign !== id) continue;
      const x = adBy.get(o.item) || { orders: 0, sum: 0 };
      x.orders++; x.sum += o.sum;
      adBy.set(o.item, x);
    }
    return c.json({
      account: { id: acc.id, name: acc.name }, period: per, today: kyivDay(now()), adOrdersError: Array.isArray(ao) ? '' : ao.error, history_since: s.since,
      ad_not_sale: badOf(adBadList.filter((o) => o.campaign === id)),
      campaign: { id: camp.id, title: camp.title, start: camp.start_date, end: camp.end_date, budget: num(camp.daily_budget), left_today: left, exhausted: left != null && left <= 0 ? exhC : null,
        status: camp.status, type: camp.type || 'CPC', stat: campStat, spend: campSpend },
      items: itemsYesterday(allocateToday(items.map((x) => {
        const it = x.item || {};
        const item = String(x.item_id);
        return {
          id: x.id, item_id: item, name: it.name_ua || it.name || `Товар ${item}`, article: it.article || '', price: num(it.price), price_old: num(it.price_old), photo: it.photo_preview || '',
          url: it.url || '', category: it.catalog_category?.name || '', stock: it.stock_quantity ?? null, sell_status: String(it.sell_status || ''), sold: it.sold ?? null,
          rate: num(x.rate?.current ?? x.max_day_money), rate_min: num(x.rate?.min), status: x.status, start: x.start_date, end: x.end_date, editable: Boolean(x.is_editable),
          stat: statOf(x.stat), spend: spendOf(s, x.id, statOf(x.stat), x.start_date), since: sinceOf(per, x.start_date, camp.start_date), rate_hist: rh.get(Number(x.id)) || [], hidden: hidden.has(Number(x.id)), days: { today: byDay(item, tday, tday), yesterday: byDay(item, dayKeys.yesterday, dayKeys.yesterday), d3: byDay(item, dayKeys.d3, tday) },
          period: { ad_orders: adBy.get(item)?.orders || 0, ad_sum: Math.round((adBy.get(item)?.sum || 0) * 100) / 100, orders: ours.get(item)?.orders || 0, qty: ours.get(item)?.qty || 0, sum: ours.get(item)?.sum || 0, p_orders: inPer.get(item)?.orders || 0, p_sum: inPer.get(item)?.sum || 0 },
        };
      }), campSpend.today, ct.exact), ybI, campSpend.yesterday),
    });
  });

  // ---------------------------------------------------------------- групові зміни обраних оголошень (як «Редагувати обрані» в Розетці)
  // Одна ставка для всіх, або ±% від поточної кожного; або пауза / запуск. По одному запиту на оголошення (до 30 за раз).
  // ---------------------------------------------------------------- створення й редагування кампаній, товари в кампанію
  // Ті самі адреси, що в кабінеті продавця: raising-campaigns/create, raising-campaigns/{id}/copy, PUT raising-campaigns/{id},
  // raising-campaign-items/mass/create (товари пакетом), PUT raising-campaign-items/mass/to-complete (завершити рекламу товарів).
  async function post(c, acc, path, body) {
    const r = await rzAct(c, acc, (t) => rzAdsPost(fetchFn, t, path, body));
    const j = r?.json;
    if (j?.success) return j.content;
    const e = j?.errors || {};
    if (e.message === 'access_denied') throw fail(403, `Немає прав змінювати рекламу магазину «${acc.name}» — потрібен вхід з правами на рекламу (кабінет Розетки → Налаштування → Менеджери).`);
    const det = e.details && typeof e.details === 'object' ? Object.values(e.details).flat().filter((x) => typeof x === 'string').join('; ') : '';
    throw fail(400, `Розетка не прийняла: ${[e.description || e.message || `помилка ${r?.status || ''}`, det].filter(Boolean).join(' — ')}`);
  }
  // Параметри кампанії з форми: назва, бюджет на день, дати (YYYY-MM-DD). Початок можна не змінювати (редагування).
  function campaignBody(b, { needStart = true } = {}) {
    const title = String(b.title || '').trim().replace(/\s+/g, ' ');
    if (title.length < 2 || title.length > 100) throw fail(400, 'Назва кампанії — від 2 до 100 символів.');
    const budget = money2(b.budget);
    if (!(budget >= 1 && budget <= 99999)) throw fail(400, 'Бюджет на день — від 1 до 99 999 грн.');
    const start = String(b.start || '');
    const end = String(b.end || '');
    if (needStart && !DAY_RE.test(start)) throw fail(400, 'Вкажіть дату початку.');
    if (!DAY_RE.test(end)) throw fail(400, 'Вкажіть дату закінчення.');
    if (needStart && start < kyivDay(now())) throw fail(400, 'Початок не може бути в минулому.');
    if (DAY_RE.test(start) && end <= start) throw fail(400, 'Кінець має бути пізніше за початок.');
    return { title, budget, start, end };
  }
  const forgetAll = (acc) => { for (const k of [...cache.keys()]) if (k.includes(`|${acc.id}|`)) cache.delete(k); };

  // Нова кампанія (порожня або копія іншої разом з її товарами).
  app.post('/api/mp/ads/campaigns', async (c) => {
    const b = await c.req.json().catch(() => ({}));
    const acc = await accEdit(c, b);
    const p = campaignBody(b);
    const copy = Number(b.copy_from) || 0;
    const body = { title: p.title, start_date: p.start, end_date: p.end, daily_budget: p.budget, is_external: false };
    const res = await post(c, acc, copy ? `raising-campaigns/${copy}/copy` : 'raising-campaigns/create', body);
    let id = Number(res?.id || res?.advertisingCampaign?.id || res?.campaign?.id) || 0;
    if (!id) { // Розетка інколи не повертає id — шукаємо свіжу кампанію з такою назвою
      const list = await get(c, acc, 'raising-campaigns/search?page=1&pageSize=20&sort=-id').catch(() => null);
      id = Number((list?.advertisingCampaigns || []).find((x) => String(x.title).trim() === p.title)?.id) || 0;
    }
    forgetAll(acc);
    await audit(c, acc, id || 'new', `реклама: створено кампанію «${p.title.slice(0, 80)}»${copy ? ` (копія ${copy})` : ''} — ${p.budget} грн/день, ${p.start} – ${p.end}`);
    return c.json({ ok: true, id });
  });
  // Редагувати кампанію: назва, бюджет, дати (початок — лише якщо кампанія ще не почалась).
  app.post('/api/mp/ads/campaigns/:id{[0-9]+}/edit', async (c) => {
    const b = await c.req.json().catch(() => ({}));
    const acc = await accEdit(c, b);
    const id = Number(c.req.param('id'));
    const cur = await get(c, acc, `raising-campaigns/${id}`);
    const curStart = String(cur.start_date || '').slice(0, 10);
    const started = curStart && curStart <= kyivDay(now());
    const p = campaignBody({ ...b, start: started || !b.start ? curStart : b.start }, { needStart: !started && Boolean(b.start) });
    const body = { id, title: p.title, daily_budget: p.budget, start_date: started ? cur.start_date : p.start, end_date: p.end };
    for (const k of ['auto_activate', 'accept_minbid', 'auto_renewal', 'is_external']) if (cur[k] != null) body[k] = cur[k];
    await put(c, acc, `raising-campaigns/${id}`, body);
    forgetAll(acc);
    const was = [];
    if (String(cur.title) !== p.title) was.push(`назва «${String(cur.title).slice(0, 60)}» → «${p.title.slice(0, 60)}»`);
    if (Number(cur.daily_budget) !== p.budget) was.push(`бюджет ${Number(cur.daily_budget) || 0} → ${p.budget} грн`);
    if (String(cur.end_date || '').slice(0, 10) !== p.end) was.push(`кінець ${String(cur.end_date || '').slice(0, 10)} → ${p.end}`);
    if (!started && b.start && curStart !== p.start) was.push(`початок ${curStart} → ${p.start}`);
    await audit(c, acc, id, `реклама: «${String(cur.title || id).slice(0, 60)}» — ${was.join(', ') || 'без змін'}`);
    return c.json({ ok: true });
  });

  // Пошук товарів магазину на Розетці (для додавання в кампанію): назва, код товару Розетки, артикул.
  // Розетка фільтрує сама; додатково звіряємо збіг (щоб невідомий фільтр не повернув увесь каталог) і шукаємо в нашому довіднику.
  const itemOf = (x) => ({ id: String(x.id), name: x.name_ua || x.name || `Товар ${x.id}`, article: x.article || '', price: num(x.price), price_old: num(x.price_old),
    stock: x.stock_quantity ?? null, photo: x.photo_preview || (Array.isArray(x.photo) ? x.photo[0] : '') || '', url: x.url || '',
    category_id: Number(x.catalog_category?.category_id || x.catalog_id) || 0, category: x.catalog_category?.name || '', sell_status: x.sell_status || '' });
  app.get('/api/mp/ads/goods', async (c) => {
    const acc = await accFor(c);
    const q = String(c.req.query('q') || '').trim().slice(0, 80);
    if (q.length < 2) return c.json({ items: [] });
    const low = q.toLowerCase();
    const hit = (x) => [x.id, x.name, x.article].some((v) => String(v || '').toLowerCase().includes(low));
    const found = new Map();
    const add = (rows) => { for (const x of rows || []) { const it = itemOf(x); if (it.id && hit(it)) found.set(it.id, it); } };
    const search = async (params) => (await get(c, acc, `items/search?${params}&page=1&pageSize=50`).catch((e) => { if (e.pending) throw e; return null; }))?.items;
    if (/^\d{5,12}$/.test(q)) add(await search(`id=${q}`));
    add(await search(`name=${encodeURIComponent(q)}`));
    if (found.size < 50) add(await search(`article=${encodeURIComponent(q)}`));
    if (found.size < 10) { // наш довідник товарів Розетки (з замовлень) → уточнюємо в Розетці по коду
      const local = await db.all(`SELECT item_id FROM mp_items WHERE mp = 'rozetka' AND account_id = ? AND (name LIKE ? OR article LIKE ?) LIMIT 8`, [acc.id, `%${q}%`, `%${q}%`]);
      for (const r of local) if (!found.has(String(r.item_id))) add((await search(`id=${encodeURIComponent(r.item_id)}`)) || []);
    }
    return c.json({ items: [...found.values()].slice(0, 50) });
  });
  // Мінімальна ставка для категорії і рекомендована Розеткою для обраних товарів.
  app.get('/api/mp/ads/bid', async (c) => {
    const acc = await accFor(c);
    const cats = [...new Set(String(c.req.query('categories') || '').split(',').map(Number).filter((x) => x > 0))].slice(0, 10);
    const items = String(c.req.query('items') || '').split(',').filter((x) => /^\d+$/.test(x)).slice(0, 50);
    const numIn = (o) => { if (o == null) return null; if (typeof o !== 'object') return Number(o) || null; for (const k of ['min_tariff', 'min_bid', 'tariff', 'price', 'value', 'min']) if (o[k] != null && Number(o[k])) return Number(o[k]); return null; };
    let min = null;
    for (const cat of cats) {
      const v = numIn(await get(c, acc, `catalog-categories/adv-min-tariff/${cat}`).catch((e) => { if (e.pending) throw e; return null; }));
      if (v != null) min = Math.max(min ?? 0, v);
    }
    let recommended = null;
    if (items.length) {
      const r = await get(c, acc, `raising-campaigns/recommended-bid-amount?item_ids=${items.join(',')}&seller_bid=${money2(c.req.query('rate')) || 1}`).catch((e) => { if (e.pending) throw e; return null; });
      recommended = Number(r?.recommended_bid_amount) || null;
    }
    return c.json({ min, recommended });
  });
  // Товари в кампанію пакетом: одна ставка для всіх, дати реклами. Розетка обробляє пакет сама (завдання) — повертаємо його стан.
  app.post('/api/mp/ads/campaigns/:id{[0-9]+}/items', async (c) => {
    const b = await c.req.json().catch(() => ({}));
    const acc = await accEdit(c, b);
    const id = Number(c.req.param('id'));
    const list = (Array.isArray(b.items) ? b.items : []).map((x) => ({ item_id: Number(x.item_id) || 0, category_id: Number(x.category_id) || 0, name: String(x.name || '').slice(0, 80) }))
      .filter((x) => x.item_id > 0 && x.category_id > 0).slice(0, 100);
    if (!list.length) throw fail(400, 'Оберіть товари (у кожного має бути категорія Розетки).');
    const rate = money2(b.rate);
    if (!(rate > 0)) throw fail(400, 'Вкажіть ставку за клік числом, напр. 8.50.');
    const camp = await get(c, acc, `raising-campaigns/${id}`);
    const max = Number(camp.daily_budget) || 0;
    if (max && rate > max) throw fail(400, `Ставка не може бути більшою за бюджет кампанії на день (${max} грн).`);
    const cStart = String(camp.start_date || '').slice(0, 10);
    const cEnd = String(camp.end_date || '').slice(0, 10);
    const today = kyivDay(now());
    const start = DAY_RE.test(String(b.start || '')) ? b.start : (cStart > today ? cStart : today);
    const end = DAY_RE.test(String(b.end || '')) ? b.end : cEnd;
    if (!DAY_RE.test(end) || end <= start) throw fail(400, 'Перевірте дати реклами товарів.');
    if (cEnd && end > cEnd) throw fail(400, `Реклама товарів не може тривати довше за кампанію (до ${cEnd}).`);
    const body = { campaign_id: id, start_date: start, end_date: end, max_day_money: rate, forced: false,
      items: list.map((x) => ({ item_id: x.item_id, item_photo: '', categories: [{ category_id: x.category_id, price: rate }] })) };
    const res = await post(c, acc, 'raising-campaign-items/mass/create', body);
    forget(acc, id);
    const errors = Array.isArray(res?.result) ? res.result.filter((x) => x?.error_reasons || x?.errors).map((x) => ({ item_id: x.item_id, error: String([].concat(x.error_reasons || x.errors).join('; ')).slice(0, 200) })) : [];
    await audit(c, acc, id, `реклама: «${String(camp.title || id).slice(0, 60)}» — додано товарів: ${list.length} (ставка ${rate}, ${start} – ${end})${list.length <= 5 ? `: ${list.map((x) => x.name || x.item_id).join(', ')}` : ''}`);
    return c.json({ ok: true, sent: list.length, status: res?.status ?? null, completed: res?.is_completed ?? null, has_errors: Boolean(res?.has_errors), errors, job: res?.job_id || res?.id || null });
  });

  app.post('/api/mp/ads/items-bulk', async (c) => {
    const b = await c.req.json().catch(() => ({}));
    const acc = await accEdit(c, b);
    const campaign = Number(b.campaign) || 0;
    // rates: { id: ставка } — різні ставки для кількох товарів одним збереженням (кнопка «Зберегти всі зміни»)
    const rates = b.rates && typeof b.rates === 'object' && !Array.isArray(b.rates) ? b.rates : null;
    const ids = [...new Set((rates ? Object.keys(rates) : Array.isArray(b.ids) ? b.ids : []).map(Number).filter((x) => x > 0))].slice(0, 30);
    if (!campaign || !ids.length) throw fail(400, 'Оберіть товари кампанії.');
    if (b.complete) { // завершити рекламу товарів (прибрати з кампанії; статистика лишається)
      const camp = await get(c, acc, `raising-campaigns/${campaign}`);
      await put(c, acc, 'raising-campaign-items/mass/to-complete', { items_id: ids });
      forget(acc, campaign);
      await audit(c, acc, campaign, `реклама: «${String(camp.title || campaign).slice(0, 60)}» — завершено рекламу товарів: ${ids.length}`);
      return c.json({ ok: true, done: ids, failed: [], notes: [] });
    }
    const mode = rates ? 'rates' : b.rate != null && b.rate !== '' ? 'rate' : b.pct != null && b.pct !== '' ? 'pct' : b.status ? 'status' : '';
    if (!mode) throw fail(400, 'Нічого не змінено.');
    if (mode === 'status' && !['active', 'paused'].includes(b.status)) throw fail(400, 'Невідомий статус.');
    const pct = mode === 'pct' ? Number(String(b.pct).replace(',', '.')) : 0;
    if (mode === 'pct' && !(pct >= -90 && pct <= 500 && pct !== 0)) throw fail(400, 'Відсоток — від −90 до +500.');
    const rateAll = mode === 'rate' ? money2(b.rate) : 0;
    if (mode === 'rate' && !(rateAll > 0)) throw fail(400, 'Вкажіть ставку числом, напр. 6.50.');
    if (mode === 'rates' && ids.some((id) => !(money2(rates[id]) > 0))) throw fail(400, 'Кожна ставка — число більше за 0, напр. 6.50.');
    forget(acc, campaign);
    const [camp, items] = await Promise.all([get(c, acc, `raising-campaigns/${campaign}`), campaignItems(c, acc, campaign, '')]);
    const max = Number(camp.daily_budget) || 0;
    const done = [];
    const failed = [];
    const notes = [];
    for (const id of ids) {
      const ad = items.find((x) => Number(x.id) === id);
      const name = String(ad?.item?.name_ua || ad?.item?.name || ad?.item_id || id).slice(0, 60);
      if (!ad) { failed.push({ id, error: 'не знайдено в кампанії' }); continue; }
      if (ad.is_editable === false) { failed.push({ id, error: 'Розетка не дозволяє змінювати' }); continue; }
      const next = JSON.parse(JSON.stringify(ad));
      const cur = Number(ad.rate?.current ?? ad.max_day_money) || 0;
      const min = Number(ad.rate?.min) || 0;
      let what = '';
      if (mode === 'status') {
        next.status = AD_STATUS[b.status];
        what = b.status === 'paused' ? 'призупинено' : 'запущено';
      } else {
        let rate = mode === 'rate' ? rateAll : mode === 'rates' ? money2(rates[id]) : r2(cur * (1 + pct / 100));
        if (min && rate < min) { rate = min; notes.push(`${name}: піднято до мінімальної ${min}`); }
        if (max && rate > max) { rate = max; notes.push(`${name}: обмежено бюджетом ${max}`); }
        if (rate === cur) { done.push(id); continue; }
        next.max_day_money = rate;
        next.rate = { ...(ad.rate || {}), current: rate };
        if (typeof next.status === 'string') next.status = AD_STATUS[next.status] ?? next.status;
        what = `ставка ${cur} → ${rate}`;
      }
      try {
        await put(c, acc, `raising-campaign-items/${id}`, next);
        done.push(id);
        if (mode !== 'status') await noteRates(acc, [{ id, rate: next.max_day_money }], userName(c)).catch(() => 0);
        await audit(c, acc, `${campaign}/${id}`, `реклама (групово): «${String(camp.title || campaign).slice(0, 50)}» → ${name}: ${what}`);
      } catch (e) {
        if (e.pending) { failed.push({ id, error: 'не встигли — спробуйте ще раз', retry: true }); break; }
        failed.push({ id, error: String(e.message || e).slice(0, 200) });
      }
    }
    forget(acc, campaign);
    return c.json({ ok: true, done, failed, notes });
  });

  // ---------------------------------------------------------------- фон: знімки статистики (службовим входом)
  // Кожні 3 хв: для кожного магазину — список активних кампаній (1 запит) і товари до 5 кампаній, у яких сьогодні ще немає знімка.
  // Магазин без прав на рекламу пропускаємо до кінця дня.
  shared.adsDenied ||= new Map();
  async function cronSnap() {
    const today = kyivDay(now());
    const accs = await db.all(`SELECT * FROM rz_accounts WHERE active = 1 ORDER BY id`);
    const out = [];
    for (const acc of accs) {
      if (shared.adsDenied.get(acc.id) === today) continue;
      const call = async (path) => {
        const r = await rzCall(acc, (t) => rzAdsGet(fetchFn, t, path));
        if (r?.json?.success) return r.json.content;
        if (r?.json?.errors?.message === 'access_denied') { shared.adsDenied.set(acc.id, today); return null; }
        throw new Error(r?.json?.errors?.description || `помилка ${r?.status}`);
      };
      try {
        const list = await call('raising-campaigns/search?expand=statistics&page=1&pageSize=100&status=1');
        if (!list) { out.push({ account: acc.id, denied: true }); continue; }
        const camps = list.advertisingCampaigns || [];
        await snap(acc, 'c', camps.map((x) => ({ id: x.id, start: x.start_date, stat: statOf(x.statistics), left: x.current_limit_budget, budget: x.daily_budget, active: x.status === 'active' })));
        const have = new Set((await db.all(`SELECT DISTINCT campaign_id FROM mp_ads_snap WHERE account_id = ? AND kind = 'i' AND day = ?`, [acc.id, today])).map((r) => Number(r.campaign_id)));
        const todo = camps.filter((x) => !have.has(Number(x.id))).slice(0, 12); // усі ~40 кампаній — за ~10 хв після півночі
        for (const k of todo) {
          const r = await call(`raising-campaign-items/search?expand=rate&page=1&pageSize=100&campaign_id=${k.id}`);
          await snap(acc, 'i', (r?.advertisingCampaignItems || []).map((x) => ({ id: x.id, campaign: k.id, start: x.start_date, stat: statOf(x.stat) })));
          await noteRates(acc, (r?.advertisingCampaignItems || []).map((x) => ({ id: x.id, rate: x.rate?.current ?? x.max_day_money }))).catch(() => 0);
        }
        out.push({ account: acc.id, campaigns: camps.length, items: todo.length });
      } catch (e) {
        if (e.pending) break;
        out.push({ account: acc.id, error: String(e.message || e).slice(0, 120) });
      }
    }
    return { ok: true, day: today, accounts: out };
  }
  onCron('market-ads', 'Реклама Розетки: щоденні знімки статистики (витрати за день і період)', cronSnap);
  // знімки тримаємо рік (для порівняння періодів)
  onCleanup(() => db.run(`DELETE FROM mp_ads_snap WHERE day < ?`, [kyivDay(now() - 400 * 86400e3)]));
  onCleanup(() => db.run(`DELETE FROM mp_ads_rates WHERE at < ?`, [new Date(now() - 400 * 86400e3).toISOString()]));

  // ---------------------------------------------------------------- для «Аналітики»: витрати на рекламу за період
  // Сума по всіх магазинах Розетки (до яких є доступ): минулі дні — з графіка Розетки (1 запит на магазин, кеш 30 хв),
  // сьогодні — зі знімків (останній − перший знімок дня). Якщо графік недоступний — зі знімків: на кінець періоду − на початок.
  async function spendViaRozetka(acc, per, today) {
    if (shared.adsDenied.get(acc.id) === today) return null;
    const call = async (path) => {
      const r = await rzCall(acc, (t) => rzAdsGet(fetchFn, t, path));
      if (r?.json?.success) return r.json.content;
      throw new Error(r?.json?.errors?.description || r?.json?.errors?.message || `помилка ${r?.status}`);
    };
    // «Весь час» — з найранішого старту кампаній магазину (до нього витрат немає), щоб не перебирати роки по 90 днів
    const st0 = (await db.get(`SELECT MIN(start_day) AS d FROM mp_ads_snap WHERE account_id = ? AND kind = 'c' AND start_day != ''`, [acc.id]))?.d;
    const from = st0 && st0 > per.from ? (st0 > per.to ? per.to : st0) : per.from;
    const past = await pastSpend(call, acc.id, { from, to: per.to });
    let sum = past.money;
    if (per.to >= today && per.from <= today) {
      const t = await db.get(`SELECT SUM(MAX(0, COALESCE(last_money, money) - money)) AS s FROM mp_ads_snap WHERE account_id = ? AND kind = 'c' AND day = ?`, [acc.id, today]);
      sum += num(t?.s);
    }
    return r2(sum);
  }
  app.get('/api/mp/ads/spend', async (c) => {
    const u = c.get('user');
    if (!(can(u, 'analytics') || can(u, 'an.view') || can(u, 'market.view'))) throw fail(403, 'Недостатньо прав.');
    const per = range(c);
    const today = kyivDay(now());
    const accs = (await db.all(`SELECT * FROM rz_accounts WHERE active = 1 ORDER BY id`)).filter((a) => shopAllowed(u, 'rozetka', a.id));
    const out = [];
    let total = 0;
    let known = false;
    for (const acc of accs) {
      // спершу — минулі дні з графіка Розетки (службовим входом) + сьогодні зі знімків; не вийшло — лише зі знімків
      const viaRz = await spendViaRozetka(acc, per, today).catch((e) => { if (e.pending) throw e; return null; });
      if (viaRz != null) { if (viaRz > 0) out.push({ id: acc.id, name: acc.name, spend: viaRz, since: per.from }); total += viaRz; known = true; continue; }
      const ids = (await db.all(`SELECT DISTINCT ref_id FROM mp_ads_snap WHERE account_id = ? AND kind = 'c' AND day <= ?`, [acc.id, nextDay(per.to)])).map((r) => r.ref_id);
      if (!ids.length) continue;
      const s = await snapsFor(acc, 'c', ids, per);
      let sum = 0; let any = false;
      for (const id of ids) {
        const rows = s.by.get(Number(id)) || [];
        const sd = rows.find((r) => r.start_day)?.start_day || '';
        const a = at(rows, per.from, sd);
        let b;
        if (nextDay(per.to) > today) { const last = rows.filter((r) => r.day <= today).sort((x, y) => (x.day < y.day ? 1 : -1))[0]; b = last ? { money: num(last.last_money ?? last.money) } : null; }
        else b = at(rows, nextDay(per.to), sd);
        if (a && b) { sum += Math.max(0, b.money - a.money); any = true; }
      }
      if (any) { out.push({ id: acc.id, name: acc.name, spend: r2(sum), since: s.since }); total += sum; known = true; }
    }
    return c.json({ period: per, total: known ? r2(total) : null, accounts: out });
  });
}
