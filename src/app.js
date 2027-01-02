// Серверна частина (API). Не залежить від середовища:
// локально запускається через Node.js, на хостингу — як Cloudflare Worker.
//
// Цей файл лише збирає модулі (src/modules/*). Кожен модуль має власні маршрути й таблиці
// і звертається до інших модулів тільки через те, що вони повертають із mount…() (services нижче).
import { Hono } from 'hono';
import { loadSettings } from './core/common.js';
import { mountAuth } from './modules/auth/index.js';
import { mountRefs } from './modules/refs/index.js';
import { mountNakladni } from './modules/nakladni/index.js';
import { mountAdmin } from './modules/admin/index.js';
import { mountRahunky } from './modules/rahunky/index.js';
import { mountAnalytics } from './modules/analytics/index.js';
import { mountTg } from './modules/notify/index.js';
import { mountErrLog } from './modules/errlog/index.js';
import { mountCatalog } from './modules/catalog/index.js';
import { mountB2b } from './modules/b2b/index.js';
import { mountMarking } from './modules/marking/index.js';
import { mountRetail } from './modules/retail/index.js';
import { mountReturns } from './modules/returns/index.js';
import { mountOdb, ODB_BASE } from './modules/payments/index.js';
import { mountHome } from './modules/home/index.js';
import { mountCron } from './modules/cron/index.js';
import { mountMarket } from './modules/market/index.js';
import { mountChecks } from './modules/checks/index.js';
import { mountTelephony } from './modules/telephony/index.js';
import { mountMcp } from './modules/mcp/index.js';
import { mountActivity } from './modules/activity/index.js';
import { mountNpTtn } from './modules/npttn/index.js';
import { mountEpr } from './modules/epr/index.js';
import { mountEdo } from './modules/edo/index.js';

// shared — стан, що живе довше за одне звернення (на Cloudflare застосунок створюється на кожен запит,
// а об'єкт shared з pages-entry.js — один на ізолят): мітка останньої чистки, кеш чеків, замок синхронізації.
export function createApp({ db, fetchFn: rawFetch = fetch, maxSubrequests = Infinity, odbBase = ODB_BASE, shared = {}, sleepFn = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const app = new Hono();
  // Ліміт зовнішніх запитів на одне звернення (Cloudflare: 50). Коли вичерпано — відповідаємо «триває»,
  // і браузер сам повторює запит; пошук продовжується з того місця, де зупинився.
  let usedSubrequests = 0;
  // LP-CRM блокує спільні IP-адреси (Cloudflare): запити до *.lp-crm.biz ідуть через наш проксі з власною IP
  // (налаштування «Проксі для LP-CRM»: адреса + ключ; PHP-файл — public/lp-proxy.php). Не задано — напряму, як раніше.
  // Налаштування кешуємо в пам'яті ізоляту на хвилину (один запит до бази).
  const lpProxy = async () => {
    const now = Date.now();
    if (shared.lpProxy && now - shared.lpProxy.at < 60e3) return shared.lpProxy;
    const rows = await db.all(`SELECT key, value FROM settings WHERE key IN ('lpcrm_proxy_url', 'lpcrm_proxy_key')`).catch(() => []);
    const m = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    shared.lpProxy = { at: now, url: String(m.lpcrm_proxy_url || '').trim(), key: String(m.lpcrm_proxy_key || '') };
    return shared.lpProxy;
  };
  const LP_RE = /^https:\/\/[a-z0-9-]+\.lp-crm\.biz\//i;
  const fetchFn = async (input, init = {}) => {
    if (++usedSubrequests > maxSubrequests) {
      throw Object.assign(new Error('Обробка триває…'), { pending: true });
    }
    const url = typeof input === 'string' ? input : input?.url;
    if (url && LP_RE.test(url)) {
      const p = await lpProxy();
      if (p.url && p.key) {
        const ct = init.headers?.['Content-Type'] || init.headers?.['content-type'] || 'application/x-www-form-urlencoded';
        return rawFetch(p.url, { method: 'POST', headers: { 'Content-Type': ct, 'X-Proxy-Key': p.key, 'X-Target': url }, body: init.body });
      }
    }
    return rawFetch(input, init);
  };

  app.onError(async (err, c) => {
    if (err.pending) return c.json({ pending: true, message: err.message }, 202);
    if (!err.status) console.error(err);
    // Збої сервера й зовнішніх сервісів (не помилки введення) — у журнал і адміністраторам у Telegram.
    if (!err.status || err.status >= 500) {
      const u = c.get('user');
      await services.errlog?.log(err, { path: c.req.path, user: u?.name || u?.login || '' });
    }
    // Зрозумілі повідомлення (українською) показуємо; технічний текст (база, код) — лише в журналі помилок.
    const msg = String(err.message || '');
    const shown = err.status || /[а-яіїєґ]/i.test(msg) ? msg : 'Сталася помилка на сервері. Спробуйте ще раз; якщо повториться — повідомте адміністратора (деталі — у «Журналі помилок»).';
    return c.json({ error: shown || 'Помилка', ...(err.extra || {}) }, err.status || 500);
  });

  // ---------- Строк зберігання: модулі реєструють свою чистку, вона йде не частіше разу на годину ----------
  const cleanupTasks = [];
  const onCleanup = (fn) => cleanupTasks.push(fn);
  // Легкі фонові задачі на запитах (кожна сама вирішує, чи вже час), напр. перевірка дублів ТТН кожні 10 хв.
  const tickTasks = [];
  const onTick = (fn) => tickTasks.push(fn);
  // На Cloudflare екземплярів (ізолятів) багато й вони короткоживучі, тож пам'ятати час чистки лише в пам'яті
  // замало: кожен новий екземпляр чистив би знову. Тому «бронюємо» чистку в базі — один запит, раз на годину на всі.
  async function runCleanup(c = null) {
    for (const t of tickTasks) { try { t(c); } catch { /* фонова задача не заважає запиту */ } }
    if (Date.now() - (shared.lastCleanup || 0) < 60 * 60 * 1000) return;
    shared.lastCleanup = Date.now();
    const hourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const claim = await db.run(
      `INSERT INTO settings (key, value) VALUES ('cleanup_at', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE settings.value < ?`,
      [new Date().toISOString(), hourAgo],
    );
    if (!claim.changes) return;
    const s = await loadSettings(db);
    const days = Math.max(1, Number(s.retention_days) || 7);
    const border = new Date(Date.now() - days * 86400000).toISOString();
    for (const task of cleanupTasks) await task(border);
  }

  // Фонові задачі за розкладом (Cloudflare Worker викликає /api/cron/run/<назва>, кожну — окремим зверненням).
  // Поки розклад працює (cronActive), модулі не запускають ці ж задачі «попутно» на запитах користувачів.
  const cronTasks = new Map();
  const onCron = (name, title, run) => cronTasks.set(name, { title, run });
  async function cronActive() {
    if (Date.now() - (shared.cronCheckAt || 0) < 60e3) return shared.cronOn;
    shared.cronCheckAt = Date.now();
    const at = (await db.get(`SELECT value FROM settings WHERE key = 'cron_at'`))?.value || '';
    shared.cronOn = Boolean(at) && Date.now() - Date.parse(at) < 10 * 60e3;
    return shared.cronOn;
  }

  // Публічні входи модулів для інших модулів.
  const services = {};
  const ctx = { db, fetchFn, services, onCleanup, onTick, onCron, cronActive, runCleanup, shared, sleepFn };

  // Зіпсоване тіло запиту — це помилка запиту (400), а не збій сервера: інакше будь-хто без входу засмічував би журнал
  // помилок, базу й Telegram адміністраторів.
  app.use('/api/*', async (c, next) => {
    const json = c.req.json.bind(c.req);
    c.req.json = async () => {
      let b = null;
      try { b = await json(); } catch (e) { if (!(e instanceof SyntaxError)) throw e; }
      if (b === null || b === undefined) throw Object.assign(new Error('Некоректні дані запиту. Оновіть сторінку й спробуйте ще раз.'), { status: 400 });
      return b;
    };
    return next();
  });

  // Заголовки безпеки для відповідей API (public/_headers діє лише на статику). Файли, які хтось завантажив (HTML, SVG),
  // браузер відкриє «в пісочниці»: скрипт усередині не виконається. PDF — без пісочниці, інакше браузер його не покаже.
  app.use('/api/*', async (c, next) => {
    await next();
    const type = (c.res.headers.get('content-type') || '').toLowerCase();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    c.header('Referrer-Policy', 'same-origin');
    c.header('Strict-Transport-Security', 'max-age=31536000');
    if (!c.res.headers.has('cache-control')) c.header('Cache-Control', 'private, no-store');
    if (type.split(';')[0].trim() !== 'application/pdf' && !c.res.headers.has('content-security-policy')) {
      // /api/n/… — наша сторінка-перехід на новину: пісочниця зламала б перехід, скриптів там немає.
      c.header('Content-Security-Policy', `default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'${c.req.path.startsWith('/api/n/') ? '' : '; sandbox'}`);
    }
  });

  // Порядок важливий: auth першим (його маршрути входу не потребують сесії, а далі стоїть перевірка входу).
  mountAuth(app, ctx);
  // Версія сайту (відбиток public/, задається під час збірки): браузер перевіряє її й після викладки оновлює сторінку.
  // Без входу — шлях /api/public/ відкритий. Без збірки (тести, npm run dev) — 'dev'.
  app.get('/api/public/version', (c) => c.json({ v: typeof __SITE_VERSION__ === 'string' ? __SITE_VERSION__ : 'dev' }, 200, { 'Cache-Control': 'no-store' }));
  services.activity = mountActivity(app, ctx); // історія обробки замовлень: у неї пишуть модулі нижче
  mountRefs(app, ctx);
  services.nakladni = mountNakladni(app, ctx);
  mountAdmin(app, ctx);
  services.errlog = mountErrLog(app, ctx);
  services.catalog = mountCatalog(app, ctx); // словник товарів LP-CRM — до маркетплейсів, які його читають
  services.b2b = mountB2b(app, ctx);
  services.rahunky = mountRahunky(app, ctx);
  services.marking = mountMarking(app, ctx);
  services.npttn = mountNpTtn(app, ctx); // створення ТТН Нової пошти менеджерами (кабінети — з «Маркування»)
  services.telephony = mountTelephony(app, ctx);
  services.retail = mountRetail(app, ctx);
  services.epr = mountEpr(app, ctx); // Рітейл → Епіцентр: замовлення → ТТН → товари → LP-CRM
  services.market = mountMarket(app, ctx);
  services.returns = mountReturns(app, ctx);
  services.analytics = mountAnalytics(app, ctx);
  services.checks = mountChecks(app, ctx);
  services.notify = mountTg(app, ctx);
  mountEdo(app, ctx); // «Документообіг»: PDF і підпис КЕП (лише власник)
  mountHome(app, ctx);
  mountMcp(app, ctx); // доступ для Claude (MCP): лише читання через GET-маршрути вище
  services.payments = mountOdb(app, { ...ctx, base: odbBase, notify: (...a) => services.notify.notify(...a), onTx: (ids, origin) => services.b2b?.onPayments?.(ids, origin) });
  mountCron(app, { ...ctx, cronTasks }); // останнім: задачі реєструють модулі вище

  return app;
}
