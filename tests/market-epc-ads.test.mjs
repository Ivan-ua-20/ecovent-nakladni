// Маркетплейси → «Реклама Епіцентру»: файл статистики Epicentr Ads (CSV) — розбір, дата старту з пам'яті при повторному
// завантаженні, «з реклами» і «усі замовлення» товарів (mp_orders Епіцентру за період реклами, без скасованих), доступ.
import assert from 'node:assert/strict';
import { openDb } from '../src/core/db-node.js';
import { migrate } from '../src/migrate.js';
import { createApp } from '../src/app.js';
import { parseEpcAdsCsv, epcCode } from '../src/modules/market/epcads.js';

const CSV = `Дані кампанії
Ідентифікатор,Ім'я,Кількість показів,Кількість кліків,Кількість замовлень,Сума замовлень
60044,Осушувач повітря Novadry,44320,503,6,51400

Дані товарів
#,Ідентифікатор,Ім'я,Ціна,URL,Зображення,Колір,Середня позиція,Кількість показів,Кількість кліків,Ціна за клік,Витрати,Сума замовлень
1,0,"Осушувач повітря EvoAir NovaDry 12 Smart 12 л/24 год резервуар 2,5 л (2662799598)",8400,https://epicentrk.ua/a.html,https://cdn.27.ua/a.jpg,,,1838,6,5.17 грн.,31,0
2,0,"Осушувач EvoAir NovaDry 16 Smart 16 л/добу резервуар 2,5 л (2662799603)",9400,https://epicentrk.ua/b.html,https://cdn.27.ua/b.jpg,,,6402,78,5.12 грн.,399,8900
3,0,Осушувач повітря EvoAir NovaDry 12 Smart 12 л/24 год (2662799597),8400,https://epicentrk.ua/c.html,https://cdn.27.ua/c.jpg,,,8411,83,5.1 грн.,423,0
4,0,"Осушувач повітря EvoAir NovaDry 12 Smart резервуар 2,5 л (2662799599)",8400,https://epicentrk.ua/d.html,https://cdn.27.ua/d.jpg,,,12552,149,5.18 грн.,772,33600
5,0,"Осушувач повітря EvoAir NovaDry 16 Smart резервуар 2,5 л (2662799600)",9400,https://epicentrk.ua/e.html,https://cdn.27.ua/e.jpg,,,10928,134,5.17 грн.,693,8900
6,0,"Осушувач EvoAir NovaDry 16 Smart резервуар 2,5 л (2662799596)",9400,https://epicentrk.ua/f.html,https://cdn.27.ua/f.jpg,,,4189,53,5.26 грн.,279,0
`;

// ---------- розбір файлу ----------
const p = parseEpcAdsCsv(CSV);
assert.deepEqual(p.campaign, { id: '60044', title: 'Осушувач повітря Novadry', views: 44320, clicks: 503, orders: 6, ad_sum: 51400 });
assert.equal(p.items.length, 6);
assert.deepEqual(p.items.map((x) => x.code), ['2662799598', '2662799603', '2662799597', '2662799599', '2662799600', '2662799596']);
assert.equal(p.items[3].cpc, 5.18);
assert.equal(p.items[3].spend, 772);
assert.equal(p.items[3].ad_sum, 33600);
assert.equal(p.items[0].name.includes('2,5 л'), true, 'кома в лапках — частина назви');
// крапка з комою (Excel з українською локаллю), BOM і CRLF
const semi = `﻿${CSV.split('\n').map((l) => l.replace(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/g, ';').replace(/(\d)\.(\d)/g, '$1,$2')).join('\r\n')}`;
const ps = parseEpcAdsCsv(semi);
assert.equal(ps.items.length, 6);
assert.equal(ps.items[3].cpc, 5.18);
assert.equal(ps.campaign.ad_sum, 51400);
assert.equal(epcCode('Товар (123456)'), '123456');
assert.equal(epcCode('Товар 12 л'), '');
assert.throws(() => parseEpcAdsCsv('a,b\n1,2'), /Дані кампанії/);
assert.throws(() => parseEpcAdsCsv(''), /порожній/);

// ---------- сервіс ----------
const db = openDb(':memory:');
await migrate(db);
await db.run(`INSERT INTO epc_accounts (id, name, token, active, created_at) VALUES (1, 'Ековент', 't', 1, '2026-01-01'), (2, 'Амстердам', 't2', 1, '2026-01-01')`);
const ord = (id, day, items, status = 'completed', acc = 1) => db.run(`INSERT INTO mp_orders (mp, account_id, id, number, created_at, changed_at, status, status_name, customer, phone, total, items)
  VALUES ('epc', ?, ?, ?, ?, ?, ?, '', 'К', '380', 0, ?)`, [acc, id, id, `${day} 10:00:00`, `${day} 10:00:00`, status, JSON.stringify(items)]);
const N16 = 'Осушувач повітря EvoAir NovaDry 16 Smart 16 л/24 год датчик вологості резервуар 2,5 л (2662799600)';
const N12 = 'Осушувач повітря EvoAir NovaDry 12 Smart 12 л (2662799599)';
await ord('e1', '2026-12-01', [{ name: N16, qty: 1, price: 9400 }]);
await ord('e2', '2026-12-05', [{ name: N12, qty: 2, price: 8400 }, { name: 'Інший товар (111111)', qty: 1, price: 100 }]);
await ord('e3', '2026-12-06', [{ name: N12, qty: 1, price: 8400 }], 'canceled'); // скасоване — не рахуємо
await ord('e4', '2026-11-20', [{ name: N12, qty: 1, price: 8400 }]); // до старту реклами — не рахуємо
await ord('e5', '2026-12-07', [{ name: N12, qty: 1, price: 8400 }], 'sent', 2); // інший магазин
await ord('e6', '2026-12-11', [{ name: N12, qty: 1, price: 8400 }], 'closed_merchant_rejection'); // відмова продавця

let NOW = Date.parse('2026-12-12T10:00:00Z');
const shared = { clock: () => NOW };
const mk = () => createApp({ db, fetchFn: async () => new Response('{}', { status: 404 }), shared });
const setup = await mk().request('/api/auth/setup', { method: 'POST', body: JSON.stringify({ login: 'owner', password: 'secret123' }), headers: { 'Content-Type': 'application/json' } });
const H = { 'Content-Type': 'application/json', Cookie: setup.headers.get('set-cookie').split(';')[0] };
const call = async (method, path, body, headers = H) => {
  const r = await mk().request(path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, j: await r.json().catch(() => ({})) };
};

// перевірка файлу: кампанія ще невідома — дати старту немає
let r = await call('POST', '/api/mp/epc-ads/check', { account: 1, text: CSV });
assert.equal(r.status, 200, JSON.stringify(r.j));
assert.equal(r.j.campaign.id, '60044');
assert.equal(r.j.items, 6);
assert.equal(r.j.start, '');
// перше завантаження без дати старту — зрозуміла помилка
r = await call('POST', '/api/mp/epc-ads/upload', { account: 1, text: CSV });
assert.equal(r.status, 400);
assert.match(r.j.error, /дату початку реклами/);
// з датою старту
r = await call('POST', '/api/mp/epc-ads/upload', { account: 1, text: CSV, start: '2026-11-25', to: '2026-12-10' });
assert.equal(r.status, 200, JSON.stringify(r.j));
assert.equal(r.j.start, '2026-11-25');

r = await call('GET', '/api/mp/epc-ads?account=1');
assert.equal(r.status, 200);
assert.equal(r.j.campaigns.length, 1);
const c0 = r.j.campaigns[0];
assert.equal(c0.start, '2026-11-25');
assert.equal(c0.stat.spend, 2597);
assert.equal(c0.stat.drr, 5.05);
assert.equal(c0.stat.orders, 6);
assert.deepEqual(c0.stat.all, { orders: 2, sum: 26200 }); // e1 + e2 (лише товари кампанії: 9400 + 2×8400); e6 — після 10.12

r = await call('GET', '/api/mp/epc-ads/60044?account=1');
assert.equal(r.status, 200);
const it = Object.fromEntries(r.j.items.map((x) => [x.code, x]));
assert.equal(it['2662799599'].ad_orders, 4); // 33 600 / 8 400
assert.equal(it['2662799599'].drr, 2.3);
assert.deepEqual(it['2662799599'].all, { orders: 1, qty: 2, sum: 16800 });
assert.equal(it['2662799603'].ad_orders, 1);
assert.deepEqual(it['2662799600'].all, { orders: 1, qty: 1, sum: 9400 });
assert.equal(it['2662799597'].ad_orders, 0);
assert.equal(it['2662799597'].drr, null);
assert.equal(r.j.delta, null);
assert.equal(r.j.orders_from, '2026-11-20');

// друге завантаження тієї ж кампанії — дату старту беремо з пам'яті (навіть якщо передали іншу)
const CSV2 = CSV.replace('60044,Осушувач повітря Novadry,44320,503,6,51400', '60044,Осушувач повітря Novadry,50000,600,7,59800')
  .replace(',12552,149,5.18 грн.,772,33600', ',14000,200,5.2 грн.,1000,42000');
r = await call('POST', '/api/mp/epc-ads/check', { account: 1, text: CSV2 });
assert.equal(r.j.start, '2026-11-25');
assert.equal(r.j.last_to, '2026-12-10');
r = await call('POST', '/api/mp/epc-ads/upload', { account: 1, text: CSV2, start: '2026-12-01' });
assert.equal(r.status, 200);
assert.equal(r.j.start, '2026-11-25', 'дата старту — з пам\'яті');
assert.equal(r.j.to, '2026-12-12', '«станом на» — сьогодні');
r = await call('GET', '/api/mp/epc-ads/60044?account=1');
assert.equal(r.j.upload.to, '2026-12-12');
assert.equal(r.j.uploads.length, 2);
assert.deepEqual(r.j.delta, { from: '2026-12-10', to: '2026-12-12', spend: 228, clicks: 97, views: 5680, orders: 1, ad_sum: 8400, drr: 2.71 });
// попереднє завантаження можна відкрити
const firstId = r.j.uploads[1].id;
r = await call('GET', `/api/mp/epc-ads/60044?account=1&upload=${firstId}`);
assert.equal(r.j.campaign.start, '2026-11-25');
assert.equal(r.j.upload.to, '2026-12-10');
// той самий день «станом на» — замінює, а не дублює
r = await call('POST', '/api/mp/epc-ads/upload', { account: 1, text: CSV2 });
assert.equal(r.j.replaced, true);
assert.equal((await db.get(`SELECT COUNT(*) AS n FROM mp_epc_ads_upload`)).n, 2);
// змінити дату старту явно
r = await call('POST', '/api/mp/epc-ads/upload', { account: 1, text: CSV2, start: '2026-12-02', change_start: true });
assert.equal(r.j.start, '2026-12-02');
r = await call('GET', '/api/mp/epc-ads/60044?account=1');
assert.equal(r.j.items.find((x) => x.code === '2662799600').all.orders, 0, 'e1 (01.12) — до нового старту');
assert.equal((await db.get(`SELECT COUNT(*) AS n FROM mp_epc_ads_upload WHERE period_from = '2026-12-02'`)).n, 2);
// майбутня дата і старт пізніше за «станом на»
r = await call('POST', '/api/mp/epc-ads/upload', { account: 1, text: CSV, to: '2026-12-20' });
assert.equal(r.status, 400);
// інший магазин — окрема пам'ять
r = await call('GET', '/api/mp/epc-ads?account=2');
assert.equal(r.j.campaigns.length, 0);
// журнал змін
assert.ok((await db.get(`SELECT COUNT(*) AS n FROM audit_log WHERE kind = 'epc-ads'`)).n >= 3);

// ---------- доступ ----------
await call('POST', '/api/users', { login: 'view', password: 'pass1234', role: 'viewer' });
const lr = await mk().request('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ login: 'view', password: 'pass1234' }) });
const HV = { 'Content-Type': 'application/json', Cookie: lr.headers.get('set-cookie').split(';')[0] };
r = await call('POST', '/api/mp/epc-ads/upload', { account: 1, text: CSV }, HV);
assert.equal(r.status, 403, 'перегляд не завантажує');

// видалення завантаження
const ups = (await call('GET', '/api/mp/epc-ads/60044?account=1')).j.uploads;
r = await call('DELETE', `/api/mp/epc-ads/upload/${ups[0].id}`);
assert.equal(r.j.campaign_left, true);
r = await call('DELETE', `/api/mp/epc-ads/upload/${ups[1].id}`);
assert.equal(r.j.campaign_left, false);
r = await call('GET', '/api/mp/epc-ads?account=1');
assert.equal(r.j.campaigns.length, 0);

// ---------- папка на ПК: ключ epa_…, файл без входу на сайт ----------
const drop = async (key, body) => { const r0 = await mk().request('/api/epc-ads-drop', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, body: JSON.stringify(body) }); return { status: r0.status, j: await r0.json().catch(() => ({})) }; };
r = await drop('epa_bad', { text: CSV });
assert.equal(r.status, 401);
r = await call('POST', '/api/mp/epc-ads/keys', {});
assert.equal(r.status, 200);
const KEY = r.j.key;
assert.match(KEY, /^epa_[0-9a-f]{48}$/);
assert.equal((await db.get(`SELECT COUNT(*) AS n FROM mp_epc_ads_keys WHERE hash = ?`, [KEY])).n, 0, 'зберігаємо хеш, не ключ');
r = await call('GET', '/api/mp/epc-ads/keys');
assert.equal(r.j.keys.length, 1);
assert.equal(r.j.keys[0].shop, 'усі магазини');
assert.equal(r.j.keys[0].prefix, KEY.slice(0, 10));
// перегляд не створює ключі
r = await call('POST', '/api/mp/epc-ads/keys', {}, HV);
assert.equal(r.status, 403);
// за самим кодом магазин не вгадуємо; список товарів магазину (.xlsx з кабінету) — вирішує
r = await drop(KEY, { text: CSV, to: '2026-12-10' });
assert.equal(r.status, 400);
assert.match(r.j.error, /Товари магазину/);
assert.equal((await call('POST', '/api/mp/epc-ads/goods', { account: 1, names: ['Х'] }, HV)).status, 403);
assert.equal((await call('POST', '/api/mp/epc-ads/goods', { account: 1, names: [] })).status, 400);
r = await call('POST', '/api/mp/epc-ads/goods', { account: 1, names: [...p.items.map((x) => `${x.name} `), p.items[0].name] });
assert.equal(r.j.n, 6, 'без повторів');
assert.equal((await call('GET', '/api/mp/epc-ads/goods?account=1')).j.n, 6);
assert.equal((await call('POST', '/api/mp/epc-ads/check', { account: 2, text: CSV })).j.other_shop, 'Ековент', 'підказка: файл вантажать не в той магазин');
assert.equal((await call('POST', '/api/mp/epc-ads/check', { account: 1, text: CSV })).j.other_shop, '');
// нова кампанія з папки — без дати старту: зберігаємо, «Усі замовлення» не рахуємо
r = await drop(KEY, { text: CSV, to: '2026-12-10' });
assert.equal(r.status, 200, JSON.stringify(r.j));
assert.equal(r.j.need_start, true);
assert.equal(r.j.shop, 'Ековент', 'магазин — за списком товарів');
r = await call('GET', '/api/mp/epc-ads?account=1');
assert.equal(r.j.campaigns[0].need_start, true);
assert.deepEqual(r.j.campaigns[0].stat.all, { orders: 0, sum: 0 });
assert.equal(r.j.campaigns[0].upload.by.startsWith('Папка на ПК'), true);
// дату старту вказують на сайті
r = await call('POST', '/api/mp/epc-ads/60044/start', { account: 1, start: '2026-12-11' });
assert.equal(r.status, 400, 'пізніше за перший файл');
r = await call('POST', '/api/mp/epc-ads/60044/start', { account: 1, start: '2026-11-25' });
assert.equal(r.status, 200);
r = await call('GET', '/api/mp/epc-ads/60044?account=1');
assert.equal(r.j.need_start, false);
assert.equal(r.j.campaign.all.orders, 2);
// наступний файл з папки — дата старту з пам'яті
r = await drop(KEY, { text: CSV2 });
assert.equal(r.j.start, '2026-11-25');
assert.equal(r.j.to, '2026-12-12');
assert.equal(r.j.need_start, false);
// інша кампанія з товаром, що продається лише в «Амстердам» — туди
const N_AMS = 'Зволожувач Amsterdam Mist (5550001)';
await ord('a1', '2026-12-05', [{ name: N_AMS, qty: 1, price: 3000 }], 'completed', 2);
const CSV_AMS = `Дані кампанії\nІдентифікатор,Ім'я,Кількість показів,Кількість кліків,Кількість замовлень,Сума замовлень\n70001,Зволожувачі,100,10,1,3000\n\nДані товарів\n#,Ідентифікатор,Ім'я,Ціна,URL,Зображення,Колір,Середня позиція,Кількість показів,Кількість кліків,Ціна за клік,Витрати,Сума замовлень\n1,0,${N_AMS},3000,,,,,100,10,4 грн.,40,3000\n`;
r = await drop(KEY, { text: CSV_AMS });
assert.equal(r.status, 200, JSON.stringify(r.j));
assert.equal(r.j.shop, 'Амстердам');
assert.equal((await call('GET', '/api/mp/epc-ads?account=2')).j.campaigns[0].id, '70001');
// товари, яких немає в замовленнях жодного магазину — не вгадуємо
r = await drop(KEY, { text: CSV_AMS.replace('70001', '70002').replaceAll('5550001', '9990009') });
assert.equal(r.status, 400);
assert.match(r.j.error, /один раз вручну/);
// товар продається в обох магазинах порівну — теж не вгадуємо
await ord('a2', '2026-12-06', [{ name: N_AMS, qty: 1, price: 3000 }], 'completed', 1);
r = await drop(KEY, { text: CSV_AMS.replace('70001', '70003') });
assert.equal(r.status, 400);
assert.match(r.j.error, /кількох магазинах/);
// а відома кампанія — за пам'яттю, навіть коли товари є в обох
r = await drop(KEY, { text: CSV_AMS });
assert.equal(r.j.shop, 'Амстердам');
// артикул латиницею «(DecoraS125GLWH)» — теж код; обидва магазини продають той самий артикул під різними назвами — вирішує повна назва
assert.equal(epcCode('Вентилятор (DecoraS125GLWH) '), 'DECORAS125GLWH');
assert.equal(epcCode('Вентилятор (2662799598)'), '2662799598');
for (const x of ['Фільтр (білий)', 'Фільтр (Black)', 'Фільтр (220V)', 'Фільтр (2 шт)', 'Фільтр']) assert.equal(epcCode(x), '', x);
await ord('d1', '2026-12-05', [{ name: 'Вентилятор DECORA Ø 125 мм (DecoraS125GLBL)', qty: 1, price: 3249 }], 'completed', 1);
await ord('d2', '2026-12-05', [{ name: 'Витяжний вентилятор DECORA Ø125 (DECORAS125GLBL)', qty: 1, price: 3249 }], 'completed', 2);
const decora = (id, name) => CSV_AMS.replace('70001', id).replaceAll(N_AMS, name);
r = await drop(KEY, { text: decora('70004', 'Вентилятор DECORA Ø 125 мм (DecoraS125GLBL)') });
assert.equal(r.status, 200, JSON.stringify(r.j));
assert.equal(r.j.shop, 'Ековент', 'за повною назвою');
r = await drop(KEY, { text: decora('70005', 'Вентилятор зі старою назвою (decoraS125glbl)') });
assert.equal(r.status, 400, 'код є в обох магазинах, а назва — в жодному');
// читання .xlsx у браузері: те, що пишемо самі (без стиснення)
const { readXlsx, xlsxBytes } = await import('../public/core/xlsx.js');
assert.deepEqual((await readXlsx(xlsxBytes([{ name: 'Т', cols: [{ title: 'Назва товару*\n[ua]' }, { title: 'Б' }], rows: [['А & "Б" <1>', 'x']] }]))).map((x) => x[0]), ['Назва товару*\n[ua]', 'А & "Б" <1>']);
// окремі папки магазинів: програма бере список магазинів, файл з підпапки йде саме в її магазин (без угадування)
const shopsOf = async (key) => { const r0 = await mk().request('/api/epc-ads-drop', { headers: { Authorization: `Bearer ${key}` } }); return { status: r0.status, j: await r0.json() }; };
assert.equal((await shopsOf('epa_bad')).status, 401);
r = await shopsOf(KEY);
assert.deepEqual([...r.j.shops].sort((a, b) => a.id - b.id), [{ id: 1, name: 'Ековент', folder: 'Ековент' }, { id: 2, name: 'Амстердам', folder: 'Амстердам' }]);
// кампанія 60044 відома в «Ековент», але файл поклали в папку «Амстердам» — іде туди, дата старту — з «Ековент»
r = await drop(KEY, { text: CSV2, account: 2 });
assert.equal(r.status, 200, JSON.stringify(r.j));
assert.equal(r.j.shop, 'Амстердам');
assert.equal(r.j.start, '2026-11-25');
assert.ok((await call('GET', '/api/mp/epc-ads?account=2')).j.campaigns.some((x) => x.id === '60044'));
// товари, яких немає ніде (автоматично не вгадали б) — з папки магазину приймаємо
r = await drop(KEY, { text: CSV_AMS.replace('70001', '70006').replaceAll('5550001', '9990009'), account: 1 });
assert.equal(r.status, 200, JSON.stringify(r.j));
assert.equal(r.j.shop, 'Ековент');
assert.equal(r.j.need_start, true);
r = await drop(KEY, { text: CSV2, account: 99 });
assert.equal(r.status, 400);
assert.match(r.j.error, /Магазину цієї папки немає/);

// відкликаний ключ більше не працює
r = await call('DELETE', `/api/mp/epc-ads/keys/${KEY.slice(0, 10)}`);
assert.equal(r.status, 200);
r = await drop(KEY, { text: CSV2 });
assert.equal(r.status, 401);

console.log('market-epc-ads: OK');
