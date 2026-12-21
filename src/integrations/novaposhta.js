// Клієнт API Нової пошти 2.0 (https://api.novaposhta.ua/v2.0/json/). Лише те, що потрібно для маркування:
// перевірка ключа (відправник кабінету), список ТТН кабінету за день, PDF маркування 100×100.
// API 2.0 завжди відповідає HTTP 200 — помилки приходять у { success: false, errors: [...] }.

export const NP_API = 'https://api.novaposhta.ua/v2.0/json/';
export const NP_PRINT = 'https://my.novaposhta.ua/orders/printMarking100x100';

export async function npCall(fetchFn, apiKey, modelName, calledMethod, methodProperties = {}) {
  let res;
  try {
    res = await fetchFn(NP_API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey, modelName, calledMethod, methodProperties }),
    });
  } catch (e) {
    if (e.pending) throw e;
    throw Object.assign(new Error('Нова пошта не відповідає. Спробуйте ще раз за хвилину.'), { status: 502 });
  }
  const j = await res.json().catch(() => null);
  if (!j) throw Object.assign(new Error(`Нова пошта: помилка ${res.status}`), { status: 502 });
  if (!j.success) {
    // errors / warnings / errorCodes бувають масивом, об'єктом {код: текст} або рядком — приводимо до списку.
    const list = (v) => (Array.isArray(v) ? v : v && typeof v === 'object' ? Object.values(v) : v ? [v] : []);
    const msg = [...list(j.errors), ...list(j.warnings)].filter((x) => typeof x === 'string' && x.trim()).join('; ');
    throw Object.assign(new Error(`Нова пошта: ${msg || 'запит не виконано'}`), { status: 400, npErrors: list(j.errorCodes).map(String) });
  }
  return Array.isArray(j.data) ? j.data : [];
}

// Хто відправник у кабінеті (для перевірки ключа і підпису кабінету).
export async function npSender(fetchFn, apiKey) {
  const list = await npCall(fetchFn, apiKey, 'Counterparty', 'getCounterparties', { CounterpartyProperty: 'Sender', Page: '1' });
  const s = list[0] || {};
  return { name: String(s.Description || s.CounterpartyFullName || '').trim(), code: String(s.EDRPOU || '').trim() };
}

// «2026-10-21» → «21.10.2026» (формат дат API 2.0)
export const npDate = (day) => day.split('-').reverse().join('.');
// Останні 9 цифр телефону — однаково для «+380 67…», «067…» і «38067…».
export const phone9 = (p) => String(p || '').replace(/\D/g, '').slice(-9);

// Одна сторінка ТТН кабінету, створених за день. Повертає лише потрібні поля.
export async function npDocumentsPage(fetchFn, apiKey, day, page) {
  const list = await npCall(fetchFn, apiKey, 'InternetDocument', 'getDocumentList', {
    DateTimeFrom: npDate(day), DateTimeTo: npDate(day), Page: String(page), GetFullList: '0',
  });
  return list.map((d) => ({
    ttn: String(d.IntDocNumber || '').trim(),
    phone: phone9(d.RecipientsPhone || d.RecipientContactPhone || d.PhoneRecipient || ''),
    orderRef: String(d.InfoRegClientBarcodes || d.ClientBarcode || '').trim(),
    recipient: String(d.RecipientContactPerson || d.RecipientDescription || '').trim().slice(0, 120),
    service: String(d.ServiceType || '').trim().slice(0, 40),
  })).filter((d) => /^\d{10,20}$/.test(d.ttn));
}

// Тип доставки ТТН («DoorsWarehouse», «WarehouseWarehouse»…) — з відстеження відправлення ключем кабінету-відправника.
export async function npServiceType(fetchFn, apiKey, ttn) {
  const list = await npCall(fetchFn, apiKey, 'TrackingDocument', 'getStatusDocuments', { Documents: [{ DocumentNumber: ttn, Phone: '' }] });
  return String(list[0]?.ServiceType || '').trim().slice(0, 40);
}
// Статус відправлення для відстеження (з телефоном отримувача НП віддає повні дані, без нього — основне).
export async function npTracking(fetchFn, apiKey, ttn, phone = '') {
  const list = await npCall(fetchFn, apiKey, 'TrackingDocument', 'getStatusDocuments', { Documents: [{ DocumentNumber: ttn, Phone: phone }] });
  const d = list[0] || {};
  return {
    status: String(d.Status || '').trim().slice(0, 200),
    code: String(d.StatusCode || ''),
    city: String(d.CityRecipient || '').trim().slice(0, 80),
    warehouse: String(d.WarehouseRecipient || '').trim().slice(0, 160),
    scheduled: String(d.ScheduledDeliveryDate || '').trim().slice(0, 30),
    received: String(d.RecipientDateTime || '').trim().slice(0, 30),
    // ЕН, створена на основі цієї (повернення, переадресація), і її тип.
    basis: String(d.LastCreatedOnTheBasisNumber || '').trim().slice(0, 40),
    basisType: String(d.LastCreatedOnTheBasisDocumentType || '').trim().slice(0, 40),
  };
}
// Адресний (кур'єрський) забір: відправлення забирає кур'єр НП з адреси відправника — тип доставки «Doors…».
export const isDoorPickup = (service) => /^Doors/i.test(String(service || ''));

// ---------------------------------------------------------------- адресний забір: дата відправки і виклик кур'єра
// Методи — як у Бізнес-кабінеті НП (new.novaposhta.ua): CarCallGeneral.* і InternetDocument.getEWTemplateList / update.
// ТТН кабінету за номером (усі поля, як для редагування). null — ТТН не з цього кабінету.
export async function npDocByNumber(fetchFn, apiKey, ttn) {
  const list = await npCall(fetchFn, apiKey, 'InternetDocument', 'getEWTemplateList', { IntDocNumber: String(ttn) }).catch((e) => { if (e.pending) throw e; return []; });
  return list.find((d) => String(d.IntDocNumber || d.Number || '') === String(ttn)) || null;
}
// Заявки на виклик кур'єра, до яких можна додати цю ТТН (як у кабінеті «Додати до заявки»); порожньо — загальний список.
const callOf = (x) => ({
  number: String(x.Number || x.Barcode || '').trim(), ref: String(x.Ref || '').trim(),
  date: String(x.PreferredDeliveryDate || '').trim().slice(0, 30), interval: String(x.TimeIntervalDescription || '').trim().slice(0, 40),
  address: String(x.SenderAddressDescription || '').trim().slice(0, 200), status: String(x.StatusDescription || x.Status || '').trim().slice(0, 60),
  created: String(x.DateTime || '').trim().slice(0, 30),
});
// Виконані й відмінені заявки не пропонуємо (до них ТТН уже не додати).
const CLOSED_CALL = /викон|відмін|скасов|done|rejection|cancel/i;
export async function npCourierCalls(fetchFn, apiKey, ttn) {
  let list = await npCall(fetchFn, apiKey, 'CarCallGeneral', 'getAvailableOrdersList', { Number: String(ttn) });
  let source = 'available';
  if (!list.length) {
    list = await npCall(fetchFn, apiKey, 'CarCallGeneral', 'getOrdersListCourierCall', { Page: 1, Limit: 20 });
    source = 'all';
  }
  return { source, calls: list.map(callOf).filter((x) => x.number && !CLOSED_CALL.test(x.status)) };
}
// Додати ТТН до заявки на виклик кур'єра (номер заявки «102-…»).
export async function npAddToCourierCall(fetchFn, apiKey, number, ttns) {
  return (await npCall(fetchFn, apiKey, 'CarCallGeneral', 'insertDocuments', { Number: String(number), LinkedDocuments: ttns.map(String) }))[0] || {};
}
// Дата відправки ТТН (дд.мм.рррр): InternetDocument.update з усіма полями ТТН (як при редагуванні в кабінеті).
const DOC_FIELDS = ['PayerType', 'PaymentMethod', 'CargoType', 'Weight', 'ServiceType', 'SeatsAmount', 'Description', 'Cost', 'VolumeGeneral',
  'CitySender', 'Sender', 'SenderAddress', 'ContactSender', 'SendersPhone', 'CityRecipient', 'Recipient', 'RecipientAddress', 'ContactRecipient',
  'RecipientsPhone', 'AfterpaymentOnGoodsCost', 'InfoRegClientBarcodes', 'AdditionalInformation', 'TimeInterval', 'DeliveryByHand', 'SaturdayDelivery'];
const SEAT_FIELDS = ['volumetricVolume', 'volumetricWidth', 'volumetricLength', 'volumetricHeight', 'weight'];
const emptyVal = (v) => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length) || /^0001-01-01/.test(String(v));
const money = (v) => Number(String(v ?? '').replace(',', '.')) || 0;
export function npUpdateProps(doc, dateTime) {
  const out = { Ref: doc.Ref, DateTime: dateTime };
  for (const k of DOC_FIELDS) {
    const v = doc[k];
    if (emptyVal(v)) continue;
    if (k === 'AfterpaymentOnGoodsCost' && !money(v)) continue;
    if ((k === 'DeliveryByHand' || k === 'SaturdayDelivery') && !Number(v)) continue;
    out[k] = v;
  }
  if (!emptyVal(doc.PreferredDeliveryDate)) out.PreferredDeliveryDate = doc.PreferredDeliveryDate;
  if (Array.isArray(doc.OptionsSeat) && doc.OptionsSeat.length) {
    out.OptionsSeat = doc.OptionsSeat.map((x) => Object.fromEntries(SEAT_FIELDS.filter((k) => !emptyVal(x?.[k])).map((k) => [k, x[k]])));
  }
  // Накладений платіж (зворотна доставка грошей) — інакше після оновлення він би зник.
  if (money(doc.BackwardDeliverySum) || money(doc.BackwardDeliveryMoney)) {
    out.BackwardDeliveryData = [{ PayerType: 'Recipient', CargoType: doc.BackwardDeliveryCargoType || 'Money', RedeliveryString: String(money(doc.BackwardDeliverySum) || money(doc.BackwardDeliveryMoney)) }];
  }
  return out;
}
// Поля, які після зміни дати мають лишитися такими самими (звіряємо, перечитавши ТТН).
const KEEP = ['Cost', 'Weight', 'SeatsAmount', 'PayerType', 'PaymentMethod', 'RecipientsPhone', 'RecipientAddress', 'CityRecipient', 'AfterpaymentOnGoodsCost', 'BackwardDeliverySum', 'ServiceType'];
const norm = (k, v) => (['Cost', 'Weight', 'AfterpaymentOnGoodsCost', 'BackwardDeliverySum', 'SeatsAmount'].includes(k) ? money(v) : String(v ?? '').trim());
export function npDocDiff(a, b) {
  return KEEP.filter((k) => norm(k, a[k]) !== norm(k, b[k])).map((k) => `${k}: ${a[k] ?? '—'} → ${b[k] ?? '—'}`);
}
export async function npSetSendDate(fetchFn, apiKey, doc, dateTime) {
  return (await npCall(fetchFn, apiKey, 'InternetDocument', 'update', npUpdateProps(doc, dateTime)))[0] || {};
}

// PDF маркування 100×100. Повертає байти PDF або null, якщо ТТН не з цього кабінету (НП віддає не PDF).
export async function npMarkingPdf(fetchFn, apiKey, ttn) {
  const res = await fetchFn(`${NP_PRINT}/orders[]/${encodeURIComponent(ttn)}/type/pdf/apiKey/${encodeURIComponent(apiKey)}`);
  if (!res.ok) return null;
  const buf = new Uint8Array(await res.arrayBuffer());
  const isPdf = buf.length > 4 && buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46; // %PDF
  return isPdf ? buf : null;
}

// Дата НП («2026-10-31 12:10:00», «31.10.2026 12:10:00» або «31-10-2026 12:10:00» — так у відстеженні) → «2026-10-31T12:10:00»; інакше порожньо.
export function npDateIso(v) {
  const s = String(v || '').trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}T${m[4] || '00'}:${m[5] || '00'}:00`;
  m = /^(\d{2})[.-](\d{2})[.-](\d{4})(?:\s+(\d{2}):(\d{2}))?/.exec(s);
  return m ? `${m[3]}-${m[2]}-${m[1]}T${m[4] || '00'}:${m[5] || '00'}:00` : '';
}
// Відстеження до 100 ТТН одним запитом. docs: [{ ttn, phone }] (телефон відправника або отримувача дає повні дані).
// Повертає Map ТТН → { code, status, city, warehouse, created, arrived, received, paidFrom, storage, basis, basisType, recipient, recipientPhone, cargo, cost, cod }.
export async function npTrackMany(fetchFn, apiKey, docs) {
  const list = await npCall(fetchFn, apiKey, 'TrackingDocument', 'getStatusDocuments', {
    Documents: docs.slice(0, 100).map((d) => ({ DocumentNumber: d.ttn, Phone: d.phone ? (String(d.phone).length === 9 ? `380${d.phone}` : String(d.phone)) : '' })),
  });
  const s = (v, n = 200) => String(v ?? '').trim().slice(0, n);
  const n = (v) => { const x = Number(String(v ?? '').replace(',', '.')); return Number.isFinite(x) && x > 0 ? x : 0; };
  const out = new Map();
  for (const d of list) {
    const ttn = s(d.Number, 40);
    if (!ttn) continue;
    out.set(ttn, {
      code: Number(d.StatusCode) || 0, status: s(d.Status), city: s(d.CityRecipient, 80), warehouse: s(d.WarehouseRecipient, 160),
      created: npDateIso(d.DateCreated), arrived: npDateIso(d.ActualDeliveryDate), received: npDateIso(d.RecipientDateTime), paidFrom: npDateIso(d.DatePayedKeeping),
      storage: n(d.StorageAmount), basis: s(d.LastCreatedOnTheBasisNumber, 40), basisType: s(d.LastCreatedOnTheBasisDocumentType, 40),
      recipient: s(d.RecipientFullName || d.RecipientFullNameEW, 120), recipientPhone: s(d.PhoneRecipient, 20),
      cargo: s(d.CargoDescriptionString, 200), cost: n(d.AnnouncedPrice), cod: n(d.AfterpaymentOnGoodsCost) || n(d.RedeliverySum),
      // Окремо: «Контроль оплати» (AfterpaymentOnGoodsCost) і «Грошовий переказ / накладений платіж» (RedeliverySum).
      ctrl: n(d.AfterpaymentOnGoodsCost), redelivery: n(d.RedeliverySum),
    });
  }
  return out;
}

// Контактні особи кабінету (відправника): хто й на який номер може забрати повернення. Два запити.
export async function npContacts(fetchFn, apiKey) {
  const cp = (await npCall(fetchFn, apiKey, 'Counterparty', 'getCounterparties', { CounterpartyProperty: 'Sender', Page: '1' }))[0] || {};
  if (!cp.Ref) return { code: '', persons: [] };
  const list = await npCall(fetchFn, apiKey, 'Counterparty', 'getCounterpartyContactPersons', { Ref: cp.Ref, Page: '1' });
  return {
    code: String(cp.EDRPOU || '').trim(),
    persons: list.map((p) => ({ name: String(p.Description || [p.LastName, p.FirstName, p.MiddleName].filter(Boolean).join(' ')).trim().slice(0, 120), phone: phone9(p.Phones || '') }))
      .filter((p) => p.name || p.phone).slice(0, 10),
  };
}
// Вхідні посилки кабінету (ми — отримувач) за період, сторінка до 100. Службові «плечі» (переадресація, повернення НП)
// мають непорожній owner (OwnerDocumentType). Повертає [] на порожній сторінці.
export async function npIncomingPage(fetchFn, apiKey, fromDay, toDay, page) {
  const data = await npCall(fetchFn, apiKey, 'InternetDocument', 'getIncomingDocumentsByPhone', {
    DateTimeFrom: npDate(fromDay), DateTimeTo: npDate(toDay), Page: String(page),
  });
  const rows = Array.isArray(data[0]?.result) ? data[0].result : Array.isArray(data) && data[0]?.Number ? data : [];
  const s = (v, n = 200) => String(v ?? '').trim().slice(0, n);
  return rows.map((d) => ({
    ttn: s(d.Number, 40), code: Number(d.TrackingStatusCode) || 0, status: s(d.TrackingStatusName), owner: s(d.OwnerDocumentType, 40),
    sender: s(d.SenderName || d.CounterpartySenderDescription, 120), senderOrg: s(d.CounterpartySenderDescription, 120),
    phone: phone9(d.PhoneSender || d.SenderPhone || d.SendersPhone || d.CounterpartySenderPhone || ''), cargo: s(d.CargoDescription || d.CargoDescriptionString),
    created: npDateIso(d.DateTime || d.CreateTime || d.DateCreated), arrived: npDateIso(d.ArrivalDateTime), received: npDateIso(d.ReceivingDateTime),
  })).filter((d) => /^\d{10,20}$/.test(d.ttn));
}

// ---------------------------------------------------------------- створення ТТН (B2B: ТТН створює Ековент)
// Довідники: населені пункти (Address.searchSettlements → DeliveryCity — це CityRef для відділень, вулиць і ТТН),
// відділення й поштомати (Address.getWarehouses, CategoryOfWarehouse: Branch | Postomat | Store), вулиці (Address.getStreet).
const s200 = (v, n = 200) => String(v ?? '').trim().slice(0, n);
export async function npSearchCities(fetchFn, apiKey, q, limit = 20) {
  const data = await npCall(fetchFn, apiKey, 'Address', 'searchSettlements', { CityName: s200(q, 60), Limit: String(limit), Page: '1' });
  return (data[0]?.Addresses || []).filter((a) => a.DeliveryCity).map((a) => ({
    ref: s200(a.DeliveryCity, 40), settlement: s200(a.Ref, 40), name: s200(a.Present || a.MainDescription),
    city: s200(a.MainDescription, 100), area: s200(a.Area, 60), warehouses: Number(a.Warehouses) || 0,
  }));
}
// kind: 'warehouse' — відділення (не поштомати), 'postomat' — лише поштомати, '' — усі.
export async function npWarehouses(fetchFn, apiKey, cityRef, q = '', kind = '', limit = 50) {
  const data = await npCall(fetchFn, apiKey, 'Address', 'getWarehouses', { CityRef: s200(cityRef, 40), FindByString: s200(q, 60), Page: '1', Limit: String(limit), Language: 'UA' });
  return data.map((w) => ({
    ref: s200(w.Ref, 40), number: s200(w.Number, 10), name: s200(w.Description, 300), category: s200(w.CategoryOfWarehouse, 20),
    city: s200(w.CityDescription, 100), maxWeight: Number(w.PlaceMaxWeightAllowed || w.TotalMaxWeightAllowed) || 0,
  })).filter((w) => w.ref && (!kind || (kind === 'postomat' ? w.category === 'Postomat' : w.category !== 'Postomat')));
}
export async function npStreets(fetchFn, apiKey, cityRef, q, limit = 30) {
  const data = await npCall(fetchFn, apiKey, 'Address', 'getStreet', { CityRef: s200(cityRef, 40), FindByString: s200(q, 60), Page: '1', Limit: String(limit) });
  return data.map((s) => ({ ref: s200(s.Ref, 40), name: `${s200(s.StreetsType, 20)} ${s200(s.Description, 150)}`.trim() })).filter((s) => s.ref);
}
// Відправник кабінету (контрагент) і його контактні особи — для «від кого» в ТТН.
export async function npSenderFull(fetchFn, apiKey) {
  const cp = (await npCall(fetchFn, apiKey, 'Counterparty', 'getCounterparties', { CounterpartyProperty: 'Sender', Page: '1' }))[0] || {};
  if (!cp.Ref) return { ref: '', name: '', code: '', contacts: [] };
  const list = await npCall(fetchFn, apiKey, 'Counterparty', 'getCounterpartyContactPersons', { Ref: cp.Ref, Page: '1' });
  return {
    ref: s200(cp.Ref, 40), name: s200(cp.Description || cp.CounterpartyFullName), code: s200(cp.EDRPOU, 20),
    contacts: list.map((p) => ({ ref: s200(p.Ref, 40), name: s200(p.Description || [p.LastName, p.FirstName, p.MiddleName].filter(Boolean).join(' '), 120), phone: String(p.Phones || '').replace(/\D/g, '') }))
      .filter((p) => p.ref).slice(0, 30),
  };
}
// Отримувач — приватна особа (Counterparty.save, CounterpartyProperty = Recipient): повертає контрагента й контактну особу.
export async function npCreateRecipient(fetchFn, apiKey, { last, first, middle = '', phone }) {
  const d = (await npCall(fetchFn, apiKey, 'Counterparty', 'save', {
    FirstName: s200(first, 60), MiddleName: s200(middle, 60), LastName: s200(last, 60), Phone: String(phone || '').replace(/\D/g, ''), Email: '',
    CounterpartyType: 'PrivatePerson', CounterpartyProperty: 'Recipient',
  }))[0] || {};
  const contact = d.ContactPerson?.data?.[0]?.Ref || '';
  if (!d.Ref || !contact) throw Object.assign(new Error('Нова пошта не створила отримувача — перевірте ПІБ і телефон.'), { status: 400 });
  return { ref: s200(d.Ref, 40), contact: s200(contact, 40) };
}
// Адреса отримувача для адресної доставки (Address.save): вулиця з довідника, будинок, квартира.
export async function npCreateAddress(fetchFn, apiKey, { counterparty, street, house, flat = '', note = '' }) {
  const d = (await npCall(fetchFn, apiKey, 'Address', 'save', {
    CounterpartyRef: s200(counterparty, 40), StreetRef: s200(street, 40), BuildingNumber: s200(house, 20), Flat: s200(flat, 20), Note: s200(note, 100),
  }))[0] || {};
  if (!d.Ref) throw Object.assign(new Error('Нова пошта не прийняла адресу — перевірте вулицю й будинок.'), { status: 400 });
  return s200(d.Ref, 40);
}
// Експрес-накладна (InternetDocument.save). props — поля API як є; повертає номер ТТН, Ref, вартість доставки й орієнтовну дату.
export async function npSaveDocument(fetchFn, apiKey, props) {
  const d = (await npCall(fetchFn, apiKey, 'InternetDocument', 'save', props))[0] || {};
  if (!d.IntDocNumber) throw Object.assign(new Error('Нова пошта не створила ТТН.'), { status: 400 });
  return { ttn: s200(d.IntDocNumber, 40), ref: s200(d.Ref, 40), cost: Number(d.CostOnSite) || 0, estimated: s200(d.EstimatedDeliveryDate, 20) };
}
export async function npDeleteDocument(fetchFn, apiKey, ref) {
  await npCall(fetchFn, apiKey, 'InternetDocument', 'delete', { DocumentRefs: s200(ref, 40) });
  return true;
}

// ---------------------------------------------------------------- створення ТТН менеджерами (розділ «Нова пошта», Рітейл Епіцентру)
// Експрес-накладна A4 (як друкує кабінет НП). null — ТТН не з цього кабінету.
export const NP_PRINT_DOC = 'https://my.novaposhta.ua/orders/printDocument';
export async function npDocumentPdf(fetchFn, apiKey, ttn) {
  const res = await fetchFn(`${NP_PRINT_DOC}/orders[]/${encodeURIComponent(ttn)}/type/pdf/apiKey/${encodeURIComponent(apiKey)}`);
  if (!res.ok) return null;
  const buf = new Uint8Array(await res.arrayBuffer());
  return buf.length > 4 && buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46 ? buf : null;
}
// Межі відділення / поштомата з довідника: вага одного місця й розміри (см), якщо НП їх віддає.
export function npWarehouseLimits(w) {
  const d = w?.ReceivingLimitationsOnDimensions || w?.SendingLimitationsOnDimensions || {};
  const n = (v) => Number(v) || 0;
  return { weight: n(w?.PlaceMaxWeightAllowed) || n(w?.TotalMaxWeightAllowed), width: n(d.Width), height: n(d.Height), length: n(d.Length) };
}
export async function npWarehousesFull(fetchFn, apiKey, cityRef, q = '', kind = '', limit = 50) {
  const data = await npCall(fetchFn, apiKey, 'Address', 'getWarehouses', { CityRef: s200(cityRef, 40), FindByString: s200(q, 60), Page: '1', Limit: String(limit), Language: 'UA' });
  return data.map((w) => ({
    ref: s200(w.Ref, 40), number: s200(w.Number, 10), name: s200(w.Description, 300), category: s200(w.CategoryOfWarehouse, 20),
    city: s200(w.CityDescription, 100), limits: npWarehouseLimits(w),
  })).filter((w) => w.ref && (!kind || (kind === 'postomat' ? w.category === 'Postomat' : w.category !== 'Postomat')));
}
// Отримувач — юрособа або ФОП за ЄДРПОУ / ІПН (Counterparty.save, Organization) і її контактна особа (ContactPerson.save).
export async function npCreateOrgRecipient(fetchFn, apiKey, { edrpou, last, first, middle = '', phone }) {
  const d = (await npCall(fetchFn, apiKey, 'Counterparty', 'save', {
    CounterpartyType: 'Organization', CounterpartyProperty: 'Recipient', EDRPOU: String(edrpou || '').replace(/\D/g, ''),
  }))[0] || {};
  if (!d.Ref) throw Object.assign(new Error('Нова пошта не знайшла юрособу за цим ЄДРПОУ — перевірте код.'), { status: 400 });
  const p = (await npCall(fetchFn, apiKey, 'ContactPerson', 'save', {
    CounterpartyRef: d.Ref, FirstName: s200(first, 60), LastName: s200(last, 60), MiddleName: s200(middle, 60), Phone: String(phone || '').replace(/\D/g, ''),
  }))[0] || {};
  if (!p.Ref) throw Object.assign(new Error('Нова пошта не створила контактну особу отримувача — перевірте ПІБ і телефон.'), { status: 400 });
  return { ref: s200(d.Ref, 40), contact: s200(p.Ref, 40), name: s200(d.Description || d.FirstName || '', 200) };
}
// Треті особи кабінету (платники за доставку за договором).
export async function npThirdPersons(fetchFn, apiKey) {
  const list = await npCall(fetchFn, apiKey, 'Counterparty', 'getCounterparties', { CounterpartyProperty: 'ThirdPerson', Page: '1' });
  return list.map((x) => ({ ref: s200(x.Ref, 40), name: s200(x.Description || x.CounterpartyFullName, 200), code: s200(x.EDRPOU, 20) })).filter((x) => x.ref).slice(0, 50);
}
// Адреси відправника (звідки забирає кур'єр).
export async function npSenderAddresses(fetchFn, apiKey, senderRef) {
  const list = await npCall(fetchFn, apiKey, 'Counterparty', 'getCounterpartyAddresses', { Ref: s200(senderRef, 40), CounterpartyProperty: 'Sender' });
  return list.map((x) => ({ ref: s200(x.Ref, 40), name: s200(x.Description, 300), cityRef: s200(x.CityRef, 40), city: s200(x.CityDescription, 100) })).filter((x) => x.ref).slice(0, 50);
}
// Вартість доставки за тарифом (і переказу, якщо є) та орієнтовна дата доставки.
export async function npPrice(fetchFn, apiKey, props) {
  const d = (await npCall(fetchFn, apiKey, 'InternetDocument', 'getDocumentPrice', props))[0] || {};
  return { cost: Number(d.Cost) || 0, redelivery: Number(d.CostRedelivery) || 0, assessed: Number(d.AssessedCost) || 0 };
}
export async function npDeliveryDate(fetchFn, apiKey, { date, service, citySender, cityRecipient }) {
  const d = (await npCall(fetchFn, apiKey, 'InternetDocument', 'getDocumentDeliveryDate', { DateTime: date, ServiceType: service, CitySender: citySender, CityRecipient: cityRecipient }))[0] || {};
  return s200(d.DeliveryDate?.date || d.DeliveryDate || '', 30).slice(0, 10);
}
