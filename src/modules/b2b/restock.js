// B2B: повернення товару в закупівлю після відмови клієнта.
// Відправка йде від ФОП/ТОВ партнера, тож сама «Відмова на пошті» нічого не змінює — посилка ще їде назад.
// 1) Фоновий опит LP-CRM (clients.js → refreshCrm) бачить статус «Повернуто на склад» (id 58) у замовлення клієнта
//    з закупівлі → restock_state = 'wait', сповіщення адмінам у Telegram; замовлення — у черзі «Потребує дій».
// 2) Адмін перевіряє товар і підтверджує (можна менше одиниць, якщо частина пошкоджена) → b2b_order_items.restocked,
//    ці одиниці більше не «розписані» — партнер знову може відправити їх із закупівлі. Партнеру — в бот і в його групу.
// 3) «Не повертати» (брак / інше) — з коментарем; скасувати повернення — лише поки повернуті одиниці не розписали знову.
import { fail, need, nowIso } from '../../core/common.js';
import { orderNo } from './orders.js';

const RESTOCK_ID = '58';
// Статус LP-CRM «Повернуто на склад» — за id або назвою (назви в LP-CRM змішані укр./рос.).
export const isRestockStatus = (id, name) => String(id) === RESTOCK_ID || /(поверн|возвра)\S*\s+на\s+склад/i.test(String(name || ''));
export const RESTOCK_NAME = { wait: 'Повернулось на склад — перевірити', done: 'Товар повернуто в закупівлю', skip: 'Не повернуто в закупівлю' };

export function mountB2bRestock(app, { db, orders, hooks = {} }) {
  const { orderOf, supplyLeft, log, tgAdmins, tgPartner, tgGroup, link, h } = orders;
  const userName = (c) => { const u = c.get('user'); return String(u?.name || u?.login || ''); };

  // Опит LP-CRM: замовлення, що щойно отримали статус «Повернуто на склад» (з закупівлі, ще без рішення) → у чергу.
  hooks.restockSeen = async (list) => {
    const ids = list.filter((r) => r.supply_id && !r.restock_state).map((r) => r.id);
    if (!ids.length) return;
    const now = nowIso();
    const rows = await db.all(`SELECT o.id, o.client_name, o.crm_id, o.supply_id, p.name AS partner FROM b2b_orders o JOIN b2b_partners p ON p.id = o.partner_id
      JOIN b2b_orders s ON s.id = o.supply_id
      WHERE o.id IN (SELECT value FROM json_each(?)) AND COALESCE(o.restock_state, '') = '' AND s.status NOT IN ('open', 'draft', 'cancelled')`, [JSON.stringify(ids)]);
    for (const o of rows) {
      const r = await db.run(`UPDATE b2b_orders SET restock_state = 'wait', restock_seen_at = ?, updated_at = ? WHERE id = ? AND COALESCE(restock_state, '') = ''`, [now, now, o.id]);
      if (!r.changes) continue;
      await log(o.id, null, 'посилка повернулась на склад (LP-CRM: «Повернуто на склад») — чекає перевірки, щоб повернути товар у закупівлю');
      await tgAdmins(`📦 <b>Посилка повернулась на склад</b> · ${orderNo(o.id)} · ${h(o.partner)}`
        + `\nКлієнт: ${h(o.client_name || '—')}${o.crm_id ? ` · LP-CRM № ${h(o.crm_id)}` : ''}`
        + `\nПеревірте товар і поверніть його в закупівлю ${orderNo(o.supply_id)}, щоб партнер міг відправити його знову.`
        + '\nСайт: B2B → Замовлення клієнтів → «Повернулись на склад».');
    }
  };

  async function clientOrder(c) {
    need(c, 'b2b.admin');
    const o = await orderOf(c.req.param('id'));
    if (o.kind !== 'client') throw fail(404, 'Замовлення не знайдено.');
    if (!o.supply_id) throw fail(400, 'Замовлення без закупівлі — повертати нікуди.');
    if (o.status === 'cancelled') throw fail(400, 'Замовлення скасовано — його товари й так не розписані в закупівлі.');
    const s = await db.get(`SELECT id, status FROM b2b_orders WHERE id = ?`, [o.supply_id]);
    if (!s || ['open', 'draft', 'cancelled'].includes(s.status)) throw fail(400, `Закупівля ${orderNo(o.supply_id)} ще не оформлена або скасована — повертати нікуди.`);
    return o;
  }
  const itemsOf = (id) => db.all(`SELECT id, product_id, name, article, qty, COALESCE(restocked, 0) AS restocked FROM b2b_order_items WHERE order_id = ? ORDER BY id`, [id]);
  const lines = (rows) => rows.map((i) => `• ${h(i.name)}${i.article ? ` (${h(i.article)})` : ''} × ${i.n}`).join('\n');

  // Повернути товар у закупівлю: items — [{ product_id, qty }] (без items — усе замовлення); note — коментар (необов'язково).
  app.post('/api/b2b/clients/:id/restock', async (c) => {
    const o = await clientOrder(c);
    if (o.restock_state === 'done') throw fail(400, 'Товар уже повернуто в закупівлю.');
    if (!['wait', 'skip'].includes(o.restock_state)) throw fail(400, 'Повернути в закупівлю можна, коли в LP-CRM статус «Повернуто на склад» — товар має бути на нашому складі.');
    const b = await c.req.json().catch(() => ({}));
    const note = String(b.note ?? '').trim().slice(0, 500);
    const items = await itemsOf(o.id);
    const want = new Map();
    if (Array.isArray(b.items)) {
      for (const it of b.items) {
        const id = parseInt(it.product_id, 10); const n = Number(it.qty);
        if (!id || !Number.isInteger(n) || n < 0) continue;
        want.set(id, (want.get(id) || 0) + n);
      }
    } else for (const i of items) want.set(i.product_id, (want.get(i.product_id) || 0) + i.qty);
    const st = []; const done = [];
    for (const [pid, n0] of want) {
      const rows = items.filter((i) => i.product_id === pid);
      const max = rows.reduce((t, i) => t + i.qty, 0);
      if (!rows.length) throw fail(400, `Товару ID ${pid} немає в замовленні.`);
      if (n0 > max) throw fail(400, `«${rows[0].name}»: у замовленні лише ${max} шт.`);
      let n = n0;
      for (const i of rows) { const take = Math.min(n, i.qty); n -= take; st.push([`UPDATE b2b_order_items SET restocked = ? WHERE id = ?`, [take, i.id]]); }
      if (n0) done.push({ name: rows[0].name, article: rows[0].article, n: n0 });
    }
    if (!done.length) throw fail(400, 'Вкажіть, скільки одиниць повертаємо в закупівлю (хоча б одну). Якщо нічого — «Не повертати».');
    const now = nowIso();
    st.push([`UPDATE b2b_orders SET restock_state = 'done', restock_at = ?, restock_by = ?, restock_note = ?, updated_at = ? WHERE id = ? AND restock_state = ?`, [now, userName(c), note, now, o.id, o.restock_state]]);
    await db.batch(st);
    const txt = done.map((x) => `${x.name} × ${x.n}`).join('; ');
    await log(o.id, c.get('user'), `товар повернуто в закупівлю ${orderNo(o.supply_id)}: ${txt}${note ? ` — ${note}` : ''}`);
    await log(o.supply_id, c.get('user'), `повернуто з замовлення клієнта ${orderNo(o.id)} (${o.client_name || 'клієнт'}) після відмови: ${txt} — знову можна відправити`);
    const msg = `↩️ <b>Товар повернувся на склад Ековент</b> · ${orderNo(o.id)} (${h(o.client_name || 'клієнт')})`
      + `\nЙого знову можна відправити іншому клієнту із закупівлі <b>${orderNo(o.supply_id)}</b>:\n${lines(done)}`
      + `${note ? `\n💬 ${h(note)}` : ''}\n${link(c, `porders/${o.supply_id}`)}`;
    await tgPartner(o.partner_id, msg);
    await tgGroup(o.partner_id, msg);
    return c.json({ ok: true, left: await supplyLeft(o.supply_id) });
  });

  // Не повертати (брак, некомплект тощо) — прибрати з черги з поясненням.
  app.post('/api/b2b/clients/:id/restock-skip', async (c) => {
    const o = await clientOrder(c);
    if (o.restock_state !== 'wait') throw fail(400, 'Замовлення не чекає рішення щодо повернення в закупівлю.');
    const note = String((await c.req.json().catch(() => ({}))).note ?? '').trim().slice(0, 500);
    if (note.length < 3) throw fail(400, 'Напишіть коротко, чому не повертаємо (напр. «брак, пошкоджений корпус»).');
    const now = nowIso();
    await db.run(`UPDATE b2b_orders SET restock_state = 'skip', restock_at = ?, restock_by = ?, restock_note = ?, updated_at = ? WHERE id = ? AND restock_state = 'wait'`, [now, userName(c), note, now, o.id]);
    await log(o.id, c.get('user'), `товар не повернуто в закупівлю: ${note}`);
    const msg = `📦 Посилка ${orderNo(o.id)} (${h(o.client_name || 'клієнт')}) повернулась на склад Ековент, але товар <b>не повернуто</b> в закупівлю ${orderNo(o.supply_id)}.\n💬 ${h(note)}`;
    await tgPartner(o.partner_id, msg);
    await tgGroup(o.partner_id, msg);
    return c.json({ ok: true });
  });

  // Скасувати повернення в закупівлю (помилка) — лише поки ці одиниці не розписали на інші замовлення. Знову «чекає».
  app.post('/api/b2b/clients/:id/unrestock', async (c) => {
    const o = await clientOrder(c);
    if (o.restock_state !== 'done') throw fail(400, 'Товар цього замовлення не повертали в закупівлю.');
    const items = await itemsOf(o.id);
    const back = new Map();
    for (const i of items) if (i.restocked) back.set(i.product_id, (back.get(i.product_id) || 0) + i.restocked);
    const left = new Map((await supplyLeft(o.supply_id)).map((r) => [r.product_id, r]));
    for (const [pid, n] of back) {
      const r = left.get(pid);
      if (!r || r.left < n) throw fail(400, `«${r?.name || pid}»: повернені одиниці вже розписано на інше замовлення клієнта — скасувати не можна.`);
    }
    const now = nowIso();
    await db.batch([
      [`UPDATE b2b_order_items SET restocked = 0 WHERE order_id = ?`, [o.id]],
      [`UPDATE b2b_orders SET restock_state = 'wait', restock_at = '', restock_by = '', restock_note = '', updated_at = ? WHERE id = ? AND restock_state = 'done'`, [now, o.id]],
    ]);
    await log(o.id, c.get('user'), `скасовано повернення товару в закупівлю ${orderNo(o.supply_id)}`);
    await log(o.supply_id, c.get('user'), `скасовано повернення товару з замовлення клієнта ${orderNo(o.id)}`);
    await tgPartner(o.partner_id, `↩️ Менеджер скасував повернення товару з замовлення ${orderNo(o.id)} у закупівлю ${orderNo(o.supply_id)} — ці одиниці знову не доступні для відправки.`);
    return c.json({ ok: true });
  });
}
