// Схема модуля «Маркетплейси»: замовлення магазинів Розетки, Prom і Епіцентру за останні тижні (для перегляду).
// version — підвищуйте при зміні схеми модуля: тоді міграція цього модуля виконається знову.

export const schema = {
  name: 'market',
  version: 29,
  tables: [
  // «Покупці» (inbox.js): звернення з кабінету Розетки — чати по замовленнях (kind 'order') і по товарах ('item'),
  // питання ('question') і відгуки ('review') про товари, відгуки про магазин ('shop'), переписка з ROZETKA ('support').
  // msgs — гілка JSON [{who: buyer|shop|rz, text, at, by}]; buyer_at / shop_at — останнє повідомлення покупця (Розетки) і магазину;
  // state: wait — чекає відповіді, done — відповіли, skip — відповідь не потрібна. sig — підпис даних (незмінене не перезаписуємо).
  // ai_* — порада ШІ (готує Claude через конектор): текст, пояснення й джерела (ai_note, JSON), позначки (ai_flags, JSON),
  // ai_human — потрібна людина, ai_for — для якого повідомлення покупця (buyer_at), ai_ask — менеджер попросив інший варіант.
  // sent_* — що надіслав менеджер; sent_ai: 0 без поради, 1 порада без змін, 2 порада зі змінами.
  `CREATE TABLE IF NOT EXISTS mp_inbox (
    account_id INTEGER NOT NULL,
    kind TEXT NOT NULL,
    id TEXT NOT NULL,
    order_id TEXT DEFAULT '',
    item_id TEXT DEFAULT '',
    item_name TEXT DEFAULT '',
    author TEXT DEFAULT '',
    user_id TEXT DEFAULT '',
    subject TEXT DEFAULT '',
    last_text TEXT DEFAULT '',
    mark INTEGER DEFAULT 0,
    extra TEXT DEFAULT '{}',
    msgs TEXT DEFAULT '[]',
    created_at TEXT DEFAULT '',
    buyer_at TEXT DEFAULT '',
    shop_at TEXT DEFAULT '',
    state TEXT DEFAULT 'wait',
    rz_status TEXT DEFAULT '',
    sig TEXT DEFAULT '',
    ai_text TEXT DEFAULT '',
    ai_note TEXT DEFAULT '',
    ai_flags TEXT DEFAULT '[]',
    ai_human INTEGER DEFAULT 0,
    ai_for TEXT DEFAULT '',
    ai_at TEXT DEFAULT '',
    ai_ask TEXT DEFAULT '',
    sent_text TEXT DEFAULT '',
    sent_by TEXT DEFAULT '',
    sent_at TEXT DEFAULT '',
    sent_ai INTEGER DEFAULT 0,
    skip_by TEXT DEFAULT '',
    skip_at TEXT DEFAULT '',
    synced_at TEXT DEFAULT '',
    PRIMARY KEY (account_id, kind, id)
  )`,
  `CREATE INDEX IF NOT EXISTS mp_inbox_state ON mp_inbox (state, kind, buyer_at)`,
  // Реклама Розетки: товари (оголошення), прибрані зі списку кампанії в сервісі (у Розетці — на паузі / завершені / як є).
  `CREATE TABLE IF NOT EXISTS mp_ads_hidden (
    account_id INTEGER NOT NULL,
    ad_id INTEGER NOT NULL,
    at TEXT NOT NULL,
    by TEXT DEFAULT '',
    PRIMARY KEY (account_id, ad_id)
  )`,
  // Реклама Розетки: історія ставок оголошень (товар у кампанії). Пишемо, коли ставка змінилась: через сервіс (by — хто)
  // або помічено в Розетці (by = '' — змінили в кабінеті). prev = NULL — перше спостереження (відтоді відстежуємо).
  `CREATE TABLE IF NOT EXISTS mp_ads_rates (
    account_id INTEGER NOT NULL,
    ad_id INTEGER NOT NULL,
    at TEXT NOT NULL,
    rate REAL,
    prev REAL,
    by TEXT DEFAULT '',
    PRIMARY KEY (account_id, ad_id, at)
  )`,
  // Реклама Розетки: знімок статистики за весь час (як віддає Розетка) — перший за кожен день (київський).
  // Різниця знімків = витрати / кліки за день чи період (Розетка сама за датами не фільтрує). kind: c — кампанія, i — оголошення (товар у кампанії).
  `CREATE TABLE IF NOT EXISTS mp_ads_snap (
    account_id INTEGER NOT NULL,
    kind TEXT NOT NULL,
    ref_id INTEGER NOT NULL,
    day TEXT NOT NULL,
    campaign_id INTEGER,
    money REAL DEFAULT 0,
    clicks INTEGER DEFAULT 0,
    views INTEGER DEFAULT 0,
    orders INTEGER DEFAULT 0,
    at TEXT DEFAULT '',
    PRIMARY KEY (account_id, kind, ref_id, day)
  )`,
  `CREATE INDEX IF NOT EXISTS mp_ads_snap_day ON mp_ads_snap (day)`,
  // Особисті входи менеджерів у кабінет продавця Розетки (rzme.js): дії від їхнього імені. state — ok | bad (Розетка не прийняла вхід).
  `CREATE TABLE IF NOT EXISTS rz_user_logins (
    user_id INTEGER NOT NULL,
    account_id INTEGER NOT NULL,
    username TEXT NOT NULL DEFAULT '',
    password TEXT NOT NULL DEFAULT '',
    token TEXT DEFAULT '',
    token_at TEXT DEFAULT '',
    state TEXT NOT NULL DEFAULT 'ok',
    error TEXT DEFAULT '',
    checked_at TEXT DEFAULT '',
    updated_at TEXT DEFAULT '',
    PRIMARY KEY (user_id, account_id)
  )`,
  // Товари магазинів маркетплейсів (з замовлень) і їх прив'язка до товарів LP-CRM (див. items.js).
  // Кілька товарів маркетплейсу (дублі, інший магазин) можуть вести до одного product_id; link_source — manual | learned |
  // copied | code | sku | unlink; in_shop — товар ще є в магазині (для майбутнього списку товарів кабінету).
  `CREATE TABLE IF NOT EXISTS mp_items (
    mp TEXT NOT NULL,
    account_id INTEGER NOT NULL,
    item_id TEXT NOT NULL,
    name TEXT DEFAULT '',
    article TEXT DEFAULT '',
    offer_id TEXT DEFAULT '',
    photo TEXT DEFAULT '',
    url TEXT DEFAULT '',
    category TEXT DEFAULT '',
    first_seen TEXT DEFAULT '',
    last_seen TEXT DEFAULT '',
    in_shop INTEGER NOT NULL DEFAULT 1,
    product_id INTEGER,
    link_source TEXT DEFAULT '',
    link_by TEXT DEFAULT '',
    link_at TEXT DEFAULT '',
    PRIMARY KEY (mp, account_id, item_id)
  )`,
  `CREATE INDEX IF NOT EXISTS mp_items_article ON mp_items (mp, article)`,
  `CREATE INDEX IF NOT EXISTS mp_items_product ON mp_items (product_id)`,
  // Журнал прив'язок: хто, коли, що змінив (old → new product_id).
  `CREATE TABLE IF NOT EXISTS mp_items_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    mp TEXT NOT NULL,
    account_id INTEGER NOT NULL,
    item_id TEXT NOT NULL,
    old_product_id INTEGER,
    new_product_id INTEGER,
    source TEXT DEFAULT '',
    by TEXT DEFAULT '',
    at TEXT DEFAULT ''
  )`,
  // Комплект: додаткові товари LP-CRM для одного товару маркетплейсу (pos ≥ 1; основний — mp_items.product_id і qty).
  // qty — скільки штук на 1 шт товару маркетплейсу; price — фіксована ціна за штуку (основний отримує решту ціни).
  `CREATE TABLE IF NOT EXISTS mp_item_parts (
    mp TEXT NOT NULL,
    account_id INTEGER NOT NULL,
    item_id TEXT NOT NULL,
    pos INTEGER NOT NULL,
    product_id INTEGER NOT NULL,
    qty REAL NOT NULL DEFAULT 1,
    price REAL NOT NULL DEFAULT 0,
    PRIMARY KEY (mp, account_id, item_id, pos)
  )`,
  // Товар Розетки → товар LP-CRM (для «Створити в LP-CRM»; запам'ятовується після першого разу).
  `CREATE TABLE IF NOT EXISTS mp_crm_items (
    mp TEXT NOT NULL,
    item_id TEXT NOT NULL,
    product_id INTEGER NOT NULL,
    name TEXT DEFAULT '',
    updated_at TEXT DEFAULT '',
    PRIMARY KEY (mp, item_id)
  )`,
  // mp — rozetka | prom | epc; account_id — магазин у налаштуваннях доставки; items — JSON [{ name, qty, price }].
  `CREATE TABLE IF NOT EXISTS mp_orders (
    mp TEXT NOT NULL,
    account_id INTEGER NOT NULL,
    id TEXT NOT NULL,
    number TEXT DEFAULT '',
    created_at TEXT DEFAULT '',
    changed_at TEXT DEFAULT '',
    status TEXT DEFAULT '',
    status_name TEXT DEFAULT '',
    customer TEXT DEFAULT '',
    phone TEXT DEFAULT '',
    total REAL DEFAULT 0,
    delivery TEXT DEFAULT '',
    ttn TEXT DEFAULT '',
    items TEXT DEFAULT '[]',
    synced_at TEXT DEFAULT '',
    PRIMARY KEY (mp, account_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS mp_orders_list ON mp_orders (mp, account_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS mp_orders_created ON mp_orders (created_at)`,

  // Стан синхронізації магазину: since — з якого часу брати зміни; незавершений прохід (кілька сторінок за раз) —
  // cursor (наступна сторінка), run_from і run_started — його межі; остання помилка.
  `CREATE TABLE IF NOT EXISTS mp_sync (
    mp TEXT NOT NULL,
    account_id INTEGER NOT NULL,
    synced_at TEXT DEFAULT '',
    since TEXT DEFAULT '',
    cursor TEXT DEFAULT '',
    run_from TEXT DEFAULT '',
    run_started TEXT DEFAULT '',
    error TEXT DEFAULT '',
    error_at TEXT DEFAULT '',
    PRIMARY KEY (mp, account_id)
  )`,
  // Відгуки на товари Розетки, прив'язані до замовлень (orders_id у відгуку) — щоб бачити, хто з покупців ще не залишив відгук.
  `CREATE TABLE IF NOT EXISTS mp_reviews (
    mp TEXT NOT NULL,
    account_id INTEGER NOT NULL,
    id TEXT NOT NULL,
    order_id TEXT DEFAULT '',
    goods TEXT DEFAULT '',
    mark INTEGER DEFAULT 0,
    name TEXT DEFAULT '',
    text TEXT DEFAULT '',
    status TEXT DEFAULT '',
    created_at TEXT DEFAULT '',
    changed_at TEXT DEFAULT '',
    PRIMARY KEY (mp, account_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS mp_reviews_order ON mp_reviews (mp, account_id, order_id)`,
  // Нагадування про відгук: кожен дотик менеджера (at — за Києвом, як дати відгуків; person: '' — замовник, recipient — отримувач).
  `CREATE TABLE IF NOT EXISTS mp_review_asks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL,
    order_id TEXT NOT NULL,
    at TEXT NOT NULL,
    by_id INTEGER DEFAULT 0,
    by_name TEXT DEFAULT '',
    via TEXT DEFAULT '',
    tpl TEXT DEFAULT '',
    person TEXT DEFAULT ''
  )`,
  `CREATE INDEX IF NOT EXISTS mp_review_asks_order ON mp_review_asks (order_id)`,
  `CREATE INDEX IF NOT EXISTS mp_review_asks_at ON mp_review_asks (at)`,
  // Шаблони нагадувань — спільні для всіх менеджерів; main — підставляється першим.
  `CREATE TABLE IF NOT EXISTS mp_review_tpl (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    text TEXT NOT NULL,
    main INTEGER DEFAULT 0,
    updated_at TEXT DEFAULT '',
    updated_by TEXT DEFAULT ''
  )`,
  // «Для зарплати» (reviewpay.js): кому рахуємо (words — назви товарів через «;», порожньо — решта магазину),
  // зарахування місяця (скасоване лишається в історії) і самі зараховані відгуки — кожен лише один раз.
  `CREATE TABLE IF NOT EXISTS mp_review_pay_rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    who TEXT NOT NULL,
    account_id INTEGER NOT NULL,
    words TEXT NOT NULL DEFAULT ''
  )`,
  `CREATE TABLE IF NOT EXISTS mp_review_pay_batch (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    month TEXT NOT NULL,
    at TEXT NOT NULL,
    by_name TEXT NOT NULL DEFAULT '',
    n INTEGER NOT NULL DEFAULT 0,
    undone_at TEXT NOT NULL DEFAULT '',
    undone_by TEXT NOT NULL DEFAULT ''
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS mp_review_pay_batch_m ON mp_review_pay_batch (month) WHERE undone_at = ''`,
  `CREATE TABLE IF NOT EXISTS mp_review_pay (
    id TEXT PRIMARY KEY,
    batch_id INTEGER NOT NULL,
    who TEXT NOT NULL,
    account_id INTEGER NOT NULL,
    order_id TEXT NOT NULL DEFAULT '',
    goods TEXT NOT NULL DEFAULT '',
    mark INTEGER NOT NULL DEFAULT 0,
    at TEXT NOT NULL DEFAULT ''
  )`,
  `CREATE INDEX IF NOT EXISTS mp_review_pay_b ON mp_review_pay (batch_id)`,
  // tag — причина негативного відгуку: goods (товар), sale (продаж); skip — власник вирішив не рахувати
  `CREATE TABLE IF NOT EXISTS mp_review_pay_note (
    id TEXT PRIMARY KEY,
    tag TEXT NOT NULL DEFAULT '',
    skip INTEGER NOT NULL DEFAULT 0
  )`,
  // Реклама Епіцентру (Epicentr Ads): API реклами немає — статистику кампанії завантажують файлом CSV з кабінету (epcads.js).
  // Кампанія — дата старту реклами (вводять при першому завантаженні, далі береться звідси).
  `CREATE TABLE IF NOT EXISTS mp_epc_ads_camp (
    account_id INTEGER NOT NULL,
    campaign_id TEXT NOT NULL,
    title TEXT DEFAULT '',
    start_date TEXT DEFAULT '',
    updated_at TEXT DEFAULT '',
    PRIMARY KEY (account_id, campaign_id)
  )`,
  // Кожне завантаження файлу: статистика за весь час кампанії станом на period_to. campaign, items — JSON з файлу.
  `CREATE TABLE IF NOT EXISTS mp_epc_ads_upload (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL,
    campaign_id TEXT NOT NULL,
    period_from TEXT DEFAULT '',
    period_to TEXT DEFAULT '',
    uploaded_at TEXT DEFAULT '',
    by TEXT DEFAULT '',
    campaign TEXT DEFAULT '{}',
    items TEXT DEFAULT '[]'
  )`,
  `CREATE INDEX IF NOT EXISTS mp_epc_ads_upload_c ON mp_epc_ads_upload (account_id, campaign_id, period_to)`,
  // Ключі програми «папка на ПК» (лише надсилання файлів статистики Epicentr Ads у свій магазин). Зберігаємо хеш, не ключ.
  `CREATE TABLE IF NOT EXISTS mp_epc_ads_keys (
    hash TEXT PRIMARY KEY,
    account_id INTEGER NOT NULL,
    prefix TEXT DEFAULT '',
    created_at TEXT DEFAULT '',
    by TEXT DEFAULT '',
    used_at TEXT DEFAULT '',
    revoked_at TEXT DEFAULT ''
  )`,
  // Список товарів магазину Епіцентру (файл .xlsx з кабінету продавця): names — JSON повних назв. Один рядок на магазин.
  // За ним визначаємо магазин файлу реклами, навіть коли товар ще ніхто не купував.
  `CREATE TABLE IF NOT EXISTS mp_epc_goods (
    account_id INTEGER PRIMARY KEY,
    names TEXT NOT NULL DEFAULT '[]',
    n INTEGER NOT NULL DEFAULT 0,
    at TEXT NOT NULL DEFAULT '',
    by TEXT NOT NULL DEFAULT ''
  )`,
  // Замовлення LP-CRM за останні 60 днів — для «Знайти в LP-CRM» за ТТН і телефоном (crmindex.js)
  `CREATE TABLE IF NOT EXISTS mp_crm_index (
    code TEXT PRIMARY KEY,
    status INTEGER NOT NULL DEFAULT 0,
    day TEXT NOT NULL DEFAULT '',
    ttn TEXT NOT NULL DEFAULT '',
    phone TEXT NOT NULL DEFAULT ''
  )`,
  `CREATE INDEX IF NOT EXISTS mp_crm_index_ttn ON mp_crm_index (ttn)`,
  `CREATE INDEX IF NOT EXISTS mp_crm_index_phone ON mp_crm_index (phone)`,
  ],
  // після додавання колонок: дублі (кілька замовлень одного покупця) — пошук за останніми 9 цифрами телефону й за активними
  after: [
    `CREATE INDEX IF NOT EXISTS mp_reviews_goods ON mp_reviews (mp, account_id, goods_id)`,
    `CREATE INDEX IF NOT EXISTS mp_reviews_any ON mp_reviews (mp, order_id)`,
    // нагадування, зроблені до появи журналу (asked_at — UTC; літній час скінчився 25.10.2026)
    `INSERT INTO mp_review_asks (account_id, order_id, at, by_name, via)
      SELECT account_id, id, datetime(asked_at, CASE WHEN asked_at < '2026-10-25T01' THEN '+3 hours' ELSE '+2 hours' END), asked_by, asked_via FROM mp_orders
      WHERE mp = 'rozetka' AND asked_at != '' AND NOT EXISTS (SELECT 1 FROM mp_review_asks a WHERE a.order_id = mp_orders.id AND a.account_id = mp_orders.account_id)`,
    `CREATE INDEX IF NOT EXISTS mp_orders_crm ON mp_orders (crm_code)`,
    `CREATE INDEX IF NOT EXISTS mp_orders_p9 ON mp_orders (substr(phone, -9))`,
    `CREATE INDEX IF NOT EXISTS mp_orders_active ON mp_orders (mp, status_group)`,
  ],
  columns: [
    // «Для зарплати»: хто ця людина на порталі (users.id) і чи зараховано за нагадуванням
    ['mp_review_pay_rules', 'user_id', 'INTEGER DEFAULT 0'],
    ['mp_review_pay', 'by_ask', 'INTEGER DEFAULT 0'],
    // Реклама: останнє значення дня (для «сьогодні» без запиту до Розетки) і день старту реклами (до нього витрат не було).
    ['mp_ads_snap', 'last_money', 'REAL'],
    ['mp_ads_snap', 'last_clicks', 'INTEGER'],
    ['mp_ads_snap', 'last_at', "TEXT DEFAULT ''"],
    ['mp_ads_snap', 'start_day', "TEXT DEFAULT ''"],
    // Кампанія: залишок бюджету на день при останньому знімку і коли сьогодні його вичерпано (exact = бачили перехід з >0 до ≤0).
    ['mp_ads_snap', 'last_left', 'REAL'],
    ['mp_ads_snap', 'exhausted_at', "TEXT DEFAULT ''"],
    ['mp_ads_snap', 'exhausted_exact', 'INTEGER DEFAULT 0'],
    // Кампанія: бюджет на день при останньому знімку — «вчора» = цей бюджет − залишок на кінець дня (бюджет могли змінити).
    ['mp_ads_snap', 'last_budget', 'REAL'],
    // Прив'язка товару, підтверджена людиною (вікно «Підтвердіть товари для LP-CRM») — окремо для кожного магазину;
    // qty — скільки штук основного товару LP-CRM на 1 шт товару маркетплейсу.
    ['mp_items', 'qty', 'REAL'],
    ['mp_items', 'confirmed_at', "TEXT DEFAULT ''"],
    ['mp_items', 'confirmed_by', "TEXT DEFAULT ''"],
    // Історія магазину (Розетка — за 4 роки): по місяцях назад від сьогодні за датою створення.
    // hist_from — найдавніша дата; hist_to — кінець наступного місяця-вікна; hist_page — сторінка у вікні; hist_done — усе.
    ['mp_sync', 'hist_from', "TEXT DEFAULT ''"],
    ['mp_sync', 'hist_to', "TEXT DEFAULT ''"],
    ['mp_sync', 'hist_page', 'INTEGER DEFAULT 1'],
    ['mp_sync', 'hist_done', 'INTEGER DEFAULT 0'],
    ['mp_sync', 'hist_saved', 'INTEGER DEFAULT 0'],
    ['mp_sync', 'hist_error', "TEXT DEFAULT ''"],
    // Для пошуку без урахування регістру (SQLite LIKE не вміє це для кирилиці): номер, клієнт, телефон, ТТН малими літерами.
    ['mp_epc_ads_upload', 'spend', 'REAL'], // сума витрат файлу (для графіка за період); NULL — старі файли, рахуємо з items
    ['mp_orders', 'search', "TEXT DEFAULT ''"],
    // Період історії обирають при запуску: hist_end — його кінець (для відсотка прогресу);
    // keep_from — з якої дати зберігати замовлення магазину (найдавніша з усіх завантажених історій; '' — 4 роки).
    ['mp_sync', 'hist_end', "TEXT DEFAULT ''"],
    ['mp_sync', 'keep_from', "TEXT DEFAULT ''"],
    // Розетка: отримувач, якщо інший за замовника (тоді відгук можуть залишити обидва); товар відгуку.
    ['mp_orders', 'recipient', "TEXT DEFAULT ''"],
    ['mp_orders', 'recipient_phone', "TEXT DEFAULT ''"],
    ['mp_reviews', 'goods_id', "TEXT DEFAULT ''"],
    // Відгуки (Розетка): status_group — група статусу (2 — успішні; 0 — невідомо, для старих рядків — за кодом статусу);
    // review_n — скільки відгуків на товари з цього замовлення, review_mark — найнижча оцінка (1–5, 0 — без оцінки);
    // asked_* — менеджер нагадав про відгук: коли, хто, яким способом.
    ['mp_orders', 'status_group', 'INTEGER DEFAULT 0'],
    ['mp_orders', 'review_n', 'INTEGER DEFAULT 0'],
    ['mp_orders', 'review_mark', 'INTEGER DEFAULT 0'],
    ['mp_orders', 'asked_at', "TEXT DEFAULT ''"],
    ['mp_orders', 'asked_by', "TEXT DEFAULT ''"],
    ['mp_orders', 'asked_via', "TEXT DEFAULT ''"],
    // Завантаження відгуків магазину: rv_page — сторінка незавершеного проходу (0 — немає), rv_run — коли він почався,
    // rv_full — перше (повне) завантаження зроблено, rv_at — початок останнього завершеного проходу, rv_n — усього відгуків.
    ['mp_sync', 'rv_page', 'INTEGER DEFAULT 0'],
    ['mp_sync', 'rv_run', "TEXT DEFAULT ''"],
    ['mp_sync', 'rv_full', 'INTEGER DEFAULT 0'],
    ['mp_sync', 'rv_at', "TEXT DEFAULT ''"],
    ['mp_sync', 'rv_n', 'INTEGER DEFAULT 0'],
    ['mp_sync', 'rv_error', "TEXT DEFAULT ''"],
    // Розетка: оплата з кабінету (pay_type — спосіб, pay_status — стан, paid — 1 оплачено; pay_known — дані про оплату вже отримано),
    // адреса доставки, коментар покупця, dup_of — Розетка позначила замовлення дублем іншого.
    ['mp_orders', 'pay_type', "TEXT DEFAULT ''"],
    ['mp_orders', 'pay_status', "TEXT DEFAULT ''"],
    ['mp_orders', 'paid', 'INTEGER DEFAULT 0'],
    ['mp_orders', 'pay_known', 'INTEGER DEFAULT 0'],
    ['mp_orders', 'address', "TEXT DEFAULT ''"],
    ['mp_orders', 'comment', "TEXT DEFAULT ''"],
    ['mp_orders', 'dup_of', "TEXT DEFAULT ''"],
    // Прив'язка до LP-CRM: № замовлення (crm_id), його код (crm_code, order_id у LP-CRM), коли й хто, статус у LP-CRM.
    ['mp_orders', 'crm_id', "TEXT DEFAULT ''"],
    ['mp_orders', 'crm_code', "TEXT DEFAULT ''"],
    ['mp_orders', 'crm_at', "TEXT DEFAULT ''"],
    ['mp_orders', 'crm_by', "TEXT DEFAULT ''"],
    ['mp_orders', 'crm_status', "TEXT DEFAULT ''"],
    ['mp_orders', 'crm_checked_at', "TEXT DEFAULT ''"],
    // «Подзвонив»: менеджер набрав покупця скасованого / неоплаченого замовлення (група «Передзвонити», ранкове нагадування).
    ['mp_orders', 'called_at', "TEXT DEFAULT ''"],
    ['mp_orders', 'called_by', "TEXT DEFAULT ''"],
    // Чат замовлення на Розетці (фонова задача market-chats): останнє повідомлення магазину / покупця ('YYYY-MM-DD HH:MM:SS' за Києвом).
    ['mp_orders', 'chat_at', "TEXT DEFAULT ''"],
    ['mp_orders', 'chat_buyer_at', "TEXT DEFAULT ''"],
    // Сайт iHunt (site.js): pay_kind — cod | bank | online, pay_ref — номер операції платіжного сервісу, url — замовлення в адмінці сайту;
    // bank_state — '' платежу не знайдено, ok — надійшов, sum — інша сума, maybe — схожий; bank_tx — JSON [{id, amount, date}] (odb_tx),
    // bank_at — коли перевірено ('' — перевірити), bank_by — хто підтвердив вручну, bank_skip — платежі «не той».
    ['mp_orders', 'pay_kind', "TEXT DEFAULT ''"],
    ['mp_orders', 'pay_ref', "TEXT DEFAULT ''"],
    ['mp_orders', 'url', "TEXT DEFAULT ''"],
    ['mp_orders', 'bank_state', "TEXT DEFAULT ''"],
    ['mp_orders', 'bank_tx', "TEXT DEFAULT '[]'"],
    ['mp_orders', 'bank_sum', 'REAL DEFAULT 0'],
    ['mp_orders', 'bank_at', "TEXT DEFAULT ''"],
    ['mp_orders', 'bank_by', "TEXT DEFAULT ''"],
    ['mp_orders', 'bank_skip', "TEXT DEFAULT '[]'"],
  ],
};
