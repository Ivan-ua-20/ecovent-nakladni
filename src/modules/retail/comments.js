// Рітейл → «Відгуки й питання» про наші товари на Розетці (кабінет постачальника → «Коментарі до товарів»).
// API постачальника коментарів не віддає, тому джерело — файл Excel, який менеджер вивантажує з кабінету. Браузер читає його й надсилає
// рядки; тут збираємо їх у звернення (відгук / питання з усіма відповідями). «Без відповіді» рахуємо самі: статус Розетки ненадійний.
// ШІ лише пише чернетку (через конектор), відповідь у кабінеті надсилає менеджер.
import { fail, need, nowIso, loadSettings, putSetting } from '../../core/common.js';

const HEAD = {
  id: 'ID коментаря', code: 'Код товару на сайті', product: 'Назва товару', brand: 'Бренд', author: 'Автор коментаря', bought: 'Придбав товар', mark: 'Оцінка',
  at: 'Дата створення', text: 'Текст коментаря', parent: 'Текст батьківського коментаря', url: 'Посилання на коментар', files: 'Кількість файлів',
};
const NEED = ['id', 'author', 'at', 'text', 'url'];
const MAX_ROWS = 3000;
const str = (v, n) => String(v ?? '').trim().slice(0, n);
const norm = (v) => String(v ?? '').toLowerCase().replace(/[^\p{L}\d]+/gu, ' ').trim();
const parse = (s, d) => { try { return JSON.parse(s || '') ?? d; } catch { return d; } };
const ENT = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", '#039': "'", laquo: '«', raquo: '»', ndash: '–', mdash: '—', rsquo: '’', hellip: '…' };
export const plain = (html) => String(html ?? '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li)>/gi, '\n').replace(/<[^>]*>/g, '')
  .replace(/&(#?\w+);/g, (m, k) => ENT[k.toLowerCase()] ?? m).replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
const whoOf = (author) => (/представник постачальника|представитель поставщика/i.test(author) ? 'shop' : /експерт rozetka|эксперт rozetka/i.test(author) ? 'rz' : 'buyer');
const day = (v) => { const m = /^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d(?::\d\d)?)/.exec(String(v ?? '').trim()); return m ? `${m[1]} ${m[2].length === 5 ? `${m[2]}:00` : m[2]}` : ''; };
const CONTACT = /(?:\+?38)?\s?\(?0\d{2}\)?[\s-]?\d{3}[\s-]?\d{2}[\s-]?\d{2}(?!\d)|[\w.+-]+@[\w-]+\.\w+|https?:\/\/(?!(?:[\w-]+\.)*rozetka\.com\.ua(?:[\/\s]|$))|(?<!\p{L})(?:viber|telegram|whatsapp|вайбер|телеграм)/iu;

// Текст коментаря → сам текст, переваги, недоліки й відповіді, які Розетка дописує в ту саму клітинку («Ответы: …»).
function split(raw) {
  const [body, ...rest] = String(raw ?? '').split(/\n?-{5,}\s*\n\s*(?:Ответы|Відповіді)\s*:/i);
  const part = (name) => { const m = new RegExp(`<b>\\s*(?:${name})\\s*:?\\s*</b>\\s*:?([\\s\\S]*?)(?=<b>\\s*(?:Переваги|Достоинства|Недоліки|Недостатки)|$)`, 'i').exec(body); return m ? plain(m[1]) : ''; };
  const replies = [];
  let tail = rest.join('\n');
  const re = /([\s\S]*?)\n\s*[一—–-]\s*([^\n]*?),\s*(\d{4}-\d\d-\d\d \d\d:\d\d(?::\d\d)?),\s*ID (?:ответа|відповіді)\s*:\s*(\d+)/gi;
  for (const m of tail.matchAll(re)) replies.push({ id: m[4], who: 'shop', name: plain(m[2]), at: day(m[3]), text: plain(m[1]) });
  return { text: plain(body.replace(/<b>\s*(?:Переваги|Достоинства|Недоліки|Недостатки)[\s\S]*$/i, '')), pros: part('Переваги|Достоинства'), cons: part('Недоліки|Недостатки'), replies };
}

// Рядки файлу → звернення. Перший рядок — заголовки (порядок колонок не важливий).
export function threadsOf(rows) {
  const head = (rows[0] || []).map(norm);
  const col = Object.fromEntries(Object.entries(HEAD).map(([k, t]) => [k, head.findIndex((h) => h === norm(t) || h.startsWith(norm(t)))]));
  if (NEED.some((k) => col[k] < 0)) throw fail(400, 'Це не файл коментарів Розетки. У кабінеті постачальника відкрийте «Коментарі → Коментарі до товарів» і вивантажте Excel звідти.');
  const map = new Map();
  let skipped = 0;
  for (const r of rows.slice(1)) {
    const g = (k) => (col[k] >= 0 ? r[col[k]] : '');
    const id = str(g('id'), 30);
    const url = str(g('url'), 500);
    const root = (/#id=(\d+)/.exec(url) || [])[1] || id;
    if (!/^\d+$/.test(id) || !/^https:\/\/([\w-]+\.)*rozetka\.com\.ua\//.test(url)) { if (r.some((x) => String(x ?? '').trim())) skipped++; continue; }
    const t = map.get(root) || map.set(root, { id: root, kind: url.includes('/questions/') ? 'question' : 'review', url, product_code: str(g('code'), 40), product: str(g('product'), 300), brand: str(g('brand'), 80),
      mark: 0, author: '', bought: 0, pros: '', cons: '', files: 0, msgs: [] }).get(root);
    const x = split(g('text'));
    const who = whoOf(str(g('author'), 120));
    const first = id === root;
    if (first) Object.assign(t, { mark: Math.max(0, Math.min(5, Math.round(Number(g('mark')) || 0))), author: str(g('author'), 120), bought: /^так|^да/i.test(str(g('bought'), 5)) ? 1 : 0, pros: x.pros.slice(0, 1500), cons: x.cons.slice(0, 1500), files: Number(g('files')) || 0 });
    t.msgs.push({ id, who, name: str(g('author'), 120), at: day(g('at')), text: x.text.slice(0, 4000), ...(first ? { root: 1 } : {}) }, ...x.replies.map((y) => ({ ...y, name: str(y.name, 120), text: y.text.slice(0, 4000) })));
    // Відповідь є, а самого відгуку у файлі немає (давніший) — показуємо хоча б його текст.
    if (!first && g('parent') && !t.parent) t.parent = plain(g('parent')).slice(0, 4000);
  }
  return { list: [...map.values()], skipped };
}
// Об'єднати збережене й нове, порахувати стан.
export function merge(old, t) {
  const by = new Map();
  for (const m of [...parse(old?.msgs, []), ...t.msgs]) by.set(m.id, { ...by.get(m.id), ...m, name: m.name || by.get(m.id)?.name || '' });
  // Те саме з «Ответы: …» має ім'я менеджера, а окремий рядок — лише «Представник постачальника»: ім'я важливіше.
  for (const m of t.msgs) if (m.who === 'shop' && !/^представ/i.test(m.name)) by.get(m.id).name = m.name;
  if (![...by.values()].some((m) => m.root) && t.parent) by.set('parent', { id: 'parent', who: 'buyer', name: '', at: '', text: t.parent, root: 1 });
  if ([...by.values()].some((m) => m.root && m.id !== 'parent')) by.delete('parent');
  const msgs = [...by.values()].sort((a, b) => (b.root || 0) - (a.root || 0) || (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)).slice(-40);
  const max = (w) => msgs.filter((m) => m.who === w).reduce((x, m) => (m.at > x ? m.at : x), '');
  const buyer = max('buyer'), shop = max('shop');
  const root = msgs.find((m) => m.root);
  const answered = root?.who !== 'buyer' || (!!shop && shop >= buyer);
  const fresh = buyer > (old?.buyer_at || '');
  const state = answered ? 'done' : old?.state === 'skip' && !fresh ? 'skip' : 'wait';
  const seen = msgs.some((m) => m.root && m.id !== 'parent');
  return { ...t, msgs, at: root?.at || msgs[0]?.at || '', buyer_at: buyer, shop_at: shop, state,
    ...(old && !t.author ? { mark: old.mark, author: old.author, bought: old.bought, pros: old.pros, cons: old.cons, files: old.files } : {}), known: seen ? 1 : 0, text: root?.text || '' };
}

export function mountRetailComments(app, { db }) {
  const setting = async (k, d) => { const s = await loadSettings(db); const v = s[k]; if (v == null || v === '') return d; if (typeof v !== 'string') return v; return parse(v, v); };
  const rowOf = async (id) => {
    const r = await db.get(`SELECT * FROM rzs_comments WHERE id = ?`, [String(id || '')]);
    if (!r) throw fail(404, 'Звернення не знайдено — оновіть сторінку.');
    return r;
  };
  const body = (c) => c.req.json().catch(() => ({}));
  const pub = ({ msgs, ai_note, ...r }) => ({ ...r, msgs: parse(msgs, []), ai_note: parse(ai_note, {}) });
  const waiting = async () => (await db.get(`SELECT COUNT(*) AS n FROM rzs_comments WHERE state = 'wait'`))?.n || 0;

  app.get('/api/rzs/comments', async (c) => {
    need(c, 'retail.view');
    const rows = await db.all(`SELECT * FROM rzs_comments ORDER BY CASE state WHEN 'wait' THEN 0 ELSE 1 END, MAX(at, buyer_at, shop_at) DESC LIMIT 500`);
    const since = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
    const s = await db.get(`SELECT AVG(CASE WHEN mark > 0 THEN mark END) AS mark, SUM(CASE WHEN mark > 0 THEN 1 ELSE 0 END) AS marks FROM rzs_comments WHERE kind = 'review' AND known = 1 AND at >= ?`, [since]);
    // Час до першої відповіді — медіана за 30 днів (одне забуте звернення не псує картину).
    const hours = rows.filter((r) => r.known && r.at >= since && r.shop_at).map((r) => {
      const first = parse(r.msgs, []).filter((m) => m.who === 'shop' && m.at).map((m) => m.at).sort()[0];
      return (Date.parse(`${first?.replace(' ', 'T')}Z`) - Date.parse(`${r.at.replace(' ', 'T')}Z`)) / 36e5;
    }).filter((x) => x >= 0).sort((a, b) => a - b);
    return c.json({ rows: rows.map(pub), file: await setting('rzs_comments_file', null), stats: { mark: s?.mark ? Math.round(s.mark * 10) / 10 : null, marks: s?.marks || 0, hours: hours.length ? Math.round(hours[Math.floor(hours.length / 2)]) : null } });
  });
  app.get('/api/rzs/comments/count', async (c) => {
    need(c, 'retail.view');
    return c.json({ n: await waiting() });
  });

  // Файл з кабінету. Повторне завантаження безпечне: повтори не створюються, нові відповіді додаються, чернетки й позначки лишаються.
  app.post('/api/rzs/comments/import', async (c) => {
    need(c, 'retail.edit');
    const b = await body(c);
    if (!Array.isArray(b.rows) || b.rows.length < 2 || !b.rows.every(Array.isArray)) throw fail(400, 'У файлі немає коментарів.');
    if (b.rows.length > MAX_ROWS + 1) throw fail(400, `У файлі понад ${MAX_ROWS} рядків — вивантажте коментарі за коротший період.`);
    const { list, skipped } = threadsOf(b.rows);
    if (!list.length) throw fail(400, 'У файлі немає коментарів.');
    const old = new Map((await db.all(`SELECT * FROM rzs_comments WHERE id IN (SELECT value FROM json_each(?))`, [JSON.stringify(list.map((t) => t.id))])).map((r) => [r.id, r]));
    const at = nowIso();
    const res = { threads: list.length, added: 0, answered: 0, skipped };
    const save = list.map((t) => {
      const o = old.get(t.id);
      const m = merge(o, t);
      if (!o) res.added++;
      else if (o.state !== 'done' && m.state === 'done') res.answered++;
      return m;
    });
    const F = ['id', 'kind', 'url', 'product_code', 'product', 'brand', 'mark', 'author', 'bought', 'text', 'pros', 'cons', 'files', 'msgs', 'at', 'buyer_at', 'shop_at', 'state', 'known'];
    const st = [];
    for (let i = 0; i < save.length; i += 100) {
      st.push([`INSERT INTO rzs_comments (${F.join(', ')}, imported_at) SELECT ${F.map((k) => `json_extract(value, '$.${k}')`).join(', ')}, ? FROM json_each(?) WHERE true
        ON CONFLICT(id) DO UPDATE SET ${F.slice(1).map((k) => `${k} = excluded.${k}`).join(', ')}, imported_at = excluded.imported_at`,
      [at, JSON.stringify(save.slice(i, i + 100).map((m) => ({ ...Object.fromEntries(F.map((k) => [k, m[k] ?? ''])), msgs: JSON.stringify(m.msgs) })))]]);
    }
    await db.batch(st);
    const u = c.get('user');
    await putSetting(db, 'rzs_comments_file', JSON.stringify({ at, by: u?.name || u?.login || '', n: list.length }));
    return c.json({ ...res, waiting: await waiting() });
  });

  // Дії менеджера: зберегти текст відповіді, «скопійовано» (чекаємо наступний файл), «відповідь не потрібна», попросити чернетку в ШІ.
  app.post('/api/rzs/comments/text', async (c) => {
    need(c, 'retail.edit');
    const b = await body(c);
    const r = await rowOf(b.id);
    const text = str(b.text, 4000);
    if (b.copied && CONTACT.test(text)) throw fail(400, 'Розетка не пропускає телефони, пошту й сторонні посилання — приберіть їх з тексту.');
    await db.run(`UPDATE rzs_comments SET draft = ?${b.copied ? ', copied_at = ?' : ''} WHERE id = ?`, [text, ...(b.copied ? [nowIso()] : []), r.id]);
    return c.json({ ok: true });
  });
  app.post('/api/rzs/comments/skip', async (c) => {
    need(c, 'retail.edit');
    const b = await body(c);
    const r = await rowOf(b.id);
    if (r.state === 'done') throw fail(400, 'На це звернення вже відповіли.');
    await db.run(`UPDATE rzs_comments SET state = ?, ai_ask = '' WHERE id = ?`, [b.skip === false ? 'wait' : 'skip', r.id]);
    return c.json({ ok: true, waiting: await waiting() });
  });
  app.post('/api/rzs/comments/ask', async (c) => {
    need(c, 'retail.edit');
    const b = await body(c);
    const r = await rowOf(b.id);
    if (r.state !== 'wait') throw fail(400, 'На це звернення відповідь уже не потрібна.');
    const u = c.get('user');
    await db.run(`UPDATE rzs_comments SET ai_ask = ? WHERE id = ?`, [b.cancel ? '' : `${str(b.ask, 500) || 'чернетка відповіді'} · ${str(u?.name || u?.login, 40)}`, r.id]);
    return c.json({ ok: true });
  });

  // ШІ через конектор: черга запитів менеджерів → чернетка на порталі. Надіслати відповідь звідси неможливо взагалі.
  app.get('/api/rzs/comments/ai/queue', async (c) => {
    need(c, 'retail.edit');
    const rows = await db.all(`SELECT * FROM rzs_comments WHERE state = 'wait' AND ai_ask != '' ORDER BY buyer_at LIMIT 15`);
    const ex = await db.all(`SELECT kind, mark, product, text, msgs FROM rzs_comments WHERE state = 'done' AND known = 1 AND shop_at != '' ORDER BY shop_at DESC LIMIT 12`);
    return c.json({
      settings: await setting('mp_inbox_ai', {}), // тон, підпис і правила — спільні з «Маркетплейси → Покупці»
      items: rows.map((r) => ({ id: r.id, for: r.buyer_at, kind: r.kind, mark: r.mark, author: r.author, bought: !!r.bought, product: r.product, rz_code: r.product_code, url: r.url, text: r.text, pros: r.pros, cons: r.cons, msgs: parse(r.msgs, []), ask: r.ai_ask, previous_ai: r.ai_text || '' })),
      examples: ex.map((r) => ({ kind: r.kind, mark: r.mark, item: r.product, question: r.text, sent: parse(r.msgs, []).filter((m) => m.who === 'shop').at(-1)?.text || '' })),
      how: 'Для кожного звернення запишіть чернетку: POST /api/rzs/comments/ai/draft {id, for, text, check, human}. Відповідь публічна, від імені постачальника. Лише факти з картки товару (сайт ecovent-expert.com.ua) — нічого не вигадувати. '
        + 'Без телефонів, e-mail і сторонніх посилань. check — що менеджеру перевірити перед відправкою (коротко). Сумнів або тема зі списку settings.human → human: true. Надсилає менеджер сам у кабінеті Розетки.',
    });
  });
  app.post('/api/rzs/comments/ai/draft', async (c) => {
    need(c, 'retail.edit');
    const b = await body(c);
    const r = await rowOf(b.id);
    if (String(b.for || '') !== r.buyer_at) throw fail(409, 'Покупець написав ще — візьміть звернення з черги заново.');
    const text = str(b.text, 3000);
    if (!text && !b.human) throw fail(400, 'Порожня чернетка.');
    const check = [str(b.check, 1000), CONTACT.test(text) ? 'у тексті є контакти або стороннє посилання — Розетка таке не пропускає.' : ''].filter(Boolean).join(' ');
    await db.run(`UPDATE rzs_comments SET ai_text = ?, ai_note = ?, ai_for = ?, ai_at = ?, ai_ask = '' WHERE id = ?`, [text, JSON.stringify({ check, human: !!b.human }), r.buyer_at, nowIso(), r.id]);
    return c.json({ ok: true });
  });

  return { waiting, asked: async () => (await db.get(`SELECT COUNT(*) AS n FROM rzs_comments WHERE state = 'wait' AND ai_ask != ''`))?.n || 0 };
}
