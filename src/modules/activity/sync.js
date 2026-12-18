// Перенесення в журнал обробки того, що вже записано в інших місцях: версії накладних, історія замовлень B2B, адресний забір.
// Кожне джерело читається порціями за id (order_log_pos), src не дає записати двічі. Так історія B2B не залежить від того,
// з якого місця в коді її записали. past() — один раз: дії за останні 30 днів, час яких зберігся в самих замовленнях.
const PART = 400;
const ISO = `strftime('%Y-%m-%dT%H:%M:%S.000Z', `;

// № LP-CRM за ТТН — з індексу прийнятих замовлень.
export const crmByTtn = (ttn) => `(SELECT CASE WHEN json_valid(oi.data) THEN CAST(json_extract(oi.data, '$.id') AS TEXT) END FROM order_keys ok JOIN orders_index oi ON oi.code = ok.code WHERE ok.k = ${ttn} AND ${ttn} != '' LIMIT 1)`;

const B2B_ACT = `CASE
  WHEN l.action LIKE 'створено ТТН%' OR l.action LIKE 'ТТН %' OR l.action LIKE 'видалено ТТН%' THEN 'ttn'
  WHEN l.action LIKE '%LP-CRM%' THEN 'crm'
  WHEN l.action LIKE '%скасува%' OR l.action LIKE 'скасовано%' THEN 'cancel'
  WHEN l.action LIKE 'оплачено%' OR l.action LIKE 'частково оплачено%' OR l.action LIKE '%«Оплачено»%' OR l.action LIKE '%платіж%' OR l.action LIKE 'оплату%' THEN 'pay'
  WHEN l.action LIKE '%файл%' OR l.action LIKE 'документ:%' OR l.action LIKE 'маркування%' THEN 'file'
  WHEN l.action LIKE 'повернення%' OR l.action LIKE '%повернуто%' OR l.action LIKE '%повернулась%' THEN 'return'
  WHEN l.action LIKE 'партнер підтвердив%' THEN 'confirm'
  WHEN l.action LIKE 'статус:%' THEN 'status'
  WHEN l.action LIKE '%створ%' OR l.action LIKE 'відправлено закупівлю%' OR l.action LIKE 'відкрито закупівлю%' THEN 'create'
  ELSE 'edit' END`;

const SOURCES = {
  ver: {
    table: 'versions', time: 'created_at', fop: 'fop',
    sql: `SELECT l.created_at AS at, 'nakl' AS area,
        CASE l.reason WHEN 'Друк' THEN 'print' WHEN 'PDF' THEN 'print' WHEN 'Завантажено Word' THEN 'print' WHEN 'Перше відкриття' THEN 'open' ELSE 'edit' END AS act,
        CASE l.reason WHEN 'Друк' THEN 'надруковано накладну' WHEN 'PDF' THEN 'накладна — PDF' WHEN 'Завантажено Word' THEN 'накладна — Word' WHEN 'Перше відкриття' THEN 'сформовано накладну' ELSE l.reason END AS text,
        COALESCE(l.user_name, '') AS user_name, 0 AS auto, 'fop' AS otype, CASE WHEN length(l.order_id) > 10 AND json_valid(l.data) THEN COALESCE(CAST(json_extract(l.data, '$.order.orderId') AS TEXT), l.order_id) ELSE l.order_id END AS crm, '' AS ref, '' AS ref_id, COALESCE(CASE WHEN json_valid(l.data) THEN json_extract(l.data, '$.order.buyer.name') END, '') AS party, COALESCE(l.total, 0) AS total, COALESCE(l.fop_name, '') AS fop,
        REPLACE(COALESCE(CASE WHEN json_valid(l.data) THEN json_extract(l.data, '$.order.delivery.ttn') END, ''), ' ', '') AS ttn, 'ver:' || l.id AS src
      FROM versions l WHERE l.id > ? AND l.id <= ? AND l.created_at >= ? AND l.order_id NOT IN ('demo', '0')`,
  },
  b2b: {
    table: 'b2b_order_log', time: 'at',
    sql: `SELECT l.at AS at, 'b2b' AS area, ${B2B_ACT} AS act, l.action AS text,
        CASE WHEN l.user_name = 'авто' THEN '' ELSE COALESCE(l.user_name, '') END AS user_name, CASE WHEN COALESCE(l.user_name, '') IN ('', 'авто') THEN 1 ELSE 0 END AS auto,
        'b2b' AS otype, COALESCE(o.crm_id, '') AS crm, 'B2B-' || o.id AS ref, CAST(o.id AS TEXT) AS ref_id,
        COALESCE(p.name, '') || CASE WHEN o.kind = 'client' AND COALESCE(o.client_name, '') != '' THEN ' · ' || o.client_name ELSE '' END AS party,
        COALESCE(o.total, 0) AS total, COALESCE(o.ttn, '') AS ttn, 'b2b:' || l.order_id || ':' || l.at || ':' || substr(l.action, 1, 60) AS src
      FROM b2b_order_log l JOIN b2b_orders o ON o.id = l.order_id LEFT JOIN b2b_partners p ON p.id = o.partner_id WHERE l.id > ? AND l.id <= ? AND l.at >= ?`,
  },
  aud: {
    table: 'audit_log', time: 'at',
    sql: `SELECT l.at AS at, 'np' AS area, 'pickup' AS act, l.action AS text, COALESCE(l.user_name, '') AS user_name, 0 AS auto, 'fop' AS otype,
        '' AS crm, '' AS ref, '' AS ref_id, '' AS party, 0 AS total, l.ref_id AS ttn, 'aud:' || l.id AS src
      FROM audit_log l WHERE l.id > ? AND l.id <= ? AND l.at >= ? AND l.kind = 'np' AND l.action LIKE 'адресний забір%'`,
  },
  // Обміни й повернення B2B — у ланцюжку замовлення, якого вони стосуються.
  clm: {
    table: 'b2b_claim_log', time: 'at',
    sql: `SELECT l.at AS at, 'b2b' AS area, 'return' AS act, 'обмін/повернення №' || c.id || ': ' || COALESCE(l.action, '') AS text, COALESCE(l.user_name, '') AS user_name, 0 AS auto, 'b2b' AS otype,
        COALESCE(o.crm_id, '') AS crm, CASE WHEN o.id IS NOT NULL THEN 'B2B-' || o.id ELSE 'Обмін ' || c.id END AS ref, COALESCE(CAST(o.id AS TEXT), '') AS ref_id,
        COALESCE(p.name, '') || CASE WHEN COALESCE(c.client_name, '') != '' THEN ' · ' || c.client_name ELSE '' END AS party, COALESCE(o.total, 0) AS total, COALESCE(c.ttn, '') AS ttn, 'clm:' || l.id AS src
      FROM b2b_claim_log l JOIN b2b_claims c ON c.id = l.claim_id LEFT JOIN b2b_orders o ON o.id = c.order_id LEFT JOIN b2b_partners p ON p.id = c.partner_id WHERE l.id > ? AND l.id <= ? AND l.at >= ?`,
  },
  // Видалені замовлення B2B (їхня власна історія йде в кошик разом із замовленням).
  trs: {
    table: 'b2b_trash', time: 'deleted_at',
    sql: `SELECT l.deleted_at AS at, 'b2b' AS area, 'cancel' AS act, 'видалено в кошик: ' || COALESCE(l.title, '') AS text, COALESCE(l.deleted_by, '') AS user_name, 0 AS auto, 'b2b' AS otype,
        '' AS crm, 'B2B-' || l.order_id AS ref, CAST(l.order_id AS TEXT) AS ref_id, COALESCE(p.name, '') AS party, COALESCE(l.total, 0) AS total, '' AS ttn, 'trs:' || l.id AS src
      FROM b2b_trash l LEFT JOIN b2b_partners p ON p.id = l.partner_id WHERE l.id > ? AND l.id <= ? AND l.deleted_at >= ? AND l.order_id IS NOT NULL`,
  },
};
export const COLS = 'at, area, act, text, user_name, auto, otype, okey, crm_id, ref, ref_id, party, total, ttn, fop, shop, src';
// e — рядки дій; тут визначаються № LP-CRM і ключ замовлення.
export const insertFrom = (e, shop = `''`, fop = `''`) => `INSERT OR IGNORE INTO order_log (${COLS})
  SELECT at, area, act, substr(text, 1, 600), user_name, auto, otype,
    COALESCE(crm2, NULLIF(ref, ''), (SELECT x.okey FROM order_log x WHERE x.ttn = r.ttn AND r.ttn != '' ORDER BY x.id DESC LIMIT 1), 'ТТН ' || ttn),
    COALESCE(crm2, ''), ref, ref_id, substr(party, 1, 200), total, ttn, ${fop}, ${shop}, src
  FROM (SELECT e.*, COALESCE(NULLIF(e.crm, ''), (SELECT y.crm_id FROM order_log y WHERE y.ref = e.ref AND y.ref != '' AND y.crm_id != '' ORDER BY y.id DESC LIMIT 1), ${crmByTtn('e.ttn')}) AS crm2 FROM (${e}) e) r
  WHERE COALESCE(crm2, NULLIF(ref, ''), NULLIF(ttn, '')) IS NOT NULL`;

export async function syncSources(db, since) {
  const keys = Object.keys(SOURCES);
  const row = await db.get(`SELECT ${keys.map((k) => `COALESCE((SELECT MAX(id) FROM ${SOURCES[k].table}), 0) AS ${k}`).join(', ')}, (SELECT json_group_object(src, pos) FROM order_log_pos) AS pos`);
  const pos = JSON.parse(row.pos || '{}');
  const out = { past: pos.past !== undefined };
  for (const [k, s] of Object.entries(SOURCES)) {
    const max = Number(row[k]);
    let from = pos[k];
    if (from === undefined) { // перший запуск — лише останні 30 днів
      from = Number((await db.get(`SELECT MIN(id) AS m FROM ${s.table} WHERE ${s.time} >= ?`, [since]))?.m || max + 1) - 1;
    }
    if (pos[k] !== undefined && from >= max) continue;
    const to = Math.min(max, from + PART);
    await db.batch([
      [insertFrom(s.sql, `''`, s.fop), [from, to, since]],
      [`INSERT INTO order_log_pos (src, pos) VALUES (?, ?) ON CONFLICT(src) DO UPDATE SET pos = MAX(pos, excluded.pos)`, [k, to]],
    ]);
    out[k] = { read: to - from, left: max - to };
  }
  return out;
}

// Замовлення, які отримали № LP-CRM пізніше (автоматично за ТТН, після оновлення статусу), — звести дії під один номер.
export async function relink(db, since) {
  const upd = (otype, from) => [`UPDATE order_log SET crm_id = (SELECT s.crm_id ${from}), okey = (SELECT s.crm_id ${from})
    WHERE at >= ? AND otype = '${otype}' AND crm_id = '' AND ref_id != '' AND EXISTS (SELECT 1 ${from} AND COALESCE(s.crm_id, '') != '')`, [since]];
  await db.batch([
    upd('rzs', `FROM rzs_orders s WHERE s.id = order_log.ref_id`),
    upd('b2b', `FROM b2b_orders s WHERE s.id = CAST(order_log.ref_id AS INTEGER)`),
    upd('mp', `FROM mp_orders s WHERE s.mp = 'rozetka' AND s.account_id = CAST(substr(order_log.shop, 9) AS INTEGER) AND s.id = order_log.ref_id`),
    [`UPDATE order_log SET crm_id = ${crmByTtn('order_log.ttn')}, okey = ${crmByTtn('order_log.ttn')} WHERE at >= ? AND crm_id = '' AND ref = '' AND ttn != '' AND ${crmByTtn('order_log.ttn')} IS NOT NULL`, [since]],
  ]);
}

// Один раз: що можна відновити за 30 днів із самих замовлень. Хто — лише якщо ім'я збереглося.
export async function past(db, since) {
  const rzs = (at, act, text, like, n) => `SELECT s.${at} AS at, 'rzs' AS area, '${act}' AS act, ${text} AS text,
      CASE WHEN s.note LIKE '${like}%' THEN CASE WHEN instr(s.note, ' · ') > 0 THEN substr(s.note, ${n + 1}, instr(s.note, ' · ') - ${n + 1}) ELSE substr(s.note, ${n + 1}) END ELSE '' END AS user_name,
      0 AS auto, 'rzs' AS otype, COALESCE(s.crm_id, '') AS crm, s.order_num AS ref, s.id AS ref_id, COALESCE(s.customer, '') AS party, 0 AS total, REPLACE(COALESCE(s.ttn, ''), ' ', '') AS ttn,
      'rzs:${act}:' || s.id AS src FROM rzs_orders s WHERE s.${at} >= ?`;
  const mp = (at, act, text, user, where, key = act) => `SELECT s.${at} AS at, 'mp' AS area, '${act}' AS act, ${text} AS text, ${user} AS user_name, 0 AS auto, 'mp' AS otype,
      COALESCE(s.crm_id, '') AS crm, s.number AS ref, s.id AS ref_id, COALESCE(s.customer, '') AS party, COALESCE(s.total, 0) AS total, REPLACE(COALESCE(s.ttn, ''), ' ', '') AS ttn,
      'mp:${key}:' || s.account_id || ':' || s.id AS src, s.account_id AS acc FROM mp_orders s WHERE s.mp = 'rozetka' AND s.${at} >= ? AND ${where}`;
  const inbox = (at, act, text, user) => `SELECT ${ISO}i.${at}, '-2 hours') AS at, 'mp' AS area, '${act}' AS act, ${text} AS text, i.${user} AS user_name, 0 AS auto, 'mp' AS otype,
      COALESCE(s.crm_id, '') AS crm, s.number AS ref, s.id AS ref_id, COALESCE(s.customer, '') AS party, COALESCE(s.total, 0) AS total, REPLACE(COALESCE(s.ttn, ''), ' ', '') AS ttn,
      'inbox:${at}:' || i.account_id || ':' || i.kind || ':' || i.id AS src, i.account_id AS acc
    FROM mp_inbox i JOIN mp_orders s ON s.mp = 'rozetka' AND s.account_id = i.account_id AND s.id = i.order_id WHERE i.order_id != '' AND i.${at} != '' AND ${ISO}i.${at}, '-2 hours') >= ?`;
  const SHOP = `'rozetka:' || acc`;
  await db.batch([
    [insertFrom(rzs('confirmed_at', 'confirm', `CASE WHEN COALESCE(s.auto_at, '') != '' THEN 'підтверджено автоматично' ELSE 'підтверджено замовлення' END`, 'підтвердив(ла) ', 15)), [since]],
    [insertFrom(rzs('ttn_at', 'ttn', `'створено ТТН ' || COALESCE(s.ttn, '')`, 'ТТН створив(ла) ', 16)), [since]],
    [insertFrom(rzs('crm_at', 'crm', `'передано або прив''язано в LP-CRM № ' || COALESCE(s.crm_id, '')`, 'у LP-CRM передав(ла) ', 21)), [since]],
    [insertFrom(mp('called_at', 'call', `'позначено «Подзвонив»'`, 's.called_by', `1 = 1`), SHOP), [since]],
    [insertFrom(mp('asked_at', 'review', `'нагадано про відгук'`, 's.asked_by', `1 = 1`), SHOP), [since]],
    [insertFrom(mp('crm_at', 'crm', `'створено в LP-CRM № ' || s.crm_id`, `substr(s.crm_by, 13)`, `s.crm_by LIKE 'створив(ла) %'`), SHOP), [since]],
    [insertFrom(mp('crm_at', 'crm', `'прив''язано до LP-CRM № ' || s.crm_id`, `substr(s.crm_by, 15)`, `s.crm_by LIKE 'прив''язав(ла) %'`, 'link'), SHOP), [since]],
    [insertFrom(inbox('sent_at', 'msg', `'відповідь покупцю: ' || substr(i.sent_text, 1, 200)`, 'sent_by'), SHOP), [since]],
    [insertFrom(`SELECT s.created_at AS at, 'rah' AS area, 'invoice' AS act, 'створено рахунок № ' || s.number AS text, COALESCE(s.created_by, '') AS user_name, 0 AS auto, 'fop' AS otype,
        CASE WHEN s.source = 'crm' THEN s.number ELSE '' END AS crm, CASE WHEN s.source = 'crm' THEN '' ELSE 'Рахунок ' || s.number END AS ref, '' AS ref_id, COALESCE(s.client_name, '') AS party, COALESCE(s.total, 0) AS total, '' AS ttn, 'rah:' || s.id AS src
      FROM invoices s WHERE s.created_at >= ?`), [since]],
    [`INSERT OR IGNORE INTO order_log_pos (src, pos) VALUES ('past', 1)`, []],
  ]);
}
