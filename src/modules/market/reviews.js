// Відгуки Розетки: нагадування покупцям (журнал: хто, коли, куди, за яким шаблоном), шаблони повідомлень, статистика
// по менеджерах і завантаження успішних замовлень з файлу Excel кабінету Розетки (старі замовлення, яких уже немає в API).
// Номер замовлення Розетки єдиний для всіх магазинів, тому відгук шукаємо за номером замовлення, а не за магазином:
// після перенесення товарів відгуки на замовлення старого акаунта приходять у новий.
import { fail, need, nowIso } from '../../core/common.js';
import { accessOf } from '../../core/auth.js';

// Адреса картки товару Розетки → сторінка його відгуків (там кнопка «Написати відгук»). Не Розетка — порожньо.
export const reviewUrl = (url) => {
  const u = String(url || '').trim().split(/[?#]/)[0];
  if (!/^https:\/\/(?:[a-z0-9-]+\.)*rozetka\.com\.ua\//i.test(u)) return '';
  return `${u.replace(/\/comments\/?$/, '').replace(/\/?$/, '/')}comments/`;
};
export const RV_VIA = { viber: 'Viber', telegram: 'Telegram', phone: 'дзвінок', copy: 'скопійовано текст', chat: 'чат Розетки', manual: 'іншим способом' };
const J = JSON.stringify;
const RZ_SHOPS = `SELECT account_id FROM mp_sync WHERE mp = 'rozetka'`;

// Кому зараховано відгук: останнє нагадування до появи відгуку (asks — за зростанням часу). Відгук раніше за нагадування — нікому.
export const creditOf = (asks, reviewAt) => asks.filter((a) => a.at <= reviewAt).at(-1) || null;

// Кількість і найнижча оцінка відгуків замовлення — за відгуками всіх магазинів (той самий відгук у двох магазинах рахуємо раз).
const sub = (what) => `(SELECT ${what} FROM mp_reviews r WHERE r.mp = 'rozetka' AND r.order_id = mp_orders.id)`;
const N_SQL = sub('COUNT(DISTINCT r.id)');
const MARK_SQL = `COALESCE(${sub('MIN(NULLIF(r.mark, 0))')}, 0)`;
const DIFF_SQL = `(review_n IS NOT ${N_SQL} OR review_mark IS NOT ${MARK_SQL})`;
// Запит для db.batch: оновити позначку «є відгук» у замовленнях із цими номерами в усіх магазинах Розетки.
export const markReviewsSql = (accountId, orderIds) => [
  `UPDATE mp_orders SET review_n = ${N_SQL}, review_mark = ${MARK_SQL}
    WHERE mp = 'rozetka' AND account_id IN (${RZ_SHOPS} UNION SELECT CAST(? AS INTEGER)) AND id IN (SELECT value FROM json_each(?)) AND ${DIFF_SQL}`,
  [accountId, J([...new Set(orderIds.map(String))])]];
// Разова повна звірка всіх замовлень з усіма відгуками.
export const markAllReviewsSql = () => [
  `UPDATE mp_orders SET review_n = ${N_SQL}, review_mark = ${MARK_SQL}
    WHERE mp = 'rozetka' AND (review_n > 0 OR id IN (SELECT order_id FROM mp_reviews WHERE mp = 'rozetka')) AND ${DIFF_SQL}`, []];

export function mountMarketReviews(app, { db, done, kyivDT, rzOrderOf, accOf, rvSettings, saveRows, keepDefault, spend }) {
  const today = () => kyivDT(Date.now()).slice(0, 10);
  const addDays = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86400e3).toISOString().slice(0, 10);
  const who = (u) => String(u?.name || u?.login || '').slice(0, 80);

  // ---------- журнал нагадувань ----------
  const asksOf = (ids) => (ids.length ? db.all(
    `SELECT id, account_id, order_id, at, by_id, by_name, via, tpl, person FROM mp_review_asks WHERE order_id IN (SELECT value FROM json_each(?)) ORDER BY at, id`, [J(ids)]) : []);
  // Останнє нагадування — у самому замовленні (фільтри «можна нагадати», «нагадали, чекаємо»). asked_at — UTC, як і раніше.
  const setLast = async (o, last) => {
    const v = last ? { asked_at: last.iso || new Date(`${last.at.replace(' ', 'T')}Z`).toISOString(), asked_by: last.by_name, asked_via: last.via } : { asked_at: '', asked_by: '', asked_via: '' };
    await db.run(`UPDATE mp_orders SET asked_at = ?, asked_by = ?, asked_via = ? WHERE mp = 'rozetka' AND account_id = ? AND id = ?`, [v.asked_at, v.asked_by, v.asked_via, o.account_id, o.id]);
    return v;
  };
  async function markAsked(o, user, via, { tpl = '', person = '' } = {}) {
    const at = kyivDT(Date.now());
    // подвійне натискання тієї самої кнопки — одне нагадування
    const same = await db.get(`SELECT id FROM mp_review_asks WHERE order_id = ? AND account_id = ? AND by_id = ? AND via = ? AND person = ? AND at >= ? ORDER BY id DESC LIMIT 1`,
      [o.id, o.account_id, Number(user?.id) || 0, via, person, kyivDT(Date.now() - 120e3)]);
    const id = same?.id || (await db.run(`INSERT INTO mp_review_asks (account_id, order_id, at, by_id, by_name, via, tpl, person) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [o.account_id, o.id, at, Number(user?.id) || 0, who(user), via, String(tpl).slice(0, 60), person])).lastId;
    const v = await setLast(o, { at, iso: nowIso(), by_name: who(user), via });
    return { ...v, ask_id: id, repeat: Boolean(same) };
  }
  app.post('/api/mp/review/ask', async (c) => {
    need(c, 'market.edit');
    const b = await c.req.json().catch(() => ({}));
    const o = await rzOrderOf(b, c);
    const u = c.get('user');
    if (b.undo) {
      const list = (await asksOf([o.id])).filter((a) => a.account_id === o.account_id);
      const a = b.ask ? list.find((x) => x.id === Number(b.ask)) : list.at(-1);
      if (b.ask && !a) throw fail(404, 'Це нагадування вже знято.');
      // чужу роботу зі статистики прибирає лише адміністратор
      if (a && a.by_id !== Number(u?.id) && !u?.perms?.includes?.('api') && !['owner', 'admin'].includes(u?.role)) throw fail(403, `Нагадування зробив(ла) ${a.by_name || 'інший менеджер'} — зняти його може лише ця людина або адміністратор.`);
      if (a) await db.run(`DELETE FROM mp_review_asks WHERE id = ?`, [a.id]);
      await done(c, o, 'review', 'знято позначку «нагадано про відгук»');
      return c.json(await setLast(o, list.filter((x) => x !== a).at(-1)));
    }
    if (!RV_VIA[b.via] || b.via === 'chat') throw fail(400, 'Невідомий спосіб.');
    const r = await markAsked(o, u, b.via, { tpl: b.tpl || '', person: b.person === 'recipient' ? 'recipient' : '' });
    if (!r.repeat) await done(c, o, 'review', `нагадано про відгук: ${RV_VIA[b.via]}`);
    return c.json(r);
  });

  // ---------- шаблони повідомлень (спільні для всіх менеджерів; змінювати може кожен) ----------
  const templates = async () => {
    const get = () => db.all(`SELECT id, name, text, main, updated_at, updated_by FROM mp_review_tpl ORDER BY main DESC, id`);
    const list = await get();
    if (list.length) return list;
    // перше відкриття: наявний «Текст нагадування» стає основним шаблоном
    await db.run(`INSERT INTO mp_review_tpl (name, text, main, updated_at, updated_by) SELECT 'Після отримання', ?, 1, ?, '' WHERE NOT EXISTS (SELECT 1 FROM mp_review_tpl)`, [(await rvSettings()).tpl, nowIso()]);
    return get();
  };
  const tplBody = (b) => {
    const name = String(b.name || '').trim();
    const text = String(b.text || '').trim();
    if (!name || name.length > 60) throw fail(400, 'Назва шаблону — від 1 до 60 символів.');
    if (!text || text.length > 1000) throw fail(400, 'Текст шаблону — від 1 до 1000 символів.');
    return { name, text };
  };
  const setMain = (id) => db.batch([[`UPDATE mp_review_tpl SET main = CASE WHEN id = ? THEN 1 ELSE 0 END WHERE EXISTS (SELECT 1 FROM mp_review_tpl WHERE id = ?)`, [id, id]]]);
  app.get('/api/mp/review/templates', async (c) => { need(c, 'market.view'); return c.json(await templates()); });
  // Вставка {посилання на відгук}: сторінка відгуків товару на Розетці = адреса картки з довідника товарів (mp_items) + «comments/».
  // goods — ID товарів Розетки (до 20); адреса картки однакова в усіх магазинах, тож беремо будь-яку відому.
  app.get('/api/mp/review/links', async (c) => {
    need(c, 'market.view');
    const goods = [...new Set(String(c.req.query('goods') || '').split(',').map((x) => x.trim()).filter((x) => /^\d{1,15}$/.test(x)))].slice(0, 20);
    const rows = goods.length ? await db.all(`SELECT item_id, MAX(url) AS url FROM mp_items WHERE mp = 'rozetka' AND item_id IN (SELECT value FROM json_each(?)) AND url != '' GROUP BY item_id`, [J(goods)]) : [];
    const values = {};
    for (const r of rows) values[r.item_id] = reviewUrl(r.url);
    return c.json({ values });
  });
  app.post('/api/mp/review/templates', async (c) => {
    need(c, 'market.edit');
    const b = await c.req.json().catch(() => ({}));
    const t = tplBody(b);
    if ((await templates()).length >= 50) throw fail(400, 'Шаблонів уже 50 — видаліть непотрібні.');
    const { lastId } = await db.run(`INSERT INTO mp_review_tpl (name, text, main, updated_at, updated_by) VALUES (?, ?, 0, ?, ?)`, [t.name, t.text, nowIso(), who(c.get('user'))]);
    if (b.main) await setMain(lastId);
    return c.json({ id: lastId, list: await templates() });
  });
  app.put('/api/mp/review/templates/:id', async (c) => {
    need(c, 'market.edit');
    const id = Number(c.req.param('id')) || 0;
    const b = await c.req.json().catch(() => ({}));
    const t = tplBody(b);
    const r = await db.run(`UPDATE mp_review_tpl SET name = ?, text = ?, updated_at = ?, updated_by = ? WHERE id = ?`, [t.name, t.text, nowIso(), who(c.get('user')), id]);
    if (!r.changes) throw fail(404, 'Шаблон уже видалено.');
    if (b.main) await setMain(id);
    return c.json({ id, list: await templates() });
  });
  app.delete('/api/mp/review/templates/:id', async (c) => {
    need(c, 'market.edit');
    const id = Number(c.req.param('id')) || 0;
    const list = await templates();
    const t = list.find((x) => x.id === id);
    if (!t) throw fail(404, 'Шаблон уже видалено.');
    if (list.length < 2) throw fail(400, 'Має лишитися хоча б один шаблон.');
    await db.run(`DELETE FROM mp_review_tpl WHERE id = ?`, [id]);
    if (t.main) await setMain(list.find((x) => x.id !== id).id);
    return c.json({ list: await templates() });
  });

  // ---------- статистика за період ----------
  app.get('/api/mp/review/stats', async (c) => {
    need(c, 'market.view');
    const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !Number.isNaN(Date.parse(s));
    const from = isDay(c.req.query('from')) ? c.req.query('from') : addDays(today(), -29);
    const to = isDay(c.req.query('to')) ? c.req.query('to') : today();
    if (from > to) throw fail(400, 'Початок періоду — пізніше за кінець.');
    const end = addDays(to, 1);
    const acc = Number(c.req.query('account')) || 0;
    const mgr = String(c.req.query('who') || '');
    const own = accessOf(c.get('user'))?.shops;
    const allowed = own ? new Set(own.filter((x) => x.startsWith('rozetka:')).map((x) => Number(x.split(':')[1]))) : null;
    const shopOk = (id) => (!allowed || allowed.has(id)) && (!acc || acc === id);
    const [asked, revsAll] = await Promise.all([
      db.all(`SELECT id, account_id, order_id, at, by_name, via FROM mp_review_asks WHERE at >= ? AND at < ? ORDER BY at, id`, [from, end]),
      db.all(`SELECT r.id, MIN(r.account_id) AS account_id, r.order_id, r.goods, r.mark, r.name, r.created_at, MIN(o.account_id) AS order_acc, MAX(o.customer) AS customer
        FROM mp_reviews r LEFT JOIN mp_orders o ON o.mp = 'rozetka' AND o.account_id IN (${RZ_SHOPS}) AND o.id = r.order_id
        WHERE r.mp = 'rozetka' AND r.created_at >= ? AND r.created_at < ? GROUP BY r.id ORDER BY r.created_at DESC`, [from, end]),
    ]);
    const asks = asked.filter((a) => shopOk(a.account_id));
    const revs = revsAll.map((r) => ({ ...r, shop: r.order_acc ?? r.account_id })).filter((r) => shopOk(r.shop));
    const askedIds = [...new Set(asks.map((a) => a.order_id))];
    const [history, answers] = await Promise.all([
      asksOf([...new Set([...askedIds, ...revs.map((r) => r.order_id)])]),
      askedIds.length ? db.all(`SELECT DISTINCT id, order_id, created_at FROM mp_reviews WHERE mp = 'rozetka' AND order_id IN (SELECT value FROM json_each(?))`, [J(askedIds)]) : [],
    ]);
    const byOrder = new Map();
    for (const a of history) byOrder.set(a.order_id, [...(byOrder.get(a.order_id) || []), a]);
    const credit = (r) => creditOf(byOrder.get(r.order_id) || [], r.created_at);
    // нагадування, після яких прийшов відгук (коли завгодно, не лише в цьому періоді)
    const won = new Set(answers.map((r) => credit(r)?.id).filter(Boolean));
    for (const r of revs) r.ask = credit(r);
    const names = [...new Set([...asks.map((a) => a.by_name), ...revs.filter((r) => r.ask).map((r) => r.ask.by_name)])].sort((a, b) => a.localeCompare(b, 'uk'));
    const uniq = (list) => new Set(list.map((a) => a.order_id)).size;
    const managers = names.filter((n) => !mgr || n === mgr).map((n) => {
      const mine = asks.filter((a) => a.by_name === n);
      const got = revs.filter((r) => r.ask?.by_name === n);
      const marks = got.filter((r) => r.mark > 0);
      return {
        who: n, clients: uniq(mine), via: Object.fromEntries(Object.keys(RV_VIA).map((k) => [k, uniq(mine.filter((a) => a.via === k))])),
        answered: uniq(mine.filter((a) => won.has(a.id))), reviews: got.length,
        avg: marks.length ? Math.round((marks.reduce((s, r) => s + r.mark, 0) / marks.length) * 10) / 10 : null,
      };
    }).sort((a, b) => b.reviews - a.reviews || b.clients - a.clients);
    const shown = mgr ? revs.filter((r) => r.ask?.by_name === mgr) : revs;
    const after = shown.filter((r) => r.ask).length;
    return c.json({
      from, to, names, managers,
      total: { clients: uniq(mgr ? asks.filter((a) => a.by_name === mgr) : asks), reviews: shown.length, after, self: shown.length - after },
      rows: shown.slice(0, 500).map((r) => ({ id: r.id, at: r.created_at, order_id: r.order_id, account_id: r.shop, known: r.order_acc != null, goods: r.goods, mark: r.mark, customer: r.customer || r.name || '',
        ask: r.ask ? { who: r.ask.by_name, at: r.ask.at, via: r.ask.via, tpl: r.ask.tpl } : null })),
    });
  });

  // ---------- успішні замовлення з файлу Excel кабінету Розетки ----------
  // Додаємо лише відсутні. Наявне замовлення не перезаписуємо (у базі — повніші дані з API); якщо воно ще «в роботі», а у файлі виконане — оновлюємо статус.
  const DONE_RE = /^(замовлення )?виконано|^отримано частково/i;
  app.post('/api/mp/orders/import', async (c) => {
    need(c, 'api');
    const b = await c.req.json().catch(() => ({}));
    const acc = await accOf('rozetka', b.account);
    const list = Array.isArray(b.rows) ? b.rows : [];
    if (!list.length || list.length > 200) throw fail(400, 'За один раз — від 1 до 200 замовлень.');
    const str = (v, n) => String(v ?? '').trim().slice(0, n);
    const num = (v) => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : 0; };
    let skipped = 0;
    const rows = new Map();
    for (const r of list) {
      const id = str(r.id, 20);
      const at = str(r.created_at, 19);
      if (!/^\d{5,15}$/.test(id) || !/^20\d{2}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(at) || !DONE_RE.test(str(r.status_name, 80))) { skipped++; continue; }
      const phone = str(r.phone, 20).replace(/\D/g, '');
      const items = (Array.isArray(r.items) ? r.items : []).slice(0, 100).map((x) => {
        const price = num(x.price);
        const paid = num(x.paid);
        return { id: str(x.id, 20), name: str(x.name, 300), qty: num(x.qty) || 1, price, ...(paid && paid !== price ? { paid } : {}),
          ...(str(x.article, 120) ? { article: str(x.article, 120) } : {}), ...(str(x.offer, 60) ? { offer: str(x.offer, 60) } : {}) };
      });
      rows.set(id, { id, number: id, created_at: at, changed_at: at, status: '6', status_name: str(r.status_name, 80), status_group: 2, customer: str(r.customer, 200), phone, total: num(r.total),
        delivery: str(r.delivery, 80), ttn: str(r.ttn, 40), items, pay_type: str(r.pay_type, 120), pay_known: 1, address: str(r.address, 300), comment: str(r.comment, 1000) });
    }
    const have = new Map((await db.all(`SELECT id, status_group FROM mp_orders WHERE mp = 'rozetka' AND account_id = ? AND id IN (SELECT value FROM json_each(?))`, [acc.id, J([...rows.keys()])])).map((x) => [x.id, x]));
    const fresh = [...rows.values()].filter((r) => !have.has(r.id));
    const upd = [...rows.values()].filter((r) => have.get(r.id)?.status_group === 1);
    if (rows.size) {
      // спершу межа зберігання: щоб годинна чистка не видалила давні замовлення
      const oldest = [...rows.values()].map((r) => r.created_at.slice(0, 10)).sort()[0];
      if (oldest < keepDefault()) {
        await db.run(`INSERT INTO mp_sync (mp, account_id, keep_from) VALUES ('rozetka', ?, ?) ON CONFLICT(mp, account_id) DO UPDATE SET keep_from = excluded.keep_from
          WHERE mp_sync.keep_from = '' OR mp_sync.keep_from IS NULL OR mp_sync.keep_from > excluded.keep_from`, [acc.id, oldest]);
      }
    }
    await saveRows('rozetka', acc.id, fresh);
    if (upd.length) {
      await db.batch(upd.map((r) => [`UPDATE mp_orders SET status = '6', status_name = ?, status_group = 2 WHERE mp = 'rozetka' AND account_id = ? AND id = ? AND status_group = 1`, [r.status_name, acc.id, r.id]]));
    }
    if (fresh.length) {
      await spend(fresh.length);
      await db.run(`DELETE FROM settings WHERE key = 'mp_counts'`); // лічильник магазину порахується заново
    }
    return c.json({ added: fresh.length, updated: upd.length, existed: rows.size - fresh.length - upd.length, skipped });
  });

  return { markAsked, asksOf };
}
