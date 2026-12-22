// Маркетплейси → «Покупці»: переписка й відгуки з кабінету Розетки в одному місці, з порадами ШІ.
//
// Розділи (kind) — як у кабінеті Розетки:
//   order    — Переписка з клієнтами → по замовленнях (чат замовлення);
//   item     — Переписка з клієнтами → по товарах (приватні питання, бачить лише покупець);
//   review   — Відгуки → відгуки про товари (публічна відповідь);
//   question — Відгуки → питання про товари (публічна відповідь на сторінці товару);
//   shop     — Відгуки → відгуки про магазин;
//   support  — Переписка з ROZETKA (звернення магазину до підтримки Розетки).
//
// Фонова задача market-inbox кожні 3 хв забирає нове: чати — щоразу, решту — раз на 10 хв. Лише списки (search) —
// у кабінеті Розетки нічого не позначається прочитаним. Telegram-сповіщення про нові повідомлення — як і раніше (market-msgs).
//
// Поради ШІ — ЛИШЕ ЗА ЗАПИТОМ менеджера: кнопка «✦ Чернетка від ШІ» у зверненні (або для кількох у списку) ставить запит
// (ai_ask). Claude через конектор (MCP, ключ з правом змін) бере лише запитані (GET /api/mp/inbox/ai/queue) і записує
// чернетку (POST /api/mp/inbox/ai/draft) — вона з'являється в окремому блоці «Чернетка ШІ»: менеджер підтверджує й надсилає або змінює. Надсилає відповідь у Розетку лише менеджер
// (POST /api/mp/inbox/send) — цей маршрут для конектора заблоковано (mcp: WRITE_BLOCKED). Правки менеджера (sent_ai = 2)
// повертаються ШІ як приклади в черзі.
import { fail, need } from '../../core/common.js';
import { shopAllowed } from '../../core/auth.js';
import { rzChats, rzComments, rzCommentChildren, rzReplyComment, rzMarketReviews, rzMarketReplies, rzReplyMarketReview,
  rzTickets, rzTicketReply, rzChatReply } from '../../integrations/rozetka.js';

export const INBOX_KINDS = ['order', 'item', 'review', 'question', 'shop', 'support'];
const INBOX_DAYS = 30; // перше завантаження і вікно для відгуків / питань — 30 днів
const CHAT_PAGES = 3;
const SLOW_MS = 10 * 60e3; // відгуки, питання, відгуки про магазин, переписка з ROZETKA — раз на 10 хв
const REPLY_CHECKS = 4; // скільки відгуків про магазин перевірити на відповідь за запуск
const KEEP_DAYS = 180;
const MAX_MSGS = 30;
const AI_DEFAULT = {
  on: true,
  every: 10, // хв — як часто ШІ перевіряє запити менеджерів (у робочий час); лише для підказки на сторінці
  tone: 'На «ви», привітно, коротко й по суті. Звертатися на ім\'я, якщо воно є.',
  sign: '',
  rules: '',
  human: 'знижки, опт, повернення, обмін, пошкодження, скарги, погрози, вимоги дати телефон',
};
const VOTE_MARK = { like: 5, middle: 3, dislike: 1 };
const VOTE_UA = { excellent: 'відмінно', good: 'добре', middle: 'нормально', bad: 'погано', worst: 'дуже погано' };
const AREA_UA = { convenience: 'Ціна й наявність', manager: 'Обслуговування', delivery: 'Доставка', payment: 'Оплата' };

// Розетка не пропускає у відповідях сторонні посилання, e-mail, нікнейми й телефони (номер ТТН — можна).
export const INBOX_FORBIDDEN = /(https?:\/\/|www\.|t\.me\/|viber:|[\w.+-]+@[\w-]+\.[a-z]{2,}|@[a-z0-9_]{3,}|\b[a-z0-9-]+\.(com|ua|net|org|me|shop|store|info)\b|(?<!\d)(\+?38[\s-]?)?\(?0\d{2}\)?[\s-]?\d{3}[\s-]?\d{2}[\s-]?\d{2}(?!\d))/i;
// Посилання на саму Розетку (товари на rozetka.com.ua і піддоменах) — можна: перед перевіркою їх прибираємо.
const RZ_LINK = /(?<![\w@./-])(?:https?:\/\/)?(?:[a-z0-9-]+\.)*rozetka\.com\.ua(?![\w-]|\.\w)(?:[/?#]\S*)?/gi;
export const inboxForbidden = (text) => INBOX_FORBIDDEN.test(String(text || '').replace(RZ_LINK, ' '));
const str = (v, n = 4000) => String(v ?? '').trim().slice(0, n);
// текст відгуку / питання з Розетки приходить з HTML (<br />, &quot;) — у звичайний текст
const plain = (v) => String(v ?? '').replace(/<br\s*\/?>\s*\n?/gi, '\n').replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'")
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\n{3,}/g, '\n\n').trim();
const at19 = (v) => String(v || '').slice(0, 19).replace('T', ' ');
const maxAt = (list) => list.reduce((a, x) => (x > a ? x : a), '');
const hash = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; return h.toString(36); };
const parse = (v, d) => { try { return JSON.parse(v); } catch { return d; } };

export function mountMarketInbox(app, { done = () => {}, db, fetchFn, services, onCron, onCleanup, shopsOf, accOf, rzCall, rzAct, kyivDT, shared }) {
  const now = () => (shared.clock ? shared.clock() : Date.now());
  const kyivNow = (ms = now()) => kyivDT(new Date(ms));
  const getSetting = async (key, def) => parse((await db.get(`SELECT value FROM settings WHERE key = ?`, [key]))?.value || 'null', null) ?? def;
  const putSetting = (key, v) => db.run(`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [key, JSON.stringify(v)]);
  const aiSettings = async () => ({ ...AI_DEFAULT, ...(await getSetting('mp_inbox_ai', {})) });

  // ---------- з відповідей Розетки — у рядки ----------
  const finish = (r) => {
    r.msgs = r.msgs.filter((m) => m.text || m.at).slice(-MAX_MSGS);
    r.buyer_at = maxAt(r.msgs.filter((m) => m.who !== 'shop').map((m) => m.at));
    r.shop_at = maxAt(r.msgs.filter((m) => m.who === 'shop').map((m) => m.at));
    if (!r.last_text) r.last_text = [...r.msgs].reverse().find((m) => m.who !== 'shop')?.text || '';
    r.last_text = str(r.last_text, 600);
    r.state = r.done || (r.shop_at && r.shop_at >= r.buyer_at) ? 'done' : 'wait';
    r.sig = hash(JSON.stringify([r.msgs, r.rz_status, r.mark, r.item_name, r.subject, r.state]));
    return r;
  };
  const chatRow = (type, ch) => finish({
    kind: type === 'orders' ? 'order' : 'item', id: String(ch.id), order_id: str(ch.order_id || '', 40), item_id: str(ch.item_id || ch.item?.id || '', 40),
    item_name: str(ch.item?.name_ua || ch.item?.name || ch.item?.title || '', 300), author: str(ch.user_fio || ch.user?.contact_fio || ch.user?.login || '', 120),
    user_id: str(ch.user_id || ch.user?.id || '', 40), subject: str(ch.subject, 300), mark: 0, extra: {}, rz_status: '', created_at: at19(ch.created),
    msgs: (Array.isArray(ch.messages) ? ch.messages : []).map((m) => ({
      who: Number(m.sender) === 2 ? 'shop' : 'buyer', text: str(`${m.body || ''}${Array.isArray(m.files) && m.files.length ? ' [файл]' : ''}`, 2000), at: at19(m.created),
    })),
  });
  const recordOf = (c) => (typeof c.record === 'string' ? parse(c.record, {}) : c.record) || {};
  const commentRow = (kind, c) => {
    const rec = recordOf(c);
    const head = [plain(c.text), c.dignity && `Переваги: ${plain(c.dignity)}`, c.shortcomings && `Недоліки: ${plain(c.shortcomings)}`].filter(Boolean).join('\n');
    const kids = (Array.isArray(c.children) ? c.children : []).map((k) => ({
      who: Number(k.is_market) === 1 || (k.is_market === undefined && Number(k.seller_id) > 0) ? 'shop' : 'buyer',
      text: str(plain(k.text), 2000), at: at19(k.created), by: str(k.name, 80),
    })).sort((a, b) => (a.at < b.at ? -1 : 1));
    return finish({
      kind, id: String(c.id), order_id: str(c.orders_id || '', 40), item_id: str(rec.id || c.item?.id || '', 40), item_name: str(rec.title || c.item?.name_ua || c.item?.name || '', 300),
      author: str(c.name, 120), user_id: '', subject: '', mark: Math.max(0, Math.min(5, Number(c.mark) || 0)), rz_status: str(c.status, 40), created_at: at19(c.created),
      extra: { pros: str(plain(c.dignity), 1000), cons: str(plain(c.shortcomings), 1000), buyer: Number(c.from_buyer) ? 1 : 0, kids: c.has_children ? 1 : 0, url: str(c.item?.url || '', 300),
        article: str(c.item?.article, 80), photo: str(c.item?.photo_preview, 300), stock: c.item && c.item.stock_quantity !== undefined ? Number(c.item.stock_quantity) || 0 : null, price: str(c.item?.price, 20) },
      last_text: str(plain(c.text), 600) || head, msgs: [{ who: 'buyer', text: str(head, 3000), at: at19(c.created) }, ...kids],
    });
  };
  const shopRow = (v) => {
    const areas = Object.keys(AREA_UA).map((k) => ({ k, vote: str(v[`vote_${k}`], 20), text: str(v[`review_${k}`], 600) })).filter((a) => a.vote || a.text);
    const text = [plain(v.comment), ...areas.filter((a) => a.text).map((a) => `${AREA_UA[a.k]}: ${plain(a.text)}`)].filter(Boolean).join('\n');
    const goods = Array.isArray(v.order?.items_photos) ? v.order.items_photos : [];
    const replies = (Array.isArray(v.reply) ? v.reply : v.reply && typeof v.reply === 'object' ? [v.reply] : [])
      .map((p) => ({ who: 'shop', text: str(plain(p.comment), 3000), at: at19(p.created_at || p.updated_at), by: '' }));
    return finish({
      kind: 'shop', id: String(v.id), order_id: str(v.order_id || v.order?.id || '', 40), item_id: str(goods[0]?.id || '', 40),
      item_name: str(goods.map((g) => g.item_name).filter(Boolean).join('; '), 300), author: str(v.user, 120), user_id: '', subject: '',
      done: v.vote === 'like' && !text, inline: Array.isArray(v.reply),
      mark: VOTE_MARK[v.vote] || 0, rz_status: str(v.status, 40), created_at: at19(v.created_at),
      extra: { vote: str(v.vote, 20), areas: areas.map((a) => ({ t: AREA_UA[a.k], v: VOTE_UA[a.vote] || a.vote, bad: ['bad', 'worst'].includes(a.vote) ? 1 : 0, text: a.text })), solved: v.problem_solved ? 1 : 0 },
      last_text: text || (areas.length ? areas.map((a) => `${AREA_UA[a.k]}: ${VOTE_UA[a.vote] || a.vote}`).join(', ') : ''),
      msgs: [{ who: 'buyer', text: str(text || areas.map((a) => `${AREA_UA[a.k]}: ${VOTE_UA[a.vote] || a.vote}`).join('\n'), 3000), at: at19(v.created_at) }, ...replies],
    });
  };
  const ticketRow = (t) => {
    const st = str(t.status_details?.name || t.status, 60);
    const closed = ['solved', 'closed'].includes(String(t.status_details?.id || t.status || '').toLowerCase()) || /вирішен|закрит/i.test(st);
    const comments = (Array.isArray(t.comments) ? t.comments : []).map((m) => ({
      who: m.seller ? 'shop' : 'rz', text: str(m.comment, 3000), at: at19(m.created_at), by: str(m.seller?.fio || m.seller?.login || (m.seller ? '' : 'ROZETKA'), 80),
    })).sort((a, b) => (a.at < b.at ? -1 : 1));
    return finish({
      kind: 'support', id: String(t.id), order_id: '', item_id: '', item_name: '', author: str(t.fio || t.seller?.fio || '', 120), user_id: '',
      subject: str([t.parent_theme, t.theme].filter(Boolean).join(' → '), 300), mark: 0, rz_status: st, created_at: at19(t.ticket_created),
      extra: { unread: t.read === false || Number(t.read) === 0 ? 0 : 1 }, done: closed,
      msgs: [{ who: 'shop', text: str(t.text, 3000), at: at19(t.ticket_created), by: str(t.fio || t.seller?.fio || '', 80) }, ...comments],
    });
  };

  // ---------- запис: незмінене не перезаписуємо; «не потрібна відповідь» і «надіслали з порталу» тримаються, поки покупець не напише ще ----------
  async function save(accountId, rows) {
    if (!rows.length) return 0;
    const syncedAt = kyivNow();
    await db.batch(rows.map((r) => [
      `INSERT INTO mp_inbox (account_id, kind, id, order_id, item_id, item_name, author, user_id, subject, last_text, mark, extra, msgs, created_at, buyer_at, shop_at, state, rz_status, sig, synced_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(account_id, kind, id) DO UPDATE SET order_id = excluded.order_id, item_id = excluded.item_id,
         item_name = CASE WHEN excluded.item_name != '' THEN excluded.item_name ELSE mp_inbox.item_name END,
         author = CASE WHEN excluded.author != '' THEN excluded.author ELSE mp_inbox.author END,
         user_id = CASE WHEN excluded.user_id != '' THEN excluded.user_id ELSE mp_inbox.user_id END,
         subject = excluded.subject, last_text = excluded.last_text, mark = excluded.mark, extra = excluded.extra,
         msgs = CASE WHEN mp_inbox.sent_at > excluded.shop_at AND mp_inbox.sent_at >= excluded.buyer_at THEN mp_inbox.msgs ELSE excluded.msgs END,
         created_at = excluded.created_at, buyer_at = excluded.buyer_at, shop_at = MAX(excluded.shop_at, mp_inbox.shop_at), rz_status = excluded.rz_status, sig = excluded.sig, synced_at = excluded.synced_at,
         state = CASE WHEN excluded.state = 'done' THEN 'done'
           WHEN mp_inbox.sent_at != '' AND mp_inbox.sent_at >= excluded.buyer_at THEN 'done'
           WHEN mp_inbox.shop_at != '' AND mp_inbox.shop_at >= excluded.buyer_at THEN 'done'
           WHEN mp_inbox.state = 'skip' AND mp_inbox.skip_at >= excluded.buyer_at THEN 'skip' ELSE 'wait' END
       WHERE mp_inbox.sig IS NOT excluded.sig`,
      [accountId, r.kind, r.id, r.order_id, r.item_id, r.item_name, r.author, r.user_id, r.subject, r.last_text, r.mark, JSON.stringify(r.extra || {}),
        JSON.stringify(r.msgs), r.created_at, r.buyer_at, r.shop_at, r.state, r.rz_status, r.sig, syncedAt],
    ]));
    return rows.length;
  }

  // ---------- синхронізація ----------
  async function syncShop(acc, st, { slow = false } = {}) {
    const border = kyivNow(now() - INBOX_DAYS * 86400e3);
    const rows = [];
    st.top = st.top || {};
    for (const type of ['orders', 'items']) {
      const since = st.top[type] || border;
      let top = st.top[type] || '';
      for (let page = 1, pages = 1; page <= pages && page <= CHAT_PAGES; page++) {
        const r = await rzCall(acc, (t) => rzChats(fetchFn, t, type, page));
        pages = r.pageCount;
        const fresh = r.chats.filter((ch) => at19(ch.updated) > since);
        rows.push(...fresh.map((ch) => chatRow(type, ch)));
        for (const ch of fresh) if (at19(ch.updated) > top) top = at19(ch.updated);
        if (fresh.length < r.chats.length || !r.chats.length) break;
      }
      st.top[type] = top || since;
    }
    if (slow) {
      const day = border.slice(0, 10);
      for (const [kind, type] of [['question', 'question'], ['review', 'comment']]) {
        const r = await rzCall(acc, (t) => rzComments(fetchFn, t, { type, createdFrom: day }));
        let extraCalls = 0;
        for (const c of r.comments) {
          if (Number(c.parent_id)) continue;
          // відповіді прийшли без гілки — дочитуємо (кілька за запуск)
          if (c.has_children && !Array.isArray(c.children) && extraCalls < 4) {
            extraCalls++;
            c.children = await rzCall(acc, (t) => rzCommentChildren(fetchFn, t, c.id)).catch((e) => { if (e.pending) throw e; return undefined; });
          }
          rows.push(commentRow(kind, c));
        }
      }
      const mr = await rzCall(acc, (t) => rzMarketReviews(fetchFn, t, 1));
      const shopRows = mr.reviews.filter((v) => at19(v.created_at) >= border).map(shopRow);
      // відповіді на відгуки про магазин: список їх не віддає — перевіряємо кілька ще не перевірених «без відповіді»
      const known = new Map((await db.all(`SELECT id, state, extra FROM mp_inbox WHERE account_id = ? AND kind = 'shop' AND id IN (SELECT value FROM json_each(?))`,
        [acc.id, JSON.stringify(shopRows.map((x) => x.id))])).map((x) => [x.id, x]));
      let checks = 0;
      for (const row of shopRows) {
        const k = known.get(row.id);
        if (row.inline) continue; // відповіді вже у списку
        if (k && (k.state !== 'wait' || parse(k.extra, {}).rchk)) { row.skip = 1; continue; } // уже перевірений — не перезаписуємо (відповідь лишається в гілці)
        if (checks >= REPLY_CHECKS) continue;
        checks++;
        const reps = await rzCall(acc, (t) => rzMarketReplies(fetchFn, t, row.id)).catch((e) => { if (e.pending) throw e; return []; });
        row.extra.rchk = 1;
        for (const p of reps) row.msgs.push({ who: 'shop', text: str(p.comment, 3000), at: at19(p.created_at || p.updated_at), by: '' });
        const last = reps[reps.length - 1];
        if (last) row.rz_status = { 1: 'відповідь: нова', 2: 'відповідь на модерації', 3: 'відповідь заблоковано', 4: 'відповідь опубліковано', 5: 'відповідь заблоковано фільтром' }[Number(last.status)] || row.rz_status;
        finish(row);
      }
      rows.push(...shopRows.filter((x) => !x.skip));
      const tk = await rzCall(acc, (t) => rzTickets(fetchFn, t, 1));
      rows.push(...tk.tickets.filter((t) => at19(t.updated_at || t.date_status_changed || t.ticket_created) >= border || !/solved|closed/i.test(String(t.status || ''))).map(ticketRow));
      st.slowAt = now();
    }
    return save(acc.id, rows);
  }
  async function inboxSync({ force = false, only = null } = {}) {
    const shops = ((await shopsOf()).rozetka || []).filter((a) => a.active && (!only || only.includes(a.id)));
    if (!shops.length) return { skipped: 'магазини Розетки не підключено' };
    const state = await getSetting('mp_inbox_sync', {});
    const out = { shops: 0, rows: 0, errors: 0 };
    for (const acc of shops) {
      const st = state[acc.id] || {};
      try {
        out.rows += await syncShop(acc, st, { slow: force || !st.slowAt || now() - st.slowAt >= SLOW_MS });
        st.error = '';
        out.shops++;
      } catch (e) {
        if (e.pending) { state[acc.id] = st; await putSetting('mp_inbox_sync', state); throw e; }
        st.error = str(e.message || e, 300);
        st.error_at = kyivNow();
        out.errors++;
      }
      state[acc.id] = st;
    }
    await putSetting('mp_inbox_sync', state);
    return out;
  }
  onCron('market-inbox', 'Покупці Розетки: чати, питання, відгуки, переписка з ROZETKA (без позначки «прочитано»)', () => inboxSync());
  onCleanup(async () => {
    const old = kyivNow(now() - KEEP_DAYS * 86400e3);
    await db.run(`DELETE FROM mp_inbox WHERE buyer_at < ? AND shop_at < ? AND created_at < ?`, [old, old, old]);
  });

  // ---------- доступ ----------
  const myShops = async (c) => {
    const u = c.get('user');
    return ((await shopsOf()).rozetka || []).filter((a) => shopAllowed(u, 'rozetka', a.id));
  };
  const rowOf = async (c, b) => {
    const account = Number(b.account) || 0;
    if (!shopAllowed(c.get('user'), 'rozetka', account)) throw fail(403, 'Немає доступу до цього магазину.');
    const r = await db.get(`SELECT * FROM mp_inbox WHERE account_id = ? AND kind = ? AND id = ?`, [account, String(b.kind || ''), String(b.id || '')]);
    if (!r) throw fail(404, 'Звернення не знайдено — оновіть список.');
    return r;
  };
  const aiReady = `(ai_text != '' AND ai_for = buyer_at)`;
  const FILTERS = {
    wait: `state = 'wait'`,
    ai: `state = 'wait' AND ${aiReady} AND ai_human = 0`,
    human: `state = 'wait' AND ai_human = 1 AND ai_for = buyer_at`,
    asked: `state = 'wait' AND ai_ask != ''`,
    done: `state IN ('done', 'skip')`,
    all: '1 = 1',
  };
  const pub = (r) => ({
    account: r.account_id, kind: r.kind, id: r.id, order_id: r.order_id, item_id: r.item_id, item_name: r.item_name, author: r.author, subject: r.subject,
    last_text: r.last_text, mark: r.mark, extra: parse(r.extra, {}), created_at: r.created_at, buyer_at: r.buyer_at, shop_at: r.shop_at, state: r.state, rz_status: r.rz_status,
    ai: (r.ai_text || r.ai_human) && r.ai_for === r.buyer_at ? { text: r.ai_text, note: parse(r.ai_note, {}), flags: parse(r.ai_flags, []), human: Boolean(r.ai_human), at: r.ai_at } : null,
    ai_ask: r.ai_ask, ai_old: Boolean((r.ai_text || r.ai_human) && r.ai_for !== r.buyer_at),
    sent: r.sent_at ? { text: r.sent_text, by: r.sent_by, at: r.sent_at, ai: r.sent_ai } : null, skip: r.state === 'skip' ? { by: r.skip_by, at: r.skip_at } : null,
  });

  app.get('/api/mp/inbox/counts', async (c) => {
    need(c, 'market.view');
    const ids = (await myShops(c)).map((a) => a.id);
    const rows = await db.all(`SELECT kind, COUNT(*) AS wait, SUM(CASE WHEN ${aiReady} AND ai_human = 0 THEN 1 ELSE 0 END) AS ai,
        SUM(CASE WHEN ai_human = 1 AND ai_for = buyer_at THEN 1 ELSE 0 END) AS human
      FROM mp_inbox WHERE state = 'wait' AND account_id IN (SELECT value FROM json_each(?)) GROUP BY kind`, [JSON.stringify(ids)]);
    const kinds = Object.fromEntries(INBOX_KINDS.map((k) => [k, { wait: 0, ai: 0, human: 0 }]));
    for (const r of rows) kinds[r.kind] = { wait: r.wait || 0, ai: r.ai || 0, human: r.human || 0 };
    const sync = await getSetting('mp_inbox_sync', {});
    const seen = await getSetting('mp_inbox_ai_seen', '');
    const ai = await aiSettings();
    return c.json({ kinds, ai_on: ai.on, ai_every: ai.every, ai_seen: seen,
      shops: (await myShops(c)).map((a) => ({ id: a.id, name: a.name, active: Boolean(a.active), error: sync[a.id]?.error || '', synced: Boolean(sync[a.id]?.slowAt) })) });
  });

  app.get('/api/mp/inbox', async (c) => {
    need(c, 'market.view');
    const kind = c.req.query('kind') || 'question';
    if (!INBOX_KINDS.includes(kind)) throw fail(400, 'Невідомий розділ.');
    const f = FILTERS[c.req.query('f')] ? c.req.query('f') : 'wait';
    let ids = (await myShops(c)).map((a) => a.id);
    const acc = Number(c.req.query('account')) || 0;
    if (acc) ids = ids.filter((x) => x === acc);
    const where = [`kind = ?`, FILTERS[f], `account_id IN (SELECT value FROM json_each(?))`];
    const params = [kind, JSON.stringify(ids)];
    const q = str(c.req.query('q'), 100).toLowerCase();
    if (q) { where.push(`(lower(author) LIKE ? OR lower(item_name) LIKE ? OR lower(last_text) LIKE ? OR order_id LIKE ? OR lower(subject) LIKE ?)`); params.push(...Array(5).fill(`%${q}%`)); }
    const rows = await db.all(`SELECT * FROM mp_inbox WHERE ${where.join(' AND ')} ORDER BY ${f === 'done' || f === 'all' ? 'MAX(buyer_at, shop_at)' : 'buyer_at'} DESC LIMIT 200`, params);
    const counts = {};
    for (const k of Object.keys(FILTERS)) if (k !== 'all') counts[k] = (await db.get(`SELECT COUNT(*) AS n FROM mp_inbox WHERE kind = ? AND ${FILTERS[k]} AND account_id IN (SELECT value FROM json_each(?))`, [kind, JSON.stringify(ids)]))?.n || 0;
    return c.json({ rows: rows.map((r) => ({ ...pub(r), msgs: undefined })), counts });
  });

  // Одне звернення: гілка, замовлення, товар.
  async function contextOf(r) {
    const order = r.order_id ? await db.get(`SELECT id, created_at, status, status_name, customer, total, delivery, ttn, items, paid, pay_type, address FROM mp_orders WHERE mp = 'rozetka' AND account_id = ? AND id = ?`, [r.account_id, r.order_id]) : null;
    if (order) order.items = parse(order.items, []);
    const itemId = r.item_id || (order?.items?.length === 1 ? String(order.items[0].id || '') : '');
    const item = itemId ? await db.get(`SELECT item_id, name, article, photo, url, product_id FROM mp_items WHERE mp = 'rozetka' AND account_id = ? AND item_id = ?`, [r.account_id, itemId]) : null;
    return { order, item };
  }
  app.get('/api/mp/inbox/one', async (c) => {
    need(c, 'market.view');
    const r = await rowOf(c, c.req.query());
    const shop = (await myShops(c)).find((a) => a.id === r.account_id);
    return c.json({ ...pub(r), msgs: parse(r.msgs, []), shop: shop?.name || '', ...(await contextOf(r)) });
  });

  // Відповідь по замовленню — у загальну «Історію» (питання про товар без замовлення туди не пишемо).
  async function orderDone(c, r, text) {
    if (!r.order_id) return;
    const o = await db.get(`SELECT * FROM mp_orders WHERE mp = 'rozetka' AND account_id = ? AND id = ?`, [r.account_id, r.order_id]).catch(() => null);
    if (o) await done(c, o, 'msg', text);
  }
  // Надіслати відповідь у Розетку (лише людина на порталі: для конектора цей маршрут заблоковано).
  app.post('/api/mp/inbox/send', async (c) => {
    need(c, 'market.edit');
    const b = await c.req.json().catch(() => ({}));
    const r = await rowOf(c, b);
    const text = str(b.text, 3000);
    const max = r.kind === 'support' ? 3000 : 1500;
    if (!text) throw fail(400, 'Напишіть відповідь.');
    if (text.length > max) throw fail(400, `Відповідь задовга — до ${max} символів.`);
    if (r.kind !== 'support' && inboxForbidden(text)) throw fail(400, 'Розетка не пропускає сторонні посилання, телефони й інші контакти — приберіть їх з тексту. Посилання на товари Розетки — можна.');
    const acc = await accOf('rozetka', r.account_id);
    if (r.kind === 'order' || r.kind === 'item') {
      if (!r.user_id) throw fail(400, 'Розетка не дала покупця цього чату — відповідайте в кабінеті Розетки.');
      await rzAct(c, acc, (t) => rzChatReply(fetchFn, t, { chatId: r.id, receiverId: r.user_id, orderId: r.kind === 'order' ? r.order_id : null, body: text }));
    } else if (r.kind === 'question' || r.kind === 'review') {
      await rzAct(c, acc, (t) => rzReplyComment(fetchFn, t, r.id, text));
    } else if (r.kind === 'shop') {
      await rzAct(c, acc, (t) => rzReplyMarketReview(fetchFn, t, { reviewId: r.id, orderId: r.order_id, comment: text }));
    } else {
      await rzAct(c, acc, (t) => rzTicketReply(fetchFn, t, r.id, text));
    }
    await orderDone(c, r, `відповідь покупцю: ${text.slice(0, 200)}`);
    const u = c.get('user');
    const by = str(u?.name || u?.login, 80);
    const at = kyivNow();
    const sentAi = r.ai_text && r.ai_for === r.buyer_at ? (r.ai_text.trim() === text ? 1 : 2) : 0;
    const msgs = [...parse(r.msgs, []), { who: 'shop', text, at, by }].slice(-MAX_MSGS);
    await db.run(`UPDATE mp_inbox SET state = 'done', sent_text = ?, sent_by = ?, sent_at = ?, sent_ai = ?, msgs = ?, ai_ask = '',
      rz_status = CASE WHEN kind IN ('question', 'review', 'shop') THEN 'відповідь на модерації' ELSE rz_status END
      WHERE account_id = ? AND kind = ? AND id = ?`, [text, by, at, sentAi, JSON.stringify(msgs), r.account_id, r.kind, r.id]);
    return c.json(pub(await db.get(`SELECT * FROM mp_inbox WHERE account_id = ? AND kind = ? AND id = ?`, [r.account_id, r.kind, r.id])));
  });

  // «Не потрібна відповідь» (або повернути в «Без відповіді»).
  app.post('/api/mp/inbox/skip', async (c) => {
    need(c, 'market.edit');
    const b = await c.req.json().catch(() => ({}));
    const r = await rowOf(c, b);
    const u = c.get('user');
    if (b.undo) await db.run(`UPDATE mp_inbox SET state = 'wait', skip_by = '', skip_at = '' WHERE account_id = ? AND kind = ? AND id = ? AND state = 'skip'`, [r.account_id, r.kind, r.id]);
    else await db.run(`UPDATE mp_inbox SET state = 'skip', skip_by = ?, skip_at = ? WHERE account_id = ? AND kind = ? AND id = ? AND state = 'wait'`, [str(u?.name || u?.login, 80), kyivNow(), r.account_id, r.kind, r.id]);
    await orderDone(c, r, b.undo ? 'звернення покупця повернуто в «Без відповіді»' : 'звернення покупця: відповідь не потрібна');
    return c.json({ ok: true });
  });

  // Запит до ШІ: пропозиція відповіді (або інший варіант — з побажанням), cancel — скасувати запит.
  // ai_ask: «побажання · хто · коли» — ШІ бере в роботу лише звернення із запитом.
  const askText = (c, ask) => {
    const u = c.get('user');
    return `${str(ask, 500) || 'чернетка відповіді'} · ${str(u?.name || u?.login, 40)} · ${kyivNow().slice(11, 16)}`;
  };
  app.post('/api/mp/inbox/ai-ask', async (c) => {
    need(c, 'market.edit');
    const b = await c.req.json().catch(() => ({}));
    const r = await rowOf(c, b);
    await db.run(`UPDATE mp_inbox SET ai_ask = ? WHERE account_id = ? AND kind = ? AND id = ?`, [b.cancel ? '' : askText(c, b.ask), r.account_id, r.kind, r.id]);
    return c.json({ ok: true });
  });
  // Запит для кількох звернень одразу (напр. усі «Без відповіді» у розділі) — до 30.
  app.post('/api/mp/inbox/ai-ask-many', async (c) => {
    need(c, 'market.edit');
    const b = await c.req.json().catch(() => ({}));
    const list = (Array.isArray(b.items) ? b.items : []).slice(0, 30);
    if (!list.length) throw fail(400, 'Оберіть звернення.');
    const u = c.get('user');
    const ok = list.filter((x) => shopAllowed(u, 'rozetka', Number(x.account) || 0) && INBOX_KINDS.includes(x.kind));
    const text = askText(c, b.ask);
    await db.batch(ok.map((x) => [`UPDATE mp_inbox SET ai_ask = ? WHERE account_id = ? AND kind = ? AND id = ? AND state = 'wait'`, [text, Number(x.account), x.kind, String(x.id)]]));
    return c.json({ n: ok.length });
  });

  // ---------- ШІ (через конектор) ----------
  // Черга: лише звернення, для яких менеджер попросив пропозицію відповіді, — з усім контекстом і прикладами відповідей.
  app.get('/api/mp/inbox/ai/queue', async (c) => {
    need(c, 'market.edit');
    const limit = Math.max(1, Math.min(30, Number(c.req.query('limit')) || 15));
    const ids = (await myShops(c)).map((a) => a.id);
    const shops = new Map((await myShops(c)).map((a) => [a.id, a.name]));
    const rows = await db.all(`SELECT * FROM mp_inbox WHERE state = 'wait' AND ai_ask != '' AND account_id IN (SELECT value FROM json_each(?))
      ORDER BY buyer_at ASC LIMIT ?`, [JSON.stringify(ids), limit]);
    const items = [];
    for (const r of rows) {
      const ctx = await contextOf(r);
      items.push({ account: r.account_id, shop: shops.get(r.account_id) || '', kind: r.kind, id: r.id, for: r.buyer_at, author: r.author, subject: r.subject,
        item_name: r.item_name || ctx.item?.name || '', item_article: ctx.item?.article || parse(r.extra, {}).article || '', item_url: ctx.item?.url || parse(r.extra, {}).url || '', mark: r.mark, extra: parse(r.extra, {}),
        rz_status: r.rz_status, msgs: parse(r.msgs, []), ask: r.ai_ask, previous_ai: r.ai_text || '', order: ctx.order });
    }
    const examples = (await db.all(`SELECT kind, item_name, last_text, sent_text, ai_text, sent_ai FROM mp_inbox WHERE sent_at != '' AND account_id IN (SELECT value FROM json_each(?))
      ORDER BY sent_at DESC LIMIT 15`, [JSON.stringify(ids)])).map((x) => ({ kind: x.kind, item: x.item_name, question: x.last_text, sent: x.sent_text, ...(x.sent_ai === 2 ? { ai_was: x.ai_text } : {}) }));
    await putSetting('mp_inbox_ai_seen', kyivNow());
    const total = (await db.get(`SELECT COUNT(*) AS n FROM mp_inbox WHERE state = 'wait' AND ai_ask != '' AND account_id IN (SELECT value FROM json_each(?))`, [JSON.stringify(ids)]))?.n || 0;
    return c.json({
      settings: await aiSettings(), total, items, examples,
      how: 'Для кожного звернення підготуйте чернетку й запишіть POST /api/mp/inbox/ai/draft {account, kind, id, for, text, note:{summary, todo}, sources:[…], flags:[…], human}. '
        + 'Лише факти з картки товару (сайт ecovent-expert.com.ua), замовлення й правил магазину. Без телефонів, e-mail і сторонніх посилань (Розетка блокує); посилання на товари Розетки (rozetka.com.ua) — можна й варто, коли покупець питає про інший чи сумісний товар: лише справжні адреси, не вигадуйте. Без обіцянок знижок, повернень і термінів, яких немає в правилах. '
        + 'Тема зі списку «human» або сумнів → human: true і в note.todo коротко, що зробити менеджеру. kind support — це звернення Розетки до магазину: note.summary — суть і строк, note.todo — що зробити, text — чернетка відповіді Розетці. '
        + 'question / review / shop — публічні відповіді (їх бачать усі покупці). ask — запит менеджера (побажання · хто · коли): врахуйте побажання; previous_ai — попередня пропозиція, якщо просять інший варіант.',
    });
  });
  app.post('/api/mp/inbox/ai/draft', async (c) => {
    need(c, 'market.edit');
    const b = await c.req.json().catch(() => ({}));
    const r = await rowOf(c, b);
    if (String(b.for || '') !== r.buyer_at) throw fail(409, 'Покупець написав ще — візьміть звернення з черги заново.');
    const text = str(b.text, 3000);
    const human = Boolean(b.human);
    if (!text && !human) throw fail(400, 'Порожня порада.');
    const list = (v, n) => (Array.isArray(v) ? v : []).map((x) => str(x, 300)).filter(Boolean).slice(0, n);
    const flags = list(b.flags, 10);
    if (r.kind !== 'support' && inboxForbidden(text) && !flags.includes('contacts')) flags.push('contacts');
    const note = typeof b.note === 'object' && b.note ? { summary: str(b.note.summary, 1500), todo: str(b.note.todo, 1500), confidence: str(b.note.confidence || b.confidence, 20) } : { summary: str(b.note, 1500), todo: '', confidence: str(b.confidence, 20) };
    note.sources = list(b.sources, 10);
    await db.run(`UPDATE mp_inbox SET ai_text = ?, ai_note = ?, ai_flags = ?, ai_human = ?, ai_for = ?, ai_at = ?, ai_ask = '' WHERE account_id = ? AND kind = ? AND id = ?`,
      [text, JSON.stringify(note), JSON.stringify(flags), human ? 1 : 0, r.buyer_at, kyivNow(), r.account_id, r.kind, r.id]);
    return c.json({ ok: true, flags });
  });

  // Налаштування ШІ-помічника (адміністратор) і статистика.
  app.get('/api/mp/inbox/ai-settings', async (c) => {
    need(c, 'market.view');
    const ids = JSON.stringify((await myShops(c)).map((a) => a.id));
    const since = kyivNow(now() - 30 * 86400e3);
    const s = await db.get(`SELECT COUNT(*) AS sent, SUM(CASE WHEN sent_ai > 0 THEN 1 ELSE 0 END) AS with_ai, SUM(CASE WHEN sent_ai = 1 THEN 1 ELSE 0 END) AS as_is,
        AVG((julianday(sent_at) - julianday(buyer_at)) * 1440) AS avg_min
      FROM mp_inbox WHERE sent_at >= ? AND account_id IN (SELECT value FROM json_each(?))`, [since, ids]);
    const late = (await db.get(`SELECT COUNT(*) AS n FROM mp_inbox WHERE state = 'wait' AND buyer_at < ? AND account_id IN (SELECT value FROM json_each(?))`, [kyivNow(now() - 2 * 3600e3), ids]))?.n || 0;
    return c.json({ settings: await aiSettings(), seen: await getSetting('mp_inbox_ai_seen', ''),
      stats: { sent: s?.sent || 0, with_ai: s?.with_ai || 0, as_is: s?.as_is || 0, avg_min: s?.avg_min ? Math.round(s.avg_min) : null, late } });
  });
  app.put('/api/mp/inbox/ai-settings', async (c) => {
    need(c, 'api');
    const b = await c.req.json().catch(() => ({}));
    const v = { on: Boolean(b.on), every: AI_DEFAULT.every, tone: str(b.tone, 500), sign: str(b.sign, 100), rules: str(b.rules, 3000), human: str(b.human, 500) };
    await putSetting('mp_inbox_ai', v);
    return c.json(v);
  });

  // Оновити зараз (менеджер) — свої магазини.
  app.post('/api/mp/inbox/sync', async (c) => {
    need(c, 'market.edit');
    return c.json(await inboxSync({ force: true, only: (await myShops(c)).map((a) => a.id) }));
  });

  // Діагностика (адміністратор): «сира» перша сторінка розділу з Розетки — подивитись поля (нічого не позначає прочитаним).
  app.get('/api/mp/inbox/raw/:account', async (c) => {
    need(c, 'api');
    const acc = await accOf('rozetka', c.req.param('account'));
    const what = c.req.query('what') || 'orders';
    const fn = {
      orders: (t) => rzChats(fetchFn, t, 'orders', 1), items: (t) => rzChats(fetchFn, t, 'items', 1),
      question: (t) => rzComments(fetchFn, t, { type: 'question' }), comment: (t) => rzComments(fetchFn, t, { type: 'comment' }),
      shop: (t) => rzMarketReviews(fetchFn, t, 1), support: (t) => rzTickets(fetchFn, t, 1),
    }[what];
    if (!fn) throw fail(400, 'what — orders, items, question, comment, shop або support.');
    const r = await rzCall(acc, fn);
    const list = Object.values(r).find(Array.isArray) || [];
    return c.json({ pageCount: r.pageCount, n: list.length, first: list.slice(0, 3) });
  });

  // Головна → «Потребує дій»: скільки звернень покупців чекає відповіді (у доступних магазинах).
  async function attention(u) {
    const ids = ((await shopsOf()).rozetka || []).filter((a) => shopAllowed(u, 'rozetka', a.id)).map((a) => a.id);
    if (!ids.length) return [];
    const r = await db.get(`SELECT COUNT(*) AS n, SUM(CASE WHEN buyer_at < ? THEN 1 ELSE 0 END) AS late FROM mp_inbox WHERE state = 'wait' AND account_id IN (SELECT value FROM json_each(?))`,
      [kyivNow(now() - 2 * 3600e3), JSON.stringify(ids)]);
    return r?.n ? [{ key: 'mp_inbox', level: r.late ? 'warn' : 'info', count: r.n, label: `Розетка: покупці чекають відповіді${r.late ? ` (понад 2 год — ${r.late})` : ''}`, link: '#/mpinbox' }] : [];
  }
  return { inboxSync, attention };
}
