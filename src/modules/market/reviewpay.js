// «Відгуки» → «Для зарплати» (лише власник): активні відгуки про товари Розетки за місяць, поділені між людьми за правилами,
// і їх зарахування. Зарахований відгук більше не потрапляє в жоден місяць; зарахування місяця можна скасувати.
// Джерело — mp_reviews (відгуки до замовлень, статус звіряється раз на 3 год за останні 30 днів) і mp_inbox (відгуки без номера замовлення).
import { fail, need, nowIso, kyivDay } from '../../core/common.js';
import { creditOf } from './reviews.js';

const FIRST = '2026-12'; // місяць, з якого почали рахувати
const LIVE = new Set(['active', 'auto_activated']);
const WHY = { unapproved: 'На модерації', waits_for_approve: 'На модерації', new: 'На модерації', postponed: 'Відкладено Розеткою' };
const whyOf = (s) => WHY[s] || (/^locked/.test(s) ? 'Заблоковано Розеткою' : 'Статус невідомий');
const TAGS = ['', 'goods', 'sale'];
const RZ_SHOPS = `SELECT account_id FROM mp_sync WHERE mp = 'rozetka'`;
const J = JSON.stringify;
const parse = (s) => { try { return JSON.parse(s) || {}; } catch { return {}; } };
const addMonths = (m, n) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1 + n, 1)).toISOString().slice(0, 7);
const maxStr = (a, b) => (a > b ? a : b);

// Чи підходить товар: words — назви через «;», у назві мають бути всі слова хоча б однієї з них. Порожньо — решта товарів магазину.
const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
export const goodsMatch = (words, goods) => {
  const g = norm(goods);
  return norm(words).split(';').map((t) => t.trim()).filter(Boolean).some((t) => t.split(' ').every((w) => g.includes(w)));
};
export const whoOf = (rules, account, goods) => {
  const mine = rules.filter((r) => r.account_id === account);
  return (mine.find((r) => r.words && goodsMatch(r.words, goods)) || mine.find((r) => !r.words))?.who || '';
};

// Хто отримує відгук: останній, хто нагадав покупцю до появи відгуку, а якщо не нагадував ніхто — за магазином і товаром.
// Людину на порталі впізнаємо за обліковим записом (user_id у правилах); якщо не зв'язана — під її іменем з порталу.
export const payTo = (rules, r, asks) => {
  const a = creditOf(asks, r.at);
  const who = a && ((a.by_id && rules.find((x) => x.user_id === a.by_id)?.who) || a.by_name);
  return who ? { who, by_ask: 1 } : { who: whoOf(rules, r.account_id, r.goods), by_ask: 0 };
};

export function mountReviewPay(app, { db, shopsOf, today = () => kyivDay() }) {
  const owner = (c) => {
    need(c, 'market.view');
    if (c.get('user')?.role !== 'owner') throw fail(403, 'Відгуки для зарплати бачить лише власник.');
  };
  const monthOf = (v) => {
    const m = String(v || '');
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(m)) throw fail(400, 'Виберіть місяць.');
    return m;
  };
  const rulesOf = () => db.all(`SELECT who, account_id, words, user_id FROM mp_review_pay_rules ORDER BY id`);
  const batchOf = (month) => db.get(`SELECT id, month, at, by_name, n FROM mp_review_pay_batch WHERE month = ? AND undone_at = ''`, [month]);

  // Відгуки з Розетки за [from, end): один запис на відгук, магазин — той, чиє замовлення (після перенесення товарів
  // відгук на замовлення старого кабінету приходить у новий). Статус — з кабінету, який звіряли останнім.
  async function live(from, end) {
    const [saved, inbox] = await Promise.all([
      db.all(`SELECT r.id, r.account_id, r.order_id, r.goods, r.mark, r.text, r.status, r.created_at, MIN(o.account_id) AS order_acc, s.rv_at
        FROM mp_reviews r LEFT JOIN mp_sync s ON s.mp = 'rozetka' AND s.account_id = r.account_id
        LEFT JOIN mp_orders o ON o.mp = 'rozetka' AND o.account_id IN (${RZ_SHOPS}) AND o.id = r.order_id
        WHERE r.mp = 'rozetka' AND r.created_at >= ? AND r.created_at < ? GROUP BY r.account_id, r.id ORDER BY COALESCE(s.rv_at, '')`, [from, end]),
      db.all(`SELECT i.id, i.account_id, i.order_id, i.item_name AS goods, i.mark, i.last_text, i.extra, i.rz_status AS status, i.created_at, MIN(o.account_id) AS order_acc
        FROM mp_inbox i LEFT JOIN mp_orders o ON i.order_id != '' AND o.mp = 'rozetka' AND o.account_id IN (${RZ_SHOPS}) AND o.id = i.order_id
        WHERE i.kind = 'review' AND i.created_at >= ? AND i.created_at < ? GROUP BY i.account_id, i.id`, [from, end]),
    ]);
    const map = new Map();
    for (const r of inbox) {
      const x = parse(r.extra);
      map.set(r.id, { ...r, text: [r.last_text, x.pros && `Переваги: ${x.pros}`, x.cons && `Недоліки: ${x.cons}`].filter(Boolean).join('\n') });
    }
    for (const r of saved) map.set(r.id, r);
    return [...map.values()].map((r) => ({ id: r.id, at: r.created_at, account_id: r.order_acc ?? r.account_id, order_id: r.order_id || '', goods: r.goods || '', mark: r.mark || 0, text: r.text || '', status: r.status || '' }));
  }

  // Усе для місяця. Незараховане з попередніх місяців переходить далі лише тоді, коли попередній місяць уже зараховано.
  async function load(month) {
    const [batch, prev, rules, shops] = await Promise.all([batchOf(month), batchOf(addMonths(month, -1)), rulesOf(), shopsOf()]);
    const from = `${maxStr(FIRST, prev ? addMonths(month, -2) : month)}-01`;
    const end = `${addMonths(month, 1)}-01`;
    const all = await live(from, end);
    const ids = J(all.map((r) => r.id));
    const [paid, notes, asks] = await Promise.all([
      db.all(`SELECT id, batch_id, who, account_id, order_id, goods, mark, at, by_ask FROM mp_review_pay
        WHERE batch_id IN (?, ?) OR id IN (SELECT value FROM json_each(?))`, [batch?.id || 0, prev?.id || 0, ids]),
      db.all(`SELECT id, tag, skip FROM mp_review_pay_note`),
      db.all(`SELECT order_id, at, by_id, by_name FROM mp_review_asks WHERE order_id IN (SELECT value FROM json_each(?)) ORDER BY at, id`, [J([...new Set(all.map((r) => r.order_id).filter(Boolean))])]),
    ]);
    const askOf = new Map();
    for (const a of asks) askOf.set(a.order_id, [...(askOf.get(a.order_id) || []), a]);
    return { month, from, end, askOf, batch, prev, rules, shops: (shops.rozetka || []).map((s) => ({ id: s.id, name: s.name })), all, paid,
      note: new Map(notes.map((n) => [n.id, n])), paidIds: new Set(paid.map((p) => p.id)) };
  }
  // Незараховані відгуки: fit — можна зарахувати, off — ні (і чому).
  // checked — номери відгуків без статусу, які людина перевірила на сторінці товару.
  const split = (d, checked = new Set()) => {
    const fit = [];
    const off = [];
    for (const r of d.all) {
      if (d.paidIds.has(r.id)) continue;
      const { who, by_ask } = payTo(d.rules, r, d.askOf.get(r.order_id) || []);
      if (!LIVE.has(r.status) && !(r.status === '' && checked.has(r.id))) off.push({ ...r, why: whyOf(r.status) });
      else if (d.note.get(r.id)?.skip) off.push({ ...r, why: 'Ви вирішили не рахувати', skip: true });
      else if (!who) off.push({ ...r, why: 'Не вказано, кому рахувати' });
      else fit.push({ ...r, who, by_ask });
    }
    return { fit, off };
  };

  app.get('/api/mp/review/pay', async (c) => {
    owner(c);
    const day = today();
    const cur = maxStr(day.slice(0, 7), FIRST);
    const months = [];
    for (let m = FIRST; m <= cur; m = addMonths(m, 1)) months.push(m);
    if (await batchOf(cur)) months.push(addMonths(cur, 1)); // місяць уже зараховано — нові відгуки видно в наступному
    const month = c.req.query('month') ? monthOf(c.req.query('month')) : months.at(-1);
    if (!months.includes(month)) throw fail(400, 'За цей місяць відгуків ще не рахуємо.');
    const d = await load(month);
    const { fit, off } = split(d);
    const byId = new Map(d.all.map((r) => [r.id, r]));
    const own = d.batch ? d.paid.filter((p) => p.batch_id === d.batch.id) : fit;
    const view = (r) => ({ id: r.id, at: r.at, who: r.who, account_id: r.account_id, order_id: r.order_id, goods: r.goods, mark: r.mark, by_ask: r.by_ask ? 1 : 0,
      ...(r.mark > 2 ? {} : { text: byId.get(r.id)?.text || '', tag: d.note.get(r.id)?.tag || '' }) });
    // зараховані (цього або попереднього місяця), які Розетка потім заблокувала
    const watch = d.batch || d.prev;
    const late = watch ? d.paid.filter((p) => p.batch_id === watch.id && byId.get(p.id)?.status && !LIVE.has(byId.get(p.id).status)).map((p) => ({ ...view(p), why: whyOf(byId.get(p.id).status) })) : [];
    const groups = new Map();
    for (const r of off.filter((x) => !x.skip)) {
      const k = `${r.account_id}|${r.why}`;
      groups.set(k, { account_id: r.account_id, why: r.why, n: (groups.get(k)?.n || 0) + 1 });
    }
    const [sync, users] = await Promise.all([
      db.get(`SELECT MAX(rv_at) AS at FROM mp_sync WHERE mp = 'rozetka'`),
      db.all(`SELECT id, name, login FROM users WHERE role != 'partner' AND (active = 1 OR id IN (SELECT user_id FROM mp_review_pay_rules)) ORDER BY name`),
    ]);
    return c.json({
      month, months, today: day, batch: d.batch ? { at: d.batch.at, by: d.batch.by_name, n: d.batch.n } : null, synced_at: sync?.at || '',
      rows: own.map(view).sort((a, b) => (a.at < b.at ? 1 : -1)), late, off: [...groups.values()].sort((a, b) => a.account_id - b.account_id || b.n - a.n),
      skipped: off.filter((r) => r.skip).map(view), newer: d.batch ? fit.length : 0, rules: d.rules, shops: d.shops, users: users.map((u) => ({ id: u.id, name: u.name || u.login })),
    });
  });

  // Зарахувати саме ті відгуки, які бачили на екрані: якщо якийсь уже не підходить — нічого не зараховуємо.
  app.post('/api/mp/review/pay/credit', async (c) => {
    owner(c);
    const b = await c.req.json().catch(() => ({}));
    const month = monthOf(b.month);
    if (month < FIRST || month > addMonths(today().slice(0, 7), 1)) throw fail(400, 'За цей місяць відгуків ще не рахуємо.');
    const ids = [...new Set((Array.isArray(b.ids) ? b.ids : []).map(String))];
    if (!ids.length) throw fail(400, 'Немає відгуків, які можна зарахувати.');
    const d = await load(month);
    if (d.batch) throw fail(409, 'Цей місяць уже зараховано. Щоб порахувати знову, спершу скасуйте зарахування.');
    const fit = new Map(split(d, new Set((Array.isArray(b.checked) ? b.checked : []).map(String))).fit.map((r) => [r.id, r]));
    const bad = ids.filter((id) => !fit.has(id));
    if (bad.length) throw fail(409, `Список змінився: ${bad.length} з ${ids.length} відгуків уже не можна зарахувати. Оновіть сторінку й перевірте ще раз. Номери: ${bad.slice(0, 10).join(', ')}`);
    const rows = ids.map((id) => { const { text: _t, status: _s, ...r } = fit.get(id); return r; });
    const u = c.get('user');
    // усе разом або нічого: повторне зарахування зупиняють унікальні індекси (місяць і номер відгуку)
    try {
      await db.batch([
        [`INSERT INTO mp_review_pay_batch (month, at, by_name, n) VALUES (?, ?, ?, ?)`, [month, nowIso(), String(u?.name || u?.login || '').slice(0, 80), rows.length]],
        [`INSERT INTO mp_review_pay (id, batch_id, who, account_id, order_id, goods, mark, at, by_ask)
          SELECT json_extract(j.value, '$.id'), (SELECT id FROM mp_review_pay_batch WHERE month = ? AND undone_at = ''), json_extract(j.value, '$.who'), json_extract(j.value, '$.account_id'),
            json_extract(j.value, '$.order_id'), json_extract(j.value, '$.goods'), json_extract(j.value, '$.mark'), json_extract(j.value, '$.at'), json_extract(j.value, '$.by_ask') FROM json_each(?) j`, [month, J(rows)]],
      ]);
    } catch (e) {
      if (/UNIQUE|constraint/i.test(String(e.message))) throw fail(409, 'Ці відгуки вже зараховано. Оновіть сторінку.');
      throw e;
    }
    return c.json({ n: rows.length });
  });

  app.post('/api/mp/review/pay/undo', async (c) => {
    owner(c);
    const b = await c.req.json().catch(() => ({}));
    const batch = await batchOf(monthOf(b.month));
    if (!batch) throw fail(404, 'Цей місяць не зараховано.');
    const u = c.get('user');
    await db.batch([
      [`DELETE FROM mp_review_pay WHERE batch_id = ?`, [batch.id]],
      [`UPDATE mp_review_pay_batch SET undone_at = ?, undone_by = ? WHERE id = ?`, [nowIso(), String(u?.name || u?.login || '').slice(0, 80), batch.id]],
    ]);
    return c.json({ n: batch.n });
  });

  // Причина негативного відгуку (tag: goods — товар, sale — продаж) і «не рахувати» (skip).
  app.post('/api/mp/review/pay/note', async (c) => {
    owner(c);
    const b = await c.req.json().catch(() => ({}));
    const id = String(b.id || '');
    if (!/^\d{1,20}$/.test(id)) throw fail(400, 'Не вказано відгук.');
    if (b.tag !== undefined && !TAGS.includes(b.tag)) throw fail(400, 'Причина — «Товар» або «Продаж».');
    if (b.skip && await db.get(`SELECT id FROM mp_review_pay WHERE id = ?`, [id])) throw fail(409, 'Цей відгук уже зараховано.');
    const tag = b.tag === undefined ? null : b.tag;
    const skip = b.skip === undefined ? null : b.skip ? 1 : 0;
    await db.run(`INSERT INTO mp_review_pay_note (id, tag, skip) VALUES (?, COALESCE(?, ''), COALESCE(?, 0))
      ON CONFLICT(id) DO UPDATE SET tag = COALESCE(?, tag), skip = COALESCE(?, skip)`, [id, tag, skip, tag, skip]);
    return c.json({ ok: true });
  });

  app.put('/api/mp/review/pay/rules', async (c) => {
    owner(c);
    const b = await c.req.json().catch(() => ({}));
    const shops = new Set(((await shopsOf()).rozetka || []).map((s) => s.id));
    const rules = (Array.isArray(b.rules) ? b.rules : []).slice(0, 51).map((r) => ({ who: String(r?.who || '').trim().slice(0, 60), account_id: Number(r?.account_id) || 0, user_id: Number(r?.user_id) || 0,
      words: String(r?.words || '').split(';').map((t) => t.replace(/\s+/g, ' ').trim()).filter(Boolean).join('; ').slice(0, 500) }));
    if (rules.length > 50) throw fail(400, 'Не більше 50 рядків.');
    if (rules.some((r) => !r.who)) throw fail(400, 'Вкажіть ім\'я в кожному рядку.');
    if (rules.some((r) => !shops.has(r.account_id))) throw fail(400, 'Виберіть магазин у кожному рядку.');
    // обліковий запис — один на людину: досить вказати в одному з її рядків
    for (const r of rules) r.user_id = r.user_id || rules.find((x) => x.who === r.who && x.user_id)?.user_id || 0;
    if (rules.some((r) => r.user_id && rules.some((x) => (x.who === r.who) !== (x.user_id === r.user_id)))) throw fail(400, 'Одна людина — один користувач порталу. Перевірте, кого вибрано в рядках.');
    const rest = rules.filter((r) => !r.words).map((r) => r.account_id);
    if (new Set(rest).size < rest.length) throw fail(400, 'Для одного магазину «решта товарів» (порожнє поле) може бути лише в однієї людини.');
    await db.batch([[`DELETE FROM mp_review_pay_rules`, []], ...rules.map((r) => [`INSERT INTO mp_review_pay_rules (who, account_id, words, user_id) VALUES (?, ?, ?, ?)`, [r.who, r.account_id, r.words, r.user_id]])]);
    return c.json({ rules: await rulesOf() });
  });
}
