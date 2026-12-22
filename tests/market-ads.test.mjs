// Маркетплейси → «Реклама»: кампанії Розетки (статистика за весь час), замовлення з реклами за період (по кампаніях і товарах),
// наша колонка «усі замовлення за період» (mp_orders, без скасованих), «немає доступу» — зрозумілий текст, доступ до магазину.
import assert from 'node:assert/strict';
import { openDb } from '../src/core/db-node.js';
import { migrate } from '../src/migrate.js';
import { createApp } from '../src/app.js';

const db = openDb(':memory:');
await migrate(db);
const now = new Date().toISOString();
await db.run(`INSERT INTO rz_accounts (id, name, username, password, token, token_at, active, created_at) VALUES (1, 'Ековент', 'u', 'p', 'tok', ?, 1, ?), (2, 'OneDay', 'u2', 'p', 'tok2', ?, 1, ?)`, [now, now, now, now]);
const ord = (id, day, items, group = 1) => db.run(`INSERT INTO mp_orders (mp, account_id, id, number, created_at, changed_at, status, status_name, customer, phone, total, items, status_group)
  VALUES ('rozetka', 1, ?, ?, ?, ?, '1', 'Нове', 'К', '380', 100, ?, ?)`, [id, id, `${day} 10:00:00`, `${day} 10:00:00`, JSON.stringify(items), group]);
await ord('o1', '2026-11-25', [{ id: '111', name: 'A', qty: 2, price: 100 }]);
await ord('o2', '2026-11-26', [{ id: '111', name: 'A', qty: 1, price: 100 }, { id: '222', name: 'B', qty: 1, price: 50 }]);
await ord('o3', '2026-11-26', [{ id: '111', name: 'A', qty: 1, price: 100 }], 3); // скасоване — не рахуємо
await ord('o4', '2026-11-10', [{ id: '111', name: 'A', qty: 1, price: 100 }]); // поза періодом
await ord('o6', '2026-11-24', [{ id: '222', name: 'B', qty: 1, price: 50 }]); // до старту реклами товару 222 (26.11) — не рахуємо
await ord('o8', '2026-11-26', [{ id: '444', name: 'Zenith', qty: 2, price: 4950, paid: 4250 }]); // промо Розетки — рахуємо фактичну ціну
// старий рядок без групи, але з кодом «Клієнт не оплатив» — теж не рахуємо; 9005 — замовлення з реклами, яке в нас уже скасоване
await db.run(`INSERT INTO mp_orders (mp, account_id, id, number, created_at, changed_at, status, status_name, customer, phone, total, items, status_group) VALUES
  ('rozetka', 1, 'o5', 'o5', '2026-11-26 11:00:00', '', '50', 'Клієнт не оплатив', 'К', '380', 100, '[{"id":"111","qty":1,"price":100}]', 0),
  ('rozetka', 1, '9005', '9005', '2026-11-26 12:00:00', '', '45', 'Скасовано покупцем', 'К', '380', 888, '[{"id":"999","qty":1,"price":888}]', 3)`);

const ok = (content) => new Response(JSON.stringify({ success: true, content }));
const seen = [];
const graphQ = [];
const puts = [];
const posts = [];
const fetchFn = async (url, opts = {}) => {
  const u = new URL(url);
  seen.push(u.pathname + u.search);
  if (opts.method === 'POST') {
    posts.push([u.pathname, JSON.parse(opts.body)]);
    if (u.pathname === '/raising-campaigns/create') return ok({ id: 777, title: JSON.parse(opts.body).title });
    if (u.pathname === '/raising-campaigns/10/copy') return ok({}); // без id — сервіс знайде кампанію за назвою
    if (u.pathname === '/raising-campaign-items/mass/create') return ok({ status: 0, is_completed: true, has_errors: true, result: [{ item_id: 6, error_reasons: ['Товар уже рекламується'] }] });
    return ok({});
  }
  if (u.pathname === '/items/search') {
    const name = u.searchParams.get('name');
    if (name) return ok({ items: [{ id: 5, name_ua: 'Осушувач Evoair Aquaquid', article: '03412', price: '9990.00', stock_quantity: 14, catalog_category: { category_id: 4630, name: 'Осушувачі' } },
      { id: 9, name_ua: 'Чайник', price: '500.00', catalog_category: { category_id: 1, name: 'Чайники' } }] }); // чайник — Розетка не відфільтрувала, сервіс відкине
    return ok({ items: [] });
  }
  if (u.pathname === '/catalog-categories/adv-min-tariff/4630') return ok({ min_tariff: '1.77' });
  if (u.pathname === '/raising-campaigns/recommended-bid-amount') return ok(u.searchParams.get('item_ids') === '5' ? { recommended_bid_amount: '8.50', do_recommend: true } : {}); // товари — через кому, як у кабінеті
  if (opts.method === 'PUT') { puts.push([u.pathname, JSON.parse(opts.body), opts.headers.Authorization]); return ok({ id: 1 }); }
  if (u.searchParams.get('x') === 'deny' || (u.hostname === 'api-seller.rozetka.com.ua' && globalThis.DENY)) return new Response(JSON.stringify({ success: false, errors: { message: 'access_denied', code: 1010, description: 'В доступі відмовлено' } }));
  if (u.pathname === '/raising-campaigns/search') return ok({ advertisingCampaigns: [
    { id: 10, title: 'Пилососи', start_date: '2026-09-22', end_date: '2029-09-22', daily_budget: 600, current_limit_budget: globalThis.LEFT10 ?? '120.50', status: 'active', type: 'CPC', is_editable: true, items_count: 2, statistics: { views: 1000, clicks: 50, money: '250.00', transactions: 5, cpo: '50.00', cpc: '5.00' } },
    { id: 11, title: 'Порожня', start_date: '2026-09-22', end_date: '2029-09-22', daily_budget: 100, status: 'active', items_count: 0, statistics: {} }], _meta: { pageCount: 1 } });
  if (u.pathname === '/promo-analytics/widgets/date-for-graph' && globalThis.GRAPH) {
    graphQ.push(Object.fromEntries(u.searchParams));
    assert.ok(u.searchParams.get('date_to') <= '2026-11-27', 'графік — лише до вчора');
    const camp = u.searchParams.get('campaign');
    const goods = u.searchParams.get('goods_id');
    const money = opts.headers?.Authorization === 'Bearer tok2' ? [] : goods === '222' ? [{ start_period: '2026-11-25', sum: '30.50' }] : camp === '10' ? [{ start_period: '2026-11-20', sum: '60.00' }, { start_period: '2026-11-21', sum: 80 }] : !camp ? [{ start_period: '2026-11-20', sum: '400' }] : [];
    return ok({ views: money.map((x) => ({ ...x, sum: 100 })), clicks: money.map((x) => ({ ...x, sum: 3 })), money });
  }
  if (u.pathname === '/balances/balance-ads') return ok({ balance: -176.59 });
  if (u.pathname === '/raising/common/adv-balance-credit-limit') return ok({ limit: 30000 });
  if (u.pathname === '/promo-analytics/order/search') {
    assert.equal(u.searchParams.get('order_created_from'), '2026-11-20');
    return ok({ advertisingOrders: [
      { order_id: 9001, order_status: 1, order_cost_with_discount: '200.00', campaign_id: 10, item_id: 111, created_at: '2026-11-25 10:00:00' },
      { order_id: 9002, order_status: 1, order_cost_with_discount: '50.00', campaign_id: 10, item_id: 222, created_at: '2026-11-26 10:00:00' },
      { order_id: 9003, order_status: 1, order_cost_with_discount: '70.00', campaign_id: 99, item_id: 333, created_at: '2026-11-26 10:00:00' },
      // не продажі: у Розетці «Клієнт не оплатив»; у Розетці ще «в обробці», але в нашій копії вже скасоване
      { order_id: 9004, order_status: 50, order_cost_with_discount: '999.00', campaign_id: 10, item_id: 111, created_at: '2026-11-26 10:00:00' },
      { order_id: 9005, order_status: 26, order_cost_with_discount: '888.00', campaign_id: 10, item_id: 222, created_at: '2026-11-26 12:00:00' }], _meta: { pageCount: 1 } });
  }
  if (u.pathname === '/item-comments/search') {
    seen.push(`comments ${u.searchParams.get('goodsId')}`);
    if (u.searchParams.get('goodsId') === '111') return ok({ itemComments: [{ id: 1, mark: 5 }, { id: 2, mark: 4 }, { id: 3, mark: 0 }, { id: 4, parent_id: 1, mark: 1 }], _meta: { totalCount: 3 } });
    return ok({ itemComments: [], _meta: { totalCount: 0 } });
  }
  if (u.pathname === '/raising-campaign-items/search') {
    const cid = u.searchParams.get('campaign_id');
    if (cid === '11') return ok({ advertisingCampaignItems: [], _meta: { pageCount: 1 } });
    return ok({ advertisingCampaignItems: [
      { id: 1, campaign_id: 10, item_id: 111, max_day_money: '6.50', status: 'active', stat: { clicks: 30, views: 600, money: '150.00', transactions: 3, cpo: '50.00', cpc: '5.00' }, is_editable: true,
        item: { id: 111, name_ua: 'Пилосос білий', article: '71526 V200', price: '9499.00', price_old: '11100.00', photo_preview: 'https://x/1.jpg', url: 'https://rozetka.com.ua/111/p111', catalog_category: { name: 'Пилососи' }, stock_quantity: 100, sell_status: 'available' }, rate: { min: '1.70', current: '6.50' } },
      { id: 2, campaign_id: 10, item_id: 222, max_day_money: '5.50', status: 'active', start_date: '2026-11-26 00:00:00', stat: { clicks: 20, views: 400, money: '100.00', transactions: 2, cpo: '50.00', cpc: '5.00' }, is_editable: true,
        item: { id: 222, name: 'Пилосос сірий', price: '9499.00' }, rate: { min: '1.70', current: '5.50' } }, ...(globalThis.ADDED || [])], _meta: { pageCount: 1 } });
  }
  if (u.pathname === '/raising-campaigns/10') return ok({ id: 10, title: 'Пилососи', start_date: '2026-09-22', end_date: '2029-09-22', daily_budget: 600, current_limit_budget: globalThis.LEFT10 ?? '120.50', status: 'active', statistics: { views: 1000, clicks: 50, money: '250.00', transactions: 5, cpo: '50.00', cpc: '5.00' } });
  return new Response('{}', { status: 404 });
};
let NOW = Date.parse('2026-11-28T10:00:00Z');
const shared = { clock: () => NOW };
const mk = () => createApp({ db, fetchFn, shared });
const setup = await mk().request('/api/auth/setup', { method: 'POST', body: JSON.stringify({ login: 'owner', password: 'secret123' }), headers: { 'Content-Type': 'application/json' } });
const H = { 'Content-Type': 'application/json', Cookie: setup.headers.get('set-cookie').split(';')[0] };
const req = async (path, headers = H) => { const r = await mk().request(path, { headers }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
const P = 'from=2026-11-20&to=2026-11-27';

// ---------- кампанії ----------
// знімки на початок періоду (20.11): кампанія 10 — 100 ₴, оголошення 1 — 40 ₴
await db.run(`INSERT INTO mp_ads_snap (account_id, kind, ref_id, day, campaign_id, money, clicks, views, orders, at) VALUES (1, 'c', 10, '2026-11-20', NULL, 100, 10, 200, 1, ''), (1, 'i', 1, '2026-11-20', 10, 40, 5, 100, 0, '')`);
let r = await req(`/api/mp/ads/campaigns?account=1&${P}`);
assert.equal(r.status, 200, JSON.stringify(r.j));
assert.deepEqual([r.j.balance, r.j.limit, r.j.campaigns.length], [-176.59, 30000, 2]);
const k = r.j.campaigns[0];
assert.deepEqual([k.budget, k.left_today, k.stat.views, k.stat.clicks, k.stat.money, k.stat.orders, k.items], [600, 120.5, 1000, 50, 250, 5, 2]);
assert.deepEqual(k.period, { ad_orders: 2, ad_sum: 250, drr: 60 }, 'з реклами за період — лише цієї кампанії; ДРР = витрати за період / сума');
assert.deepEqual(r.j.ad_not_sale, { orders: 2, sum: 1887 }, 'скасовані / не оплачені з реклами — не рахуємо, показуємо окремо');
assert.deepEqual(k.spend, { today: 479.5, yesterday: null, period: 150 }, 'сьогодні: бюджет − залишок; період: знімок кінця − знімок початку');
assert.equal(r.j.history_since, '2026-11-20');
assert.equal(r.j.campaigns[1].spend.period, null, 'немає знімка на початок періоду — невідомо');
assert.ok(await db.get(`SELECT 1 FROM mp_ads_snap WHERE account_id = 1 AND kind = 'c' AND ref_id = 10 AND day = '2026-11-28'`), 'знімок за сьогодні');
r = await req(`/api/mp/ads/campaign-orders?account=1&${P}&ids=10,11`);
assert.deepEqual(r.j.campaigns, { 10: { orders: 2, sum: 350 }, 11: { orders: 0, sum: 0 } }, 'без дати старту кампанії — товар без своєї дати рахується з «з»');
r = await req(`/api/mp/ads/campaign-orders?account=1&${P}&ids=10,11&starts=10:2026-09-22,11:2026-09-22`);
assert.deepEqual(r.j.campaigns, { 10: { orders: 3, sum: 450 }, 11: { orders: 0, sum: 0 } }, 'від старту реклами (22.09), не від «з»: і замовлення 10.11; кожне один раз, без скасованих');
// загальна аналітика списку: усі замовлення магазину за період і замовлення товарів у рекламі (111, 222 — у кампанії 10), лише продажі
r = await req(`/api/mp/ads/shop-orders?account=1&${P}&ids=10,11`);
assert.equal(r.status, 200, JSON.stringify(r.j));
assert.deepEqual([r.j.goods, r.j.missing, r.j.all, r.j.ad], [2, 0, { orders: 4, sum: 8900 }, { orders: 3, sum: 400 }],
  'усі: o1 200 + o2 150 + o6 50 + o8 8500 (промо-ціна); у рекламі — лише 111 і 222; без скасованих і поза періодом');

// бюджет на день вичерпано: час першого знімка з залишком ≤ 0 (точно — бачили перехід з > 0)
assert.equal(k.exhausted, null);
globalThis.LEFT10 = '-2.10'; NOW = Date.parse('2026-11-28T12:15:00Z');
r = await req(`/api/mp/ads/campaigns?account=1&${P}`);
assert.deepEqual(r.j.campaigns[0].exhausted, { at: '2026-11-28T12:15:00.000Z', exact: true });
NOW = Date.parse('2026-11-28T12:30:00Z');
r = await req(`/api/mp/ads/campaigns/10?account=1&${P}`);
assert.deepEqual(r.j.campaign.exhausted, { at: '2026-11-28T12:15:00.000Z', exact: true }, 'у кампанії — той самий час, не переписується');
assert.deepEqual(r.j.items.map((x) => [x.id, x.stock, x.sell_status]), [[1, 100, 'available'], [2, null, '']], 'наявність товару — для підпису «В наявності / Немає»');
globalThis.LEFT10 = '50'; r = await req(`/api/mp/ads/campaigns?account=1&${P}`);
assert.equal(r.j.campaigns[0].exhausted, null, 'бюджет підняли — позначку знято');
globalThis.LEFT10 = undefined; NOW = Date.parse('2026-11-28T10:00:00Z');

// «Весь час»: період з дня старту реклами — витрати за період = за весь час (на старті 0)
r = await req(`/api/mp/ads/campaigns?account=1&from=2024-01-01&to=2026-11-28`);
assert.deepEqual(r.j.campaigns.map((x) => x.spend.period), [250, 0], 'весь час — витрати від старту');
// «Аналітика»: витрати на рекламу за період зі знімків (без запитів до Розетки)
let sp = await req(`/api/mp/ads/spend?from=2026-11-20&to=2026-11-28`);
assert.equal(sp.status, 200, JSON.stringify(sp.j));
assert.equal(sp.j.total, 150, 'кінець (останній знімок сьогодні) − початок (20.11)');
sp = await req(`/api/mp/ads/spend?from=2024-01-01&to=2026-11-28`);
assert.equal(sp.j.total, 250, 'весь час');

// відгуки на товар 111: 3 (оцінки 5, 4, без оцінки), один за період
await db.run(`INSERT INTO mp_reviews (mp, account_id, id, goods_id, mark, created_at) VALUES ('rozetka', 1, 'r1', '111', 5, '2026-11-25 10:00:00'), ('rozetka', 1, 'r2', '111', 4, '2026-10-01 10:00:00'), ('rozetka', 1, 'r3', '111', 0, '2026-09-01 10:00:00'), ('rozetka', 2, 'r4', '111', 1, '2026-11-25 10:00:00')`);
// «вчора» (27.11): кампанія — бюджет − залишок на кінець дня (знімок о 23:45); товари — знімки вчора пізні (вдень),
// тож витрати кампанії за вчора (учорашній бюджет 500 − 20 = 480) розподілено пропорційно до витрат товарів між знімками (30 : 10)
await db.run(`INSERT INTO mp_ads_snap (account_id, kind, ref_id, day, campaign_id, money, clicks, views, orders, at, last_money, last_left, last_at, last_budget) VALUES
  (1, 'c', 10, '2026-11-27', NULL, 90, 0, 0, 0, '2026-11-27T10:00:00Z', 230, 20, '2026-11-27T21:45:00Z', 500),
  (1, 'i', 1, '2026-11-27', 10, 120, 0, 0, 0, '2026-11-27T10:00:00Z', 150, NULL, '2026-11-27T21:45:00Z', NULL),
  (1, 'i', 2, '2026-11-27', 10, 90, 0, 0, 0, '2026-11-27T10:00:00Z', 100, NULL, '2026-11-27T21:45:00Z', NULL)`);
// ---------- товари кампанії ----------
r = await req(`/api/mp/ads/campaigns/10?account=1&${P}`);
assert.equal(r.status, 200, JSON.stringify(r.j));
const [a, b] = r.j.items;
assert.deepEqual([a.name, a.rate, a.rate_min, a.price, a.price_old, a.stat.clicks], ['Пилосос білий', 6.5, 1.7, 9499, 11100, 30]);
assert.deepEqual(a.period, { ad_orders: 1, ad_sum: 200, orders: 3, qty: 4, sum: 400, p_orders: 2, p_sum: 300 },
  'від старту реклами (кампанія — з 22.09, у товару своєї дати немає) — і замовлення 10.11, хоч період з 20.11; за період — лише з 20.11');
assert.deepEqual([r.j.items[1].period.orders, r.j.items[1].period.p_orders, r.j.items[1].period.p_sum], [1, 2, 100], 'за період — від початку періоду (24.11), від старту реклами — з 26.11');
assert.deepEqual(r.j.ad_not_sale, { orders: 2, sum: 1887 }, 'у кампанії — не продажі з реклами окремо');
// перший знімок товарів сьогодні зроблено вдень (неповний) — точні витрати кампанії за сьогодні (600 − 120,5 = 479,5)
// розподілено між товарами: від першого знімка ще 0, тож пропорційно до витрат за весь час (150 : 100)
assert.deepEqual(a.spend, { today: 287.7, today_from: '2026-11-28T12:30:00.000Z', today_est: true, period: 110, period_clicks: 25, yesterday: 360, yesterday_est: true }, 'оголошення: сьогодні — розподіл витрат кампанії, за період — різниця знімків');
assert.deepEqual([b.spend.today, b.spend.today_est, b.spend.period, b.spend.yesterday], [191.8, true, 100, 120], 'реклама товару почалась у межах періоду — витрати за період = за весь час');
assert.deepEqual([a.since, b.since], ['2026-09-22', '2026-11-26'], 'замовлення товару — від старту його реклами (немає дати — від старту кампанії), не від дати «з»');
assert.deepEqual([a.days, b.days.d3], [{ today: { orders: 0, sum: 0 }, yesterday: { orders: 0, sum: 0 }, d3: { orders: 1, sum: 100 } }, { orders: 1, sum: 50 }],
  'по днях: сьогодні (28.11), вчора, 3 дні (26–28.11) — лише продажі');
// усі наші замовлення товару за весь час (лише продажі): 111 — o1, o2, o3(скас.), o4(10.11), o5(не оплатив) → o1, o2, o4; 222 — o2, o6
let ao = await req(`/api/mp/ads/all-orders?account=1&goods=111,222,333`);
assert.deepEqual(ao.j, { from: '2026-11-10', values: { 111: { orders: 3, qty: 4, sum: 400 }, 222: { orders: 2, qty: 2, sum: 100 }, 333: { orders: 0, qty: 0, sum: 0 } } },
  'за весь час — без скасованих; не залежить від періоду й старту реклами');
assert.deepEqual((await req(`/api/mp/ads/all-orders?account=1&goods=444`)).j.values[444], { orders: 1, qty: 2, sum: 8500 }, 'сума — за промо-ціною (paid), а не звичайною');
// відгуки — на картці товару Розетки за весь час (окремий запит, кеш)
let rv = await req(`/api/mp/ads/reviews?account=1&goods=111,222,abc`);
assert.deepEqual(rv.j.values, { 111: { all: 3, avg: 4.5 }, 222: { all: 0, avg: null } }, 'усього з Розетки; середня — з оцінкою, без відповідей');
const nC = seen.filter((x) => x.startsWith('comments')).length;
rv = await req(`/api/mp/ads/reviews?account=1&goods=111`);
assert.deepEqual([rv.j.values[111].all, seen.filter((x) => x.startsWith('comments')).length], [3, nC], 'повторно — з кешу');
assert.deepEqual(r.j.campaign.spend, { today: 479.5, yesterday: 480, period: 150 }, 'кампанія вчора: учорашній бюджет (500, тепер 600) − залишок на кінець дня');
assert.deepEqual([b.name, b.period.orders, b.period.ad_orders], ['Пилосос сірий', 1, 1]);

// ---------- витрати за минулі дні — з графіка «Аналітика реклами» Розетки ----------
globalThis.GRAPH = true;
await db.run(`DELETE FROM mp_ads_snap WHERE kind = 'c' AND ref_id = 10 AND day = '2026-11-20'`);
r = await req(`/api/mp/ads/campaigns/10?account=1&${P}`);
assert.deepEqual(r.j.campaign.spend, { today: 479.5, yesterday: 480, period: 140 }, 'немає знімка на початок — минулі дні з графіка Розетки (період до вчора)');
assert.deepEqual(graphQ.at(-1), { date_from: '2026-11-20', date_to: '2026-11-27', interval: 'day', campaign: '10' });
r = await req(`/api/mp/ads/campaigns/10?account=1&from=2026-11-20&to=2026-11-28`);
assert.equal(r.j.campaign.spend.period, 619.5, 'період із сьогодні: минулі дні + сьогодні (бюджет − залишок)');
r = await req(`/api/mp/ads/past-spend?account=1&from=2026-11-22&to=2026-11-28&campaign=10&goods=222,abc`);
assert.equal(r.status, 200, JSON.stringify(r.j));
assert.deepEqual([r.j.upto, r.j.today, r.j.values], ['2026-11-27', '2026-11-28', { 222: { money: 30.5, clicks: 3 } }], 'товар кампанії — фільтр goods_id');
assert.deepEqual(graphQ.at(-1), { date_from: '2026-11-22', date_to: '2026-11-27', interval: 'day', campaign: '10', goods_id: '222' });
r = await req(`/api/mp/ads/past-spend?account=1&from=2026-11-28&to=2026-11-28&ids=10,11`);
assert.deepEqual(r.j.values, { 10: { money: 0, clicks: 0 }, 11: { money: 0, clicks: 0 } }, 'лише сьогодні — без запитів до графіка');
const nG = graphQ.length;
r = await req(`/api/mp/ads/past-spend?account=1&from=2026-11-22&to=2026-11-28&campaign=10&goods=222`);
assert.equal(graphQ.length, nG, 'минулі дні — з кешу');
sp = await req(`/api/mp/ads/spend?from=2026-11-20&to=2026-11-28`);
assert.equal(sp.j.total, 400, 'Аналітика: графік магазину (минулі дні) + сьогодні зі знімків');
assert.deepEqual(graphQ.at(-1), { date_from: '2026-11-20', date_to: '2026-11-27', interval: 'day' });
sp = await req(`/api/mp/ads/spend?from=2024-01-01&to=2026-11-28`);
assert.equal(graphQ.at(-1).date_from, '2026-09-22', 'весь час — з першого старту кампаній, не з 2024 року');
globalThis.GRAPH = false;

// ---------- немає доступу; чужий магазин ----------
globalThis.DENY = true;
r = await req(`/api/mp/ads/campaigns?account=2&${P}`);
assert.equal(r.status, 403);
assert.match(r.j.error, /Немає доступу до реклами магазину «OneDay».*Менеджери/);
globalThis.DENY = false;
await mk().request('/api/users', { method: 'POST', headers: H, body: JSON.stringify({ login: 'man', password: 'pass1234', role: 'manager' }) });
await db.run(`UPDATE users SET access = ? WHERE login = 'man'`, [JSON.stringify({ b2b: 'none', retail: 'none', market: 'view', returns: 'none', shops: ['rozetka:1'], tg: [] })]);
const lm = await mk().request('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ login: 'man', password: 'pass1234' }) });
const M = { 'Content-Type': 'application/json', Cookie: lm.headers.get('set-cookie').split(';')[0] };
assert.equal((await req(`/api/mp/ads/campaigns?account=2&${P}`, M)).status, 403, 'чужий магазин');
assert.equal((await req(`/api/mp/ads/campaigns?account=1&${P}`, M)).status, 200, 'свій магазин — перегляд');
assert.ok(!seen.some((s) => /pause-|finish-|update|\/create/.test(s.split('?')[0])), 'лише читання');

// ---------- керування: пауза / запуск, бюджет, ставка, пауза оголошення ----------
const post = async (path, body, headers = H) => { const r = await mk().request(path, { method: 'POST', headers, body: JSON.stringify(body) }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
assert.equal((await post('/api/mp/ads/campaigns/10/status', { account: 1, status: 'paused' }, M)).status, 403, 'перегляд — без змін');
r = await post('/api/mp/ads/campaigns/10/status', { account: 1, status: 'paused', title: 'Пилососи' });
assert.equal(r.status, 200, JSON.stringify(r.j));
assert.deepEqual(puts.at(-1).slice(0, 2), ['/raising-campaigns/10', { id: 10, status: 0 }]);
await post('/api/mp/ads/campaigns/10/status', { account: 1, status: 'active' });
assert.deepEqual(puts.at(-1)[1], { id: 10, status: 1 });
// завершити назавжди — окрема команда Розетки, не зміна статусу
assert.equal((await post('/api/mp/ads/campaigns/10/status', { account: 1, status: 'finished' }, M)).status, 403);
r = await post('/api/mp/ads/campaigns/10/status', { account: 1, status: 'finished', title: 'Пилососи' });
assert.equal(r.status, 200, JSON.stringify(r.j));
assert.deepEqual(puts.at(-1).slice(0, 2), ['/raising-campaigns/finish-campaign/10', {}]);
assert.match((await post('/api/mp/ads/campaigns/10/budget', { account: 1, budget: 0 })).j.error, /від 1/);
await post('/api/mp/ads/campaigns/10/budget', { account: 1, budget: '750,5' });
assert.deepEqual(puts.at(-1), ['/raising-campaigns/10', { id: 10, title: 'Пилососи', daily_budget: 750.5, start_date: '2026-09-22', end_date: '2029-09-22' }, 'Bearer tok']);
// ставка: межі (мін. 1.70, не більше бюджету 600), оголошення — як у Розетці, змінено лише ставку
assert.match((await post('/api/mp/ads/items/1', { account: 1, campaign: 10, rate: 1 })).j.error, /мінімальну \(1\.7 грн\)/);
assert.match((await post('/api/mp/ads/items/1', { account: 1, campaign: 10, rate: 700 })).j.error, /бюджет кампанії на день \(600 грн\)/);
NOW = Date.parse('2026-11-28T13:05:00Z');
r = await post('/api/mp/ads/items/1', { account: 1, campaign: 10, rate: '7,25' });
assert.equal(r.status, 200, JSON.stringify(r.j));
let [path, body] = puts.at(-1);
assert.equal(path, '/raising-campaign-items/1');
assert.deepEqual([body.id, body.item_id, body.max_day_money, body.rate.current, body.rate.min, body.status], [1, 111, 7.25, 7.25, '1.70', 1]);
// історія ставки: перше спостереження (перегляд о 12:30) → зміна через сервіс (хто) → Розетка віддає 6,50 — змінили в кабінеті (помічено)
NOW = Date.parse('2026-11-28T13:10:00Z');
let rh = (await req(`/api/mp/ads/campaigns/10?account=1&${P}`)).j.items.find((x) => x.id === 1).rate_hist;
assert.deepEqual(rh.map((h) => [h.at.slice(11, 16), h.prev, h.rate, h.by]), [['13:10', 7.25, 6.5, ''], ['13:05', 6.5, 7.25, 'owner'], ['12:30', null, 6.5, '']]);
await req(`/api/mp/ads/campaigns/10?account=1&${P}`);
assert.equal((await db.get(`SELECT COUNT(*) AS n FROM mp_ads_rates WHERE ad_id = 1`)).n, 3, 'без змін — нових записів немає');
// список кампаній: «Ставки змінено» — остання зміна ставки товарів кампанії (перше спостереження не рахується)
{
  const rc = (await req(`/api/mp/ads/campaigns?account=1&${P}`)).j.campaigns.find((x) => x.id === 10).rates_changed;
  assert.deepEqual([rc.at.slice(11, 16), rc.n, rc.by, rc.prev, rc.rate], ['13:10', 1, '', 7.25, 6.5], 'остання зміна — у кабінеті Розетки, 7,25 → 6,5');
  assert.equal((await req(`/api/mp/ads/campaigns?account=1&status=exhausted&${P}`)).status, 200, 'фільтр «бюджет закінчився» — ті самі активні кампанії');
}
NOW = Date.parse('2026-11-28T10:00:00Z');
await post('/api/mp/ads/items/2', { account: 1, campaign: 10, status: 'paused' });
[path, body] = puts.at(-1);
assert.deepEqual([path, body.status, body.max_day_money], ['/raising-campaign-items/2', 0, '5.50'], 'пауза — ставка без змін');
assert.equal((await post('/api/mp/ads/items/999', { account: 1, campaign: 10, rate: 5 })).status, 404);
const log = await db.all(`SELECT action FROM audit_log WHERE kind = 'rz-ads' ORDER BY id`);
assert.ok(log.some((x) => /призупинено/.test(x.action)) && log.some((x) => /бюджет на день 600 → 750\.5/.test(x.action)) && log.some((x) => /ставка 6\.5 → 7\.25/.test(x.action)), 'журнал змін');


// ---------- групово: одна ставка / ±% / пауза для обраних ----------
puts.length = 0;
r = await post('/api/mp/ads/items-bulk', { account: 1, campaign: 10, ids: [1, 2], rate: 1 });
assert.equal(r.status, 200, JSON.stringify(r.j));
assert.deepEqual(puts.map((p) => [p[0], p[1].max_day_money]), [['/raising-campaign-items/1', 1.7], ['/raising-campaign-items/2', 1.7]], 'нижче мінімальної — піднято до мінімальної');
assert.equal(r.j.notes.length, 2);
puts.length = 0;
r = await post('/api/mp/ads/items-bulk', { account: 1, campaign: 10, ids: [1, 2], pct: 10 });
assert.deepEqual(puts.map((p) => p[1].max_day_money), [7.15, 6.05], '+10% від поточної кожного');
puts.length = 0;
r = await post('/api/mp/ads/items-bulk', { account: 1, campaign: 10, ids: [2, 999], status: 'paused' });
assert.deepEqual([r.j.done, r.j.failed.map((f) => f.id), puts[0][1].status], [[2], [999], 0]);
assert.equal((await post('/api/mp/ads/items-bulk', { account: 1, campaign: 10, ids: [1], pct: 10 }, M)).status, 403);
// «Зберегти всі зміни»: різні ставки кількох товарів одним запитом
puts.length = 0;
assert.equal((await post('/api/mp/ads/items-bulk', { account: 1, campaign: 10, rates: { 1: '8', 2: 'abc' } })).status, 400, 'не число — нічого не зберігаємо');
assert.equal(puts.length, 0);
r = await post('/api/mp/ads/items-bulk', { account: 1, campaign: 10, rates: { 1: '8,5', 2: 6.25 } });
assert.equal(r.status, 200, JSON.stringify(r.j));
assert.deepEqual(puts.map((p) => [p[0], p[1].max_day_money]), [['/raising-campaign-items/1', 8.5], ['/raising-campaign-items/2', 6.25]], 'кожному — своя ставка');
assert.deepEqual(r.j.done, [1, 2]);
assert.equal((await post('/api/mp/ads/items-bulk', { account: 1, campaign: 10, rates: { 1: 9 } }, M)).status, 403, 'перегляд — не змінює');

// ---------- створення й редагування кампаній, товари в кампанію ----------
assert.equal((await post('/api/mp/ads/campaigns', { account: 1, title: 'Нова', budget: 500, start: '2026-12-01', end: '2029-12-01' }, M)).status, 403, 'перегляд — не створює');
assert.match((await post('/api/mp/ads/campaigns', { account: 1, title: 'Нова', budget: 500, start: '2026-11-01', end: '2029-12-01' })).j.error, /минулому/);
assert.match((await post('/api/mp/ads/campaigns', { account: 1, title: 'Нова', budget: 500, start: '2026-12-01', end: '2026-11-30' })).j.error, /пізніше/);
r = await post('/api/mp/ads/campaigns', { account: 1, title: '  Осушувачі   зима ', budget: '500', start: '2026-12-01', end: '2029-12-01' });
assert.deepEqual([r.status, r.j.id], [200, 777], JSON.stringify(r.j));
assert.deepEqual(posts.at(-1), ['/raising-campaigns/create', { title: 'Осушувачі зима', start_date: '2026-12-01', end_date: '2029-12-01', daily_budget: 500, is_external: false }]);
r = await post('/api/mp/ads/campaigns', { account: 1, title: 'Порожня', budget: 100, start: '2026-12-01', end: '2029-12-01', copy_from: 10 });
assert.deepEqual([r.j.id, posts.at(-1)[0]], [11, '/raising-campaigns/10/copy'], 'копія — id знайдено за назвою');
r = await post('/api/mp/ads/campaigns/10/edit', { account: 1, title: 'Пилососи PRO', budget: 650, end: '2029-10-01', start: '2027-01-01' });
assert.equal(r.status, 200, JSON.stringify(r.j));
assert.deepEqual(puts.at(-1).slice(0, 2), ['/raising-campaigns/10', { id: 10, title: 'Пилососи PRO', daily_budget: 650, start_date: '2026-09-22', end_date: '2029-10-01' }], 'кампанія вже йде — початок не змінюємо');
assert.match((await db.get(`SELECT action FROM audit_log WHERE kind = 'rz-ads' ORDER BY id DESC LIMIT 1`)).action, /назва «Пилососи» → «Пилососи PRO», бюджет 600 → 650 грн, кінець 2029-09-22 → 2029-10-01/);
// пошук товарів: Розетка повернула зайве — лишаємо лише збіги
r = await req('/api/mp/ads/goods?account=1&q=evoair');
assert.deepEqual(r.j.items.map((x) => [x.id, x.category_id, x.price]), [['5', 4630, 9990]]);
assert.deepEqual((await req('/api/mp/ads/goods?account=1&q=e')).j.items, [], 'короткий запит — нічого');
r = await req('/api/mp/ads/bid?account=1&categories=4630&items=5&rate=9');
assert.deepEqual(r.j, { min: 1.77, recommended: 8.5 });
// товари в кампанію пакетом
assert.match((await post('/api/mp/ads/campaigns/10/items', { account: 1, items: [{ item_id: 5, category_id: 4630 }], rate: 900 })).j.error, /бюджет кампанії/);
r = await post('/api/mp/ads/campaigns/10/items', { account: 1, items: [{ item_id: 5, category_id: 4630, name: 'Осушувач' }, { item_id: 6, category_id: 4630 }, { item_id: 7 }], rate: '9', end: '2029-01-01' });
assert.equal(r.status, 200, JSON.stringify(r.j));
assert.deepEqual([r.j.sent, r.j.has_errors, r.j.errors], [2, true, [{ item_id: 6, error: 'Товар уже рекламується' }]], 'без категорії — не надсилаємо; помилки Розетки — по товарах');
assert.deepEqual(posts.at(-1), ['/raising-campaign-items/mass/create', { campaign_id: 10, start_date: '2026-11-28', end_date: '2029-01-01', max_day_money: 9, forced: false,
  items: [{ item_id: 5, item_photo: '', categories: [{ category_id: 4630, price: 9 }] }, { item_id: 6, item_photo: '', categories: [{ category_id: 4630, price: 9 }] }] }]);
assert.equal((await post('/api/mp/ads/campaigns/10/items', { account: 1, items: [{ item_id: 5, category_id: 4630 }], rate: 9 }, M)).status, 403);
// завершити рекламу товарів
r = await post('/api/mp/ads/items-bulk', { account: 1, campaign: 10, ids: [1, 2], complete: true });
assert.deepEqual([r.j.done, puts.at(-1).slice(0, 2)], [[1, 2], ['/raising-campaign-items/mass/to-complete', { items_id: [1, 2] }]]);

// ---------- історія змін реклами ----------
let hs = await req('/api/mp/ads/history?account=1&campaign=10');
assert.equal(hs.status, 200, JSON.stringify(hs.j));
assert.ok(hs.j.rows.some((r) => r.source === 'service' && r.who === 'owner' && /Пилосос білий: ставка 6\.5 → 7\.25/.test(r.what)), 'зміна ставки через сервіс — хто й що');
assert.ok(hs.j.rows.some((r) => r.source === 'rozetka' && r.what === 'Пилосос білий: ставка 7.25 → 6.5'), 'зміна в кабінеті Розетки — з назвою товару');
assert.ok(!hs.j.rows.some((r) => /^реклама/.test(r.what)), 'без службового префікса');
assert.ok(hs.j.rows.every((r, i, a) => !i || a[i - 1].at >= r.at), 'новіші першими');
const all = (await req('/api/mp/ads/history?account=1')).j.rows;
assert.ok(all.some((r) => /створено кампанію «Осушувачі зима»/.test(r.what)) && all.length >= hs.j.rows.filter((r) => r.source === 'service').length, 'магазин — усі кампанії');
assert.equal((await req('/api/mp/ads/history?account=2', M)).status, 403, 'чужий магазин');

// ---------- прибрати товари зі списку сервісу ----------
assert.equal((await post('/api/mp/ads/hide', { account: 1, campaign: 10, ids: [2], rozetka: 'pause' }, M)).status, 403, 'перегляд — не прибирає');
r = await post('/api/mp/ads/hide', { account: 1, campaign: 10, ids: [2], rozetka: 'pause' });
assert.deepEqual([r.status, r.j.done], [200, [2]], JSON.stringify(r.j));
assert.deepEqual([puts.at(-1)[0], puts.at(-1)[1].status], ['/raising-campaign-items/2', 0], 'у Розетці — на паузу');
let cv = (await req(`/api/mp/ads/campaigns/10?account=1&${P}`)).j.items;
assert.deepEqual(cv.map((x) => [x.id, x.hidden]), [[1, false], [2, true]]);
r = await post('/api/mp/ads/hide', { account: 1, campaign: 10, ids: [1], rozetka: 'complete' });
assert.deepEqual(puts.at(-1).slice(0, 2), ['/raising-campaign-items/mass/to-complete', { items_id: [1] }], 'завершити рекламу');
const nPut = puts.length;
await post('/api/mp/ads/hide', { account: 1, campaign: 10, ids: [1, 2], back: true });
assert.equal(puts.length, nPut, 'повернути — без змін у Розетці');
cv = (await req(`/api/mp/ads/campaigns/10?account=1&${P}`)).j.items;
assert.deepEqual(cv.map((x) => x.hidden), [false, false]);
assert.ok((await req('/api/mp/ads/history?account=1&campaign=10')).j.rows.some((x) => /прибрано зі списку сервісу товарів: 1 \(у Розетці — на паузу\)/.test(x.what)), 'в історії змін');

// ---------- фон: знімки службовим входом ----------
await db.run(`DELETE FROM mp_ads_snap WHERE day = '2026-11-28'`);
await db.run(`INSERT INTO settings (key, value) VALUES ('cron_key', 'ck') ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
const cr = await (await mk().request('/api/cron/run/market-ads', { method: 'POST', headers: { 'X-Cron-Key': 'ck' } })).json();
assert.ok(!cr.error, JSON.stringify(cr));
assert.equal((await db.get(`SELECT COUNT(*) AS n FROM mp_ads_snap WHERE day = '2026-11-28' AND kind = 'i' AND account_id = 1`)).n, 2, 'знімки оголошень фоном');

// ---------- ліміт записів D1: останній знімок дня переписується лише коли треба ----------
const c10 = async () => ({ ...(await db.get(`SELECT last_at, last_left, last_budget FROM mp_ads_snap WHERE account_id = 1 AND kind = 'c' AND ref_id = 10 AND day = '2026-11-28'`)) });
const runCron = async () => { const x = await (await mk().request('/api/cron/run/market-ads', { method: 'POST', headers: { 'X-Cron-Key': 'ck' } })).json(); assert.ok(!x.error, JSON.stringify(x)); };
assert.deepEqual(await c10(), { last_at: '2026-11-28T10:00:00.000Z', last_left: 120.5, last_budget: 600 }, 'перший знімок дня — одразу з залишком і бюджетом');
NOW = Date.parse('2026-11-28T10:03:00Z'); await runCron();
assert.equal((await c10()).last_at, '2026-11-28T10:00:00.000Z', 'нічого не змінилось — рядок не переписуємо');
globalThis.LEFT10 = '100'; NOW = Date.parse('2026-11-28T10:06:00Z'); await runCron();
assert.equal((await c10()).last_left, 120.5, 'змінилось, але минуло < 9 хв — чекаємо');
NOW = Date.parse('2026-11-28T10:10:00Z'); await runCron();
assert.deepEqual([(await c10()).last_at, (await c10()).last_left], ['2026-11-28T10:10:00.000Z', 100], 'змінилось і минуло 9 хв — записали');
globalThis.LEFT10 = '0'; NOW = Date.parse('2026-11-28T10:12:00Z'); await runCron();
assert.deepEqual([(await c10()).last_at, (await c10()).last_left], ['2026-11-28T10:12:00.000Z', 0], 'бюджет вичерпано — записуємо одразу');
NOW = Date.parse('2026-11-28T10:36:00Z'); await runCron();
assert.equal((await c10()).last_at, '2026-11-28T10:12:00.000Z', 'без змін < 25 хв — не чіпаємо');
NOW = Date.parse('2026-11-28T10:40:00Z'); await runCron();
assert.equal((await c10()).last_at, '2026-11-28T10:40:00.000Z', 'без змін 25+ хв — оновлюємо час');
NOW = Date.parse('2026-11-28T21:40:00Z'); await runCron(); // 23:40 за Києвом
NOW = Date.parse('2026-11-28T21:43:00Z'); await runCron();
assert.equal((await c10()).last_at, '2026-11-28T21:43:00.000Z', 'після 23:30 — щоразу (залишок на кінець дня для «вчора»)');
globalThis.LEFT10 = undefined;
// ---------- «сьогодні»: товари пораховано зі знімків (рано, повні), але їх сума більша за точні витрати кампанії
// (бюджет − залишок) — Розетка дописала в лічильник товару вчорашні кліки після півночі → вирівнюємо під кампанію (≈)
await db.run(`DELETE FROM mp_ads_snap WHERE day = '2026-11-28'`);
await db.run(`INSERT INTO mp_ads_snap (account_id, kind, ref_id, day, campaign_id, money, clicks, views, orders, at) VALUES
  (1, 'i', 1, '2026-11-28', 10, 0, 0, 0, 0, '2026-11-27T22:10:00Z'), (1, 'i', 2, '2026-11-28', 10, 0, 0, 0, 0, '2026-11-27T22:10:00Z')`);
globalThis.LEFT10 = '450'; NOW = Date.parse('2026-11-28T10:00:00Z');
r = await req(`/api/mp/ads/campaigns/10?account=1&from=2026-11-28&to=2026-11-28`);
assert.equal(r.j.campaign.spend.today, 150, 'кампанія: 600 − 450');
assert.deepEqual(r.j.items.map((x) => [x.spend.today, x.spend.today_est]), [[90, true], [60, true]], 'товари 150 + 100 → під кампанію 150, пропорційно');
globalThis.LEFT10 = undefined;

// ---------- після півночі Розетка ще не обнулила залишок: «бюджет − залишок» — вчорашні витрати, «сьогодні» — зі знімка
await db.run(`DELETE FROM mp_ads_snap WHERE kind = 'c' AND ref_id = 10 AND day IN ('2026-11-27', '2026-11-28')`);
await db.run(`INSERT INTO mp_ads_snap (account_id, kind, ref_id, day, campaign_id, money, clicks, views, orders, at, last_money, last_left, last_at, last_budget) VALUES
  (1, 'c', 10, '2026-11-27', NULL, 0, 0, 0, 0, '2026-11-26T22:05:00Z', 245, 120.5, '2026-11-27T21:50:00Z', 600),
  (1, 'c', 10, '2026-11-28', NULL, 249, 0, 0, 0, '2026-11-27T22:03:00Z', 249, 120.5, '2026-11-27T22:03:00Z', 600)`);
NOW = Date.parse('2026-11-27T22:08:00Z'); // 00:08 за Києвом, 28.11
r = await req(`/api/mp/ads/campaigns?account=1&from=2026-11-28&to=2026-11-28`);
assert.deepEqual([r.j.campaigns[0].spend.today, r.j.campaigns[0].spend.yesterday], [1, 479.5], 'залишок ще вчорашній (120,5): сьогодні — зі знімка (250 − 249), вчора — 600 − 120,5');
r = await req(`/api/mp/ads/campaigns/10?account=1&from=2026-11-28&to=2026-11-28`);
assert.equal(r.j.campaign.spend.today, 1, 'на сторінці кампанії так само');
globalThis.LEFT10 = '590'; // Розетка обнулила: залишок більший за вчорашній — знову «бюджет − залишок»
r = await req(`/api/mp/ads/campaigns?account=1&from=2026-11-28&to=2026-11-28`);
assert.equal(r.j.campaigns[0].spend.today, 10);
globalThis.LEFT10 = undefined; NOW = Date.parse('2026-11-28T10:00:00Z');

// Розетка додає товар у кампанію із затримкою: портал перечитав кампанію одразу, а товар з'явився пізніше —
// наступне відкриття має його показати, а не список із кешу.
assert.equal((await req(`/api/mp/ads/campaigns/10?account=1&${P}`)).j.items.length, 2);
globalThis.ADDED = [{ id: 3, campaign_id: 10, item_id: 5, max_day_money: '9', status: 'active', start_date: '2026-11-28', stat: {}, is_editable: true, item: { id: 5, name: 'Осушувач' }, rate: { min: '1.77', current: '9' } }];
assert.deepEqual((await req(`/api/mp/ads/campaigns/10?account=1&${P}`)).j.items.map((x) => x.item_id), ['111', '222', '5'], 'щойно доданий товар видно одразу');
globalThis.ADDED = null;

console.log('OK — маркетплейси: реклама Розетки (перегляд, витрати за день/період, керування, групові зміни)');
