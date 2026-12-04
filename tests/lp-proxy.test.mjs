// Проксі LP-CRM: LP-CRM блокує спільні IP Cloudflare, тож запити до *.lp-crm.biz ідуть через наш PHP-проксі з власною IP
// (налаштування «Адреса проксі» + «Ключ проксі»). Без налаштувань — напряму, як раніше. Ключ не віддається в браузер.
import assert from 'node:assert/strict';
import { openDb } from '../src/core/db-node.js';
import { migrate } from '../src/migrate.js';
import { createApp } from '../src/app.js';

const db = openDb(':memory:');
await migrate(db);
await db.run(`UPDATE settings SET value = 'testkey' WHERE key = 'lpcrm_key'`);
const PX = 'https://lp.example.com.ua/lp-proxy.php';
const KEY = 'k'.repeat(48);
const seen = [];
const fetchFn = async (url, opts = {}) => {
  seen.push({ url, headers: opts.headers || {}, body: opts.body });
  const json = (o, status = 200) => new Response(JSON.stringify(o), { status });
  if (url === PX) {
    if (opts.headers['X-Proxy-Key'] !== KEY) return json({ proxy_error: 'bad key' }, 403);
    if (opts.headers['X-Target'] === 'ip') return json({ ip: '185.68.16.200' });
    assert.match(opts.headers['X-Target'], /^https:\/\/ihunt\.lp-crm\.biz\/api\/getStatuses\.html$/);
    assert.match(String(opts.body), /key=testkey/, 'тіло запиту передається як є');
    return json({ status: 'ok', data: { 1: 'Новий', 11: 'Прийнято' } });
  }
  if (/lp-crm\.biz/.test(url)) return new Response('403 Forbidden Request forbidden by administrative rules.', { status: 403 });
  return json({});
};
const shared = {};
const mk = () => createApp({ db, fetchFn, shared });
const setup = await mk().request('/api/auth/setup', { method: 'POST', body: JSON.stringify({ login: 'owner', password: 'secret123' }), headers: { 'Content-Type': 'application/json' } });
const H = { 'Content-Type': 'application/json', Cookie: setup.headers.get('set-cookie').split(';')[0] };
const req = async (method, path, body) => { const r = await mk().request(path, { method, headers: H, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, j: await r.json().catch(() => ({})) }; };

// без проксі — напряму (і LP-CRM блокує)
let r = await req('POST', '/api/lpcrm/proxy-test');
assert.equal(r.j.proxy, false);
assert.equal(r.j.ok, false);
assert.match(r.j.lpcrm, /403/);
assert.ok(seen.every((x) => x.url !== PX));

// перевірки налаштувань
assert.match((await req('PUT', '/api/settings', { lpcrm_proxy_url: 'http://x.ua/p.php' })).j.error, /https:\/\//);
assert.match((await req('PUT', '/api/settings', { lpcrm_proxy_key: 'short' })).j.error, /24 символи/);
assert.equal((await req('PUT', '/api/settings', { lpcrm_proxy_url: PX, lpcrm_proxy_key: KEY })).status, 200);
const lpLog = await db.all(`SELECT changes FROM audit_log WHERE ref_id = 'lpcrm'`);
assert.equal(lpLog.length, 1);
assert.ok(!lpLog[0].changes.includes(KEY), 'ключ проксі в журнал не потрапляє');
assert.match(lpLog[0].changes, /…kkkk \(48 симв\.\)/);
const boot = (await req('GET', '/api/bootstrap')).j;
assert.equal(boot.settings.lpcrm_proxy_url, PX);
assert.notEqual(boot.settings.lpcrm_proxy_key, KEY, 'ключ замасковано');
assert.equal((await req('PUT', '/api/settings', { lpcrm_proxy_key: boot.settings.lpcrm_proxy_key })).status, 200, 'маска не перезаписує ключ');

// з проксі — усі запити до LP-CRM через нього
seen.length = 0;
r = await req('POST', '/api/lpcrm/proxy-test');
assert.deepEqual([r.j.proxy, r.j.ip, r.j.ok], [true, '185.68.16.200', true], JSON.stringify(r.j));
assert.match(r.j.lpcrm, /статусів 2/);
assert.ok(!seen.some((x) => /lp-crm\.biz/.test(x.url)), 'жодного запиту напряму до LP-CRM');
assert.equal(seen.filter((x) => x.url === PX).length, 3, 'IP, статуси і статуси з даними, як у замовленні');
assert.equal(r.j.like_order, 'ok', 'запит із даними, як у замовленні, теж проходить');
assert.match(String(seen.at(-1).body), /products=a%253A1%253A%257B/, 'з PHP serialize, як в addNewOrder');

// неправильний ключ у файлі — зрозуміла підказка
await db.run(`UPDATE settings SET value = ? WHERE key = 'lpcrm_proxy_key'`, ['z'.repeat(48)]);
r = await req('POST', '/api/lpcrm/proxy-test');
assert.match(r.j.ip_error, /ключ у файлі lp-proxy\.php і тут однаковий/);
console.log('OK — проксі LP-CRM: запити через власну IP, перевірка зв’язку, ключ не віддається');
