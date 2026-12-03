// Адресний забір перед друком маркування («Накладні ФОП»): ТТН «Doors…» — дата відправки змінюється в самій ТТН
// (InternetDocument.update з полями ТТН), ТТН додається до заявки на виклик кур'єра (CarCallGeneral.insertDocuments).
// ТТН з відділення — без цього. Помилка НП — зрозумілий текст, маркування не друкується (апі повертає 400).
import assert from 'node:assert/strict';
import { openDb } from '../src/core/db-node.js';
import { migrate } from '../src/migrate.js';
import { createApp } from '../src/app.js';
import { npUpdateProps } from '../src/integrations/novaposhta.js';

const db = openDb(':memory:');
await migrate(db);
const kyivDay = (d = new Date()) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv' }).format(d);
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const npD = (day) => day.split('-').reverse().join('.');
const today = kyivDay();
const K1 = 'a'.repeat(32);
const K2 = 'b'.repeat(32);
const DOOR = '20451606613740';
const WH = '20451606613741';
const DOCS = {
  [K2]: {
    [DOOR]: { Ref: 'ref-door', IntDocNumber: DOOR, ServiceType: 'DoorsWarehouse', DateTime: npD(today), PayerType: 'Recipient', PaymentMethod: 'Cash', CargoType: 'Parcel',
      Weight: '2', SeatsAmount: '1', Description: 'Дифузор', Cost: '4400', Sender: 's1', CitySender: 'c1', SenderAddress: 'a1', ContactSender: 'p1', SendersPhone: '380950000000',
      Recipient: 'r1', CityRecipient: 'c2', RecipientAddress: 'w2', ContactRecipient: 'p2', RecipientsPhone: '380971079795', OptionsSeat: [], AdditionalInformation: '' },
    [WH]: { Ref: 'ref-wh', IntDocNumber: WH, ServiceType: 'WarehouseWarehouse', DateTime: npD(today) },
  },
};
const CALLS = [
  { Number: '102-92258191', Ref: 'c-old', PreferredDeliveryDate: npD(today), TimeIntervalDescription: '17:00-18:00', SenderAddressDescription: 'Чернівці, пров. Індустріальний 5А' },
  { Number: '102-91000000', Ref: 'c-done', PreferredDeliveryDate: npD(today), StatusDescription: 'Виконано' },
  { Number: '102-92353804', Ref: 'c-new', PreferredDeliveryDate: npD(addDays(today, 1)), TimeIntervalDescription: '17:00-18:00', SenderAddressDescription: 'Чернівці, пров. Індустріальний 5А' },
];
const log = [];
let insertFail = '';
let spoil = false; // НП «зіпсувала» ТТН при оновленні (інша сума)
const fetchFn = async (url, opts = {}) => {
  assert.equal(url, 'https://api.novaposhta.ua/v2.0/json/');
  const b = JSON.parse(opts.body);
  log.push(`${b.modelName}.${b.calledMethod}`);
  const ok = (data) => new Response(JSON.stringify({ success: true, data, errors: [], warnings: [] }));
  const bad = (msg) => new Response(JSON.stringify({ success: false, data: [], errors: [msg], warnings: [] }));
  if (b.modelName === 'Counterparty') return ok([{ Description: b.apiKey === K1 ? 'ФОП Агафіца' : 'ТОВ Ековент', EDRPOU: '1' }]);
  if (b.modelName === 'InternetDocument' && b.calledMethod === 'getEWTemplateList') {
    const d = DOCS[b.apiKey]?.[b.methodProperties.IntDocNumber];
    return ok(d ? [d] : []);
  }
  if (b.modelName === 'InternetDocument' && b.calledMethod === 'update') {
    const p = b.methodProperties;
    assert.equal(p.Ref, 'ref-door');
    assert.equal(p.Sender, 's1', 'усі поля ТТН передаються');
    assert.equal(p.RecipientsPhone, '380971079795');
    assert.ok(!('AdditionalInformation' in p) && !('OptionsSeat' in p), 'порожні поля не передаємо');
    DOCS[K2][DOOR].DateTime = p.DateTime;
    if (spoil) DOCS[K2][DOOR].Cost = '1';
    return ok([{ Ref: p.Ref, IntDocNumber: DOOR }]);
  }
  if (b.modelName === 'CarCallGeneral' && b.calledMethod === 'getAvailableOrdersList') { assert.equal(b.methodProperties.Number, DOOR); return ok(CALLS); }
  if (b.modelName === 'CarCallGeneral' && b.calledMethod === 'insertDocuments') {
    if (insertFail) return bad(insertFail);
    assert.deepEqual(b.methodProperties.LinkedDocuments, [DOOR]);
    return ok([{ Barcode: b.methodProperties.Number }]);
  }
  throw new Error(`неочікуваний виклик ${b.modelName}.${b.calledMethod}`);
};
const mk = () => createApp({ db, fetchFn });
const setup = await mk().request('/api/auth/setup', { method: 'POST', body: JSON.stringify({ login: 'o', password: 'secret123' }), headers: { 'Content-Type': 'application/json' } });
const H = { 'Content-Type': 'application/json', Cookie: setup.headers.get('set-cookie').split(';')[0] };
const req = async (method, path, body) => {
  const r = await mk().request(path, { method, headers: H, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  if (r.status >= 400) throw Object.assign(new Error(j.error || r.status), { status: r.status });
  return j;
};
const errOf = async (fn) => { try { await fn(); return ''; } catch (e) { return e.message; } };
await req('POST', '/api/np/accounts', { api_key: K1 });
await req('POST', '/api/np/accounts', { api_key: K2 });

// поля для update: лише непорожні, Ref і нова дата
assert.deepEqual(npUpdateProps({ Ref: 'r', Weight: '1', Description: '', OptionsSeat: [], Foo: 'x', PreferredDeliveryDate: '0001-01-01 00:00:00', AfterpaymentOnGoodsCost: '0.00' }, '05.12.2026'),
  { Ref: 'r', DateTime: '05.12.2026', Weight: '1' }, 'порожні, нульові й «0001-01-01» не передаємо');
const cod = npUpdateProps({ Ref: 'r', BackwardDeliverySum: '4400', BackwardDeliveryCargoType: 'Money', OptionsSeat: [{ weight: '4', volumetricWidth: '31', cost: '0', packRef: null }] }, '05.12.2026');
assert.deepEqual(cod.BackwardDeliveryData, [{ PayerType: 'Recipient', CargoType: 'Money', RedeliveryString: '4400' }], 'наложка зберігається');
assert.deepEqual(cod.OptionsSeat, [{ weight: '4', volumetricWidth: '31' }]);

// з відділення — нічого не потрібно
let p = await req('POST', '/api/np/pickup/prepare', { ttn: WH });
assert.deepEqual([p.found, p.door], [true, false]);

// адресний забір: кабінет знайдено (другий), заявки — доступні для ТТН
log.length = 0;
p = await req('POST', '/api/np/pickup/prepare', { ttn: DOOR });
assert.deepEqual([p.door, p.date, p.today, p.source, p.calls.map((x) => x.number)], [true, today, today, 'available', ['102-92258191', '102-92353804']], 'виконані заявки не пропонуємо');
assert.equal(p.calls[1].date, npD(addDays(today, 1)));
assert.equal((await db.get(`SELECT account_id FROM np_docs WHERE ttn = ?`, [DOOR])).account_id, p.accountId, 'кабінет ТТН запам’ятовано');

// перевірки
assert.match(await errOf(() => req('POST', '/api/np/pickup/apply', { ttn: DOOR, date: addDays(today, -1), call: '102-92353804' })), /минулому/);
assert.match(await errOf(() => req('POST', '/api/np/pickup/apply', { ttn: DOOR, date: today, call: '' })), /заявку на виклик/);
assert.match(await errOf(() => req('POST', '/api/np/pickup/apply', { ttn: WH, date: today, call: '102-92353804' })), /з відділення/);

// помилка НП при додаванні — дату змінено, але маркування не друкуємо, текст зрозумілий
insertFail = 'Courier call is closed';
const tomorrow = addDays(today, 1);
assert.match(await errOf(() => req('POST', '/api/np/pickup/apply', { ttn: DOOR, account: p.accountId, date: tomorrow, call: '102-92258191' })),
  /Дату змінено, але ТТН не додано до заявки 102-92258191: Courier call is closed\. Маркування не друкуємо/);
insertFail = '';

// успіх: дата вже завтра — update не потрібен; ТТН додано до заявки; записано в np_docs і журнал
log.length = 0;
const r = await req('POST', '/api/np/pickup/apply', { ttn: DOOR, account: p.accountId, date: tomorrow, call: '102-92353804' });
assert.deepEqual([r.ok, r.dateChanged, r.call], [true, false, '102-92353804']);
assert.ok(!log.includes('InternetDocument.update'), 'дата та сама — ТТН не змінюємо');
const row = await db.get(`SELECT pickup_call, pickup_date FROM np_docs WHERE ttn = ?`, [DOOR]);
assert.deepEqual([row.pickup_call, row.pickup_date], ['102-92353804', tomorrow]);
assert.ok(await db.get(`SELECT 1 FROM audit_log WHERE kind = 'np' AND action LIKE ?`, [`%${DOOR} → заявка 102-92353804%`]));
p = await req('POST', '/api/np/pickup/prepare', { ttn: DOOR });
assert.deepEqual(p.already, { call: '102-92353804', date: tomorrow });

// зміна дати назад на сьогодні — update
const r2 = await req('POST', '/api/np/pickup/apply', { ttn: DOOR, date: today, call: '102-92353804' });
assert.equal(r2.dateChanged, true);
assert.equal(DOCS[K2][DOOR].DateTime, npD(today));

// НП змінила інші поля ТТН при оновленні — помилка, маркування не друкуємо, запис у журналі
spoil = true;
assert.match(await errOf(() => req('POST', '/api/np/pickup/apply', { ttn: DOOR, date: tomorrow, call: '102-92353804' })), /змінились інші поля \(Cost: 4400 → 1\)/);
assert.ok(await db.get(`SELECT 1 FROM audit_log WHERE kind = 'np' AND action LIKE '%змінились поля%'`));
spoil = false;

// ТТН не з наших кабінетів
assert.deepEqual(await req('POST', '/api/np/pickup/prepare', { ttn: '20450000000001' }), { found: false, door: false });
// Чия ТТН: кабінет ТОВ — накладну ФОП не формуємо
let ow = await req('POST', '/api/np/owner', { ttn: DOOR });
assert.deepEqual([ow.found, ow.legal, ow.accountName], [true, true, 'ТОВ Ековент'], 'ТТН з кабінету ТОВ');
DOCS[K1] = { '20451606613799': { Ref: 'ref-fop', IntDocNumber: '20451606613799', ServiceType: 'WarehouseWarehouse' } };
ow = await req('POST', '/api/np/owner', { ttn: '20451606613799' });
assert.deepEqual([ow.found, ow.legal, ow.accountName], [true, false, 'ФОП Агафіца'], 'ТТН з кабінету ФОП');
assert.equal((await db.get(`SELECT account_id FROM np_docs WHERE ttn = ?`, ['20451606613799'])).account_id, ow.accountId, 'кабінет ТТН запам’ятовано');
log.length = 0;
ow = await req('POST', '/api/np/owner', { ttn: '20451606613799' });
assert.equal(log.length, 0, 'вдруге — без звернень до НП');
assert.equal((await req('POST', '/api/np/owner', { ttn: '20450000000002' })).found, false);
await db.run(`UPDATE np_docs SET phone = '971079795', day = ? WHERE ttn = ?`, [today, DOOR]);
log.length = 0;
ow = await req('POST', '/api/np/owner', { phone: '+380971079795', date: today });
assert.deepEqual([ow.found, ow.ttn, ow.legal, log.length], [true, DOOR, true, 0], 'без ТТН — з індексу за телефоном, без НП');

console.log('OK — адресний забір: дата відправки в ТТН, заявка на виклик кур’єра, лише для ТТН з адреси');
