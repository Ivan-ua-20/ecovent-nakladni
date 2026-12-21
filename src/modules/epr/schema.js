// Схема модуля «Рітейл → Епіцентр»: договори Епіцентру (шаблон ТТН, склади Епіцентру, поля LP-CRM) і замовлення.
// version — підвищуйте при зміні схеми модуля: тоді міграція цього модуля виконається знову.

export const schema = {
  name: 'epr',
  version: 1,
  tables: [
  // tpl — шаблон ТТН (JSON): відправник (контактна особа, звідки), хто платить, ЄДРПОУ отримувача, опис «Замовлення № {номер} від {дата}».
  // points — склади Епіцентру (JSON): назва, місто, адреса або відділення, контактна особа й телефон.
  `CREATE TABLE IF NOT EXISTS epr_accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL DEFAULT '',
    np_account INTEGER,
    tpl TEXT DEFAULT '{}',
    points TEXT DEFAULT '[]',
    crm_office TEXT DEFAULT '',
    crm_site TEXT DEFAULT '',
    crm_delivery TEXT DEFAULT '',
    crm_field1 TEXT DEFAULT '',
    require_doc INTEGER NOT NULL DEFAULT 1,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT
  )`,
  // Замовлення: номер Епіцентру → ТТН (np_ttns.id) → покупець з ТТН → товари LP-CRM → LP-CRM. log — коротка історія (JSON).
  `CREATE TABLE IF NOT EXISTS epr_orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL,
    num TEXT NOT NULL,
    num_date TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'new',
    ttn TEXT DEFAULT '',
    ttn_id INTEGER,
    ttn_at TEXT DEFAULT '',
    place TEXT DEFAULT '',
    customer TEXT DEFAULT '',
    phone TEXT DEFAULT '',
    declared REAL DEFAULT 0,
    products TEXT DEFAULT '[]',
    total REAL DEFAULT 0,
    crm_id TEXT DEFAULT '',
    crm_code TEXT DEFAULT '',
    crm_at TEXT DEFAULT '',
    doc_printed_at TEXT DEFAULT '',
    mark_printed_at TEXT DEFAULT '',
    log TEXT DEFAULT '[]',
    user_name TEXT DEFAULT '',
    created_at TEXT,
    updated_at TEXT
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS epr_orders_num ON epr_orders (num)`,
  `CREATE INDEX IF NOT EXISTS epr_orders_created ON epr_orders (created_at)`,
  `CREATE INDEX IF NOT EXISTS epr_orders_ttn ON epr_orders (ttn)`,
  `CREATE INDEX IF NOT EXISTS epr_orders_crm ON epr_orders (crm_id)`,
  ],
  columns: [],
  after: [],
};
