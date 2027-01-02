// Модуль «Вхід і користувачі»: сесії, вхід/вихід, перший власник, користувачі й ролі, зміна пароля.
// Також реєструє перевірку входу для всіх інших /api-маршрутів — тому монтується першим.
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { ROLES, can, hashPassword, verifyPassword, fakeVerify, passwordProblem, randomToken, publicUser, crmLogins, accessOf, cleanAccess, ACCESS_ROLES } from '../../core/auth.js';
import { fail, need, nowIso, API_USER } from '../../core/common.js';
import { writeBlocked as mcpWriteBlocked } from '../mcp/index.js';

export function mountAuth(app, { db, runCleanup, onCleanup }) {
  // Старі сесії (понад 90 днів) прибираються разом з іншою щогодинною чисткою.
  onCleanup(() => db.run(`DELETE FROM sessions WHERE created_at < ?`, [new Date(Date.now() - 90 * 86400000).toISOString()]));

  // ---------- Вхід ----------
  const COOKIE = 'nk_sid';
  // У базі — лише відбиток сесії (sha256): хто побачить копію бази, не зможе увійти чужою сесією.
  const sidHash = async (token) => `h:${[...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)))].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
  // Сесії, створені до цієї зміни, лежать у базі як є — діють до свого завершення. Відбиток («h:…») замість сесії не підійде.
  const sidKeys = async (token) => (/^[0-9a-f]{64}$/.test(token || '') ? [await sidHash(token), token] : null);
  async function sessionUser(c) {
    const token = getCookie(c, COOKIE);
    const keys = await sidKeys(token);
    if (!keys) return null;
    const u = await db.get(
      `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token IN (?, ?) AND s.created_at > ? AND u.active = 1`,
      [...keys, new Date(Date.now() - 90 * 86400000).toISOString()],
    );
    return u || null;
  }
  async function startSession(c, user) {
    const token = randomToken();
    await db.run(`INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)`, [await sidHash(token), user.id, nowIso()]);
    setCookie(c, COOKIE, token, { httpOnly: true, sameSite: 'Lax', path: '/', maxAge: 90 * 86400, secure: new URL(c.req.url).protocol === 'https:' });
  }

  // Завершити інші сесії користувача (після зміни пароля): той, хто міг знати старий пароль, виходить одразу. Поточна — лишається.
  const dropOtherSessions = async (c, userId) => {
    const keys = await sidKeys(getCookie(c, COOKIE)) || ['', ''];
    await db.run(`DELETE FROM sessions WHERE user_id = ? AND token NOT IN (?, ?)`, [userId, ...keys]);
  };

  // Підбір пароля: спроба рахується ДО перевірки пароля одним запитом — паралельні запити ліміт не обходять.
  // false — ліміт вичерпано. Вдалий вхід спробу повертає.
  async function takeAttempt(key, max, mins) {
    const border = new Date(Date.now() - mins * 60000).toISOString();
    const r = await db.run(`INSERT INTO login_attempts (key, n, at) VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET
      n = CASE WHEN at < ? THEN 1 ELSE n + 1 END, at = CASE WHEN at < ? THEN excluded.at ELSE at END WHERE n < ? OR at < ?`,
    [key, nowIso(), border, border, max, border]);
    return r.changes > 0;
  }
  onCleanup(() => db.run(`DELETE FROM login_attempts WHERE at < ?`, [new Date(Date.now() - 86400000).toISOString()]));

  // Запит із чужого сайту від імені людини, яка ввійшла (CSRF), — відхиляємо.
  app.use('/api/*', async (c, next) => {
    const origin = c.req.header('origin');
    if (origin && !['GET', 'HEAD', 'OPTIONS'].includes(c.req.method) && (getCookie(c, COOKIE) || c.req.path.startsWith('/api/auth/'))) {
      let host = '';
      try { host = new URL(origin).host; } catch { /* «null» тощо */ }
      if (host !== new URL(c.req.url).host) throw fail(403, 'Запит надійшов з іншого сайту. Відкрийте портал і повторіть дію.');
    }
    return next();
  });

  app.get('/api/auth/state', async (c) => {
    const n = await db.get(`SELECT COUNT(*) AS n FROM users`);
    if (!n?.n) return c.json({ needsSetup: true, user: null });
    return c.json({ needsSetup: false, user: publicUser(await sessionUser(c)) });
  });

  app.post('/api/auth/setup', async (c) => {
    const n = await db.get(`SELECT COUNT(*) AS n FROM users`);
    if (n?.n) throw fail(400, 'Власника вже створено.');
    const b = await c.req.json();
    const login = String(b.login || '').trim().toLowerCase();
    if (!login) throw fail(400, 'Вкажіть логін і пароль.');
    const bad = passwordProblem(b.password, login);
    if (bad) throw fail(400, bad);
    const r = await db.run(`INSERT INTO users (login, name, password_hash, role, active, created_at) VALUES (?, ?, ?, 'owner', 1, ?)`, [
      login, String(b.name || '').trim(), await hashPassword(b.password), nowIso(),
    ]);
    const user = await db.get(`SELECT * FROM users WHERE id = ?`, [r.lastId]);
    await startSession(c, user);
    return c.json({ user: publicUser(user) });
  });

  app.post('/api/auth/login', async (c) => {
    const b = await c.req.json();
    const login = String(b.login || '').trim().toLowerCase().slice(0, 100);
    const password = String(b.password || '').slice(0, 1000);
    const ip = String(c.req.header('cf-connecting-ip') || '').slice(0, 64);
    const tooMany = (mins) => fail(429, `Забагато невдалих спроб. Спробуйте через ${mins} хв.`);
    // На один логін — 5 спроб за 5 хв; з однієї адреси (на будь-які логіни) — 30 за 15 хв.
    if (ip && !(await takeAttempt(`ip:${ip}`, 30, 15))) throw tooMany(15);
    if (!(await takeAttempt(`l:${login}`, 5, 5))) throw tooMany(5);
    const user = await db.get(`SELECT * FROM users WHERE login = ?`, [login]);
    const ok = user ? await verifyPassword(password, user.password_hash) : await fakeVerify(password);
    if (!ok || !user.active) throw fail(401, 'Невірний логін або пароль.');
    await db.batch([
      [`DELETE FROM login_attempts WHERE key = ?`, [`l:${login}`]],
      [`UPDATE login_attempts SET n = MAX(n - 1, 0) WHERE key = ?`, [`ip:${ip}`]],
    ]);
    await startSession(c, user);
    return c.json({ user: publicUser(user) });
  });

  app.post('/api/auth/logout', async (c) => {
    const token = getCookie(c, COOKIE);
    const keys = await sidKeys(token);
    if (keys) await db.run(`DELETE FROM sessions WHERE token IN (?, ?)`, keys);
    deleteCookie(c, COOKIE, { path: '/' });
    return c.json({ ok: true });
  });

  // Що доступно партнерам (решта /api — ні).
  const PARTNER_PATHS = ['/api/b2b/p', '/api/me/password', '/api/tg/me', '/api/tg/link', '/api/bootstrap'];

  // Усе інше в /api — лише після входу.
  app.use('/api/*', async (c, next) => {
    // /api/cron/* — для запуску за розкладом (Cloudflare Worker): без входу, але з ключем, який перевіряє сам маршрут.
    // /api/v1/* — API партнерів: вхід ключем перевіряє сам модуль (b2b/api.js).
    if (c.req.path.startsWith('/api/v1/')) return next();
    // /api/mcp — доступ для Claude (MCP): вхід ключем ecm_… перевіряє сам модуль (mcp/index.js).
    if (c.req.path === '/api/mcp') return next();
    // /api/epc-ads-drop — програма «папка на ПК» (реклама Епіцентру): ключ epa_… перевіряє сам маршрут (market/epcads.js).
    if (c.req.path === '/api/epc-ads-drop') return next();
    // /api/public/* і /api/n/* — публічні новини B2B (лише статті з позначкою «Публічна», без цін партнерів).
    if (c.req.path.startsWith('/api/public/') || c.req.path.startsWith('/api/n/')) return next();
    if (c.req.path.startsWith('/api/auth/') || c.req.path === '/api/odb/hook' || c.req.path === '/api/tg/hook' || c.req.path.startsWith('/api/cron/') || c.req.path.startsWith('/api/rzs/hook/')) return next();
    // Внутрішній виклик від імені API-ключа (лише з b2b/api.js): користувач — у env під символом, ззовні недоступним.
    const user = c.env?.[API_USER] || await sessionUser(c);
    if (!user) throw fail(401, 'Потрібно увійти.');
    // Ключ Claude (MCP): звичайний — лише читання; з правом змін — зміни, але не входи, користувачі, ключі й налаштування доступів.
    if (user.mcp_key_id && c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      if (!user.mcp_write) throw fail(403, 'Доступ для Claude — лише читання.');
      if (mcpWriteBlocked(c.req.path)) throw fail(403, 'Цю зміну Claude робити не може — зробіть її на сайті.');
    }
    c.set('user', user);
    // Партнер (B2B) бачить лише свій кабінет: усе інше на сайті для нього закрите.
    if (user.role === 'partner' && !PARTNER_PATHS.some((p) => c.req.path === p || c.req.path.startsWith(`${p}/`))) {
      throw fail(403, 'Недостатньо прав для цієї дії.');
    }
    await runCleanup(c);
    return next();
  });

  app.put('/api/me/password', async (c) => {
    const b = await c.req.json();
    const me = c.get('user');
    if (!(await verifyPassword(String(b.old || ''), me.password_hash))) throw fail(400, 'Поточний пароль невірний.');
    const bad = passwordProblem(b.password, me.login);
    if (bad) throw fail(400, bad);
    await db.run(`UPDATE users SET password_hash = ? WHERE id = ?`, [await hashPassword(b.password), me.id]);
    await dropOtherSessions(c, me.id);
    return c.json({ ok: true });
  });

  // Журнал: хто змінив доступ до розділів і як (було → стало).
  const LV = { none: 'немає', view: 'перегляд', work: 'робота', full: 'повний' };
  const SEC = { b2b: 'B2B', retail: 'Рітейл', market: 'Маркетплейси' };
  const accParts = (a) => (a ? [...Object.keys(SEC).map((k) => [SEC[k], LV[a[k]] || a[k]]),
    ['магазини', a.shops ? (a.shops.length ? a.shops.join(', ') : 'жодного') : 'усі'], ['Telegram', a.tg?.length ? a.tg.map((x) => SEC[x]).join(', ') : '—']] : []);
  async function auditAccess(me, target, before, after) {
    const b = new Map(accParts(before));
    // лише те, що змінилося: «B2B: немає → перегляд; магазини: усі → rozetka:1»
    const txt = after ? accParts(after).filter(([k, v]) => b.get(k) !== v).map(([k, v]) => `${k}: ${b.has(k) ? `${b.get(k)} → ` : ''}${v}`).join('; ') : 'як у ролі';
    await db.run(`INSERT INTO audit_log (at, user_id, user_name, kind, ref_id, action, changes) VALUES (?, ?, ?, 'user', ?, ?, '[]')`,
      [nowIso(), me.id, me.name || me.login, String(target.id), `доступ ${target.login}: ${txt || 'без змін'}`.slice(0, 1000)]);
  }

  // ---------- Користувачі (власник і адміністратори) ----------
  const ASSIGNABLE = ['admin', 'admin_lite', 'manager', 'viewer'];
  app.get('/api/users', async (c) => {
    need(c, 'people');
    // Користувачі партнерів керуються в розділі B2B.
    const rows = await db.all(`SELECT * FROM users WHERE role != 'partner' ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'admin_lite' THEN 2 WHEN 'manager' THEN 3 ELSE 4 END, login`);
    return c.json({ users: rows.map(publicUser), roles: ROLES });
  });

  app.post('/api/users', async (c) => {
    need(c, 'people');
    const b = await c.req.json();
    const login = String(b.login || '').trim().toLowerCase();
    if (!/^[a-z0-9._@-]{2,40}$/.test(login)) throw fail(400, 'Логін: латинські літери, цифри, крапка, дефіс (2–40 символів).');
    if (!ASSIGNABLE.includes(b.role)) throw fail(400, 'Невідома роль.');
    const bad = passwordProblem(b.password, login);
    if (bad) throw fail(400, bad);
    if (await db.get(`SELECT id FROM users WHERE login = ?`, [login])) throw fail(400, 'Такий логін уже є.');
    const acc = ACCESS_ROLES.includes(b.role) && b.access ? cleanAccess(b.access) : null;
    const r = await db.run(`INSERT INTO users (login, name, password_hash, role, active, created_at, crm_logins, access) VALUES (?, ?, ?, ?, 1, ?, ?, ?)`, [
      login, String(b.name || '').trim(), await hashPassword(b.password), b.role, nowIso(), crmLogins(b.crm_logins).join(','), acc ? JSON.stringify(acc) : '',
    ]);
    if (acc) await auditAccess(c.get('user'), { id: r.lastId, login, role: b.role }, null, acc);
    return c.json({ id: r.lastId });
  });

  app.put('/api/users/:id', async (c) => {
    need(c, 'people');
    const me = c.get('user');
    const target = await db.get(`SELECT * FROM users WHERE id = ?`, [c.req.param('id')]);
    if (!target) throw fail(404, 'Користувача не знайдено.');
    if (target.role === 'owner' && me.role !== 'owner') throw fail(403, 'Акаунт власника може змінювати лише власник.');
    if (target.role === 'partner') throw fail(400, 'Користувачі партнерів змінюються в розділі «B2B партнери».');
    const b = await c.req.json();
    // Доступ до аналітики вмикає/вимикає лише власник (не собі: власник завжди з аналітикою).
    if (b.analytics !== undefined) {
      if (me.role !== 'owner') throw fail(403, 'Доступ до аналітики змінює лише власник.');
      if (target.role !== 'owner') {
        await db.run(`UPDATE users SET an_access = ? WHERE id = ?`, [b.analytics ? 1 : 0, target.id]);
        await db.run(`INSERT INTO audit_log (at, user_id, user_name, kind, ref_id, action, changes) VALUES (?, ?, ?, 'user', ?, ?, '[]')`,
          [nowIso(), me.id, me.name || me.login, String(target.id), `аналітика ${b.analytics ? 'увімкнена' : 'вимкнена'} для ${target.login}`]);
      }
    }
    const sets = [];
    const vals = [];
    if (b.name !== undefined) { sets.push('name = ?'); vals.push(String(b.name).trim()); }
    if (b.crm_logins !== undefined) { sets.push('crm_logins = ?'); vals.push(crmLogins(b.crm_logins).join(',')); }
    // Доступ до розділів (B2B, Рітейл, Маркетплейси, магазини, сповіщення); null — як у ролі.
    if (b.access !== undefined && target.role !== 'owner') {
      const acc = b.access === null ? null : cleanAccess(b.access);
      const next = acc ? JSON.stringify(acc) : '';
      if (next !== (target.access || '')) {
        sets.push('access = ?'); vals.push(next);
        await auditAccess(me, target, accessOf(target), acc ? accessOf({ ...target, role: b.role || target.role, access: next }) : null);
      }
    }
    if (b.role !== undefined && target.role !== 'owner') {
      if (!ASSIGNABLE.includes(b.role)) throw fail(400, 'Невідома роль.');
      sets.push('role = ?'); vals.push(b.role);
    }
    if (b.active !== undefined && target.role !== 'owner') {
      if (String(target.id) === String(me.id)) throw fail(400, 'Не можна вимкнути власний акаунт.');
      sets.push('active = ?'); vals.push(b.active ? 1 : 0);
    }
    if (b.password) {
      const bad = passwordProblem(b.password, target.login);
      if (bad) throw fail(400, bad);
      sets.push('password_hash = ?'); vals.push(await hashPassword(b.password));
    }
    if (sets.length) await db.run(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, [...vals, target.id]);
    if (b.password || b.active === false || b.active === 0 || b.role !== undefined) {
      await dropOtherSessions(c, target.id); // собі — крім поточної сесії
    }
    return c.json({ ok: true });
  });

  // Передача прав власника: лише власник, з підтвердженням паролем. Собі він вибирає нову роль.
  app.post('/api/users/transfer-owner', async (c) => {
    const me = c.get('user');
    if (me.role !== 'owner') throw fail(403, 'Передати права може лише власник.');
    const b = await c.req.json();
    if (!(await verifyPassword(String(b.password || ''), me.password_hash))) throw fail(400, 'Невірний пароль.');
    if (!ASSIGNABLE.includes(b.myRole)) throw fail(400, 'Виберіть свою нову роль.');
    const target = await db.get(`SELECT * FROM users WHERE id = ?`, [b.userId]);
    if (!target || String(target.id) === String(me.id)) throw fail(400, 'Виберіть іншого користувача.');
    if (!target.active) throw fail(400, 'Цей акаунт вимкнено — спершу увімкніть його.');
    await db.batch([
      [`UPDATE users SET role = 'owner' WHERE id = ?`, [target.id]],
      [`UPDATE users SET role = ? WHERE id = ?`, [b.myRole, me.id]],
    ]);
    return c.json({ ok: true });
  });

  app.delete('/api/users/:id', async (c) => {
    need(c, 'people');
    const me = c.get('user');
    const target = await db.get(`SELECT * FROM users WHERE id = ?`, [c.req.param('id')]);
    if (!target) throw fail(404, 'Користувача не знайдено.');
    if (target.role === 'owner') throw fail(403, 'Акаунт власника видалити не можна.');
    if (String(target.id) === String(me.id)) throw fail(400, 'Не можна видалити власний акаунт.');
    await db.run(`DELETE FROM sessions WHERE user_id = ?`, [target.id]);
    await db.run(`DELETE FROM users WHERE id = ?`, [target.id]);
    return c.json({ ok: true });
  });
}
