// Схема модуля «Рітейл»: маркетплейси (поки Розетка, кабінет постачальника — дропшипінг і прайс).
// version — підвищуйте при зміні схеми модуля: тоді міграція цього модуля виконається знову.

export const schema = {
  name: 'retail',
  version: 12,
  tables: [
  // «Відгуки й питання» про товари (файл Excel з кабінету постачальника): одне звернення — відгук або питання з усіма відповідями (msgs, JSON).
  // state: wait — без відповіді, done — відповіли, skip — не потрібна. known = 0 — самого відгуку у файлі не було, лише відповідь на нього.
  // draft — текст менеджера; ai_* — запит до ШІ і чернетка (ШІ нічого не надсилає).
  `CREATE TABLE IF NOT EXISTS rzs_comments (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    url TEXT DEFAULT '',
    product_code TEXT DEFAULT '',
    product TEXT DEFAULT '',
    brand TEXT DEFAULT '',
    mark INTEGER DEFAULT 0,
    author TEXT DEFAULT '',
    bought INTEGER DEFAULT 0,
    text TEXT DEFAULT '',
    pros TEXT DEFAULT '',
    cons TEXT DEFAULT '',
    files INTEGER DEFAULT 0,
    msgs TEXT DEFAULT '[]',
    at TEXT DEFAULT '',
    buyer_at TEXT DEFAULT '',
    shop_at TEXT DEFAULT '',
    state TEXT DEFAULT 'wait',
    known INTEGER DEFAULT 1,
    draft TEXT DEFAULT '',
    copied_at TEXT DEFAULT '',
    ai_ask TEXT DEFAULT '',
    ai_text TEXT DEFAULT '',
    ai_note TEXT DEFAULT '',
    ai_for TEXT DEFAULT '',
    ai_at TEXT DEFAULT '',
    imported_at TEXT DEFAULT ''
  )`,
  `CREATE INDEX IF NOT EXISTS rzs_comments_state ON rzs_comments (state, buyer_at)`,
  // Кабінети постачальника Розетки: токен (JWT) бачить лише сервер; прайс і параметри передачі замовлень у LP-CRM.
  `CREATE TABLE IF NOT EXISTS rzs_accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL DEFAULT '',
    token TEXT NOT NULL,
    price_list_id TEXT DEFAULT '',
    crm_office TEXT DEFAULT '',
    crm_delivery TEXT DEFAULT '1',
    crm_site TEXT DEFAULT '',
    active INTEGER NOT NULL DEFAULT 1,
    synced_at TEXT DEFAULT '',
    hook_user TEXT DEFAULT '',
    hook_pass TEXT DEFAULT '',
    hook_at TEXT DEFAULT '',
    created_at TEXT
  )`,
  // Замовлення дропшипінгу (останні тижні): усе, що потрібно для списку й дій; products — JSON позицій з місцями.
  `CREATE TABLE IF NOT EXISTS rzs_orders (
    id TEXT PRIMARY KEY,
    account_id INTEGER NOT NULL,
    order_num TEXT DEFAULT '',
    status TEXT DEFAULT '',
    uzd_status TEXT DEFAULT '',
    created_at TEXT DEFAULT '',
    updated_at TEXT DEFAULT '',
    delivery_type TEXT DEFAULT '',
    delivery_company TEXT DEFAULT '',
    address_id TEXT DEFAULT '',
    customer TEXT DEFAULT '',
    city TEXT DEFAULT '',
    street TEXT DEFAULT '',
    phone TEXT DEFAULT '',
    cod REAL DEFAULT 0,
    ttn TEXT DEFAULT '',
    tracking_code INTEGER,
    tracking_status TEXT DEFAULT '',
    return_ttn TEXT DEFAULT '',
    document_link TEXT DEFAULT '',
    invoice_no TEXT DEFAULT '',
    sn_required INTEGER DEFAULT 0,
    products TEXT DEFAULT '[]',
    docs_at TEXT DEFAULT '',
    confirmed_at TEXT DEFAULT '',
    ttn_at TEXT DEFAULT '',
    crm_id TEXT DEFAULT '',
    crm_code TEXT DEFAULT '',
    crm_at TEXT DEFAULT '',
    note TEXT DEFAULT '',
    synced_at TEXT DEFAULT ''
  )`,
  `CREATE INDEX IF NOT EXISTS rzs_orders_created ON rzs_orders (created_at)`,
  `CREATE INDEX IF NOT EXISTS rzs_orders_status ON rzs_orders (status, created_at)`,
  // Товари Розетки (артикул постачальника): товар LP-CRM, ціна закупівлі для Розетки (вона ж — ціна в LP-CRM), РІЦ, залишок,
  // свої габарити місць (якщо в каталозі Розетки їх немає) — для ТТН.
  // Журнал змін товарів Розетки: що змінилось (поле, було → стало), звідки (import — файл з Кабінету, manual — вручну), хто.
  `CREATE TABLE IF NOT EXISTS rzs_price_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    batch TEXT DEFAULT '',
    source TEXT DEFAULT '',
    user_name TEXT DEFAULT '',
    code TEXT NOT NULL,
    name TEXT DEFAULT '',
    field TEXT NOT NULL,
    old_value TEXT DEFAULT '',
    new_value TEXT DEFAULT ''
  )`,
  `CREATE INDEX IF NOT EXISTS rzs_price_log_at ON rzs_price_log (at)`,
  `CREATE INDEX IF NOT EXISTS rzs_price_log_code ON rzs_price_log (code, at)`,
  `CREATE TABLE IF NOT EXISTS rzs_products (
    code TEXT PRIMARY KEY,
    rz_code TEXT DEFAULT '',
    product_id INTEGER,
    name TEXT DEFAULT '',
    purchase_price REAL,
    rrp REAL,
    stock INTEGER,
    seats TEXT DEFAULT '',
    updated_at TEXT DEFAULT ''
  )`,
  ],
  columns: [
    // З вивантаження товарів Кабінету постачальника: статус на сайті Розетки, бренд, коли востаннє оновлено з файлу.
    ['rzs_products', 'rz_status', "TEXT DEFAULT ''"],
    ['rzs_products', 'brand', "TEXT DEFAULT ''"],
    ['rzs_products', 'imported_at', "TEXT DEFAULT ''"],
    // «Додаткове поле 1» замовлення в LP-CRM (канал продажу; за ним аналітика визначає джерело).
    ['rzs_accounts', 'crm_field1', "TEXT DEFAULT 'Riteil(Rozetka)'"],
    // Сповіщення в Telegram: з'явився вхідний рахунок (Вчасно); можна створювати ТТН (ЮЗД звірено). Кому — id користувачів (JSON),
    // порожньо — власник і адміністратори. У замовленні — коли сповіщення вже надіслано (щоб не повторювати).
    ['rzs_accounts', 'notify_inv', 'INTEGER DEFAULT 0'],
    ['rzs_accounts', 'notify_ttn', 'INTEGER DEFAULT 0'],
    ['rzs_accounts', 'notify_users', "TEXT DEFAULT ''"],
    ['rzs_orders', 'inv_notified', "TEXT DEFAULT ''"],
    ['rzs_orders', 'ttn_notified', "TEXT DEFAULT ''"],
    // Остання помилка оновлення з Розетки (порожньо — останнє оновлення вдалося): показуємо на сторінці.
    ['rzs_accounts', 'sync_error', "TEXT DEFAULT ''"],
    ['rzs_accounts', 'sync_error_at', "TEXT DEFAULT ''"],
    // Статус замовлення в LP-CRM (назва), чи це «Нове» (ще не взяли в роботу), коли перевіряли.
    ['rzs_orders', 'crm_status', "TEXT DEFAULT ''"],
    ['rzs_orders', 'crm_new', 'INTEGER DEFAULT 0'],
    ['rzs_orders', 'crm_checked_at', "TEXT DEFAULT ''"],
    // Повернення: ЕН повернення, знайдена через НП (якщо Розетка не дала returnTtn), останній статус НП повернення,
    // коли перевіряли, коли повернення отримано (за НП або вручну; ret_manual = 1 — позначено вручну).
    ['rzs_orders', 'ret_ttn', "TEXT DEFAULT ''"],
    ['rzs_orders', 'ret_status', "TEXT DEFAULT ''"],
    ['rzs_orders', 'ret_checked_at', "TEXT DEFAULT ''"],
    ['rzs_orders', 'ret_got_at', "TEXT DEFAULT ''"],
    ['rzs_orders', 'ret_manual', 'INTEGER DEFAULT 0'],
    // ТТН у замовленні LP-CRM (поле ТТН, не статус): контроль «передано на відправку» — має збігатися з ТТН Розетки.
    ['rzs_orders', 'crm_ttn', "TEXT DEFAULT ''"],
    // Автоматичне підтвердження нових замовлень: увімкнено, кожні скільки хвилин, вік замовлення (хв), години роботи
    // («08:00», порожньо — цілодобово), останній запуск. У замовленні — коли підтверджено автоматично і чому не вдалося.
    ['rzs_accounts', 'auto_confirm', 'INTEGER DEFAULT 0'],
    ['rzs_accounts', 'auto_every', 'INTEGER DEFAULT 30'],
    ['rzs_accounts', 'auto_delay', 'INTEGER DEFAULT 30'],
    ['rzs_accounts', 'auto_from', "TEXT DEFAULT ''"],
    ['rzs_accounts', 'auto_to', "TEXT DEFAULT ''"],
    ['rzs_accounts', 'auto_at', "TEXT DEFAULT ''"],
    ['rzs_orders', 'auto_at', "TEXT DEFAULT ''"],
    ['rzs_orders', 'auto_error', "TEXT DEFAULT ''"],
    // Ще з API Розетки: чому документи не пройшли звірку; ТТН після переадресації НП; реєстр НП, до якого входить ТТН;
    // подія з ЕН повернення (напр. знищення); видаткова накладна на повернення і статус її підпису.
    ['rzs_orders', 'uzd_reason', "TEXT DEFAULT ''"],
    ['rzs_orders', 'current_ttn', "TEXT DEFAULT ''"],
    ['rzs_orders', 'registry_no', "TEXT DEFAULT ''"],
    ['rzs_orders', 'ret_note', "TEXT DEFAULT ''"],
    ['rzs_orders', 'ret_doc', "TEXT DEFAULT ''"],
    ['rzs_orders', 'ret_doc_status', "TEXT DEFAULT ''"],
    // Перший друк маркування з порталу і для якої ТТН: у реєстр НП ТТН можна додати лише 72 години від першого друку.
    ['rzs_orders', 'printed_at', "TEXT DEFAULT ''"],
    ['rzs_orders', 'printed_ttn', "TEXT DEFAULT ''"],
  ],
};
