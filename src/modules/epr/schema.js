// Схема модуля «Рітейл → Епіцентр»: договори Епіцентру (шаблон ТТН, склади Епіцентру, поля LP-CRM) і замовлення.
// version — підвищуйте при зміні схеми модуля: тоді міграція цього модуля виконається знову.

export const schema = {
  name: 'epr',
  version: 2,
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
  // Файли замовлення: order — PDF Епіцентру, invoice / waybill — рахунок і накладна бухгалтера (по одному кожного виду).
  `CREATE TABLE IF NOT EXISTS epr_files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL,
    kind TEXT NOT NULL,
    number TEXT DEFAULT '',
    doc_date TEXT DEFAULT '',
    total REAL,
    name TEXT NOT NULL,
    size INTEGER NOT NULL DEFAULT 0,
    parts INTEGER NOT NULL DEFAULT 0,
    created_by TEXT DEFAULT '',
    created_at TEXT NOT NULL,
    printed_at TEXT DEFAULT '',
    printed_by TEXT DEFAULT ''
  )`,
  `CREATE INDEX IF NOT EXISTS epr_files_o ON epr_files (order_id, kind)`,
  `CREATE INDEX IF NOT EXISTS epr_files_at ON epr_files (created_at)`,
  `CREATE TABLE IF NOT EXISTS epr_file_parts (file_id INTEGER NOT NULL, n INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (file_id, n))`,
  // Штрихкод Епіцентру → товар LP-CRM, який обрав менеджер (коли портал не впізнав товар сам).
  `CREATE TABLE IF NOT EXISTS epr_barcodes (barcode TEXT PRIMARY KEY, product_id INTEGER NOT NULL, user_name TEXT DEFAULT '', updated_at TEXT)`,
  // PDF у групі «Фінансові питання», що чекають кнопки: act new — створити замовлення, doc — прикріпити документ.
  `CREATE TABLE IF NOT EXISTS epr_tg (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id TEXT NOT NULL,
    act TEXT NOT NULL,
    file_id TEXT NOT NULL,
    name TEXT DEFAULT '',
    doc TEXT DEFAULT '',
    order_id INTEGER,
    reply_to INTEGER,
    msg_id INTEGER,
    tg_name TEXT DEFAULT '',
    state TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS epr_tg_at ON epr_tg (created_at)`,
  ],
  // fin_msg — повідомлення-запит у «Фінансових питаннях», fin_at — коли надіслано (чи нагадано), fin_done — підсумок надіслано.
  columns: [
    ['epr_orders', 'delivery_date', `TEXT DEFAULT ''`], ['epr_orders', 'gln', `TEXT DEFAULT ''`], ['epr_orders', 'point_id', `TEXT DEFAULT ''`],
    ['epr_orders', 'fin_msg', 'INTEGER'], ['epr_orders', 'fin_at', `TEXT DEFAULT ''`], ['epr_orders', 'fin_done', 'INTEGER DEFAULT 0'],
  ],
  after: [],
};
