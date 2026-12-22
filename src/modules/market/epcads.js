// Маркетплейси → «Реклама Епіцентру» (Epicentr Ads). У API Епіцентру реклами немає, тож статистику кампанії
// завантажують файлом CSV з рекламного кабінету («Статистика» → «Завантажити»). У файлі — дві частини:
//   «Дані кампанії»: Ідентифікатор, Ім'я, Кількість показів, Кількість кліків, Кількість замовлень, Сума замовлень;
//   «Дані товарів»:  #, Ідентифікатор, Ім'я, Ціна, URL, Зображення, Колір, Середня позиція, Кількість показів,
//                    Кількість кліків, Ціна за клік, Витрати, Сума замовлень.
// Цифри у файлі — за весь час кампанії. Дат у файлі немає: дату старту реклами вводять при першому завантаженні
// кампанії (далі береться з пам'яті — mp_epc_ads_camp), «станом на» — день вивантаження.
// Як для Розетки рахуємо: витрати, ДРР (витрати / сума замовлень з реклами), замовлення з реклами (кампанія — точно з файлу,
// товар — ≈ сума / ціна, бо по товарах Епіцентр дає лише суму) і «Усі замовлення» — усі замовлення товару в магазині
// Епіцентру за період реклами (mp_orders, без скасованих і відмов). Товар у замовленні шукаємо за кодом у дужках у кінці
// назви — «… (2662799600)», так само він приходить і в замовленнях Епіцентру.
import { fail, need } from '../../core/common.js';
import { shopAllowed } from '../../core/auth.js';
import { logAudit } from '../../core/requisites.js';
import { periodOf, adsStat } from './epcstat.js';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
const kyivDay = (ms = Date.now()) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv' }).format(new Date(ms));
// Не продаж: скасовані, відмови продавця, повернення.
export const EPC_NOT_SALE = ['canceled', 'canceled_by_merchant', 'returned', 'return_requested', 'completed_merchant_rejection', 'closed_merchant_rejection'];
const MAX_TEXT = 2_000_000;
const sha256 = async (s) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('');

// «5.17 грн.», «1 838», «2,5» → число.
const numOf = (v) => {
  const s = String(v ?? '').replace(/\s|грн\.?|₴/gi, '').replace(',', '.');
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
};
// Код товару Епіцентру з назви: останнє «(…)» — цифри «(2662799598)» або артикул латиницею з цифрами «(DecoraS125GLWH)»
// (великі й малі літери в артикулі однаково — порівнюємо великими).
export const epcCode = (name) => {
  const s = (String(name || '').match(/\(([0-9A-Za-z._-]+)\)\s*$/) || [])[1] || '';
  if (/^\d{5,}$/.test(s)) return s;
  return s.length >= 6 && /\d/.test(s) && /[A-Za-z]/.test(s) ? s.toUpperCase() : '';
};
const nameKey = (v) => String(v || '').replace(/\s+/g, ' ').trim().toLowerCase();

// Рядки CSV (лапки, роздільник усередині лапок, переноси). Роздільник — кома або крапка з комою (Excel з українською
// локаллю): той, якого більше в рядку заголовків.
function csvRows(text) {
  const s = String(text || '').replace(/^\uFEFF/, '');
  const headLine = s.split(/\r?\n/).find((l) => /показів/i.test(l)) || '';
  const d = (headLine.match(/;/g) || []).length > (headLine.match(/,/g) || []).length ? ';' : ',';
  const rows = [];
  let row = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === '"' && s[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === d) { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(cur); rows.push(row); row = []; cur = '';
    } else cur += ch;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows.map((r) => r.map((x) => x.trim()));
}
const key = (h) => String(h || '').toLowerCase().replace(/['’ʼ`]/g, '').replace(/\s+/g, ' ').trim();

// Файл статистики Epicentr Ads → { campaign, items }. Помилка — зрозумілим текстом.
export function parseEpcAdsCsv(text) {
  if (!String(text || '').trim()) throw fail(400, 'Файл порожній.');
  if (String(text).length > MAX_TEXT) throw fail(400, 'Файл завеликий (понад 2 МБ). Вивантажте статистику однієї кампанії.');
  const rows = csvRows(text);
  const sect = (title) => {
    const at = rows.findIndex((r) => key(r[0]) === key(title));
    if (at < 0) return null;
    const head = (rows[at + 1] || []).map(key);
    const out = [];
    for (let i = at + 2; i < rows.length; i++) {
      const r = rows[i];
      if (!r.length || r.every((x) => x === '')) break;
      out.push(Object.fromEntries(head.map((h, j) => [h, r[j] ?? ''])));
    }
    return out;
  };
  const camps = sect('Дані кампанії');
  const goods = sect('Дані товарів');
  if (!camps || !goods) throw fail(400, 'Це не схоже на статистику Epicentr Ads: у файлі мають бути частини «Дані кампанії» і «Дані товарів». Вивантажте файл кнопкою «Завантажити» на сторінці статистики кампанії.');
  if (camps.length !== 1) throw fail(400, camps.length ? 'У файлі кілька кампаній — вивантажте статистику кожної кампанії окремо.' : 'У файлі немає даних кампанії.');
  const c = camps[0];
  const id = String(c['ідентифікатор'] || '').trim();
  if (!/^\d+$/.test(id)) throw fail(400, 'У файлі немає ідентифікатора кампанії.');
  const campaign = {
    id, title: String(c['імя'] || '').slice(0, 200),
    views: numOf(c['кількість показів']), clicks: numOf(c['кількість кліків']), orders: numOf(c['кількість замовлень']), ad_sum: r2(numOf(c['сума замовлень'])),
  };
  if (goods.length > 3000) throw fail(400, 'У файлі понад 3000 товарів — завеликий для однієї кампанії.');
  const items = goods.map((g) => {
    const name = String(g['імя'] || '').slice(0, 400);
    return {
      code: epcCode(name), name, price: r2(numOf(g['ціна'])), url: String(g.url || '').slice(0, 500), photo: String(g['зображення'] || '').slice(0, 500),
      pos: g['середня позиція'] ? numOf(g['середня позиція']) : null,
      views: numOf(g['кількість показів']), clicks: numOf(g['кількість кліків']), cpc: r2(numOf(g['ціна за клік'])), spend: r2(numOf(g['витрати'])), ad_sum: r2(numOf(g['сума замовлень'])),
    };
  }).filter((x) => x.name);
  return { campaign, items };
}

export function mountEpcAds(app, { db, accOf, epcShops = async () => [], now = () => Date.now() }) {
  async function accFor(c, id, perm = 'market.view') {
    need(c, perm);
    const acc = await accOf('epc', id);
    if (!shopAllowed(c.get('user'), 'epc', acc.id)) throw fail(403, 'У вас немає доступу до цього магазину.');
    return acc;
  }
  const campOf = (acc, id) => db.get(`SELECT campaign_id AS id, title, start_date AS start FROM mp_epc_ads_camp WHERE account_id = ? AND campaign_id = ?`, [acc.id, String(id)]);

  // Рядки замовлень Епіцентру магазину за період (лише продажі): { order, day, code, name, qty, sum }.
  async function orderLines(acc, from, to) {
    const rows = await db.all(
      `SELECT o.id AS oid, substr(o.created_at, 1, 10) AS day, json_extract(j.value, '$.name') AS name,
         COALESCE(json_extract(j.value, '$.qty'), 1) AS qty, COALESCE(json_extract(j.value, '$.price'), 0) AS price
       FROM mp_orders o, json_each(o.items) j
       WHERE o.mp = 'epc' AND o.account_id = ? AND o.created_at >= ? AND o.created_at <= ? AND o.status NOT IN (SELECT value FROM json_each(?))`,
      [acc.id, `${from} 00:00:00`, `${to} 23:59:59`, JSON.stringify(EPC_NOT_SALE)],
    );
    return rows.map((r) => ({ order: r.oid, day: r.day, name: String(r.name || ''), code: epcCode(r.name), qty: Number(r.qty) || 1, sum: (Number(r.qty) || 1) * (Number(r.price) || 0) }));
  }
  // Найраніше замовлення Епіцентру, що є в сервісі (старіші сервіс не зберігає) — щоб попередити про неповні «Усі замовлення».
  const firstOrder = async (acc) => String((await db.get(`SELECT MIN(created_at) AS d FROM mp_orders WHERE mp = 'epc' AND account_id = ? AND created_at != ''`, [acc.id]))?.d || '').slice(0, 10) || null;

  // Розрахунок завантаження: товари з колонками «з реклами» і «усі замовлення», підсумок кампанії.
  function compute(up, lines) {
    const items = JSON.parse(up.items || '[]');
    const camp = JSON.parse(up.campaign || '{}');
    const codes = new Set(items.map((x) => x.code).filter(Boolean));
    const names = new Set(items.filter((x) => !x.code).map((x) => nameKey(x.name)));
    const all = new Map();
    const campOrders = new Set();
    let campSum = 0;
    for (const l of lines) {
      const k = l.code && codes.has(l.code) ? l.code : names.has(nameKey(l.name)) ? `n:${nameKey(l.name)}` : '';
      if (!k) continue;
      const v = all.get(k) || { orders: new Set(), qty: 0, sum: 0 };
      v.orders.add(l.order); v.qty += l.qty; v.sum += l.sum;
      all.set(k, v);
      campOrders.add(l.order); campSum += l.sum;
    }
    const outItems = items.map((x) => {
      const v = all.get(x.code || `n:${nameKey(x.name)}`);
      const adOrders = x.ad_sum > 0 && x.price > 0 ? Math.max(1, Math.round(x.ad_sum / x.price)) : 0;
      return {
        ...x, ctr: x.views ? r2((x.clicks / x.views) * 100) : null, ad_orders: adOrders, drr: x.ad_sum > 0 ? r2((x.spend / x.ad_sum) * 100) : null,
        all: { orders: v ? v.orders.size : 0, qty: v?.qty || 0, sum: r2(v?.sum) },
      };
    });
    const spend = r2(outItems.reduce((s, x) => s + x.spend, 0));
    return {
      campaign: {
        ...camp, spend, ctr: camp.views ? r2((camp.clicks / camp.views) * 100) : null, cpc: camp.clicks ? r2(spend / camp.clicks) : null,
        drr: camp.ad_sum > 0 ? r2((spend / camp.ad_sum) * 100) : null, cpo: camp.orders ? r2(spend / camp.orders) : null,
        all: { orders: campOrders.size, sum: r2(campSum) },
      },
      items: outItems,
    };
  }
  const upRow = (u) => ({ id: u.id, from: u.period_from, to: u.period_to, at: u.uploaded_at, by: u.by });

  // Список кампаній магазину з останнім завантаженням кожної.
  app.get('/api/mp/epc-ads', async (c) => {
    const acc = await accFor(c, c.req.query('account'));
    const camps = await db.all(`SELECT campaign_id AS id, title, start_date AS start FROM mp_epc_ads_camp WHERE account_id = ? ORDER BY updated_at DESC`, [acc.id]);
    const ups = await db.all(
      `SELECT u.* FROM mp_epc_ads_upload u WHERE u.account_id = ? AND u.id = (SELECT u2.id FROM mp_epc_ads_upload u2
         WHERE u2.account_id = u.account_id AND u2.campaign_id = u.campaign_id ORDER BY u2.period_to DESC, u2.id DESC LIMIT 1)`,
      [acc.id],
    );
    const by = new Map(ups.map((u) => [u.campaign_id, u]));
    const froms = ups.map((u) => u.period_from).filter((d) => DAY_RE.test(d)).sort();
    const tos = ups.map((u) => u.period_to).filter((d) => DAY_RE.test(d)).sort();
    const lines = froms.length ? await orderLines(acc, froms[0], tos[tos.length - 1]) : [];
    return c.json({
      account: { id: acc.id, name: acc.name }, orders_from: await firstOrder(acc),
      campaigns: camps.map((k) => {
        const u = by.get(k.id);
        if (!u) return { ...k, upload: null };
        // без дати старту (файл прийшов з папки на ПК, кампанія нова) — «Усі замовлення» не рахуємо, доки не вкажуть дату
        const r = compute(u, u.period_from ? lines.filter((l) => l.day >= u.period_from && l.day <= u.period_to) : []);
        return { ...k, upload: upRow(u), stat: r.campaign, items: r.items.length, need_start: !k.start };
      }),
    });
  });

  // Статистика за період: ?account=&campaign=&p= (або from= і to=). Продажі — точно по днях (mp_orders), реклама — різниця між
  // файлами на початок і кінець періоду (epcstat.js). Товари читаємо лише з тих файлів, що потрібні для меж періоду.
  app.get('/api/mp/epc-ads/stat', async (c) => {
    const acc = await accFor(c, c.req.query('account'));
    const only = String(c.req.query('campaign') || '');
    const today = kyivDay(now());
    const [allCamps, ups, ordersFrom] = await Promise.all([
      db.all(`SELECT campaign_id AS id, title, start_date AS start FROM mp_epc_ads_camp WHERE account_id = ? ORDER BY updated_at DESC`, [acc.id]),
      db.all(`SELECT id, campaign_id AS camp, period_to AS "to", uploaded_at AS at, by, campaign,
          COALESCE(spend, (SELECT SUM(json_extract(j.value, '$.spend')) FROM json_each(items) j), 0) AS spend
        FROM mp_epc_ads_upload WHERE account_id = ? ORDER BY period_to, id`, [acc.id]),
      firstOrder(acc),
    ]);
    const camps = allCamps.filter((k) => !only || k.id === only)
      .map((k) => ({ ...k, files: ups.filter((u) => u.camp === k.id).map((u) => ({ ...u, total: { ...JSON.parse(u.campaign || '{}'), spend: u.spend } })) }))
      .filter((k) => k.files.length);
    if (only && !camps.length) throw fail(404, 'Кампанію не знайдено — завантажте її статистику.');
    const base = { account: { id: acc.id, name: acc.name }, orders_from: ordersFrom, today };
    if (!camps.length) return c.json({ ...base, campaigns: [] });
    const per = periodOf({ p: c.req.query('p'), from: c.req.query('from'), to: c.req.query('to') }, camps, today);
    const s = adsStat({ camps, from: per.from, to: per.to, today, nameKey });
    const [rows, lines] = await Promise.all([
      db.all(`SELECT id, items FROM mp_epc_ads_upload WHERE id IN (SELECT value FROM json_each(?))`, [JSON.stringify(s.need)]),
      orderLines(acc, s.linesFrom, today),
    ]);
    return c.json({ ...base, ...per, ...s.run(new Map(rows.map((x) => [x.id, JSON.parse(x.items || '[]')])), lines) });
  });

  // Кампанія: обране (або останнє) завантаження, товари з розрахунком і зміни від попереднього завантаження.
  app.get('/api/mp/epc-ads/:id{[0-9]+}', async (c) => {
    const acc = await accFor(c, c.req.query('account'));
    const id = c.req.param('id');
    const camp = await campOf(acc, id);
    if (!camp) throw fail(404, 'Кампанію не знайдено — завантажте її статистику.');
    const list = await db.all(`SELECT id, period_from, period_to, uploaded_at, by FROM mp_epc_ads_upload WHERE account_id = ? AND campaign_id = ? ORDER BY period_to DESC, id DESC LIMIT 100`, [acc.id, String(id)]);
    if (!list.length) throw fail(404, 'Для цієї кампанії ще немає завантажень.');
    const pick = Number(c.req.query('upload')) || list[0].id;
    const at = list.findIndex((u) => u.id === pick);
    if (at < 0) throw fail(404, 'Завантаження не знайдено.');
    const u = await db.get(`SELECT * FROM mp_epc_ads_upload WHERE id = ?`, [pick]);
    const r = compute(u, u.period_from ? await orderLines(acc, u.period_from, u.period_to) : []);
    // Зміни від попереднього завантаження (той самий старт): витрати, кліки, замовлення з реклами за проміжок між ними.
    let delta = null;
    const prevRow = list.slice(at + 1).find((p) => p.period_to < u.period_to);
    if (prevRow) {
      const p = await db.get(`SELECT * FROM mp_epc_ads_upload WHERE id = ?`, [prevRow.id]);
      const pc = compute(p, []).campaign;
      delta = {
        from: prevRow.period_to, to: u.period_to, spend: r2(r.campaign.spend - pc.spend), clicks: r.campaign.clicks - pc.clicks, views: r.campaign.views - pc.views,
        orders: r.campaign.orders - pc.orders, ad_sum: r2(r.campaign.ad_sum - pc.ad_sum),
      };
      delta.drr = delta.ad_sum > 0 ? r2((delta.spend / delta.ad_sum) * 100) : null;
    }
    return c.json({
      account: { id: acc.id, name: acc.name }, orders_from: await firstOrder(acc), today: kyivDay(now()),
      campaign: { ...r.campaign, id: camp.id, title: camp.title, start: camp.start }, need_start: !camp.start, items: r.items, upload: upRow(u), uploads: list.map(upRow), delta,
    });
  });

  // Перевірка файлу перед завантаженням: що за кампанія і чи відома вже дата старту.
  app.post('/api/mp/epc-ads/check', async (c) => {
    const b = await c.req.json().catch(() => ({}));
    const acc = await accFor(c, b.account, 'market.edit');
    const { campaign, items } = parseEpcAdsCsv(b.text);
    const known = await campOf(acc, campaign.id);
    // товари файлу — з іншого магазину? (підказка, якщо файл вантажать не туди)
    const shops = (await epcShops()).filter((s) => shopAllowed(c.get('user'), 'epc', s.id));
    const guess = shops.length > 1 ? (await shopByGoods(shops, { campaign, items })).acc : null;
    const last = known ? await db.get(`SELECT period_to FROM mp_epc_ads_upload WHERE account_id = ? AND campaign_id = ? ORDER BY period_to DESC LIMIT 1`, [acc.id, campaign.id]) : null;
    return c.json({ campaign, items: items.length, no_code: items.filter((x) => !x.code).length, start: known?.start || '', last_to: last?.period_to || '', today: kyivDay(now()), other_shop: guess && guess.id !== acc.id ? guess.name : '' });
  });

  // Збереження файлу: кампанія (дата старту — з пам'яті, або нова start / '' — ще невідома) і завантаження «станом на» to.
  // Одне завантаження на день «станом на»: повторний файл за той самий день замінює попередній.
  async function saveUpload(acc, { campaign, items }, { start, to, by, user, how }) {
    const known = await campOf(acc, campaign.id);
    const iso = new Date(now()).toISOString();
    const dup = await db.get(`SELECT id FROM mp_epc_ads_upload WHERE account_id = ? AND campaign_id = ? AND period_to = ?`, [acc.id, campaign.id, to]);
    const spend = r2(items.reduce((s, x) => s + x.spend, 0));
    await db.batch([
      [`INSERT INTO mp_epc_ads_camp (account_id, campaign_id, title, start_date, updated_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(account_id, campaign_id) DO UPDATE SET title = excluded.title, start_date = excluded.start_date, updated_at = excluded.updated_at`,
      [acc.id, campaign.id, campaign.title, start, iso]],
      dup
        ? [`UPDATE mp_epc_ads_upload SET period_from = ?, uploaded_at = ?, by = ?, campaign = ?, items = ?, spend = ? WHERE id = ?`,
          [start, iso, by, JSON.stringify(campaign), JSON.stringify(items), spend, dup.id]]
        : [`INSERT INTO mp_epc_ads_upload (account_id, campaign_id, period_from, period_to, uploaded_at, by, campaign, items, spend) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [acc.id, campaign.id, start, to, iso, by, JSON.stringify(campaign), JSON.stringify(items), spend]],
      // дату старту змінили — у всіх завантаженнях кампанії період рахуємо від нової
      ...((known?.start || '') !== start ? [[`UPDATE mp_epc_ads_upload SET period_from = ? WHERE account_id = ? AND campaign_id = ?`, [start, acc.id, campaign.id]]] : []),
    ]);
    const saved = dup?.id || (await db.get(`SELECT id FROM mp_epc_ads_upload WHERE account_id = ? AND campaign_id = ? AND period_to = ? ORDER BY id DESC LIMIT 1`, [acc.id, campaign.id, to]))?.id;
    await logAudit(db, { user, kind: 'epc-ads', refId: `${acc.id}:${campaign.id}`,
      action: `Реклама Епіцентру${how}: завантажено статистику кампанії «${campaign.title}» станом на ${to} (${start ? `старт ${start}` : 'дата старту ще не вказана'}, товарів ${items.length})` }).catch(() => 0);
    return { ok: true, campaign: campaign.id, upload: saved, start, to, replaced: Boolean(dup), need_start: !start };
  }

  // Завантаження файлу: { account, text, start (обов'язково при першому завантаженні кампанії), to (станом на, типово сьогодні) }.
  // Дата старту з пам'яті має перевагу; змінити її можна, передавши start явно разом із change_start: true.
  app.post('/api/mp/epc-ads/upload', async (c) => {
    const b = await c.req.json().catch(() => ({}));
    const acc = await accFor(c, b.account, 'market.edit');
    const parsed = parseEpcAdsCsv(b.text);
    const today = kyivDay(now());
    const to = DAY_RE.test(String(b.to || '')) ? String(b.to) : today;
    if (to > today) throw fail(400, 'Дата «станом на» не може бути в майбутньому.');
    const known = await campOf(acc, parsed.campaign.id);
    const asked = DAY_RE.test(String(b.start || '')) ? String(b.start) : '';
    const start = known?.start && !b.change_start ? known.start : asked;
    if (!start) throw fail(400, `Вкажіть дату початку реклами кампанії «${parsed.campaign.title || parsed.campaign.id}» — це перше завантаження, далі дата запам'ятається.`);
    if (start > to) throw fail(400, 'Дата початку реклами пізніша за дату «станом на».');
    const user = c.get('user');
    return c.json(await saveUpload(acc, parsed, { start, to, by: user?.name || user?.login || '', user, how: '' }));
  });

  // Дата старту для кампанії, що прийшла з папки на ПК без неї (або змінити дату): { account, start }.
  app.post('/api/mp/epc-ads/:id{[0-9]+}/start', async (c) => {
    const b = await c.req.json().catch(() => ({}));
    const acc = await accFor(c, b.account, 'market.edit');
    const camp = await campOf(acc, c.req.param('id'));
    if (!camp) throw fail(404, 'Кампанію не знайдено.');
    const start = String(b.start || '');
    if (!DAY_RE.test(start)) throw fail(400, 'Вкажіть дату старту реклами.');
    const first = await db.get(`SELECT MIN(period_to) AS d FROM mp_epc_ads_upload WHERE account_id = ? AND campaign_id = ?`, [acc.id, camp.id]);
    if (first?.d && start > first.d) throw fail(400, `Дата старту пізніша за перший файл кампанії (станом на ${first.d}).`);
    await db.batch([
      [`UPDATE mp_epc_ads_camp SET start_date = ?, updated_at = ? WHERE account_id = ? AND campaign_id = ?`, [start, new Date(now()).toISOString(), acc.id, camp.id]],
      [`UPDATE mp_epc_ads_upload SET period_from = ? WHERE account_id = ? AND campaign_id = ?`, [start, acc.id, camp.id]],
    ]);
    await logAudit(db, { user: c.get('user'), kind: 'epc-ads', refId: `${acc.id}:${camp.id}`, action: `Реклама Епіцентру: дата старту кампанії «${camp.title}» — ${start}${camp.start ? ` (було ${camp.start})` : ''}` }).catch(() => 0);
    return c.json({ ok: true, start });
  });

  // ---------- папка на ПК: програма-помічник надсилає файли з ключем epa_… (лише для цього) ----------
  // Ключ — на всі магазини Епіцентру (account_id = 0; старі ключі могли бути прив'язані до одного магазину). Магазин файлу
  // визначаємо самі: за кампанією (уже завантажували) або за кодами товарів у замовленнях магазину.
  async function keyAdmin(c) {
    need(c, 'api');
    const user = c.get('user');
    const shops = await epcShops();
    if (!shops.length) throw fail(400, 'Немає магазинів Епіцентру.');
    if (!shops.every((s) => shopAllowed(user, 'epc', s.id))) throw fail(403, 'Ключ папки працює з усіма магазинами Епіцентру — потрібен доступ до кожного з них.');
    return { user, shops };
  }
  app.get('/api/mp/epc-ads/keys', async (c) => {
    const { shops } = await keyAdmin(c);
    const names = new Map(shops.map((s) => [s.id, s.name]));
    const rows = await db.all(`SELECT prefix, account_id, created_at, by, used_at FROM mp_epc_ads_keys WHERE revoked_at = '' ORDER BY created_at DESC`);
    return c.json({ keys: rows.map((k) => ({ ...k, shop: k.account_id ? names.get(k.account_id) || `магазин ${k.account_id}` : 'усі магазини' })), shops: shops.map((s) => s.name) });
  });
  app.post('/api/mp/epc-ads/keys', async (c) => {
    const { user } = await keyAdmin(c);
    const bytes = crypto.getRandomValues(new Uint8Array(24));
    const key = `epa_${[...bytes].map((x) => x.toString(16).padStart(2, '0')).join('')}`;
    await db.run(`INSERT INTO mp_epc_ads_keys (hash, account_id, prefix, created_at, by, used_at, revoked_at) VALUES (?, 0, ?, ?, ?, '', '')`,
      [await sha256(key), key.slice(0, 10), new Date(now()).toISOString(), user?.name || user?.login || '']);
    await logAudit(db, { user, kind: 'epc-ads', refId: 'key', action: `Реклама Епіцентру: створено ключ для папки на ПК (${key.slice(0, 10)}…)` }).catch(() => 0);
    return c.json({ key, prefix: key.slice(0, 10) });
  });
  app.delete('/api/mp/epc-ads/keys/:prefix', async (c) => {
    await keyAdmin(c);
    const r = await db.run(`UPDATE mp_epc_ads_keys SET revoked_at = ? WHERE prefix = ? AND revoked_at = ''`, [new Date(now()).toISOString(), c.req.param('prefix')]);
    if (!r.changes) throw fail(404, 'Ключ не знайдено.');
    await logAudit(db, { user: c.get('user'), kind: 'epc-ads', refId: 'key', action: `Реклама Епіцентру: відкликано ключ папки на ПК (${c.req.param('prefix')}…)` }).catch(() => 0);
    return c.json({ ok: true });
  });

  // Магазин для файлу: 1) кампанію вже завантажували в одному з магазинів; 2) повні назви товарів файлу є в списку товарів
  // (mp_epc_goods) або замовленнях лише одного магазину (чи в одному щонайменше вдвічі більше). За самим кодом не вгадуємо:
  // той самий код обидва магазини продають під різними назвами. Інакше — error з поясненням.
  async function shopForFile(shops, parsed) {
    const ids = shops.map((s) => s.id);
    const known = await db.all(`SELECT account_id FROM mp_epc_ads_camp WHERE campaign_id = ? AND account_id IN (SELECT value FROM json_each(?))`, [parsed.campaign.id, JSON.stringify(ids)]);
    if (known.length === 1) return { acc: shops.find((s) => s.id === known[0].account_id), how: 'кампанія' };
    if (known.length > 1) return { error: `Кампанія ${parsed.campaign.id} є в кількох магазинах Епіцентру` };
    return shopByGoods(shops, parsed);
  }
  async function shopByGoods(shops, parsed) {
    const ids = JSON.stringify(shops.map((s) => s.id));
    const [rows, lists] = await Promise.all([
      db.all(`SELECT DISTINCT o.account_id AS acc, json_extract(j.value, '$.name') AS name FROM mp_orders o, json_each(o.items) j
        WHERE o.mp = 'epc' AND o.account_id IN (SELECT value FROM json_each(?))`, [ids]),
      db.all(`SELECT account_id AS acc, names FROM mp_epc_goods WHERE account_id IN (SELECT value FROM json_each(?))`, [ids]),
    ]);
    const want = new Set(parsed.items.map((x) => nameKey(x.name)));
    const hits = new Map();
    const add = (acc, name) => {
      const k = nameKey(name);
      if (!want.has(k)) return;
      if (!hits.has(acc)) hits.set(acc, new Set());
      hits.get(acc).add(k);
    };
    for (const r of rows) add(r.acc, r.name);
    for (const l of lists) for (const name of JSON.parse(l.names || '[]')) add(l.acc, name);
    const ranked = [...hits.entries()].map(([acc, set]) => [acc, set.size]).sort((x, y) => y[1] - x[1]);
    if (ranked.length && (ranked.length === 1 || ranked[0][1] >= 2 * ranked[1][1])) return { acc: shops.find((s) => s.id === ranked[0][0]), how: 'товари' };
    return { error: ranked.length ? 'Товари файлу є в кількох магазинах Епіцентру' : 'Товарів файлу немає ні в списках товарів, ні в замовленнях магазинів Епіцентру' };
  }

  // Список товарів магазину: { account, names } — повні назви з файлу .xlsx кабінету (розбирає сторінка). Новий файл замінює попередній.
  app.get('/api/mp/epc-ads/goods', async (c) => {
    const acc = await accFor(c, c.req.query('account'));
    const g = await db.get(`SELECT n, at, by FROM mp_epc_goods WHERE account_id = ?`, [acc.id]);
    return c.json({ n: g?.n || 0, at: g?.at || '', by: g?.by || '' });
  });
  app.post('/api/mp/epc-ads/goods', async (c) => {
    const b = await c.req.json().catch(() => ({}));
    const acc = await accFor(c, b.account, 'market.edit');
    const names = [...new Set((Array.isArray(b.names) ? b.names : []).map((x) => String(x || '').replace(/\s+/g, ' ').trim().slice(0, 400)).filter(Boolean))];
    if (!names.length) throw fail(400, 'У файлі немає назв товарів. Потрібен список товарів магазину з кабінету Епіцентру (.xlsx) з колонкою «Назва товару [ua]».');
    const json = JSON.stringify(names);
    if (names.length > 10000 || new TextEncoder().encode(json).length > 1_800_000) throw fail(400, 'Список завеликий (понад 10 000 товарів або 1,8 МБ назв).');
    const user = c.get('user');
    const by = user?.name || user?.login || '';
    const at = new Date(now()).toISOString();
    await db.run(`INSERT INTO mp_epc_goods (account_id, names, n, at, by) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(account_id) DO UPDATE SET names = excluded.names, n = excluded.n, at = excluded.at, by = excluded.by`, [acc.id, json, names.length, at, by]);
    await logAudit(db, { user, kind: 'epc-ads', refId: `${acc.id}:goods`, action: `Реклама Епіцентру: завантажено список товарів магазину «${acc.name}» (${names.length})` }).catch(() => 0);
    return c.json({ ok: true, n: names.length, at, by });
  });

  // Ключ папки з заголовка Authorization: Bearer epa_… (вхід на сайт не потрібен — виняток у auth/index.js).
  async function dropKey(c) {
    const key = String(c.req.header('authorization') || '').replace(/^Bearer\s+/i, '').trim();
    const k = /^epa_[0-9a-f]{48}$/.test(key) ? await db.get(`SELECT * FROM mp_epc_ads_keys WHERE hash = ? AND revoked_at = ''`, [await sha256(key)]) : null;
    if (!k) throw fail(401, 'Ключ папки недійсний або відкликаний — створіть новий на сторінці «Реклама Епіцентру».');
    return k;
  }
  const dropShops = async (k) => (k.account_id ? [await accOf('epc', k.account_id)] : await epcShops()).filter(Boolean);
  // Назва підпапки магазину на ПК: назва магазину без символів, заборонених у Windows.
  const folderOf = (name) => String(name || '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '-').replace(/[. ]+$/, '').trim().slice(0, 60) || 'Магазин';

  // Магазини для програми на ПК: для кожного — своя підпапка; файл з неї йде саме в цей магазин, без угадування.
  app.get('/api/epc-ads-drop', async (c) => {
    const k = await dropKey(c);
    return c.json({ shops: (await dropShops(k)).map((s) => ({ id: s.id, name: s.name, folder: folderOf(s.name) })) });
  });

  // Файл з папки на ПК: тіло { text, to, account? }. account — магазин підпапки, у яку поклали файл (нова програма);
  // без нього (стара програма, файл у самій папці) магазин визначаємо самі — за кампанією або назвами товарів.
  app.post('/api/epc-ads-drop', async (c) => {
    const k = await dropKey(c);
    const b = await c.req.json().catch(() => ({}));
    const parsed = parseEpcAdsCsv(b.text);
    const shops = await dropShops(k);
    let found;
    if (b.account != null && b.account !== '') {
      const acc = shops.find((s) => String(s.id) === String(b.account));
      if (!acc) throw fail(400, 'Магазину цієї папки немає серед магазинів Епіцентру ключа — запустіть програму ще раз (вона оновить папки магазинів).');
      found = { acc };
    } else found = k.account_id ? { acc: shops[0] } : await shopForFile(shops, parsed);
    if (!found.acc) {
      throw fail(400, `${found.error} — не вдалося визначити, з якого магазину файл кампанії «${parsed.campaign.title || parsed.campaign.id}». Завантажте цей файл один раз вручну на порталі (Маркетплейси → Реклама Епіцентру → оберіть магазин → «Завантажити файл статистики»); далі файли цієї кампанії розпізнаватимуться самі. Або завантажте там же список товарів магазину — кнопка «Товари магазину».`);
    }
    const acc = found.acc;
    const today = kyivDay(now());
    const to = DAY_RE.test(String(b.to || '')) && String(b.to) <= today ? String(b.to) : today;
    const known = await campOf(acc, parsed.campaign.id);
    // кампанія нова для цього магазину, але вже є в іншому (напр., раніше потрапила не туди) — дата старту звідти
    const other = known ? null : await db.get(`SELECT start_date AS start FROM mp_epc_ads_camp WHERE campaign_id = ? AND account_id != ? AND start_date != '' ORDER BY updated_at DESC LIMIT 1`, [parsed.campaign.id, acc.id]);
    const was = known?.start || other?.start || '';
    const start = was && was <= to ? was : '';
    await db.run(`UPDATE mp_epc_ads_keys SET used_at = ? WHERE hash = ?`, [new Date(now()).toISOString(), k.hash]);
    const who = { name: `Папка на ПК (${k.by || 'ключ'})` };
    return c.json({ ...(await saveUpload(acc, parsed, { start, to, by: who.name, user: who, how: ' (папка на ПК)' })), shop: acc.name });
  });

  // Видалити завантаження (помилковий файл). Останнє завантаження кампанії видаляє і саму кампанію зі списку.
  app.delete('/api/mp/epc-ads/upload/:id{[0-9]+}', async (c) => {
    const u = await db.get(`SELECT id, account_id, campaign_id, period_to FROM mp_epc_ads_upload WHERE id = ?`, [Number(c.req.param('id'))]);
    if (!u) throw fail(404, 'Завантаження не знайдено.');
    const acc = await accFor(c, u.account_id, 'market.edit');
    const left = await db.get(`SELECT COUNT(*) AS n FROM mp_epc_ads_upload WHERE account_id = ? AND campaign_id = ? AND id != ?`, [acc.id, u.campaign_id, u.id]);
    await db.batch([
      [`DELETE FROM mp_epc_ads_upload WHERE id = ?`, [u.id]],
      ...(Number(left?.n) ? [] : [[`DELETE FROM mp_epc_ads_camp WHERE account_id = ? AND campaign_id = ?`, [acc.id, u.campaign_id]]]),
    ]);
    await logAudit(db, { user: c.get('user'), kind: 'epc-ads', refId: `${acc.id}:${u.campaign_id}`, action: `Реклама Епіцентру: видалено завантаження станом на ${u.period_to}` }).catch(() => 0);
    return c.json({ ok: true, campaign_left: Boolean(Number(left?.n)) });
  });
}
