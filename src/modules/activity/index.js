// Модуль «Історія обробки»: що, коли й хто робив із замовленням на порталі — накладні ФОП, рітейл Розетки, B2B,
// маркетплейси, маркування Нової пошти, рахунки, перевірка. Один журнал (order_log), згрупований за замовленням.
//  - модулі пишуть дію через services.activity.log(хто, {...}) — запис ніколи не ламає саму дію;
//  - версії накладних, історія B2B й адресний забір уже мають свої журнали — звідти переносимо (sync.js).
import { fail, need, nowIso, kyivDay } from '../../core/common.js';
import { accessOf, can } from '../../core/auth.js';
import { syncSources, relink, past, insertFrom } from './sync.js';

export const KEEP_DAYS = 90;
const PAST_DAYS = 30;
// Види дій (фільтр «Дія» і позначки в списку).
export const ACTS = {
  print: 'Друк', open: 'Відкрито', edit: 'Зміни', create: 'Створено', confirm: 'Підтверджено', ttn: 'ТТН', crm: 'LP-CRM', status: 'Статус', cancel: 'Скасовано',
  pay: 'Оплата', file: 'Файли', pickup: 'Адресний забір', invoice: 'Рахунок', return: 'Повернення', call: 'Дзвінок', review: 'Відгук', msg: 'Повідомлення', check: 'Перевірка',
};
export const TYPES = { fop: 'Накладна ФОП', b2b: 'B2B', rzs: 'Рітейл (Розетка)', epr: 'Рітейл (Епіцентр)', mp: 'Маркетплейси' };
// Що саме надруковано (колонка «Склад: друк»): маркування, накладна чи документи до посилки — за текстом дії «Друк».
const PRINTS = ['mark', 'inv', 'doc'];
const PRINT_KIND = `CASE WHEN l.act != 'print' THEN '' WHEN l.text LIKE 'надруковано маркування%' THEN 'mark' WHEN l.text LIKE 'надруковано накладну%' OR l.text LIKE 'накладна —%' THEN 'inv' ELSE 'doc' END`;
// Друк маркування й документів записується з цього часу (накладні — і раніше): для давніших замовлень «не друкували» стверджувати не можна.
const PRINTS_SINCE = '2026-12-18T14:31:00.000Z';
const AREAS = ['nakl', 'np', 'rah', 'rzs', 'b2b', 'mp', 'chk'];
const str = (v, n) => String(v ?? '').trim().slice(0, n);
const ago = (d) => new Date(Date.now() - d * 86400000).toISOString();

export function mountActivity(app, { db, onCleanup = () => {}, onCron = () => {}, shared = {} }) {
  onCleanup(() => db.run(`DELETE FROM order_log WHERE at < ?`, [ago(KEEP_DAYS)]));

  // by: користувач, контекст запиту (c) або null — дію зробив сам портал.
  // e: { area, act, text, otype, crm, ref, refId, party, total, ttn, fop, shop, once } ; once — не частіше разу на добу для цієї людини.
  const EVENT = `SELECT ? AS at, ? AS area, ? AS act, ? AS text, ? AS user_name, ? AS auto, ? AS otype, ? AS crm, ? AS ref, ? AS ref_id, ? AS party, ? AS total, ? AS ttn, ? AS fop, ? AS shop, ? AS src`;
  async function logMany(by, list) {
    try {
      const u = typeof by?.get === 'function' ? by.get('user') : by;
      const who = str(u?.name || u?.login, 80);
      const at = nowIso();
      const st = [];
      for (const e of list) {
        if (!AREAS.includes(e.area) || !ACTS[e.act]) continue;
        const crm = /^\d{1,20}$/.test(String(e.crm ?? '').trim()) ? String(e.crm).trim() : '';
        const ref = str(e.ref, 60);
        const ttn = str(e.ttn, 60).replace(/\s/g, '');
        const otype = TYPES[e.otype] ? e.otype : 'fop';
        const src = e.once ? `once:${who}:${crm || ref || ttn}:${e.act}:${str(e.once, 80)}:${kyivDay()}` : null;
        st.push([insertFrom(EVENT, 'shop', 'fop'), [at, e.area, e.act, str(e.text, 600), who, u ? 0 : 1, otype, crm, ref, str(e.refId, 60), str(e.party, 200), Number(e.total) || 0, ttn, str(e.fop, 120), str(e.shop, 40), src]]);
        // дії, записані до появи № LP-CRM, — у той самий рядок історії
        if (crm && ref) st.push([`UPDATE order_log SET crm_id = ?, okey = ? WHERE ref = ? AND otype = ? AND crm_id = ''`, [crm, crm, ref, otype]]);
      }
      if (st.length) await db.batch(st);
    } catch (e) { console.error('activity', e?.message || e); } // історія не повинна ламати роботу
  }
  const log = (by, e) => logMany(by, [e]);

  async function sync() {
    const since = ago(PAST_DAYS);
    const r = await syncSources(db, since);
    if (!r.past) await past(db, since);
    return r;
  }
  onCron('history', 'Історія обробки: зібрати дії з усіх розділів', async () => {
    const r = await sync();
    if (Date.now() - (shared.relinkAt || 0) > 3600e3) {
      const claim = await db.run(`INSERT INTO order_log_pos (src, pos) VALUES ('relink', ?) ON CONFLICT(src) DO UPDATE SET pos = excluded.pos WHERE pos < ?`, [Date.now(), Date.now() - 3600e3]);
      shared.relinkAt = Date.now();
      if (claim.changes) { await relink(db, ago(PAST_DAYS)); r.relinked = true; }
    }
    return r;
  });

  // Що бачить користувач: внутрішні дії розділу — лише з доступом до нього (друк і накладні — усі працівники).
  function visible(u, a = 'l') {
    const w = [];
    const p = [];
    if (!can(u, 'b2b.view') && !can(u, 'b2b.admin')) w.push(`${a}.area != 'b2b'`);
    if (!can(u, 'retail.view')) w.push(`${a}.area != 'rzs'`);
    if (!can(u, 'users')) w.push(`${a}.area != 'chk'`);
    if (!can(u, 'market.view')) w.push(`${a}.area != 'mp'`);
    else {
      const shops = accessOf(u)?.shops;
      if (shops) { w.push(`(${a}.shop = '' OR ${a}.shop IN (SELECT value FROM json_each(?)))`); p.push(JSON.stringify(shops)); }
    }
    return { w, p };
  }
  const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
  // Початок доби за Києвом у UTC.
  const dayStart = (day) => {
    const t = Date.parse(`${day}T00:00:00Z`);
    for (const h of [2, 3]) if (kyivDay(new Date(t - h * 3600e3)) === day && kyivDay(new Date(t - h * 3600e3 - 1)) !== day) return new Date(t - h * 3600e3).toISOString();
    return new Date(t - 2 * 3600e3).toISOString();
  };
  const nextDay = (day) => new Date(Date.parse(`${day}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
  // Пошук у SQLite чутливий до регістру кирилиці — шукаємо як ввели, малими й з великої. instr, а не LIKE: у D1 шаблон LIKE — до 50 байтів.
  const variants = (q) => [...new Set([q, q.toLowerCase(), q.toLowerCase().replace(/(^|[\s-])(\p{L})/gu, (m, a, b) => a + b.toUpperCase()), q.toUpperCase()])];

  app.get('/api/activity', async (c) => {
    need(c, 'docs.view');
    const u = c.get('user');
    const f = (k, n = 80) => str(c.req.query(k), n);
    const page = Math.max(0, Number(c.req.query('page')) || 0);
    const SIZE = 100;
    // свіжі дії B2B й накладних — одразу, не чекаючи розкладу
    if (!page) await sync().catch((e) => console.error('activity sync', e?.message || e));
    const from = isDay(f('from')) ? dayStart(f('from')) : ago(PAST_DAYS);
    const to = isDay(f('to')) ? dayStart(nextDay(f('to'))) : '9999';
    const v = visible(u);
    const base = [`l.at >= ?`, `l.at < ?`, ...v.w];
    const baseP = [from, to, ...v.p];
    const having = [];
    const hp = [];
    if (f('user')) { having.push(`SUM(l.user_name = ?) > 0`); hp.push(f('user')); }
    if (ACTS[f('act')]) { // разом із менеджером — саме ця людина зробила цю дію
      having.push(`SUM(l.act = ?${f('user') ? ' AND l.user_name = ?' : ''}) > 0`); hp.push(f('act'), ...(f('user') ? [f('user')] : []));
    }
    if (f('fop', 120)) { having.push(`SUM(l.fop = ?) > 0`); hp.push(f('fop', 120)); }
    const pk = f('print');
    if (PRINTS.includes(pk) || pk === 'any') { // разом із менеджером — друкувала саме ця людина
      having.push(`SUM(${pk === 'any' ? `l.act = 'print'` : `${PRINT_KIND} = ?`}${f('user') ? ' AND l.user_name = ?' : ''}) > 0`);
      hp.push(...(pk === 'any' ? [] : [pk]), ...(f('user') ? [f('user')] : []));
    } else if (pk === 'none') having.push(`l.okey NOT IN (SELECT x.okey FROM order_log x WHERE x.act = 'print')`);
    const TYPE = `CASE WHEN SUM(l.otype = 'b2b') > 0 THEN 'b2b' WHEN SUM(l.otype = 'rzs') > 0 THEN 'rzs' WHEN SUM(l.otype = 'epr') > 0 THEN 'epr' WHEN SUM(l.otype = 'mp') > 0 THEN 'mp' ELSE 'fop' END`;
    if (TYPES[f('type')]) { having.push(`${TYPE} = ?`); hp.push(f('type')); }
    const q = f('q', 60).replace(/^№\s*/, '');
    if (q) {
      const or = [];
      const qp = [];
      const num = q.replace(/\s/g, '');
      or.push('instr(s.okey, ?) > 0', 'instr(s.ref, ?) > 0', 'instr(s.ttn, ?) > 0'); qp.push(num, q, num);
      for (const x of variants(q)) { or.push('instr(s.party, ?) > 0'); qp.push(x); }
      base.push(`l.okey IN (SELECT s.okey FROM order_log s WHERE s.at >= ? AND (${or.join(' OR ')}))`); baseP.push(from, ...qp);
    }
    const rows = await db.all(`WITH g AS (
        SELECT l.okey, MAX(l.at) AS last_at, MIN(l.at) AS first_at, COUNT(*) AS n, ${TYPE} AS type, GROUP_CONCAT(DISTINCT l.user_name) AS users, GROUP_CONCAT(DISTINCT l.act) AS acts,
          SUM(l.act = 'print') AS prints, MAX(l.crm_id) AS crm_id, MAX(l.ref) AS ref, MAX(l.ttn) AS ttn, MAX(l.party) AS party, MAX(l.total) AS total, MAX(l.fop) AS fop, MAX(l.shop) AS shop
        FROM order_log l WHERE ${base.join(' AND ')} GROUP BY l.okey ${having.length ? `HAVING ${having.join(' AND ')}` : ''})
      SELECT g.*, (SELECT COUNT(*) FROM g) AS orders, (SELECT l.user_name || '|' || l.auto || '|' || l.text FROM order_log l WHERE l.okey = g.okey AND l.at = g.last_at ${v.w.map((x) => `AND ${x}`).join(' ')} ORDER BY l.id DESC LIMIT 1) AS last
      FROM g ORDER BY last_at DESC LIMIT ${SIZE} OFFSET ?`, [...baseP, ...hp, ...v.p, page * SIZE]);
    // Друк — за весь час, а не лише за обраний період: надруковане вчора не повинно виглядати ненадрукованим сьогодні.
    const pr = rows.length ? await db.all(`SELECT l.okey, ${PRINT_KIND} AS kind, l.user_name AS user, COUNT(*) AS n, MAX(l.at) AS at, MIN(l.at) AS first FROM order_log l
      WHERE l.okey IN (SELECT value FROM json_each(?)) ${v.w.map((x) => `AND ${x}`).join(' ')} GROUP BY l.okey, kind, l.user_name ORDER BY at DESC`, [JSON.stringify(rows.map((r) => r.okey)), ...v.p]) : [];
    const printed = new Map();
    for (const { okey, first, ...x } of pr) {
      const o = printed.get(okey) || printed.set(okey, { list: [], first }).get(okey);
      if (first < o.first) o.first = first;
      if (x.kind) o.list.push(x);
    }
    return c.json({
      total: rows[0]?.orders || 0, page, size: SIZE, acts: ACTS, types: TYPES,
      rows: rows.map(({ orders, last, users, acts, ...r }) => {
        const [by, auto, ...t] = String(last || '').split('|');
        const p = printed.get(r.okey);
        return { ...r, printed: p?.list || [], prints_known: !!p && p.first >= PRINTS_SINCE, users: String(users || '').split(',').filter(Boolean), acts: String(acts || '').split(',').filter(Boolean), last_by: by, last_auto: auto === '1', last_text: t.join('|') };
      }),
    });
  });

  // Менеджери для фільтра: скільки замовлень обробив кожен за період.
  app.get('/api/activity/users', async (c) => {
    need(c, 'docs.view');
    const v = visible(c.get('user'));
    const day = (k) => (isDay(c.req.query(k)) ? c.req.query(k) : '');
    return c.json(await db.all(`SELECT l.user_name AS name, COUNT(DISTINCT l.okey) AS orders, COUNT(*) AS actions FROM order_log l
      WHERE l.at >= ? AND l.at < ? AND l.user_name != '' ${v.w.map((x) => `AND ${x}`).join(' ')} GROUP BY l.user_name ORDER BY orders DESC LIMIT 200`,
    [day('from') ? dayStart(day('from')) : ago(PAST_DAYS), day('to') ? dayStart(nextDay(day('to'))) : '9999', ...v.p]));
  });

  // Усі дії одного замовлення (разом із тими, що були під іншим номером — до передачі в LP-CRM).
  app.get('/api/activity/order', async (c) => {
    need(c, 'docs.view');
    const key = str(c.req.query('key'), 80);
    if (!key) throw fail(400, 'Вкажіть замовлення.');
    const v = visible(c.get('user'));
    const rows = await db.all(`SELECT l.id, l.at, l.area, l.act, l.text, l.user_name, l.auto, l.otype, l.crm_id, l.ref, l.ref_id, l.party, l.total, l.ttn, l.fop, l.shop, l.src FROM order_log l
      WHERE (l.okey = ? OR (l.ref != '' AND l.ref IN (SELECT x.ref FROM order_log x WHERE x.okey = ? AND x.ref != ''))) ${v.w.map((x) => `AND ${x}`).join(' ')}
      ORDER BY l.at DESC, l.id DESC LIMIT 500`, [key, key, ...v.p]);
    return c.json({ key, acts: ACTS, rows: rows.map(({ src, ...r }) => ({ ...r, version_id: /^ver:\d+$/.test(src || '') ? Number(src.slice(4)) : 0 })) });
  });

  return { log, logMany, sync };
}
