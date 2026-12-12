// Доступ для Claude (MCP): ключі, вхід, протокол JSON-RPC, лише читання, ключ з правом змін, приховування секретів, права власника ключа.
import assert from 'node:assert/strict';
import { openDb } from '../src/core/db-node.js';
import { migrate } from '../src/migrate.js';
import { createApp } from '../src/app.js';
import { redact, cleanPath } from '../src/modules/mcp/index.js';

const db = openDb(':memory:');
await migrate(db);
const fetchFn = async () => new Response(JSON.stringify({ status: 'ok', data: [] }));
const mk = () => createApp({ db, fetchFn });
const setup = await mk().request('/api/auth/setup', { method: 'POST', body: JSON.stringify({ login: 'owner', password: 'secret123', name: 'Власник' }), headers: { 'Content-Type': 'application/json' } });
const H = { 'Content-Type': 'application/json', Cookie: setup.headers.get('set-cookie').split(';')[0] };
const raw = async (method, path, { body, headers = H } = {}) => {
  const r = await mk().request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, j: await r.json().catch(() => null) };
};
const login = async (l, pw) => {
  const r = await mk().request('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ login: l, password: pw }) });
  return { 'Content-Type': 'application/json', Cookie: r.headers.get('set-cookie').split(';')[0] };
};

// ---------- ключі
await raw('POST', '/api/users', { body: { login: 'man', password: 'pass1234', role: 'manager', name: 'Менеджер' } });
const M = await login('man', 'pass1234');
assert.equal((await raw('POST', '/api/mcp/keys', { body: { name: 'x' }, headers: M })).status, 403, 'менеджер ключів не створює');
const k1 = (await raw('POST', '/api/mcp/keys', { body: { name: 'Claude Code' } })).j;
assert.match(k1.key, /^ecm_[0-9a-f]{48}$/);
const list = (await raw('GET', '/api/mcp/keys')).j;
assert.equal(list.length, 1);
assert.equal(list[0].key, undefined, 'повний ключ показується лише один раз');
assert.equal(list[0].hash, undefined);
assert.equal(list[0].prefix, k1.key.slice(0, 10));
assert.ok((await raw('GET', '/api/audit')).j.some((a) => a.kind === 'mcp' && a.action.includes('Claude Code')), 'створення ключа — у журналі змін');

// ---------- вхід
const K = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${k1.key}` };
const rpc = async (method, params, headers = K, id = 1) => raw('POST', '/api/mcp', { body: { jsonrpc: '2.0', id, method, params }, headers });
assert.equal((await rpc('tools/list', {}, { 'Content-Type': 'application/json' })).status, 401, 'без ключа — 401');
assert.equal((await rpc('tools/list', {}, { ...K, Authorization: 'Bearer ecm_000' })).status, 401, 'невірний ключ — 401');
assert.equal((await raw('GET', '/api/mcp', { headers: K })).status, 405, 'SSE немає');
assert.equal((await raw('GET', '/api/mcp/keys', { headers: K })).status, 401, 'ключем MCP не можна керувати ключами (потрібна сесія)');

// ---------- протокол
const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
assert.equal(init.status, 200);
assert.equal(init.j.result.protocolVersion, '2025-06-18');
assert.ok(init.j.result.capabilities.tools);
assert.equal((await rpc('initialize', { protocolVersion: '1999-01-01' })).j.result.protocolVersion, '2025-06-18', 'невідома версія — найновіша наша');
const note = await raw('POST', '/api/mcp', { body: { jsonrpc: '2.0', method: 'notifications/initialized' }, headers: K });
assert.equal(note.status, 202, 'сповіщення — 202 без тіла');
assert.deepEqual((await rpc('ping')).j.result, {});
assert.equal((await rpc('nope')).j.error.code, -32601);
const tools = (await rpc('tools/list')).j.result.tools;
for (const n of ['whoami', 'routes', 'api_get', 'search', 'attention', 'errors', 'jobs', 'audit']) assert.ok(tools.some((t) => t.name === n), n);
assert.ok(tools.every((t) => t.annotations.readOnlyHint === true && t.inputSchema.type === 'object'));
const call = async (name, args = {}, headers = K) => (await rpc('tools/call', { name, arguments: args }, headers)).j.result;
const text = async (...a) => (await call(...a)).content[0].text;
assert.equal((await rpc('tools/call', { name: 'nope', arguments: {} })).j.error.code, -32602);

// ---------- інструменти
const me = JSON.parse(await text('whoami'));
assert.equal(me.login, 'owner');
assert.equal(me.read_only, true);
const routes = (await text('routes')).split('\n');
assert.ok(routes.includes('/api/rahunky') && routes.includes('/api/mp/orders'));
assert.ok(!routes.some((r) => r.startsWith('/api/auth/') || r.startsWith('/api/cron/') || r.startsWith('/api/v1/') || r.startsWith('/api/mcp') || r === '/api/admin/export' || r.startsWith('/api/b2b/p/')), 'заблоковані маршрути не показуються');
assert.ok((await text('routes', { contains: 'b2b' })).split('\n').every((r) => r.includes('b2b')));
{
  const r = await call('api_get', { path: '/api/rahunky' });
  assert.ok(!r.isError && JSON.parse(r.content[0].text), 'звичайний GET-маршрут читається');
}
assert.ok(JSON.parse(await text('attention')).items);
assert.ok(JSON.parse(await text('search', { q: 'тест' })).items);
assert.ok(JSON.parse(await text('errors')).rows);
assert.ok(Array.isArray(JSON.parse(await text('audit', { kind: 'mcp' }))));
// фонові задачі віддають ключ розкладу — він прихований
const jobs = JSON.parse(await text('jobs'));
assert.ok(jobs.tasks.length > 0);
assert.ok(!jobs.key || jobs.key === '[приховано]', 'ключ розкладу не потрапляє до ШІ');
// заблоковані маршрути
for (const p of ['/api/auth/state', '/api/admin/export', '/api/cron/tasks', '/api/v1/me', '/api/mcp/keys', '/api/b2b/p/me', '/api/../api/users']) {
  const r = await call('api_get', { path: p });
  assert.equal(r.isError, true, p);
}
// дія від імені ключа фіксується з позначкою «(Claude)»; ім'я ключа не підробити ззовні
assert.match(JSON.parse(await text('whoami')).name, /\(Claude\)$/);

// ---------- лише читання: навіть внутрішній виклик не-GET від імені ключа відхиляється перевіркою входу
{
  const { API_USER } = await import('../src/core/common.js');
  const owner = await db.get(`SELECT * FROM users WHERE login = 'owner'`);
  const r = await mk().request('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ retention_days: '9' }) }, { [API_USER]: { ...owner, mcp_key_id: 1 } });
  assert.equal(r.status, 403, 'ключ MCP не змінює дані');
  assert.notEqual((await db.get(`SELECT value FROM settings WHERE key = 'retention_days'`))?.value, '9');
}

// ---------- права власника ключа: адмін без людей бачить лише свої ключі; менеджер з ключем адміна не отримає більше
await raw('POST', '/api/users', { body: { login: 'lite', password: 'pass1234', role: 'admin_lite', name: 'Адмін' } });
const L = await login('lite', 'pass1234');
const k2 = (await raw('POST', '/api/mcp/keys', { body: {}, headers: L })).j;
assert.equal(k2.name, 'Claude', 'назва за замовчуванням');
assert.equal((await raw('GET', '/api/mcp/keys', { headers: L })).j.length, 1, 'admin_lite бачить лише свої');
assert.equal((await raw('GET', '/api/mcp/keys')).j.length, 2, 'власник бачить усі');
const K2 = { ...K, Authorization: `Bearer ${k2.key}` };
assert.equal((await call('api_get', { path: '/api/users' }, K2)).isError, true, 'admin_lite не має права people — і ключ теж');
assert.equal((await raw('DELETE', `/api/mcp/keys/${k1.id}`, { headers: L })).status, 404, 'чужий ключ не відкликати');

// ---------- відкликання й вимкнений користувач
assert.equal((await raw('DELETE', `/api/mcp/keys/${k1.id}`)).status, 200);
assert.equal((await rpc('tools/list')).status, 401, 'відкликаний ключ не діє');
await db.run(`UPDATE users SET active = 0 WHERE login = 'lite'`);
assert.equal((await rpc('tools/list', {}, K2)).status, 401, 'вимкнений користувач — ключ не діє');
const k3 = (await raw('POST', '/api/mcp/keys', { body: { name: 'b' } })).j;
const K3 = { ...K, Authorization: `Bearer ${k3.key}` };
// пакет повідомлень
const batch = await raw('POST', '/api/mcp', { body: [{ jsonrpc: '2.0', id: 1, method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 2, method: 'tools/list' }], headers: K3 });
assert.equal(batch.j.length, 2);
assert.equal((await raw('POST', '/api/mcp', { body: undefined, headers: K3 })).status, 400);

// ---------- ключ лише для читання: api_write немає і не працює
assert.ok(!(await rpc('tools/list', {}, K3)).j.result.tools.some((t) => t.name === 'api_write'), 'у ключа читання немає api_write');
{
  const r = await call('api_write', { method: 'PUT', path: '/api/templates/x', body: {} }, K3);
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /лише читання/);
}

// ---------- ключ з правом змін
const kw = (await raw('POST', '/api/mcp/keys', { body: { name: 'w', write: true } })).j;
assert.equal(kw.write, true);
assert.equal((await raw('GET', '/api/mcp/keys')).j.find((k) => k.id === kw.id).write, true, 'у списку видно вид ключа');
assert.ok((await raw('GET', '/api/audit')).j.some((a) => a.kind === 'mcp' && a.action.includes('читання і зміни')), 'створення ключа з правом змін — у журналі');
const KW = { ...K, Authorization: `Bearer ${kw.key}` };
{
  const init2 = (await rpc('initialize', { protocolVersion: '2025-06-18' }, KW)).j.result;
  assert.match(init2.serverInfo.title, /зміни/);
  assert.match(init2.instructions, /згоди/);
  const t = (await rpc('tools/list', {}, KW)).j.result.tools.find((x) => x.name === 'api_write');
  assert.ok(t, 'api_write є');
  assert.equal(t.annotations.destructiveHint, true);
  assert.equal(t.annotations.readOnlyHint, false);
  assert.equal(JSON.parse(await text('whoami', {}, KW)).read_only, false);
  const wr = (await text('routes', { method: 'write' }, KW)).split('\n');
  assert.ok(wr.some((x) => x.startsWith('POST /api/mp/ads/')), 'маршрути змін реклами видно');
  assert.ok(!wr.some((x) => /\/api\/(users|settings|auth|mcp|admin)|\/accounts|-settings/.test(x)), 'заборонені маршрути змін не показуються');
}
// дозволена зміна: проходить від імені власника ключа і записується в журнал
{
  const before = (await db.get(`SELECT COUNT(*) AS n FROM audit_log WHERE kind = 'mcp' AND action LIKE 'Claude:%'`)).n;
  const r = await call('api_write', { method: 'POST', path: '/api/templates', body: { name: 'Шаблон від Claude' } }, KW);
  assert.ok(!r.isError, r.content[0].text);
  assert.ok(JSON.parse(r.content[0].text).id > 0);
  assert.ok(await db.get(`SELECT id FROM templates WHERE name = 'Шаблон від Claude'`), 'зміна справді внесена');
  const after = await db.all(`SELECT * FROM audit_log WHERE kind = 'mcp' AND action LIKE 'Claude:%' ORDER BY id DESC`);
  assert.equal(after.length, before + 1, 'кожна зміна через Claude — у журналі');
  assert.equal(after[0].action, 'Claude: POST /api/templates → HTTP 200');
  assert.match(after[0].user_name, /\(Claude\)$/);
  assert.equal(after[0].ref_id, String(kw.id));
  // помилка маршруту теж у журналі, з текстом помилки
  const bad = await call('api_write', { method: 'PUT', path: '/api/an/targets', body: { month: 'x' } }, KW);
  assert.equal(bad.isError, true);
  assert.match((await db.get(`SELECT action FROM audit_log WHERE kind = 'mcp' ORDER BY id DESC LIMIT 1`)).action, /HTTP 400/);
}
// заборонені зміни — і в інструменті, і в перевірці входу
for (const [m, p] of [['PUT', '/api/settings'], ['POST', '/api/users'], ['PUT', '/api/users/1'], ['POST', '/api/mcp/keys'], ['DELETE', '/api/mcp/keys/1'],
  ['PUT', '/api/me/password'], ['POST', '/api/admin/import'], ['POST', '/api/rz/accounts'], ['PUT', '/api/an/settings'], ['POST', '/api/fops'], ['POST', '/api/auth/logout']]) {
  const r = await call('api_write', { method: m, path: p, body: {} }, KW);
  assert.equal(r.isError, true, `${m} ${p}`);
}
assert.equal((await call('api_write', { method: 'GET', path: '/api/rahunky' }, KW)).isError, true, 'GET — не через api_write');
assert.equal((await call('api_write', { method: 'POST', path: '/api/templates', body: 'x' }, KW)).isError, true, 'body — лише обʼєкт');
{
  const { API_USER } = await import('../src/core/common.js');
  const owner = await db.get(`SELECT * FROM users WHERE login = 'owner'`);
  const w = { ...owner, mcp_key_id: kw.id, mcp_write: true };
  const r = await mk().request('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ retention_days: '9' }) }, { [API_USER]: w });
  assert.equal(r.status, 403, 'навіть ключ з правом змін не змінює налаштувань');
  const r2 = await mk().request('/api/users', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ login: 'evil', password: 'pass1234', role: 'owner' }) }, { [API_USER]: w });
  assert.equal(r2.status, 403, 'і не створює користувачів');
}
// права власника ключа діють і для змін: менеджер з ключем змін не робить того, чого не може сам
await raw('POST', '/api/users', { body: { login: 'man2', password: 'pass1234', role: 'admin_lite', name: 'Адмін2' } });
const L2 = await login('man2', 'pass1234');
const kw2 = (await raw('POST', '/api/mcp/keys', { body: { write: true }, headers: L2 })).j;
await db.run(`UPDATE users SET role = 'viewer' WHERE login = 'man2'`);
{
  const r = await call('api_write', { method: 'POST', path: '/api/templates', body: { name: 'не можна' } }, { ...K, Authorization: `Bearer ${kw2.key}` });
  assert.equal(r.isError, true, 'перегляд з ключем змін — без прав refs.edit');
  assert.ok(!(await db.get(`SELECT id FROM templates WHERE name = 'не можна'`)));
}
// відкликаний ключ змін не діє
assert.equal((await raw('DELETE', `/api/mcp/keys/${kw.id}`)).status, 200);
assert.equal((await rpc('tools/list', {}, KW)).status, 401);

// ---------- допоміжні
assert.deepEqual(redact({ key: 'abcdef0123456789abcd', shop: { key: 'rozetka:1' }, token: '12', list: [{ api_key: 'zzzzzzzzzzzzzzzzzz' }], name: 'abcdef0123456789abcd' }),
  { key: '[приховано]', shop: { key: 'rozetka:1' }, token: '12', list: [{ api_key: '[приховано]' }], name: 'abcdef0123456789abcd' });
assert.equal(cleanPath('mp/orders', { status: 'new', x: '' }), '/api/mp/orders?status=new');
assert.equal(cleanPath('https://ecovent-nakladni.pages.dev/api/rahunky?page=2'), '/api/rahunky?page=2');
assert.throws(() => cleanPath('/api/mcp'), /недоступний/);
assert.throws(() => cleanPath('/api/b2b/p'), /недоступний/);
assert.throws(() => cleanPath('/api/x/../users'), /Некоректний/);

console.log('OK — доступ для Claude (MCP): ключі, протокол, лише читання, ключ з правом змін');
