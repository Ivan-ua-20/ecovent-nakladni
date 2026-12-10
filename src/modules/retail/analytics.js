// Рітейл → Аналітика: замовлення Розетки (кабінет постачальника) за період і такий самий попередній період.
// Сервер віддає компактні дані (замовлення з рядками товарів + довідник товарів з брендом і категорією),
// а браузер рахує показники й розбивки — так фільтри (кабінет, бренд, категорія, товар) працюють миттєво.
// Суми: ціна закупівлі для Розетки і РРЦ з довідника «Розетка: товари й ціни» (ціну продажу клієнту Розетка не передає).
// Категорія — з аналітики LP-CRM (товар Розетки прив'язаний до товару LP-CRM).
import { fail, need, kyivDay } from '../../core/common.js';

const NP_REFUSED = [102, 103, 108];
const MAX_DAYS = 366;
const DAY = 86400000;
const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

// Підсумок замовлення: ok — закрите (доставлено), refused — відмова / повернення, cancel — видалене, work — у роботі.
export function orderKind(o) {
  if (o.status === 'deleted') return 'cancel';
  if (o.status === 'delivery_refused' || o.return_ttn || o.ret_ttn || NP_REFUSED.includes(Number(o.tracking_code))) return 'refused';
  if (o.status === 'closed' || o.status === 'shipped_from_rozetka') return 'ok';
  return 'work';
}

export function mountRetailAnalytics(app, { db }) {
  app.get('/api/rzs/analytics', async (c) => {
    need(c, 'retail.view');
    const today = kyivDay();
    let to = isDay(c.req.query('to')) ? c.req.query('to') : today;
    let from = isDay(c.req.query('from')) ? c.req.query('from') : `${today.slice(0, 8)}01`;
    if (from > to) [from, to] = [to, from];
    const days = Math.round((Date.parse(to) - Date.parse(from)) / DAY) + 1;
    if (days > MAX_DAYS) throw fail(400, 'Задайте період не довший за рік.');
    const prevTo = addDays(from, -1);
    const prevFrom = addDays(prevTo, -(days - 1));
    const [orders, prods, accounts] = await Promise.all([
      db.all(`SELECT id, account_id, order_num, status, created_at, products, tracking_code, return_ttn, ret_ttn FROM rzs_orders
        WHERE created_at >= ? AND created_at < ? ORDER BY created_at`, [prevFrom, `${to} 99`]),
      db.all(`SELECT p.code, p.name, p.brand, p.purchase_price, p.rrp, p.stock, p.product_id, c.id AS cat_id, c.name AS cat
        FROM rzs_products p LEFT JOIN an_products a ON a.product_id = p.product_id LEFT JOIN an_categories c ON c.id = COALESCE(a.cat_manual, a.category_id)`)
        .catch(() => db.all(`SELECT code, name, brand, purchase_price, rrp, stock, product_id FROM rzs_products`)),
      db.all(`SELECT id, name FROM rzs_accounts ORDER BY name`),
    ]);
    const products = {};
    for (const p of prods) {
      products[p.code] = { name: p.name || p.code, brand: String(p.brand || '').trim(), cat: p.cat || '', cat_id: p.cat_id ?? null,
        purchase: Number(p.purchase_price) || 0, rrp: Number(p.rrp) || 0, stock: p.stock ?? null, mapped: !!p.product_id };
    }
    const rows = orders.map((o) => {
      let lines = [];
      try { lines = JSON.parse(o.products || '[]'); } catch { /* */ }
      return { id: o.id, num: o.order_num, a: o.account_id, d: String(o.created_at).slice(0, 10), st: o.status, k: orderKind(o),
        p: lines.map((x) => [String(x.supplierCode || '').trim(), Number(x.confirmedQuantity ?? x.quantity) || 0]).filter(([code]) => code) };
    });
    return c.json({ from, to, prevFrom, prevTo, accounts: accounts.map((a) => ({ id: a.id, name: a.name || `Кабінет ${a.id}` })), products, orders: rows });
  });
}
