// Рітейл → Епіцентр: замовлення з PDF (електронний документообіг) і документи бухгалтера.
//  - PDF замовлення читає портал або бот у групі «Фінансові питання»: номер, точка (GLN), товари (штрихкод → код LP-CRM);
//  - запит «Сформуйте рахунок і накладну» йде в ту саму групу, що й закупівлі B2B (групу підключають у налаштуваннях B2B);
//  - бухгалтер відповідає PDF: покупець, сума й товари збіглися — файл одразу в замовленні, інакше бот перепитує кнопками;
//  - PDF без відповіді бот упізнає лише за точним збігом і теж питає. Чужі документи передає далі (модуль b2b).
import { fail, need, nowIso } from '../../core/common.js';
import { can } from '../../core/auth.js';
import { pdfText, parseBasDoc, parseEpcOrder, sameName, modelTokens } from '../../integrations/pdftext.js';

export const DOC = { order: 'Замовлення Епіцентру', invoice: 'Рахунок', waybill: 'Накладна' };
const NEED = ['invoice', 'waybill'];
const PART = 600 * 1024; // байтів у частині (рядок D1 — до 1 МБ, base64 додає третину)
const MAX_FILE = 5 * 1024 * 1024;
const KEEP_DAYS = 400; // документи потрібні довго: рекламації, звірки
const REMIND_MS = 5 * 60000;
const h = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const nf = new Intl.NumberFormat('uk-UA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const m2 = (n) => nf.format(Number(n) || 0);
const ua = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(d || '') ? d.split('-').reverse().join('.') : d || '');
const parse = (v, d) => { try { return v ? JSON.parse(v) : d; } catch { return d; } };
const eq = (a, b) => Math.abs(Number(a) - Number(b)) < 0.01;
const isPdf = (b) => b?.[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46;
export const toB64 = (bytes) => { let r = ''; for (let i = 0; i < bytes.length; i += 0x8000) r += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(r); };
const fromB64 = (v) => Uint8Array.from(atob(v), (ch) => ch.charCodeAt(0));

// Файл із браузера: { name, data (base64) } → { name, bytes }; лише PDF.
export function pdfOf(f) {
  const data = String(f?.data || '').replace(/^data:[^,]*,/, '');
  if (!data) throw fail(400, 'Додайте PDF-файл.');
  if (data.length > MAX_FILE * 1.4) throw fail(400, 'Файл завеликий (до 5 МБ).');
  let bytes;
  try { bytes = fromB64(data); } catch { throw fail(400, 'Файл пошкоджений — завантажте його ще раз.'); }
  if (!isPdf(bytes)) throw fail(400, 'Потрібен файл PDF.');
  return { bytes, name: String(f.name || 'document.pdf').replace(/[\\/:*?"<>|\r\n]+/g, '_').slice(0, 150) };
}

export function mountEprDocs(app, { db, services, onCleanup, orderOf, note, createOrder, pointsOf, epc }) {
  const tg = (method, body) => services.notify?.api(method, body);
  const finChat = async () => (await services.b2b?.finChat?.()) || '';
  const by = (u) => ({ get: (k) => (k === 'user' ? u : undefined) }); // дія не з браузера — «хто» для історії
  const whoTg = (f) => ({ name: `${[f?.first_name, f?.last_name].filter(Boolean).join(' ') || f?.username || 'Telegram'} (Telegram)` });

  // ================================================================ файли
  const FCOLS = 'id, order_id, kind, number, doc_date, total, name, size, created_by, created_at, printed_at, printed_by';
  const filesOf = (id) => db.all(`SELECT ${FCOLS} FROM epr_files WHERE order_id = ? ORDER BY id`, [id]);
  // Один файл кожного виду: новий замінює попередній.
  async function store(c, o, kind, { bytes, name }, doc = {}, how = '') {
    if (bytes.length > MAX_FILE) throw fail(400, 'Файл завеликий (до 5 МБ).');
    const old = await db.all(`SELECT id FROM epr_files WHERE order_id = ? AND kind = ?`, [o.id, kind]);
    const parts = Math.ceil(bytes.length / PART);
    const who = String(c.get('user')?.name || c.get('user')?.login || '').slice(0, 80);
    const r = await db.run(`INSERT INTO epr_files (order_id, kind, number, doc_date, total, name, size, parts, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [o.id, kind, String(doc?.number || '').slice(0, 40), doc?.date || '', doc?.total ?? null, name, bytes.length, parts, who, nowIso()]);
    const st = [];
    for (let n = 0; n < parts; n++) st.push([`INSERT INTO epr_file_parts (file_id, n, data) VALUES (?, ?, ?)`, [r.lastId, n, toB64(bytes.subarray(n * PART, (n + 1) * PART))]]);
    for (const f of old) st.push([`DELETE FROM epr_file_parts WHERE file_id = ?`, [f.id]], [`DELETE FROM epr_files WHERE id = ?`, [f.id]]);
    await db.batch(st);
    await note(c, await orderOf(o.id), 'file', `${old.length ? 'замінено' : 'додано'} файл: ${DOC[kind]}${doc?.number ? ` № ${doc.number}` : ''} «${name}»${how}`);
    return r.lastId;
  }
  async function bytesOf(id) {
    const f = await db.get(`SELECT * FROM epr_files WHERE id = ?`, [Number(id)]);
    if (!f) throw fail(404, 'Файл не знайдено — можливо, його замінили. Оновіть сторінку.');
    const list = (await db.all(`SELECT data FROM epr_file_parts WHERE file_id = ? ORDER BY n`, [f.id])).map((p) => fromB64(p.data));
    const out = new Uint8Array(list.reduce((t, x) => t + x.length, 0));
    let at = 0;
    for (const x of list) { out.set(x, at); at += x.length; }
    return { f, bytes: out };
  }
  onCleanup?.(async () => {
    const border = new Date(Date.now() - KEEP_DAYS * 86400000).toISOString();
    await db.batch([
      [`DELETE FROM epr_file_parts WHERE file_id IN (SELECT id FROM epr_files WHERE created_at < ?)`, [border]],
      [`DELETE FROM epr_files WHERE created_at < ?`, [border]],
      [`DELETE FROM epr_tg WHERE created_at < ?`, [new Date(Date.now() - 14 * 86400000).toISOString()]],
    ]);
  });

  // ================================================================ PDF замовлення
  // Товар рядка: запам'ятований вибір → код у штрихкоді (останні 5 цифр = [31452] у назві LP-CRM) → артикул у назві.
  // Код збігся, а модель у назвах різна — «check»: людина має підтвердити.
  async function matchLines(lines) {
    const cat = services.catalog;
    const brands = String((await cat?.brands?.()) || '').toLowerCase().split(/[,\s]+/).filter(Boolean);
    const saved = new Map((await db.all(`SELECT barcode, product_id FROM epr_barcodes WHERE barcode IN (SELECT value FROM json_each(?))`, [JSON.stringify(lines.map((l) => l.barcode).filter(Boolean))])).map((x) => [x.barcode, x.product_id]));
    const words = (l) => String(l.name).split(/\s+/).filter((w) => /[a-z]/i.test(w) && /\d/.test(w)).map((w) => cat?.normSku?.(w, brands.join(','))).filter((w) => w && w.length >= 5);
    const [mem, codes, skus] = await Promise.all([
      cat?.byIds?.([...saved.values()]) ?? [], cat?.byCode?.(lines.map((l) => l.barcode.slice(-5)).filter((x) => x.length === 5)) ?? [], cat?.bySkun?.(lines.flatMap(words)) ?? [],
    ]);
    const tok = (v) => new Set([...modelTokens(v)].filter((w) => !brands.includes(w)));
    return lines.map((l) => {
      const out = (p, how) => ({ ...l, how, product: p ? { id: String(p.id), name: p.name, sku: p.sku || p.code || '' } : null });
      const m = mem.find((p) => String(p.id) === String(saved.get(l.barcode)));
      if (m) return out(m, 'saved');
      const mine = tok(l.name);
      const like = (p) => [...tok(`${p.name} ${p.sku || ''}`)].some((w) => mine.has(w));
      const byC = codes.filter((p) => l.barcode && p.code === l.barcode.slice(-5));
      const good = byC.find(like);
      if (good) return out(good, 'barcode');
      const w = words(l);
      const byS = skus.filter((p) => w.includes(p.skun));
      if (byS.length && new Set(byS.map((p) => p.skun)).size === 1) return out(byS[0], 'sku');
      return byC[0] ? out(byC[0], 'check') : out(null, '');
    });
  }
  async function readOrder(bytes) {
    const p = parseEpcOrder(await pdfText(bytes, { tight: true }));
    if (!p) return null;
    const accs = await db.all(`SELECT * FROM epr_accounts WHERE active = 1 ORDER BY name`);
    const named = accs.filter((a) => p.seller && sameName(a.name.replace(/-/g, ' '), p.seller.replace(/-/g, ' ')));
    const acc = accs.length === 1 ? accs[0] : named.length === 1 ? named[0] : null;
    const point = acc && p.gln ? pointsOf(acc).find((x) => x.gln === p.gln) || null : null;
    const lines = await matchLines(p.lines);
    const sum = Math.round(lines.reduce((t, l) => t + l.price * l.qty, 0) * 100) / 100;
    const dup = await db.get(`SELECT id, status FROM epr_orders WHERE num = ?`, [p.num]);
    return {
      ...p, lines, sum, account_id: acc?.id || null, point, dup: dup || null,
      sum_ok: p.total != null && eq(sum, p.total), count_ok: lines.length > 0 && (p.count == null || p.count === lines.length),
    };
  }
  const sure = (r) => Boolean(r.account_id && r.point && r.sum_ok && r.count_ok && !r.dup && r.lines.every((l) => l.product && l.how !== 'check'));
  const itemsOf = (r) => r.lines.map((l) => ({ product_id: l.product.id, name: l.product.name, sku: l.product.sku, qty: l.qty, price: l.price, barcode: l.barcode }));

  app.post('/api/epr/pdf', async (c) => {
    need(c, 'retail.edit');
    const f = pdfOf(await c.req.json().catch(() => ({})));
    const r = await readOrder(f.bytes);
    if (!r) throw fail(400, 'Це не схоже на замовлення Епіцентру (або PDF — скан без тексту). Перевірте файл або заповніть замовлення вручну.');
    return c.json(r);
  });
  // PDF, який кинули в групу і який бот не зміг створити сам: менеджер відкриває його на порталі.
  app.get('/api/epr/tg/:id{[0-9]+}', async (c) => {
    need(c, 'retail.edit');
    const d = await db.get(`SELECT * FROM epr_tg WHERE id = ? AND act = 'new'`, [Number(c.req.param('id'))]);
    if (!d) throw fail(404, 'Посилання застаріло — завантажте PDF на порталі.');
    const bytes = await services.notify.download(d.file_id);
    const r = await readOrder(bytes);
    if (!r) throw fail(400, 'Не вдалося прочитати цей PDF — завантажте його на порталі.');
    return c.json({ ...r, tg_id: d.id, pdf: { name: d.name, data: toB64(bytes) } });
  });

  // ================================================================ запит у «Фінансові питання»
  function requestText(o, max = 3500) {
    const items = parse(o.products, []);
    const top = `🧾 <b>Сформуйте рахунок і накладну</b>\nЕпіцентр № <b>${h(o.num)}</b> від ${ua(o.num_date)}${o.delivery_date ? ` · поставка ${ua(o.delivery_date)}` : ''}\nНа: ${h(epc.orgName)}, ЄДРПОУ ${epc.edrpou}\n\n`;
    const end = `\n<b>Разом: ${m2(o.total)} грн</b> з ПДВ\n\n↩️ Надішліть обидва PDF <b>відповіддю на це повідомлення</b>`;
    let body = '';
    let n = 0;
    for (const p of items) {
      const line = `${h(String(p.name || `ID ${p.product_id}`).slice(0, 160))} — ${p.qty} шт × ${m2(p.price)}\n`;
      if ((top + body + line + end).length > max - 40) break;
      body += line; n++;
    }
    return `${top}${body}${n < items.length ? `…і ще ${items.length - n} поз. (усі — у PDF)\n` : ''}${end}`;
  }
  const setFin = (id, msg) => db.run(`UPDATE epr_orders SET fin_msg = ?, fin_at = ?, fin_done = 0, updated_at = ? WHERE id = ?`, [msg, nowIso(), nowIso(), id]);
  const missing = async (id) => { const have = new Set((await filesOf(id)).map((f) => f.kind)); return NEED.filter((k) => !have.has(k)); };
  async function request(c, id) {
    const o = await orderOf(id);
    if (o.status === 'cancelled') throw fail(400, 'Замовлення скасоване.');
    if (parse(o.products, []).length === 0) throw fail(400, 'Спершу додайте товари й ціни — вони потрібні для рахунку.');
    const chat = await finChat();
    if (!chat) throw fail(400, 'Групу «Фінансові питання» не підключено. Адміністратор робить це в налаштуваннях B2B.');
    const left = await missing(o.id);
    if (!left.length) throw fail(400, 'Рахунок і накладна вже є.');
    if (o.fin_at && Date.now() - Date.parse(o.fin_at) < REMIND_MS) throw fail(409, 'Запит щойно надіслано — нагадати можна за 5 хвилин.');
    if (o.fin_msg) {
      const m = await tg('sendMessage', { chat_id: chat, parse_mode: 'HTML', reply_to_message_id: o.fin_msg, allow_sending_without_reply: true,
        text: `⏰ Нагадування: Епіцентр № <b>${h(o.num)}</b>, ${m2(o.total)} грн\nЧекаємо: <b>${left.map((k) => DOC[k].toLowerCase()).join(' і ')}</b>\n\n↩️ Надішліть PDF відповіддю на це повідомлення` }).catch(() => null);
      if (!m?.message_id) throw fail(502, 'Telegram не прийняв нагадування. Спробуйте ще раз за хвилину.');
      await db.run(`UPDATE epr_orders SET fin_at = ? WHERE id = ?`, [nowIso(), o.id]);
      await note(c, o, 'invoice', `нагадано у «Фінансових питаннях»: ${left.map((k) => DOC[k].toLowerCase()).join(', ')}`);
      return;
    }
    const pdf = (await filesOf(o.id)).find((f) => f.kind === 'order');
    let msg = 0;
    if (pdf) {
      const { bytes } = await bytesOf(pdf.id);
      // підпис до файлу в Telegram — до 1000 знаків
      if (await services.notify.sendFile({ chatIds: [chat] }, { bytes, name: pdf.name, mime: 'application/pdf' }, requestText(o, 980))) msg = services.notify.lastFileMessage()?.id || 0;
    } else msg = (await tg('sendMessage', { chat_id: chat, text: requestText(o), parse_mode: 'HTML' }).catch(() => null))?.message_id || 0;
    if (!msg) throw fail(502, 'Не вдалося надіслати в «Фінансові питання». Перевірте, чи бот є в групі, і спробуйте ще раз.');
    await setFin(o.id, msg);
    await note(c, o, 'invoice', 'надіслано запит на рахунок і накладну у «Фінансові питання»');
  }
  app.post('/api/epr/orders/:id{[0-9]+}/fin-request', async (c) => {
    if (!can(c.get('user'), 'retail.edit') && !can(c.get('user'), 'docs.edit')) need(c, 'retail.edit');
    await request(c, c.req.param('id'));
    return c.json({ ok: true });
  });
  // Скасували замовлення — щоб бухгалтер не робив зайвого.
  async function cancelled(o) {
    const chat = o.fin_msg ? await finChat() : '';
    if (chat) await tg('sendMessage', { chat_id: chat, parse_mode: 'HTML', reply_to_message_id: o.fin_msg, allow_sending_without_reply: true, text: `✖️ Епіцентр № <b>${h(o.num)}</b> скасовано — рахунок і накладна не потрібні.` }).catch(() => 0);
  }

  // ================================================================ документ бухгалтера
  // Чим документ відрізняється від замовлення (порожньо — повний збіг). Ціна — з ПДВ або без нього.
  async function problems(o, doc) {
    const out = [];
    if (!doc) return ['не вдалося прочитати текст документа'];
    if (o.status === 'cancelled') out.push('замовлення скасоване');
    if (!doc.buyer || !sameName(epc.orgName, doc.buyer)) out.push(`покупець: <b>${h(doc.buyer || 'не вказано')}</b>, має бути ${h(epc.orgName)}`);
    if (doc.total == null || !eq(doc.total, o.total)) out.push(`сума: у документі <b>${doc.total == null ? '—' : m2(doc.total)}</b>, у замовленні <b>${m2(o.total)}</b>`);
    const left = parse(o.products, []).map((p) => ({ ...p }));
    if (!doc.items?.length) out.push('товари в документі не прочитано');
    else {
      for (const d of doc.items) {
        const same = left.filter((p) => Number(p.qty) === Number(d.qty) && (eq(p.price, d.price) || Math.abs(p.price / 1.2 - d.price) < 0.011));
        const t = modelTokens(d.name);
        const hit = same.find((p) => [...modelTokens(p.name)].some((w) => t.has(w))) || same[0];
        if (hit) left.splice(left.indexOf(hit), 1);
        else out.push(`${h(d.name.slice(0, 70))} — ${d.qty} шт × ${m2(d.price)}: такого рядка немає в замовленні`);
      }
      for (const p of left) out.push(`${h(String(p.name).slice(0, 70))} — ${p.qty} шт × ${m2(p.price)}: немає в документі`);
    }
    if (doc.number) {
      const dup = await db.get(`SELECT o.num FROM epr_files f JOIN epr_orders o ON o.id = f.order_id WHERE f.kind = ? AND f.number = ? AND f.order_id != ? AND substr(f.doc_date, 1, 4) = ? LIMIT 1`, [doc.kind, doc.number, o.id, String(doc.date || '').slice(0, 4)]);
      if (dup) out.push(`${DOC[doc.kind].toLowerCase()} № ${h(doc.number)} уже є в замовленні № ${h(dup.num)}`);
    }
    const has = await db.get(`SELECT number FROM epr_files WHERE order_id = ? AND kind = ? LIMIT 1`, [o.id, doc.kind]);
    if (has) out.push(`у замовленні вже є ${DOC[doc.kind].toLowerCase()}${has.number ? ` № ${h(has.number)}` : ''} — буде замінено`);
    return out;
  }
  // Обидва документи є — одне підсумкове повідомлення в групу.
  async function finish(id) {
    const o = await orderOf(id);
    if (!o.fin_msg || (await missing(id)).length) return;
    const claim = await db.run(`UPDATE epr_orders SET fin_done = 1 WHERE id = ? AND COALESCE(fin_done, 0) = 0`, [id]);
    const chat = claim.changes ? await finChat() : '';
    if (!chat) return;
    const f = await filesOf(id);
    const no = (k) => { const x = f.find((y) => y.kind === k); return x?.number ? ` № ${h(x.number)}` : ''; };
    await tg('sendMessage', { chat_id: chat, parse_mode: 'HTML', text: `✅ <b>Епіцентр № ${h(o.num)}:</b> рахунок${no('invoice')} і накладну${no('waybill')} додано${o.crm_id ? ` · LP-CRM № ${h(o.crm_id)}` : ''}.` }).catch(() => 0);
  }

  // Документ із порталу (бухгалтер надіслав інакше). Розбіжності не блокують, але показуються.
  app.post('/api/epr/orders/:id{[0-9]+}/files', async (c) => {
    need(c, 'retail.edit');
    const o = await orderOf(c.req.param('id'));
    const b = await c.req.json().catch(() => ({}));
    if (!NEED.includes(b.kind)) throw fail(400, 'Оберіть: рахунок чи накладна.');
    const f = pdfOf(b);
    const doc = parseBasDoc(await pdfText(f.bytes));
    if (doc && doc.kind !== b.kind) throw fail(400, `Це ${DOC[doc.kind].toLowerCase()}, а ви додаєте її як «${DOC[b.kind].toLowerCase()}». Перевірте файл.`);
    const bad = (await problems(o, doc)).filter((x) => !/буде замінено$/.test(x)).map((x) => x.replace(/<[^>]+>/g, ''));
    await store(c, o, b.kind, f, doc || {}, bad.length ? ` — розбіжності: ${bad.join('; ').slice(0, 300)}` : '');
    await finish(o.id);
    return c.json({ ok: true, problems: bad });
  });
  const canSee = (c) => { if (!can(c.get('user'), 'docs.view')) need(c, 'retail.view'); };
  app.get('/api/epr/files/:id{[0-9]+}', async (c) => {
    canSee(c);
    const { f, bytes } = await bytesOf(c.req.param('id'));
    return new Response(bytes, { headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(f.name)}`, 'Cache-Control': 'private, no-store' } });
  });
  app.post('/api/epr/files/:id{[0-9]+}/printed', async (c) => {
    canSee(c);
    const f = await db.get(`SELECT ${FCOLS} FROM epr_files WHERE id = ?`, [Number(c.req.param('id'))]);
    if (!f) throw fail(404, 'Файл не знайдено.');
    const who = String(c.get('user')?.name || c.get('user')?.login || '').slice(0, 80);
    await db.run(`UPDATE epr_files SET printed_at = ?, printed_by = ? WHERE id = ?`, [nowIso(), who, f.id]);
    const o = await orderOf(f.order_id);
    const what = { order: 'замовлення Епіцентру', invoice: 'рахунок', waybill: 'накладну' }[f.kind];
    await services.activity?.log(c, { area: 'nakl', act: 'print', text: `надруковано ${what}${f.number ? ` № ${f.number}` : ''}`, otype: 'epr', ref: `EPC-${o.num}`, refId: o.id, crm: o.crm_id, ttn: o.ttn, party: `Епіцентр · ${o.customer || o.num}`, total: o.total });
    return c.json({ ok: true });
  });

  // ================================================================ бот у групі
  const btn = (d, text, act, arg = '') => ({ text, callback_data: `ed:${d}:${act}${arg !== '' ? `:${arg}` : ''}` });
  const say = (chat, reply, text, keyboard) => tg('sendMessage', { chat_id: chat, text, parse_mode: 'HTML', disable_web_page_preview: true, reply_to_message_id: reply, allow_sending_without_reply: true, ...(keyboard ? { reply_markup: { inline_keyboard: keyboard } } : {}) }).catch(() => null);
  async function ask(chat, msg, act, extra) {
    const f = msg.document;
    const r = await db.run(`INSERT INTO epr_tg (chat_id, act, file_id, name, doc, order_id, reply_to, tg_name, state, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
      [chat, act, f.file_id, String(f.file_name || 'document.pdf').slice(0, 150), extra.doc ? JSON.stringify(extra.doc) : '', extra.order || null, msg.message_id, whoTg(msg.from).name, nowIso()]);
    return r.lastId;
  }

  async function proposeOrder(chat, msg, r, base) {
    if (r.dup) { await say(chat, msg.message_id, `Замовлення Епіцентру № <b>${h(r.num)}</b> уже є на порталі${r.dup.status === 'cancelled' ? ' (скасоване)' : ''}.`, [[{ text: 'Відкрити на порталі', url: `${base}/#/eprorders/${r.dup.id}` }]]); return; }
    const id = await ask(chat, msg, 'new', {});
    const ok = sure(r);
    const found = r.lines.filter((l) => l.product && l.how !== 'check').length;
    const warn = [
      !r.account_id && 'не визначено договір Епіцентру', !r.point && `точки з GLN ${h(r.gln || '—')} немає в списку`,
      found < r.lines.length && `не знайдено товарів: ${r.lines.length - found}`, !r.count_ok && 'прочитано не всі рядки', !r.sum_ok && 'сума рядків не збігається з підсумком',
    ].filter(Boolean);
    const m = await say(chat, msg.message_id, `📥 <b>Нове замовлення Епіцентру № ${h(r.num)}</b> від ${ua(r.num_date)}\nТочка: ${h(r.point ? [r.point.name, r.point.city?.name].filter(Boolean).join(', ') : r.place || '—')}\nТовари: знайдено ${found} з ${r.lines.length}\nСума: ${m2(r.total)} грн${r.sum_ok ? ', збігається' : ''}`
      + `${warn.length ? `\n\n⚠️ ${warn.join('; ')}.\nСтворіть на порталі — файл уже підставлено.` : ''}`,
    [...(ok ? [[btn(id, '✅ Створити і запросити документи', 'new')]] : []), [{ text: 'Відкрити на порталі', url: `${base}/#/eprorders/new/${id}` }], [btn(id, 'Не створювати', 'no')]]);
    await db.run(`UPDATE epr_tg SET msg_id = ? WHERE id = ?`, [m?.message_id || 0, id]);
  }
  // Повідомлення бота з пропозицією стає запитом бухгалтеру (PDF уже в групі).
  async function asRequest(d, o, c) {
    const text = requestText(o);
    let msg = d.msg_id;
    if (!msg || !(await tg('editMessageText', { chat_id: d.chat_id, message_id: msg, text, parse_mode: 'HTML' }).catch(() => null))) msg = (await say(d.chat_id, d.reply_to, text))?.message_id || 0;
    if (!msg) throw fail(502, 'Замовлення створено, але запит у групу не надіслано — натисніть «Запросити документи» в замовленні.');
    await setFin(o.id, msg);
    await note(c, await orderOf(o.id), 'invoice', 'запит на рахунок і накладну — у «Фінансових питаннях»');
  }
  // Замовлення з PDF створено на порталі за посиланням бота.
  async function fromTg(c, tgId, o, wantRequest) {
    const d = await db.get(`SELECT * FROM epr_tg WHERE id = ? AND act = 'new' AND state = 'pending'`, [Number(tgId)]);
    if (!d) return false;
    await db.run(`UPDATE epr_tg SET state = 'done', order_id = ? WHERE id = ?`, [o.id, d.id]);
    if (wantRequest) await asRequest(d, o, c);
    else if (d.msg_id) await tg('editMessageText', { chat_id: d.chat_id, message_id: d.msg_id, parse_mode: 'HTML', text: `✅ Епіцентр № <b>${h(o.num)}</b> — замовлення створено на порталі.` }).catch(() => 0);
    return true;
  }

  async function attach(c, o, d, kind, doc, bytes) {
    await store(c, o, kind, { bytes, name: d.name }, doc || {}, ' (група «Фінансові питання»)');
    if (d.reply_to) await tg('setMessageReaction', { chat_id: d.chat_id, message_id: d.reply_to, reaction: [{ type: 'emoji', emoji: '👌' }] }).catch(() => 0);
    if (d.msg_id) await tg('deleteMessage', { chat_id: d.chat_id, message_id: d.msg_id }).catch(() => 0);
    await finish(o.id);
  }

  // PDF у «Фінансових питаннях». done — оброблено тут; інакше файл (і вже прочитаний текст) забирає модуль b2b.
  async function tgFile(msg, base) {
    const chat = String(msg.chat.id);
    const f = msg.document;
    if (!f || !(/pdf/i.test(f.mime_type || '') || /\.pdf$/i.test(f.file_name || '')) || chat !== await finChat()) return {};
    const rm = msg.reply_to_message;
    const said = rm?.from?.is_bot ? String(rm.text || rm.caption || '') : '';
    if (/B2B-\d/.test(said)) return {};
    const no = /Епіцентр(?:у)? №\s*([0-9A-Za-zА-Яа-я-]+)/u.exec(said)?.[1];
    const o = rm?.from?.is_bot ? (no && await db.get(`SELECT * FROM epr_orders WHERE num = ?`, [no])) || await db.get(`SELECT * FROM epr_orders WHERE fin_msg = ? ORDER BY id DESC LIMIT 1`, [rm.message_id]) : null;
    if ((f.file_size || 0) > (o ? MAX_FILE : 1024 * 1024)) { if (o) await say(chat, msg.message_id, 'Файл завеликий (до 5 МБ).'); return o ? { done: true } : {}; }
    const bytes = await services.notify.download(f.file_id);
    if (!o) {
      const r = await readOrder(bytes);
      if (r) { await proposeOrder(chat, msg, r, base); return { done: true }; }
    }
    const text = await pdfText(bytes);
    const doc = parseBasDoc(text);
    if (o) {
      const bad = await problems(o, doc);
      if (doc && !bad.length) { await attach(by(whoTg(msg.from)), o, { chat_id: chat, reply_to: msg.message_id, name: String(f.file_name || 'document.pdf').slice(0, 150) }, doc.kind, doc, bytes); return { done: true }; }
      const id = await ask(chat, msg, 'doc', { doc, order: o.id });
      const m = await say(chat, msg.message_id, `⚠️ <b>${doc ? `${DOC[doc.kind]} № ${h(doc.number)}` : 'Документ'} — перевірте</b>\nЗамовлення Епіцентр № ${h(o.num)}\n${bad.map((x) => `• ${x}`).join('\n')}`,
        [...(doc ? [[btn(id, 'Прикріпити все одно', 'ok')]] : [[btn(id, 'Це рахунок', 'ok', 'invoice'), btn(id, 'Це накладна', 'ok', 'waybill')]]), [btn(id, 'Не той файл', 'no')]]);
      await db.run(`UPDATE epr_tg SET msg_id = ? WHERE id = ?`, [m?.message_id || 0, id]);
      return { done: true };
    }
    // Без відповіді на повідомлення: лише документ на Епіцентр з повним збігом — і з підтвердженням.
    if (doc && doc.buyer && sameName(epc.orgName, doc.buyer)) {
      const wait = await db.all(`SELECT * FROM epr_orders o WHERE status != 'cancelled' AND created_at > ? AND ABS(total - ?) < 0.01 AND NOT EXISTS (SELECT 1 FROM epr_files f WHERE f.order_id = o.id AND f.kind = ?) ORDER BY id DESC LIMIT 10`,
        [new Date(Date.now() - 60 * 86400000).toISOString(), doc.total ?? -1, doc.kind]);
      const fit = [];
      for (const x of wait) if (!(await problems(x, doc)).length) fit.push(x);
      if (fit.length) {
        const id = await ask(chat, msg, 'doc', { doc });
        const m = await say(chat, msg.message_id, `${DOC[doc.kind]} № <b>${h(doc.number)}</b> на ${m2(doc.total)} грн збігається із замовленням Епіцентру. Прикріпити?`,
          [...fit.slice(0, 6).map((x) => [btn(id, `✅ До № ${x.num} від ${ua(x.num_date)}`, 'to', x.id)]), [btn(id, 'Не прикріплювати', 'no')]]);
        await db.run(`UPDATE epr_tg SET msg_id = ? WHERE id = ?`, [m?.message_id || 0, id]);
        return { done: true };
      }
    }
    return { pre: { bytes, text } };
  }

  // Кнопки: лише адміністратор групи або працівник порталу з правом змінювати Рітейл.
  async function tgCallback(cq, user) {
    const m = /^ed:(\d+):(\w+)(?::(\w+))?$/.exec(String(cq.data || ''));
    const d = m && await db.get(`SELECT * FROM epr_tg WHERE id = ?`, [Number(m[1])]);
    if (!d || d.chat_id !== String(cq.message?.chat?.id)) return 'Застаріла кнопка.';
    const staff = !!user && can(user, 'retail.edit');
    if (!staff && !['creator', 'administrator'].includes((await tg('getChatMember', { chat_id: d.chat_id, user_id: cq.from?.id }).catch(() => null))?.status)) return 'Лише для адміністраторів.';
    const c = by(staff ? user : whoTg(cq.from));
    const claim = await db.run(`UPDATE epr_tg SET state = 'busy' WHERE id = ? AND state = 'pending'`, [d.id]);
    if (!claim.changes) return 'Уже оброблено.';
    const end = (state) => db.run(`UPDATE epr_tg SET state = ? WHERE id = ?`, [state, d.id]);
    try {
      if (m[2] === 'no') {
        await end('no');
        if (d.msg_id) await tg('deleteMessage', { chat_id: d.chat_id, message_id: d.msg_id }).catch(() => 0);
        return 'Гаразд';
      }
      const bytes = await services.notify.download(d.file_id);
      if (d.act === 'new' && m[2] === 'new') {
        const r = await readOrder(bytes);
        if (!r || !sure(r)) { await end('pending'); return r?.dup ? 'Це замовлення вже є на порталі.' : 'Дані змінилися — створіть на порталі.'; }
        const o = await createOrder(c, { account_id: r.account_id, num: r.num, num_date: r.num_date, delivery_date: r.delivery_date, gln: r.gln, point_id: r.point.id, products: itemsOf(r) }, ' з PDF у «Фінансових питаннях»');
        await end('done');
        await store(c, o, 'order', { bytes, name: d.name }, { number: r.num, date: r.num_date, total: r.total });
        await asRequest(d, await orderOf(o.id), c);
        return 'Замовлення створено';
      }
      if (d.act === 'doc' && ['ok', 'to'].includes(m[2])) {
        const doc = parse(d.doc, null);
        const o = await orderOf(m[2] === 'to' ? m[3] : d.order_id);
        const kind = doc?.kind || m[3];
        if (!NEED.includes(kind)) { await end('pending'); return 'Оберіть: рахунок чи накладна.'; }
        await attach(c, o, d, kind, doc, bytes);
        await end('done');
        return 'Прикріплено';
      }
      await end('pending');
      return '';
    } catch (e) {
      await db.run(`UPDATE epr_tg SET state = 'pending' WHERE id = ? AND state = 'busy'`, [d.id]);
      throw e;
    }
  }

  return { filesOf, store, request, cancelled, finish, fromTg, tgFile, tgCallback };
}
