// Ціни партнерів для XML-фідів нашого сайту: модуль сайту (ecovent_dealer) раз на кілька хвилин забирає ціни
// партнера й підставляє їх у дилерську ціну фіду. Ціни — ті самі, що в каталозі партнера й у закупівлі:
// маржа бренду, особливі ціни, акції, відстрочка підвищення. Лише читання.
// Вхід — окремим ключем (один на сайт): нічого, крім цін, він не відкриває. Зберігаємо лише відбиток ключа.
import { fail, need, nowIso, kyivDay, putSetting } from '../../core/common.js';
import { logAudit } from '../../core/requisites.js';
import { randomToken } from '../../core/auth.js';
import { PM_COLS, PM_JOIN, withGrace } from './orders.js';

const PREFIX = 'ecf_';
const HASH = 'b2b_feedprice_hash'; // відбиток ключа
const INFO = 'b2b_feedprice_info'; // { prefix, by, at }
const USED = 'b2b_feedprice_used'; // коли сайт востаннє забирав ціни
const sha256 = async (s) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('');

export function mountB2bFeedPrices(app, { db, partnerPrice }) {
  const val = async (key) => (await db.get(`SELECT value FROM settings WHERE key = ?`, [key]))?.value || '';

  app.get('/api/b2b/feed-prices/key', async (c) => {
    need(c, 'b2b.admin');
    let info = {};
    try { info = JSON.parse(await val(INFO)) || {}; } catch { /* ключа ще немає */ }
    return c.json({ exists: Boolean(await val(HASH)), prefix: info.prefix || '', by: info.by || '', at: info.at || '', used_at: await val(USED) });
  });
  // Новий ключ (старий одразу перестає діяти). Повністю показується лише один раз.
  app.post('/api/b2b/feed-prices/key', async (c) => {
    need(c, 'b2b.admin');
    const key = `${PREFIX}${randomToken(24)}`;
    const u = c.get('user');
    await putSetting(db, HASH, await sha256(key));
    await putSetting(db, INFO, JSON.stringify({ prefix: key.slice(0, 8), by: u?.name || u?.login || '', at: nowIso() }));
    await logAudit(db, { user: u, kind: 'b2b', refId: 0, action: 'створено ключ цін для фідів сайту' }).catch(() => 0);
    return c.json({ key });
  });

  app.get('/api/public/b2b-prices/:partner{[0-9]+}', async (c) => {
    const key = (c.req.header('authorization') || '').match(/^Bearer\s+(\S+)$/i)?.[1] || '';
    const hash = await val(HASH);
    if (!key.startsWith(PREFIX) || !hash || await sha256(key) !== hash) throw fail(401, 'Невірний ключ цін для фідів.');
    const p = await db.get(`SELECT * FROM b2b_partners WHERE id = ? AND active = 1 AND COALESCE(deleted_at, '') = ''`, [Number(c.req.param('partner'))]);
    if (!p) throw fail(404, 'Партнера не знайдено.');
    const rows = await withGrace(db, p, await db.all(`SELECT c.product_id, c.name, c.article, c.rrp, c.brand_id, ${PM_COLS}
      FROM b2b_margins m JOIN b2b_catalog c ON c.brand_id = m.brand_id ${PM_JOIN}
      WHERE m.partner_id = ? AND c.hidden = 0 AND c.rrp > 0 ORDER BY c.product_id`, [kyivDay(), p.id]));
    const used = await val(USED);
    if (!used || Date.now() - Date.parse(used) > 300000) await putSetting(db, USED, nowIso());
    return c.json({
      partner: p.id,
      products: rows.map((r) => ({
        id: r.product_id, name: r.name, article: r.article || '',
        code: r.name.match(/\[(\d{5})\]\s*$/)?.[1] || '', // останні 5 цифр штрихкоду — за ними сайт знаходить товар
        price: partnerPrice(r.rrp, r.margin),
      })),
    }, 200, { 'Cache-Control': 'no-store' });
  });
}
