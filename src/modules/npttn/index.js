// Модуль «Нова пошта: створення ТТН» — менеджери створюють експрес-накладні прямо на порталі.
//  - право np.ttn.create (власник і адміністратори — завжди; менеджеру вмикає власник у «Користувачах»);
//  - кабінети НП і ключі — з модуля «Маркування» (services.marking.npAccounts / npKey), ключ бачить лише сервер;
//  - відправник: здає у відділенні або кур'єр забирає з адреси; отримувач: фізособа або юрособа (ЄДРПОУ + контактна особа);
//  - куди: відділення, поштомат (1 місце, межі ваги й розмірів поштомата), кур'єром на адресу;
//    ServiceType = (Warehouse|Doors)(Warehouse|Doors); кожне місце — окремий запис OptionsSeat;
//  - хто платить (відправник / отримувач / третя особа), готівка чи безготівка; накладений платіж (BackwardDeliveryData)
//    або контроль оплати (AfterpaymentOnGoodsCost);
//  - створена ТТН — у таблиці np_ttns і в «Історії обробки». Інші модулі (Рітейл Епіцентру) створюють ТТН через create().
import { fail, need, nowIso, kyivDay, putSetting } from '../../core/common.js';
import { can } from '../../core/auth.js';
import {
  npDate, npSearchCities, npWarehousesFull, npStreets, npSenderFull, npCreateRecipient, npCreateOrgRecipient, npCreateAddress,
  npSaveDocument, npDeleteDocument, npThirdPersons, npSenderAddresses, npPrice, npDeliveryDate, npTrackMany,
} from '../../integrations/novaposhta.js';

const NAME_RE = /^[А-ЩЬЮЯҐЄІЇа-щьюяґєії'’ʼ-]{2,40}$/u;
export const TO_TYPES = { warehouse: 'Відділення', postomat: 'Поштомат', doors: 'Кур’єром на адресу' };
export const CARGO = { Parcel: 'Посилка', Cargo: 'Вантаж', Documents: 'Документи' };
export const PAYERS = { Sender: 'Відправник', Recipient: 'Отримувач', ThirdPerson: 'Третя особа' };
const PM_WEIGHT = 20; // поштомат: якщо НП не віддала межу — до 20 кг
const s = (v, n = 200) => String(v ?? '').trim().slice(0, n);
const num = (v) => { const x = Number(String(v ?? '').replace(/\s/g, '').replace(',', '.')); return Number.isFinite(x) ? Math.round(x * 100) / 100 : 0; };
const ref = (o) => (o && typeof o === 'object' && s(o.ref, 40) ? { ...o, ref: s(o.ref, 40), name: s(o.name, 300) } : null);
const parse = (v) => { try { return v ? JSON.parse(v) : null; } catch { return null; } };
const addDays = (day, n) => { const d = new Date(`${day}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
function phoneOf(v, who) {
  let p = String(v ?? '').replace(/\D/g, '');
  if (/^0\d{9}$/.test(p)) p = `38${p}`;
  if (!/^380\d{9}$/.test(p)) throw fail(400, `Телефон ${who}: 0XXXXXXXXX або 380XXXXXXXXX.`);
  return p;
}
function namesOf(r, who) {
  const name = (v) => s(v, 40).replace(/\s+/g, '');
  const out = { last: name(r.last), first: name(r.first), middle: name(r.middle) };
  if (!NAME_RE.test(out.last) || !NAME_RE.test(out.first)) throw fail(400, `Вкажіть прізвище й ім’я ${who} українськими літерами (так вимагає Нова пошта).`);
  if (out.middle && !NAME_RE.test(out.middle)) throw fail(400, `По батькові ${who} — українськими літерами або залиште порожнім.`);
  return out;
}
export const fullName = (r) => [r.last, r.first, r.middle].filter(Boolean).join(' ');
// Розміри місця вміщуються в межі (порівнюємо відсортовані сторони — коробку можна повернути).
export const fits = (seat, lim) => {
  const a = [seat.length, seat.width, seat.height].sort((x, y) => y - x);
  const b = [lim.length, lim.width, lim.height].sort((x, y) => y - x);
  return b.every((x) => x > 0) ? a.every((x, i) => x <= b[i]) : true;
};

// Дані форми → перевірені дані ТТН (або зрозуміла помилка). today — день у Києві (для тестів).
export function checkTtn(b, today = kyivDay()) {
  b = b && typeof b === 'object' ? b : {};
  const sn = b.sender || {};
  const account = Number(b.account) || 0;
  if (!account) throw fail(400, 'Оберіть кабінет Нової пошти.');
  if (!s(sn.ref, 40) || !s(sn.contact, 40)) throw fail(400, 'Оберіть контактну особу відправника.');
  const from = sn.from === 'doors' ? 'doors' : 'warehouse';
  const sender = {
    ref: s(sn.ref, 40), name: s(sn.name, 200), contact: s(sn.contact, 40), contactName: s(sn.contactName, 120), phone: phoneOf(sn.phone, 'відправника'),
    from, city: ref(sn.city), warehouse: from === 'warehouse' ? ref(sn.warehouse) : null, address: from === 'doors' ? ref(sn.address) : null,
  };
  if (!sender.city) throw fail(400, 'Оберіть місто відправки.');
  if (from === 'warehouse' && !sender.warehouse) throw fail(400, 'Оберіть відділення відправки.');
  if (from === 'doors' && !sender.address) throw fail(400, 'Оберіть адресу, звідки кур’єр забере відправлення.');

  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(b.date || '')) ? String(b.date) : today;
  if (date < today) throw fail(400, 'Дата відправки не може бути в минулому.');
  if (date > addDays(today, 30)) throw fail(400, 'Дата відправки — не далі ніж за 30 днів.');

  const rc = b.recipient || {};
  const kind = rc.kind === 'org' ? 'org' : 'person';
  const recipient = { kind, ...namesOf(rc, kind === 'org' ? 'контактної особи отримувача' : 'отримувача'), phone: phoneOf(rc.phone, 'отримувача'), edrpou: '', orgName: '' };
  if (kind === 'org') {
    recipient.edrpou = String(rc.edrpou ?? '').replace(/\D/g, '');
    if (!/^(\d{8}|\d{10})$/.test(recipient.edrpou)) throw fail(400, 'ЄДРПОУ — 8 цифр (для ФОП — ІПН, 10 цифр).');
    recipient.orgName = s(rc.orgName, 200);
  }

  const tt = b.to || {};
  const type = TO_TYPES[tt.type] ? tt.type : '';
  if (!type) throw fail(400, 'Оберіть, куди доставити: відділення, поштомат чи кур’єром на адресу.');
  const to = { type, city: ref(tt.city), warehouse: null, street: null, house: '', flat: '' };
  if (!to.city) throw fail(400, 'Оберіть населений пункт отримувача зі списку Нової пошти.');
  if (type === 'doors') {
    to.street = ref(tt.street);
    to.house = s(tt.house, 20);
    to.flat = s(tt.flat, 20);
    if (!to.street) throw fail(400, 'Оберіть вулицю отримувача зі списку Нової пошти.');
    if (!to.house) throw fail(400, 'Вкажіть номер будинку отримувача.');
  } else {
    to.warehouse = ref(tt.warehouse);
    if (!to.warehouse) throw fail(400, type === 'postomat' ? 'Оберіть поштомат зі списку.' : 'Оберіть відділення зі списку.');
    const l = tt.warehouse.limits || {};
    to.warehouse.limits = { weight: num(l.weight), length: num(l.length), width: num(l.width), height: num(l.height) };
    to.warehouse.number = s(tt.warehouse.number, 10);
  }

  const cg = b.cargo || {};
  const cargoType = CARGO[cg.type] ? cg.type : 'Parcel';
  const description = s(cg.description, 100);
  if (description.length < 3) throw fail(400, 'Вкажіть опис вмісту відправлення.');
  const declared = Math.round(num(cg.declared));
  if (!(declared >= 1)) throw fail(400, 'Вкажіть оголошену вартість, грн.');
  const rawSeats = Array.isArray(cg.seats) ? cg.seats : [];
  if (!rawSeats.length) throw fail(400, 'Додайте хоча б одне місце (вага й розміри).');
  if (rawSeats.length > 30) throw fail(400, 'Не більше 30 місць в одній ТТН.');
  const seats = rawSeats.map((x, i) => {
    const seat = { weight: num(x?.weight), length: Math.round(num(x?.length)), width: Math.round(num(x?.width)), height: Math.round(num(x?.height)) };
    if (!(seat.weight > 0)) throw fail(400, `Вкажіть вагу місця ${i + 1}, кг.`);
    if (cargoType !== 'Documents' && !(seat.length > 0 && seat.width > 0 && seat.height > 0)) throw fail(400, `Вкажіть розміри місця ${i + 1} (довжина × ширина × висота, см).`);
    return seat;
  });
  if (type === 'postomat') {
    if (seats.length > 1) throw fail(400, `У поштомат — лише одне місце (зараз ${seats.length}). Оберіть відділення або залиште одне місце.`);
    const lim = to.warehouse.limits;
    const maxW = lim.weight || PM_WEIGHT;
    if (seats[0].weight > maxW) throw fail(400, `У цей поштомат — до ${maxW} кг на місце.`);
    if (!fits(seats[0], lim)) throw fail(400, `Місце ${seats[0].length}×${seats[0].width}×${seats[0].height} см не вміщується в поштомат (до ${lim.length}×${lim.width}×${lim.height} см).`);
  }

  const py = b.pay || {};
  const payer = PAYERS[py.payer] ? py.payer : 'Recipient';
  let method = py.method === 'NonCash' ? 'NonCash' : 'Cash';
  const third = payer === 'ThirdPerson' ? ref(py.third) : null;
  if (payer === 'ThirdPerson') {
    if (!third) throw fail(400, 'Оберіть третю особу, яка платить за доставку.');
    method = 'NonCash';
  }
  if (payer === 'Recipient' && kind === 'person' && method === 'NonCash') throw fail(400, 'Фізособа не може платити за доставку безготівкою — оберіть «Готівка» або іншого платника.');

  const mn = b.money || {};
  // Гроші за товар при отриманні — лише «Контроль оплати» (на рахунок) або «Не беремо». Накладений платіж (грошовий переказ НП)
  // власник вимкнув 31.12.2026: такі ТТН не створюємо.
  if (mn.kind === 'cod') throw fail(400, 'Накладений платіж вимкнено. Оберіть «Контроль оплати» (гроші на рахунок) або «Не беремо».');
  const moneyKind = mn.kind === 'ctrl' ? 'ctrl' : 'none';
  const sum = moneyKind === 'none' ? 0 : Math.round(num(mn.sum) * 100) / 100;
  if (moneyKind !== 'none' && !(sum > 0)) throw fail(400, 'Вкажіть суму контролю оплати.');
  if (sum > declared) throw fail(400, 'Оголошена вартість має бути не меншою за суму, яку платять при отриманні.');
  const money = { kind: moneyKind, sum, payer: mn.payer === 'Sender' ? 'Sender' : 'Recipient' };

  return {
    account, sender, date, recipient, to, payer, method, third, money,
    cargo: { type: cargoType, description, declared, seats },
    orderRef: s(b.order_ref, 40), note: s(b.note, 100),
  };
}

export const serviceOf = (t) => `${t.sender.from === 'doors' ? 'Doors' : 'Warehouse'}${t.to.type === 'doors' ? 'Doors' : 'Warehouse'}`;
const r2 = (x) => Math.round(x * 100) / 100;
export const totalWeight = (t) => r2(t.cargo.seats.reduce((a, x) => a + x.weight, 0));
const seatProps = (t) => (t.cargo.type === 'Documents' ? {} : {
  VolumeGeneral: String(Math.round((t.cargo.seats.reduce((a, x) => a + x.length * x.width * x.height, 0) / 1e6) * 10000) / 10000),
  OptionsSeat: t.cargo.seats.map((x) => ({
    volumetricVolume: String(r2((x.length * x.width * x.height) / 4000)), volumetricWidth: String(x.width), volumetricLength: String(x.length),
    volumetricHeight: String(x.height), weight: String(x.weight),
  })),
});
// Поля InternetDocument.save (отримувач і його адреса — вже створені в НП).
export function docProps(t, rec, recAddress) {
  return {
    PayerType: t.payer, PaymentMethod: t.method, DateTime: npDate(t.date), CargoType: t.cargo.type,
    Weight: String(totalWeight(t)), SeatsAmount: String(t.cargo.seats.length), ServiceType: serviceOf(t),
    Description: t.cargo.description, Cost: String(t.cargo.declared),
    CitySender: t.sender.city.ref, Sender: t.sender.ref, SenderAddress: t.sender.from === 'doors' ? t.sender.address.ref : t.sender.warehouse.ref,
    ContactSender: t.sender.contact, SendersPhone: t.sender.phone,
    CityRecipient: t.to.city.ref, Recipient: rec.ref, RecipientAddress: recAddress, ContactRecipient: rec.contact, RecipientsPhone: t.recipient.phone,
    ...(t.third ? { ThirdPerson: t.third.ref } : {}),
    ...(t.money.kind === 'cod' ? { BackwardDeliveryData: [{ PayerType: t.money.payer, CargoType: 'Money', RedeliveryString: String(t.money.sum) }] } : {}),
    ...(t.money.kind === 'ctrl' ? { AfterpaymentOnGoodsCost: String(t.money.sum) } : {}),
    ...(t.orderRef ? { InfoRegClientBarcodes: t.orderRef } : {}),
    ...(t.note ? { AdditionalInformation: t.note } : {}),
    ...seatProps(t),
  };
}
export const placeText = (t) => `${t.to.city.name}, ${t.to.type === 'doors' ? `кур’єром: ${t.to.street.name}, ${t.to.house}${t.to.flat ? `, кв. ${t.to.flat}` : ''}` : t.to.warehouse.name}`;

export function mountNpTtn(app, { db, fetchFn, services = {} }) {
  const keyOf = (account) => {
    if (!services.marking?.npKey) throw fail(400, 'Модуль Нової пошти не підключено.');
    return services.marking.npKey(account);
  };
  const accounts = async () => {
    const list = await (services.marking?.npAccounts?.() ?? []);
    if (!list.length) throw fail(400, 'Немає підключеного кабінету Нової пошти — власник додає його в «Налаштування → Доставка».');
    return list;
  };
  const userOf = (c) => c.get('user') || {};
  const lastKey = (c) => `npttn_last:${userOf(c).id || 0}`;

  // ---------- кабінети, відправник, довідники ----------
  app.get('/api/npttn/accounts', async (c) => {
    need(c, 'np.ttn.create');
    const last = parse((await db.get(`SELECT value FROM settings WHERE key = ?`, [lastKey(c)]))?.value);
    return c.json({ accounts: (await accounts()).map((a) => ({ id: a.id, name: a.name, sender: a.sender_name, code: a.sender_code })), last });
  });
  // Відправник обраного кабінету: контрагент, контактні особи, адреси (для забору кур'єром), треті особи. 3–4 запити до НП.
  app.get('/api/npttn/sender', async (c) => {
    need(c, 'np.ttn.create');
    const id = Number(c.req.query('account')) || 0;
    const key = await keyOf(id);
    const sender = await npSenderFull(fetchFn, key);
    if (!sender.ref) throw fail(400, 'У кабінеті Нової пошти не знайдено відправника — перевірте ключ у «Налаштування → Доставка».');
    const [addresses, third] = await Promise.all([
      npSenderAddresses(fetchFn, key, sender.ref).catch((e) => { if (e.pending) throw e; return []; }),
      npThirdPersons(fetchFn, key).catch((e) => { if (e.pending) throw e; return []; }),
    ]);
    return c.json({ account: id, sender, addresses, third });
  });
  app.get('/api/npttn/np/:what{cities|warehouses|streets}', async (c) => {
    need(c, 'np.ttn.create');
    const key = await keyOf(Number(c.req.query('account')) || 0);
    const what = c.req.param('what');
    const q = s(c.req.query('q'), 60);
    const city = s(c.req.query('city'), 40);
    if (what === 'cities') return c.json({ rows: q.length < 2 ? [] : await npSearchCities(fetchFn, key, q) });
    if (!city) throw fail(400, 'Спершу оберіть населений пункт.');
    if (what === 'warehouses') return c.json({ rows: await npWarehousesFull(fetchFn, key, city, q, ['warehouse', 'postomat'].includes(c.req.query('kind')) ? c.req.query('kind') : '') });
    return c.json({ rows: q.length < 2 ? [] : await npStreets(fetchFn, key, city, q) });
  });
  // Нова адреса відправника (звідки забирає кур'єр): вулиця з довідника, будинок.
  app.post('/api/npttn/sender-address', async (c) => {
    need(c, 'np.ttn.create');
    const b = await c.req.json().catch(() => ({}));
    if (!s(b.sender, 40) || !s(b.street?.ref, 40) || !s(b.house, 20)) throw fail(400, 'Оберіть вулицю й укажіть будинок.');
    const key = await keyOf(Number(b.account) || 0);
    const r = await npCreateAddress(fetchFn, key, { counterparty: s(b.sender, 40), street: s(b.street.ref, 40), house: s(b.house, 20), flat: s(b.flat, 20), note: s(b.note, 100) });
    return c.json({ ref: r, name: `${s(b.street.name, 150)}, ${s(b.house, 20)}${b.flat ? `, ${s(b.flat, 20)}` : ''}` });
  });

  // ---------- вартість і дата доставки (без створення ТТН) ----------
  app.post('/api/npttn/price', async (c) => {
    need(c, 'np.ttn.create');
    const t = checkTtn(await c.req.json().catch(() => ({})));
    const key = await keyOf(t.account);
    const service = serviceOf(t);
    const price = await npPrice(fetchFn, key, {
      CitySender: t.sender.city.ref, CityRecipient: t.to.city.ref, Weight: String(totalWeight(t)), ServiceType: service, Cost: String(t.cargo.declared),
      CargoType: t.cargo.type, SeatsAmount: String(t.cargo.seats.length), ...seatProps(t),
      ...(t.money.kind === 'cod' ? { RedeliveryCalculate: { CargoType: 'Money', Amount: String(t.money.sum) } } : {}),
    });
    const estimated = await npDeliveryDate(fetchFn, key, { date: npDate(t.date), service, citySender: t.sender.city.ref, cityRecipient: t.to.city.ref }).catch((e) => { if (e.pending) throw e; return ''; });
    return c.json({ ...price, estimated });
  });

  // ---------- створити ТТН ----------
  // opts: { source: 'np' | 'epr', sourceId, log: false — запис в «Історію» робить модуль-викликач }. Повертає рядок np_ttns.
  async function create(c, body, opts = {}) {
    const t = checkTtn(body);
    const nonce = s(body?.nonce, 60) || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const key = await keyOf(t.account);
    const acc = (await accounts()).find((a) => a.id === t.account);
    const u = userOf(c);
    const ins = await db.run(`INSERT INTO np_ttns (nonce, account_id, account_name, source, source_id, order_ref, user_id, user_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(nonce) DO NOTHING`,
      [nonce, t.account, s(acc?.name, 120), opts.source || 'np', s(opts.sourceId, 40), t.orderRef, u.id || null, s(u.name || u.login, 80), nowIso()]);
    if (!ins.changes) throw fail(409, 'Цю ТТН уже створюють — оновіть сторінку за хвилину.');
    let doc;
    let rec;
    try {
      rec = t.recipient.kind === 'org' ? await npCreateOrgRecipient(fetchFn, key, t.recipient) : await npCreateRecipient(fetchFn, key, t.recipient);
      const recAddress = t.to.type === 'doors' ? await npCreateAddress(fetchFn, key, { counterparty: rec.ref, street: t.to.street.ref, house: t.to.house, flat: t.to.flat }) : t.to.warehouse.ref;
      doc = await npSaveDocument(fetchFn, key, docProps(t, rec, recAddress));
    } catch (e) {
      await db.run(`DELETE FROM np_ttns WHERE nonce = ? AND ttn = ''`, [nonce]);
      if (e.pending) throw e;
      throw e.status ? e : fail(502, e.message);
    }
    const recipientName = t.recipient.kind === 'org' ? (rec.name || t.recipient.orgName || `ЄДРПОУ ${t.recipient.edrpou}`) : fullName(t.recipient);
    const contact = fullName(t.recipient);
    const payload = { ...body, nonce: undefined };
    await db.run(`UPDATE np_ttns SET ttn = ?, doc_ref = ?, recipient = ?, contact = ?, phone = ?, place = ?, service = ?, seats = ?, weight = ?, declared = ?, cod = ?, ctrl = ?, cost = ?, estimated = ?, send_date = ?, payload = ? WHERE nonce = ?`,
      [doc.ttn, doc.ref, s(recipientName, 200), s(contact, 120), t.recipient.phone, s(placeText(t), 300), serviceOf(t), t.cargo.seats.length, totalWeight(t), t.cargo.declared,
        t.money.kind === 'cod' ? t.money.sum : 0, t.money.kind === 'ctrl' ? t.money.sum : 0, doc.cost, doc.estimated, t.date, JSON.stringify(payload), nonce]);
    const row = await db.get(`SELECT * FROM np_ttns WHERE nonce = ?`, [nonce]);
    if (opts.log !== false) {
      const money = t.money.kind === 'cod' ? `, накладений платіж ${t.money.sum} грн` : t.money.kind === 'ctrl' ? `, контроль оплати ${t.money.sum} грн` : '';
      await services.activity?.log(c, { area: 'np', act: 'ttn', text: `створено ТТН ${doc.ttn} (Нова пошта, ${placeText(t)}${money})`, crm: /^\d{1,10}$/.test(t.orderRef) ? t.orderRef : '', ref: /^\d{1,10}$/.test(t.orderRef) ? '' : t.orderRef, party: recipientName, total: t.cargo.declared, ttn: doc.ttn });
    }
    if (body?.remember !== false) {
      await putSetting(db, lastKey(c), JSON.stringify({ account: t.account, sender: { contact: t.sender.contact, from: t.sender.from, city: t.sender.city, warehouse: t.sender.warehouse, address: t.sender.address }, description: t.cargo.description, payer: t.payer, method: t.method })).catch(() => 0);
    }
    return { ...row, recipient_info: { contact, phone: t.recipient.phone, kind: t.recipient.kind, name: recipientName } };
  }
  app.post('/api/npttn/create', async (c) => {
    need(c, 'np.ttn.create');
    const r = await create(c, await c.req.json().catch(() => ({})), { source: 'np' });
    return c.json({ ok: true, id: r.id, ttn: r.ttn, cost: r.cost, estimated: r.estimated, service: r.service, account: r.account_id });
  });

  // ---------- створені ТТН ----------
  const pub = (r) => ({
    id: r.id, ttn: r.ttn, account_id: r.account_id, account: r.account_name, source: r.source, source_id: r.source_id, order_ref: r.order_ref,
    recipient: r.recipient, contact: r.contact, phone: r.phone, place: r.place, service: r.service, seats: r.seats, weight: r.weight, declared: r.declared,
    cod: r.cod, ctrl: r.ctrl, cost: r.cost, estimated: r.estimated, send_date: r.send_date, status: r.status, status_at: r.status_at,
    user_id: r.user_id, user: r.user_name, created_at: r.created_at, deleted_at: r.deleted_at, deleted_by: r.deleted_by,
  });
  app.get('/api/npttn/list', async (c) => {
    need(c, 'np.ttn.create');
    const q = s(c.req.query('q'), 60).replace(/\s/g, '');
    const w = [`ttn != ''`];
    const p = [];
    if (c.req.query('mine') === '1') { w.push('user_id = ?'); p.push(userOf(c).id || 0); }
    if (Number(c.req.query('account'))) { w.push('account_id = ?'); p.push(Number(c.req.query('account'))); }
    if (c.req.query('deleted') !== '1') w.push(`deleted_at = ''`);
    if (q) { w.push(`(ttn LIKE ? OR phone LIKE ? OR recipient LIKE ? OR contact LIKE ? OR order_ref LIKE ?)`); p.push(`%${q}%`, `%${q.replace(/\D/g, '') || q}%`, `%${q}%`, `%${q}%`, `%${q}%`); }
    const rows = await db.all(`SELECT * FROM np_ttns WHERE ${w.join(' AND ')} ORDER BY created_at DESC LIMIT 200`, p);
    return c.json({ rows: rows.map(pub) });
  });
  app.get('/api/npttn/:id{[0-9]+}', async (c) => {
    need(c, 'np.ttn.create');
    const r = await db.get(`SELECT * FROM np_ttns WHERE id = ? AND ttn != ''`, [Number(c.req.param('id'))]);
    if (!r) throw fail(404, 'ТТН не знайдено.');
    return c.json({ ...pub(r), payload: parse(r.payload) });
  });
  // Статуси з відстеження НП (до 100 ТТН кабінету одним запитом).
  app.post('/api/npttn/track', async (c) => {
    need(c, 'np.ttn.create');
    const rows = await db.all(`SELECT id, ttn, account_id, phone FROM np_ttns WHERE ttn != '' AND deleted_at = '' ORDER BY created_at DESC LIMIT 100`);
    const by = new Map();
    for (const r of rows) by.set(r.account_id, [...(by.get(r.account_id) || []), r]);
    const st = [];
    for (const [acc, list] of by) {
      const got = await npTrackMany(fetchFn, await keyOf(acc), list.map((r) => ({ ttn: r.ttn, phone: r.phone }))).catch((e) => { if (e.pending) throw e; return new Map(); });
      for (const r of list) { const x = got.get(r.ttn); if (x?.status) st.push([`UPDATE np_ttns SET status = ?, status_at = ? WHERE id = ?`, [x.status, nowIso(), r.id]]); }
    }
    if (st.length) await db.batch(st);
    return c.json({ ok: true, updated: st.length });
  });
  // Видалити ТТН у НП (поки її не здали): той, хто створив, або власник / адміністратор.
  async function remove(c, id, { log = true } = {}) {
    const r = await db.get(`SELECT * FROM np_ttns WHERE id = ? AND ttn != ''`, [Number(id)]);
    if (!r) throw fail(404, 'ТТН не знайдено.');
    if (r.deleted_at) throw fail(400, `ТТН ${r.ttn} уже видалено.`);
    const u = userOf(c);
    if (r.user_id !== u.id && !can(u, 'users')) throw fail(403, 'Видалити ТТН може той, хто її створив, або власник.');
    try { await npDeleteDocument(fetchFn, await keyOf(r.account_id), r.doc_ref); }
    catch (e) { if (e.pending) throw e; throw fail(400, `${e.message.replace(/^Нова пошта: /, 'Нова пошта не видалила ТТН: ')}. Якщо посилку вже здали — ТТН видалити не можна.`); }
    await db.run(`UPDATE np_ttns SET deleted_at = ?, deleted_by = ? WHERE id = ?`, [nowIso(), s(u.name || u.login, 80), r.id]);
    if (log) await services.activity?.log(c, { area: 'np', act: 'cancel', text: `видалено ТТН ${r.ttn}`, crm: /^\d{1,10}$/.test(r.order_ref) ? r.order_ref : '', ttn: r.ttn, party: r.recipient });
    return r;
  }
  app.delete('/api/npttn/:id{[0-9]+}', async (c) => {
    need(c, 'np.ttn.create');
    await remove(c, c.req.param('id'));
    return c.json({ ok: true });
  });
  const byId = (id) => db.get(`SELECT * FROM np_ttns WHERE id = ?`, [Number(id)]);
  return { create, remove, byId };
}
