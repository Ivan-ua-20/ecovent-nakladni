// Захист порталу: підбір пароля, сесії, чужий сайт (CSRF), файли партнерів, заголовки, зайві дані у відповідях, права.
import assert from 'node:assert/strict';
import { openDb } from '../src/core/db-node.js';
import { migrate } from '../src/migrate.js';
import { createApp } from '../src/app.js';
import { cleanPath, writeBlocked } from '../src/modules/mcp/index.js';
import { safeFileType } from '../src/core/validate.js';

const db = openDb(':memory:');
await migrate(db);
const shared = {};
const app = () => createApp({ db, shared, fetchFn: async () => new Response('{"ok":true,"status":"ok","data":[]}') });
const J = { 'Content-Type': 'application/json' };
const raw = (method, path, body, headers = {}) => app().request(path, { method, headers: { ...J, ...headers }, body: body === undefined ? undefined : typeof body === 'string' || body instanceof Uint8Array ? body : JSON.stringify(body) });
const sid = (r) => ({ Cookie: r.headers.get('set-cookie').split(';')[0] });
const login = (l, password, headers) => raw('POST', '/api/auth/login', { login: l, password }, headers);

const O = sid(await raw('POST', '/api/auth/setup', { login: 'owner', password: 'secret123', name: 'Власник' }));
for (const [l, role] of [['man', 'manager'], ['view', 'viewer'], ['adm', 'admin']]) assert.equal((await raw('POST', '/api/users', { login: l, password: 'pass1234', role, name: l }, O)).status, 200);
const M = sid(await login('man', 'pass1234'));
const V = sid(await login('view', 'pass1234'));
const A = sid(await login('adm', 'pass1234'));

// ---------- сесії: у базі лише відбиток; стара сесія (як є) діє; відбиток замість сесії — ні
const token = O.Cookie.split('=')[1];
const rows = await db.all(`SELECT token FROM sessions`);
assert.ok(rows.every((r) => r.token.startsWith('h:')) && !rows.some((r) => r.token.includes(token)));
assert.equal((await raw('GET', '/api/users', undefined, { Cookie: `nk_sid=${rows[0].token}` })).status, 401);
await db.run(`INSERT INTO sessions (token, user_id, created_at) VALUES (?, 1, ?)`, ['a'.repeat(64), new Date().toISOString()]);
assert.equal((await raw('GET', '/api/users', undefined, { Cookie: `nk_sid=${'a'.repeat(64)}` })).status, 200, 'сесії, створені раніше, не обриваються');
await db.run(`UPDATE sessions SET created_at = '2020-01-01' WHERE token = ?`, ['a'.repeat(64)]);
assert.equal((await raw('GET', '/api/users', undefined, { Cookie: `nk_sid=${'a'.repeat(64)}` })).status, 401, 'прострочена сесія не діє');

// ---------- зміна пароля завершує інші сесії, поточну — ні
const M2 = sid(await login('man', 'pass1234'));
assert.equal((await raw('PUT', '/api/me/password', { old: 'pass1234', password: 'short' }, M)).status, 400);
assert.equal((await raw('PUT', '/api/me/password', { old: 'pass1234', password: '12345678' }, M)).status, 400, 'простий пароль');
assert.equal((await raw('PUT', '/api/me/password', { old: 'pass1234', password: 'novyi-parol' }, M)).status, 200);
assert.equal((await raw('GET', '/api/bootstrap', undefined, M)).status, 200);
assert.equal((await raw('GET', '/api/bootstrap', undefined, M2)).status, 401);

// ---------- підбір пароля: і паралельно — не більше 5 перевірок; невідомий логін поводиться так само
for (const l of ['view', 'nobody']) {
  const st = (await Promise.all(Array.from({ length: 12 }, () => login(l, 'wrong')))).map((r) => r.status);
  assert.equal(st.filter((x) => x === 401).length, 5, l);
  assert.equal(st.filter((x) => x === 429).length, 7, l);
}
assert.equal((await login('view', 'pass1234')).status, 429, 'під час блокування не пускає і з вірним паролем');
await db.run(`UPDATE login_attempts SET at = '2020-01-01T00:00:00.000Z'`);
assert.equal((await login('view', 'pass1234')).status, 200, 'блокування минає');
{
  const ip = { 'cf-connecting-ip': '203.0.113.9' };
  const st = [];
  for (let i = 0; i < 32; i++) st.push((await login(`u${i}`, 'wrong', ip)).status);
  assert.deepEqual([...new Set(st.slice(0, 30))], [401]);
  assert.deepEqual(st.slice(30), [429, 429], 'перебір різних логінів з однієї адреси');
  assert.equal((await login('man', 'novyi-parol', { 'cf-connecting-ip': '203.0.113.10' })).status, 200, 'інші адреси працюють');
}

// ---------- запит з чужого сайту
assert.equal((await raw('PUT', '/api/settings', { seller_note: 'x' }, { ...O, Origin: 'https://evil.example' })).status, 403);
assert.equal((await raw('PUT', '/api/settings', { seller_note: 'x' }, { ...O, Origin: 'null' })).status, 403);
assert.equal((await raw('PUT', '/api/settings', { seller_note: 'x' }, { ...O, Origin: 'http://localhost' })).status, 200);

// ---------- зіпсований запит — 400 і не засмічує журнал
for (let i = 0; i < 5; i++) assert.equal((await raw('POST', '/api/auth/login', `zzz${Math.random()}`)).status, 400);
assert.equal((await raw('POST', '/api/auth/login', 'null')).status, 400);
assert.equal((await db.get(`SELECT COUNT(*) AS n FROM error_log`)).n, 0);

// ---------- bootstrap: лише потрібні налаштування
for (const [k, v] of [['b2b_fin_code', 'LINKCODE1'], ['owner_reset_mark', '8:123'], ['an_values', 'ANVALUES1'], ['tg_bot', 'bot1'], ['lpcrm_proxy_key', 'PROXYKEY1']]) {
  await db.run(`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [k, v]);
}
for (const h of [M, A, O]) {
  const t = await (await raw('GET', '/api/bootstrap', undefined, h)).text();
  for (const x of ['LINKCODE1', 'owner_reset_mark', 'ANVALUES1', 'PROXYKEY1']) assert.ok(!t.includes(x), x);
}

// ---------- права
assert.equal((await raw('PUT', '/api/settings', { retention_days: '1' }, M)).status, 403);
assert.equal((await raw('PUT', '/api/settings', { retention_days: '1e300' }, O)).status, 400);
assert.equal((await raw('PUT', '/api/settings', { lpcrm_proxy_url: 'https://evil.example/x' }, A)).status, 403);
assert.equal((await raw('PUT', '/api/fops/1', { active: 0 }, M)).status, 200);
assert.ok((await (await raw('GET', '/api/audit', undefined, O)).json()).some((x) => x.kind === 'fop' && x.action === 'вимкнено'), 'вимкнення ФОП — у журналі');
await raw('PUT', '/api/users/2', { access: { retail: 'none', market: 'none', b2b: 'none', returns: 'none' } }, O);
assert.equal((await raw('POST', '/api/rzs/products', { code: 'X1' }, M)).status, 403);
const V2 = sid(await login('view', 'pass1234'));
await raw('POST', '/api/invoice/demo/versions', { snapshot: { order: { orderId: 'demo', total: 999999 }, fop: { iban: 'UA-FAKE' } }, reason: 'Друк' }, V2);
assert.ok(!(await db.all(`SELECT data FROM versions`)).some((r) => r.data.includes('UA-FAKE')), 'підроблена накладна не потрапляє в історію');

// ---------- файли партнера: сторінка чи скрипт не відкриються в порталі
assert.equal(safeFileType('text/html; x=pdf'), 'application/octet-stream');
assert.equal(safeFileType('image/svg+xml'), 'application/octet-stream');
assert.equal(safeFileType('application/pdf'), 'application/pdf');
const pid = (await (await raw('POST', '/api/b2b/partners', { name: 'Партнер' }, O)).json()).id;
const html = new TextEncoder().encode('<script>alert(1)</script>');
const oid = (await db.run(`INSERT INTO b2b_orders (partner_id, kind, status, total, created_at, updated_at) VALUES (?, 'client', 'new', 0, '2027-01-01', '2027-01-01')`, [pid])).lastId;
assert.equal((await app().request(`/api/b2b/orders/${oid}/files?kind=other`, { method: 'POST', headers: { ...O, 'Content-Type': 'text/html; x=pdf', 'X-File-Name': 'a.pdf' }, body: html })).status, 400);
// файл, збережений раніше з небезпечним типом
const fid = (await db.run(`INSERT INTO b2b_files (order_id, kind, name, mime, size, parts, created_by, created_at) VALUES (?, 'other', 'photo.jpg', 'text/html; x=pdf', ?, 1, 'x', '2027-01-01')`, [oid, html.length])).lastId;
await db.run(`INSERT INTO b2b_file_parts (file_id, n, data) VALUES (?, 0, ?)`, [fid, btoa('<script>alert(1)</script>')]);
const f = await raw('GET', `/api/b2b/files/${fid}`, undefined, O);
assert.equal(f.status, 200);
assert.equal(f.headers.get('content-type'), 'application/octet-stream');
assert.match(f.headers.get('content-disposition'), /^attachment/);
assert.match(f.headers.get('content-security-policy'), /sandbox/);
assert.equal(f.headers.get('x-content-type-options'), 'nosniff');

// ---------- код групи Telegram партнера не показується
await db.run(`UPDATE b2b_partners SET tg_group_code = 'GROUPCODE|9' WHERE id = ?`, [pid]);
for (const u of ['/api/b2b/partners', `/api/b2b/partners/${pid}`]) assert.ok(!(await (await raw('GET', u, undefined, O)).text()).includes('GROUPCODE'));

// ---------- конектор ШІ: закодований шлях не обходить заборону
for (const p of ['/api/%61dmin/export', '/api/x/%2e%2e/admin/export', '/api/%2561dmin/export']) assert.throws(() => cleanPath(p), undefined, p);
assert.ok(writeBlocked('/api/b2b/partners/5/api-keys') && writeBlocked('/api/b2b/partners/5/users/7'));

console.log('OK — захист: вхід, сесії, файли, заголовки, зайві дані й права');
