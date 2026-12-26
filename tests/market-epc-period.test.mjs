// «Реклама Епіцентру» за період: реклама — різниця між файлами (точно або ≈), продажі — по днях, відсотки витрат, межі періодів, доступ.
import assert from 'node:assert/strict';
import { openDb } from '../src/core/db-node.js';
import { migrate } from '../src/migrate.js';
import { createApp } from '../src/app.js';

const db = openDb(':memory:');
await migrate(db);
await db.run(`INSERT INTO epc_accounts (id, name, token, active, created_at) VALUES (1, 'Ековент', 't', 1, '2026-01-01'), (2, 'Амстердам', 't2', 1, '2026-01-01')`);
const A = 'Вентилятор A (1000001)'; const B = 'Вентилятор B (1000002)'; const X = 'Інший товар (9999999)';
let n = 0;
const ord = (day, items, status = 'completed', acc = 1) => { n += 1; return db.run(`INSERT INTO mp_orders (mp, account_id, id, number, created_at, changed_at, status, status_name, customer, phone, total, items)
  VALUES ('epc', ?, ?, ?, ?, ?, ?, '', '', '', 0, ?)`, [acc, `o${n}`, `o${n}`, `${day} 23:30:00`, `${day} 23:30:00`, status, JSON.stringify(items)]); };
const l = (name, price, qty = 1) => ({ name, price, qty });
await ord('2026-11-30', [l(A, 1000)]); // до старту реклами
await ord('2026-12-02', [l(A, 1000)]);
await ord('2026-12-05', [l(A, 1000), l(B, 500, 2)]); // два товари — одне замовлення
await ord('2026-12-08', [l(A, 1000)], 'canceled');
await ord('2026-12-11', [l(B, 500)]);
await ord('2026-12-12', [l(A, 1000), l(X, 3000)]);
await ord('2026-12-12', [l(A, 1000)], 'completed', 2); // інший магазин

const shared = { clock: () => Date.parse('2026-12-12T12:00:00Z') };
const mk = () => createApp({ db, fetchFn: async () => new Response('{}', { status: 404 }), shared });
const setup = await mk().request('/api/auth/setup', { method: 'POST', body: JSON.stringify({ login: 'owner', password: 'secret123' }), headers: { 'Content-Type': 'application/json' } });
const H = { 'Content-Type': 'application/json', Cookie: setup.headers.get('set-cookie').split(';')[0] };
const call = async (method, path, body, headers = H) => {
  const r = await mk().request(path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, j: await r.json().catch(() => ({})) };
};
const stat = async (q) => { const r = await call('GET', `/api/mp/epc-ads/stat?account=1&${q}`); assert.equal(r.status, 200, JSON.stringify(r.j)); return r.j; };
const csv = (id, tot, items) => `Дані кампанії\nІдентифікатор,Ім'я,Кількість показів,Кількість кліків,Кількість замовлень,Сума замовлень\n${id},К${id},${tot.join(',')}\n\nДані товарів\n#,Ідентифікатор,Ім'я,Ціна,Кількість показів,Кількість кліків,Витрати,Сума замовлень\n${items.map((x, i) => `${i + 1},0,${x.join(',')}`).join('\n')}\n`;
const up = async (text, to, start = '2026-12-01') => { const r = await call('POST', '/api/mp/epc-ads/upload', { account: 1, text, start, to }); assert.equal(r.status, 200, JSON.stringify(r.j)); };

assert.deepEqual((await stat('')).campaigns, [], 'ще немає файлів');
await up(csv(7, [1000, 40, 1, 1000], [[A, 1000, 800, 30, 90, 1000], [B, 500, 200, 10, 30, 0]]), '2026-12-04');
await up(csv(7, [3000, 100, 2, 2000], [[A, 1000, 2000, 70, 210, 2000], [B, 500, 1000, 30, 90, 0]]), '2026-12-10');
assert.equal((await db.get(`SELECT spend FROM mp_epc_ads_upload WHERE period_to = '2026-12-10'`)).spend, 300);
await db.run(`UPDATE mp_epc_ads_upload SET spend = NULL WHERE period_to = '2026-12-04'`); // файл, збережений до цієї версії

// типово — від попереднього файлу до останнього: усе точно
let d = await stat('');
assert.deepEqual([d.p, d.from, d.to, d.today], ['files', '2026-12-05', '2026-12-10', '2026-12-12']);
assert.equal(d.total.approx, false);
assert.deepEqual([d.total.spend, d.total.clicks, d.total.views, d.total.ad_sum, d.total.ad_orders], [180, 60, 2000, 1000, 1]);
assert.deepEqual([d.total.sum, d.total.orders, d.total.qty], [2000, 1, 3], 'замовлення з двома товарами — одне');
assert.equal(d.total.drr, 18); // 180 / 1000
assert.equal(d.total.share, 9); // 180 / 2000
assert.equal(d.total.per_day, 30);
const it = Object.fromEntries(d.campaigns[0].items.map((x) => [x.code, x]));
assert.deepEqual([it['1000001'].spend, it['1000001'].ad_orders, it['1000001'].sum], [120, 1, 1000]);
assert.deepEqual([it['1000002'].spend, it['1000002'].drr, it['1000002'].share], [60, null, 6]);
assert.deepEqual(it['1000001'].td, { orders: 1, qty: 1, sum: 1000 });
assert.deepEqual(it['1000002'].yd, { orders: 1, qty: 1, sum: 500 });
assert.equal(it['1000001'].life.sum, 3000, 'від старту реклами, без 30.11, скасованих і чужого магазину');
assert.equal(it['1000001'].life.spend, 210);
{ // кліки, CTR, CPC, CPO за весь час — з останнього файлу
  const L = d.campaigns[0].life;
  assert.ok(L.views > 0 && L.clicks > 0);
  assert.deepEqual([d.total.life.views, d.total.life.clicks], [L.views, L.clicks]);
  assert.equal(L.cpc, Math.round((L.spend / L.clicks) * 100) / 100);
  assert.equal(L.ctr, Math.round((L.clicks / L.views) * 10000) / 100);
  assert.equal(L.cpo, L.ad_orders ? Math.round((L.spend / L.ad_orders) * 100) / 100 : null);
  assert.equal(d.campaigns[0].items.reduce((s, x) => s + x.life.clicks, 0), L.clicks);
}
assert.equal(d.total.prev, null, 'попередній період — до старту реклами');

// весь час: від старту (нуль) до останнього файлу — точно
d = await stat('p=all');
assert.deepEqual([d.from, d.to, d.total.spend, d.total.approx, d.total.sum], ['2026-12-01', '2026-12-10', 300, false, 3000]);
assert.equal(d.days.length, 10);
assert.equal(Math.round(d.days.reduce((s, x) => s + x.spend, 0)), 300);
assert.deepEqual(d.days.filter((x) => x.known).map((x) => x.d), ['2026-12-04', '2026-12-10']);
assert.equal(d.known0, true);

// межа між файлами — приблизно: 07.12 — половина шляху між 04 і 10
d = await stat('from=2026-12-08&to=2026-12-10');
assert.equal(d.total.approx, true);
assert.equal(d.total.spend, 90);
assert.deepEqual([d.campaigns[0].no_from, d.campaigns[0].no_to], [true, false]);
// після останнього файлу реклама — відома на 10.12, продажі — до сьогодні; магазин — разом з нерекламованими
d = await stat('p=7');
assert.deepEqual([d.from, d.to], ['2026-12-06', '2026-12-12']);
assert.equal(d.campaigns[0].no_to, true);
assert.equal(d.total.sum, 1500);
assert.deepEqual([d.total.shop.sum, d.total.shop.orders], [4500, 2]);
d = await stat('from=2026-12-11&to=2026-12-12');
assert.deepEqual([d.total.prev.from, d.total.prev.to, d.total.prev.sum], ['2026-12-09', '2026-12-10', 0]);
assert.equal(d.total.spend, 0);
d = await stat('p=m'); assert.equal(d.from, '2026-12-01');
d = await stat('p=pm');
assert.deepEqual([d.from, d.to, d.total.spend, d.total.sum, d.total.approx], ['2026-11-01', '2026-11-30', 0, 0, false], 'до старту реклами — нуль, і це точно');

// товар прибрали з кампанії — його витрати не стають від'ємними; товар у двох кампаніях у підсумку продажів — один раз
await up(csv(7, [3500, 120, 2, 2000], [[A, 1000, 2500, 90, 270, 2000]]), '2026-12-12');
await up(csv(8, [100, 5, 0, 0], [[A, 1000, 100, 5, 20, 0]]), '2026-12-12', '2026-12-12');
d = await stat('from=2026-12-11&to=2026-12-12');
const c7 = d.campaigns.find((x) => x.id === '7');
assert.equal(c7.items.find((x) => x.code === '1000002').spend, 0);
assert.equal(c7.spend, 60);
assert.equal(d.total.spend, 80);
assert.equal(d.total.sum, 1500, 'A 12.12 + B 11.12');
assert.equal(d.total.approx, false);
d = await stat('campaign=8&p=all');
assert.deepEqual([d.campaigns.length, d.total.spend, d.total.sum], [1, 20, 1000]);

// кампанія без дати старту: період не вигадуємо, поки дату не вкажуть
await db.run(`UPDATE mp_epc_ads_camp SET start_date = '' WHERE campaign_id = '8'`);
d = await stat('campaign=8&p=30');
assert.deepEqual([d.campaigns[0].need_start, d.total.spend, d.total.sum, d.campaigns[0].life.spend], [true, 0, 0, 20]);

// помилки й доступ
for (const q of ['from=2026-12-11', 'from=2026-12-12&to=2026-12-11', 'from=2026-12-01&to=2026-12-13', 'from=2026-02-31&to=2026-12-01', 'from=2010-01-01&to=2026-12-01', 'p=zzz']) assert.equal((await call('GET', `/api/mp/epc-ads/stat?account=1&${q}`)).status, 400, q);
assert.equal((await call('GET', '/api/mp/epc-ads/stat?account=1&campaign=99')).status, 404);
await call('POST', '/api/users', { login: 'man', password: 'pass1234', role: 'manager' });
await db.run(`UPDATE users SET access = ? WHERE login = 'man'`, [JSON.stringify({ b2b: 'none', retail: 'none', market: 'view', returns: 'none', shops: ['epc:2'], tg: [] })]);
const lr = await mk().request('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ login: 'man', password: 'pass1234' }) });
const HM = { 'Content-Type': 'application/json', Cookie: lr.headers.get('set-cookie').split(';')[0] };
assert.equal((await call('GET', '/api/mp/epc-ads/stat?account=1', null, HM)).status, 403, 'чужий магазин');
assert.equal((await call('GET', '/api/mp/epc-ads/stat?account=2', null, HM)).status, 200);

console.log('market-epc-period: OK');
