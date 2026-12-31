// Створення ТТН Нової пошти менеджерами (розділ «Нова пошта») і Рітейл Епіцентру (замовлення → ТТН → товари → LP-CRM).
// Нова пошта й LP-CRM — підроблені: справжні ТТН у тестах не створюються.
import assert from 'node:assert/strict';
import { openDb } from '../src/core/db-node.js';
import { migrate } from '../src/migrate.js';
import { createApp } from '../src/app.js';
import { checkTtn, serviceOf, fits } from '../src/modules/npttn/index.js';
import { descOf } from '../src/modules/epr/index.js';
import { kyivDay } from '../src/core/common.js';

const db = openDb(':memory:');
await migrate(db);
await db.batch([
  [`INSERT INTO np_accounts (name, api_key, sender_name, sender_code, active) VALUES ('Ековент ТОВ', 'NPKEY1', 'ТОВ Ековент', '12345678', 1)`, []],
  [`INSERT INTO settings (key, value) VALUES ('lpcrm_subdomain', 'test') ON CONFLICT(key) DO UPDATE SET value = excluded.value`, []],
  [`INSERT INTO settings (key, value) VALUES ('lpcrm_key', 'k') ON CONFLICT(key) DO UPDATE SET value = excluded.value`, []],
]);
const np = [];
const crm = [];
let docNo = 20450000000100;
const NP = {
  'Address.searchSettlements': () => [{ Addresses: [{ Present: 'м. Київ', MainDescription: 'Київ', Ref: 'S', DeliveryCity: 'CITY-KYIV', Warehouses: '3000' }] }],
  'Address.getWarehouses': () => [
    { Ref: 'WH-1', Number: '1', Description: 'Відділення №1', CategoryOfWarehouse: 'Branch', CityDescription: 'Київ', PlaceMaxWeightAllowed: '30' },
    { Ref: 'PM-5', Number: '5005', Description: 'Поштомат №5005', CategoryOfWarehouse: 'Postomat', CityDescription: 'Київ', PlaceMaxWeightAllowed: '20', ReceivingLimitationsOnDimensions: { Width: 40, Height: 30, Length: 60 } }],
  'Counterparty.getCounterparties': (p) => (p.CounterpartyProperty === 'ThirdPerson' ? [{ Ref: 'THIRD-1', Description: 'ТОВ Дилер', EDRPOU: '33333333' }] : [{ Ref: 'SENDER-1', Description: 'ТОВ Ековент', EDRPOU: '12345678' }]),
  'Counterparty.getCounterpartyContactPersons': () => [{ Ref: 'CONTACT-1', Description: 'Агафіца Аркадій', Phones: '380639689286' }],
  'Counterparty.getCounterpartyAddresses': () => [{ Ref: 'SADDR-1', Description: 'пров. Індустріальний, 5А', CityRef: 'CITY-CV', CityDescription: 'Чернівці' }],
  'Counterparty.save': (p) => (p.CounterpartyType === 'Organization' ? [{ Ref: 'ORG-1', Description: 'ТОВ "ЕПІЦЕНТР К"' }] : [{ Ref: 'REC-1', ContactPerson: { data: [{ Ref: 'REC-CONTACT-1' }] } }]),
  'ContactPerson.save': () => [{ Ref: 'ORG-CONTACT-1' }],
  'Address.save': () => [{ Ref: 'ADDR-1' }],
  'InternetDocument.save': () => [{ Ref: `DOC-${docNo}`, IntDocNumber: String(docNo++), CostOnSite: 351.38, EstimatedDeliveryDate: '24.12.2026' }],
  'InternetDocument.getDocumentPrice': () => [{ Cost: 412, CostRedelivery: 520, AssessedCost: 24990 }],
  'InternetDocument.getDocumentDeliveryDate': () => [{ DeliveryDate: { date: '2026-12-24 00:00:00' } }],
  'InternetDocument.delete': () => [{ Ref: 'x' }],
};
const fetchFn = async (url, opts = {}) => {
  const u = new URL(String(url));
  if (u.hostname === 'api.novaposhta.ua') {
    const b = JSON.parse(opts.body);
    np.push(b);
    const fn = NP[`${b.modelName}.${b.calledMethod}`];
    return new Response(JSON.stringify(fn ? { success: true, data: fn(b.methodProperties) } : { success: false, errors: ['Невідомий метод'] }));
  }
  if (u.hostname === 'my.novaposhta.ua') return new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]));
  if (u.hostname.endsWith('lp-crm.biz')) {
    const method = u.pathname.match(/\/api\/(\w+)\.html/)[1];
    const p = Object.fromEntries(new URLSearchParams(opts.body));
    crm.push({ method, p });
    if (method === 'addNewOrder') return new Response(JSON.stringify({ status: 'ok', data: { order_id: p.order_id }, message: 'ok' }));
    if (method === 'getOrdersByID') return new Response(JSON.stringify({ status: 'ok', data: [{ order_id: p.order_id, id: '115402', products: [] }] }));
    return new Response(JSON.stringify({ status: 'ok', data: [] }));
  }
  return new Response('{}', { status: 404 });
};
const mk = () => createApp({ db, fetchFn });
const setup = await mk().request('/api/auth/setup', { method: 'POST', body: JSON.stringify({ login: 'owner', password: 'secret123' }), headers: { 'Content-Type': 'application/json' } });
const H = { 'Content-Type': 'application/json', Cookie: setup.headers.get('set-cookie').split(';')[0] };
const login = async (l, pw) => {
  const r = await mk().request('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ login: l, password: pw }) });
  return { 'Content-Type': 'application/json', Cookie: r.headers.get('set-cookie').split(';')[0] };
};
const call = async (method, path, body, headers = H) => {
  const r = await mk().request(path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, j: await r.json().catch(() => ({})) };
};
const req = async (...a) => { const r = await call(...a); if (r.status >= 400) throw Object.assign(new Error(r.j.error || r.status), { status: r.status }); return r.j; };
const errOf = async (p) => { try { await p; return ''; } catch (e) { return e.message; } };

// ---------- перевірка форми ----------
const today = kyivDay();
const BASE = {
  account: 1, date: today,
  sender: { ref: 'SENDER-1', contact: 'CONTACT-1', phone: '0639689286', from: 'warehouse', city: { ref: 'CITY-KYIV', name: 'Київ' }, warehouse: { ref: 'WH-1', name: 'Відділення №1' } },
  recipient: { kind: 'person', last: 'Шевченко', first: 'Тарас', middle: 'Григорович', phone: '0671234567' },
  to: { type: 'warehouse', city: { ref: 'CITY-LV', name: 'Львів' }, warehouse: { ref: 'WH-25', name: 'Відділення №25', number: '25' } },
  cargo: { type: 'Parcel', description: 'Кондиціонер', declared: 24990, seats: [{ weight: 26, length: 90, width: 35, height: 30 }, { weight: 12, length: 85, width: 55, height: 35 }] },
  pay: { payer: 'Recipient', method: 'Cash' }, money: { kind: 'ctrl', sum: 24990 },
};
const t = checkTtn(BASE, today);
assert.equal(t.recipient.phone, '380671234567');
assert.equal(serviceOf(t), 'WarehouseWarehouse');
const PM = { ...BASE, to: { type: 'postomat', city: BASE.to.city, warehouse: { ref: 'PM-5', name: 'Поштомат', limits: { weight: 20, length: 60, width: 40, height: 30 } } } };
assert.throws(() => checkTtn(PM, today), /лише одне місце/);
assert.throws(() => checkTtn({ ...PM, cargo: { ...BASE.cargo, seats: [{ weight: 26, length: 50, width: 30, height: 20 }] } }, today), /до 20 кг/);
assert.throws(() => checkTtn({ ...PM, cargo: { ...BASE.cargo, seats: [{ weight: 5, length: 90, width: 35, height: 30 }] } }, today), /не вміщується/);
assert.ok(checkTtn({ ...PM, cargo: { ...BASE.cargo, seats: [{ weight: 5, length: 30, width: 55, height: 25 }] } }, today), 'коробку можна повернути — вміщується');
assert.ok(fits({ length: 30, width: 55, height: 25 }, { length: 60, width: 40, height: 30 }));
assert.throws(() => checkTtn({ ...BASE, pay: { payer: 'Recipient', method: 'NonCash' } }, today), /Фізособа/);
assert.throws(() => checkTtn({ ...BASE, money: { kind: 'ctrl', sum: 30000 } }, today), /не меншою/);
assert.throws(() => checkTtn({ ...BASE, money: { kind: 'cod', sum: 24990 } }, today), /Накладений платіж вимкнено/, 'накладений платіж — лише «Контроль оплати» або «Не беремо»');
assert.throws(() => checkTtn({ ...BASE, recipient: { ...BASE.recipient, last: 'Shevchenko' } }, today), /українськими/);
assert.throws(() => checkTtn({ ...BASE, recipient: { ...BASE.recipient, kind: 'org', edrpou: '123' } }, today), /ЄДРПОУ/);
assert.throws(() => checkTtn({ ...BASE, date: '2020-01-01' }, today), /минулому/);
assert.throws(() => checkTtn({ ...BASE, cargo: { ...BASE.cargo, seats: [{ weight: 3 }] } }, today), /розміри місця 1/);
assert.ok(checkTtn({ ...BASE, cargo: { ...BASE.cargo, type: 'Documents', seats: [{ weight: 0.5 }] }, money: { kind: 'none' } }, today), 'документи — без розмірів');
assert.equal(checkTtn({ ...BASE, pay: { payer: 'ThirdPerson', method: 'Cash', third: { ref: 'THIRD-1', name: 'ТОВ Дилер' } } }, today).method, 'NonCash', 'третя особа — лише безготівка');
assert.equal(descOf('Замовлення № {номер} від {дата}', { num: '29041606089', num_date: '2026-12-18' }), 'Замовлення № 29041606089 від 2026-12-18');

// ---------- права: менеджер без права — 403, з правом — працює ----------
await req('POST', '/api/users', { login: 'olena', password: 'pass1234', role: 'manager', name: 'Коваль Олена', access: { b2b: 'none', retail: 'work', market: 'none', returns: 'none', np: 'none' } });
await req('POST', '/api/users', { login: 'andrii', password: 'pass1234', role: 'manager', name: 'Савчук Андрій', access: { b2b: 'none', retail: 'work', market: 'none', returns: 'none', np: 'create' } });
const O = await login('olena', 'pass1234');
const A = await login('andrii', 'pass1234');
assert.equal((await call('GET', '/api/npttn/accounts', null, O)).status, 403, 'без права розділ закритий');
assert.equal((await call('POST', '/api/npttn/create', BASE, O)).status, 403, 'без права ТТН не створити');
const boot = await req('GET', '/api/bootstrap', null, A);
assert.ok(boot.user.perms.includes('np.ttn.create'), 'право в bootstrap');
assert.equal((await req('GET', '/api/npttn/accounts', null, A)).accounts[0].name, 'Ековент ТОВ');
const snd = await req('GET', '/api/npttn/sender?account=1', null, A);
assert.equal(snd.sender.ref, 'SENDER-1');
assert.equal(snd.addresses[0].ref, 'SADDR-1');
assert.equal(snd.third[0].ref, 'THIRD-1');
const whs = await req('GET', '/api/npttn/np/warehouses?account=1&city=CITY-KYIV&kind=postomat', null, A);
assert.deepEqual(whs.rows.map((w) => w.ref), ['PM-5']);
assert.deepEqual(whs.rows[0].limits, { weight: 20, width: 40, height: 30, length: 60 });
const price = await req('POST', '/api/npttn/price', BASE, A);
assert.equal(price.cost, 412);
assert.equal(price.estimated, '2026-12-24');

// ---------- створення: фізособа, відділення, 2 місця, контроль оплати ----------
np.length = 0;
const r1 = await req('POST', '/api/npttn/create', { ...BASE, nonce: 'n-1', order_ref: '184523' }, A);
assert.equal(r1.ttn, '20450000000100');
const save1 = np.find((x) => x.calledMethod === 'save' && x.modelName === 'InternetDocument').methodProperties;
assert.equal(save1.ServiceType, 'WarehouseWarehouse');
assert.equal(save1.SeatsAmount, '2');
assert.equal(save1.Weight, '38');
assert.equal(save1.OptionsSeat.length, 2);
assert.equal(save1.OptionsSeat[1].weight, '12');
assert.equal(save1.AfterpaymentOnGoodsCost, '24990');
assert.equal(save1.BackwardDeliveryData, undefined, 'грошового переказу НП немає');
assert.equal(save1.InfoRegClientBarcodes, '184523');
assert.equal(save1.RecipientAddress, 'WH-25');
assert.equal(np.find((x) => x.modelName === 'Counterparty' && x.calledMethod === 'save').methodProperties.CounterpartyType, 'PrivatePerson');
assert.equal((await call('POST', '/api/npttn/create', { ...BASE, nonce: 'n-1' }, A)).status, 409, 'подвійне натискання');
const hist = await db.all(`SELECT * FROM order_log WHERE ttn = ?`, [r1.ttn]);
assert.ok(hist.some((h) => h.act === 'ttn' && h.crm_id === '184523'), 'ТТН — в «Історії обробки» замовлення');

// ---------- юрособа, забір з адреси → кур'єром на адресу, третя особа, контроль оплати ----------
np.length = 0;
const ORG = {
  ...BASE, nonce: 'n-2',
  sender: { ...BASE.sender, from: 'doors', city: { ref: 'CITY-CV', name: 'Чернівці' }, warehouse: null, address: { ref: 'SADDR-1', name: 'пров. Індустріальний, 5А' } },
  recipient: { kind: 'org', edrpou: '32490244', last: 'Костенко', first: 'Сергій', middle: 'Артурович', phone: '380503853284' },
  to: { type: 'doors', city: { ref: 'CITY-KYIV', name: 'Київ' }, street: { ref: 'ST-1', name: 'наб. Дніпровська' }, house: '13В' },
  pay: { payer: 'ThirdPerson', third: { ref: 'THIRD-1', name: 'ТОВ Дилер' } }, money: { kind: 'ctrl', sum: 8400 },
};
const r2 = await req('POST', '/api/npttn/create', ORG, A);
const save2 = np.find((x) => x.calledMethod === 'save' && x.modelName === 'InternetDocument').methodProperties;
assert.equal(save2.ServiceType, 'DoorsDoors');
assert.equal(save2.SenderAddress, 'SADDR-1');
assert.equal(save2.Recipient, 'ORG-1');
assert.equal(save2.ContactRecipient, 'ORG-CONTACT-1');
assert.equal(save2.RecipientAddress, 'ADDR-1');
assert.equal(save2.PayerType, 'ThirdPerson');
assert.equal(save2.ThirdPerson, 'THIRD-1');
assert.equal(save2.PaymentMethod, 'NonCash');
assert.equal(save2.AfterpaymentOnGoodsCost, '8400');
assert.equal(save2.BackwardDeliveryData, undefined);
const list = await req('GET', '/api/npttn/list', null, A);
assert.equal(list.rows.length, 2);
assert.equal(list.rows[0].recipient, 'ТОВ "ЕПІЦЕНТР К"');
assert.equal(list.rows[0].contact, 'Костенко Сергій Артурович');

// ---------- видалення: інший менеджер — ні, власник — так ----------
await db.run(`UPDATE users SET access = ? WHERE login = 'olena'`, [JSON.stringify({ b2b: 'none', retail: 'work', market: 'none', returns: 'none', np: 'create', shops: null, tg: [] })]);
const O2 = await login('olena', 'pass1234');
assert.equal((await call('DELETE', `/api/npttn/${r2.id}`, null, O2)).status, 403);
await req('DELETE', `/api/npttn/${r2.id}`, null, H);
assert.equal((await req('GET', '/api/npttn/list', null, A)).rows.length, 1);

// ---------- експрес-накладна A4 ----------
const pdf = await mk().request(`/api/np/document/${r1.ttn}`, { headers: A });
assert.equal(pdf.status, 200);
assert.equal(pdf.headers.get('content-type'), 'application/pdf');

// ---------- Рітейл → Епіцентр ----------
const acc = await req('POST', '/api/epr/accounts', {
  name: 'Епіцентр · ТОВ Ековент', np_account: 1, crm_office: '31', crm_site: 'epicentrk.ua', crm_delivery: 'Нова пошта', crm_field1: 'ТОВ Ековент',
  tpl: { sender: { contact: 'CONTACT-1', from: 'doors', city: { ref: 'CITY-CV', name: 'Чернівці' }, address: { ref: 'SADDR-1', name: 'пров. Індустріальний, 5А' } }, payer: 'Sender', method: 'NonCash', edrpou: '32490244' },
  points: [{ name: 'Київ Схід', type: 'doors', city: { ref: 'CITY-KYIV', name: 'Київ' }, street: { ref: 'ST-1', name: 'наб. Дніпровська' }, house: '13В', last: 'Костенко', first: 'Сергій', middle: 'Артурович', phone: '380503853284' }],
});
assert.equal(acc.points.length, 1);
assert.equal(acc.require_doc, true);
assert.equal((await call('POST', '/api/epr/accounts', { name: 'x' }, A)).status, 403, 'налаштування — лише власник/адмін');
const ord = await req('POST', '/api/epr/orders', { account_id: acc.id, num: '29041606089', num_date: '2026-12-18' }, A);
assert.equal((await call('POST', '/api/epr/orders', { account_id: acc.id, num: '29041606089', num_date: '2026-12-18' }, A)).status, 409, 'номер без повторів');
assert.match(await errOf(req('POST', `/api/epr/orders/${ord.id}/crm`, null, A)), /ТТН/);
const EPC = {
  ...ORG, nonce: 'n-3', pay: { payer: 'Sender', method: 'NonCash' }, money: { kind: 'none' },
  cargo: { type: 'Parcel', description: descOf(acc.tpl.desc, ord), declared: 1275, seats: [{ weight: 1, length: 30, width: 20, height: 20 }] },
};
// без права ТТН менеджер (Рітейл → робота) створити ТТН не може
await db.run(`UPDATE users SET access = ? WHERE login = 'olena'`, [JSON.stringify({ b2b: 'none', retail: 'work', market: 'none', returns: 'none', np: 'none', shops: null, tg: [] })]);
assert.equal((await call('POST', `/api/epr/orders/${ord.id}/ttn`, EPC, await login('olena', 'pass1234'))).status, 403);
np.length = 0;
const et = await req('POST', `/api/epr/orders/${ord.id}/ttn`, EPC, A);
const save3 = np.find((x) => x.calledMethod === 'save' && x.modelName === 'InternetDocument').methodProperties;
assert.equal(save3.Description, 'Замовлення № 29041606089 від 2026-12-18');
assert.equal(save3.InfoRegClientBarcodes, '29041606089');
assert.equal(save3.PayerType, 'Sender');
let card = await req('GET', `/api/epr/orders/${ord.id}`, null, A);
assert.equal(card.ttn, et.ttn);
assert.equal(card.customer, 'Костенко Сергій Артурович', 'покупець — контактна особа з ТТН');
assert.equal(card.phone, '380503853284');
assert.match(await errOf(req('POST', `/api/epr/orders/${ord.id}/crm`, null, A)), /товари/);
assert.match(await errOf(req('PUT', `/api/epr/orders/${ord.id}/products`, { products: [{ product_id: '', qty: 1, price: 1275 }] }, A)), /Рядок 1/);
await req('PUT', `/api/epr/orders/${ord.id}/products`, { products: [{ product_id: '3871', name: 'Обігрівач Ecovent EH-1500', qty: 1, price: 1275 }] }, A);
const sent = await req('POST', `/api/epr/orders/${ord.id}/crm`, null, A);
assert.equal(sent.crm_id, '115402');
const add = crm.find((x) => x.method === 'addNewOrder').p;
assert.equal(add.office, '31');
assert.equal(add.bayer_name, 'Костенко Сергій Артурович');
assert.equal(add.phone, '380503853284');
assert.equal(add.delivery_adress, et.ttn);
assert.match(add.comment, /Епіцентр 29041606089 від 18\.12\.2026/);
assert.equal(add.site, 'epicentrk.ua');
assert.match(await errOf(req('POST', `/api/epr/orders/${ord.id}/crm`, null, A)), /Уже в LP-CRM/);
assert.match(await errOf(req('DELETE', `/api/epr/orders/${ord.id}/ttn`, null, A)), /LP-CRM/);
await req('POST', `/api/epr/orders/${ord.id}/printed?kind=doc`, null, A);
card = await req('GET', `/api/epr/orders/${ord.id}`, null, A);
assert.ok(card.doc_printed_at);
assert.ok(card.log.length >= 4);
const eh = await db.all(`SELECT * FROM order_log WHERE otype = 'epr'`);
assert.ok(eh.some((h) => h.act === 'crm' && h.crm_id === '115402'), 'Епіцентр — в «Історії обробки»');
const lst = await req('GET', '/api/epr/orders?f=nocrm', null, A);
assert.equal(lst.rows.length, 0);
assert.equal((await req('GET', '/api/epr/orders', null, A)).rows.length, 1);
// головна: замовлення без ТТН
const o2 = await req('POST', '/api/epr/orders', { account_id: acc.id, num: '29041606177', num_date: '2026-12-21' }, A);
assert.equal((await req('PUT', `/api/epr/orders/${o2.id}/products`, { products: [{ product_id: '3871', qty: 1, price: 1275 }] }, A)).total, 1275, 'товари можна додати і до ТТН');
const home = await req('GET', '/api/home', null, A);
assert.ok(home.items.some((x) => x.key === 'epr_nottn'));
// скасування: без ТТН — можна
const o3 = (await req('GET', '/api/epr/orders?f=nottn', null, A)).rows[0];
await req('POST', `/api/epr/orders/${o3.id}/cancel`, null, A);
assert.equal((await req('GET', '/api/epr/orders?f=nottn', null, A)).rows.length, 0);

// ---------- точки Епіцентру: отримувач завжди Епіцентр, правка у формі ТТН змінює точку для всіх ----------
assert.equal(acc.tpl.edrpou, '32490244', 'код Епіцентру — без налаштувань');
const P0 = acc.points[0];
assert.ok(P0.id);
const A1 = `/api/epr/accounts/${acc.id}/points`;
assert.equal((await call('POST', A1, P0, await login('olena', 'pass1234'))).status, 403, 'без права ТТН точки не змінити');
assert.match(await errOf(req('POST', A1, { ...P0, street: null }, A)), /вулицю/);
assert.match(await errOf(req('POST', A1, { ...P0, phone: '123' }, A)), /Телефон/);
assert.match(await errOf(req('POST', A1, P0, A)), /вже є/, 'та сама адреса двічі не додається');
const P1 = await req('POST', A1, { ...P0, house: '20Д', last: 'Тестова', first: 'Олена', middle: 'Іванівна', phone: '050 111 22 44', gln: '9864233272303' }, A);
assert.equal(P1.phone, '380501112244');
const ptsOf = async () => (await req('GET', '/api/epr/accounts', null, A)).find((x) => x.id === acc.id).points;
assert.equal((await ptsOf()).length, 2);
await req('PUT', `${A1}/${P1.id}`, { ...P1, name: 'К7-РЦ' }, A);
assert.equal((await ptsOf())[1].name, 'К7-РЦ');
// ТТН: хтось підмінив отримувача — сервер усе одно ставить Епіцентр; виправлений телефон зберігається в точку
const mkOrd = (num) => req('POST', '/api/epr/orders', { account_id: acc.id, num, num_date: '2026-12-21' }, A);
const toOf = (p) => ({ type: p.type, city: p.city, street: p.street, house: p.house, flat: p.flat });
const o4 = await mkOrd('29041606201');
np.length = 0;
const t4 = await req('POST', `/api/epr/orders/${o4.id}/ttn`, { ...EPC, nonce: 'n-4', recipient: { kind: 'person', edrpou: '11111111', last: P0.last, first: P0.first, middle: P0.middle, phone: '0501112233' }, to: toOf(P0), point_id: P0.id, save_point: true }, A);
assert.equal(np.find((x) => x.modelName === 'Counterparty' && x.calledMethod === 'save').methodProperties.EDRPOU, '32490244');
assert.deepEqual(t4.point, { saved: true, added: false });
assert.equal((await ptsOf())[0].phone, '380501112233');
assert.ok((await ptsOf())[0].upd.who);
// без позначки «зберегти» точка не змінюється
const o5 = await mkOrd('29041606202');
const t5 = await req('POST', `/api/epr/orders/${o5.id}/ttn`, { ...EPC, nonce: 'n-5', recipient: { last: 'Інша', first: 'Людина', phone: '0509998877' }, to: toOf(P0), point_id: P0.id, save_point: false }, A);
assert.equal(t5.point, null);
assert.equal((await ptsOf())[0].phone, '380501112233');
// точку тим часом прибрали: ТТН створюється, про точку — попередження
await req('DELETE', `${A1}/${P1.id}`, null, A);
const o6 = await mkOrd('29041606203');
const t6 = await req('POST', `/api/epr/orders/${o6.id}/ttn`, { ...EPC, nonce: 'n-6', recipient: { last: 'Тестова', first: 'Олена', phone: '0501112244' }, to: toOf(P1), point_id: P1.id, save_point: true }, A);
assert.ok(t6.ttn);
assert.match(t6.point.error, /не знайдено/);
const plog = (await req('GET', `/api/epr/accounts/${acc.id}/points-log`, null, A)).rows;
assert.ok(plog.some((x) => /телефон: 380503853284 → 380501112233/.test(x.text)), 'правка — в історії точок');
// збереження договору без points не стирає точки
await req('PUT', `/api/epr/accounts/${acc.id}`, { name: 'Епіцентр 2' });
assert.equal((await ptsOf()).length, 1);

console.log('OK — створення ТТН Нової пошти і Рітейл Епіцентру');
