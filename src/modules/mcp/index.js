// Доступ для Claude (MCP — Model Context Protocol): ШІ-асистент читає дані сайту напряму, без браузера.
//
// Вхід — особистим ключем (Authorization: Bearer ecm_…), який користувач створює в «Налаштуваннях».
// Ключ діє від імені свого власника (ті самі права й доступ до розділів), але ЛИШЕ НА ЧИТАННЯ:
//  - інструменти викликають тільки GET-маршрути сайту (внутрішній виклик, як у b2b/api.js);
//  - перевірка входу (auth) відхиляє будь-який інший метод для користувача з mcp_key_id;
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
const isBlocked = (p) => BLOCKED.some((b) => (b.endsWith('/') ? p.startsWith(b) : p === b || p.startsWith(`${b}/`)));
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
export function cleanPath(raw, query) {
  let p = String(raw || '').trim().replace(/^https?:\/\/[^/]+/i, '');
  if (!p.startsWith('/')) p = `/${p}`;
  if (!p.startsWith('/api/')) p = `/api${p}`;
  const [path, qs = ''] = p.split('?');
  if (/(^|\/)\.\.?(\/|$)/.test(path) || /[\\\s]/.test(path)) throw fail(400, 'Некоректний шлях.');
  if (isBlocked(path) || isBlocked(`${path}/`)) {
    throw fail(403, `Маршрут ${path} через MCP недоступний.`);
  }
  const sp = new URLSearchParams(qs);
  if (query && typeof query === 'object') for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== '') sp.set(k, String(v));
  const s = sp.toString();
  return s ? `${path}?${s}` : path;
}

const TOOLS = [
  {
    name: 'whoami',
    description: 'Від чийого імені працює ключ: користувач, роль, права й доступ до розділів сайту.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'routes',
    description: 'Перелік GET-маршрутів сайту, доступних для читання через api_get. contains — фільтр за частиною шляху (напр. "b2b", "mp/").',
    inputSchema: { type: 'object', properties: { contains: { type: 'string' } } },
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

const INSTRUCTIONS = 'Сервіс накладних Ековент (внутрішній): замовлення LP-CRM, накладні, рахунки, B2B, маркетплейси, повернення, аналітика. '
  + 'Доступ лише на читання від імені власника ключа. Почніть з routes (перелік маршрутів) або search. '
  + 'Відповідь «Обробка триває» означає ліміт Cloudflare — повторіть той самий виклик.';

export function mountMcp(app, { db }) {
  // ---------------------------------------------------------------- ключі (Налаштування)
  const keyRow = (k) => ({ id: k.id, user_id: k.user_id, user_name: k.user_name || '', name: k.name, prefix: k.prefix, created_by: k.created_by, created_at: k.created_at, last_used_at: k.last_used_at || '', revoked_at: k.revoked_at || '' });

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
    const title = String((await c.req.json().catch(() => ({}))).name || '').trim().replace(/\s+/g, ' ').slice(0, 60) || 'Claude';
    const key = `${PREFIX}${randomToken(24)}`;
    const now = nowIso();
    const r = await db.run(`INSERT INTO mcp_keys (user_id, name, prefix, hash, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
      [u.id, title, key.slice(0, 10), await sha256(key), userName(u), now]);
    await db.run(`INSERT INTO audit_log (at, user_id, user_name, kind, ref_id, action, changes) VALUES (?, ?, ?, 'mcp', ?, ?, '[]')`,
      [now, u.id, userName(u), String(r.lastId), `створено ключ Claude (MCP) «${title}» (${key.slice(0, 10)}…), лише читання`]);
    return c.json({ id: r.lastId, name: title, key, prefix: key.slice(0, 10), created_at: now });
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
    return { ...row, name: `${userName(row)} (Claude)`, mcp_key_id: k.id };
  }

  // Внутрішній GET від імені ключа. Повертає текст для ШІ.
  async function get(c, user, path) {
    let ctx;
    try { ctx = c.executionCtx; } catch { ctx = undefined; }
    const r = await app.request(path, { method: 'GET' }, { ...(c.env || {}), [API_USER]: user }, ctx);
    const type = r.headers.get('content-type') || '';
    if (!type.includes('json')) {
      const size = (await r.arrayBuffer()).byteLength;
      return { isError: r.status >= 400, text: `HTTP ${r.status}: не JSON (${type || 'невідомий тип'}, ${size} байт) — файл або сторінка, його вміст через MCP не передається.` };
    }
    const j = await r.json().catch(() => ({}));
    if (r.status === 202 && j.pending) return { text: 'Обробка триває (ліміт зовнішніх запитів Cloudflare на одне звернення). Повторіть той самий виклик — продовжиться з місця зупинки.' };
    if (r.status >= 400) return { isError: true, text: `HTTP ${r.status}: ${j.error || 'Помилка'}` };
    return { text: JSON.stringify(redact(j)) };
  }

  const getRoutes = () => [...new Set(app.routes.filter((r) => r.method === 'GET' && r.path.startsWith('/api/') && !r.path.includes('*'))
    .map((r) => r.path))].filter((p) => !isBlocked(p)).sort();

  async function callTool(c, user, name, a = {}) {
    switch (name) {
      case 'whoami': {
        const p = publicUser(user);
        return { text: JSON.stringify({ name: p.name, login: p.login, role: p.role, role_name: p.role_name, perms: p.perms, access: p.access, read_only: true }) };
      }
      case 'routes': {
        const f = String(a.contains || '').toLowerCase();
        return { text: getRoutes().filter((p) => !f || p.toLowerCase().includes(f)).join('\n') || 'Нічого не знайдено.' };
      }
      case 'api_get': return get(c, user, cleanPath(a.path, a.query));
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
          serverInfo: { name: 'ecovent-nakladni', title: 'Сервіс накладних Ековент (лише читання)', version: '1.0.0' },
          instructions: INSTRUCTIONS,
        });
      case 'ping': return reply({});
      case 'tools/list': return reply({ tools: TOOLS });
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
