// B2B етап 3: замовлення для клієнтів партнера.
// Партнер оформлює замовлення клієнта (ПІБ, телефон, свою ТТН, файл маркування) з товарів конкретної закупівлі — у межах
// залишку. Закупівля ще не оплачена — замовлення можна оформити, але воно позначене «Не оплачено». Без закупівлі — теж
// можна (товари з каталогу за ціною партнера), таке замовлення підсвічене червоним; адмін пізніше додає рахунок/накладну.
// Якщо в партнера є чернетка закупівлі (з доставкою клієнтам), замовлення без закупівлі за замовчуванням додається в неї
// (найновішу або обрану) — один рахунок разом із чернеткою; «нова закупівля» — як раніше, у відкриту закупівлю.
// Адмін або власник натискає «Додати в CRM» (LP-CRM addNewOrder, відділ B2B, ціни партнера, «Поле 1» порожнє) або вписує
// номер замовлення з CRM вручну. Статус замовлення в CRM партнер бачить у кабінеті (оновлюється не частіше ніж раз на 10 хв).
// Передачу в CRM вмикає адмін у «Налаштуваннях CRM» (ID відділу + перемикач) — коли ключ LP-CRM отримає дозвіл на addNewOrder.
import { fail, need, nowIso, loadSettings, MASK } from '../../core/common.js';
import { crmTone } from './crm-tone.js';
import { can } from '../../core/auth.js';
import { logAudit, secretTail } from '../../core/requisites.js';
import { addNewOrder, getOrdersBatch, getStatuses, phpSerialize, phpUrlencode } from '../../integrations/lpcrm.js';
import { CLIENT_STATUS, ORDER_STATUS, CLOSED_SQL, payState, orderNo, overdueDays } from './orders.js';
import { listFilter } from './filters.js';
import { isRestockStatus } from './restock.js';

const CRM_REFRESH_MIN = 10;
const CRM_TRACK_DAYS = 60;
const SENDING_TTL_MS = 2 * 60 * 1000;
const ID_RE = /^[1-9]\d{0,9}$/;
const CODE_RE = /^\d{11,20}$/; // код (ідентифікатор) замовлення LP-CRM — order_id у getOrdersByID / addNewOrder
const DEFAULT_OFFICE = '27'; // відділ B2B у LP-CRM
const OPT_ID_RE = /^\d{0,10}$/;
const TTN_FIELDS = ['', 'additional_2', 'additional_3', 'additional_4', 'delivery_adress'];
// Код нового замовлення — як у прикладі LP-CRM: microtime×10 (11 цифр) + 5 випадкових.
const newCode = () => `${Math.round(Date.now() / 100)}${String(Math.floor(10000 + Math.random() * 90000))}`;

export function mountB2bClients(app, { db, fetchFn, services = {}, myPartner, orders, hooks = {}, onCron = () => {} }) {
  const { itemsTxt, itemsDiff, labelInfo, labelDup, dupText, getOpen, rebuildOpen, unpaidTotal, limitsOf, priceItems, totalOf, itemRows, orderOf, orderDetail, publicOrder, supplyLeft, linePrice, aggLines, saveFile, log, tgAdmins, tgPartner, tgGroup, link, uah, h } = orders;
  const userName = (u) => u?.name || u?.login || '';
  const SELECT = `SELECT o.*, s.status AS supply_status, (SELECT COUNT(*) FROM b2b_files f WHERE f.order_id = o.id) AS files,
    (SELECT COUNT(*) FROM b2b_files f WHERE f.order_id = o.id AND f.kind = 'label') AS labels
    FROM b2b_orders o LEFT JOIN b2b_orders s ON s.id = o.supply_id`;

  // ---------------------------------------------------------------- налаштування передачі в CRM
  // Для addNewOrder LP-CRM дає окремий «Вхідний ключ API» (lpcrm_in_key); читання статусів — основним ключем (lpcrm_key).
  async function crmConfig() {
    const s = await loadSettings(db);
    const creds = { subdomain: s.lpcrm_subdomain || '', key: s.lpcrm_key || '' };
    return {
      on: s.b2b_crm_on === '1',
      office: s.b2b_crm_office ?? DEFAULT_OFFICE,
      // Типово: доставка «Нова пошта» (ID 1), оплачена закупівля — вид оплати «Оплачено» (ID 1), неоплачена — порожньо.
      delivery: s.b2b_crm_delivery ?? '1',
      // Закупівля «самовивіз» (партнер забирає зі складу): свій вид доставки в LP-CRM (порожньо — без виду доставки).
      pickupDelivery: s.b2b_crm_pickup_delivery || '',
      payment: s.b2b_crm_payment || '',
      paymentPaid: s.b2b_crm_payment_paid ?? '1',
      notification: s.b2b_crm_notification || '',
      // ТТН іде в поле ТТН (ttn); адреса доставки — відділення з маркування, тож «адреса» як копія ТТН більше не потрібна.
      ttnField: TTN_FIELDS.includes(s.b2b_crm_ttn_field) && s.b2b_crm_ttn_field !== 'delivery_adress' ? s.b2b_crm_ttn_field : '',
      site: s.b2b_crm_site || '',
      hasInKey: !!s.lpcrm_in_key,
      // Кінець ключа — щоб звірити з LP-CRM, не показуючи сам ключ.
      inKeyTail: s.lpcrm_in_key ? `${String(s.lpcrm_in_key).length} символів, закінчується на …${String(s.lpcrm_in_key).slice(-4)}` : '',
      creds,
      addCreds: { subdomain: creds.subdomain, key: s.lpcrm_in_key || creds.key },
    };
  }
  app.get('/api/b2b/crm-settings', async (c) => {
    need(c, 'b2b.admin');
    const k = await crmConfig();
    return c.json({
      on: k.on, office: k.office, delivery: k.delivery, pickup_delivery: k.pickupDelivery, payment: k.payment, payment_paid: k.paymentPaid, notification: k.notification, ttn_field: k.ttnField, site: k.site,
      in_key: k.hasInKey ? MASK : '', in_key_tail: k.inKeyTail, ready: !!(k.creds.subdomain && k.creds.key),
    });
  });
  app.put('/api/b2b/crm-settings', async (c) => {
    need(c, 'b2b.admin');
    const b = await c.req.json();
    const office = String(b.office ?? '').trim();
    if (office && !ID_RE.test(office)) throw fail(400, 'ID відділу — число з LP-CRM (Налаштування → Відділи).');
    if (b.on && !office) throw fail(400, 'Спершу вкажіть ID відділу B2B.');
    const opt = {};
    for (const [f, name] of [['delivery', 'виду доставки'], ['pickup_delivery', 'виду доставки «Самовивіз»'], ['payment', 'виду оплати'], ['payment_paid', 'виду оплати «Оплачено»'], ['notification', 'позначки']]) {
      opt[f] = String(b[f] ?? '').trim();
      if (!OPT_ID_RE.test(opt[f])) throw fail(400, `ID ${name} — число з LP-CRM або порожньо.`);
    }
    const ttnField = TTN_FIELDS.includes(b.ttn_field) ? b.ttn_field : '';
    const set = (key, value) => [`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [key, value]];
    const st = [set('b2b_crm_office', office), set('b2b_crm_on', b.on ? '1' : '0'), set('b2b_crm_delivery', opt.delivery),
      set('b2b_crm_payment', opt.payment), set('b2b_crm_notification', opt.notification), set('b2b_crm_ttn_field', ttnField)];
    if (b.pickup_delivery !== undefined) st.push(set('b2b_crm_pickup_delivery', opt.pickup_delivery));
    if (b.payment_paid !== undefined) st.push(set('b2b_crm_payment_paid', opt.payment_paid)); // не передано — лишається як було (типово «Оплачено», ID 1)
    if (b.site !== undefined) {
      const site = String(b.site).trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '').toLowerCase();
      if (site && !/^[a-z0-9.-]{3,100}$/.test(site)) throw fail(400, 'Сайт — домен без https://, напр. b2b.ecovent.ua');
      st.push(set('b2b_crm_site', site));
    }
    if (b.in_key !== undefined && b.in_key !== MASK) {
      const key = String(b.in_key).trim();
      if (key && !/^[A-Za-z0-9]{16,64}$/.test(key)) throw fail(400, 'Вхідний ключ API — латинські літери й цифри (як у LP-CRM → Інтеграції → Landing page).');
      st.push(set('lpcrm_in_key', key));
      const old = (await db.get(`SELECT value FROM settings WHERE key = 'lpcrm_in_key'`))?.value || '';
      if (old !== key) {
        await logAudit(db, { user: c.get('user'), kind: 'settings', refId: 'lpcrm_in_key', action: 'змінено вхідний ключ API LP-CRM (B2B → Налаштування CRM)',
          changes: [{ field: 'lpcrm_in_key', from: secretTail(old), to: secretTail(key) }] });
      }
    }
    await db.batch(st);
    return c.json({ ok: true });
  });

  // ---------------------------------------------------------------- статуси з CRM
  // Статуси LP-CRM у замовленнях клієнтів (для фільтра) з кількістю.
  const crmStatuses = (partnerId) => db.all(`SELECT crm_status AS name, COUNT(*) AS n FROM b2b_orders WHERE kind = 'client' AND status = 'crm' AND crm_status != ''
    ${partnerId ? 'AND partner_id = ?' : ''} GROUP BY crm_status ORDER BY n DESC LIMIT 40`, partnerId ? [partnerId] : []);
  async function statusNames(creds) {
    const row = await db.get(`SELECT value FROM settings WHERE key = 'statuses_cache'`);
    const cache = row?.value ? JSON.parse(row.value) : null;
    if (cache?.map && cache.sub === creds.subdomain && Date.now() - cache.at < 86400000) return cache.map;
    const map = await getStatuses(fetchFn, creds);
    await db.run(`INSERT INTO settings (key, value) VALUES ('statuses_cache', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      [JSON.stringify({ at: Date.now(), sub: creds.subdomain, map })]);
    return map;
  }
  // Оновлює статуси прив'язаних замовлень, які давно не перевіряли (до 100 — один запит getOrdersByID). Збій CRM — не помилка.
  // Кодом замовлення (order_id) LP-CRM шукає замовлення; номер (id) — для людей. Номер, вписаний вручну,
  // переводимо в код через індекси пошуку накладних і аналітики (там є пари номер → код).
  async function codeOfId(id) {
    const r = await db.get(`SELECT code FROM an_orders WHERE id = ?`, [parseInt(id, 10) || 0]).catch(() => null)
      || await db.get(`SELECT code FROM order_keys WHERE k = ? LIMIT 1`, [String(id)]).catch(() => null);
    return r?.code ? String(r.code) : '';
  }
  // cron — фоново (раз на 30 хв): усі замовлення за 60 днів (до 500, по 100 за запит), у базу — лише змінені.
  async function refreshCrm({ partnerId = null, ids = null, cron = false } = {}) {
    const border = new Date(Date.now() - CRM_REFRESH_MIN * 60000).toISOString();
    const since = new Date(Date.now() - CRM_TRACK_DAYS * 86400000).toISOString();
    const where = [`kind = 'client'`, `status = 'crm'`, `(crm_id != '' OR crm_ext != '')`];
    const params = [];
    if (ids) { where.push(`id IN (SELECT value FROM json_each(?))`); params.push(JSON.stringify(ids)); }
    else if (cron) { where.push('created_at > ?'); params.push(since); }
    else { where.push('crm_checked_at < ?', 'created_at > ?'); params.push(border, since); }
    if (partnerId) { where.push('partner_id = ?'); params.push(partnerId); }
    const rows = await db.all(`SELECT id, crm_id, crm_ext, crm_status, partner_id, client_name, supply_id, restock_state FROM b2b_orders WHERE ${where.join(' AND ')} ORDER BY crm_checked_at LIMIT ${cron ? 500 : 100}`, params);
    const changed = []; // [замовлення, старий статус, новий]
    const linked = []; // замовлення, що щойно отримали номер у CRM
    const restock = []; // у LP-CRM «Повернуто на склад» — у чергу «повернути товар у закупівлю» (restock.js)
    if (!rows.length) return;
    const { creds } = await crmConfig();
    if (!creds.subdomain || !creds.key) return;
    const now = nowIso();
    for (const r of rows) if (!r.crm_ext && r.crm_id) r.crm_ext = await codeOfId(r.crm_id);
    const known = rows.filter((r) => r.crm_ext);
    const unknown = rows.filter((r) => !r.crm_ext);
    const WAIT = 'Статус з’явиться після оновлення аналітики';
    const st = unknown.filter((r) => !cron || r.crm_status !== WAIT).map((r) => [`UPDATE b2b_orders SET crm_status = ?, crm_checked_at = ? WHERE id = ?`, [WAIT, now, r.id]]);
    try {
      if (known.length) {
        const names = await statusNames(creds).catch(() => ({}));
        const codes = [...new Set(known.map((r) => r.crm_ext))];
        const found = [];
        for (let i = 0; i < codes.length; i += 100) found.push(...await getOrdersBatch(fetchFn, creds, codes.slice(i, i + 100)));
        const byCode = new Map(found.map((o) => [String(o.order_id ?? ''), o]));
        for (const r of known) {
          const o = byCode.get(r.crm_ext);
          const s = o ? String(o.status ?? o.status_id ?? '') : '';
          const name = o ? String((names[s]?.name ?? names[s]) || s || '—').trim() : 'Не знайдено в CRM';
          const num = o && /^\d+$/.test(String(o.id ?? '')) ? String(o.id) : r.crm_id;
          const same = name === (r.crm_status || '') && (num || '') === (r.crm_id || '');
          if (o && isRestockStatus(s, name) && r.supply_id && !r.restock_state) restock.push(r);
          if (cron && same) continue; // фоново — пишемо лише зміни (менше записів у базу)
          // зміна статусу чи № у LP-CRM — і updated_at (API партнерів синхронізує за ним)
          st.push(same ? [`UPDATE b2b_orders SET crm_checked_at = ? WHERE id = ?`, [now, r.id]]
            : [`UPDATE b2b_orders SET crm_status = ?, crm_checked_at = ?, crm_ext = ?, crm_id = ?, updated_at = ? WHERE id = ?`, [name, now, r.crm_ext, num || '', now, r.id]]);
          if (num && !r.crm_id) linked.push([r.id, num]);
          if (o && r.crm_status && r.crm_status !== WAIT && name !== r.crm_status) changed.push([r, r.crm_status, name]);
        }
      }
    } catch { /* CRM недоступна — покажемо останній відомий статус */ }
    if (st.length) await db.batch(st);
    // Зміна статусу — в історію замовлення; «доставлено» / «повернення, відмова» — партнеру в бот.
    for (const [r, was, now2] of changed) {
      await log(r.id, null, `статус у LP-CRM: «${was}» → «${now2}»`).catch(() => 0);
      const tone = crmTone(now2);
      if (tone === 'ok' || tone === 'bad') {
        await tgPartner(r.partner_id, `${tone === 'ok' ? '✅' : '↩️'} Замовлення клієнта ${orderNo(r.id)} (${h(r.client_name || '')})${r.crm_id ? ` · LP-CRM № ${h(r.crm_id)}` : ''}: <b>${h(now2)}</b>`).catch(() => 0);
      }
    }
    for (const [id, num] of linked) await hooks.crmLinked?.(id, num).catch(() => 0);
    if (restock.length) await hooks.restockSeen?.(restock).catch(() => 0);
    // номер з'явився — можливо, вся закупівля вже в роботі
    if (linked.length) {
      const sup = await db.all(`SELECT DISTINCT supply_id FROM b2b_orders WHERE id IN (SELECT value FROM json_each(?)) AND supply_id IS NOT NULL`, [JSON.stringify(linked.map(([id]) => id))]);
      for (const r of sup) await supplyInWork(r.supply_id).catch(() => 0);
    }
  }

  // Фоново: статуси замовлень клієнтів з LP-CRM — раз на 30 хв (розклад кличе частіше; зайве пропускаємо).
  onCron('b2b-crm-status', 'Статуси замовлень клієнтів B2B з LP-CRM (раз на 30 хв)', async () => {
    const at = (await db.get(`SELECT value FROM settings WHERE key = 'b2b_crm_cron_at'`))?.value || '';
    if (at && Date.now() - Date.parse(at) < 29 * 60000) return { skipped: true };
    await db.run(`INSERT INTO settings (key, value) VALUES ('b2b_crm_cron_at', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [nowIso()]);
    await refreshCrm({ cron: true });
    return { ok: true };
  });

  // Без закупівлі (у відкриту закупівлю чи чернетку) оформлює лише керівник команди партнера;
  // менеджер — тільки з закупівель (оплачених або тих, що чекають на оплату).
  function onlyHeadNoSupply(c, b) {
    if (!parseInt(b.supply_id, 10) && !can(c.get('user'), 'b2b.team')) {
      throw fail(403, 'Замовлення без закупівлі оформлює лише керівник вашої команди — оберіть закупівлю.');
    }
  }

  // ---------------------------------------------------------------- дані клієнта й позиції
  function clientFields(b) {
    const name = String(b.client_name ?? '').trim().replace(/\s+/g, ' ').slice(0, 150);
    let phone = String(b.client_phone ?? '').replace(/\D/g, '');
    if (/^0\d{9}$/.test(phone)) phone = `38${phone}`;
    const ttn = String(b.ttn ?? '').replace(/\s/g, '').toUpperCase().slice(0, 40);
    if (!name) throw fail(400, 'Вкажіть ПІБ клієнта.');
    if (!/^380\d{9}$/.test(phone)) throw fail(400, 'Телефон клієнта: 0XXXXXXXXX або 380XXXXXXXXX.');
    if (ttn && !/^[0-9A-Z-]{6,40}$/.test(ttn)) throw fail(400, 'ТТН — лише цифри й латинські літери (6–40 символів).');
    return { client_name: name, client_phone: phone, ttn, comment: String(b.comment ?? '').trim().slice(0, 500), urgent: b.urgent ? 1 : 0 };
  }

  // Позиції з закупівлі: ціна — та, за якою закупили; кількість — не більше залишку.
  async function supplyItems(p, supplyId, items, exceptId = 0) {
    const s = await db.get(`SELECT * FROM b2b_orders WHERE id = ? AND partner_id = ? AND kind = 'supply'`, [supplyId, p.id]);
    if (!s) throw fail(404, 'Закупівлю не знайдено.');
    if (s.status === 'cancelled') throw fail(400, `Закупівлю ${orderNo(s.id)} скасовано — оберіть іншу.`);
    if (s.status === 'open') throw fail(400, 'Для відкритої закупівлі оберіть «Без закупівлі».');
    if (s.status === 'draft') throw fail(400, `Закупівля ${orderNo(s.id)} ще чернетка — спершу керівник її відправляє.`);
    if (s.delivery === 'pickup') throw fail(400, `Закупівля ${orderNo(s.id)} — самовивіз: її товари партнер забирає сам, замовлення клієнтів з неї не оформлюються.`);
    if (s.delivery === 'warehouse') throw fail(400, `Закупівля ${orderNo(s.id)} — відправка на склад партнера: замовлення клієнтів з неї не оформлюються.`);
    if (s.status === 'confirm') throw fail(400, `Закупівля ${orderNo(s.id)} ще чекає вашого підтвердження.`);
    const left = new Map((await supplyLeft(s.id, exceptId)).map((r) => [r.product_id, r]));
    const want = new Map();
    for (const it of Array.isArray(items) ? items : []) {
      const id = parseInt(it.product_id, 10);
      const qty = Number(it.qty);
      if (!id || !Number.isInteger(qty) || qty <= 0) continue;
      want.set(id, (want.get(id) || 0) + qty);
    }
    if (!want.size) throw fail(400, 'Додайте хоча б один товар із кількістю.');
    return [...want].map(([id, qty]) => {
      const r = left.get(id);
      if (!r) throw fail(400, `Товару ID ${id} немає в закупівлі ${orderNo(s.id)}.`);
      if (qty > r.left) throw fail(400, `«${r.name}»: у закупівлі ${orderNo(s.id)} залишилось ${Math.max(0, r.left)} шт.`);
      const pr = linePrice(r.lines, r.used, qty); // кілька рядків з різною ціною — ціна тих одиниць, що підуть у це замовлення
      return { product_id: id, name: r.name, article: r.article || '', qty, price: pr.price, rrp: pr.rrp };
    });
  }
  // Оплачене вручну окремо від закупівель (поза відкритою закупівлею): зміна клієнта / ТТН не повертає його у відкриту
  // закупівлю — інакше на оплачений товар прийшов би ще один рахунок. Склад і закупівлю міняємо лише після зняття оплати.
  async function paidAloneItems(o, b) {
    if (o.supply_id || !o.paid_at) return null;
    const items = await orderItems(o.id);
    const sum = (list) => {
      const m = new Map();
      for (const i of Array.isArray(list) ? list : []) { const n = Number(i.qty) || 0; if (n > 0) m.set(Number(i.product_id), (m.get(Number(i.product_id)) || 0) + n); }
      return JSON.stringify([...m].sort((x, y) => x[0] - y[0]));
    };
    if (parseInt(b.supply_id, 10) || parseInt(b.into, 10) || sum(items) !== sum(b.items)) {
      throw fail(400, 'Замовлення вже позначене «Оплачено» окремо від закупівлі — змінити товари чи закупівлю можна після того, як менеджер зніме позначку «Оплачено».');
    }
    return { supplyId: null, openId: null, paidAlone: true, items, total: o.total };
  }
  // Позиції замовлення. Без закупівлі — товари з каталогу йдуть у відкриту закупівлю партнера (у межах лімітів).
  // own — поточний внесок цього ж замовлення у відкриту закупівлю (при зміні).
  // Куди йде замовлення без закупівлі: b.into — 'new' (відкрита закупівля), id чернетки або порожньо (за замовчуванням:
  // при зміні — та сама чернетка, у новому замовленні — найновіша підходяща чернетка). own.draftId — чернетка, де замовлення зараз.
  async function buildItems(p, b, exceptId = 0, own = { openId: null, total: 0, draftId: null }, { skipLimits = false } = {}) {
    const supplyId = parseInt(b.supply_id, 10) || null;
    if (supplyId) {
      const items = await supplyItems(p, supplyId, b.items, exceptId);
      return { supplyId, items, total: totalOf(items) };
    }
    let items = await priceItems(p, b.items);
    let draft = null;
    if (b.into !== 'new') {
      if (parseInt(b.into, 10)) draft = await pickDraft(p.id, b.into);
      else if (own.draftId) draft = (await draftsOf(p.id)).find((d) => d.id === own.draftId) || null;
      else if (!exceptId) draft = await pickDraft(p.id);
    }
    if (draft) {
      // ціна товару, що вже є в чернетці, — як у чернетці (рахунок виставляється за чернеткою)
      const dp = new Map((await db.all(`SELECT product_id, price FROM b2b_order_items WHERE order_id = ?`, [draft.id])).map((r) => [r.product_id, r.price]));
      items = items.map((i) => (dp.has(i.product_id) ? { ...i, price: dp.get(i.product_id) } : i));
      return { supplyId: null, draftId: draft.id, items, total: totalOf(items) };
    }
    const total = totalOf(items);
    const lim = limitsOf(p);
    const open = await getOpen(p.id);
    if (skipLimits) return { supplyId: null, toOpen: true, openId: open?.id || null, items, total }; // правка нашого адміна — без лімітів
    const inOpen = open && own.openId === open.id ? own.total : 0;
    const openAfter = (open?.total || 0) - inOpen + total;
    if (openAfter > lim.open + 0.004) {
      throw fail(400, `Відкрита закупівля перевищить ліміт ${uah(lim.open)} (зараз ${uah((open?.total || 0) - inOpen)}, це замовлення ${uah(total)}). `
        + 'Сформуйте рахунок на відкриту закупівлю (оберіть юрособу) — після цього можна продовжувати.');
    }
    const unpaid = (await unpaidTotal(p.id)) - inOpen;
    if (unpaid + total > lim.unpaid + 0.004) {
      throw fail(400, `Ліміт неоплачених закупівель — ${uah(lim.unpaid)}: зараз неоплачено ${uah(unpaid)}. Спершу оплатіть закупівлі або зверніться до менеджера.`);
    }
    return { supplyId: null, toOpen: true, openId: open?.id || null, items, total };
  }
  // Обов'язкові документи замовлення: маркування завжди + види документів партнера з позначкою «обов'язковий».
  async function missingDocs(o) {
    const [types, have] = await Promise.all([
      db.all(`SELECT id, name FROM b2b_doc_types WHERE partner_id = ? AND active = 1 AND required = 1 ORDER BY sort, id`, [o.partner_id]),
      db.all(`SELECT kind, doc_type FROM b2b_files WHERE order_id = ?`, [o.id]),
    ]);
    const out = [];
    // «ТТН створює Ековент»: маркування не потрібне, потрібна ТТН, яку створює наш менеджер.
    if (o.np_recipient) { if (!o.ttn) out.push('ТТН (створює Ековент — кнопка «Створити ТТН»)'); }
    else if (!have.some((f) => f.kind === 'label')) out.push('маркування');
    for (const t of types) if (!have.some((f) => f.kind === 'doc' && f.doc_type === t.id)) out.push(t.name);
    return out;
  }
  hooks.missingDocs = missingDocs;

  // ТТН уже є в іншому замовленні: своє — з номером і клієнтом, чуже — без подробиць.
  const ttnDupMsg = async (ttn, dup, partnerId) => ((await db.get(`SELECT partner_id FROM b2b_orders WHERE id = ?`, [dup.id]))?.partner_id === partnerId
    ? `ТТН ${ttn} уже є в замовленні ${dup.number} (${dup.client_name}).` : `ТТН ${ttn} уже використана в іншому замовленні.`);
  // Відкрита закупівля партнера (створюється за потреби).
  async function ensureOpen(p) {
    const open = await getOpen(p.id);
    if (open) return open.id;
    const now = nowIso();
    const r = await db.run(`INSERT INTO b2b_orders (partner_id, kind, status, entity, total, created_by, created_at, updated_at) VALUES (?, 'supply', 'open', '', 0, 'авто', ?, ?)`, [p.id, now, now]);
    await db.run(`INSERT INTO b2b_order_log (order_id, at, user_name, action) VALUES (?, ?, 'авто', 'відкрито закупівлю із замовлень клієнтів без закупівлі')`, [r.lastId, now]);
    return r.lastId;
  }
  const supplyOf = (id) => (id ? db.get(`SELECT id, status FROM b2b_orders WHERE id = ?`, [id]) : null);

  // ---------- чернетки закупівель як «кошик» для замовлень клієнтів без закупівлі ----------
  // Підходять лише чернетки з доставкою клієнтам (не самовивіз і не склад партнера); найновіша — першою.
  const draftsOf = (partnerId) => db.all(`SELECT id, total, entity, created_at FROM b2b_orders WHERE partner_id = ? AND kind = 'supply' AND status = 'draft'
    AND COALESCE(delivery, 'np') NOT IN ('pickup', 'warehouse') ORDER BY id DESC`, [partnerId]);
  hooks.draftsOf = draftsOf;
  async function pickDraft(partnerId, into = '') {
    const ds = await draftsOf(partnerId);
    const want = parseInt(into, 10) || 0;
    if (!want) return ds[0] || null;
    const d = ds.find((x) => x.id === want);
    if (!d) throw fail(400, `Чернетку ${orderNo(want)} уже відправлено, видалено або вона не для відправки клієнтам — оновіть сторінку й оберіть іншу.`);
    return d;
  }
  // Додати (qty > 0) або прибрати (qty < 0) товари в чернетці; позиції з нульовою кількістю зникають.
  async function draftAdjust(draftId, delta) {
    if (!draftId || !delta.length) return;
    const cur = await db.all(`SELECT product_id, name, article, qty, price, rrp FROM b2b_order_items WHERE order_id = ? ORDER BY id`, [draftId]);
    const map = new Map(cur.map((i) => [i.product_id, { ...i }]));
    for (const d of delta) {
      const x = map.get(d.product_id);
      if (x) x.qty += d.qty;
      else if (d.qty > 0) map.set(d.product_id, { product_id: d.product_id, name: d.name, article: d.article || '', qty: d.qty, price: d.price, rrp: d.rrp ?? 0 });
    }
    const items = [...map.values()].filter((i) => i.qty > 0);
    await db.batch([
      [`DELETE FROM b2b_order_items WHERE order_id = ?`, [draftId]],
      ...itemRows(draftId, items),
      [`UPDATE b2b_orders SET total = ?, updated_at = ? WHERE id = ? AND status = 'draft'`, [totalOf(items), nowIso(), draftId]],
    ]);
  }
  const neg = (items) => items.map((i) => ({ ...i, qty: -i.qty }));
  const r2 = (x) => Math.round(Number(x) * 100) / 100;
  const moneyIn = (v, what) => {
    const raw = v === undefined || v === null ? '' : String(v).replace(/\s/g, '').replace(',', '.');
    if (raw === '') return null;
    const x = r2(raw);
    if (!(x >= 0 && x < 1e8)) throw fail(400, `${what} — число від 0.`);
    return x;
  };
  // Ціни/РРЦ товарів замовлення клієнта (наш адмін). Замовлення в чернетці — ціна змінюється в чернетці
  // (одна ціна товару на всю чернетку й усі її замовлення клієнтів); у відкритій — перераховується відкрита.
  // changes: Map(product_id → { price?, rrp? }). Повертає описи змін.
  async function setClientPrices(c, o, changes, { quiet = false } = {}) {
    const items = await orderItems(o.id);
    const list = [];
    const ch = new Map();
    for (const i of items) {
      const w = changes.get(i.product_id);
      if (!w) continue;
      let price = w.price ?? i.price;
      const rrp = w.rrp ?? i.rrp;
      // нова РРЦ без ціни — ціна з тією ж знижкою від РРЦ
      if (w.price == null && w.rrp != null && r2(w.rrp) !== r2(i.rrp) && i.rrp > 0) price = r2((i.price / i.rrp) * w.rrp);
      if (r2(rrp) !== r2(i.rrp)) list.push(`${i.name}: РРЦ ${uah(i.rrp)} → ${uah(rrp)}`);
      if (r2(price) !== r2(i.price)) list.push(`${i.name}: ціна ${uah(i.price)} → ${uah(price)}`);
      if (r2(price) !== r2(i.price) || r2(rrp) !== r2(i.rrp)) ch.set(i.product_id, { price, rrp });
    }
    if (!ch.size) return [];
    const s = await supplyOf(o.supply_id);
    if (s?.status === 'draft') { await hooks.supplyPrices(c, s.id, ch); return list; } // історія й сповіщення — від чернетки
    await db.batch([
      ...[...ch].map(([id, x]) => [`UPDATE b2b_order_items SET price = ?, rrp = ? WHERE order_id = ? AND product_id = ?`, [x.price, x.rrp, o.id, id]]),
      [`UPDATE b2b_orders SET total = (SELECT ROUND(COALESCE(SUM(ROUND(qty * price, 2)), 0), 2) FROM b2b_order_items WHERE order_id = b2b_orders.id), updated_at = ? WHERE id = ?`, [nowIso(), o.id]],
    ]);
    if (s?.status === 'open') await rebuildOpen(s.id);
    if (!quiet) {
      const who = userName(c.get('user')) || 'менеджер';
      const total = (await db.get(`SELECT total FROM b2b_orders WHERE id = ?`, [o.id])).total;
      await log(o.id, c.get('user'), `ціни змінив ${who}: ${list.join('; ')} — разом ${uah(total)}`.slice(0, 1800));
      await tgPartner(o.partner_id, `✏️ <b>Ціни в замовленні клієнта ${orderNo(o.id)} змінив ${h(who)}</b> (${h(o.client_name)})\n${list.slice(0, 20).map(h).join('\n')}\n<b>Разом: ${uah(total)}</b>\n${link(c, `pclients/${o.id}`)}`);
    }
    return list;
  }
  const pricesIn = (arr) => {
    const m = new Map();
    for (const it of Array.isArray(arr) ? arr : []) {
      const id = parseInt(it.product_id, 10);
      if (!id) continue;
      const price = moneyIn(it.price, 'Ціна');
      const rrp = moneyIn(it.rrp, 'РРЦ');
      if (price != null || rrp != null) m.set(id, { price, rrp });
    }
    return m;
  };
  // Змінити ціни прямо в картці замовлення клієнта.
  app.put('/api/b2b/clients/:id/prices', async (c) => {
    need(c, 'b2b.admin');
    const o = await orderOf(c.req.param('id'));
    if (o.kind !== 'client') throw fail(404, 'Замовлення не знайдено.');
    if (o.status === 'cancelled') throw fail(400, 'Замовлення скасовано.');
    const s = await supplyOf(o.supply_id);
    const list = await setClientPrices(c, o, pricesIn((await c.req.json()).items));
    const n = await orderOf(o.id);
    return c.json({ ok: true, changed: list.length > 0, total: n.total, draft: s?.status === 'draft' ? orderNo(s.id) : '', crm: o.crm_id || o.crm_ext || '' });
  });

  const orderItems = (id) => db.all(`SELECT product_id, name, article, qty, price, rrp FROM b2b_order_items WHERE order_id = ? ORDER BY id`, [id]);
  // Перенести замовлення клієнта між «джерелами»: з чернетки (товари прибираються) — у чернетку (товари додаються).
  async function moveDraftItems(fromDraft, oldItems, toDraft, newItems) {
    if (fromDraft && fromDraft === toDraft) {
      await draftAdjust(fromDraft, [...neg(oldItems), ...newItems]);
      return;
    }
    if (fromDraft) await draftAdjust(fromDraft, neg(oldItems));
    if (toDraft) await draftAdjust(toDraft, newItems);
  }
  // Чернетку видаляють: її замовлення клієнтів повертаються «без закупівлі» (у відкриту закупівлю), а їхні товари
  // прибираються з чернетки (у кошику лишаються лише товари, які партнер додав сам).
  async function detachDraft(draft, u) {
    const rows = await db.all(`SELECT id, client_name FROM b2b_orders WHERE supply_id = ? AND kind = 'client' AND status != 'cancelled'`, [draft.id]);
    if (!rows.length) return 0;
    const p = await db.get(`SELECT * FROM b2b_partners WHERE id = ?`, [draft.partner_id]);
    const openId = await ensureOpen(p);
    for (const r of rows) await draftAdjust(draft.id, neg(await orderItems(r.id)));
    await db.run(`UPDATE b2b_orders SET supply_id = ?, updated_at = ? WHERE supply_id = ? AND kind = 'client' AND status != 'cancelled'`, [openId, nowIso(), draft.id]);
    for (const r of rows) await log(r.id, u, `чернетку ${orderNo(draft.id)} видалено — замовлення перенесено у відкриту закупівлю ${orderNo(openId)}`);
    await rebuildOpen(openId);
    return rows.length;
  }
  hooks.detachDraft = detachDraft;
  hooks.draftAdjust = draftAdjust;
  // Відвантаження без оплати (замовлення з неоплаченої закупівлі пішло в CRM) — адмінам і власнику особисто.
  async function warnUnpaidShipped(c, o) {
    const s = o.supply_id ? await db.get(`SELECT id, status, pay_terms, due_date FROM b2b_orders WHERE id = ?`, [o.supply_id]) : null;
    const st = s?.status || '';
    if (['paid', 'done'].includes(st) || (!o.supply_id && o.paid_at)) return;
    if (s?.pay_terms === 'postpay' && !overdueDays(s)) return; // відстрочка: відвантаження до оплати — норма
    const p = await db.get(`SELECT name FROM b2b_partners WHERE id = ?`, [o.partner_id]);
    await tgAdmins(`⚠️ <b>Відвантаження без оплати</b>: ${orderNo(o.id)} (${h(o.client_name)}, ${uah(o.total)}) «${h(p?.name || '')}» передано в CRM, а `
      + `${!o.supply_id ? 'замовлення без закупівлі не оплачене' : st === 'open' ? `відкрита закупівля ${orderNo(o.supply_id)} ще без рахунку` : `закупівля ${orderNo(o.supply_id)} не оплачена (${ORDER_STATUS[st] || st})`}.\n${link(c, `b2bclients/${o.id}`)}`);
  }
  function senderOf(c, siteSetting) {
    const url = new URL(c.req.url);
    const host = siteSetting || url.host;
    const ip = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for')?.split(',')[0].trim() || '127.0.0.1';
    return phpUrlencode(phpSerialize({
      HTTP_HOST: host, SERVER_NAME: host, REQUEST_URI: '/b2b', HTTP_REFERER: `https://${host}/b2b`,
      REMOTE_ADDR: ip, HTTP_USER_AGENT: 'Ecovent B2B', REQUEST_SCHEME: 'https', HTTPS: 'on',
    }));
  }
  // Оплата для коментаря в LP-CRM: оплачено (коли, скільки, від кого, куди — з Opendatabot) або очікуємо (рахунок, на кого, від кого).
  const dt = (iso) => (iso ? new Date(iso).toLocaleString('uk-UA', { timeZone: 'Europe/Kyiv', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
  const ukDate = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(d || '') ? d.split('-').reverse().join('.') : '');
  const num = (n) => new Intl.NumberFormat('uk-UA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n).replace(/\s/g, ' ');
  // own — коментар до самої закупівлі (самовивіз / на склад): без повтору її номера й платника в кожному рядку.
  async function payText(o, partnerName, { own = false } = {}) {
    if (!o.supply_id) return { paid: !!o.paid_at, text: o.paid_at ? `✅ ОПЛАЧЕНО (без закупівлі, позначено ${dt(o.paid_at)})` : '⏳ БЕЗ ЗАКУПІВЛІ — ОЧІКУЄМО ОПЛАТУ' };
    const s = await db.get(`SELECT * FROM b2b_orders WHERE id = ?`, [o.supply_id]);
    if (!s) return { paid: false, text: '' };
    if (s.status === 'open') return { paid: false, text: `⏳ БЕЗ ЗАКУПІВЛІ (відкрита закупівля ${orderNo(s.id)}, рахунок ще не сформовано) — ОЧІКУЄМО ОПЛАТУ` };
    const ent = String(s.entity || '').split('\n')[0].replace(/^(ФОП|ТОВ|ПП)(?=[А-ЯІЇЄҐ])/u, '$1 ');
    const inv = s.invoice_no ? `рахунок № ${s.invoice_no}${s.invoice_date ? ` від ${ukDate(s.invoice_date)}` : ''} на ${num(s.total)} грн` : `рахунок ще не виставлено (${num(s.total)} грн)`;
    const wb = s.waybill_no ? `ВН № ${s.waybill_no}` : ''; // видаткова накладна — складу, щоб видати товар
    const pays = await db.all(`SELECT amount, date, payer_name, payer_code, account FROM b2b_payments WHERE order_id = ? ORDER BY date`, [s.id]).catch(() => []);
    // Платник у рядку оплати — лише якщо це не та сама юрособа, що в рахунку (own: вона вже є окремим рядком).
    const from = (t) => (own && t.payer_code && ent.includes(t.payer_code) ? '' : ` від ${t.payer_name || '—'}${t.payer_code ? ` (${t.payer_code})` : ''}`);
    const lines = pays.map((t) => `Оплата ${dt(t.date)} — ${num(t.amount)} грн${from(t)}${t.account ? ` на ${t.account}` : ''}`);
    const head = (label) => (own ? `${label} — ` : `${label}: закупівля ${orderNo(s.id)}, `);
    if (['paid', 'done'].includes(s.status)) {
      const how = lines.length ? lines : [`Позначено «Оплачено» вручну${s.paid_by && s.paid_by !== 'Opendatabot' ? ` (${s.paid_by})` : ''}${s.paid_at ? ` ${dt(s.paid_at)}` : ''}`];
      return { paid: true, text: (own ? [`✅ ОПЛАЧЕНО — ${inv}${wb ? ` · ${wb}` : ''}`, `Платник: ${ent}`, ...how]
        : [`✅ ОПЛАЧЕНО: закупівля ${orderNo(s.id)}, ${inv}${wb ? `, ${wb}` : ''}, платник ${ent}`, ...how]).join('\n') };
    }
    const payer = own ? `платник: ${ent}` : `рахунок на ${ent}, від «${partnerName}»`;
    if (s.status === 'partial') {
      return { paid: false, text: [`${head('⏳ ЧАСТКОВО ОПЛАЧЕНО')}${inv} — отримано ${num(s.paid_amount)}, залишок ${num(s.total - s.paid_amount)} грн`, ...(own ? [`Платник: ${ent}`] : []), ...lines].join('\n') };
    }
    if (s.pay_terms === 'postpay') {
      return { paid: false, text: `⏳ ВІДСТРОЧКА ОПЛАТИ${s.due_date ? ` до ${ukDate(s.due_date)}` : ` ${s.pay_days} дн. від рахунку`}${own ? ' — ' : `: закупівля ${orderNo(s.id)}, `}${inv}; ${payer}${overdueDays(s) ? ` — ПРОСТРОЧЕНО ${overdueDays(s)} дн.` : ''}` };
    }
    return { paid: false, text: `${head('⏳ ОЧІКУЄМО ОПЛАТУ')}${inv}; ${payer}` };
  }
  async function crmComment(o, partnerName) {
    const pay = await payText(o, partnerName);
    const comment = [o.urgent ? '🔥 ТЕРМІНОВО' : '', `${orderNo(o.id)} · B2B «${partnerName}»`, o.ttn ? `ТТН партнера: ${o.ttn}` : '', pay.text, o.comment || ''].filter(Boolean).join('\n');
    return { paid: pay.paid, comment };
  }
  // Закупівлю оплачено, а замовлення з неї вже в CRM без позначки оплати — LP-CRM не дає змінити замовлення через API,
  // тож адмінам: номер у CRM і готовий текст коментаря, щоб поставити «Оплачено» вручну.
  hooks.crmPaid = async (supplyId, base = '') => {
    const rows = await db.all(`SELECT o.*, p.name AS partner FROM b2b_orders o JOIN b2b_partners p ON p.id = o.partner_id
      WHERE o.supply_id = ? AND o.kind = 'client' AND o.status = 'crm'`, [supplyId]);
    for (const o of rows) {
      const { comment } = await crmComment(o, o.partner);
      await tgAdmins(`💰 <b>Оплату отримано</b>, а замовлення вже в LP-CRM: <b>${orderNo(o.id)}</b>${o.crm_id ? ` · CRM № <b>${h(o.crm_id)}</b>` : ''} (${h(o.client_name)})\n`
        + `Поставте в CRM вид оплати «Оплачено» і замініть коментар на:\n<pre>${h(comment)}</pre>${base ? `\n${link(base, `b2bclients/${o.id}`)}` : ''}`);
    }
  };
  const tgNew = async (c, p, id, f, it, verb = 'Нове замовлення клієнта') => {
    const lines = it.items.slice(0, 60).map((i) => `${h(i.name)} — ${i.qty} шт — ${uah(i.price)}`).join('\n');
    const text = `${f.urgent ? '🔥 <b>ТЕРМІНОВО</b>\n' : ''}📦 <b>${verb} ${orderNo(id)}</b> від «${h(p.name)}»\n\n<b>Клієнт:</b> ${h(f.client_name)}, ${h(f.client_phone)}${f.ttn ? `\n<b>ТТН:</b> ${h(f.ttn)}` : ''}\n`
      + `${it.supplyId ? `Із закупівлі ${orderNo(it.supplyId)}` : it.draftId ? `Без закупівлі — у чернетку закупівлі ${orderNo(it.draftId)}` : it.paidAlone ? 'Без закупівлі — ✅ оплачено окремо' : `🔴 <b>Без закупівлі</b> — у відкриту закупівлю ${orderNo(it.openId)}`}\n\n<b>Товари:</b>\n${lines}\n\n<b>Разом: ${uah(it.total)}</b>`;
    await tgAdmins(`${text}\n\n${link(c, `b2bclients/${id}`)}`);
  };
  // Закупівлю розписано повністю й усі її замовлення клієнтів уже в LP-CRM з номерами — один підсумок у групу партнера.
  async function supplyInWork(supplyId, base = '') {
    if (!supplyId) return;
    const s = await db.get(`SELECT o.id, o.partner_id, o.status, o.group_done, ${CLOSED_SQL} AS closed FROM b2b_orders o WHERE o.id = ?`, [supplyId]);
    if (!s || !s.closed || s.group_done || s.status === 'open') return;
    const rows = await db.all(`SELECT id, client_name, status, crm_id FROM b2b_orders WHERE supply_id = ? AND kind = 'client' AND status != 'cancelled' ORDER BY id`, [s.id]);
    if (!rows.length || rows.some((r) => r.status !== 'crm' || !r.crm_id)) return;
    const claim = await db.run(`UPDATE b2b_orders SET group_done = 1 WHERE id = ? AND COALESCE(group_done, 0) = 0`, [s.id]);
    if (!claim.changes) return;
    const items = await db.all(`SELECT order_id, name, qty FROM b2b_order_items WHERE order_id IN (SELECT value FROM json_each(?)) ORDER BY id`, [JSON.stringify(rows.map((r) => r.id))]);
    const lines = rows.map((r) => `• CRM № <b>${h(r.crm_id)}</b> · ${h(r.client_name)} — ${items.filter((i) => i.order_id === r.id).map((i) => `${h(i.name)} × ${i.qty}`).join(', ')}`);
    await tgGroup(s.partner_id, `✅ <b>Закупівля ${orderNo(s.id)}: усі замовлення взято в роботу складом</b>\n\n${lines.slice(0, 60).join('\n')}${lines.length > 60 ? `\n…і ще ${lines.length - 60}` : ''}`
      + `${base ? `\n\n${link(base, `porders/${s.id}`)}` : ''}`);
  }
  hooks.supplyInWork = supplyInWork;


  // ================================================================ ПАРТНЕР
  // Закупівлі, з яких можна оформити замовлення клієнта: не скасовані, із залишком (за останні 180 днів).
  app.get('/api/b2b/p/supplies', async (c) => {
    const p = await myPartner(c);
    const since = new Date(Date.now() - 180 * 86400000).toISOString();
    const rows = await db.all(
      `SELECT s.id, s.status, s.created_at, s.total, s.invoice_no, i.product_id, i.name, i.article, i.price, i.qty,
         COALESCE((SELECT SUM(ci.qty - COALESCE(ci.restocked, 0)) FROM b2b_order_items ci JOIN b2b_orders co ON co.id = ci.order_id
           WHERE co.supply_id = s.id AND co.kind = 'client' AND co.status != 'cancelled' AND ci.product_id = i.product_id), 0) AS used
       FROM b2b_orders s JOIN b2b_order_items i ON i.order_id = s.id
       WHERE s.partner_id = ? AND s.kind = 'supply' AND s.status NOT IN ('cancelled', 'open', 'draft', 'confirm') AND COALESCE(s.delivery, 'np') NOT IN ('pickup', 'warehouse') AND s.created_at > ? ORDER BY s.id DESC, i.id`, [p.id, since],
    );
    const map = new Map();
    for (const r of rows) {
      if (!map.has(r.id)) map.set(r.id, { id: r.id, number: orderNo(r.id), status: r.status, status_name: ORDER_STATUS[r.status] || r.status, created_at: r.created_at, total: r.total, invoice_no: r.invoice_no, pay: payState({ kind: 'client', supply_id: r.id, supply_status: r.status }), items: [] });
      (map.get(r.id).rows ||= []).push(r);
    }
    // товар у кількох рядках (різні ціни) — один рядок із загальним залишком
    for (const sp of map.values()) { sp.items = aggLines(sp.rows.map((r) => ({ ...r, rrp: 0 }))).map((r) => ({ product_id: r.product_id, name: r.name, article: r.article, price: r.price, qty: r.qty, left: r.left })); delete sp.rows; }

    return c.json([...map.values()].filter((s) => s.items.some((i) => i.left > 0)));
  });

  app.get('/api/b2b/p/clients', async (c) => {
    const p = await myPartner(c);
    await refreshCrm({ partnerId: p.id });
    const f = listFilter(c, { client: true });
    const st = c.req.query('status');
    if (st && CLIENT_STATUS[st]) { f.where.push('o.status = ?'); f.params.push(st); }
    const cs = String(c.req.query('crm_status') || '');
    if (cs) { f.where.push(`o.status = 'crm' AND o.crm_status = ?`); f.params.push(cs); }
    const rows = await db.all(`${SELECT} WHERE o.partner_id = ? AND o.kind = 'client' ${f.where.map((w) => `AND ${w}`).join(' ')} ORDER BY (o.urgent = 1 AND o.status = 'new') DESC, o.id DESC LIMIT 300`, [p.id, ...f.params]);
    return c.json({ rows: rows.map(publicOrder), statuses: CLIENT_STATUS, crm_statuses: await crmStatuses(p.id) });
  });

  async function myClientOrder(c, p) {
    const o = await orderOf(c.req.param('id'), p.id);
    if (o.kind !== 'client') throw fail(404, 'Замовлення не знайдено.');
    return o;
  }

  // Статус доставки клієнту за ТТН (Нова пошта) — на запит, нічого не зберігає.
  // ?return=1 — ТТН повернення (посилка їде до нас).
  const tracking = async (o, ret = false) => {
    const ttn = ret ? o.return_ttn : o.ttn;
    if (!ttn) throw fail(400, ret ? 'ТТН повернення не вказано.' : 'У замовленні ще немає ТТН.');
    if (!services.marking?.trackTtn) throw fail(400, 'Відстеження Нової пошти недоступне.');
    return { ttn, ...(await services.marking.trackTtn(ttn, ret ? '' : o.client_phone)) };
  };
  app.get('/api/b2b/p/clients/:id/tracking', async (c) => c.json(await tracking(await myClientOrder(c, await myPartner(c)), c.req.query('return') === '1')));
  app.get('/api/b2b/clients/:id/tracking', async (c) => {
    need(c, 'b2b.admin');
    const o = await db.get(`SELECT * FROM b2b_orders WHERE id = ? AND kind = 'client'`, [c.req.param('id')]);
    if (!o) throw fail(404, 'Замовлення не знайдено.');
    return c.json(await tracking(o, c.req.query('return') === '1'));
  });

  app.get('/api/b2b/p/clients/:id', async (c) => {
    const p = await myPartner(c);
    const o = await myClientOrder(c, p);
    if (o.crm_id) await refreshCrm({ partnerId: p.id });
    return c.json({ ...(await orderDetail(await orderOf(o.id, p.id), { partner: true })), missing: await missingDocs(o) });
  });

  // ---------- види документів партнера (налаштування партнера) ----------
  const docTypes = (partnerId) => db.all(`SELECT id, name, required, print FROM b2b_doc_types WHERE partner_id = ? AND active = 1 ORDER BY sort, id`, [partnerId]);
  app.get('/api/b2b/p/doc-types', async (c) => c.json(await docTypes((await myPartner(c)).id)));
  // Список цілком (до 5): нові — додаються, прибрані — ховаються (у старих замовленнях назва лишається).
  app.put('/api/b2b/p/doc-types', async (c) => {
    const p = await myPartner(c);
    need(c, 'b2b.team');
    const list = (await c.req.json()).types;
    if (!Array.isArray(list)) throw fail(400, 'Невірні дані.');
    const rows = list.map((t) => ({ id: parseInt(t.id, 10) || 0, name: String(t.name || '').trim().replace(/\s+/g, ' ').slice(0, 60), required: t.required ? 1 : 0, print: t.print === false ? 0 : 1 }))
      .filter((t) => t.name);
    if (rows.length > 5) throw fail(400, 'Не більше 5 видів документів.');
    if (new Set(rows.map((t) => t.name.toLowerCase())).size !== rows.length) throw fail(400, 'Назви видів документів мають відрізнятися.');
    if (rows.some((t) => /^маркуван/i.test(t.name))) throw fail(400, 'Маркування вже є завжди — додайте інші документи.');
    const cur = await db.all(`SELECT id FROM b2b_doc_types WHERE partner_id = ? AND active = 1`, [p.id]);
    const keep = new Set(rows.filter((t) => t.id && cur.some((x) => x.id === t.id)).map((t) => t.id));
    const st = cur.filter((x) => !keep.has(x.id)).map((x) => [`UPDATE b2b_doc_types SET active = 0 WHERE id = ?`, [x.id]]);
    rows.forEach((t, i) => st.push(keep.has(t.id)
      ? [`UPDATE b2b_doc_types SET name = ?, required = ?, print = ?, sort = ? WHERE id = ? AND partner_id = ?`, [t.name, t.required, t.print, i, t.id, p.id]]
      : [`INSERT INTO b2b_doc_types (partner_id, name, required, print, sort, active) VALUES (?, ?, ?, ?, ?, 1)`, [p.id, t.name, t.required, t.print, i]]));
    if (st.length) await db.batch(st);
    return c.json({ ok: true, types: await docTypes(p.id) });
  });

  // «ТТН створює Ековент»: ПІБ і телефон клієнта — з даних отримувача НП.
  const withNp = (p, b, cur = null) => {
    const np = hooks.npRecipient?.(p, b, cur) || null;
    if (np) Object.assign(b, { client_name: [np.last, np.first, np.middle].filter(Boolean).join(' '), client_phone: np.phone, ttn: cur?.np_doc_ref ? cur.ttn : '' });
    return np;
  };
  app.post('/api/b2b/p/clients', async (c) => {
    const p = await myPartner(c);
    const b = await c.req.json();
    onlyHeadNoSupply(c, b);
    const np = withNp(p, b);
    const f = clientFields(b);
    if (f.ttn) { const dup = await labelDup({ ttn: f.ttn }); if (dup) throw fail(400, await ttnDupMsg(f.ttn, dup, p.id)); }
    const it = await buildItems(p, b);
    if (it.toOpen) { it.openId = await ensureOpen(p); it.supplyRef = it.openId; }
    const now = nowIso();
    const u = c.get('user');
    const r = await db.run(
      `INSERT INTO b2b_orders (partner_id, kind, status, supply_id, client_name, client_phone, ttn, total, comment, urgent, created_by, created_at, updated_at)
       VALUES (?, 'client', 'new', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [p.id, it.supplyId || it.draftId || it.openId, f.client_name, f.client_phone, f.ttn, it.total, f.comment, f.urgent, userName(u), now, now],
    );
    await db.batch([...itemRows(r.lastId, it.items), [`INSERT INTO b2b_order_log (order_id, at, user_name, action) VALUES (?, ?, ?, ?)`,
      [r.lastId, now, userName(u), `оформлено замовлення клієнта на ${uah(it.total)}${it.supplyId ? ` із закупівлі ${orderNo(it.supplyId)}`
        : it.draftId ? ` без закупівлі — у чернетку закупівлі ${orderNo(it.draftId)}` : ` без закупівлі (відкрита закупівля ${orderNo(it.openId)})`}${f.urgent ? ' · 🔥 терміново' : ''}: ${itemsTxt(it.items)}`.slice(0, 2000)]]]);
    if (it.draftId) {
      await draftAdjust(it.draftId, it.items);
      await log(it.draftId, u, `додано замовлення клієнта ${orderNo(r.lastId)} (${f.client_name}): ${itemsTxt(it.items)} — ${uah(it.total)}`);
    }
    if (np) await db.run(`UPDATE b2b_orders SET np_recipient = ? WHERE id = ?`, [JSON.stringify(np), r.lastId]);
    if (it.openId) await rebuildOpen(it.openId);
    await tgNew(c, p, r.lastId, f, it);
    return c.json({ id: r.lastId, number: orderNo(r.lastId), total: it.total });
  });

  // Змінити чи скасувати можна, доки замовлення не передане в CRM.
  app.put('/api/b2b/p/clients/:id', async (c) => {
    const p = await myPartner(c);
    const o = await myClientOrder(c, p);
    if (o.status !== 'new') throw fail(400, 'Замовлення вже передане в роботу — змінити його може лише менеджер.');
    if (o.pending) throw fail(400, 'Менеджер змінив це замовлення — спершу підтвердіть або відхиліть зміни.');
    const b = await c.req.json();
    onlyHeadNoSupply(c, b);
    const np = withNp(p, b, o);
    const f = clientFields(b);
    if (f.ttn && f.ttn !== o.ttn) { const dup = await labelDup({ ttn: f.ttn }, o.id); if (dup) throw fail(400, await ttnDupMsg(f.ttn, dup, p.id)); }
    const cur = await supplyOf(o.supply_id);
    const curDraft = cur?.status === 'draft' ? cur.id : null;
    const it = await paidAloneItems(o, b) || await buildItems(p, b, o.id, { openId: cur?.status === 'open' ? cur.id : null, total: o.total, draftId: curDraft });
    if (it.toOpen) it.openId = await ensureOpen(p);
    const oldItems = await orderItems(o.id);
    await db.batch([
      [`DELETE FROM b2b_order_items WHERE order_id = ?`, [o.id]],
      ...itemRows(o.id, it.items),
      [`UPDATE b2b_orders SET supply_id = ?, client_name = ?, client_phone = ?, ttn = ?, total = ?, comment = ?, urgent = ?, updated_at = ? WHERE id = ?`,
        [it.supplyId || it.draftId || it.openId, f.client_name, f.client_phone, f.ttn, it.total, f.comment, f.urgent, nowIso(), o.id]],
      [`UPDATE b2b_orders SET np_recipient = ? WHERE id = ?`, [np ? JSON.stringify(np) : '', o.id]],
    ]);
    const diff = itemsDiff(oldItems, it.items);
    if (curDraft && curDraft === it.draftId) { if (diff !== 'склад без змін') await log(curDraft, c.get('user'), `змінено замовлення клієнта ${orderNo(o.id)} (${f.client_name}): ${diff}`); }
    else {
      if (curDraft) await log(curDraft, c.get('user'), `замовлення клієнта ${orderNo(o.id)} (${f.client_name}) перенесено звідси — прибрано: ${itemsTxt(oldItems)}`);
      if (it.draftId) await log(it.draftId, c.get('user'), `додано замовлення клієнта ${orderNo(o.id)} (${f.client_name}): ${itemsTxt(it.items)}`);
    }
    await moveDraftItems(curDraft, curDraft || it.draftId ? oldItems : [], it.draftId, it.items);
    if (it.openId) await rebuildOpen(it.openId);
    if (cur?.status === 'open' && cur.id !== it.openId) await rebuildOpen(cur.id);
    await log(o.id, c.get('user'), `змінено замовлення клієнта: ${diff} — разом ${uah(it.total)}${it.draftId ? ` (у чернетці закупівлі ${orderNo(it.draftId)})` : ''}${f.urgent !== (o.urgent ? 1 : 0) ? (f.urgent ? ' · 🔥 позначено «Терміново»' : ' · знято «Терміново»') : ''}`);
    await tgNew(c, p, o.id, f, it, 'Змінено замовлення клієнта');
    return c.json({ ok: true, total: it.total });
  });

  // ---------- «Терміново»: партнер (і наш менеджер) позначає / знімає, доки замовлення не скасоване й не відправлене.
  // Позначили — адмінам у Telegram; уже в LP-CRM — з номером, щоб передати складу (змінити створене замовлення API не дає).
  async function setUrgent(c, o, partnerName, by) {
    const on = (await c.req.json().catch(() => ({}))).urgent ? 1 : 0;
    if (o.status === 'cancelled') throw fail(400, 'Замовлення скасоване.');
    if (o.status === 'crm' && /відправл|отправл|виконан|выполн|отриман|получ|завершен|доставлен|повернут|возврат|відмов|отказ/i.test(o.crm_status || '')) throw fail(400, 'Замовлення вже відправлене — позначка нічого не змінить.');
    if ((o.urgent ? 1 : 0) === on) return { ok: true, urgent: on };
    await db.run(`UPDATE b2b_orders SET urgent = ?, updated_at = ? WHERE id = ?`, [on, nowIso(), o.id]);
    await log(o.id, c.get('user'), on ? '🔥 позначено «Терміново»' : 'знято позначку «Терміново»');
    if (on && by === 'partner') {
      await tgAdmins(`🔥 <b>ТЕРМІНОВО: ${orderNo(o.id)}</b> від «${h(partnerName)}»\n${h(o.client_name)}, ${h(o.client_phone)}`
        + (o.status === 'crm' ? `\nУже в LP-CRM${o.crm_id ? ` № <b>${h(o.crm_id)}</b>` : ''} — повідомте склад.` : '\nЩе не передане в LP-CRM.')
        + `\n\n${link(c, `b2bclients/${o.id}`)}`);
    }
    return { ok: true, urgent: on };
  }
  app.post('/api/b2b/p/clients/:id/urgent', async (c) => {
    const p = await myPartner(c);
    return c.json(await setUrgent(c, await myClientOrder(c, p), p.name, 'partner'));
  });
  app.post('/api/b2b/clients/:id/urgent', async (c) => {
    need(c, 'b2b.admin');
    const o = await orderOf(c.req.param('id'));
    if (o.kind !== 'client') throw fail(404, 'Замовлення не знайдено.');
    return c.json(await setUrgent(c, o, '', 'admin'));
  });

  // ---------- правка замовлення клієнта нашим адміном: усе (клієнт, ТТН, коментар, закупівля-джерело, товари),
  // у будь-якому статусі, крім скасованого; без лімітів партнера. Уже передане в CRM — LP-CRM змінюють вручну.
  app.get('/api/b2b/clients/:id/edit-options', async (c) => {
    need(c, 'b2b.admin');
    const o = await orderOf(c.req.param('id'));
    if (o.kind !== 'client') throw fail(404, 'Замовлення не знайдено.');
    const since = new Date(Date.now() - 365 * 86400000).toISOString();
    const rows = await db.all(
      `SELECT s.id, s.status, i.product_id, i.name, i.article, i.price, i.rrp, i.qty,
         COALESCE((SELECT SUM(ci.qty - COALESCE(ci.restocked, 0)) FROM b2b_order_items ci JOIN b2b_orders co ON co.id = ci.order_id
           WHERE co.supply_id = s.id AND co.kind = 'client' AND co.status != 'cancelled' AND co.id != ? AND ci.product_id = i.product_id), 0) AS used
       FROM b2b_orders s JOIN b2b_order_items i ON i.order_id = s.id
       WHERE s.partner_id = ? AND s.kind = 'supply' AND s.status NOT IN ('cancelled', 'open', 'draft', 'confirm') AND COALESCE(s.delivery, 'np') NOT IN ('pickup', 'warehouse')
         AND (s.created_at > ? OR s.id = ?) ORDER BY s.id DESC, i.id`, [o.id, o.partner_id, since, o.supply_id || 0],
    );
    const map = new Map();
    for (const r of rows) {
      if (!map.has(r.id)) map.set(r.id, { id: r.id, number: orderNo(r.id), status_name: ORDER_STATUS[r.status] || r.status, items: [] });
      map.get(r.id).items.push({ product_id: r.product_id, name: r.name, article: r.article, price: r.price, rrp: r.rrp, left: r.qty - r.used });
    }
    const supplies = [...map.values()].filter((s) => s.id === o.supply_id || s.items.some((i) => i.left > 0));
    return c.json({ supplies, catalog: await hooks.partnerCatalog(o.partner_id) });
  });
  // Перенести замовлення клієнта в іншу закупівлю того ж партнера: лише закупівля-джерело, без зміни товарів, цін і LP-CRM
  // (на відміну від «Змінити», замовлення в CRM не анулюється). У новій закупівлі має вистачати залишку на всі товари.
  app.put('/api/b2b/clients/:id/supply', async (c) => {
    need(c, 'b2b.admin');
    const o = await orderOf(c.req.param('id'));
    if (o.kind !== 'client') throw fail(404, 'Замовлення не знайдено.');
    if (o.status === 'cancelled') throw fail(400, 'Замовлення скасовано.');
    if (o.restock_state === 'done') throw fail(400, 'Товар цього замовлення вже повернуто в закупівлю — спершу скасуйте повернення, потім переносьте.');
    const to = parseInt((await c.req.json().catch(() => ({}))).supply_id, 10) || 0;
    if (!to) throw fail(400, 'Оберіть закупівлю.');
    if (to === o.supply_id) throw fail(400, 'Замовлення вже в цій закупівлі.');
    const cur = await supplyOf(o.supply_id);
    if (cur?.status === 'draft') throw fail(400, 'Замовлення в чернетці закупівлі — оберіть закупівлю через «Змінити».');
    const s = await db.get(`SELECT id, status, partner_id FROM b2b_orders WHERE id = ? AND kind = 'supply'`, [to]);
    if (!s || s.partner_id !== o.partner_id) throw fail(404, 'Закупівлю не знайдено (має бути закупівля цього ж партнера).');
    if (['cancelled', 'open', 'draft', 'confirm'].includes(s.status)) throw fail(400, `У закупівлю ${orderNo(to)} перенести не можна: вона ${ORDER_STATUS[s.status] || s.status}.`);
    const items = await orderItems(o.id);
    const left = new Map((await supplyLeft(to, o.id)).map((r) => [r.product_id, r.left]));
    const need2 = new Map();
    for (const i of items) need2.set(i.product_id, { name: i.name, n: (need2.get(i.product_id)?.n || 0) + i.qty });
    const short = [...need2].filter(([id, x]) => x.n > Math.max(0, left.get(id) ?? 0)).map(([id, x]) => `«${x.name}» — потрібно ${x.n}, залишок ${Math.max(0, left.get(id) ?? 0)}`);
    if (short.length) throw fail(400, `У закупівлі ${orderNo(to)} бракує товару: ${short.join('; ')}. Оберіть іншу закупівлю або змініть замовлення через «Змінити».`);
    // Було оплачене окремо — далі оплата рахується за закупівлею.
    const wasPaid = !o.supply_id && o.paid_at;
    await db.run(`UPDATE b2b_orders SET supply_id = ?${wasPaid ? ", paid_amount = 0, paid_at = '', paid_by = '', paid_note = ''" : ''}, updated_at = ? WHERE id = ?`, [to, nowIso(), o.id]);
    if (wasPaid) await log(o.id, c.get('user'), 'окрему позначку «Оплачено» знято: далі оплата — за закупівлею');
    const from = o.supply_id ? orderNo(o.supply_id) : 'без закупівлі';
    await log(o.id, c.get('user'), `перенесено в закупівлю ${orderNo(to)} (було: ${from}): ${itemsTxt(items)}`);
    if (o.supply_id) await log(o.supply_id, c.get('user'), `замовлення клієнта ${orderNo(o.id)} (${o.client_name || 'клієнт'}) перенесено в закупівлю ${orderNo(to)}: ${itemsTxt(items)}`);
    await log(to, c.get('user'), `сюди перенесено замовлення клієнта ${orderNo(o.id)} (${o.client_name || 'клієнт'}) із ${from}: ${itemsTxt(items)}`);
    if (cur?.status === 'open') await rebuildOpen(cur.id);
    return c.json({ ok: true, supply_id: to, number: orderNo(to) });
  });

  // Знімок «як було» (для підтвердження / відхилення партнером) і опис змін.
  const snapOf = async (o) => ({
    supply_id: o.supply_id, client_name: o.client_name, client_phone: o.client_phone, ttn: o.ttn || '', comment: o.comment || '', total: o.total,
    status: o.status, crm_id: o.crm_id || '', crm_ext: o.crm_ext || '', crm_status: o.crm_status || '', crm_sent_at: o.crm_sent_at || '',
    items: await db.all(`SELECT product_id, name, article, qty, price, rrp FROM b2b_order_items WHERE order_id = ? ORDER BY id`, [o.id]),
  });
  function diffOf(a, b) {
    const ch = [];
    if (a.client_name !== b.client_name) ch.push(`ПІБ: ${a.client_name} → ${b.client_name}`);
    if (a.client_phone !== b.client_phone) ch.push(`телефон: ${a.client_phone} → ${b.client_phone}`);
    if ((a.ttn || '') !== (b.ttn || '')) ch.push(`ТТН: ${a.ttn || '—'} → ${b.ttn || '—'}`);
    if ((a.comment || '') !== (b.comment || '')) ch.push(`коментар: ${b.comment || '—'}`);
    if (a.supply_id !== b.supply_id) ch.push(`закупівля: ${a.supply_id ? orderNo(a.supply_id) : '—'} → ${b.supply_id ? orderNo(b.supply_id) : '—'}`);
    const am = new Map(a.items.map((i) => [i.product_id, i]));
    for (const i of b.items) {
      const x = am.get(i.product_id);
      if (!x) ch.push(`+ ${i.name} × ${i.qty}`);
      else {
        if (x.qty !== i.qty) ch.push(`${i.name}: ${x.qty} → ${i.qty} шт`);
        if (Math.round((x.rrp || 0) * 100) !== Math.round((i.rrp || 0) * 100)) ch.push(`${i.name}: РРЦ ${uah(x.rrp)} → ${uah(i.rrp)}`);
        if (Math.round(x.price * 100) !== Math.round(i.price * 100)) ch.push(`${i.name}: ціна ${uah(x.price)} → ${uah(i.price)}`);
      }
    }
    for (const x of a.items) if (!b.items.some((i) => i.product_id === x.product_id)) ch.push(`− ${x.name} × ${x.qty}`);
    return ch;
  }
  const brief = (x) => `${x.client_name}, ${phoneTxt(x.client_phone)}${x.ttn ? `, ТТН ${x.ttn}` : ''}\n`
    + `${x.items.map((i) => `   ${i.name} × ${i.qty} — ${uah(i.price)}`).join('\n')}\n   ${x.supply_id ? `із закупівлі ${orderNo(x.supply_id)}` : 'без закупівлі'} · разом ${uah(x.total)}`;
  const phoneTxt = (ph) => (String(ph).length === 12 ? `+${ph}` : ph);

  app.put('/api/b2b/clients/:id/edit', async (c) => {
    need(c, 'b2b.admin');
    let o = await orderOf(c.req.param('id'));
    if (o.kind !== 'client') throw fail(404, 'Замовлення не знайдено.');
    if (o.status === 'cancelled') throw fail(400, 'Замовлення скасовано.');
    if (o.restock_state === 'done') throw fail(400, 'Товар цього замовлення вже повернуто в закупівлю — спершу скасуйте повернення, потім змінюйте.');
    const p = await db.get(`SELECT * FROM b2b_partners WHERE id = ?`, [o.partner_id]);
    const b = await c.req.json();
    const f = clientFields(b);
    if (f.ttn) { const dup = await labelDup({ ttn: f.ttn }, o.id); if (dup) throw fail(400, await ttnDupMsg(f.ttn, dup, p.id)); }
    const alone = await paidAloneItems(o, b); // до зміни закупівлі: оплачене окремо в закупівлю не переносимо
    // Товару немає в закупівлі або бракує залишку — додаємо в закупівлю (з рахунком — перевиставлення рахунку).
    const supplyId = parseInt(b.supply_id, 10) || null;
    let supplyNote = null;
    if (supplyId) {
      const left = new Map((await supplyLeft(supplyId, o.id)).map((r) => [r.product_id, r.left]));
      const add = new Map();
      for (const it of Array.isArray(b.items) ? b.items : []) {
        const id = parseInt(it.product_id, 10);
        const n = Math.floor(Number(it.qty)) || 0;
        if (id && n > 0) add.set(id, (add.get(id) || 0) + n);
      }
      for (const [id, n] of [...add]) { const need = n - Math.max(0, left.get(id) ?? 0); if (need > 0) add.set(id, need); else add.delete(id); }
      if (add.size) {
        if (!b.add_to_supply) throw fail(400, `Цих товарів немає в закупівлі ${orderNo(supplyId)} (або бракує залишку) — підтвердіть додавання в закупівлю.`);
        supplyNote = await hooks.supplyAdd(c, supplyId, add);
      }
    }
    const before = o.pending ? JSON.parse(o.pending).before : await snapOf(o);
    const nowItems = await orderItems(o.id); // як є зараз (before — до ще не підтверджених змін)
    const cur = await supplyOf(o.supply_id);
    const curDraft = cur?.status === 'draft' ? cur.id : null;
    const it = alone || await buildItems(p, b, o.id, { openId: cur?.status === 'open' ? cur.id : null, total: o.total, draftId: curDraft }, { skipLimits: true });
    if (it.toOpen) it.openId = await ensureOpen(p);
    const oldItems = curDraft || it.draftId ? await orderItems(o.id) : [];
    const wasCrm = o.status === 'crm';
    const oldCrm = o.crm_id || o.crm_ext || '';
    const now = nowIso();
    await db.batch([
      [`DELETE FROM b2b_order_items WHERE order_id = ?`, [o.id]],
      ...itemRows(o.id, it.items),
      [`UPDATE b2b_orders SET supply_id = ?, client_name = ?, client_phone = ?, ttn = ?, total = ?, comment = ?, updated_at = ? WHERE id = ?`,
        [it.supplyId || it.draftId || it.openId, f.client_name, f.client_phone, f.ttn, it.total, f.comment, now, o.id]],
      // Було в CRM — старе замовлення анульоване: знову «Нове», після підтвердження партнером передається в CRM як нове.
      ...(wasCrm ? [[`UPDATE b2b_orders SET status = 'new', crm_id = '', crm_ext = '', crm_status = '', crm_sent_at = '', crm_old = ? WHERE id = ?`, [oldCrm, o.id]]] : []),
    ]);
    await moveDraftItems(curDraft, oldItems, it.draftId, it.items);
    if (it.openId) await rebuildOpen(it.openId);
    if (cur?.status === 'open' && cur.id !== it.openId) await rebuildOpen(cur.id);
    // Ціни, задані вручну у формі (інакше — з закупівлі/каталогу/чернетки).
    // нова РРЦ без ціни — ціна з тією ж знижкою, що була в замовленні
    const was = new Map(nowItems.map((i) => [i.product_id, i]));
    const want = pricesIn((Array.isArray(b.items) ? b.items : []).map((x) => {
      const w = was.get(parseInt(x.product_id, 10));
      const rrp = moneyIn(x.rrp, 'РРЦ');
      const price = x.price ?? (rrp != null && w?.rrp > 0 ? r2((w.price / w.rrp) * rrp) : undefined);
      return { product_id: x.product_id, price, rrp };
    }));
    if (want.size) await setClientPrices(c, await orderOf(o.id), want, { quiet: true });
    o = await orderOf(o.id);
    const after = await snapOf(o);
    const changes = diffOf(before, after);
    const crmOld = wasCrm ? oldCrm : (o.pending ? JSON.parse(o.pending).crm_old || '' : '');
    const by = userName(c.get('user'));
    await db.run(`UPDATE b2b_orders SET pending = ? WHERE id = ?`,
      [changes.length || crmOld ? JSON.stringify({ before, changes, by, at: now, crm_old: crmOld }) : '', o.id]);
    await log(o.id, c.get('user'), `змінив менеджер: ${changes.join('; ') || 'без змін'} — ${uah(o.total)}${wasCrm ? ` · старе замовлення в CRM № ${oldCrm} анульовано` : ''}${changes.length ? ' · чекає підтвердження партнера' : ''}`.slice(0, 1800));
    if (changes.length || wasCrm) {
      const url = link(c, `pclients/${o.id}`);
      if (wasCrm) {
        const text = `♻️ <b>Замовлення ${orderNo(o.id)} змінив менеджер</b>\n\n`
          + `❌ Старе замовлення в LP-CRM № <b>${h(oldCrm)}</b> анульовано (утилізовано):\n<pre>${h(brief(before))}</pre>\n`
          + `✅ Буде створене нове замовлення з новою інформацією:\n<pre>${h(brief(after))}</pre>\n`
          + 'Підтвердіть зміни в кабінеті — після цього нове замовлення піде в роботу.';
        await tgPartner(o.partner_id, `${text}\n${url}`);
        await tgGroup(o.partner_id, text);
        await tgAdmins(`♻️ ${orderNo(o.id)} змінено: <b>скасуйте в LP-CRM старе замовлення № ${h(oldCrm)}</b>. Після підтвердження партнером передайте нове («Додати в CRM»).\n${link(c, `b2bclients/${o.id}`)}`);
      } else {
        await tgPartner(o.partner_id, `✏️ <b>Замовлення клієнта ${orderNo(o.id)} змінив менеджер</b> (${h(f.client_name)})\n${changes.slice(0, 15).map(h).join('\n')}\n\nПідтвердіть або відхиліть зміни в кабінеті.\n${url}`);
      }
    }
    return c.json({ ok: true, total: o.total, pending: changes.length > 0, crmOld: wasCrm ? oldCrm : '', supply: supplyNote });
  });

  // Партнер: підтвердити зміни менеджера або відхилити (повернути як було).
  async function pendingOrder(c) {
    const p = await myPartner(c);
    const o = await myClientOrder(c, p);
    if (!o.pending) throw fail(400, 'Немає змін, що чекають підтвердження.');
    return { p, o, pend: JSON.parse(o.pending) };
  }
  app.post('/api/b2b/p/clients/:id/confirm', async (c) => {
    const { p, o } = await pendingOrder(c);
    await db.run(`UPDATE b2b_orders SET pending = '', updated_at = ? WHERE id = ?`, [nowIso(), o.id]);
    await log(o.id, c.get('user'), 'партнер підтвердив зміни менеджера');
    await tgAdmins(`✅ «${h(p.name)}» підтвердив зміни в ${orderNo(o.id)} (${h(o.client_name)})${o.status === 'new' ? ' — можна передавати в CRM' : ''}.\n${link(c, `b2bclients/${o.id}`)}`);
    return c.json({ ok: true });
  });
  app.post('/api/b2b/p/clients/:id/reject', async (c) => {
    const { p, o, pend } = await pendingOrder(c);
    const bf = pend.before;
    const s = bf.supply_id ? await db.get(`SELECT id, status FROM b2b_orders WHERE id = ?`, [bf.supply_id]) : null;
    if (bf.supply_id && (!s || s.status === 'cancelled')) throw fail(400, 'Попередньої закупівлі вже немає — повернути як було не вийде. Зверніться до менеджера.');
    if (s && !['open', 'draft'].includes(s.status)) {
      const left = new Map((await supplyLeft(s.id, o.id)).map((r) => [r.product_id, r.left]));
      for (const i of bf.items) if ((left.get(i.product_id) ?? 0) < i.qty) throw fail(400, `У закупівлі ${orderNo(s.id)} уже немає «${i.name}» (${i.qty} шт.) — повернути як було не вийде. Зверніться до менеджера.`);
    }
    const curSupply = o.supply_id;
    const curS = await supplyOf(curSupply);
    const curItems = await orderItems(o.id);
    await db.batch([
      [`DELETE FROM b2b_order_items WHERE order_id = ?`, [o.id]],
      ...itemRows(o.id, bf.items.map((i) => ({ ...i, article: i.article || '' }))),
      [`UPDATE b2b_orders SET supply_id = ?, client_name = ?, client_phone = ?, ttn = ?, comment = ?, total = ?, status = ?, crm_id = ?, crm_ext = ?, crm_status = ?, crm_sent_at = ?,
          crm_old = '', pending = '', updated_at = ? WHERE id = ?`,
        [bf.supply_id, bf.client_name, bf.client_phone, bf.ttn, bf.comment, bf.total, bf.status, bf.crm_id, bf.crm_ext, bf.crm_status, bf.crm_sent_at, nowIso(), o.id]],
    ]);
    await moveDraftItems(curS?.status === 'draft' ? curS.id : null, curItems, s?.status === 'draft' ? s.id : null, bf.items);
    if (s?.status === 'open') await rebuildOpen(s.id);
    if (curSupply && curSupply !== bf.supply_id) await rebuildOpen(curSupply);
    await log(o.id, c.get('user'), 'партнер відхилив зміни менеджера — повернуто як було');
    await tgAdmins(`↩️ «${h(p.name)}» <b>відхилив</b> зміни в ${orderNo(o.id)} (${h(bf.client_name)}) — повернуто як було.${pend.crm_old ? ` Старе замовлення в LP-CRM № ${h(pend.crm_old)} знову чинне — якщо ви його вже скасували, відновіть.` : ''}\n${link(c, `b2bclients/${o.id}`)}`);
    return c.json({ ok: true });
  });

  app.post('/api/b2b/p/clients/:id/cancel', async (c) => {
    const p = await myPartner(c);
    const o = await myClientOrder(c, p);
    if (o.status !== 'new') throw fail(400, 'Замовлення вже передане в роботу — скасувати його може лише менеджер.');
    const s = await supplyOf(o.supply_id);
    const inDraft = s?.status === 'draft';
    // Замовлення в чернетці закупівлі — скасування лише з підтвердженням (його товари приберуться з чернетки).
    if (inDraft && !(await c.req.json().catch(() => ({}))).confirm) {
      throw fail(400, `Підтвердіть скасування: товари замовлення буде прибрано з чернетки закупівлі ${orderNo(s.id)}.`);
    }
    const claim = await db.run(`UPDATE b2b_orders SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'new'`, [nowIso(), o.id]);
    if (!claim.changes) throw fail(409, 'Замовлення вже змінено — оновіть сторінку.');
    if (inDraft) {
      await draftAdjust(s.id, neg(await orderItems(o.id)));
      await log(s.id, c.get('user'), `скасовано замовлення клієнта ${orderNo(o.id)} (${o.client_name}) — прибрано з чернетки: ${itemsTxt(await orderItems(o.id))}`);
    }
    if (o.supply_id) await rebuildOpen(o.supply_id);
    await log(o.id, c.get('user'), `партнер скасував замовлення клієнта${inDraft ? ` (товари прибрано з чернетки ${orderNo(s.id)})` : ''}`);
    await tgAdmins(`❌ <b>Скасовано замовлення клієнта ${orderNo(o.id)}</b> («${h(p.name)}»)\n${link(c, `b2bclients/${o.id}`)}`);
    return c.json({ ok: true });
  });

  // Дані клієнта з маркування Нової пошти (для автозаповнення форми): ПІБ і телефон одержувача, ТТН, адреса.
  // Також перевірка: чи немає вже цього маркування (той самий файл або ТТН) в іншому замовленні (except — поточне).
  app.post('/api/b2b/p/parse-label', async (c) => {
    const p = await myPartner(c);
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    if (!bytes.length || bytes.length > 5 * 1024 * 1024) throw fail(400, 'Файл маркування — до 5 МБ.');
    const info = await labelInfo(bytes);
    const exceptId = parseInt(c.req.query('except'), 10) || 0;
    const dup = await labelDup(info, exceptId);
    // інший партнер: лише факт, без даних чужого клієнта
    const dupOut = dup ? ((await db.get(`SELECT partner_id FROM b2b_orders WHERE id = ?`, [dup.id]))?.partner_id === p.id ? dup : { id: 0, number: 'іншого партнера', client_name: '—' }) : null;
    const np = info.np;
    if (!np) return c.json({ found: false, dup: dupOut, dup_text: dupOut ? dupText(dupOut) : '' });
    return c.json({ found: true, client_name: np.recipient, client_phone: np.phone ? `0${np.phone.slice(3)}` : '', ttn: np.ttn, address: np.address, dup: dupOut, dup_text: dupOut ? dupText(dupOut) : '' });
  });

  // Маркування (етикетка ТТН) — файл від партнера; доки замовлення не передане в CRM.
  app.post('/api/b2b/p/clients/:id/files', async (c) => {
    const p = await myPartner(c);
    const o = await myClientOrder(c, p);
    if (o.status !== 'new') throw fail(400, 'Замовлення вже в роботі — новий файл надішліть менеджеру.');
    if ((await db.get(`SELECT COUNT(*) AS n FROM b2b_files WHERE order_id = ?`, [o.id])).n >= 15) throw fail(400, 'Не більше 15 файлів у замовленні.');
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    if (!bytes.length) throw fail(400, 'Порожній файл.');
    // Документ партнера (чек, накладна для клієнта…): вид — з налаштувань партнера; той самий файл двічі — ні.
    const typeId = parseInt(c.req.query('type'), 10) || 0;
    if (typeId) {
      const t = await db.get(`SELECT * FROM b2b_doc_types WHERE id = ? AND partner_id = ? AND active = 1`, [typeId, p.id]);
      if (!t) throw fail(404, 'Такого виду документа немає — оновіть сторінку.');
      const { hash } = await labelInfo(bytes);
      if (await db.get(`SELECT id FROM b2b_files WHERE order_id = ? AND hash = ?`, [o.id, hash])) throw fail(409, 'Цей файл уже додано до замовлення.');
      const f = await saveFile(c, o, 'doc', bytes, { hash });
      await db.run(`UPDATE b2b_files SET doc_type = ? WHERE id = ?`, [t.id, f.id]);
      await log(o.id, c.get('user'), `документ: ${t.name}`);
      if (t.print) await hooks.afterDoc?.(o, f, t).catch(() => 0);
      return c.json({ id: f.id, warnings: [] });
    }
    const info = await labelInfo(bytes);
    const dup = await labelDup(info, o.id);
    if (dup) throw fail(409, dup.id && (await db.get(`SELECT partner_id FROM b2b_orders WHERE id = ?`, [dup.id]))?.partner_id === p.id ? dupText(dup) : 'Таке маркування вже використане в іншому замовленні.');
    if (await db.get(`SELECT id FROM b2b_files WHERE order_id = ? AND kind = 'label' AND hash = ?`, [o.id, info.hash])) throw fail(409, 'Це маркування вже додано до цього замовлення.');
    const f = await saveFile(c, o, 'label', bytes, { hash: info.hash, ttn: info.ttn });
    const r = await hooks.afterLabel?.(o, f, c.get('user'));
    return c.json({ id: f.id, warnings: r?.warnings || [] });
  });
  app.delete('/api/b2b/p/clients/:id/files/:fid', async (c) => {
    const p = await myPartner(c);
    const o = await myClientOrder(c, p);
    if (o.status !== 'new') throw fail(400, 'Замовлення вже в роботі.');
    const f = await db.get(`SELECT * FROM b2b_files WHERE id = ? AND order_id = ? AND kind IN ('label', 'doc')`, [c.req.param('fid'), o.id]);
    if (!f) throw fail(404, 'Файл не знайдено.');
    await db.batch([[`DELETE FROM b2b_file_parts WHERE file_id = ?`, [f.id]], [`DELETE FROM b2b_files WHERE id = ?`, [f.id]]]);
    await log(o.id, c.get('user'), `видалено файл «${f.name}»`);
    return c.json({ ok: true });
  });

  // ================================================================ АДМІН / ВЛАСНИК
  // Завершене в LP-CRM («Завершено», «Выполнен», «Виконано»): уже не термінове, окрема вкладка «Завершені».
  // LIKE без першої літери: SQLite не знає регістру кирилиці.
  const DONE_SQL = `(o.status = 'crm' AND (o.crm_status LIKE '%аверш%' OR o.crm_status LIKE '%ыполн%' OR o.crm_status LIKE '%иконан%'))`;
  const VIEWS = {
    new: `o.status = 'new'`,
    done: DONE_SQL,
    crm: `o.status = 'crm'`,
    returned: `o.status = 'returned'`,
    nosupply: `(o.supply_id IS NULL OR s.status = 'open') AND o.status != 'cancelled'`,
    cancelled: `o.status = 'cancelled'`,
    urgent: `o.urgent = 1 AND o.status != 'cancelled' AND NOT ${DONE_SQL}`,
    restock: `o.restock_state = 'wait' AND o.status != 'cancelled'`,
  };
  app.get('/api/b2b/clients', async (c) => {
    need(c, 'b2b.admin');
    await refreshCrm();
    const f = listFilter(c, { client: true });
    const where = [`o.kind = 'client'`, ...f.where];
    const params = [...f.params];
    const v = c.req.query('view');
    const pid = parseInt(c.req.query('partner'), 10);
    if (VIEWS[v]) where.push(VIEWS[v]);
    if (pid) { where.push('o.partner_id = ?'); params.push(pid); }
    const cs = String(c.req.query('crm_status') || '');
    if (cs) { where.push(`o.status = 'crm' AND o.crm_status = ?`); params.push(cs); }
    const rows = await db.all(
      `SELECT o.*, s.status AS supply_status, p.name AS partner, (SELECT COUNT(*) FROM b2b_files f WHERE f.order_id = o.id) AS files,
         (SELECT COUNT(*) FROM b2b_files f WHERE f.order_id = o.id AND f.kind = 'label') AS labels
       FROM b2b_orders o LEFT JOIN b2b_orders s ON s.id = o.supply_id JOIN b2b_partners p ON p.id = o.partner_id
       WHERE ${where.join(' AND ')} ORDER BY (o.urgent = 1 AND o.status = 'new') DESC, o.id DESC LIMIT 300`, params,
    );
    const cnt = await db.get(`SELECT SUM(o.status = 'new') AS new, SUM(o.status = 'crm') AS crm, SUM((o.supply_id IS NULL OR s.status = 'open') AND o.status != 'cancelled') AS nosupply,
      SUM(o.status = 'cancelled') AS cancelled, SUM(o.status = 'returned') AS returned, SUM(o.urgent = 1 AND o.status != 'cancelled' AND NOT ${DONE_SQL}) AS urgent, SUM(${DONE_SQL}) AS done,
      SUM(o.restock_state = 'wait' AND o.status != 'cancelled') AS restock FROM b2b_orders o LEFT JOIN b2b_orders s ON s.id = o.supply_id WHERE o.kind = 'client'`);
    return c.json({ rows: rows.map(publicOrder), counts: cnt || {}, crm: (await crmConfig()).on, crm_statuses: await crmStatuses(pid || null) });
  });

  async function clientOrder(c) {
    const o = await orderOf(c.req.param('id'));
    if (o.kind !== 'client') throw fail(404, 'Замовлення не знайдено.');
    return o;
  }

  // «Додати в CRM»: замовлення в LP-CRM (вкладка «Нові» — статус за замовчуванням), відділ B2B, ціни партнера.
  app.post('/api/b2b/clients/:id/crm', async (c) => {
    need(c, 'b2b.admin');
    const o = await clientOrder(c);
    if (o.status !== 'new' || o.crm_id) throw fail(400, o.status === 'crm' || o.crm_id ? `Уже в CRM${o.crm_id ? `: № ${o.crm_id}` : ''}.` : 'Замовлення скасовано.');
    const k = await crmConfig();
    if (!k.on) throw fail(400, 'Передачу в LP-CRM ще не ввімкнено. Коли ключ LP-CRM отримає дозвіл на addNewOrder — увімкніть її в «Налаштуваннях CRM» (вкладка «Замовлення клієнтів»). Поки що створіть замовлення в CRM вручну і впишіть його номер.');
    if (!k.office) throw fail(400, 'Не вказано ID відділу B2B у «Налаштуваннях CRM».');
    if (!k.creds.subdomain || !k.creds.key) throw fail(400, 'Не налаштовано LP-CRM: піддомен і API-ключ у «Налаштуваннях».');
    if (o.pending) throw fail(400, 'Партнер ще не підтвердив зміни в замовленні — передати в CRM можна після підтвердження.');
    const missing = await missingDocs(o);
    if (missing.length) throw fail(400, `Бракує документів: ${missing.join(', ')}. Попросіть партнера додати їх у замовленні (або прив’яжіть номер CRM вручну).`);
    // Захист від подвійного натискання: «бронюємо» відправку.
    const code = newCode();
    const now = nowIso();
    const stale = new Date(Date.now() - SENDING_TTL_MS).toISOString();
    const claim = await db.run(
      `UPDATE b2b_orders SET crm_ext = ?, crm_sent_at = ? WHERE id = ? AND status = 'new' AND crm_id = '' AND (crm_sent_at = '' OR crm_sent_at IS NULL OR crm_sent_at < ?)`,
      [code, `sending:${now}`, o.id, `sending:${stale}`],
    );
    if (!claim.changes) throw fail(409, 'Замовлення вже надсилається в CRM — оновіть сторінку за хвилину.');
    const [items, p] = await Promise.all([
      db.all(`SELECT product_id, qty, price FROM b2b_order_items WHERE order_id = ? ORDER BY id`, [o.id]),
      db.get(`SELECT name FROM b2b_partners WHERE id = ?`, [o.partner_id]),
    ]);
    const { paid, comment } = await crmComment(o, p?.name || '');
    const address = /НП:\s*([^\n]+)/.exec(o.comment || '')?.[1]?.trim() || '';
    let res;
    try {
      res = await addNewOrder(fetchFn, k.addCreds, {
        code, office: k.office, bayer_name: o.client_name, phone: o.client_phone, comment,
        delivery: k.delivery, payment: paid ? k.paymentPaid : k.payment, notification: k.notification,
        // ТТН — у поле адреси доставки (окремого поля ТТН addNewOrder не має): менеджер переносить її в поле ТТН;
        // без ТТН — відділення з маркування.
        delivery_adress: o.ttn || address,
        ...(k.ttnField && o.ttn ? { [k.ttnField]: o.ttn } : {}),
        // Сайт-джерело: LP-CRM бере його з sender (serialize($_SERVER) у прикладі) — без нього «Не указан сайт-лендинг».
        sender: senderOf(c, k.site),
        site: k.site || new URL(c.req.url).host,
        products: items.map((i) => ({ product_id: i.product_id, price: i.price, count: i.qty })),
      });
    } catch (e) {
      await db.run(`UPDATE b2b_orders SET crm_sent_at = '' WHERE id = ?`, [o.id]);
      if (e.pending) throw e;
      throw fail(502, e.message);
    }
    if (!res.ok) {
      await db.run(`UPDATE b2b_orders SET crm_sent_at = '' WHERE id = ?`, [o.id]);
      await log(o.id, c.get('user'), `LP-CRM не прийняла замовлення: ${res.error.slice(0, 200)}`);
      throw fail(400, `LP-CRM не прийняла замовлення: ${res.error}`);
    }
    // LP-CRM повертає наш код; номер замовлення (id) і статус дізнаємося одразу запитом getOrdersByID за кодом.
    await db.run(`UPDATE b2b_orders SET status = 'crm', crm_id = '', crm_sent_at = ?, crm_status = 'Передано', crm_checked_at = '', updated_at = ? WHERE id = ?`,
      [nowIso(), nowIso(), o.id]);
    await refreshCrm({ ids: [o.id] });
    const crmId = (await db.get(`SELECT crm_id FROM b2b_orders WHERE id = ?`, [o.id]))?.crm_id || '';
    await log(o.id, c.get('user'), `додано в LP-CRM${crmId ? `: № ${crmId}` : ` (код ${code}; номер з’явиться після оновлення статусу)`}`);
    await tgPartner(o.partner_id, `🚚 Замовлення ${orderNo(o.id)} (${h(o.client_name)}) передано в роботу${crmId ? `, № у CRM ${crmId}` : ''}.\n${link(c, `pclients/${o.id}`)}`);
    await warnUnpaidShipped(c, o);
    await supplyInWork(o.supply_id, c).catch(() => 0);
    return c.json({ ok: true, crm_id: crmId, code });
  });

  // Закупівля «на склад партнера» → одне замовлення в LP-CRM (вкладка «Нові»): отримувач — склад партнера, ціни партнера.
  // Закупівля «самовивіз» (після рахунку) → теж одне замовлення: склад готує товар, партнер приїде забрати.
  app.post('/api/b2b/orders/:id/crm', async (c) => {
    need(c, 'b2b.admin');
    const s = await orderOf(c.req.param('id'));
    const pickup = s.kind === 'supply' && s.delivery === 'pickup';
    if (s.kind !== 'supply' || !(s.delivery === 'warehouse' || pickup)) throw fail(400, 'У LP-CRM одним замовленням передається лише закупівля «на склад партнера» або «самовивіз».');
    if (pickup && !s.invoice_no) throw fail(400, 'Спершу внесіть номер рахунку — після рахунку закупівлю можна передати на склад.');
    if (s.crm_id || s.crm_ext) throw fail(400, `Уже в LP-CRM${s.crm_id ? `: № ${s.crm_id}` : ''}.`);
    if (s.status === 'confirm') throw fail(400, 'Партнер ще не підтвердив закупівлю.');
    if (['cancelled', 'draft', 'open'].includes(s.status)) throw fail(400, 'Закупівлю скасовано або вона ще не оформлена.');
    const k = await crmConfig();
    if (!k.on) throw fail(400, 'Передачу в LP-CRM ще не ввімкнено («Замовлення клієнтів» → «Налаштування CRM»).');
    if (!k.office) throw fail(400, 'Не вказано ID відділу B2B у «Налаштуваннях CRM».');
    if (!k.creds.subdomain || !k.creds.key) throw fail(400, 'Не налаштовано LP-CRM: піддомен і API-ключ у «Налаштуваннях».');
    const pp = await db.get(`SELECT name, phone, wh_phone FROM b2b_partners WHERE id = ?`, [s.partner_id]);
    let ship = orders.parseShipTo(s.ship_to);
    if (pickup) {
      // Отримувач — партнер (юрособа рахунку), телефон — з картки партнера, юрособи або складу.
      const ent = s.entity_id ? await db.get(`SELECT name, phone FROM b2b_entities WHERE id = ?`, [s.entity_id]) : null;
      const phone = [pp?.phone, ent?.phone, pp?.wh_phone].map((x) => String(x || '').replace(/\D/g, '')).find((x) => x.length >= 9) || '';
      // Хто забирає (вніс партнер) — отримувач у LP-CRM; ще не вказано — партнер і його телефон.
      const who = orders.parsePickup(s.pickup_by);
      if (!phone && !who) throw fail(400, 'Немає телефону партнера й не вказано, хто забирає — попросіть партнера вказати це в закупівлі (або впишіть телефон у картці партнера).');
      ship = who ? { name: who.name, phone: who.phone, address: 'Самовивіз зі складу' }
        : { name: `${pp?.name || ''}${ent?.name ? ` (${ent.name})` : ''}`.trim(), phone, address: 'Самовивіз зі складу' };
    }
    if (!ship?.name || !ship?.address) throw fail(400, 'Не вказано склад партнера (отримувач і адреса) — змініть спосіб отримання в закупівлі.');
    const code = newCode();
    const now = nowIso();
    const stale = new Date(Date.now() - SENDING_TTL_MS).toISOString();
    const claim = await db.run(
      `UPDATE b2b_orders SET crm_ext = ?, crm_sent_at = ? WHERE id = ? AND crm_id = '' AND COALESCE(crm_ext, '') = '' AND (crm_sent_at = '' OR crm_sent_at IS NULL OR crm_sent_at < ?)`,
      [code, `sending:${now}`, s.id, `sending:${stale}`],
    );
    if (!claim.changes) throw fail(409, 'Закупівля вже надсилається в CRM — оновіть сторінку за хвилину.');
    const [items, p] = await Promise.all([
      db.all(`SELECT product_id, qty, price FROM b2b_order_items WHERE order_id = ? ORDER BY id`, [s.id]),
      db.get(`SELECT name FROM b2b_partners WHERE id = ?`, [s.partner_id]),
    ]);
    // Коментар для складу: що це, хто забирає, оплата (рахунок, ВН, платник) — без повторів.
    const pay = await payText({ supply_id: s.id }, p?.name || '', { own: true });
    const comment = [pickup ? `${orderNo(s.id)} · САМОВИВІЗ · партнер «${p?.name || ''}»\n`
      + `Забирає: ${orders.parsePickup(s.pickup_by) ? orders.pickupTxt(orders.parsePickup(s.pickup_by)) : 'ще не вказано — уточніть у партнера'}` : `${orderNo(s.id)} · B2B на склад партнера «${p?.name || ''}»`,
      pay.text, s.comment ? `Коментар партнера: ${s.comment}` : ''].filter(Boolean).join('\n');
    const undo = () => db.run(`UPDATE b2b_orders SET crm_ext = '', crm_sent_at = '' WHERE id = ?`, [s.id]);
    let res;
    try {
      res = await addNewOrder(fetchFn, k.addCreds, {
        code, office: k.office, bayer_name: ship.name, phone: ship.phone.replace(/\D/g, ''), comment,
        delivery: pickup ? k.pickupDelivery : k.delivery, payment: pay.paid ? k.paymentPaid : k.payment, notification: k.notification,
        delivery_adress: ship.address, sender: senderOf(c, k.site), site: k.site || new URL(c.req.url).host,
        products: items.map((i) => ({ product_id: i.product_id, price: i.price, count: i.qty })),
      });
    } catch (e) {
      await undo();
      if (e.pending) throw e;
      throw fail(502, e.message);
    }
    if (!res.ok) {
      await undo();
      await log(s.id, c.get('user'), `LP-CRM не прийняла закупівлю: ${res.error.slice(0, 200)}`);
      throw fail(400, `LP-CRM не прийняла замовлення: ${res.error}`);
    }
    let crmId = res.crmId || '';
    if (!crmId) {
      const found = await getOrdersBatch(fetchFn, k.creds, [code]).catch(() => []);
      crmId = String(found.find((x) => String(x.order_id) === code)?.id || '');
    }
    await db.run(`UPDATE b2b_orders SET crm_id = ?, crm_sent_at = ?, crm_status = 'Передано', updated_at = ? WHERE id = ?`, [crmId, nowIso(), nowIso(), s.id]);
    if (pickup) {
      await log(s.id, c.get('user'), `передано в LP-CRM — склад готує самовивіз${crmId ? `: № ${crmId}` : ` (код ${code})`}${pay.paid ? '' : ' · ще не оплачено'}`);
      await tgPartner(s.partner_id, `📦 Закупівлю ${orderNo(s.id)} передано на склад — готуємо до самовивозу${crmId ? ` (№ ${crmId})` : ''}. Склад збирає товар — перед приїздом узгодьте час із менеджером.\n${link(c, `porders/${s.id}`)}`);
    } else {
      await log(s.id, c.get('user'), `передано в LP-CRM на відправку на склад партнера${crmId ? `: № ${crmId}` : ` (код ${code})`}`);
      await tgPartner(s.partner_id, `🚚 Закупівлю ${orderNo(s.id)} передано на відправку на ваш склад${crmId ? ` (№ ${crmId})` : ''}: ${h(ship.name)}, ${h(ship.address)}.\n${link(c, `porders/${s.id}`)}`);
    }
    return c.json({ ok: true, crm_id: crmId, code, paid: pay.paid });
  });

  // Закупівля «на склад партнера» / «самовивіз»: прив'язати замовлення, уже створене в LP-CRM вручну (замість «Додати в LP-CRM»).
  // Номер (до 10 цифр) або код (11+ цифр); порожньо — відв'язати. Те саме замовлення CRM не може бути у двох закупівлях.
  app.put('/api/b2b/orders/:id/crm-link', async (c) => {
    need(c, 'b2b.admin');
    const s = await orderOf(c.req.param('id'));
    if (s.kind !== 'supply' || !['warehouse', 'pickup'].includes(s.delivery)) throw fail(400, 'Прив’язати замовлення LP-CRM можна лише до закупівлі «на склад партнера» або «самовивіз».');
    if (['cancelled', 'draft', 'open', 'confirm'].includes(s.status)) throw fail(400, 'Закупівлю скасовано, ще не оформлено або не підтверджено партнером.');
    if (String(s.crm_sent_at || '').startsWith('sending:')) throw fail(409, 'Закупівля саме надсилається в LP-CRM — оновіть сторінку за хвилину.');
    const val = String((await c.req.json().catch(() => ({}))).crm_id ?? '').replace(/\s/g, '');
    const isCode = CODE_RE.test(val);
    if (val && !isCode && !ID_RE.test(val)) throw fail(400, 'Номер замовлення LP-CRM — лише цифри.');
    if (val) {
      const dup = await db.get(`SELECT id FROM b2b_orders WHERE id != ? AND (crm_id = ? OR crm_ext = ?)`, [s.id, val, val]);
      if (dup) throw fail(400, `Це замовлення LP-CRM уже прив’язане до ${orderNo(dup.id)}.`);
    }
    const was = s.crm_id || s.crm_ext;
    await db.run(`UPDATE b2b_orders SET crm_id = ?, crm_ext = ?, crm_sent_at = ?, crm_status = ?, crm_checked_at = '', updated_at = ? WHERE id = ?`,
      [isCode ? '' : val, isCode ? val : '', val ? nowIso() : '', val ? 'Передано' : '', nowIso(), s.id]);
    await log(s.id, c.get('user'), val ? `${was && was !== val ? `замінено замовлення LP-CRM (було ${was}) на` : 'прив\'язано замовлення LP-CRM'} ${isCode ? `код ${val}` : `№ ${val}`}` : `відв’язано замовлення LP-CRM${was ? ` ${was}` : ''}`);
    if (val && !was) {
      await tgPartner(s.partner_id, s.delivery === 'pickup'
        ? `📦 Закупівлю ${orderNo(s.id)} передано на склад — готуємо до самовивозу${isCode ? '' : ` (№ ${val})`}. Перед приїздом узгодьте час із менеджером.\n${link(c, `porders/${s.id}`)}`
        : `🚚 Закупівлю ${orderNo(s.id)} передано на відправку на ваш склад${isCode ? '' : ` (№ ${val})`}.\n${link(c, `porders/${s.id}`)}`);
    }
    return c.json({ ok: true });
  });

  // Ручне прив'язування номера замовлення з LP-CRM (якщо створили в CRM самі або номер не повернувся).
  app.put('/api/b2b/clients/:id', async (c) => {
    need(c, 'b2b.admin');
    const o = await clientOrder(c);
    if (o.status === 'cancelled') throw fail(400, 'Замовлення скасовано.');
    const b = await c.req.json();
    // Вписати можна номер замовлення (до 10 цифр) або його код (ідентифікатор, 11+ цифр).
    const val = String(b.crm_id ?? '').replace(/\s/g, '');
    const isCode = CODE_RE.test(val);
    if (val && !isCode && !ID_RE.test(val)) throw fail(400, 'Номер замовлення LP-CRM — лише цифри.');
    if (val && o.pending) throw fail(400, 'Партнер ще не підтвердив зміни в замовленні — прив’язати номер CRM можна після підтвердження.');
    const crmId = isCode ? '' : val;
    const crmExt = isCode ? val : '';
    const status = val ? 'crm' : 'new';
    await db.run(`UPDATE b2b_orders SET crm_id = ?, crm_ext = ?, crm_sent_at = CASE WHEN ? = '' THEN '' ELSE crm_sent_at END, status = ?, crm_status = '', crm_checked_at = '', updated_at = ? WHERE id = ?`,
      [crmId, crmExt, val, status, nowIso(), o.id]);
    const was = o.crm_id || o.crm_ext;
    await log(o.id, c.get('user'), val ? `${was && was !== val ? `замінено замовлення LP-CRM (було ${was}) на` : 'прив\'язано замовлення LP-CRM'} ${isCode ? `код ${val}` : `№ ${val}`}` : 'відв’язано номер LP-CRM');
    if (val && val !== o.crm_id && val !== o.crm_ext) {
      await refreshCrm({ ids: [o.id] });
      const num = (await db.get(`SELECT crm_id FROM b2b_orders WHERE id = ?`, [o.id]))?.crm_id || '';
      if (!isCode && num) await hooks.crmLinked?.(o.id, num).catch(() => 0);
      if (o.status === 'new') await warnUnpaidShipped(c, o);
      const relinked = Boolean(o.crm_id || o.crm_ext); // уже був номер — менеджер прив'язав інше замовлення CRM
      await tgPartner(o.partner_id, relinked
        ? `🔁 Замовлення ${orderNo(o.id)} (${h(o.client_name)}): номер у CRM змінено${num ? ` на ${num}` : ''}.\n${link(c, `pclients/${o.id}`)}`
        : `🚚 Замовлення ${orderNo(o.id)} (${h(o.client_name)}) передано в роботу${num ? `, № у CRM ${num}` : ''}.\n${link(c, `pclients/${o.id}`)}`);
      await supplyInWork(o.supply_id, c).catch(() => 0);
    }
    return c.json({ ok: true });
  });

  app.post('/api/b2b/clients/:id/refresh', async (c) => {
    need(c, 'b2b.admin');
    const o = await clientOrder(c);
    if (!o.crm_id && !o.crm_ext) throw fail(400, 'Замовлення ще не прив’язане до LP-CRM.');
    await refreshCrm({ ids: [o.id] });
    return c.json({ ok: true });
  });

  // «Без закупівлі»: адмін позначає оплату вручну (рахунок і накладну — у загальному блоці рахунку й файлах).
  // Замовлення у відкритій закупівлі (рахунку ще немає) при цьому виходить з неї — щоб партнер не отримав рахунок на
  // вже оплачений товар. Зняли позначку — повертається у відкриту закупівлю (крім замовлень із власним рахунком / накладною).
  app.post('/api/b2b/clients/:id/paid', async (c) => {
    need(c, 'b2b.admin');
    const o = await clientOrder(c);
    const cur = await supplyOf(o.supply_id);
    if (cur && cur.status !== 'open') throw fail(400, `Оплата — за закупівлею ${orderNo(cur.id)}: позначте «Оплачено» в ній.`);
    const { paid, note: rawNote } = await c.req.json();
    const note = String(rawNote ?? '').trim().slice(0, 500);
    if (paid && note.length < 3) throw fail(400, 'Вкажіть коментар: чому оплату підтверджено вручну.');
    const u = c.get('user');
    const now = nowIso();
    if (paid && o.status === 'cancelled') throw fail(400, 'Замовлення скасовано.');
    let openId = null;
    if (paid) {
      // Умова в запиті: якщо партнер саме зараз сформував закупівлю, рахунок уже буде за нею — не виймаємо.
      const r = await db.run(`UPDATE b2b_orders SET supply_id = NULL, paid_amount = total, paid_at = ?, paid_by = ?, paid_note = ?, updated_at = ? WHERE id = ?
        AND (supply_id IS NULL OR supply_id IN (SELECT id FROM b2b_orders WHERE status = 'open'))`, [now, userName(u), note, now, o.id]);
      if (!r.changes) throw fail(409, 'Партнер щойно сформував закупівлю з цим замовленням — оновіть сторінку й позначте оплату в закупівлі.');
      if (cur) {
        await log(cur.id, u, `замовлення клієнта ${orderNo(o.id)} (${o.client_name}) оплачено окремо — прибрано звідси: ${itemsTxt(await orderItems(o.id))}`);
        await rebuildOpen(cur.id);
      }
    } else {
      if (!o.supply_id && o.paid_at && o.status !== 'cancelled' && !o.invoice_no && !o.waybill_no) openId = await ensureOpen({ id: o.partner_id });
      await db.run(`UPDATE b2b_orders SET supply_id = COALESCE(?, supply_id), paid_amount = 0, paid_at = '', paid_by = '', paid_note = '', updated_at = ? WHERE id = ?`, [openId, now, o.id]);
      if (openId) await rebuildOpen(openId);
    }
    await log(o.id, u, paid ? `позначено «Оплачено» вручну: ${note}${cur ? ` (вийнято з відкритої закупівлі ${orderNo(cur.id)})` : ''}` : `знято позначку «Оплачено»${openId ? ` — повернуто у відкриту закупівлю ${orderNo(openId)}` : ''}`);
    if (paid) await tgPartner(o.partner_id, `✅ <b>Оплату підтверджено</b>: замовлення ${orderNo(o.id)} (${h(o.client_name)}) — ${uah(o.total)}\n💬 ${h(note)}`); // лише особисто
    return c.json({ ok: true });
  });

  app.post('/api/b2b/clients/:id/cancel', async (c) => {
    need(c, 'b2b.admin');
    const o = await clientOrder(c);
    if (o.status === 'cancelled') throw fail(400, 'Уже скасовано.');
    const note = String((await c.req.json().catch(() => ({}))).note ?? '').trim().slice(0, 500); // коментар для партнера (необов'язково)
    const s = await supplyOf(o.supply_id);
    await db.run(`UPDATE b2b_orders SET status = 'cancelled', cancel_note = ?, updated_at = ? WHERE id = ?`, [note, nowIso(), o.id]);
    if (s?.status === 'draft') {
      await draftAdjust(s.id, neg(await orderItems(o.id)));
      await log(s.id, c.get('user'), `скасовано замовлення клієнта ${orderNo(o.id)} (${o.client_name}) — прибрано з чернетки: ${itemsTxt(await orderItems(o.id))}`);
    }
    if (o.supply_id) await rebuildOpen(o.supply_id);
    await log(o.id, c.get('user'), `менеджер скасував замовлення клієнта${s?.status === 'draft' ? ` (товари прибрано з чернетки ${orderNo(s.id)})` : ''}${note ? `: ${note}` : ''}`);
    await tgPartner(o.partner_id, `❌ Замовлення ${orderNo(o.id)} (${h(o.client_name)}) скасовано менеджером.${note ? `\n💬 ${h(note)}` : ''}`);
    return c.json({ ok: true, inCrm: !!o.crm_id });
  });

  return { refreshCrm };
}

