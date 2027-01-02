// Доступ для Claude (MCP — Model Context Protocol): ШІ-асистент читає (і, якщо дозволено, змінює) дані сайту напряму, без браузера.
//
// Вхід — особистим ключем (Authorization: Bearer ecm_…), який користувач створює в «Налаштуваннях».
// Ключ діє від імені свого власника (ті самі права й доступ до розділів). Два види ключів:
//  - «лише читання» (за замовчуванням): інструменти викликають тільки GET-маршрути сайту (внутрішній виклик, як у b2b/api.js);
//    перевірка входу (auth) відхиляє будь-який інший метод для такого ключа;
//  - «з правом змін» (can_write): додатково інструмент api_write — POST/PUT/PATCH/DELETE до маршрутів сайту,
//    крім входу, користувачів і ролей, ключів, налаштувань і кабінетів з паролями (WRITE_BLOCKED — перевіряє і auth).
//    Кожна зміна — у журналі змін (kind 'mcp'): хто, яким ключем, що й з яким результатом.
//  - секрети (ключі, токени, паролі) у відповідях приховуються.
// Протокол — Streamable HTTP без сесій: POST /api/mcp з JSON-RPC 2.0, відповідь — JSON.
import { fail, need, nowIso, API_USER } from '../../core/common.js';
import { randomToken, can, publicUser } from '../../core/auth.js';

const PREFIX = 'ecm_';
const MAX_KEYS = 5;
const MAX_TEXT = 60000; // символів у відповіді інструмента — більше не потрібно й дорого для ШІ
const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
// Маршрути, які через MCP не читаються: вхід, розклад, API партнерів, сам MCP, повний експорт налаштувань, кабінет партнера.
const BLOCKED = ['/api/auth/', '/api/cron/', '/api/v1/', '/api/mcp', '/api/admin/export', '/api/b2b/p/'];
const under = (p, list) => list.some((b) => (b.endsWith('/') ? p.startsWith(b) : p === b || p.startsWith(`${b}/`)));
const isBlocked = (p) => under(p, BLOCKED);
// Зміни, яких Claude не робить навіть з ключем «з правом змін»: вхід і паролі, користувачі й ролі, ключі доступу,
// повне відновлення/імпорт, розклад, API партнерів, кабінет партнера, вебхуки зовнішніх сервісів; а також налаштування,
// кабінети (акаунти) сервісів, каси й ФОП з реквізитами — там логіни, паролі, API-ключі й банківські дані, які вводить лише людина на сайті.
const WRITE_BLOCKED = [...BLOCKED, '/api/me/', '/api/users', '/api/admin/', '/api/jobs/key', '/api/mp/epc-ads/keys', '/api/b2b/feed-prices/key', '/api/lpcrm/proxy-test',
  '/api/tg/me', '/api/tg/link', '/api/tg/hook', '/api/odb/hook', '/api/rzs/hook', '/api/mp/rz/me', '/api/mp/rz/require',
  // відповідь покупцю в Розетку надсилає лише менеджер (ШІ лише записує пораду — /api/mp/inbox/ai/draft)
  '/api/mp/inbox/send', '/api/mp/inbox/skip', '/api/mp/review/chat', '/api/rzs/comments/text', '/api/rzs/comments/skip',
  '/api/checks/cashiers', '/api/checks/lpweb', '/api/fops', '/api/inv-fops',
  '/api/edo']; // документи й підписи КЕП — лише людина на сайті
// …а також ключі API партнерів і користувачі партнерів (там паролі): /api/b2b/partners/5/api-keys, /api/b2b/partners/5/users.
const WRITE_BLOCKED_RE = /\/(accounts|settings|[\w-]+-settings)(\/|$)|^\/api\/b2b\/partners\/[^/]+\/(api-keys|users)(\/|$)/;
export const writeBlocked = (path) => {
  const p = String(path || '').split('?')[0];
  return under(p, WRITE_BLOCKED) || WRITE_BLOCKED_RE.test(p);
};
const WRITE_METHODS = ['POST', 'PUT', 'PATCH', 'DELETE'];
const sha256 = async (s) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('');
const userName = (u) => u?.name || u?.login || '';

// Секрети не потрапляють у чат: значення полів на кшталт key / token / secret / password, схожі на ключ, — приховано.
const SECRET_FIELD = /(^|_)(key|token|secret|password|passwd|hash|cookie|pass)$/i;
const SECRET_VALUE = /^[A-Za-z0-9_\-.=+/:]{12,}$/;
export function redact(v, field = '') {
  if (Array.isArray(v)) return v.map((x) => redact(x, field));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redact(x, k)]));
  if (typeof v === 'string' && SECRET_FIELD.test(field) && SECRET_VALUE.test(v) && !/^[a-z]+:\d+$/.test(v)) return '[приховано]';
  return v;
}

// Шлях маршруту від ШІ: лише /api/…, без «..», без заблокованих розділів; повна адреса сайту — допускається.
export function cleanPath(raw, query, write = false) {
  let p = String(raw || '').trim().replace(/^https?:\/\/[^/]+/i, '');
  if (!p.startsWith('/')) p = `/${p}`;
  if (!p.startsWith('/api/')) p = `/api${p}`;
  const cut = p.indexOf('?');
  const qs = cut < 0 ? '' : p.slice(cut + 1);
  let path = cut < 0 ? p : p.slice(0, cut);
  // Закодовані символи (%61dmin, %2e%2e) розкриваємо ДО перевірки: маршрутизатор теж їх розкриває, тож інакше заборону можна обійти.
  try { path = decodeURIComponent(path); } catch { throw fail(400, 'Некоректний шлях.'); }
  if (/[%#?]/.test(path)) throw fail(400, 'Некоректний шлях.');
  if (/(^|\/)\.\.?(\/|$)/.test(path) || /[\\\s]/.test(path)) throw fail(400, 'Некоректний шлях.');
  if (isBlocked(path) || isBlocked(`${path}/`)) {
    throw fail(403, `Маршрут ${path} через MCP недоступний.`);
  }
  if (write && (writeBlocked(path) || writeBlocked(`${path}/`))) {
    throw fail(403, `Зміни в ${path} через Claude заборонені (входи, користувачі, ключі, налаштування й кабінети з паролями) — це робить людина на сайті.`);
  }
  const sp = new URLSearchParams(qs);
  if (query && typeof query === 'object') for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== '') sp.set(k, String(v));
  const s = sp.toString();
  const safe = encodeURI(path);
  return s ? `${safe}?${s}` : safe;
}

const TOOLS = [
  {
    name: 'whoami',
    description: 'Від чийого імені працює ключ: користувач, роль, права й доступ до розділів сайту.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'routes',
    description: 'Перелік маршрутів сайту. За замовчуванням — GET (читання через api_get); method "write" — маршрути змін (для api_write, якщо ключ з правом змін). '
      + 'contains — фільтр за частиною шляху (напр. "b2b", "mp/ads").',
    inputSchema: { type: 'object', properties: { contains: { type: 'string' }, method: { type: 'string', enum: ['GET', 'write'] } } },
  },
  {
    name: 'api_get',
    description: 'Прочитати будь-який GET-маршрут сайту (як його бачить браузер), напр. "/api/mp/orders" з query {"status":"new"}. '
      + 'Права — як у власника ключа. Лише читання. Якщо відповідь «Обробка триває» — повторіть той самий виклик.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Шлях, що починається з /api/, можна з ?параметрами' },
        query: { type: 'object', description: 'Параметри запиту (додаються до шляху)', additionalProperties: true },
      },
      required: ['path'],
    },
  },
  {
    name: 'search',
    description: 'Пошук по всьому сайту (накладні, рахунки, B2B, рітейл) — як рядок пошуку вгорі сайту.',
    inputSchema: { type: 'object', properties: { q: { type: 'string', description: 'Номер замовлення, ТТН, телефон, назва…' } }, required: ['q'] },
  },
  {
    name: 'attention',
    description: 'Черга «Потребує дій» з головної сторінки: що чекає дій у всіх розділах.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'errors',
    description: 'Журнал помилок (останні 300) і джерела помилок. source — лише одне джерело.',
    inputSchema: { type: 'object', properties: { source: { type: 'string' } } },
  },
  {
    name: 'jobs',
    description: 'Фонові задачі (cron): чи працює розклад, коли й з яким результатом виконувалась кожна задача.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'audit',
    description: 'Журнал змін (останні 100). kind і ref — фільтр за типом і об\'єктом.',
    inputSchema: { type: 'object', properties: { kind: { type: 'string' }, ref: { type: 'string' } } },
  },
].map((t) => ({ ...t, annotations: { readOnlyHint: true, openWorldHint: false } }));

// Лише для ключа «з правом змін».
const WRITE_TOOL = {
  name: 'api_write',
  description: 'ЗМІНИТИ дані сайту: POST/PUT/PATCH/DELETE до маршруту (як кнопка на сайті), body — JSON. Права — як у власника ключа. '
    + 'Перед КОЖНИМ викликом прочитайте поточні дані, покажіть користувачу, що саме зміниться, і виконуйте лише після його явної згоди. '
    + 'Зміни в Розетці, LP-CRM, Telegram, Новій пошті тощо йдуть одразу в ці сервіси — живі дані. '
    + 'Недоступно: вхід і паролі, користувачі й ролі, ключі, налаштування й кабінети з паролями. Маршрути змін — routes з method "write". '
    + 'Відповідь «Обробка триває» — повторіть той самий виклик.',
  inputSchema: {
    type: 'object',
    properties: {
      method: { type: 'string', enum: WRITE_METHODS },
      path: { type: 'string', description: 'Шлях, що починається з /api/, можна з ?параметрами' },
      body: { type: 'object', description: 'Тіло запиту (JSON), як його надсилає сайт', additionalProperties: true },
    },
    required: ['method', 'path'],
  },
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
};
const toolsFor = (user) => (user.mcp_write ? [...TOOLS, WRITE_TOOL] : TOOLS);

const INSTRUCTIONS = 'Сервіс накладних Ековент (внутрішній): замовлення LP-CRM, накладні, рахунки, B2B, маркетплейси, повернення, аналітика. '
  + 'Доступ від імені власника ключа: лише читання або (ключ з правом змін) читання і зміни через api_write. Почніть з routes (перелік маршрутів) або search. '
  + 'Відповідь «Обробка триває» означає ліміт Cloudflare — повторіть той самий виклик.';
const INSTRUCTIONS_WRITE = `${INSTRUCTIONS} Цей ключ має право змін: дані живі (замовлення, Розетка, LP-CRM, Telegram). `
  + 'Перед кожною зміною прочитайте поточні дані, покажіть користувачу, що саме зміниться, і виконуйте лише після його явної згоди; '
  + 'не змінюйте більше, ніж він дозволив. Кожна зміна записується в журнал змін сайту.';

export function mountMcp(app, { db }) {
  // ---------------------------------------------------------------- ключі (Налаштування)
  const keyRow = (k) => ({ id: k.id, user_id: k.user_id, user_name: k.user_name || '', name: k.name, prefix: k.prefix, write: Boolean(k.can_write), created_by: k.created_by, created_at: k.created_at, last_used_at: k.last_used_at || '', revoked_at: k.revoked_at || '' });

  app.get('/api/mcp/keys', async (c) => {
    need(c, 'users');
    const u = c.get('user');
    const all = can(u, 'people');
    const rows = await db.all(`SELECT k.*, COALESCE(NULLIF(us.name, ''), us.login) AS user_name FROM mcp_keys k LEFT JOIN users us ON us.id = k.user_id
      ${all ? '' : 'WHERE k.user_id = ?'} ORDER BY COALESCE(k.revoked_at, '') != '', k.id DESC LIMIT 100`, all ? [] : [u.id]);
    return c.json(rows.map(keyRow));
  });

  app.post('/api/mcp/keys', async (c) => {
    need(c, 'users');
    const u = c.get('user');
    if (u.mcp_key_id || u.api_key_id) throw fail(403, 'Ключі створюються лише на сайті.');
    const n = (await db.get(`SELECT COUNT(*) AS n FROM mcp_keys WHERE user_id = ? AND COALESCE(revoked_at, '') = ''`, [u.id])).n;
    if (n >= MAX_KEYS) throw fail(400, `Уже ${MAX_KEYS} активних ключів — відкличте непотрібний.`);
    const b = await c.req.json().catch(() => ({}));
    const title = String(b.name || '').trim().replace(/\s+/g, ' ').slice(0, 60) || 'Claude';
    const write = b.write === true;
    const key = `${PREFIX}${randomToken(24)}`;
    const now = nowIso();
    const r = await db.run(`INSERT INTO mcp_keys (user_id, name, prefix, hash, created_by, created_at, can_write) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [u.id, title, key.slice(0, 10), await sha256(key), userName(u), now, write ? 1 : 0]);
    await db.run(`INSERT INTO audit_log (at, user_id, user_name, kind, ref_id, action, changes) VALUES (?, ?, ?, 'mcp', ?, ?, '[]')`,
      [now, u.id, userName(u), String(r.lastId), `створено ключ Claude (MCP) «${title}» (${key.slice(0, 10)}…), ${write ? 'читання і зміни' : 'лише читання'}`]);
    return c.json({ id: r.lastId, name: title, key, prefix: key.slice(0, 10), write, created_at: now });
  });

  app.delete('/api/mcp/keys/:id', async (c) => {
    need(c, 'users');
    const u = c.get('user');
    if (u.mcp_key_id) throw fail(403, 'Ключі відкликаються лише на сайті.');
    const id = Number(c.req.param('id'));
    const k = await db.get(`SELECT * FROM mcp_keys WHERE id = ? AND COALESCE(revoked_at, '') = ''`, [id]);
    if (!k || (k.user_id !== u.id && !can(u, 'people'))) throw fail(404, 'Ключ не знайдено або вже відкликано.');
    const now = nowIso();
    await db.run(`UPDATE mcp_keys SET revoked_at = ?, revoked_by = ? WHERE id = ?`, [now, userName(u), id]);
    await db.run(`INSERT INTO audit_log (at, user_id, user_name, kind, ref_id, action, changes) VALUES (?, ?, ?, 'mcp', ?, ?, '[]')`,
      [now, u.id, userName(u), String(id), `відкликано ключ Claude (MCP) «${k.name}» (${k.prefix}…)`]);
    return c.json({ ok: true });
  });

  // ---------------------------------------------------------------- вхід ключем
  async function keyUser(c) {
    const auth = c.req.header('authorization') || '';
    const key = (auth.match(/^Bearer\s+(\S+)$/i)?.[1] || '').trim();
    if (!key.startsWith(PREFIX)) throw fail(401, 'Потрібен ключ: заголовок Authorization: Bearer ecm_… (Налаштування → Доступ для Claude).');
    const k = await db.get(`SELECT * FROM mcp_keys WHERE hash = ? AND COALESCE(revoked_at, '') = ''`, [await sha256(key)]);
    const row = k && await db.get(`SELECT * FROM users WHERE id = ? AND active = 1 AND role != 'partner'`, [k.user_id]);
    if (!row) throw fail(401, 'Невірний або відкликаний ключ.');
    // остання активність — не частіше разу на хвилину (менше записів у базу)
    if (!k.last_used_at || Date.now() - Date.parse(k.last_used_at) > 60000) {
      await db.run(`UPDATE mcp_keys SET last_used_at = ?, last_ip = ? WHERE id = ?`, [nowIso(), (c.req.header('cf-connecting-ip') || '').slice(0, 64), k.id]);
    }
    return { ...row, name: `${userName(row)} (Claude)`, mcp_key_id: k.id, mcp_write: Boolean(k.can_write) };
  }

  // Внутрішній виклик маршруту від імені ключа (GET або, для ключа з правом змін, зміна). Повертає текст для ШІ.
  async function get(c, user, path, method = 'GET', body = undefined) {
    let ctx;
    try { ctx = c.executionCtx; } catch { ctx = undefined; }
    const init = { method };
    if (method !== 'GET' && body !== undefined) { init.body = JSON.stringify(body); init.headers = { 'Content-Type': 'application/json' }; }
    const r = await app.request(path, init, { ...(c.env || {}), [API_USER]: user }, ctx);
    const type = r.headers.get('content-type') || '';
    if (!type.includes('json')) {
      const size = (await r.arrayBuffer()).byteLength;
      return { isError: r.status >= 400, text: `HTTP ${r.status}: не JSON (${type || 'невідомий тип'}, ${size} байт) — файл або сторінка, його вміст через MCP не передається.` };
    }
    const j = await r.json().catch(() => ({}));
    if (r.status === 202 && j.pending) return { pending: true, text: 'Обробка триває (ліміт зовнішніх запитів Cloudflare на одне звернення). Повторіть той самий виклик — продовжиться з місця зупинки.' };
    if (r.status >= 400) return { isError: true, status: r.status, text: `HTTP ${r.status}: ${j.error || 'Помилка'}` };
    return { status: r.status, text: JSON.stringify(redact(j)) };
  }

  // Зміна від імені ключа: лише ключ з правом змін, лише дозволені маршрути; результат — у журнал змін.
  async function write(c, user, a) {
    if (!user.mcp_write) throw fail(403, 'Цей ключ — лише читання. Для змін створіть на сайті ключ «з правом змін» (Налаштування → Доступ для Claude).');
    const method = String(a.method || '').toUpperCase();
    if (!WRITE_METHODS.includes(method)) throw fail(400, `Метод — один з: ${WRITE_METHODS.join(', ')}.`);
    if (a.body !== undefined && (a.body === null || typeof a.body !== 'object')) throw fail(400, 'body — JSON-об\'єкт або масив.');
    const path = cleanPath(a.path, undefined, true);
    const r = await get(c, user, path, method, a.body);
    if (!r.pending) {
      const res = r.isError ? r.text.slice(0, 200) : `HTTP ${r.status || 200}`;
      await db.run(`INSERT INTO audit_log (at, user_id, user_name, kind, ref_id, action, changes) VALUES (?, ?, ?, 'mcp', ?, ?, '[]')`,
        [nowIso(), user.id, user.name, String(user.mcp_key_id), `Claude: ${method} ${path.slice(0, 200)} → ${res}`]).catch(() => 0);
    }
    return r;
  }

  const getRoutes = () => [...new Set(app.routes.filter((r) => r.method === 'GET' && r.path.startsWith('/api/') && !r.path.includes('*'))
    .map((r) => r.path))].filter((p) => !isBlocked(p)).sort();
  const writeRoutes = () => [...new Set(app.routes.filter((r) => WRITE_METHODS.includes(r.method) && r.path.startsWith('/api/') && !r.path.includes('*'))
    .map((r) => `${r.method} ${r.path}`))].filter((x) => { const p = x.split(' ')[1]; return !isBlocked(p) && !writeBlocked(p); }).sort((a, b) => (a.split(' ')[1] + a).localeCompare(b.split(' ')[1] + b));

  async function callTool(c, user, name, a = {}) {
    switch (name) {
      case 'whoami': {
        const p = publicUser(user);
        return { text: JSON.stringify({ name: p.name, login: p.login, role: p.role, role_name: p.role_name, perms: p.perms, access: p.access, read_only: !user.mcp_write }) };
      }
      case 'routes': {
        const f = String(a.contains || '').toLowerCase();
        const all = a.method === 'write' ? writeRoutes() : getRoutes();
        return { text: all.filter((p) => !f || p.toLowerCase().includes(f)).join('\n') || 'Нічого не знайдено.' };
      }
      case 'api_get': return get(c, user, cleanPath(a.path, a.query));
      case 'api_write': return write(c, user, a);
      case 'search': return get(c, user, cleanPath('/api/search', { q: a.q }));
      case 'attention': return get(c, user, '/api/home');
      case 'errors': return get(c, user, cleanPath('/api/errors', { source: a.source }));
      case 'jobs': return get(c, user, '/api/jobs');
      case 'audit': return get(c, user, cleanPath('/api/audit', { kind: a.kind, ref: a.ref }));
      default: throw Object.assign(new Error(`Невідомий інструмент: ${name}`), { rpc: -32602 });
    }
  }

  async function handle(c, user, msg) {
    const reply = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
    const error = (code, message) => ({ jsonrpc: '2.0', id: msg.id ?? null, error: { code, message } });
    if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return error(-32600, 'Некоректний запит JSON-RPC.');
    if (msg.id === undefined) return null; // сповіщення (notifications/initialized тощо) — без відповіді
    const p = msg.params || {};
    switch (msg.method) {
      case 'initialize':
        return reply({
          protocolVersion: PROTOCOLS.includes(p.protocolVersion) ? p.protocolVersion : PROTOCOLS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'ecovent-nakladni', title: `Сервіс накладних Ековент (${user.mcp_write ? 'читання і зміни' : 'лише читання'})`, version: '1.1.0' },
          instructions: user.mcp_write ? INSTRUCTIONS_WRITE : INSTRUCTIONS,
        });
      case 'ping': return reply({});
      case 'tools/list': return reply({ tools: toolsFor(user) });
      case 'tools/call': {
        try {
          const r = await callTool(c, user, String(p.name || ''), p.arguments || {});
          const text = r.text.length > MAX_TEXT
            ? `${r.text.slice(0, MAX_TEXT)}\n…[обрізано: показано ${MAX_TEXT} з ${r.text.length} символів — звузьте запит фільтрами або сторінками]`
            : r.text;
          return reply({ content: [{ type: 'text', text }], ...(r.isError ? { isError: true } : {}) });
        } catch (e) {
          if (e.rpc) return error(e.rpc, e.message);
          if (e.pending) return reply({ content: [{ type: 'text', text: 'Обробка триває — повторіть той самий виклик.' }] });
          return reply({ content: [{ type: 'text', text: e.message || String(e) }], isError: true });
        }
      }
      default: return error(-32601, `Метод ${msg.method} не підтримується.`);
    }
  }

  app.post('/api/mcp', async (c) => {
    const user = await keyUser(c);
    const body = await c.req.json().catch(() => undefined);
    if (body === undefined) return c.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Некоректний JSON.' } }, 400);
    const out = Array.isArray(body)
      ? (await Promise.all(body.slice(0, 20).map((m) => handle(c, user, m)))).filter(Boolean)
      : await handle(c, user, body);
    if (!out || (Array.isArray(out) && !out.length)) return c.body(null, 202);
    return c.json(out);
  });
  // Потоку подій (SSE) і сесій немає — лише POST.
  app.get('/api/mcp', (c) => c.json({ error: 'Лише POST (MCP Streamable HTTP без сесій).' }, 405, { Allow: 'POST' }));
  app.delete('/api/mcp', (c) => c.json({ error: 'Сесій немає.' }, 405, { Allow: 'POST' }));

  return {};
}
