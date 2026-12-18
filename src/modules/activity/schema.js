// Схема модуля «Історія обробки»: єдиний журнал дій із замовленнями з усіх розділів порталу.
// version — підвищуйте при зміні схеми модуля: тоді міграція цього модуля виконається знову.

export const schema = {
  name: 'activity',
  version: 1,
  tables: [
  // Одна дія — один рядок. at — UTC ISO. area — де зробили (nakl, np, rah, rzs, b2b, mp, chk); act — вид дії (ACTS в index.js).
  // okey — ключ замовлення для групування: № LP-CRM, а поки його немає — номер у своєму розділі (ref: РОЗ…, B2B-…, № Розетки) або ТТН.
  // ref_id — id рядка у своєму розділі (для пізнішої прив'язки до LP-CRM); shop — магазин маркетплейсу («rozetka:1») для прав доступу.
  // auto = 1 — зробив сам портал; src — звідки перенесено (щоб не записати двічі).
  `CREATE TABLE IF NOT EXISTS order_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    area TEXT NOT NULL,
    act TEXT NOT NULL,
    text TEXT DEFAULT '',
    user_name TEXT DEFAULT '',
    auto INTEGER DEFAULT 0,
    otype TEXT DEFAULT 'fop',
    okey TEXT NOT NULL,
    crm_id TEXT DEFAULT '',
    ref TEXT DEFAULT '',
    ref_id TEXT DEFAULT '',
    party TEXT DEFAULT '',
    fop TEXT DEFAULT '',
    total REAL DEFAULT 0,
    ttn TEXT DEFAULT '',
    shop TEXT DEFAULT '',
    src TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS order_log_at ON order_log (at)`,
  `CREATE INDEX IF NOT EXISTS order_log_okey ON order_log (okey)`,
  `CREATE INDEX IF NOT EXISTS order_log_ref ON order_log (ref) WHERE ref != ''`,
  `CREATE INDEX IF NOT EXISTS order_log_ttn ON order_log (ttn) WHERE ttn != ''`,
  `CREATE UNIQUE INDEX IF NOT EXISTS order_log_src ON order_log (src) WHERE src IS NOT NULL`,
  // Дії, для яких № LP-CRM ще невідомий — щоб щогодинна прив'язка не переглядала весь журнал.
  `CREATE INDEX IF NOT EXISTS order_log_nocrm ON order_log (at) WHERE crm_id = ''`,
  // До якого рядка прочитано журнали інших модулів (версії накладних, історія B2B, журнал змін).
  `CREATE TABLE IF NOT EXISTS order_log_pos (
    src TEXT PRIMARY KEY,
    pos INTEGER NOT NULL DEFAULT 0
  )`,
  ],
  columns: [],
};
