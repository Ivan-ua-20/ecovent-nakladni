// Маркетплейси → «Створити ТТН» для замовлення Розетки: ROZETKA Delivery, Нова пошта, Meest — через API кабінету продавця
// (ТТН одразу прив'язується до замовлення в Розетці, як у кабінеті). Одержувач і відділення — із замовлення (get-user-info),
// відправник і параметри посилки за замовчуванням — з налаштувань магазину в кабінеті Розетки. Ключ НП нікуди не віддаємо.
import { fail, need } from '../../core/common.js';
import { RZ_TTN, rzTtnPdf, rzCarrierPdf, rzGetOrder } from '../../integrations/rozetka.js';

export const CARRIERS = { rd: 'ROZETKA Delivery', np: 'Нова пошта', me: 'Meest' };
// Перевізник за назвою служби доставки в замовленні.
export const carrierOf = (delivery) => {
  const s = String(delivery || '').toLowerCase();
  if (/rozetka|розетка/.test(s)) return 'rd';
  if (/нова\s*пошта|nova\s*poshta|новая\s*почта/.test(s)) return 'np';
  if (/meest|міст|мист/.test(s)) return 'me';
  return '';
};
const num = (v) => { const n = Number(String(v ?? '').replace(',', '.')); return Number.isFinite(n) ? n : 0; };
const str = (v, n = 200) => String(v ?? '').trim().slice(0, n);
const parseJ = (v) => { if (v && typeof v === 'object') return v; try { return JSON.parse(v || 'null'); } catch { return null; } };
// Місця посилки: [{ weight, length, width, height }] (до 20); старий формат — одні габарити × «Місць».
export function seatsOf(b) {
  const one = (x) => ({ weight: num(x.weight), length: Math.round(num(x.length)), width: Math.round(num(x.width)), height: Math.round(num(x.height)) });
  if (Array.isArray(b.seats) && b.seats.length) return b.seats.slice(0, 20).map(one);
  const places = Math.max(1, Math.min(20, Math.round(num(b.places) || 1)));
  const s = one(b);
  return Array.from({ length: places }, () => ({ ...s, weight: Math.round((s.weight / places) * 1000) / 1000 }));
}
// Дата відправки 'YYYY-MM-DD' → 'DD.MM.YYYY' (формат НП); порожньо — сьогодні.
const npDate = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v).split('-').reverse().join('.') : '');
const phone12 = (p) => { const d = String(p || '').replace(/\D/g, ''); return d.length === 10 && d.startsWith('0') ? `38${d}` : d.length === 9 ? `380${d}` : d; };

// Кеш відповідей Розетки на час ізоляту: Нова пошта обмежує частоту запитів («Занадто багато запитів»),
// а вікно відкривається, потім створює ТТН — ті самі дані не запитуємо вдруге. Налаштування — 10 хв, дані замовлення — 5 хв.
const CACHE = new Map();
const TTL = { settings: 10 * 60e3, order: 5 * 60e3 };

export function mountMarketTtn(app, { done = () => {}, db, fetchFn, rzCall, rzAct, accOf, rzOrderOf, saveRzRaw = async () => {} }) {
  // створення ТТН — від імені менеджера (його вхід у Розетку), якщо підключено
  const act = (c, acc, fn) => (rzAct ? rzAct(c, acc, fn) : rzCall(acc, fn));
  const cached = async (key, ttl, load) => {
    const hit = CACHE.get(key);
    if (hit && Date.now() - hit.at < ttl) return hit.v;
    const v = await load();
    CACHE.set(key, { at: Date.now(), v });
    if (CACHE.size > 300) CACHE.delete(CACHE.keys().next().value);
    return v;
  };
  // Дані для вікна: одержувач, відправник, оплата, посилка за замовчуванням, обмеження відділення.
  // Запити до Розетки — по черзі (НП не любить кілька одночасних), з кешем.
  async function prep(acc, o, carrier) {
    const call = (fn) => cached(`${acc.id}|${fn.name || ''}|${carrier}|o${o.id}`, TTL.order, () => rzCall(acc, (t) => fn(fetchFn, t, o.id)));
    const callS = (fn, tag) => cached(`${acc.id}|${tag}`, TTL.settings, () => rzCall(acc, (t) => fn(fetchFn, t)));
    const items = parseJ(o.items) || [];
    const descr = str(items.map((i) => i.name).filter(Boolean).join(', '), 100);
    const base = { carrier, carrier_name: CARRIERS[carrier], paid: Boolean(o.paid), installment: /частин|кредит|розстроч|покупка частинами/i.test(`${o.pay_type} ${o.pay_status}`), pay: [o.pay_type, o.pay_status].filter(Boolean).join(' · '), total: num(o.total), description: descr };
    if (carrier === 'rd') {
      const ui = await call(RZ_TTN.rdUserInfo);
      const st = await callS(RZ_TTN.rdSettings, 'rdSettings').catch(() => null);
      const s = st?.sender || null;
      const p = (st?.parcels || [])[0] || {};
      const d = ui?.itemDimensions || {};
      const lim = ui?.departmentRestrictions || null;
      return {
        ...base, amount: num(ui?.amount) || base.total,
        recipient: { name: str(ui?.name), phone: str(ui?.phone, 20), place: [ui?.city, [ui?.street, ui?.houseNumber].filter(Boolean).join(' '), ui?.apartmentNumber ? `кв. ${ui.apartmentNumber}` : ''].filter(Boolean).join(', '),
          kind: ui?.departmentType === 2 ? 'поштомат' : ui?.departmentId ? 'відділення' : 'адреса' },
        sender: s?.department ? { name: str(s.name), place: str(s.address || s.city), phone: str((s.phones || [])[0] || '', 20) } : null,
        sender_hint: 'Відправника задають у кабінеті Розетки: ROZETKA Delivery → Налаштування передзаповнення.',
        parcel: { weight: num(p.weight) || num(d.weight) || 1, length: num(p.length) || num(d.length) || 20, width: num(p.width) || num(d.width) || 20, height: num(p.height) || num(d.height) || 20, places: 1, description: str(p.description, 100) || descr },
        limits: lim ? { weight: num(lim.max_weight) || null, cost: num(lim.max_cost) || null, length: num(lim.max_length) || null, width: num(lim.max_width) || null, height: num(lim.max_height) || null } : null,
        cod_allowed: ui?.isReturnMoneyAllowed !== false, _raw: { ui, st },
      };
    }
    if (carrier === 'np') {
      const ui = await call(RZ_TTN.npUserInfo);
      const st = await callS(RZ_TTN.npSettings, 'npSettings').catch(() => null);
      const cm = await callS(RZ_TTN.npCommon, 'npCommon').catch(() => null);
      const sel = parseJ(st?.selected_sender) || {};
      const cargo = parseJ(st?.selected_cargo) || st?.cargo || {};
      const ok = Boolean(st?.conterparty?.Ref && st?.sender?.Ref && st?.address?.Ref);
      return {
        ...base, amount: num(ui?.amount) || base.total,
        recipient: { name: str(ui?.name), phone: str(ui?.phone, 20), place: ui?.is_warehouse ? str(ui?.place_number) : [ui?.city_name, ui?.street, ui?.place_house, ui?.place_flat ? `кв. ${ui.place_flat}` : ''].filter(Boolean).join(', '),
          kind: ui?.is_warehouse ? 'відділення' : 'адреса' },
        sender: ok ? { name: str(st.conterparty?.Description || [sel.LastName, sel.FirstName].filter(Boolean).join(' ')), place: str(st.address?.Description), phone: str(sel.Phones, 20) } : null,
        sender_hint: 'Ключ НП і відправника задають у кабінеті Розетки: Налаштування → Нова пошта (ТТН).',
        parcel: { weight: num(cargo.Weight) || 1, length: 20, width: 20, height: 20, places: 1, description: str(cargo.Description && cargo.Description !== 'none' ? cargo.Description : '', 100) || descr },
        payment_control: Boolean(cm?.CanAfterpaymentOnGoodsCost), payment_control_on: Boolean(cm?.CanAfterpaymentOnGoodsCost && st?.is_add_payment_control !== false),
        cod_allowed: true, _raw: { ui, st, cm },
      };
    }
    const ui = await call(RZ_TTN.meUserInfo);
    const st = await callS(RZ_TTN.meSettings, 'meSettings').catch(() => null);
    const s = parseJ(st?.selected_sender);
    const pc = (parseJ(st?.selected_cargo)?.placesItems || [])[0] || {};
    return {
      ...base, amount: num(ui?.amount) || base.total,
      recipient: { name: str(ui?.name), phone: str(ui?.phone, 20), place: [ui?.city, [ui?.street, ui?.houseNumber].filter(Boolean).join(' ')].filter(Boolean).join(', '), kind: ui?.branchId ? 'відділення' : 'адреса' },
      sender: s?.branchID ? { name: str(s.name), place: 'відділення Meest', phone: str(s.phone, 20) } : null,
      sender_hint: 'Відправника задають у кабінеті Розетки: Налаштування → Meest.',
      parcel: { weight: num(pc.weight) || 1, length: num(pc.length) || 20, width: num(pc.width) || 20, height: num(pc.height) || 20, places: 1, description: descr },
      cod_allowed: true, branch: Boolean(ui?.branchId), _raw: { ui, st },
    };
  }

  // Доставка в замовленні Розетки (для зміни): служба, спосіб (1 — відділення / поштомат, 2 — адреса), місто, відділення.
  const rawOrder = (acc, o) => cached(`${acc.id}|raw|o${o.id}`, TTL.order, () => rzCall(acc, (t) => rzGetOrder(fetchFn, t, o.id, 'delivery,purchases,payment')));
  const placeOf = (raw) => {
    const d = raw?.delivery || {};
    const city = d.city || {};
    return { service_id: Number(d.delivery_service_id) || 0, service: str(d.delivery_service_name, 80), method_id: Number(d.delivery_method_id) || 0,
      city_id: Number(city.id) || 0, city: str(city.title || city.name_ua || city.name, 120), place_id: Number(d.place_id) || 0,
      street: str(d.place_street, 120), house: str(d.place_house, 20), flat: str(d.place_flat, 20) };
  };
  const forget = (acc, o) => { for (const k of [...CACHE.keys()]) if (k.startsWith(`${acc.id}|`) && k.endsWith(`o${o.id}`)) CACHE.delete(k); };

  const loadOrder = async (c, b) => {
    need(c, 'market.edit');
    const o = await rzOrderOf(b, c);
    return { o, acc: await accOf('rozetka', o.account_id) };
  };

  app.get('/api/mp/ttn/prep', async (c) => {
    const { o, acc } = await loadOrder(c, { account: c.req.query('account'), id: c.req.query('id') });
    const carrier = CARRIERS[c.req.query('carrier')] ? c.req.query('carrier') : carrierOf(o.delivery);
    if (!carrier) return c.json({ carrier: '', delivery: o.delivery, carriers: CARRIERS });
    try {
      const { _raw, ...view } = await prep(acc, o, carrier);
      const place = await rawOrder(acc, o).then(placeOf).catch((e) => { if (e.pending) throw e; return null; });
      return c.json({ ...view, delivery: o.delivery, ttn: o.ttn || '', carriers: CARRIERS, place, payer_default: 'recipient' });
    } catch (e) {
      if (e.pending) throw e;
      throw fail(400, `${CARRIERS[carrier]}: не вдалося отримати дані замовлення з Розетки (${e.message.replace(/^Розетка:\s*/, '')}). Перевірте, що доставка в замовленні — ${CARRIERS[carrier]} і модуль підключено в кабінеті Розетки.`);
    }
  });

  app.post('/api/mp/ttn/create', async (c) => {
    const b = await c.req.json().catch(() => ({}));
    const { o, acc } = await loadOrder(c, b);
    if (o.ttn) throw fail(400, `У замовлення вже є ТТН ${o.ttn}.`);
    if (Number(o.status_group) === 3) throw fail(400, 'Замовлення скасоване — ТТН не створюється.');
    const carrier = CARRIERS[b.carrier] ? b.carrier : carrierOf(o.delivery);
    if (!carrier) throw fail(400, 'Оберіть перевізника.');
    const p = await prep(acc, o, carrier);
    if (!p.sender) throw fail(400, `Не налаштовано відправника. ${p.sender_hint}`);
    const seats = seatsOf(b);
    const places = seats.length;
    const weight = Math.round(seats.reduce((a, x) => a + x.weight, 0) * 1000) / 1000;
    // для перевізників з одними габаритами на всю посилку — найбільші сторони
    const length = Math.max(...seats.map((x) => x.length)); const width = Math.max(...seats.map((x) => x.width)); const height = Math.max(...seats.map((x) => x.height));
    const volume = seats.reduce((a, x) => a + (x.length * x.width * x.height) / 1e6, 0);
    const declared = Math.round(num(b.declared) || p.amount);
    const cod = b.cod_on === false ? 0 : Math.max(0, Math.round(num(b.cod)));
    // платник доставки — типово одержувач
    const payer = b.payer === 'sender' ? 'sender' : 'recipient';
    const description = str(b.description, 100) || p.description || 'Товар';
    const docs = carrier === 'np' && b.cargo === 'Documents';
    if (seats.some((x) => !(x.weight >= 0.1) || (!docs && (!(x.length >= 1) || !(x.width >= 1) || !(x.height >= 1))))) throw fail(400, 'Вкажіть для кожного місця вагу (від 0,1 кг) і габарити (від 1 см).');
    if (cod && declared < cod) throw fail(400, `Оголошена вартість (${declared} ₴) не може бути меншою за накладений платіж (${cod} ₴).`);
    if (carrier === 'rd' && (seats.some((x) => x.weight > 30) || Math.max(length, width, height) > 120)) throw fail(400, 'ROZETKA Delivery: вага до 30 кг, кожна сторона до 120 см.');
    if (p.limits?.weight && weight > p.limits.weight) throw fail(400, `Вага більша за ліміт відділення одержувача (${p.limits.weight} кг).`);
    if (cod && !p.cod_allowed) throw fail(400, 'У відділенні одержувача накладений платіж недоступний.');
    let ttn = '';
    const res = { };
    if (carrier === 'rd') {
      const { st } = p._raw;
      const s = st.sender;
      const r = await act(c, acc, (t) => RZ_TTN.rdCreate(fetchFn, t, {
        order_id: Number(o.id), payer, places, description,
        params: { weight, length, width, height, volume: Math.round(seats.reduce((a, x) => a + (x.length * x.width * x.height) / 4000, 0) * 1000) / 1000 },
        sender: { type: s.type, city: s.city, address: s.address, department: s.department, name: s.name, phones: s.phones || [], info: s.info || '' },
        has_paid: !cod, cost: cod, carrier: Number(s.carrier) || 1,
      }));
      ttn = str(r?.ttn || r?.DeliveryTtn?.ttn, 40);
      res.price = num(r?.delivery_price);
    } else if (carrier === 'np') {
      const { ui, st, cm } = p._raw;
      if (!st || !cm) throw fail(400, `Нова пошта: не вдалося отримати налаштування з Розетки. ${p.sender_hint}`);
      const sel = parseJ(st.selected_sender) || {};
      // вид наложки: «control» — контроль оплати (гроші на р/р), «cod» — звичайна; старий прапорець payment_control теж розуміємо
      const wantControl = b.cod_mode ? b.cod_mode === 'control' : Boolean(b.payment_control);
      const control = Boolean(cod) && wantControl && Boolean(cm?.CanAfterpaymentOnGoodsCost);
      const recCp = (cm?.recipientCounterParties || [])[0]?.Ref || '';
      const recName = str(b.rec_name, 120) || str(ui.name);
      const recPhone = phone12(b.rec_phone) || phone12(ui.phone);
      const date = npDate(b.date);
      const info = str(b.info, 100);
      const body = {
        order_id: Number(o.id), ServiceType: ui.is_warehouse ? 'WarehouseWarehouse' : 'WarehouseDoors', CargoType: docs ? 'Documents' : 'Parcel',
        Cost: String(declared), Description: description, SeatsAmount: String(places), Weight: String(weight),
        ...(docs ? {} : { VolumeGeneral: String(Math.max(0.0004, Math.round(volume * 10000) / 10000)),
          OptionsSeat: seats.map((x) => ({ volumetricWidth: x.width, volumetricLength: x.length, volumetricHeight: x.height, weight: x.weight })) }),
        ...(date ? { DateTime: date } : {}), ...(info ? { AdditionalInformation: info } : {}),
        PayerType: payer === 'recipient' ? 'Recipient' : 'Sender', PaymentMethod: payer === 'sender' && b.pay_method === 'NonCash' ? 'NonCash' : 'Cash',
        Sender: st.conterparty?.Ref, CitySender: st.address?.CityRef, SenderAddress: st.address?.Ref, ContactSender: st.sender?.Ref, SendersPhone: phone12(sel.Phones),
        RecipientsPhone: recPhone, InfoRegClientBarcodes: String(o.id),
        CanAfterpaymentOnGoodsCost: control, BackwardDeliveryPayer: 'Recipient',
        ...(cod ? (control ? { AfterpaymentOnGoodsCost: String(cod) } : { BackwardDeliveryMoney: String(cod) }) : {}),
        ...(ui.is_warehouse
          ? { Recipient: recCp, CityRecipient: ui.cityRef, RecipientAddress: ui.warehouseRef, ContactRecipient: recName }
          : { NewAddress: '1', RecipientType: 'PrivatePerson', RecipientName: recName, RecipientCityName: str(ui.city_name), RecipientArea: str(ui.area), RecipientAreaRegions: str(ui.region),
            RecipientAddressName: str(ui.street), RecipientHouse: str(ui.place_house, 20), RecipientFlat: str(ui.place_flat, 20) }),
      };
      const r = await act(c, acc, (t) => RZ_TTN.npCreate(fetchFn, t, body));
      const d = (r?.data || [])[0] || r?.[0] || r || {};
      if (r && r.success === false) throw fail(400, `Нова пошта: ${[...(r.errors || [])].join('; ') || 'ТТН не створено'}`);
      ttn = str(d.IntDocNumber, 40);
      res.price = num(d.CostOnSite);
    } else {
      const { ui, st } = p._raw;
      const s = parseJ(st.selected_sender) || {};
      if (!ui.branchId) throw fail(400, 'Meest: зараз підтримується доставка лише до відділення.');
      const r = await act(c, acc, (t) => RZ_TTN.meCreate(fetchFn, t, {
        order_id: Number(o.id), payType: 'cash', receiverPay: payer === 'recipient', notation: description,
        ...(cod ? { COD: cod } : {}),
        sender: { name: s.name, phone: s.phone, branchID: s.branchID, service: 'Branch' },
        receiver: { name: str(b.rec_name, 120) || str(ui.name), phone: `+${phone12(b.rec_phone) || phone12(ui.phone)}`, branchID: ui.branchId, service: 'Branch' },
        // оголошена вартість — на всю посилку: ділимо між місцями
        placesItems: seats.map((x, i) => ({ quantity: 1, weight: x.weight, volume: Math.round(((x.length * x.width * x.height) / 1e6) * 10000) / 10000,
          insurance: i === 0 ? declared - Math.floor(declared / places) * (places - 1) : Math.floor(declared / places), length: x.length, width: x.width, height: x.height })),
      }));
      ttn = str(r?.ttn || r?.DeliveryTtn?.ttn, 40);
      res.price = num(r?.delivery_price);
    }
    if (!ttn) throw fail(502, 'Розетка не повернула номер ТТН — перевірте замовлення в кабінеті Розетки, ТТН могла створитися.');
    await db.run(`UPDATE mp_orders SET ttn = ? WHERE mp = 'rozetka' AND account_id = ? AND id = ?`, [ttn, o.account_id, o.id]);
    await done(c, o, 'ttn', `створено ТТН ${ttn}`, { ttn });
    return c.json({ ok: true, ttn, carrier, price: res.price || null });
  });

  // ---------- зміна доставки в замовленні Розетки (до ТТН) ----------
  // Пошук: what = city (міста), pickup (відділення / поштомати служби в місті), street (вулиці міста).
  const arr = (r, k) => (Array.isArray(r) ? r : Array.isArray(r?.[k]) ? r[k] : []);
  app.get('/api/mp/ttn/search', async (c) => {
    const { acc } = await loadOrder(c, { account: c.req.query('account'), id: c.req.query('id') });
    const what = c.req.query('what');
    const q = str(c.req.query('q'), 60);
    const city = Number(c.req.query('city')) || 0;
    const service = Number(c.req.query('service')) || 0;
    if (what === 'city') {
      if (q.length < 2) return c.json({ items: [] });
      const r = await rzCall(acc, (t) => RZ_TTN.localities(fetchFn, t, q));
      return c.json({ items: arr(r, 'localities').slice(0, 30).map((x) => ({ id: Number(x.id) || 0, name: str(x.title || x.name_ua || x.name, 160) })).filter((x) => x.id) });
    }
    if (!city) throw fail(400, 'Спершу оберіть місто.');
    if (what === 'street') {
      if (q.length < 2) return c.json({ items: [] });
      const r = await rzCall(acc, (t) => RZ_TTN.streets(fetchFn, t, city, q));
      return c.json({ items: arr(r, 'streets').slice(0, 30).map((x) => ({ id: Number(x.rz_id ?? x.id) || 0, name: str(x.name_ua || x.name || x.title, 160) })).filter((x) => x.id) });
    }
    if (what === 'pickup') {
      if (!service) throw fail(400, 'Оберіть службу доставки.');
      const r = await rzCall(acc, (t) => RZ_TTN.pickups(fetchFn, t, { localityId: city, serviceId: service, q }));
      return c.json({ items: arr(r, 'pickups').slice(0, 40).map((x) => ({ id: Number(x.place_id ?? x.id) || 0,
        name: str(x.title || x.titleTranslate || x.name || [x.number ? `№${x.number}` : '', x.street, x.house].filter(Boolean).join(' '), 200),
        postomat: /postomat|поштомат/i.test(`${x.pickup_type || ''} ${x.title || ''}`) })).filter((x) => x.id) });
    }
    throw fail(400, 'Невідомий пошук.');
  });
  // Служби доставки, доступні для цього замовлення (як у кабінеті: за товаром і способом оплати).
  app.get('/api/mp/ttn/services', async (c) => {
    const { o, acc } = await loadOrder(c, { account: c.req.query('account'), id: c.req.query('id') });
    const raw = await rawOrder(acc, o);
    const main = (raw?.purchases || []).filter((x) => !x.is_additional_item)[0] || raw?.purchases?.[0];
    const sla = main?.item?.sla_rz_id;
    const list = (a) => (Array.isArray(a) ? a : []).map((x) => ({ id: Number(x.id ?? x.delivery_service_id) || 0, name: str(x.title || x.name, 80) })).filter((x) => x.id);
    if (!sla) return c.json({ pickups: [], couriers: [], current: placeOf(raw) });
    const r = await rzCall(acc, (t) => RZ_TTN.available(fetchFn, t, { slaRzId: sla, paymentMethodId: raw?.payment?.payment_method_id || '' }));
    return c.json({ pickups: list(r?.delivery_service_pickups), couriers: list(r?.delivery_service_couriers), current: placeOf(raw) });
  });
  // Зберегти нову доставку в Розетці (від імені менеджера) і оновити замовлення в сервісі.
  app.post('/api/mp/ttn/delivery', async (c) => {
    const b = await c.req.json().catch(() => ({}));
    const { o, acc } = await loadOrder(c, b);
    if (o.ttn) throw fail(400, `У замовлення вже є ТТН ${o.ttn} — доставку змінюють у кабінеті Розетки.`);
    if (Number(o.status_group) !== 1) throw fail(400, 'Доставку можна змінити лише в замовленні, що обробляється.');
    const method = Number(b.method) === 2 ? 2 : 1;
    const service = Number(b.service) || 0;
    const city = Number(b.city) || 0;
    if (!service || !city) throw fail(400, 'Оберіть службу доставки й місто.');
    const delivery = { city: { id: city }, delivery_method_id: method, delivery_service_id: service };
    if (method === 1) {
      if (!Number(b.place)) throw fail(400, 'Оберіть відділення або поштомат.');
      if (b.postomat && !o.paid && /отриман|готівк|cash/i.test(o.pay_type || '')) throw fail(400, 'Поштомат недоступний для оплати при отриманні — оберіть відділення.');
      delivery.place_id = Number(b.place);
    } else {
      if (!Number(b.street) || !str(b.house, 20)) throw fail(400, 'Вкажіть вулицю й будинок.');
      Object.assign(delivery, { street_id: Number(b.street), place_street: str(b.street_name, 120), place_house: str(b.house, 20), place_flat: str(b.flat, 20) });
    }
    try {
      await act(c, acc, (t) => RZ_TTN.updateDelivery(fetchFn, t, { order_id: Number(o.id), delivery }));
    } catch (e) {
      if (e.pending) throw e;
      throw fail(400, `Розетка не змінила доставку: ${String(e.message).replace(/^Розетка:\s*/, '')}`);
    }
    forget(acc, o);
    const raw = await rzCall(acc, (t) => rzGetOrder(fetchFn, t, o.id, 'delivery,status_data,purchases,payment')).catch((e) => { if (e.pending) throw e; return null; });
    if (raw) await saveRzRaw(acc.id, raw);
    await done(c, o, 'edit', `змінено доставку${raw ? `: ${str(raw.delivery?.delivery_service_name, 80)}` : ''}`);
    return c.json({ ok: true, delivery: raw ? str(raw.delivery?.delivery_service_name, 80) : '', place: raw ? placeOf(raw) : null });
  });

  // Наліпка / ТТН (PDF) для створеної ТТН.
  app.get('/api/mp/ttn/label', async (c) => {
    need(c, 'market.view');
    const o = await rzOrderOf({ account: c.req.query('account'), id: c.req.query('id') }, c);
    if (!o.ttn) throw fail(400, 'У замовлення ще немає ТТН.');
    const acc = await accOf('rozetka', o.account_id);
    const carrier = carrierOf(o.delivery) || (/^(RMP|PRM|UNK)-/i.test(o.ttn) ? 'rd' : /^\d{14}$/.test(o.ttn) ? 'np' : 'me');
    const pdf = carrier === 'rd' ? await rzCall(acc, (t) => rzTtnPdf(fetchFn, t, o.ttn)) : await rzCall(acc, (t) => rzCarrierPdf(fetchFn, t, carrier, o.ttn));
    if (!pdf) throw fail(404, 'Розетка не віддала файл ТТН — спробуйте за хвилину або надрукуйте в кабінеті Розетки.');
    await done(c, o, 'print', `надруковано маркування: ТТН ${o.ttn}`);
    return new Response(pdf, { headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="TTN-${o.ttn}.pdf"`, 'Cache-Control': 'no-store' } });
  });
}
