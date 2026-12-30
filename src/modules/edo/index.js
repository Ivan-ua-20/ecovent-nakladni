// Документообіг (пробний, лише власник): документи PDF і підпис файлом КЕП.
// Підпис створюється й перевіряється в браузері (public/core/kep-worker.js, public/vendor/kep.js): ключ і пароль на сервер
// не передаються. Сервер зберігає документ, готові підписи й журнал та пересилає запити надавачам КЕП (сертифікат, позначка
// часу, стан сертифіката) — лише на адреси з державного переліку (cas.js): браузер напряму до них звернутися не може.
import { fail, need, nowIso, userName } from '../../core/common.js';
import { CAS } from './cas.js';

export const KIND = { invoice: 'Рахунок', waybill: 'Видаткова накладна', contract: 'Договір', act: 'Акт', return: 'Повернення', letter: 'Лист', other: 'Інший документ' };
const MAX_FILE = 5 * 1024 * 1024;
const MAX_SIGN = 200 * 1024;
const PART = 600 * 1024; // у base64 ≈ 800 КБ — менше за обмеження рядка D1
const MAX_URLS = 12;
// Стан сертифікатів самих надавачів і позначок часу підтверджують державні центри.
const HOSTS = new Set([...CAS.flatMap((c) => c.hosts), 'czo.gov.ua', 'zc.bank.gov.ua', 'acskidd.gov.ua']);
const MIME = { cmp: 'application/octet-stream', tsp: 'application/timestamp-query', ocsp: 'application/ocsp-request' };

const toB64 = (bytes) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
const fromB64 = (s) => Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0));
const b64Field = (v, max, what) => {
  const s = String(v || '');
  if (!s || s.length > max * 1.4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(s)) throw fail(400, `${what}: дані пошкоджено. Спробуйте ще раз.`);
  try { return fromB64(s); } catch { throw fail(400, `${what}: дані пошкоджено. Спробуйте ще раз.`); }
};
const text = (v, n) => String(v ?? '').replace(/[\u0000-\u001f\s]+/g, ' ').trim().slice(0, n);

// Адреса надавача: лише http(s), без порту, логіна й інших хостів, ніж у переліку.
export function caUrl(raw) {
  let u;
  try { u = new URL(/^https?:\/\//i.test(raw) ? raw : `http://${raw}`); } catch { return null; }
  if (!/^https?:$/.test(u.protocol) || u.port || u.username || u.password || !HOSTS.has(u.hostname)) return null;
  return u.href;
}

export function mountEdo(app, { db, fetchFn }) {
  const log = (id, c, t) => [`INSERT INTO edo_events (doc_id, at, who, text) VALUES (?, ?, ?, ?)`, [id, nowIso(), userName(c), t]];
  const docOf = async (c) => {
    const d = await db.get(`SELECT * FROM edo_docs WHERE id = ? AND deleted_at = ''`, [c.req.param('id')]);
    if (!d) throw fail(404, 'Документ не знайдено. Оновіть сторінку.');
    return d;
  };

  app.get('/api/edo/docs', async (c) => {
    need(c, 'edo');
    const rows = await db.all(`SELECT d.id, d.title, d.kind, d.name, d.size, d.source, d.created_by, d.created_at,
      (SELECT COUNT(*) FROM edo_signs s WHERE s.doc_id = d.id) AS signs,
      (SELECT GROUP_CONCAT(s.signer, ', ') FROM edo_signs s WHERE s.doc_id = d.id) AS signers
      FROM edo_docs d WHERE d.deleted_at = '' ORDER BY d.id DESC LIMIT 200`);
    return c.json({ rows, kinds: KIND });
  });

  // Рахунки й накладні із закупівель B2B, які можна взяти на підпис (файл бере браузер звичайним маршрутом B2B).
  app.get('/api/edo/sources', async (c) => {
    need(c, 'edo');
    const rows = await db.all(`SELECT f.id, f.kind, f.name, f.size, f.created_at, f.order_id, o.invoice_no, o.waybill_no, p.name AS partner
      FROM b2b_files f JOIN b2b_orders o ON o.id = f.order_id LEFT JOIN b2b_partners p ON p.id = o.partner_id
      WHERE f.kind IN ('invoice', 'waybill') AND (f.mime LIKE '%pdf%' OR LOWER(f.name) LIKE '%.pdf') ORDER BY f.id DESC LIMIT 60`);
    return c.json({ rows });
  });

  app.post('/api/edo/docs', async (c) => {
    need(c, 'edo');
    if (Number(c.req.header('content-length')) > MAX_FILE) throw fail(400, 'Файл завеликий (до 5 МБ).');
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    if (!bytes.length) throw fail(400, 'Порожній файл.');
    if (bytes.length > MAX_FILE) throw fail(400, 'Файл завеликий (до 5 МБ).');
    if (String.fromCharCode(...bytes.subarray(0, 5)) !== '%PDF-') throw fail(400, 'Потрібен файл PDF. Документ Word спершу збережіть як PDF.');
    let name = 'document.pdf';
    try { name = decodeURIComponent(c.req.header('x-file-name') || name); } catch { /* лишаємо типову назву */ }
    name = text(name.replace(/[\\/:*?"<>|]+/g, '_'), 150) || 'document.pdf';
    const q = c.req.query();
    const kind = KIND[q.kind] ? q.kind : 'other';
    const title = text(q.title, 200) || name.replace(/\.pdf$/i, '');
    const sha = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((x) => x.toString(16).padStart(2, '0')).join('');
    const same = await db.get(`SELECT id, title FROM edo_docs WHERE sha256 = ? AND deleted_at = '' LIMIT 1`, [sha]);
    if (same) throw Object.assign(fail(409, `Цей файл уже додано: «${same.title}».`), { extra: { id: same.id } });
    const parts = Math.ceil(bytes.length / PART);
    const r = await db.run(`INSERT INTO edo_docs (title, kind, name, size, parts, sha256, source, source_ref, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [title, kind, name, bytes.length, parts, sha, text(q.source, 150), text(q.ref, 40), userName(c), nowIso()]);
    const st = [];
    for (let n = 0; n < parts; n++) st.push([`INSERT INTO edo_doc_parts (doc_id, n, data) VALUES (?, ?, ?)`, [r.lastId, n, toB64(bytes.subarray(n * PART, (n + 1) * PART))]]);
    try { await db.batch([...st, log(r.lastId, c, 'Документ додано')]); }
    catch (e) { await db.run(`DELETE FROM edo_docs WHERE id = ?`, [r.lastId]).catch(() => 0); throw e; }
    return c.json({ id: r.lastId });
  });

  app.get('/api/edo/docs/:id', async (c) => {
    need(c, 'edo');
    const d = await docOf(c);
    const signs = await db.all(`SELECT id, p7s, serial, created_by, created_at FROM edo_signs WHERE doc_id = ? ORDER BY id`, [d.id]);
    const events = await db.all(`SELECT at, who, text FROM edo_events WHERE doc_id = ? ORDER BY id DESC LIMIT 100`, [d.id]);
    // Наші коди: ФОПи порталу і кабінети Нової пошти (там є й ТОВ) — щоб показати, від кого саме підпис.
    const ours = await db.all(`SELECT short_name AS name, ipn AS code FROM fops WHERE COALESCE(ipn, '') != '' UNION SELECT short_name, ipn FROM inv_fops WHERE COALESCE(ipn, '') != ''
      UNION SELECT name, TRIM(sender_code) FROM np_accounts WHERE COALESCE(sender_code, '') != ''`);
    return c.json({ doc: { ...d, kind_name: KIND[d.kind] || KIND.other }, signs, events, ours });
  });

  app.get('/api/edo/docs/:id/file', async (c) => {
    need(c, 'edo');
    const d = await docOf(c);
    const parts = await db.all(`SELECT data FROM edo_doc_parts WHERE doc_id = ? ORDER BY n`, [d.id]);
    if (parts.length !== d.parts) throw fail(500, 'Файл документа збережено не повністю. Додайте документ ще раз.');
    const out = new Uint8Array(d.size);
    let off = 0;
    for (const p of parts) { const b = fromB64(p.data); out.set(b, off); off += b.length; }
    return new Response(out, { headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(d.name)}`, 'Cache-Control': 'private, no-store' } });
  });

  // Готовий підпис з браузера. sha256 — відбиток того, що браузер підписав: має збігатися з нашим файлом.
  app.post('/api/edo/docs/:id/signs', async (c) => {
    need(c, 'edo');
    const d = await docOf(c);
    const b = await c.req.json().catch(() => ({}));
    if (b.sha256 !== d.sha256) throw fail(409, 'Підписано не той файл, що на порталі. Оновіть сторінку й підпишіть ще раз.');
    const p7s = b64Field(b.p7s, MAX_SIGN, 'Підпис');
    if (p7s[0] !== 0x30) throw fail(400, 'Підпис: дані пошкоджено. Спробуйте ще раз.');
    const serial = text(b.serial, 80).toLowerCase();
    if (!/^[0-9a-f]+$/.test(serial)) throw fail(400, 'У підписі немає номера сертифіката.');
    const signer = text(b.signer, 200);
    const r = await db.run(`INSERT INTO edo_signs (doc_id, p7s, serial, signer, code, issuer, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(doc_id, serial) DO NOTHING`,
      [d.id, toB64(p7s), serial, signer, text(b.code, 20), text(b.issuer, 200), userName(c), nowIso()]);
    if (!r.changes) throw fail(409, 'Цим ключем документ уже підписано.');
    await db.batch([log(d.id, c, `Підписано КЕП: ${signer || 'без імені'}`)]);
    return c.json({ ok: true });
  });

  // Прибрати зі списку: файл і підписи лишаються в базі.
  app.delete('/api/edo/docs/:id', async (c) => {
    need(c, 'edo');
    const d = await docOf(c);
    await db.batch([[`UPDATE edo_docs SET deleted_at = ? WHERE id = ?`, [nowIso(), d.id]], log(d.id, c, 'Документ прибрано зі списку')]);
    return c.json({ ok: true });
  });

  app.get('/api/edo/cas', (c) => { need(c, 'edo'); return c.json({ rows: CAS.map((x) => ({ name: x.name, cmp: x.cmp })) }); });

  // Запит надавачам КЕП. Містить лише відбитки й відкриті дані: ні документа, ні ключа, ні пароля.
  app.post('/api/edo/ca', async (c) => {
    need(c, 'edo');
    const b = await c.req.json().catch(() => ({}));
    if (!MIME[b.kind]) throw fail(400, 'Невідомий запит до надавача.');
    const data = b64Field(b.data, 4096, 'Запит до надавача');
    const urls = (Array.isArray(b.urls) ? b.urls : []).map((x) => caUrl(String(x)));
    if (!urls.length || urls.length > MAX_URLS) throw fail(400, `За один раз — від 1 до ${MAX_URLS} надавачів.`);
    if (urls.some((u) => !u)) throw fail(400, 'Цього надавача немає в державному переліку.');
    const results = await Promise.all(urls.map(async (u) => {
      try {
        const r = await fetchFn(u, { method: 'POST', headers: { 'Content-Type': MIME[b.kind] }, body: data, redirect: 'manual', signal: AbortSignal.timeout(b.kind === 'cmp' ? 5000 : 10000) });
        if (!r.ok) return null;
        const out = new Uint8Array(await r.arrayBuffer());
        return out.length && out.length <= 256 * 1024 ? toB64(out) : null;
      } catch (e) { if (e.pending) throw e; return null; }
    }));
    return c.json({ results });
  });

  return {};
}
