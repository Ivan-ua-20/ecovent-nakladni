// Схема модуля «Нова пошта: створення ТТН»: ТТН, створені менеджерами через портал (розділ «Нова пошта» і Рітейл Епіцентру).
// version — підвищуйте при зміні схеми модуля: тоді міграція цього модуля виконається знову.

export const schema = {
  name: 'npttn',
  version: 1,
  tables: [
  // nonce — захист від подвійного натискання (рядок створюється до запиту в НП; ttn порожній, доки НП не відповіла).
  // payload — дані форми (для «Повторити ТТН»); source: np — розділ «Нова пошта», epr — Рітейл Епіцентру.
  `CREATE TABLE IF NOT EXISTS np_ttns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nonce TEXT NOT NULL,
    ttn TEXT NOT NULL DEFAULT '',
    doc_ref TEXT DEFAULT '',
    account_id INTEGER,
    account_name TEXT DEFAULT '',
    source TEXT DEFAULT 'np',
    source_id TEXT DEFAULT '',
    order_ref TEXT DEFAULT '',
    recipient TEXT DEFAULT '',
    contact TEXT DEFAULT '',
    phone TEXT DEFAULT '',
    place TEXT DEFAULT '',
    service TEXT DEFAULT '',
    seats INTEGER DEFAULT 1,
    weight REAL DEFAULT 0,
    declared REAL DEFAULT 0,
    cod REAL DEFAULT 0,
    ctrl REAL DEFAULT 0,
    cost REAL DEFAULT 0,
    estimated TEXT DEFAULT '',
    send_date TEXT DEFAULT '',
    payload TEXT DEFAULT '',
    status TEXT DEFAULT '',
    status_at TEXT DEFAULT '',
    user_id INTEGER,
    user_name TEXT DEFAULT '',
    created_at TEXT,
    deleted_at TEXT DEFAULT '',
    deleted_by TEXT DEFAULT ''
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS np_ttns_nonce ON np_ttns (nonce)`,
  `CREATE INDEX IF NOT EXISTS np_ttns_created ON np_ttns (created_at)`,
  `CREATE INDEX IF NOT EXISTS np_ttns_ttn ON np_ttns (ttn)`,
  ],
  columns: [],
  after: [],
};
