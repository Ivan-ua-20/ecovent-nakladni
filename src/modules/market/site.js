// Замовлення сайту на WordPress / WooCommerce (iHunt) у «Маркетплейсах»: рядок замовлення і звірка оплати з банком.
// Оплату шукаємо серед надходжень Opendatabot (модуль «Оплати», services.payments). Ознаки платежу:
//  - номер замовлення (або номер операції LiqPay тощо) у призначенні й та сама сума → «надійшла» (ok);
//  - номер замовлення є, а сума інша → «перевірте суму» (sum);
//  - номера немає, але збігаються сума й прізвище платника → «схожий платіж» (maybe), підтверджує менеджер.
// Результат — у mp_orders (bank_*). Прив'язане менеджером (bank_by) автоматика не змінює.
import { fail, need, nowIso, round2 } from '../../core/common.js';
import { can } from '../../core/auth.js';

const OPEN_DAYS = 60; // скільки днів після замовлення чекаємо на платіж
const NAME_DAYS = 14; // схожий платіж без номера — лише в перші два тижні
const FEE = 0.05; // платіжний сервіс (LiqPay, частинами) перераховує суму мінус комісія

export const SITE_STATUS = {
  pending: 'Очікує оплати', processing: 'В обробці', 'on-hold': 'На утриманні', completed: 'Виконано', cancelled: 'Скасовано', refunded: 'Повернено кошти',
  failed: 'Оплата не вдалася', trash: 'Видалено на сайті',
};
const groupOf = (s) => (s === 'completed' ? 2 : ['cancelled', 'refunded', 'failed', 'trash'].includes(s) ? 3 : 1);
// cod — при отриманні, bank — на рахунок, online — картка / LiqPay / частинами
// (на iHunt «Оплата за реквізитами на рахунок» і «Оплата переказом на картку» — власні способи оплати, їх упізнаємо за назвою)
const isTransfer = (title) => /реквізит|реквизит|рахунок|сч[её]т|переказ|перевод|на карт(ку|у)|iban/i.test(String(title || ''));
const payKind = (code, title) => (code === 'cod' ? 'cod' : ['bacs', 'cheque'].includes(code) || isTransfer(title) ? 'bank' : code ? 'online' : '');
const phoneOf = (p) => {
  const d = String(p || '').replace(/\D/g, '');
  if (d.length === 10 && d.startsWith('0')) return `38${d}`;
  return d.length === 9 ? `380${d}` : d;
};
const text = (v, n) => String(v ?? '').trim().slice(0, n);
const httpUrl = (v) => (/^https?:\/\//.test(String(v || '')) ? String(v).slice(0, 300) : '');

export const siteRow = (kyivDT) => (o) => {
  const phone = phoneOf(o.phone);
  const other = phoneOf(o.recipient_phone);
  const kind = payKind(String(o.pay_code || ''), o.pay_title);
  const paid = Boolean(o.paid_at) && kind !== 'cod'; // для оплати при отриманні WooCommerce ставить дату оплати одразу — не враховуємо
  const recipient = text(o.recipient, 200);
  const differs = (recipient && recipient.toLowerCase() !== text(o.customer, 200).toLowerCase()) || (other && other.slice(-9) !== phone.slice(-9));
  return {
    id: String(o.id), number: text(o.number || o.id, 60), created_at: kyivDT(o.created), changed_at: kyivDT(o.modified || o.created),
    status: text(o.status, 60), status_name: SITE_STATUS[o.status] || text(o.status_name || o.status, 80), status_group: groupOf(o.status),
    customer: text(o.customer, 200), phone, total: round2(Number(o.total) || 0), delivery: text(o.delivery, 120), ttn: '',
    items: (o.items || []).map((p) => ({ id: text(p.id, 40), name: text(p.name, 300), qty: Number(p.qty) || 1, price: round2((Number(p.total) || 0) / (Number(p.qty) || 1)),
      ...(p.sku ? { article: text(p.sku, 120) } : {}), ...(httpUrl(p.photo) ? { photo: httpUrl(p.photo) } : {}) })),
    goods: (o.items || []).map((p) => ({ id: text(p.id, 40), name: text(p.name, 300), article: text(p.sku, 120), photo: httpUrl(p.photo) })), // довідник товарів (прив'язка до LP-CRM)
    ...(differs ? { recipient, recipient_phone: other } : { recipient: '', recipient_phone: '' }),
    pay_type: text(o.pay_title || o.pay_code, 120), pay_status: paid ? 'на сайті позначено оплаченим' : kind === 'cod' ? 'при отриманні' : '', paid: paid ? 1 : 0, pay_known: 1,
    address: text(o.address, 300), comment: text(o.note, 1000), dup_of: '',
    pay_kind: kind, pay_ref: text(o.transaction_id, 80), url: httpUrl(o.url),
  };
};

// ---------- пошук платежу (чисті функції — перевіряє tests/market-site.test.mjs) ----------
const rx = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const norm = (s) => String(s || '').toLowerCase().replace(/['’ʼ`"]/g, '');
const same = (a, b, d = 0.01) => Math.abs(a - b) <= d;
export function matchPay(o, txs) {
  const total = Number(o.total) || 0;
  if (!(total > 0)) return { state: '', tx: [] };
  const num = String(o.number || '');
  const has = new RegExp(`(?<![\\d.,/-])${rx(num)}(?![\\d]|[.,/-]\\d)`, 'i');
  const named = new RegExp(`(замовл|заказ|order|ihunt)[^\\d]{0,25}${rx(num)}(?!\\d|[.,/-]\\d)`, 'i');
  const ref = String(o.pay_ref || '');
  const day = String(o.created_at).slice(0, 10);
  const nameTo = new Date(Date.parse(`${day}T00:00:00Z`) + NAME_DAYS * 864e5).toISOString().slice(0, 10);
  const surname = norm(o.customer).split(/\s+/)[0] || '';
  const fits = (a) => same(a, total, 1) || (o.pay_kind === 'online' && !isTransfer(o.pay_type) && a < total && a >= total * (1 - FEE));
  const strong = [];
  const other = [];
  let maybe = null;
  for (const t of txs) {
    if (String(t.date).slice(0, 10) < day) continue;
    const byRef = ref.length >= 6 && new RegExp(`(?<![\\w])${rx(ref)}(?![\\w])`).test(t.purpose);
    const byNum = num && (num.length >= 4 ? has.test(t.purpose) : named.test(t.purpose));
    if ((byRef || byNum) && fits(t.amount)) { strong.push(t); continue; }
    if (byRef || (num && named.test(t.purpose))) { other.push(t); continue; }
    if (!maybe && surname.length >= 3 && same(t.amount, total) && String(t.date).slice(0, 10) <= nameTo
      && norm(`${t.payer_name} ${t.purpose}`).split(/[^\p{L}]+/u).includes(surname)) maybe = t;
  }
  if (strong.length) return { state: 'ok', tx: [strong[0]] };
  if (other.length) {
    const sum = round2(other.reduce((a, t) => a + t.amount, 0));
    return { state: fits(sum) ? 'ok' : 'sum', tx: other.slice(0, 10) }; // оплата частинами: разом виходить уся сума
  }
  return maybe ? { state: 'maybe', tx: [maybe] } : { state: '', tx: [] };
}

const parse = (v) => { try { const x = JSON.parse(v || '[]'); return Array.isArray(x) ? x : []; } catch { return []; } };
export const bankTx = (r) => parse(r.bank_tx);
// Фільтр «Оплата в банку» (SQL для списку): оплату при отриманні від покупця в банку не чекаємо.
export const BANK_SQL = {
  no: `(bank_state = '' AND pay_kind != 'cod' AND status_group != 3)`,
  check: `(bank_state IN ('sum', 'maybe'))`,
  ok: `(bank_state = 'ok')`,
};

export function mountMarketSite(app, { db, services = {}, onCron = () => {}, done, orderOf }) {
  const brief = (t) => ({ id: t.id, amount: t.amount, date: t.date });
  const save = (o, state, tx, by = '') => db.run(
    `UPDATE mp_orders SET bank_state = ?, bank_tx = ?, bank_sum = ?, bank_at = ?, bank_by = ? WHERE mp = 'site' AND account_id = ? AND id = ?`,
    [state, JSON.stringify(tx.map(brief)), round2(tx.reduce((a, t) => a + t.amount, 0)), nowIso(), by, o.account_id, o.id]);
  // Платежі, вже прив'язані до інших замовлень сайту, — вдруге не зараховуємо.
  async function usedBy(except) {
    const rows = await db.all(`SELECT account_id, id, bank_tx FROM mp_orders WHERE mp = 'site' AND bank_state = 'ok'`);
    return new Set(rows.filter((r) => !except.has(`${r.account_id}:${r.id}`)).flatMap((r) => bankTx(r).map((t) => t.id)));
  }

  // Звірка: нові платежі (від останнього перевіреного) + замовлення, які ще не перевіряли. Немає нового — один-два легкі запити.
  async function payStep() {
    if (!services.payments?.txFeed) return { skipped: 'оплати не підключено' };
    const since = new Date(Date.now() - OPEN_DAYS * 864e5).toISOString().slice(0, 10);
    const open = await db.all(`SELECT account_id, id, number, created_at, customer, total, pay_kind, pay_type, pay_ref, bank_state, bank_at, bank_by, bank_skip FROM mp_orders
      WHERE mp = 'site' AND created_at >= ? AND bank_state != 'ok' AND bank_by = ''`, [since]);
    const mark = (await db.get(`SELECT value FROM settings WHERE key = 'mp_site_bank'`))?.value;
    const last = Number(mark) || 0;
    const top = await services.payments.txTop();
    const fresh = mark !== undefined && top > last ? await services.payments.txFeed({ after: last, from: since }) : [];
    const cut = (o, list) => { const skip = parse(o.bank_skip); return skip.length ? list.filter((t) => !skip.includes(t.id)) : list; };
    const hot = open.filter((o) => !o.bank_at || matchPay(o, cut(o, fresh)).state);
    let found = 0;
    if (hot.length) {
      const from = hot.map((o) => String(o.created_at).slice(0, 10)).sort()[0];
      const used = await usedBy(new Set());
      const txs = (await services.payments.txFeed({ from })).filter((t) => !used.has(t.id));
      // спершу точні збіги: щоб «схожий» платіж не забрав чужий
      const res = hot.map((o) => ({ o, m: matchPay(o, cut(o, txs)) }));
      for (const x of res) if (x.m.state === 'ok') x.m.tx.forEach((t) => used.add(t.id));
      for (const x of res) {
        // платіж щойно зараховано іншому замовленню — шукаємо серед решти
        const m = x.m.state !== 'ok' && x.m.tx.some((t) => used.has(t.id)) ? matchPay(x.o, cut(x.o, txs.filter((t) => !used.has(t.id)))) : x.m;
        await save(x.o, m.state, m.tx);
        if (m.state && m.state !== x.o.bank_state) found++;
      }
    }
    if (mark === undefined || top !== last) await db.run(`INSERT INTO settings (key, value) VALUES ('mp_site_bank', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [String(top)]);
    return hot.length ? { checked: hot.length, found } : { skipped: open.length ? 'нових платежів немає' : 'немає замовлень, що чекають оплати' };
  }
  onCron('market-sitepay', 'Оплати замовлень сайту iHunt: пошук платежів в Opendatabot', payStep);

  // Платежі замовлення: прив'язані й схожі (та сама сума від дня замовлення) — для картки. Банківські дані — лише тим, хто працює з документами.
  const card = async (o, u) => {
    if (!can(u, 'docs.edit')) return { state: o.bank_state, by: o.bank_by, tx: bankTx(o), similar: [], limited: true };
    const ids = bankTx(o).map((t) => t.id);
    const tx = ids.length ? await services.payments.txByIds(ids) : [];
    let similar = [];
    if (o.bank_state !== 'ok') {
      const used = await usedBy(new Set());
      similar = (await services.payments.txFeed({ from: String(o.created_at).slice(0, 10), amount: o.total })).filter((t) => !used.has(t.id) && !ids.includes(t.id)).slice(0, 10);
    }
    return { state: o.bank_state, by: o.bank_by, tx, similar, connected: await services.payments.connected() };
  };
  app.get('/api/mp/site/pay', async (c) => {
    need(c, 'market.view');
    return c.json(await card(await orderOf({ mp: 'site', account: c.req.query('account'), id: c.req.query('id') }, c), c.get('user')));
  });
  // Менеджер підтвердив платіж (tx) або сказав «не той» (tx + no): тоді автоматика його більше не пропонує.
  app.put('/api/mp/site/pay', async (c) => {
    need(c, 'market.edit');
    need(c, 'docs.edit');
    const b = await c.req.json().catch(() => ({}));
    const o = await orderOf({ mp: 'site', account: b.account, id: b.id }, c);
    const [t] = await services.payments.txByIds([String(b.tx || '')]);
    if (!t) throw fail(404, 'Платіж не знайдено — оновіть сторінку.');
    const sum = Number(t.amount).toLocaleString('uk-UA');
    if (b.no) {
      const skip = [...new Set([...parse(o.bank_skip), t.id])].slice(-50);
      await db.run(`UPDATE mp_orders SET bank_skip = ? WHERE mp = 'site' AND account_id = ? AND id = ?`, [JSON.stringify(skip), o.account_id, o.id]);
      await save(o, '', []);
      await db.run(`UPDATE mp_orders SET bank_at = '' WHERE mp = 'site' AND account_id = ? AND id = ?`, [o.account_id, o.id]); // перевірити ще раз, вже без нього
      await done(c, o, 'pay', `платіж ${sum} грн від ${String(t.date).slice(0, 10)} — не від цього замовлення`);
    } else {
      if ((await usedBy(new Set([`${o.account_id}:${o.id}`]))).has(t.id)) throw fail(400, 'Цей платіж уже зараховано іншому замовленню сайту.');
      const skip = parse(o.bank_skip).filter((x) => x !== t.id);
      if (skip.length !== parse(o.bank_skip).length) await db.run(`UPDATE mp_orders SET bank_skip = ? WHERE mp = 'site' AND account_id = ? AND id = ?`, [JSON.stringify(skip), o.account_id, o.id]);
      const u = c.get('user');
      await save(o, 'ok', [t], text(u?.name || u?.login, 80) || 'менеджер');
      await done(c, o, 'pay', `підтверджено оплату: ${sum} грн від ${String(t.date).slice(0, 10)}`);
    }
    const next = await orderOf({ mp: 'site', account: o.account_id, id: o.id }, c);
    return c.json({ ...(await card(next, c.get('user'))), row: { bank_state: next.bank_state, bank_sum: next.bank_sum, bank_by: next.bank_by, bank_tx: bankTx(next) } });
  });
  return { payStep };
}
