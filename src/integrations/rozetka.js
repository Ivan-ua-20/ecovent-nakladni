// Клієнт API продавця Розетки (https://api-seller.rozetka.com.ua). Лише те, що потрібно для маркування
// ROZETKA Delivery (точки видачі, ТТН «RMP-…», а також «PRM-…» — створені в кабінеті Prom): вхід, друк ТТН (PDF).
// Вхід — логін і пароль кабінету продавця (пароль у base64), токен діє 24 год і продовжується при використанні.
// Помилки приходять з HTTP 200: { success: false, errors: { message, code } }.

export const RZ_API = 'https://api-seller.rozetka.com.ua';
// Коди, після яких треба увійти заново.
const AUTH_CODES = new Set([5401, 6001, 1020]);

const b64 = (s) => {
  const bytes = new TextEncoder().encode(String(s));
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
};
const unb64 = (s) => Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0));
const isPdf = (buf) => buf.length > 4 && buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46; // %PDF

const rzError = (j) => {
  const e = j?.errors || {};
  const code = Number(e.code) || 0;
  const text = { invalid_credentials: 'потрібно увійти', session_expired: 'сесія закінчилася', incorrect_username_pasword: 'неправильний логін або пароль',
    entity_not_found: 'не знайдено', access_denied: 'немає доступу', error_print_ttn: 'не вдалося надрукувати ТТН' }[e.message] || e.message || 'запит не виконано';
  return Object.assign(new Error(`Розетка: ${text}`), { status: 400, rzCode: code, rzAuth: AUTH_CODES.has(code) });
};

async function send(fetchFn, path, { method = 'GET', token, body } = {}) {
  try {
    return await fetchFn(`${RZ_API}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'Content-Language': 'uk', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    if (e.pending) throw e;
    throw Object.assign(new Error('Розетка не відповідає. Спробуйте ще раз за хвилину.'), { status: 502 });
  }
}

// Вхід: токен і назва магазину.
export async function rzLogin(fetchFn, username, password) {
  const res = await send(fetchFn, '/sites', { method: 'POST', body: { username, password: b64(password) } });
  const j = await res.json().catch(() => null);
  if (!j?.success || !j.content?.access_token) throw rzError(j);
  return { token: j.content.access_token, marketId: String(j.content.market?.id || ''), marketTitle: String(j.content.market?.title || '') };
}

// Сторінка замовлень магазину, змінених після changedFrom ('YYYY-MM-DD HH:MM:SS', київський час кабінету),
// найновіші зміни першими; pageCount — скільки всього сторінок. Помилка з rzAuth — потрібен новий вхід.
// createdFrom/createdTo — вибірка за датою створення (для завантаження історії).
// types=1 — усі замовлення (без нього Розетка віддає лише ті, що в роботі: без «Успішних» і «Неуспішних»).
// Групи як у кабінеті: 1 усі, 4 нові, 2 в обробці, 5 доставляються, 3 успішні, 6 неуспішні.
export async function rzOrdersSearch(fetchFn, token, { changedFrom = '', createdFrom = '', createdTo = '', page = 1 } = {}) {
  // payment — оплата з кабінету; якщо Розетка раптом не прийме це розширення — повторюємо без нього (щоб не зупинити синхронізацію)
  const ask = async (expand) => {
    const q = new URLSearchParams({ page: String(page), perPage: '100', types: '1', sort: createdFrom ? '-created' : '-changed', expand });
    if (changedFrom) q.set('changed_from', changedFrom);
    if (createdFrom) q.set('created_from', createdFrom);
    if (createdTo) q.set('created_to', createdTo);
    const res = await send(fetchFn, `/orders/search?${q}`, { token });
    return res.json().catch(() => null);
  };
  let j = await ask('delivery,status_data,purchases,payment');
  if (!j?.success && !rzError(j).rzAuth) j = await ask('delivery,status_data,purchases');
  if (!j?.success) throw rzError(j);
  return {
    orders: Array.isArray(j.content?.orders) ? j.content.orders : [],
    pageCount: Number(j.content?._meta?.pageCount) || 1,
    total: Number(j.content?._meta?.totalCount) || 0,
  };
}

// PDF ТТН ROZETKA Delivery. null — ТТН не з цього магазину (why отримує відповідь Розетки); помилка з rzAuth — потрібен новий вхід.
export async function rzTtnPdf(fetchFn, token, ttn, why = () => {}) {
  const res = await send(fetchFn, '/delivery-rozetka/ttn-print-batch', { method: 'POST', token, body: { track_numbers: [ttn] } });
  const buf = new Uint8Array(await res.arrayBuffer());
  if (isPdf(buf)) return buf;
  let j = null;
  try { j = JSON.parse(new TextDecoder().decode(buf)); } catch { why(`HTTP ${res.status}`); return null; }
  if (!j?.success) {
    const err = rzError(j);
    if (err.rzAuth) throw err;
    why(err.message);
    return null; // entity_not_found / access_denied / error_print_ttn — пробуємо інший магазин
  }
  // На випадок, якщо файл прийде в JSON (base64 або посилання).
  const c = j.content;
  const file = typeof c === 'string' ? c : c?.file || c?.content || c?.base64 || '';
  if (file && !/^https?:/.test(file)) {
    try { const pdf = unb64(file.replace(/^data:[^,]+,/, '')); if (isPdf(pdf)) return pdf; } catch { /* не base64 */ }
  }
  const url = c?.url || c?.link || (/^https?:/.test(file) ? file : '');
  if (url) {
    const r = await fetchFn(url);
    const pdf = new Uint8Array(await r.arrayBuffer());
    if (isPdf(pdf)) return pdf;
  }
  return null;
}

// ---------- відгуки на товари й чат замовлення ----------
async function getContent(fetchFn, token, path, opts = {}) {
  const res = await send(fetchFn, path, { token, ...opts });
  const j = await res.json().catch(() => null);
  if (!j?.success) throw rzError(j);
  return j.content;
}

// Сторінка відгуків на товари магазину (лише відгуки, без питань). createdFrom — 'YYYY-MM-DD';
// sort 'created' — від найдавніших (для першого завантаження: нові відгуки не зсувають сторінки), '-created' — найновіші першими.
export async function rzItemComments(fetchFn, token, { page = 1, createdFrom = '', sort = '-created' } = {}) {
  const q = new URLSearchParams({ page: String(page), perPage: '100', type: 'comment', sort });
  if (createdFrom) q.set('createdFrom', createdFrom);
  const c = await getContent(fetchFn, token, `/item-comments/search?${q}`);
  return {
    comments: Array.isArray(c?.itemComments) ? c.itemComments : [],
    pageCount: Number(c?._meta?.pageCount) || 1,
  };
}

// Коди статусів групи «Успішні» (2) — щоб відрізнити виконані замовлення від скасованих.
export async function rzSuccessStatuses(fetchFn, token) {
  const c = await getContent(fetchFn, token, `/order-statuses/search?${new URLSearchParams({ status_group: '2', perPage: '100' })}`);
  return (Array.isArray(c?.orderStatus) ? c.orderStatus : []).map((s) => String(s.id));
}

// Чат замовлення з покупцем і повідомлення в нього (Розетка перевіряє повідомлення на модерації:
// без посилань, телефонів та інших контактів).
export async function rzOrderChat(fetchFn, token, orderId) {
  const c = await getContent(fetchFn, token, `/messages/${encodeURIComponent(orderId)}/order-chat`);
  return c?.id ? { id: Number(c.id), userId: Number(c.user_id || c.user?.id) || 0 } : null;
}
export async function rzSendMessage(fetchFn, token, { chatId, receiverId, body }) {
  return getContent(fetchFn, token, '/messages/create', { method: 'POST', body: { chat_id: chatId, receiver_id: receiverId, body, sendEmailUser: 1 } });
}

// Одне замовлення з потрібними розширеннями (expand) — для діагностики полів.
export async function rzGetOrder(fetchFn, token, orderId, expand = '') {
  return getContent(fetchFn, token, `/orders/${encodeURIComponent(orderId)}${expand ? `?${new URLSearchParams({ expand })}` : ''}`);
}

// Змінити статус замовлення (напр. 26 — «Обробляється менеджером»). Розетка перевіряє, чи дозволено перехід.
export async function rzSetOrderStatus(fetchFn, token, orderId, status) {
  return getContent(fetchFn, token, `/orders/${encodeURIComponent(orderId)}`, { method: 'PUT', body: { status: Number(status) } });
}

// ---------- Створення ТТН із замовлення (ROZETKA Delivery, Нова пошта, Meest — через кабінет продавця) ----------
// Помилка з поясненням Розетки (description, details), а не лише кодом.
async function rzContent(fetchFn, token, path, opts = {}) {
  const res = await send(fetchFn, path, { token, ...opts });
  const j = await res.json().catch(() => null);
  if (!j?.success) {
    const e = rzError(j || { errors: { message: res.status === 429 ? 'забагато запитів' : `помилка ${res.status}` } });
    const er = j?.errors || {};
    const det = er.details && typeof er.details === 'object' ? Object.values(er.details).flat().filter((x) => typeof x === 'string').join('; ') : (typeof er.details === 'string' ? er.details : '');
    const extra = [er.description, det].filter(Boolean).join(' — ');
    if (extra && !e.message.includes(extra)) e.message = `${e.message}: ${extra}`.slice(0, 600);
    // НП обмежує частоту запитів — зрозуміла порада замість технічного тексту
    if (/занадто багато запитів|too many requests|слишком много запросов/i.test(`${extra} ${er.message || ''}`)) {
      e.message = 'Нова пошта тимчасово обмежила кількість запитів. Зачекайте 1–2 хвилини й натисніть ще раз — дані вже збережені.';
      e.rate = true;
    }
    throw e;
  }
  return j.content;
}
export const RZ_TTN = {
  // ROZETKA Delivery
  rdUserInfo: (f, t, orderId) => rzContent(f, t, `/delivery-rozetka/get-user-info/${encodeURIComponent(orderId)}`),
  rdSettings: (f, t) => rzContent(f, t, '/delivery-rozetka/settings'),
  rdCreate: (f, t, body) => rzContent(f, t, '/delivery-rozetka/create-order-ttn', { method: 'POST', body }),
  // Нова пошта (ключ НП підключено в кабінеті Розетки)
  npUserInfo: (f, t, orderId) => rzContent(f, t, `/ttns/get-user-info/${encodeURIComponent(orderId)}`),
  npSettings: (f, t) => rzContent(f, t, '/ttn-settings/setting?expand=conterparty,sender,address,cargo'),
  npCommon: (f, t) => rzContent(f, t, '/ttns/common-data'),
  npCreate: (f, t, body) => rzContent(f, t, '/ttns/create-ttn', { method: 'POST', body }),
  // Meest
  meUserInfo: (f, t, orderId) => rzContent(f, t, `/meests/get-user-info/${encodeURIComponent(orderId)}`),
  meSettings: (f, t) => rzContent(f, t, '/meests/ttn-settings'),
  meCreate: (f, t, body) => rzContent(f, t, '/meests/create-ttn', { method: 'POST', body }),
  // Зміна доставки в замовленні (як «Змінити доставку» в кабінеті): довідники Розетки й збереження
  localities: (f, t, name) => rzContent(f, t, `/localities/search?${new URLSearchParams({ name })}`),
  streets: (f, t, localityId, name) => rzContent(f, t, `/streets/search?${new URLSearchParams({ locality_id: localityId, name })}`),
  pickups: (f, t, { localityId, serviceId, q }) => rzContent(f, t, `/delivery-services/delivery-pickups?${new URLSearchParams({ street_number: q, locality_id: localityId, delivery_service_id: serviceId })}`),
  available: (f, t, { slaRzId, paymentMethodId }) => rzContent(f, t, `/orders/available-deliveries?${new URLSearchParams({ sla_rz_id: slaRzId, payment_method_id: paymentMethodId })}`),
  updateDelivery: (f, t, body) => rzContent(f, t, '/orders/update-delivery', { method: 'POST', body }),
};
// PDF наліпки / ТТН НП чи Meest із кабінету Розетки (null — не PDF).
export async function rzCarrierPdf(fetchFn, token, carrier, ttn) {
  const path = carrier === 'np' ? `/ttns/ttn-print?${new URLSearchParams([['ttnNumbers[]', ttn]])}` : `/meests/ttn-print/stickers?${new URLSearchParams({ ttn })}`;
  const res = await send(fetchFn, path, { token });
  const buf = new Uint8Array(await res.arrayBuffer());
  if (isPdf(buf)) return buf;
  let j = null;
  try { j = JSON.parse(new TextDecoder().decode(buf)); } catch { return null; }
  if (j && !j.success) throw rzError(j);
  const c = j?.content;
  const file = typeof c === 'string' ? c : c?.file || c?.content || '';
  if (file && !/^https?:/.test(file)) { try { const pdf = unb64(file.replace(/^data:[^,]+,/, '')); if (isPdf(pdf)) return pdf; } catch { /* не base64 */ } }
  const url = c?.url || c?.link || (/^https?:/.test(file) ? file : '');
  if (url) { const r = await fetchFn(url); const pdf = new Uint8Array(await r.arrayBuffer()); if (isPdf(pdf)) return pdf; }
  return null;
}

// Лічильники непрочитаного: ordersChatUnread, itemsChatUnread тощо (одним запитом).
// Реклама (рекламні кампанії, «raising»): у публічній документації API немає — ті самі адреси, що використовує
// кабінет продавця. Спершу api-seller, якщо там такої адреси немає (404) — cabinet-seller (той самий токен).
// Повертає { host, status, json } без перевірки success — для розбору на боці модуля.
export const RZ_CABINET = 'https://cabinet-seller.rozetka.com.ua';
export async function rzAdsGet(fetchFn, token, path) {
  let last = null;
  for (const host of [RZ_API, RZ_CABINET]) {
    let res;
    try {
      res = await fetchFn(`${host}/${String(path).replace(/^\/+/, '')}`, { headers: { 'Content-Language': 'uk', Accept: 'application/json', Authorization: `Bearer ${token}` } });
    } catch (e) {
      if (e.pending) throw e;
      last = { host, status: 0, json: null };
      continue;
    }
    const json = await res.json().catch(() => null);
    last = { host, status: res.status, json };
    if (res.status !== 404) return last;
  }
  return last;
}

// Зміна реклами (PUT) — як у кабінеті: кампанія raising-campaigns/{id}, оголошення raising-campaign-items/{id}.
export async function rzAdsPut(fetchFn, token, path, body) {
  let res;
  try {
    res = await fetchFn(`${RZ_API}/${String(path).replace(/^\/+/, '')}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json', 'Content-Language': 'uk', Accept: 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body),
    });
  } catch (e) {
    if (e.pending) throw e;
    throw Object.assign(new Error('Розетка не відповідає. Спробуйте ще раз за хвилину.'), { status: 502 });
  }
  return { status: res.status, json: await res.json().catch(() => null) };
}

// Створення в рекламі (POST) — як у кабінеті: raising-campaigns/create, raising-campaigns/{id}/copy, raising-campaign-items/mass/create.
export async function rzAdsPost(fetchFn, token, path, body) {
  let res;
  try {
    res = await fetchFn(`${RZ_API}/${String(path).replace(/^\/+/, '')}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Language': 'uk', Accept: 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body),
    });
  } catch (e) {
    if (e.pending) throw e;
    throw Object.assign(new Error('Розетка не відповідає. Спробуйте ще раз за хвилину.'), { status: 502 });
  }
  return { status: res.status, json: await res.json().catch(() => null) };
}

export async function rzMessageCounts(fetchFn, token) {
  return (await getContent(fetchFn, token, '/messages/counts')) || {};
}
// Непрочитані чати з покупцями: msgType 'orders' (по замовленнях) або 'items' (питання про товари), найсвіжіші першими.
// Повідомлення: sender 2 — продавець, інше — покупець. Список не позначає чати прочитаними.
export async function rzUnreadChats(fetchFn, token, msgType, page = 1) {
  const q = new URLSearchParams({ msgType, read: '0', page: String(page), sort: '-updated', expand: 'messages,user_fio,unread_messages_count,item' });
  const c = await getContent(fetchFn, token, `/messages/search?${q}`);
  return { chats: Array.isArray(c?.chats) ? c.chats : [], pageCount: Number(c?._meta?.pageCount) || 1 };
}

// Усі чати по замовленнях (прочитані й ні), найсвіжіші першими — щоб знати, чи писав магазин покупцю.
export async function rzOrderChats(fetchFn, token, page = 1) {
  const q = new URLSearchParams({ msgType: 'orders', page: String(page), sort: '-updated', expand: 'messages' });
  const c = await getContent(fetchFn, token, `/messages/search?${q}`);
  return { chats: Array.isArray(c?.chats) ? c.chats : [], pageCount: Number(c?._meta?.pageCount) || 1 };
}

// ---------------------------------------------------------------- повернення
async function getJson(fetchFn, token, path) {
  const res = await send(fetchFn, path, { token });
  const j = await res.json().catch(() => null);
  if (!j?.success) throw rzError(j || { errors: { message: res.status === 429 ? 'забагато запитів' : `помилка ${res.status}` } });
  return j.content || {};
}
// Статуси посилки модуля ROZETKA Delivery, коли вона повертається до продавця (або ще має повернутись).
// 40050 — клієнт відмовився на точці, 40070 — вийшов термін зберігання, 500xx — повернення в дорозі,
// 50020 — чекає відправника в точці видачі, 50021 — невірна локація. Кінцеві: 60040 — повернено продавцю, 60030 — видано отримувачу.
export const RD_RETURN_STATUSES = ['40050', '40070', '50010', '50011', '50012', '50013', '50015', '50020', '50021'];
// Сторінка ТТН ROZETKA Delivery (до 100): за статусами або за однією ТТН. Повертає { rows, pageCount }.
export async function rzDeliveryList(fetchFn, token, { statuses = [], ttn = '', page = 1 } = {}) {
  const q = new URLSearchParams({ expand: 'delivery_status_title,is_reserve_ending', page: String(page), pageSize: '100' });
  if (statuses.length) q.set('delivery_status_id', statuses.join(','));
  if (ttn) q.set('ttn', ttn);
  const c = await getJson(fetchFn, token, `/delivery-rozetka/ttn-list?${q}`);
  const s = (v, n = 200) => String(v ?? '').trim().slice(0, n);
  return {
    pageCount: Number(c._meta?.pageCount) || 1,
    rows: (Array.isArray(c.models) ? c.models : []).map((m) => ({
      ttn: s(m.ttn, 40), orderId: s(m.order_id, 20), status: s(m.delivery_status_id, 10), statusTitle: s(m.delivery_status_title, 120),
      updated: s(m.status_updated_at, 19).replace(' ', 'T'), created: s(m.created_at, 19).replace(' ', 'T'), retTrack: s(m.carrier_return_track_num, 40),
      reserveEnding: !!m.is_reserve_ending, cargo: s(m.comment), cost: Number(m.declared_price) || 0, cod: Number(m.cod_amount) || 0,
      customer: s(m.recipient?.name || m.receiver_fio, 120), phone: s((m.recipient?.phones || [])[0] || '', 20),
      to: s(m.sender?.name, 120), toPhone: s((m.sender?.phones || [])[0] || '', 20), toAddress: s(m.sender?.address, 160),
      toSchedule: m.sender?.department_schedule && typeof m.sender.department_schedule === 'object'
        ? s(Object.values(m.sender.department_schedule).map((d) => (d?.from ? `${d.from}–${d.to}` : '')).filter(Boolean)[1] || '', 30) : '',
    })).filter((r) => r.ttn),
  };
}
// Заявки покупців на повернення (розділ «Заявки на повернення»): сторінка по 20, найновіші першими.
export async function rzRefunds(fetchFn, token, page = 1) {
  const c = await getJson(fetchFn, token, `/order-refund/search?page=${page}&sort=-id&pageSize=20`);
  return { pageCount: Number(c._meta?.pageCount) || 1, rows: Array.isArray(c.orderRefunds) ? c.orderRefunds : [] };
}
export async function rzRefundDetail(fetchFn, token, id) {
  return getJson(fetchFn, token, `/order-refund/detail/${encodeURIComponent(id)}`);
}

// ---------------------------------------------------------------- переписка й відгуки («Покупці»)
// Усе лише читає списки (search) — вони НЕ позначають чати й відгуки прочитаними в кабінеті Розетки
// (на відміну від GET /messages/{id}). Відповіді покупцям Розетка перевіряє на модерації.
const listOf = (c, key) => (Array.isArray(c?.[key]) ? c[key] : []);
const pagesOf = (c) => Number(c?._meta?.pageCount) || 1;

// Усі чати з покупцями (прочитані й ні), найсвіжіші першими: msgType 'orders' — по замовленнях, 'items' — по товарах.
export async function rzChats(fetchFn, token, msgType, page = 1) {
  const q = new URLSearchParams({ msgType, page: String(page), sort: '-updated', expand: 'messages,user_fio,unread_messages_count,item' });
  const c = await getContent(fetchFn, token, `/messages/search?${q}`);
  return { chats: listOf(c, 'chats'), pageCount: pagesOf(c) };
}
// Відгуки ('comment') або питання ('question') про товари, найновіші першими, з відповідями (children).
export async function rzComments(fetchFn, token, { type = 'comment', page = 1, createdFrom = '' } = {}) {
  const q = new URLSearchParams({ page: String(page), perPage: '50', type, sort: '-created', expand: 'children,has_children' });
  if (createdFrom) q.set('createdFrom', createdFrom);
  const c = await getContent(fetchFn, token, `/item-comments/search?${q}`);
  return { comments: listOf(c, 'itemComments'), pageCount: pagesOf(c) };
}
// Відповіді на відгук / питання (is_market: 1 — від продавця).
export async function rzCommentChildren(fetchFn, token, id) {
  return listOf(await getContent(fetchFn, token, `/item-comments/child-comments/${encodeURIComponent(id)}`), 'children');
}
// Відповідь на відгук або питання про товар (публічна, Розетка спершу модерує).
export async function rzReplyComment(fetchFn, token, parentId, text) {
  return getContent(fetchFn, token, '/item-comments/create-comment', { method: 'POST', body: { parent_id: Number(parentId), text, is_reade: 1 } });
}
// Відгуки про магазин, найновіші першими.
export async function rzMarketReviews(fetchFn, token, page = 1) {
  const c = await getContent(fetchFn, token, `/market-reviews/search?${new URLSearchParams({ page: String(page), sort: '-created_at' })}`);
  return { reviews: listOf(c, 'marketReviews'), pageCount: pagesOf(c) };
}
// Відповіді магазину на відгук про магазин (статус: 1 новий, 2 модерація, 3 заблоковано, 4 опубліковано, 5 заблоковано фільтром).
export async function rzMarketReplies(fetchFn, token, reviewId) {
  return listOf(await getContent(fetchFn, token, `/market-review-replies/search?${new URLSearchParams({ market_review_id: String(reviewId) })}`), 'marketReviewReplies');
}
export async function rzReplyMarketReview(fetchFn, token, { reviewId, orderId, comment }) {
  return getContent(fetchFn, token, '/market-review-replies/reply', { method: 'POST', body: { comment, market_review_id: Number(reviewId), order_id: Number(orderId) } });
}
// «Переписка з ROZETKA» — звернення (тікети) магазину до підтримки Розетки, з коментарями (seller = null — відповідь Розетки).
export async function rzTickets(fetchFn, token, page = 1) {
  const c = await getContent(fetchFn, token, `/feedbacks/search?${new URLSearchParams({ page: String(page), sort: '-updated_at' })}`);
  return { tickets: listOf(c, 'feedbacks'), pageCount: pagesOf(c) };
}
export async function rzTicketReply(fetchFn, token, ticketId, comment) {
  return getContent(fetchFn, token, '/v1/feedbacks/create-comment', { method: 'POST', body: { feedback_id: Number(ticketId), comment } });
}
// Повідомлення в чат з покупцем (по замовленню чи товару).
export async function rzChatReply(fetchFn, token, { chatId, receiverId, orderId = null, body }) {
  return getContent(fetchFn, token, '/messages/create', { method: 'POST', body: { chat_id: Number(chatId), receiver_id: Number(receiverId), order_id: orderId ? Number(orderId) : null, body, sendEmailUser: 1 } });
}
