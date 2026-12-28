// Наявність товарів на нашому сайті ecovent-expert.com.ua: раз на годину читаємо фід сайту (UniXML, код portal —
// JSON з усіма товарами, формується на льоту) і показуємо партнерам посилання на товар і позначку «є / немає в наявності».
// Кількість не показуємо. Товар, якого немає на сайті в наявності, замовити можна — термін уточнює менеджер.
// У базу пишемо лише зміни (D1): b2b_site_products — товари сайту, b2b_catalog.site_id — пара товару LP-CRM
// (NULL — ще не знайдено, 0 — «на сайті немає», інакше — ID товару на сайті).
import { fail, need, nowIso, putSetting, MASK } from '../../core/common.js';
import { logAudit } from '../../core/requisites.js';
import { SITE_PAIRS } from './sitepairs.js';

const SITE_HOST = 'ecovent-expert.com.ua';
const DEF_URL = `https://${SITE_HOST}/index.php?route=extension/feed/unixml/portal`;
const EVERY = 60 * 60000; // успішно — раз на годину
const RETRY = 15 * 60000; // після помилки — раз на 15 хв
const STALE_H = 6; // годин без оновлення — позначки ховаються, нам — сповіщення
const K = { url: 'b2b_site_url', key: 'b2b_site_key', show: 'b2b_site_show', ok: 'b2b_site_ok_at', run: 'b2b_site_run' };
const J = JSON.stringify;

// Для запитів із b2b_catalog c: посилання і наявність (NULL — невідомо: немає пари, товар вимкнено, дані застаріли).
// Партнеру наявність можна вимкнути в налаштуваннях; посилання лишаються.
export const SITE_JOIN = 'LEFT JOIN b2b_site_products sp ON sp.id = c.site_id AND sp.enabled = 1 AND sp.gone = 0';
const FRESH = `(SELECT value FROM settings WHERE key = '${K.ok}') > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${STALE_H} hours')`;
export const siteCols = (partner) => `COALESCE(sp.url, '') AS site_url, CASE WHEN ${FRESH}${partner
  ? ` AND COALESCE((SELECT value FROM settings WHERE key = '${K.show}'), '1') != '0'` : ''} THEN sp.in_stock END AS site_stock`;

// Наявність на момент оформлення закупівлі: {"<ID товару>": 1 | 0} — лише товари, про які щось відомо.
export const siteSnapshot = (orderId) => [`UPDATE b2b_orders SET site_stock = COALESCE((SELECT json_group_object(CAST(product_id AS TEXT), site_stock) FROM (
    SELECT DISTINCT i.product_id, ${siteCols(false)} FROM b2b_order_items i JOIN b2b_catalog c ON c.product_id = i.product_id ${SITE_JOIN} WHERE i.order_id = ?
  ) WHERE site_stock IS NOT NULL), '{}') WHERE id = ?`, [orderId, orderId]];

// Автопошук пари: код [12345] у назві ↔ початок моделі або кінець штрихкоду на сайті; артикул ↔ модель чи SKU.
// Лише однозначний збіг; серед кількох — той, що ввімкнено на сайті. Товар, уже зайнятий іншою парою, не беремо.
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9а-яіїєґ+]/g, '');
export function autoPair(item, site, taken = new Set()) {
  const one = (list) => {
    const on = list.filter((p) => p.enabled);
    const r = on.length ? on : list;
    return r.length === 1 && !taken.has(r[0].id) ? r[0].id : null;
  };
  const code = String(item.name || '').match(/\[(\d{5})\]/)?.[1];
  if (code) {
    const list = site.filter((p) => new RegExp(`^\\s*${code}(\\s|$)`).test(p.model) || (/^\d{12,14}$/.test(p.ean) && p.ean.endsWith(code)));
    if (list.length) return one(list);
  }
  const art = norm(item.article);
  if (art.length < 4) return null;
  return one(site.filter((p) => norm(p.model) === art || norm(p.sku) === art || norm(String(p.model).replace(/^\s*\d{5}\s+/, '')) === art));
}

export function mountB2bSiteStock(app, { db, fetchFn, services, onCron }) {
  const settings = async () => Object.fromEntries((await db.all(`SELECT key, value FROM settings WHERE key IN (SELECT value FROM json_each(?))`, [J(Object.values(K))])).map((r) => [r.key, r.value]));
  const parse = (s) => { try { return JSON.parse(s) || {}; } catch { return {}; } };
  const isStale = (okAt) => !okAt || Date.now() - Date.parse(okAt) > STALE_H * 3600000;

  async function readFeed(s) {
    const u = new URL(s[K.url] || DEF_URL);
    u.searchParams.set('key', s[K.key]);
    let r;
    // У тексті помилок адреси немає: в ній ключ.
    try { r = await fetchFn(u.toString(), { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(25000) }); }
    catch (e) { if (e.pending) throw e; throw fail(502, 'Сайт не відповідає — спробуємо ще раз пізніше.'); }
    const text = await r.text();
    if (!r.ok) throw fail(502, `Сайт відповів помилкою ${r.status}.`);
    let d;
    try { d = JSON.parse(text); } catch {
      throw fail(502, /выключена|вимкнен/i.test(text) ? 'Фід на сайті вимкнено: увімкніть «Статус» у налаштуваннях фіду portal (UniXML).' : 'Сайт не віддав дані: перевірте ключ фіду і чи ввімкнено фід portal в UniXML.');
    }
    const list = (Array.isArray(d?.products) ? d.products : []).filter((p) => Number(p?.id) > 0).map((p) => ({
      id: Number(p.id), name: String(p.name || '').slice(0, 300), model: String(p.model || '').slice(0, 120), sku: String(p.sku || '').slice(0, 80), ean: String(p.ean || '').slice(0, 40),
      url: /^https?:\/\//.test(p.url || '') ? String(p.url).slice(0, 600) : '', enabled: p.on ? 1 : 0, in_stock: p.in_stock ? 1 : 0,
    }));
    if (!list.length) throw fail(502, 'Фід сайту порожній — попередні дані збережено.');
    return list;
  }

  const FIELDS = ['name', 'model', 'sku', 'ean', 'url', 'enabled', 'in_stock'];
  async function sync(s) {
    const list = await readFeed(s);
    const [old, free, busy] = await Promise.all([
      db.all(`SELECT id, ${FIELDS.join(', ')}, gone FROM b2b_site_products`),
      db.all(`SELECT product_id, name, article FROM b2b_catalog WHERE site_id IS NULL`),
      db.all(`SELECT site_id FROM b2b_catalog WHERE site_id > 0`),
    ]);
    const was = new Map(old.map((r) => [r.id, r]));
    const now = new Set(list.map((p) => p.id));
    const live = old.filter((r) => !r.gone).length;
    // Обірваний фід не має «зняти» пів каталогу.
    if (live > 20 && list.length < live / 2) throw fail(502, `У фіді сайту лише ${list.length} товарів замість ${live} — схоже на збій, попередні дані збережено.`);
    const changed = list.filter((p) => { const o = was.get(p.id); return !o || o.gone || FIELDS.some((f) => o[f] !== p[f]); });
    const gone = old.filter((r) => !r.gone && !now.has(r.id)).map((r) => r.id);
    const taken = new Set(busy.map((r) => r.site_id));
    const pairs = [];
    const take = (pid, id) => { taken.add(id); pairs.push([pid, id]); };
    const rest = free.filter((f) => { const id = SITE_PAIRS[f.product_id]; if (!id || !now.has(id) || taken.has(id)) return true; take(f.product_id, id); return false; });
    for (const f of rest) { const id = autoPair(f, list, taken); if (id) take(f.product_id, id); }
    const at = nowIso();
    const st = [];
    if (changed.length) st.push([`INSERT INTO b2b_site_products (id, ${FIELDS.join(', ')}, gone, updated_at)
      SELECT json_extract(value, '$.id'), ${FIELDS.map((f) => `json_extract(value, '$.${f}')`).join(', ')}, 0, ? FROM json_each(?) WHERE true
      ON CONFLICT(id) DO UPDATE SET ${FIELDS.map((f) => `${f} = excluded.${f}`).join(', ')}, gone = 0, updated_at = excluded.updated_at`, [at, J(changed)]]);
    if (gone.length) st.push([`UPDATE b2b_site_products SET gone = 1, updated_at = ? WHERE id IN (SELECT value FROM json_each(?))`, [at, J(gone)]]);
    if (pairs.length) st.push([`UPDATE b2b_catalog SET site_id = (SELECT json_extract(value, '$[1]') FROM json_each(?) WHERE json_extract(value, '$[0]') = b2b_catalog.product_id)
      WHERE site_id IS NULL AND product_id IN (SELECT json_extract(value, '$[0]') FROM json_each(?))`, [J(pairs), J(pairs)]]);
    if (st.length) await db.batch(st);
    return { count: list.length, changed: changed.length, gone: gone.length, paired: pairs.length };
  }

  async function run(s) {
    const prev = parse(s[K.run]);
    const at = nowIso();
    try {
      const r = await sync(s);
      await putSetting(db, K.ok, at);
      await putSetting(db, K.run, J({ at, ok: true, ...r }));
      if (prev.warned) await services.notify?.sendText({ admins: true, section: 'b2b' }, '✅ Наявність із сайту знову оновлюється.').catch(() => 0);
      return r;
    } catch (e) {
      if (e.pending) throw e;
      const error = e.status ? e.message : 'Не вдалося оновити наявність із сайту.';
      const warn = !prev.warned && s[K.ok] && isStale(s[K.ok]);
      await putSetting(db, K.run, J({ at, ok: false, error, warned: Boolean(prev.warned || warn) }));
      if (warn) await services.notify?.sendText({ admins: true, section: 'b2b' }, `⚠️ Наявність із сайту не оновлюється понад ${STALE_H} год: ${error}\nПозначки наявності партнерам тимчасово приховано.`).catch(() => 0);
      throw e.status ? e : fail(502, error);
    }
  }

  onCron('b2b-site', 'B2B: наявність товарів із сайту ecovent-expert (раз на годину)', async () => {
    const s = await settings();
    if (!s[K.key]) return { skipped: 'ключ фіду сайту не вказано' };
    const last = parse(s[K.run]);
    if (last.at && Date.now() - Date.parse(last.at) < (last.ok ? EVERY : RETRY) - 60000) return { skipped: 'ще не час' };
    return run(s);
  });

  const OPEN = `c.hidden = 0 AND c.rrp > 0 AND c.brand_id IN (SELECT m.brand_id FROM b2b_margins m JOIN b2b_partners p ON p.id = m.partner_id WHERE p.active = 1 AND COALESCE(p.deleted_at, '') = '')`;
  app.get('/api/b2b/site-stock', async (c) => {
    need(c, 'b2b.admin');
    const [s, n, unpaired] = await Promise.all([
      settings(),
      db.get(`SELECT COUNT(CASE WHEN sp.id IS NOT NULL THEN 1 END) AS paired, COUNT(CASE WHEN sp.in_stock = 0 AND ${OPEN} THEN 1 END) AS out_open FROM b2b_catalog c ${SITE_JOIN}`),
      // без пари, а також із парою, яку на сайті вимкнено чи видалено
      db.all(`SELECT c.product_id, c.name, c.article, c.site_id, x.name AS site_name FROM b2b_catalog c ${SITE_JOIN} LEFT JOIN b2b_site_products x ON x.id = c.site_id
        WHERE ${OPEN} AND sp.id IS NULL AND COALESCE(c.site_id, -1) != 0 ORDER BY c.name LIMIT 200`),
    ]);
    const last = parse(s[K.run]);
    return c.json({ url: s[K.url] || DEF_URL, key: s[K.key] ? MASK : '', show: s[K.show] !== '0', ok_at: s[K.ok] || '', error: last.ok === false ? last.error || '' : '', stale: isStale(s[K.ok]), stale_h: STALE_H,
      paired: n?.paired || 0, out_open: n?.out_open || 0, unpaired: s[K.ok] ? unpaired : [] });
  });

  app.put('/api/b2b/site-stock/settings', async (c) => {
    need(c, 'b2b.admin');
    const b = await c.req.json();
    const s = await settings();
    if (b.url !== undefined) {
      let u;
      try { u = new URL(String(b.url).trim() || DEF_URL); } catch { throw fail(400, 'Адреса фіду — повне посилання, що починається з https://'); }
      if (u.protocol !== 'https:' || u.port || u.username || (u.hostname !== SITE_HOST && u.hostname !== `www.${SITE_HOST}`)) throw fail(400, `Адреса фіду має бути на сайті ${SITE_HOST}.`);
      const inUrl = u.searchParams.get('key'); // скопіювали посилання разом із ключем
      u.searchParams.delete('key');
      if (inUrl && (!b.key || b.key === MASK)) b.key = inUrl;
      if (u.toString() !== (s[K.url] || DEF_URL)) await putSetting(db, K.url, u.toString());
    }
    const key = String(b.key ?? '').trim();
    if (key && key !== MASK) {
      if (key.length < 16) throw fail(400, 'Ключ закороткий — від 16 символів. Він має збігатися з полем «Ключ захисту від запуску» у фіді на сайті.');
      await putSetting(db, K.key, key);
    }
    if (b.show !== undefined) await putSetting(db, K.show, b.show ? '1' : '0');
    await logAudit(db, { user: c.get('user'), kind: 'b2b', refId: 0, action: 'змінено налаштування «Наявність із сайту»', changes: [] }).catch(() => 0);
    return c.json({ ok: true });
  });

  app.post('/api/b2b/site-stock/sync', async (c) => {
    need(c, 'b2b.admin');
    const s = await settings();
    if (!s[K.key]) throw fail(400, 'Спершу вкажіть і збережіть ключ фіду.');
    return c.json(await run(s));
  });

  // Товари сайту для вибору пари.
  app.get('/api/b2b/site-stock/products', async (c) => {
    need(c, 'b2b.admin');
    const words = norm2(c.req.query('q')).slice(0, 6);
    const rows = await db.all(`SELECT id, name, model, enabled, in_stock FROM b2b_site_products WHERE gone = 0 ORDER BY enabled DESC, name`);
    return c.json({ rows: rows.filter((r) => { const t = `${r.id} ${r.name} ${r.model}`.toLowerCase(); return words.every((w) => t.includes(w)); }).slice(0, 40) });
  });
  // Пара товару: ID на сайті; 0 — «на сайті немає»; null — шукати автоматично.
  app.put('/api/b2b/site-stock/pair/:pid{[0-9]+}', async (c) => {
    need(c, 'b2b.admin');
    const pid = Number(c.req.param('pid'));
    const { site_id: raw } = await c.req.json();
    const id = raw === null || raw === undefined ? null : Number(raw);
    if (id !== null && (!Number.isInteger(id) || id < 0)) throw fail(400, 'Оберіть товар зі списку.');
    const cur = await db.get(`SELECT name FROM b2b_catalog WHERE product_id = ?`, [pid]);
    if (!cur) throw fail(404, 'Товару немає в каталозі.');
    const site = id ? await db.get(`SELECT name FROM b2b_site_products WHERE id = ? AND gone = 0`, [id]) : null;
    if (id && !site) throw fail(404, 'Такого товару на сайті вже немає — оновіть список.');
    await db.run(`UPDATE b2b_catalog SET site_id = ? WHERE product_id = ?`, [id, pid]);
    await logAudit(db, { user: c.get('user'), kind: 'b2b', refId: 0, action: `товар на сайті для «${cur.name}»: ${site ? site.name : id === 0 ? 'на сайті немає' : 'шукати автоматично'}`, changes: [] }).catch(() => 0);
    return c.json({ ok: true });
  });
}
const norm2 = (q) => String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
