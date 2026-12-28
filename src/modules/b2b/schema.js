// Схема модуля «B2B партнери»: партнери, бренди й маржа, каталог з цінами з LP-CRM, журнали змін цін і маржі.
// version — підвищуйте при зміні схеми модуля: тоді міграція цього модуля виконається знову.

export const schema = {
  name: 'b2b',
  version: 52,
  tables: [
  `CREATE TABLE IF NOT EXISTS b2b_partners (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    phone TEXT DEFAULT '',
    email TEXT DEFAULT '',
    note TEXT DEFAULT '',
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT
  )`,
  // Увімкнений партнеру бренд і його маржа (%). Немає рядка — бренд партнер не бачить.
  `CREATE TABLE IF NOT EXISTS b2b_margins (
    partner_id INTEGER NOT NULL,
    brand_id INTEGER NOT NULL,
    margin REAL NOT NULL DEFAULT 0,
    PRIMARY KEY (partner_id, brand_id)
  )`,
  // Каталог: товари LP-CRM з РРЦ і фото (оновлюється з CRM; бренд — як в аналітиці).
  `CREATE TABLE IF NOT EXISTS b2b_catalog (
    product_id INTEGER PRIMARY KEY,
    name TEXT NOT NULL DEFAULT '',
    article TEXT DEFAULT '',
    rrp REAL NOT NULL DEFAULT 0,
    image TEXT DEFAULT '',
    brand_id INTEGER NOT NULL DEFAULT 0,
    manual INTEGER NOT NULL DEFAULT 0,
    hidden INTEGER NOT NULL DEFAULT 0,
    checked_at TEXT DEFAULT ''
  )`,
  // Товари нашого сайту ecovent-expert (з його фіду, раз на годину): посилання й наявність — sitestock.js.
  `CREATE TABLE IF NOT EXISTS b2b_site_products (
    id INTEGER PRIMARY KEY,
    name TEXT DEFAULT '',
    model TEXT DEFAULT '',
    sku TEXT DEFAULT '',
    ean TEXT DEFAULT '',
    url TEXT DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 0,
    in_stock INTEGER NOT NULL DEFAULT 0,
    gone INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT DEFAULT ''
  )`,
  `CREATE INDEX IF NOT EXISTS b2b_catalog_brand ON b2b_catalog (brand_id)`,
  `CREATE INDEX IF NOT EXISTS b2b_catalog_checked ON b2b_catalog (checked_at)`,
  // Зміни РРЦ і маржі — для сповіщень партнерам «змінилися ціни».
  `CREATE TABLE IF NOT EXISTS b2b_price_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    product_id INTEGER NOT NULL,
    old_rrp REAL,
    new_rrp REAL
  )`,
  `CREATE TABLE IF NOT EXISTS b2b_margin_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    partner_id INTEGER NOT NULL,
    brand_id INTEGER NOT NULL,
    old_margin REAL,
    new_margin REAL
  )`,
  `CREATE INDEX IF NOT EXISTS b2b_price_log_at ON b2b_price_log (at)`,
  `CREATE INDEX IF NOT EXISTS b2b_margin_log_p ON b2b_margin_log (partner_id, at)`,
  // ---------- етап 2: юрособи партнера, закупівлі, файли ----------
  // Юрособи партнера (на кого виставляти рахунок). Використана в замовленнях — лише приховується.
  `CREATE TABLE IF NOT EXISTS b2b_entities (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    partner_id INTEGER NOT NULL,
    kind TEXT NOT NULL DEFAULT 'fop',
    name TEXT NOT NULL,
    code TEXT NOT NULL DEFAULT '',
    address TEXT DEFAULT '',
    iban TEXT DEFAULT '',
    phone TEXT DEFAULT '',
    email TEXT DEFAULT '',
    vat INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS b2b_entities_p ON b2b_entities (partner_id)`,
  `CREATE INDEX IF NOT EXISTS b2b_entities_code ON b2b_entities (code)`,
  // Кур'єри партнера — хто забирає самовивіз зі складу (обирається в закупівлі зі списку).
  `CREATE TABLE IF NOT EXISTS b2b_couriers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    partner_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    phone TEXT NOT NULL DEFAULT '',
    note TEXT DEFAULT '',
    active INTEGER NOT NULL DEFAULT 1,
    created_by TEXT DEFAULT '',
    created_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS b2b_couriers_p ON b2b_couriers (partner_id)`,
  // API-ключі партнерів (публічне API v1): зберігаємо лише SHA-256 ключа й перші символи для впізнавання.
  `CREATE TABLE IF NOT EXISTS b2b_api_keys (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    partner_id INTEGER NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    prefix TEXT NOT NULL DEFAULT '',
    hash TEXT NOT NULL UNIQUE,
    created_by TEXT DEFAULT '',
    created_at TEXT,
    last_used_at TEXT DEFAULT '',
    last_ip TEXT DEFAULT '',
    revoked_at TEXT DEFAULT '',
    revoked_by TEXT DEFAULT ''
  )`,
  `CREATE INDEX IF NOT EXISTS b2b_api_keys_p ON b2b_api_keys (partner_id)`,
  // Фіди й таблиці партнера — лише довідкові посилання (XML-фід, Google-таблиця, прайс). partner_id = 0 — для всіх.
  `CREATE TABLE IF NOT EXISTS b2b_feeds (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    partner_id INTEGER NOT NULL DEFAULT 0,
    title TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT 'other',
    url TEXT NOT NULL,
    note TEXT DEFAULT '',
    sort INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    created_by TEXT DEFAULT '',
    created_at TEXT,
    updated_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS b2b_feeds_p ON b2b_feeds (partner_id, active)`,
  // Обміни й повернення браку (заявки): див. claims.js. items / want_items — JSON [{ product_id, name, article, qty, price }].
  `CREATE TABLE IF NOT EXISTS b2b_claims (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    partner_id INTEGER NOT NULL,
    order_id INTEGER,
    order_kind TEXT DEFAULT '',
    client_name TEXT DEFAULT '',
    client_phone TEXT DEFAULT '',
    ttn TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'new',
    reason TEXT DEFAULT '',
    descr TEXT DEFAULT '',
    want TEXT DEFAULT 'same',
    items TEXT DEFAULT '[]',
    want_items TEXT DEFAULT '[]',
    deliver_to TEXT DEFAULT '',
    return_mode TEXT DEFAULT '',
    return_ttn TEXT DEFAULT '',
    defect TEXT DEFAULT '',
    defect_note TEXT DEFAULT '',
    decision_note TEXT DEFAULT '',
    refund_amount REAL NOT NULL DEFAULT 0,
    exch_supply_id INTEGER,
    created_by TEXT DEFAULT '',
    created_at TEXT,
    updated_at TEXT,
    closed_at TEXT DEFAULT ''
  )`,
  `CREATE INDEX IF NOT EXISTS b2b_claims_p ON b2b_claims (partner_id, status)`,
  `CREATE INDEX IF NOT EXISTS b2b_claims_o ON b2b_claims (order_id)`,
  `CREATE TABLE IF NOT EXISTS b2b_claim_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    claim_id INTEGER NOT NULL,
    at TEXT,
    user_name TEXT DEFAULT '',
    action TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS b2b_claim_log_c ON b2b_claim_log (claim_id)`,
  // Замовлення партнерів. kind: supply — закупівля в нас; client — замовлення для клієнта партнера (етап 3).
  `CREATE TABLE IF NOT EXISTS b2b_orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    partner_id INTEGER NOT NULL,
    kind TEXT NOT NULL DEFAULT 'supply',
    status TEXT NOT NULL,
    entity_id INTEGER,
    entity TEXT DEFAULT '',
    total REAL NOT NULL DEFAULT 0,
    comment TEXT DEFAULT '',
    invoice_no TEXT DEFAULT '',
    invoice_date TEXT DEFAULT '',
    waybill_no TEXT DEFAULT '',
    paid_amount REAL NOT NULL DEFAULT 0,
    paid_at TEXT DEFAULT '',
    paid_by TEXT DEFAULT '',
    created_by TEXT DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS b2b_orders_p ON b2b_orders (partner_id, id)`,
  `CREATE INDEX IF NOT EXISTS b2b_orders_status ON b2b_orders (status)`,
  `CREATE TABLE IF NOT EXISTS b2b_order_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL,
    product_id INTEGER NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    article TEXT DEFAULT '',
    qty REAL NOT NULL,
    price REAL NOT NULL,
    rrp REAL NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS b2b_order_items_o ON b2b_order_items (order_id)`,
  // Історія замовлення: хто, коли, що змінив.
  `CREATE TABLE IF NOT EXISTS b2b_order_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL,
    at TEXT NOT NULL,
    user_name TEXT DEFAULT '',
    action TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS b2b_order_log_o ON b2b_order_log (order_id)`,
  // Файли (рахунок, накладна, маркування): зберігаються 30 днів; вміст — base64 частинами до 900 КБ (обмеження рядка D1).
  `CREATE TABLE IF NOT EXISTS b2b_files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL,
    kind TEXT NOT NULL,
    name TEXT NOT NULL,
    mime TEXT DEFAULT '',
    size INTEGER NOT NULL DEFAULT 0,
    parts INTEGER NOT NULL DEFAULT 0,
    created_by TEXT DEFAULT '',
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS b2b_files_o ON b2b_files (order_id)`,
  `CREATE INDEX IF NOT EXISTS b2b_files_at ON b2b_files (created_at)`,
  // Документи, надіслані боту особисто (рахунок / накладна): стан підтвердження, що збережено, як скасувати.
  `CREATE TABLE IF NOT EXISTS b2b_tg_docs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id TEXT NOT NULL,
    user_id INTEGER,
    msg_id INTEGER DEFAULT 0,
    file_id TEXT NOT NULL,
    file_uid TEXT DEFAULT '',
    name TEXT DEFAULT '',
    mime TEXT DEFAULT '',
    size INTEGER DEFAULT 0,
    parsed TEXT DEFAULT '',
    order_id INTEGER,
    kind TEXT DEFAULT '',
    number TEXT DEFAULT '',
    doc_date TEXT DEFAULT '',
    state TEXT NOT NULL DEFAULT 'pending',
    file_row INTEGER,
    prev TEXT DEFAULT '',
    group_msg TEXT DEFAULT '',
    created_at TEXT NOT NULL,
    saved_at TEXT DEFAULT ''
  )`,
  `CREATE INDEX IF NOT EXISTS b2b_tg_docs_chat ON b2b_tg_docs (chat_id, state)`,
  `CREATE INDEX IF NOT EXISTS b2b_tg_docs_at ON b2b_tg_docs (created_at)`,
  `CREATE TABLE IF NOT EXISTS b2b_file_parts (
    file_id INTEGER NOT NULL,
    n INTEGER NOT NULL,
    data TEXT NOT NULL,
    PRIMARY KEY (file_id, n)
  )`,
  // Платежі Opendatabot за закупівлі: order_id — куди зараховано (порожньо — треба перевірити, candidates — можливі
  // закупівлі); dismissed — адмін відв'язав (Opendatabot помилився), більше не пропонується автоматично.
  `CREATE TABLE IF NOT EXISTS b2b_payments (
    tx_id TEXT PRIMARY KEY,
    order_id INTEGER,
    candidates TEXT NOT NULL DEFAULT '[]',
    dismissed INTEGER NOT NULL DEFAULT 0,
    amount REAL NOT NULL,
    date TEXT DEFAULT '',
    payer_name TEXT DEFAULT '',
    payer_code TEXT DEFAULT '',
    purpose TEXT DEFAULT '',
    auto INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    created_by TEXT DEFAULT ''
  )`,
  `CREATE INDEX IF NOT EXISTS b2b_payments_order ON b2b_payments (order_id)`,
  // Види документів партнера до замовлень клієнтів (до 5): «Чек для клієнта», «Накладна для клієнта»…
  // required — без нього замовлення не оформити й не передати в CRM; print — бот надсилає в групу маркувань (для друку).
  `CREATE TABLE IF NOT EXISTS b2b_doc_types (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    partner_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    required INTEGER NOT NULL DEFAULT 0,
    print INTEGER NOT NULL DEFAULT 1,
    sort INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1
  )`,
  `CREATE INDEX IF NOT EXISTS b2b_doc_types_partner ON b2b_doc_types (partner_id, active)`,
  // Кошик: видалені закупівлі й замовлення клієнтів (знімок для відновлення) і прибрані з закупівлі товари.
  // Хто й коли видалив; партнер бачить свій кошик, видаляють і відновлюють лише наші адміни.
  `CREATE TABLE IF NOT EXISTS b2b_trash (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    order_id INTEGER,
    partner_id INTEGER NOT NULL,
    title TEXT DEFAULT '',
    total REAL DEFAULT 0,
    data TEXT DEFAULT '',
    deleted_by TEXT DEFAULT '',
    by_partner INTEGER DEFAULT 0,
    deleted_at TEXT NOT NULL,
    restored_at TEXT DEFAULT '',
    restored_by TEXT DEFAULT ''
  )`,
  `CREATE INDEX IF NOT EXISTS b2b_trash_partner ON b2b_trash (partner_id, id)`,
  // Нотатки по партнеру (домовленості, дзвінки) і нагадування: remind_at — дата, done — виконано.
  `CREATE TABLE IF NOT EXISTS b2b_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    partner_id INTEGER NOT NULL,
    text TEXT NOT NULL,
    remind_at TEXT DEFAULT '',
    done INTEGER NOT NULL DEFAULT 0,
    user_id INTEGER,
    user_name TEXT DEFAULT '',
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS b2b_notes_partner ON b2b_notes (partner_id, id)`,
  // Особлива маржа на товар для партнера (замість маржі бренду); until — до якої дати діє (акція), порожньо — постійно.
  `CREATE TABLE IF NOT EXISTS b2b_product_margins (
    partner_id INTEGER NOT NULL,
    product_id INTEGER NOT NULL,
    margin REAL NOT NULL,
    until TEXT DEFAULT '',
    created_by TEXT DEFAULT '',
    created_at TEXT NOT NULL,
    PRIMARY KEY (partner_id, product_id)
  )`,
  // Менеджер партнера, якому керівник дозволив самому відправляти (оформлювати, підтверджувати) закупівлі.
  `CREATE TABLE IF NOT EXISTS b2b_team_send (
    user_id INTEGER PRIMARY KEY,
    partner_id INTEGER NOT NULL,
    granted_by TEXT DEFAULT '',
    granted_at TEXT NOT NULL
  )`,
  // Правила маржі й акції: знижка від РРЦ на бренд / категорію / товар (дропшипінг — margin, B2B на склад — margin_wh),
  // на період date_from–date_to (обидва порожні — постійне правило), для всіх партнерів (partners = '') або перелічених (JSON id).
  `CREATE TABLE IF NOT EXISTS b2b_margin_rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT DEFAULT '',
    level TEXT NOT NULL,
    ref_id INTEGER NOT NULL,
    margin REAL NOT NULL,
    margin_wh REAL,
    date_from TEXT DEFAULT '',
    date_to TEXT DEFAULT '',
    partners TEXT DEFAULT '',
    created_by TEXT DEFAULT '',
    created_at TEXT NOT NULL,
    updated_by TEXT DEFAULT '',
    updated_at TEXT DEFAULT '',
    deleted_at TEXT DEFAULT ''
  )`,
  `CREATE INDEX IF NOT EXISTS b2b_margin_rules_ref ON b2b_margin_rules (level, ref_id)`,
  // Акції (margins.js): назва, дати, кому ('' — усім, JSON id) один раз; позиції — правила b2b_margin_rules з promo_id.
  // fix_rrp = 1 — відсоток рахується від РРЦ на початок акції (b2b_promo_rrp), навіть якщо ціну в LP-CRM потім знизили.
  // stopped_at — акцію зупинено вручну (її правила видалено).
  `CREATE TABLE IF NOT EXISTS b2b_promos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    date_from TEXT NOT NULL,
    date_to TEXT NOT NULL,
    partners TEXT DEFAULT '',
    fix_rrp INTEGER DEFAULT 1,
    created_by TEXT DEFAULT '',
    created_at TEXT NOT NULL,
    updated_by TEXT DEFAULT '',
    updated_at TEXT DEFAULT '',
    stopped_at TEXT DEFAULT '',
    deleted_at TEXT DEFAULT ''
  )`,
  // РРЦ товару на початок акції (00:00 за Києвом у день «з»), відновлена з журналу змін цін b2b_price_log.
  `CREATE TABLE IF NOT EXISTS b2b_promo_rrp (
    promo_id INTEGER NOT NULL,
    product_id INTEGER NOT NULL,
    rrp REAL NOT NULL,
    PRIMARY KEY (promo_id, product_id)
  )`,
  // ---------- Новини для партнерів (news.js) ----------
  // body — JSON блоків статті (текст, фото, відео, файл, товар); audience — JSON id партнерів ('' — усім);
  // status — draft | published; publish_at — з якого часу видно (у майбутньому — заплановано);
  // tg — сповістити Telegram-групи партнерів; notified_at — розсилку завершено.
  `CREATE TABLE IF NOT EXISTS b2b_news (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL DEFAULT '',
    summary TEXT DEFAULT '',
    category TEXT DEFAULT 'other',
    brands TEXT DEFAULT '',
    cover INTEGER,
    cover_url TEXT DEFAULT '',
    body TEXT DEFAULT '[]',
    audience TEXT DEFAULT '',
    pinned INTEGER DEFAULT 0,
    tg INTEGER DEFAULT 1,
    status TEXT DEFAULT 'draft',
    publish_at TEXT DEFAULT '',
    notified_at TEXT DEFAULT '',
    created_by TEXT DEFAULT '',
    created_at TEXT NOT NULL,
    updated_by TEXT DEFAULT '',
    updated_at TEXT DEFAULT '',
    deleted_at TEXT DEFAULT ''
  )`,
  `CREATE INDEX IF NOT EXISTS b2b_news_pub ON b2b_news (status, publish_at)`,
  // Файли новин (фото, PDF, відео): до 5 МБ — частинами в D1 (store = 'd1'), більші — у сховищі R2 (store = 'r2').
  `CREATE TABLE IF NOT EXISTS b2b_news_files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    mime TEXT DEFAULT '',
    size INTEGER NOT NULL DEFAULT 0,
    store TEXT DEFAULT 'd1',
    parts INTEGER NOT NULL DEFAULT 0,
    created_by TEXT DEFAULT '',
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS b2b_news_file_parts (
    file_id INTEGER NOT NULL,
    n INTEGER NOT NULL,
    data TEXT NOT NULL,
    PRIMARY KEY (file_id, n)
  )`,
  // Хто з партнерів прочитав (перший, хто відкрив) і кому вже надіслано в Telegram.
  `CREATE TABLE IF NOT EXISTS b2b_news_reads (
    news_id INTEGER NOT NULL,
    partner_id INTEGER NOT NULL,
    user_id INTEGER,
    at TEXT NOT NULL,
    PRIMARY KEY (news_id, partner_id)
  )`,
  `CREATE TABLE IF NOT EXISTS b2b_news_sent (
    news_id INTEGER NOT NULL,
    partner_id INTEGER NOT NULL,
    sent INTEGER DEFAULT 0,
    at TEXT NOT NULL,
    PRIMARY KEY (news_id, partner_id)
  )`,
  ],
  // ---------- етап 3: замовлення для клієнтів партнера ----------
  // supply_id — закупівля, з якої взято товари (порожньо — «без закупівлі»); дані клієнта й ТТН партнера;
  // crm_* — передача в LP-CRM: номер замовлення в CRM (автоматично або вручну), його статус, код, з яким відправили.
  columns: [
    // Хто сформував (відправив) закупівлю — користувач сайту; у Telegram-групах його відмічають, якщо підключено Telegram.
    ['b2b_orders', 'author_id', 'INTEGER'],
    // Повернення замовлення клієнта (статус «returned»): ТТН до нас, на кого їде (partner — юрособа партнера, warranty — номер гарантійного відділу), коментар партнера.
    ['b2b_orders', 'return_ttn', "TEXT DEFAULT ''"],
    ['b2b_orders', 'return_to', "TEXT DEFAULT ''"],
    ['b2b_orders', 'return_note', "TEXT DEFAULT ''"],
    ['b2b_orders', 'returned_at', "TEXT DEFAULT ''"],
    // Новини: public — відкрита всім без входу (без партнерських цін; за замовчуванням), 0 — лише партнерам після входу;
    // tg_short — «Коротко для Telegram» (до 4 рядків); tg_photo — file_id фото в Telegram (щоб не завантажувати вдруге).
    ['b2b_news', 'public', 'INTEGER DEFAULT 1'],
    ['b2b_news', 'tg_short', "TEXT DEFAULT ''"],
    ['b2b_news', 'tg_photo', "TEXT DEFAULT ''"],
    // «ТТН створює Ековент»: партнер заповнює отримувача (ПІБ, телефон, відділення / поштомат / адреса НП) без ТТН і маркування,
    // ТТН створює адмін через API НП із нашого кабінету (np_accounts) перед передачею в LP-CRM.
    ['b2b_partners', 'ttn_by_us', 'INTEGER DEFAULT 0'],
    ['b2b_orders', 'np_recipient', "TEXT DEFAULT ''"],
    ['b2b_orders', 'np_doc_ref', "TEXT DEFAULT ''"],
    ['b2b_orders', 'np_account', 'INTEGER'],
    ['b2b_orders', 'np_meta', "TEXT DEFAULT ''"],
    ['b2b_orders', 'supply_id', 'INTEGER'],
    ['b2b_orders', 'client_name', "TEXT DEFAULT ''"],
    ['b2b_orders', 'client_phone', "TEXT DEFAULT ''"],
    ['b2b_orders', 'ttn', "TEXT DEFAULT ''"],
    ['b2b_orders', 'crm_id', "TEXT DEFAULT ''"],
    ['b2b_orders', 'crm_status', "TEXT DEFAULT ''"],
    ['b2b_orders', 'crm_checked_at', "TEXT DEFAULT ''"],
    ['b2b_orders', 'crm_sent_at', "TEXT DEFAULT ''"],
    ['b2b_orders', 'crm_ext', "TEXT DEFAULT ''"],
    // «Терміново» — партнер (або наш менеджер) позначає замовлення клієнта, щоб його виділити й зібрати першим.
    ['b2b_orders', 'urgent', 'INTEGER NOT NULL DEFAULT 0'],
    // Повернення товару в закупівлю (відмова клієнта на пошті → посилка на нашому складі): restock_state — '' / 'wait'
    // (у LP-CRM «Повернуто на склад», чекає перевірки адміна) / 'done' (повернуто в закупівлю) / 'skip' (не повертати);
    // b2b_order_items.restocked — скільки одиниць рядка повернуто в закупівлю (не рахуються в «Розписано»).
    ['b2b_orders', 'restock_state', "TEXT DEFAULT ''"],
    ['b2b_orders', 'restock_seen_at', "TEXT DEFAULT ''"],
    ['b2b_orders', 'restock_at', "TEXT DEFAULT ''"],
    ['b2b_orders', 'restock_by', "TEXT DEFAULT ''"],
    ['b2b_orders', 'restock_note', "TEXT DEFAULT ''"],
    ['b2b_order_items', 'restocked', 'INTEGER DEFAULT 0'],
    // Акт звірки: наша юрособа-постачальник (з PDF рахунку / накладної BAS або вручну) і дата видаткової накладної.
    ['b2b_orders', 'seller', "TEXT DEFAULT ''"],
    ['b2b_orders', 'seller_code', "TEXT DEFAULT ''"],
    ['b2b_orders', 'waybill_date', "TEXT DEFAULT ''"],
    // Коментар менеджера при скасуванні (партнер бачить на сторінці замовлення і в сповіщенні).
    ['b2b_orders', 'cancel_note', "TEXT DEFAULT ''"],
    // Запит на зміну способу отримання (JSON): від партнера — чекає менеджера, від менеджера — чекає партнера.
    ['b2b_orders', 'delivery_req', "TEXT DEFAULT ''"],
    // Коли менеджер надіслав запит «переробити рахунок/накладну» у «Фінансові питання».
    ['b2b_orders', 'reinvoice_sent', "TEXT DEFAULT ''"],
    // Друга маржа — для закупівлі «на склад партнера» (NULL — та сама, що для відправки клієнтам): на бренд і окрема на товар.
    ['b2b_margins', 'margin_wh', 'REAL'],
    ['b2b_product_margins', 'margin_wh', 'REAL'],
    // Журнал маржі: '' — для відправки клієнтам, 'wh' — для закупівлі на склад партнера.
    ['b2b_margin_log', 'kind', "TEXT DEFAULT ''"],
    // етап 3а: команда партнера (роль у команді, хто додав) і видалені партнери (з замовленнями — в архіві)
    ['users', 'partner_role', "TEXT DEFAULT ''"],
    ['users', 'added_by', "TEXT DEFAULT ''"],
    ['b2b_partners', 'deleted_at', "TEXT DEFAULT ''"],
    // Telegram-група партнера: туди бот дублює закупівлі, рахунки й накладні (файлами), оплату.
    ['b2b_partners', 'tg_group', "TEXT DEFAULT ''"],
    ['b2b_partners', 'tg_group_title', "TEXT DEFAULT ''"],
    ['b2b_partners', 'tg_group_code', "TEXT DEFAULT ''"],
    // Коли партнеру востаннє надіслали зміни цін (кнопка «Надіслати зміни цін»).
    ['b2b_partners', 'prices_sent_at', "TEXT DEFAULT ''"],
    // «Фінансові питання»: повідомлення бота із запитом рахунку, повідомлення з рахунком (відповідь на нього — запит
    // накладної), повідомлення із запитом накладної.
    ['b2b_orders', 'fin_req_msg', 'INTEGER'],
    ['b2b_orders', 'fin_inv_msg', 'INTEGER'],
    ['b2b_orders', 'fin_pay_msg', 'INTEGER'],
    ['b2b_orders', 'fin_done', 'INTEGER DEFAULT 0'], // підсумок «закупівлю закрито» вже надіслано
    // Маркування: відбиток файлу й ТТН з етикетки — те саме маркування не можна додати у два замовлення.
    ['b2b_files', 'hash', "TEXT DEFAULT ''"],
    ['b2b_files', 'ttn', "TEXT DEFAULT ''"],
    // На який наш рахунок прийшла оплата (для коментаря в LP-CRM).
    ['b2b_payments', 'account', "TEXT DEFAULT ''"],
    // У групу партнера вже надіслано «усі замовлення закупівлі взято в роботу складом».
    ['b2b_orders', 'group_done', 'INTEGER DEFAULT 0'],
    // Юрособа партнера за замовчуванням для закупівель.
    ['b2b_partners', 'default_entity', 'INTEGER'],
    // Спосіб отримання закупівлі: np — відправка клієнтам (замовлення клієнтів), pickup — самовивіз усієї закупівлі.
    ['b2b_orders', 'delivery', "TEXT DEFAULT 'np'"],
    // Документ партнера (kind = 'doc'): вид документа з b2b_doc_types.
    ['b2b_files', 'doc_type', 'INTEGER'],
    // Відстрочка оплати: партнеру — дні й ліміт (задає адмін); закупівлі — умови, дні, строк і останнє нагадування.
    ['b2b_partners', 'postpay_days', 'INTEGER DEFAULT 0'],
    ['b2b_partners', 'postpay_limit', 'REAL'],
    ['b2b_orders', 'pay_terms', "TEXT DEFAULT 'prepay'"],
    ['b2b_orders', 'pay_days', 'INTEGER DEFAULT 0'],
    ['b2b_orders', 'due_date', "TEXT DEFAULT ''"],
    ['b2b_orders', 'due_notified', "TEXT DEFAULT ''"],
    // Пауза партнера: кабінет доступний, нові закупівлі й замовлення — ні; причина показується партнеру.
    ['b2b_partners', 'paused', 'INTEGER DEFAULT 0'],
    ['b2b_partners', 'pause_note', "TEXT DEFAULT ''"],
    // Закупівлю змінено після рахунку: який рахунок (і накладну) переробити; коли — старі файли рахунку замінюються новим.
    ['b2b_orders', 'reinvoice', "TEXT DEFAULT ''"],
    ['b2b_orders', 'reinvoiced_at', "TEXT DEFAULT ''"],
    // Замовлення клієнта змінив наш менеджер — чекає підтвердження партнера (JSON: як було, що змінено, хто, коли);
    // доки не підтверджено — у LP-CRM не передається. crm_old — номер старого замовлення в CRM, якщо його анульовано.
    ['b2b_orders', 'pending', "TEXT DEFAULT ''"],
    ['b2b_orders', 'crm_old', "TEXT DEFAULT ''"],
    // «Оплачено» вручну — обов'язковий коментар (напр., «гарантійна заміна — товар повернуто»).
    ['b2b_orders', 'paid_note', "TEXT DEFAULT ''"],
    // Самовивіз: хто забирає зі складу (JSON: name, phone, note) — вносить партнер; останній — підказка для наступних.
    ['b2b_orders', 'pickup_by', "TEXT DEFAULT ''"],
    ['b2b_partners', 'pickup_last', "TEXT DEFAULT ''"],
    // Обміни: фото/відео заявки (b2b_files.claim_id) і обмінна закупівля (b2b_orders.claim_id).
    ['b2b_files', 'claim_id', 'INTEGER'],
    ['b2b_orders', 'claim_id', 'INTEGER'],
    // документи з групи: звідки (private | fin), на яке повідомлення відповісти, хто надіслав, з чого вибирати
    ['b2b_tg_docs', 'source', "TEXT DEFAULT 'private'"],
    ['b2b_tg_docs', 'reply_to', 'INTEGER'],
    ['b2b_tg_docs', 'tg_name', "TEXT DEFAULT ''"],
    ['b2b_tg_docs', 'choices', "TEXT DEFAULT ''"],
    // Ліміти партнера (порожньо — типові): відкрита закупівля і всі неоплачені закупівлі.
    ['b2b_partners', 'open_limit', 'REAL'],
    // Відстрочка підвищення цін, годин: після підвищення РРЦ партнер ще N годин замовляє за старою ціною (NULL — загальна з налаштувань).
    ['b2b_partners', 'price_grace_hours', 'INTEGER'],
    ['b2b_partners', 'unpaid_limit', 'REAL'],
    // Закупівля, яку створили ми: відправка всієї закупівлі на склад партнера — отримувач (JSON: name, phone, address);
    // склад партнера за замовчуванням (підставляється в нові такі закупівлі).
    ['b2b_orders', 'ship_to', "TEXT DEFAULT ''"],
    ['b2b_partners', 'wh_name', "TEXT DEFAULT ''"],
    ['b2b_partners', 'wh_phone', "TEXT DEFAULT ''"],
    ['b2b_partners', 'wh_address', "TEXT DEFAULT ''"],
    // Відповідальний менеджер (users.id); автопауза при простроченні: поставлено автоматично / знято вручну (дата).
    ['b2b_partners', 'manager_id', 'INTEGER'],
    ['b2b_partners', 'paused_auto', 'INTEGER DEFAULT 0'],
    ['b2b_partners', 'pause_override', "TEXT DEFAULT ''"],
    // Новинки каталогу: коли товар уперше отримав РРЦ; коли адмін надіслав (або відмітив) його партнерам.
    ['b2b_catalog', 'first_priced_at', "TEXT DEFAULT ''"],
    ['b2b_catalog', 'announced_at', "TEXT DEFAULT ''"],
    // API: № замовлення в системі партнера (external_id) — щоб повторний запит не створив дубль.
    ['b2b_orders', 'ext_id', "TEXT DEFAULT ''"],
    // Позиція акції b2b_promos (0 — окреме правило).
    ['b2b_margin_rules', 'promo_id', 'INTEGER DEFAULT 0'],
    // Чернетка акції (draft = 1): її позиції лежать з deleted_at = 'draft' і не діють, доки акцію не запустять.
    // min_margin — мінімальна маржа партнера, % від акційної роздрібної ціни (sale_price позиції-товару):
    // якщо звичайна знижка дає менше, відсоток позиції піднімається (margin — підсумковий, margin_set — як ввели).
    ['b2b_promos', 'draft', 'INTEGER DEFAULT 0'],
    ['b2b_promos', 'min_margin', 'REAL'],
    ['b2b_margin_rules', 'sale_price', 'REAL'],
    ['b2b_margin_rules', 'margin_set', 'REAL'],
    ['b2b_margin_rules', 'margin_wh_set', 'REAL'],
    // Пара товару на сайті (NULL — не знайдено, 0 — на сайті немає) і наявність на момент оформлення закупівлі (JSON).
    ['b2b_catalog', 'site_id', 'INTEGER'],
    ['b2b_orders', 'site_stock', "TEXT DEFAULT ''"],
  ],
  // Індекси на нові колонки — після ALTER TABLE (у старих базах колонок ще немає, коли створюються таблиці).
  async seed(db) {
    await db.batch([
      [`CREATE INDEX IF NOT EXISTS b2b_orders_supply ON b2b_orders (supply_id)`, []],
      [`CREATE INDEX IF NOT EXISTS b2b_orders_kind ON b2b_orders (kind, partner_id, id)`, []],
      [`CREATE INDEX IF NOT EXISTS b2b_orders_created ON b2b_orders (created_at)`, []],
      [`CREATE INDEX IF NOT EXISTS b2b_files_hash ON b2b_files (hash)`, []],
      [`CREATE INDEX IF NOT EXISTS b2b_files_ttn ON b2b_files (ttn)`, []],
      [`CREATE INDEX IF NOT EXISTS b2b_orders_ttn ON b2b_orders (ttn)`, []],
      // Сторінка накладної: чи це замовлення B2B-партнера (за № / кодом замовлення в LP-CRM).
      [`CREATE INDEX IF NOT EXISTS b2b_orders_crm ON b2b_orders (crm_id) WHERE crm_id != ''`, []],
      [`CREATE INDEX IF NOT EXISTS b2b_orders_crmext ON b2b_orders (crm_ext) WHERE crm_ext != ''`, []],
      [`CREATE INDEX IF NOT EXISTS b2b_orders_restock ON b2b_orders (restock_state) WHERE restock_state != ''`, []],
      [`CREATE INDEX IF NOT EXISTS b2b_payments_payer ON b2b_payments (payer_code)`, []],
      [`CREATE UNIQUE INDEX IF NOT EXISTS b2b_orders_ext ON b2b_orders (partner_id, ext_id) WHERE ext_id != ''`, []],
      [`CREATE INDEX IF NOT EXISTS b2b_orders_upd ON b2b_orders (partner_id, updated_at)`, []],
      [`CREATE INDEX IF NOT EXISTS b2b_margin_rules_promo ON b2b_margin_rules (promo_id) WHERE promo_id > 0`, []],
    ]);
    // Один раз: усе, що вже мало РРЦ до появи новинок, — не новинка (інакше першою розсилкою пішов би весь каталог).
    const done = await db.get(`SELECT value FROM settings WHERE key = 'b2b_newprod_init'`);
    if (!done) {
      await db.batch([
        [`UPDATE b2b_catalog SET first_priced_at = 'до новинок', announced_at = 'до новинок' WHERE rrp > 0 AND first_priced_at = ''`, []],
        [`INSERT INTO settings (key, value) VALUES ('b2b_newprod_init', ?) ON CONFLICT(key) DO NOTHING`, [new Date().toISOString()]],
      ]);
    }
  },
};
