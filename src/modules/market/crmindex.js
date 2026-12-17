// Індекс замовлень LP-CRM для «Знайти в LP-CRM»: номер → ТТН, телефон, статус.
// LP-CRM не вміє шукати за телефоном чи ТТН — лише віддає коди замовлень за статусом і датою, тому їх дані тримаємо тут.
// Оновлюється порціями, коли менеджер шукає (браузер повторює крок, поки не done), не частіше разу на FRESH_MS.
import { fail, nowIso, putSetting, kyivDay } from '../../core/common.js';
import { call, asList, getOrdersBatch } from '../../integrations/lpcrm.js';
import { ttnOf } from '../analytics/index.js';

export const INDEX_DAYS = 60; // за скільки днів шукаємо замовлення LP-CRM
// Нові: 3 «Новый», 60 «Ведеться переписка», 56 «Обработано менеджером», 11 «Принят» — ТТН у них ще можуть дописати.
const OPEN = [3, 60, 56, 11];
// 14 «Отправлен», 53 «Ожидает выкупа», 18 «Завершено», 54 «Відмова на пошті», 58 «Повернуто на склад».
export const INDEX_STATUSES = [...OPEN, 14, 53, 18, 54, 58];
const FRESH_MS = 10 * 60e3;
const LOCK_MS = 90e3;
const CALLS = 5; // запитів до LP-CRM за один крок
const STEP_MS = 15e3;
const LIST_LIMIT = 300; // більше LP-CRM може не віддати за раз — ділимо період навпіл
const KEY = 'mp_crm_index';
const LOCK = 'mp_crm_index_lock';
const J = JSON.stringify;
const addDays = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const span = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 864e5);

export function createCrmIndex({ db, fetchFn }) {
  const load = async () => { try { return JSON.parse((await db.get(`SELECT value FROM settings WHERE key = ?`, [KEY]))?.value || 'null'); } catch { return null; } };
  const save = (s) => putSetting(db, KEY, J(s));
  const view = (s) => ({ done: Boolean(s.done), left: s.units.length, orders: s.pending.length, read: s.read, warnings: s.warnings });

  async function start() {
    const to = kyivDay();
    const from = addDays(to, -INDEX_DAYS);
    return { at: nowIso(), done: false, units: INDEX_STATUSES.map((s) => ({ s, from, to })), pending: [], read: 0, warnings: [] };
  }

  // Список кодів одного статусу: у чергу — нові, зі зміненим статусом і відкриті без ТТН (її могли дописати).
  async function list(cr, s) {
    const u = s.units[0];
    const j = await call(fetchFn, cr.subdomain, cr.key, 'getOrdersIdByStatus', { status: String(u.s), date_start: u.from, date_end: u.to });
    const codes = j.status === 'ok' ? [...new Set(asList(j.data).map(String).filter(Boolean))] : [];
    if (j.status !== 'ok' && j.message && !/не знайден|не найден|нет |not found|відсутн/i.test(String(j.message))) s.warnings.push(`статус ${u.s}: ${String(j.message).slice(0, 120)}`);
    if (codes.length >= LIST_LIMIT && u.from < u.to) {
      const mid = addDays(u.from, Math.floor(span(u.from, u.to) / 2));
      s.units.splice(0, 1, { s: u.s, from: u.from, to: mid }, { s: u.s, from: addDays(mid, 1), to: u.to });
      return;
    }
    const known = codes.length
      ? new Map((await db.all(`SELECT code, status, ttn FROM mp_crm_index WHERE code IN (SELECT value FROM json_each(?))`, [J(codes)])).map((r) => [r.code, r])) : new Map();
    const queued = new Set(s.pending.map((x) => x[0]));
    for (const code of codes) {
      const k = known.get(code);
      if (!queued.has(code) && (!k || k.status !== u.s || (!k.ttn && OPEN.includes(u.s)))) s.pending.push([code, u.s]);
    }
    s.units.shift();
  }

  async function read(cr, s) {
    const part = s.pending.slice(0, 100);
    const st = new Map(part);
    const got = (await getOrdersBatch(fetchFn, cr, [...st.keys()])).filter((o) => st.has(String(o.order_id)));
    if (!got.length) s.warnings.push(`LP-CRM не віддала дані ${part.length} замовлень`);
    else {
      await db.run(`INSERT INTO mp_crm_index (code, status, day, ttn, phone)
        SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]'), json_extract(value, '$[4]') FROM json_each(?) WHERE true
        ON CONFLICT(code) DO UPDATE SET status = excluded.status, day = excluded.day, ttn = excluded.ttn, phone = excluded.phone
        WHERE status != excluded.status OR ttn != excluded.ttn OR phone != excluded.phone`,
      [J(got.map((o) => [String(o.order_id), st.get(String(o.order_id)), String(o.datetime || '').slice(0, 10) || kyivDay(), ttnOf(o), String(o.phone || '').replace(/\D/g, '').slice(-9)]))]);
    }
    s.read += got.length;
    s.pending = s.pending.slice(part.length);
  }

  // Один крок. done — індекс свіжий; busy — його саме оновлює інший менеджер.
  async function step(cr) {
    let s = await load();
    const now = Date.now();
    if (s?.done && now - Date.parse(s.at) < FRESH_MS) return view(s);
    const lock = await db.run(`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE settings.value < ?`,
      [LOCK, new Date(now + LOCK_MS).toISOString(), new Date(now).toISOString()]);
    if (!lock.changes) return { done: false, busy: true, left: s?.units?.length || 0, orders: s?.pending?.length || 0, read: s?.read || 0, warnings: [] };
    try {
      s = await load(); // поки брали бронь, інший крок міг просунутися
      // незавершене оновлення, кинуте понад годину тому, починаємо заново
      if (!s || (s.done ? now - Date.parse(s.at) >= FRESH_MS : now - Date.parse(s.at) > 3600e3)) s = await start();
      try {
        for (let i = 0; i < CALLS && Date.now() - now < STEP_MS && (s.units.length || s.pending.length); i++) {
          if (s.units.length && s.pending.length < 100) await list(cr, s); else await read(cr, s);
        }
      } catch (e) {
        if (!e.pending) throw fail(502, e.message);
      } finally {
        if (!s.units.length && !s.pending.length && !s.done) Object.assign(s, { done: true, at: nowIso() });
        await save(s);
      }
      return view(s);
    } finally { await putSetting(db, LOCK, ''); }
  }

  const codesFor = (ttns, phones) => db.all(`SELECT code FROM mp_crm_index WHERE ttn IN (SELECT value FROM json_each(?)) UNION SELECT code FROM mp_crm_index WHERE phone IN (SELECT value FROM json_each(?))`, [J(ttns), J(phones)]);
  const cleanup = () => db.run(`DELETE FROM mp_crm_index WHERE day < ?`, [addDays(kyivDay(), -INDEX_DAYS - 10)]);
  return { step, codesFor, cleanup };
}
