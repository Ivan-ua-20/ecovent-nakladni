// Головна B2B: що потребує дій адміністратора (для черги на головній сайту), головна кабінету партнера
// і виписка взаєморозрахунків (рахунки закупівель і оплати з залишком на кожну дату).
import { fail, need, round2, kyivDay, likeVariants } from '../../core/common.js';
import { orderNo, DEBT } from './orders.js';

const today = () => kyivDay();
const dayOf = (v) => String(v || '').slice(0, 10);
// Закупівля з виставленим рахунком (лише такі — у виписці).
const INVOICED = `kind = 'supply' AND invoice_no != '' AND status NOT IN ('cancelled', 'draft', 'confirm', 'open')`;
// Замовлення клієнта «без закупівлі» з власним рахунком — теж документ в акті звірки.
const CLIENT_INVOICED = `kind = 'client' AND supply_id IS NULL AND (invoice_no != '' OR waybill_no != '') AND status != 'cancelled'`;
// «ТОВАРИСТВО З ОБМЕЖЕНОЮ ВІДПОВІДАЛЬНІСТЮ «Х»» → «ТОВ «Х»» (як у документах і в акті).
export const shortOrg = (s) => String(s || '').replace(/ТОВАРИСТВО\s+З\s+ОБМЕЖЕНОЮ\s+ВІДПОВІДАЛЬНІСТЮ/i, 'ТОВ').replace(/ФІЗИЧНА\s+ОСОБА\s*[-–—]\s*ПІДПРИЄМЕЦЬ/i, 'ФОП')
  .replace(/ПРИВАТНЕ\s+ПІДПРИЄМСТВО/i, 'ПП').replace(/\s+/g, ' ').trim();

export function mountB2bHome(app, { db, myPartner, orders, services = {} }) {
  const h = (x) => String(x ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  // ---------- адмін: що чекає дій (коротко, для головної сторінки) ----------
  async function attention() {
    const [st, checks, overdue, clientsNew, delReq, redo, restock] = await Promise.all([
      db.all(`SELECT status, COUNT(*) AS n FROM b2b_orders WHERE kind = 'supply' AND status IN ('invoice_wait') GROUP BY status`),
      db.get(`SELECT COUNT(*) AS n FROM b2b_payments WHERE order_id IS NULL AND dismissed = 0 AND candidates != '[]'`),
      db.get(`SELECT COUNT(*) AS n, COALESCE(SUM(total - paid_amount), 0) AS sum FROM b2b_orders WHERE kind = 'supply' AND status IN ${DEBT} AND due_date != '' AND due_date < ?`, [today()]),
      db.get(`SELECT COUNT(*) AS n FROM b2b_orders WHERE kind = 'client' AND status = 'new'`),
      db.get(`SELECT COUNT(*) AS n FROM b2b_orders WHERE kind = 'supply' AND COALESCE(delivery_req, '') != '' AND delivery_req NOT LIKE '%"from":"admin"%' AND status IN ('invoice_wait', 'pay_wait', 'partial', 'paid') AND COALESCE(crm_id, '') = '' AND COALESCE(crm_ext, '') = ''`),
      db.get(`SELECT COUNT(*) AS n FROM b2b_orders WHERE kind = 'supply' AND COALESCE(reinvoice, '') != '' AND status != 'cancelled'`),
      db.get(`SELECT COUNT(*) AS n FROM b2b_orders WHERE restock_state = 'wait' AND kind = 'client' AND status != 'cancelled'`),
    ]);
    const n = (s) => st.find((r) => r.status === s)?.n || 0;
    return [
      { key: 'b2b_invoice', level: 'warn', count: n('invoice_wait'), label: 'Закупівлі партнерів чекають рахунку', link: '#/b2borders' },
      { key: 'b2b_reinvoice', level: 'warn', count: redo?.n || 0, label: 'Закупівлі змінено після рахунку — переробити рахунок/накладну', link: '#/b2borders' },
      { key: 'b2b_delivery_req', level: 'warn', count: delReq?.n || 0, label: 'Партнери просять змінити спосіб отримання закупівлі', link: '#/b2borders' },
      { key: 'b2b_restock', level: 'warn', count: restock?.n || 0, label: 'Посилки клієнтів B2B повернулись на склад — повернути товар у закупівлю', link: '#/b2bclients/restock' },
      { key: 'b2b_clients', level: 'warn', count: clientsNew?.n || 0, label: 'Замовлення клієнтів партнерів не передані в CRM', link: '#/b2bclients' },
      { key: 'b2b_paycheck', level: 'warn', count: checks?.n || 0, label: 'Платежі B2B: перевірити, в яку закупівлю зарахувати', link: '#/payments' },
      { key: 'b2b_overdue', level: 'bad', count: overdue?.n || 0, label: `Прострочена оплата закупівель${overdue?.n ? ` на ${round2(overdue.sum).toLocaleString('uk-UA')} грн` : ''}`, link: '#/b2bpartners' },
    ].filter((x) => x.count > 0);
  }

  // ---------- партнер: головна кабінету ----------
  app.get('/api/b2b/p/home', async (c) => {
    const p = await myPartner(c);
    const [confirm, drafts, pending, recent, debt, postpay] = await Promise.all([
      db.all(`SELECT id, total, created_at FROM b2b_orders WHERE partner_id = ? AND kind = 'supply' AND status = 'confirm' ORDER BY id DESC LIMIT 20`, [p.id]),
      db.get(`SELECT COUNT(*) AS n FROM b2b_orders WHERE partner_id = ? AND kind = 'supply' AND status = 'draft'`, [p.id]),
      db.all(`SELECT id, client_name FROM b2b_orders WHERE partner_id = ? AND kind = 'client' AND COALESCE(pending, '') != '' ORDER BY id DESC LIMIT 20`, [p.id]),
      db.all(`SELECT id, kind, status, total, client_name, created_at FROM b2b_orders WHERE partner_id = ? AND status NOT IN ('open') ORDER BY id DESC LIMIT 8`, [p.id]),
      orders.debtOf(p.id),
      orders.postpayInfo(p),
    ]);
    const todo = [
      ...confirm.map((o) => ({ text: `Підтвердіть закупівлю ${orderNo(o.id)}, яку підготував менеджер`, link: `#/porders/${o.id}` })),
      ...pending.map((o) => ({ text: `Менеджер змінив замовлення ${orderNo(o.id)} (${o.client_name || 'клієнт'}) — підтвердіть або відхиліть зміни`, link: `#/pclients/${o.id}` })),
      ...(drafts?.n ? [{ text: `Чернетки закупівель: ${drafts.n} — відправте або видаліть`, link: '#/porders' }] : []),
      ...debt.rows.filter((o) => o.overdue).map((o) => ({ text: `Прострочено оплату ${o.number}: ${o.due.toLocaleString('uk-UA')} грн (${o.overdue} дн.)`, link: `#/porders/${o.id}`, bad: true })),
    ];
    const next = debt.rows.filter((o) => o.due_date && !o.overdue).sort((a, b) => a.due_date.localeCompare(b.due_date))[0];
    const mgr = p.manager_id ? await db.get(`SELECT name, login FROM users WHERE id = ? AND active = 1`, [p.manager_id]).catch(() => null) : null;
    return c.json({
      partner: { name: p.name, paused: Boolean(p.paused) },
      manager: mgr ? { name: mgr.name || mgr.login } : null,
      todo,
      debt: { total: debt.total, overdue: debt.overdue, next: next ? { number: next.number, id: next.id, due: next.due, due_date: next.due_date } : null },
      postpay: { days: postpay.days, limit: postpay.limit, used: postpay.used },
      recent: recent.map((o) => ({ id: o.id, number: orderNo(o.id), kind: o.kind, status: o.status, total: o.total, client_name: o.client_name || '', created_at: o.created_at })),
    });
  });

  // ---------- партнер: стрічка подій (історія закупівель, замовлень клієнтів і заявок на обмін) ----------
  // kind: supply | client | claim; ціни партнерський кабінет добирає окремо з /api/b2b/p/price-log.
  app.get('/api/b2b/p/feed', async (c) => {
    const p = await myPartner(c);
    const lim = Math.min(Math.max(parseInt(c.req.query('limit'), 10) || 40, 1), 100);
    const [ol, cl] = await Promise.all([
      db.all(`SELECT l.id, l.at, l.user_name, l.action, o.id AS oid, o.kind, o.client_name FROM b2b_order_log l JOIN b2b_orders o ON o.id = l.order_id
        WHERE o.partner_id = ? AND o.status != 'open' ORDER BY l.id DESC LIMIT ?`, [p.id, lim]),
      db.all(`SELECT l.id, l.at, l.user_name, l.action, c.id AS cid FROM b2b_claim_log l JOIN b2b_claims c ON c.id = l.claim_id
        WHERE c.partner_id = ? ORDER BY l.id DESC LIMIT ?`, [p.id, Math.min(lim, 30)]).catch(() => []),
    ]);
    const rows = [
      ...ol.map((r) => ({ kind: r.kind === 'supply' ? 'supply' : 'client', at: r.at, who: r.user_name || '', text: r.action, number: orderNo(r.oid), client_name: r.client_name || '',
        link: `#/${r.kind === 'supply' ? 'porders' : 'pclients'}/${r.oid}` })),
      ...cl.map((r) => ({ kind: 'claim', at: r.at, who: r.user_name || '', text: r.action, number: `О-${r.cid}`, client_name: '', link: `#/pclaims/${r.cid}` })),
    ].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)).slice(0, lim);
    return c.json({ rows });
  });

  // ---------- акт звірки взаєморозрахунків (як в 1С) ----------
  // Дебет — видаткова накладна за її датою (накладної ще немає — рахунок з позначкою); документи: закупівлі з рахунком
  // і замовлення клієнтів «без закупівлі» з власним рахунком. Кредит — платежі Opendatabot, зараховані в ці документи,
  // і оплати, позначені вручну (різниця між «оплачено» і платежами). Сальдо = дебет − кредит (плюс — борг партнера).
  // Фільтри: entity — юрособа партнера (id), seller — наша юрособа (код ЄДРПОУ/ІПН, або назва; 'none' — не вказана).
  const sellerKey = (o) => o.seller_code || o.seller || '';
  async function statement(partnerId, from, to, { entity = 0, seller = '' } = {}) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) throw fail(400, 'Вкажіть період: дати «з» і «по».');
    const [all, pays, ents] = await Promise.all([
      db.all(`SELECT id, kind, invoice_no, invoice_date, waybill_no, waybill_date, created_at, total, paid_amount, paid_at, paid_by, entity, entity_id, seller, seller_code
        FROM b2b_orders WHERE partner_id = ? AND (${INVOICED} OR ${CLIENT_INVOICED})`, [partnerId]),
      db.all(`SELECT p.order_id, p.amount, p.date, p.payer_name FROM b2b_payments p JOIN b2b_orders o ON o.id = p.order_id WHERE o.partner_id = ?`, [partnerId]),
      db.all(`SELECT id, kind, name, code, address, active FROM b2b_entities WHERE partner_id = ? ORDER BY active DESC, name`, [partnerId]),
    ]);
    // наші юрособи, що трапляються в документах партнера
    const sellers = new Map();
    for (const o of all) {
      const k = sellerKey(o);
      if (!sellers.has(k)) sellers.set(k, { key: k || 'none', name: k ? shortOrg(o.seller) || o.seller_code : 'Наша юрособа не вказана', code: o.seller_code || '', n: 0 });
      sellers.get(k).n++;
    }
    const docs = all.filter((o) => (!entity || Number(o.entity_id) === Number(entity))
      && (!seller || (seller === 'none' ? !sellerKey(o) : sellerKey(o) === seller)));
    const ids = new Set(docs.map((o) => o.id));
    const events = [];
    const linked = new Map();
    for (const t of pays) {
      if (!ids.has(t.order_id)) continue;
      linked.set(t.order_id, round2((linked.get(t.order_id) || 0) + t.amount));
      events.push({ date: dayOf(t.date), kind: 'pay', doc: `Оплата (банк) · ${orderNo(t.order_id)}`, payer: t.payer_name || '', credit: round2(t.amount), order_id: t.order_id });
    }
    for (const o of docs) {
      const wb = Boolean(o.waybill_no);
      events.push({
        date: dayOf(wb ? (o.waybill_date || o.invoice_date || o.created_at) : (o.invoice_date || o.created_at)),
        kind: wb ? 'waybill' : 'invoice',
        doc: wb ? `Видаткова накладна № ${o.waybill_no}` : `Рахунок № ${o.invoice_no} (накладної ще немає)`,
        payer: String(o.entity || '').split('\n')[0], debit: round2(o.total), order_id: o.id, seller: shortOrg(o.seller) || '',
      });
      const manual = round2((o.paid_amount || 0) - (linked.get(o.id) || 0));
      if (o.paid_by && o.paid_by !== 'Opendatabot' && manual > 0.004) {
        events.push({ date: dayOf(o.paid_at || o.invoice_date), kind: 'manual', doc: `Оплата (позначено вручну) · ${orderNo(o.id)}`, payer: o.paid_by, credit: manual, order_id: o.id });
      }
    }
    events.sort((x, y) => x.date.localeCompare(y.date) || (x.debit ? -1 : 1) - (y.debit ? -1 : 1) || x.order_id - y.order_id);
    let opening = 0;
    for (const e of events) if (e.date < from) opening = round2(opening + (e.debit || 0) - (e.credit || 0));
    let bal = opening;
    const rows = events.filter((e) => e.date >= from && e.date <= to).map((e) => {
      bal = round2(bal + (e.debit || 0) - (e.credit || 0));
      return { ...e, number: orderNo(e.order_id), balance: bal };
    });
    const sum = (k) => round2(rows.reduce((t, r) => t + (r[k] || 0), 0));
    // PDF рахунків і накладних документів періоду — для архіву (.zip)
    const inPeriod = [...new Set(rows.map((r) => r.order_id))];
    const files = inPeriod.length ? await db.all(`SELECT id, order_id, kind, name, size FROM b2b_files WHERE order_id IN (SELECT value FROM json_each(?)) AND kind IN ('invoice', 'waybill') ORDER BY order_id, id`,
      [JSON.stringify(inPeriod)]) : [];
    const ent = entity ? ents.find((e) => Number(e.id) === Number(entity)) : null;
    const sel = seller && seller !== 'none' ? sellers.get(seller) : sellers.size === 1 && !sellers.has('') ? [...sellers.values()][0] : null;
    return {
      from, to, opening, debit: sum('debit'), credit: sum('credit'), closing: bal, rows,
      entities: ents.map((e) => ({ id: e.id, name: e.name, code: e.code, kind: e.kind, active: Boolean(e.active) })),
      sellers: [...sellers.values()].sort((x, y) => y.n - x.n).map(({ n, ...x }) => x),
      entity: ent ? { id: ent.id, name: ent.name, code: ent.code, address: ent.address || '' } : null,
      seller: sel ? { key: sel.key, name: sel.name, code: sel.code } : null,
      files: files.map((f) => ({ ...f, number: orderNo(f.order_id) })),
    };
  }
  const actOpts = (c) => ({ entity: parseInt(c.req.query('entity'), 10) || 0, seller: String(c.req.query('seller') || '').slice(0, 200) });
  app.get('/api/b2b/p/statement', async (c) => {
    const p = await myPartner(c);
    return c.json({ partner: p.name, ...(await statement(p.id, c.req.query('from') || '', c.req.query('to') || '', actOpts(c))) });
  });
  app.get('/api/b2b/partners/:id/statement', async (c) => {
    need(c, 'b2b.admin');
    const p = await db.get(`SELECT id, name FROM b2b_partners WHERE id = ?`, [c.req.param('id')]);
    if (!p) throw fail(404, 'Партнера не знайдено.');
    return c.json({ partner: p.name, ...(await statement(p.id, c.req.query('from') || '', c.req.query('to') || '', actOpts(c))) });
  });
  // Акт звірки (.docx, зібраний на сторінці) — партнеру в Telegram: особисто його користувачам і в його групу.
  app.post('/api/b2b/partners/:id/act-send', async (c) => {
    need(c, 'b2b.admin');
    const p = await db.get(`SELECT id, name, tg_group FROM b2b_partners WHERE id = ?`, [c.req.param('id')]);
    if (!p) throw fail(404, 'Партнера не знайдено.');
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    if (!bytes.length || bytes.length > 2 * 1024 * 1024) throw fail(400, 'Файл акта порожній або завеликий.');
    let name = 'Акт звірки.docx';
    try { name = decodeURIComponent(c.req.header('x-file-name') || name).replace(/[\\/:*?"<>|\r\n]+/g, '_').slice(0, 150); } catch { /* */ }
    let caption = '';
    try { caption = decodeURIComponent(c.req.header('x-caption') || '').slice(0, 900); } catch { /* */ }
    const users = await db.all(`SELECT tg_chat_id FROM users WHERE partner_id = ? AND role = 'partner' AND active = 1 AND COALESCE(tg_chat_id, '') != ''`, [p.id]);
    const chats = [...new Set([...users.map((u) => String(u.tg_chat_id)), ...(p.tg_group ? [p.tg_group] : [])])];
    if (!chats.length) throw fail(400, `У «${p.name}» ніхто не підключив Telegram і немає групи — завантажте акт і надішліть іншим способом.`);
    const send = services?.notify?.sendFile;
    if (!send) throw fail(400, 'Telegram-бота не підключено (Налаштування → Telegram).');
    let sent = 0;
    for (let i = 0; i < chats.length; i += 5) {
      sent += await send({ chatIds: chats.slice(i, i + 5) }, { bytes, name, mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }, `📑 <b>${h(caption || name)}</b>\nПеревірте, підпишіть і поверніть менеджеру Ековент.`).catch(() => 0);
    }
    if (!sent) throw fail(502, 'Telegram не прийняв файл — спробуйте ще раз.');
    return c.json({ ok: true, sent, group: Boolean(p.tg_group) });
  });

  // ---------- борг партнерів за віком прострочки (для списку партнерів) ----------
  app.get('/api/b2b/debt-aging', async (c) => {
    need(c, 'b2b.admin');
    const t = today();
    const rows = await db.all(`SELECT o.partner_id, p.name, o.total - o.paid_amount AS due, o.due_date FROM b2b_orders o JOIN b2b_partners p ON p.id = o.partner_id
      WHERE o.kind = 'supply' AND o.status IN ${DEBT} AND COALESCE(p.deleted_at, '') = ''`);
    const days = (d) => (d && d < t ? Math.round((Date.parse(`${t}T12:00:00Z`) - Date.parse(`${d}T12:00:00Z`)) / 86400000) : 0);
    const B = [['current', 'Без прострочки', 0, 0], ['d1_7', '1–7 дн.', 1, 7], ['d8_30', '8–30 дн.', 8, 30], ['d30', 'понад 30 дн.', 31, Infinity]];
    const buckets = B.map(([key, label, lo, hi]) => {
      const list = rows.filter((r) => { const n = days(r.due_date); return n >= lo && n <= hi; });
      return { key, label, sum: round2(list.reduce((s, r) => s + r.due, 0)), count: list.length };
    });
    return c.json({ buckets, total: round2(rows.reduce((s, r) => s + r.due, 0)) });
  });

  // ---------- пошук по сайту: закупівлі, замовлення клієнтів (№, клієнт, телефон, ТТН, рахунок), партнери ----------
  async function search(q) {
    const s = String(q || '').trim();
    const digits = s.replace(/\D/g, '');
    const v = likeVariants(s);
    const id = Number((/^(?:b2b-?)?(\d{1,7})$/i.exec(s) || [])[1]) || 0; // «B2B-15» або «15» (у «B2B» теж є цифра)
    const [orders, partners] = await Promise.all([
      db.all(`SELECT o.id, o.kind, o.status, o.total, o.client_name, o.ttn, o.invoice_no, p.name AS partner FROM b2b_orders o JOIN b2b_partners p ON p.id = o.partner_id
        WHERE o.id = ? OR o.invoice_no = ? ${digits.length >= 5 ? 'OR o.ttn LIKE ? OR o.client_phone LIKE ?' : ''} OR ${v.map(() => 'o.client_name LIKE ?').join(' OR ')}
        ORDER BY o.id DESC LIMIT 8`, [id, s, ...(digits.length >= 5 ? [`%${digits}%`, `%${digits.slice(-9)}%`] : []), ...v]),
      db.all(`SELECT id, name FROM b2b_partners WHERE COALESCE(deleted_at, '') = '' AND (${v.map(() => 'name LIKE ?').join(' OR ')}) ORDER BY name LIMIT 5`, v),
    ]);
    return [
      ...partners.map((p) => ({ group: 'B2B партнери', title: p.name, sub: 'картка партнера', link: `#/b2bpartners/${p.id}` })),
      ...orders.map((o) => ({ group: 'B2B', title: `${orderNo(o.id)} · ${o.partner}`,
        sub: [o.kind === 'supply' ? 'закупівля' : `замовлення клієнта${o.client_name ? `: ${o.client_name}` : ''}`, o.invoice_no && `рахунок № ${o.invoice_no}`, o.ttn && `ТТН ${o.ttn}`].filter(Boolean).join(' · '),
        link: `#/${o.kind === 'supply' ? 'b2borders' : 'b2bclients'}/${o.id}` })),
    ];
  }

  return { attention, search };
}
