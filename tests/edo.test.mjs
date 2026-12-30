// «Документообіг»: лише власник; документ PDF, підпис КЕП у браузерному модулі, збереження, перевірка, запити надавачам.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openDb } from '../src/core/db-node.js';
import { migrate } from '../src/migrate.js';
import { createApp } from '../src/app.js';
import { caUrl } from '../src/modules/edo/index.js';
import { writeBlocked } from '../src/modules/mcp/index.js';
import { createKep } from '../public/vendor/kep.js';
import { testCa } from './helpers/kep-fixture.mjs';

const b64 = (u) => Buffer.from(u).toString('base64');
const realCas = readFileSync(new URL('../public/vendor/kep-cas.p7b', import.meta.url));

// ---------- підпис ----------
const ca = testCa();
const kep = createKep({ cas: ca.cas() });
const pdf = new TextEncoder().encode('%PDF-1.4\nРахунок № 1\n'.repeat(500));
const p = ca.person({ name: 'Перша', personal: '1234567890', company: '1234567890' });
const opened = await kep.openKey({ key: p.key, password: p.password, certs: [p.cert] });
assert.equal(opened.list.length, 1);
assert.equal(opened.list[0].personal, '1234567890');
assert.equal(opened.list[0].status, 'unknown', 'надавач не відповів — так і кажемо');
const s1 = await opened.sign(0, pdf);
assert.ok(s1.info.ok && s1.info.signedAt && !s1.info.stampedAt, 'без надавача — підпис без позначки часу');
const check = async (args) => (await kep.verify(args)).signs[0];
assert.ok((await check({ data: pdf, p7s: s1.p7s })).ok);
const other = pdf.slice(); other[100] ^= 1;
assert.match((await check({ data: other, p7s: s1.p7s })).problem, /змінено/, 'змінений документ не проходить');
const cut = s1.p7s.slice(); cut[cut.length - 8] ^= 1;
assert.ok(!(await check({ data: pdf, p7s: cut })).ok, 'зіпсований підпис не проходить');
await assert.rejects(kep.verify({ p7s: s1.p7s }), /Додайте ще й сам документ/);
await assert.rejects(kep.verify({ p7s: new Uint8Array([1, 2, 3]) }), /не файл підпису/);
const code = (o, c) => assert.rejects(kep.openKey(o), (e) => e.code === c, c);
await code({ key: p.key, password: 'не той', certs: [p.cert] }, 'password');
await code({ key: p.key, password: '' }, 'password');
await code({ key: p.key, password: p.password }, 'nocert');
await code({ key: p.key, password: p.password, certs: [ca.person().cert] }, 'nocert');
const old = ca.person({ days: -1, ago: 30 });
await code({ key: old.key, password: old.password, certs: [old.cert] }, 'expired');
const enc = ca.person({ usage: 0x08 });
await code({ key: enc.key, password: enc.password, certs: [enc.cert] }, 'nocert');
// Державний перелік не довіряє тестовому (сторонньому) надавачу.
const real = createKep({ cas: realCas });
await assert.rejects(real.openKey({ key: p.key, password: p.password, certs: [p.cert] }), (e) => e.code === 'untrusted');
const alien = (await real.verify({ data: pdf, p7s: s1.p7s })).signs[0];
assert.ok(alien.intact && !alien.ok && /не надавач/.test(alien.problem));
// Два підписи в одному файлі з документом.
const q = ca.person({ name: 'Друга', personal: '', company: '12345678' });
const s2 = await (await kep.openKey({ key: q.key, password: q.password, certs: [q.cert] })).sign(0, pdf);
assert.ok(!s2.info.stamp, 'є прізвище — це людина, а не печатка');
// Ключ директора: замість ІПН надавач записав «0» — такого коду не показуємо.
const infoOf = async (o) => { const x = ca.person(o); return (await kep.openKey({ key: x.key, password: x.password, certs: [x.cert] })).list[0]; };
const dir = await infoOf({ personal: '0', company: '12345678' });
assert.deepEqual([dir.personal, dir.company, dir.stamp], ['', '12345678', false]);
assert.ok((await infoOf({ name: '', personal: '', company: '12345678' })).stamp, 'без прізвища, лише ЄДРПОУ — печатка');
const both = await kep.verify({ p7s: kep.pack({ data: pdf, p7s: [s1.p7s, s2.p7s] }) });
assert.deepEqual(both.signs.map((x) => [x.name, x.ok]), [['Перша Тест Тестович', true], ['Друга Тест Тестович', true]]);
assert.deepEqual(Buffer.from(both.inner), Buffer.from(pdf));

// ---------- примірник з відмітками ----------
{
  const { PDFDocument, degrees } = await import('../public/vendor/pdf-lib.js');
  const { signedCopy, placePage, stripHeight } = await import('../public/core/kep-copy.js');
  // Уся сторінка — вище смуги й у межах аркуша, за будь-якого повороту.
  for (const [w, h] of [[595, 842], [842, 595], [283, 283]]) for (const rot of [0, 90, 180, 270, -90, 450]) {
    const l = placePage(w, h, rot, stripHeight(4));
    const a = (l.turn * Math.PI) / 180;
    const pts = [[0, 0], [w, 0], [0, h], [w, h]].map(([x, y]) => [l.x + l.s * (x * Math.cos(a) - y * Math.sin(a)), l.y + l.s * (x * Math.sin(a) + y * Math.cos(a))]);
    const top = l.sy + stripHeight(4) * l.k;
    for (const [x, y] of pts) assert.ok(x > -0.01 && x < l.pw + 0.01 && y > top && y < l.ph + 0.01, `${w}×${h}, ${rot}°`);
  }
  const d = await PDFDocument.create();
  d.addPage([595, 842]).drawText('A');
  const turned = d.addPage([595, 842]); turned.drawText('B'); turned.setRotation(degrees(90));
  d.addPage([283, 283]); // порожня сторінка
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  const src = await d.save();
  const before = Buffer.from(src);
  const copy = await PDFDocument.load(await signedCopy(src, [s1.info, s2.info], 'Рахунок № 1', png));
  assert.deepEqual(copy.getPages().map((x) => [x.getWidth(), x.getHeight()]), [[595, 842], [842, 595], [283, 283]], 'формат аркушів той самий');
  assert.equal(copy.getTitle(), 'Рахунок № 1');
  assert.deepEqual(Buffer.from(src), before, 'сам документ не змінюється');
  await assert.rejects(signedCopy(new TextEncoder().encode('%PDF-'), [s1.info], '', png), /захищено або пошкоджено/);
}

// ---------- сервер ----------
const db = openDb(':memory:');
await migrate(db);
const asked = [];
const fetchFn = async (url, init) => { asked.push({ url: String(url), type: init.headers['Content-Type'], len: init.body.length }); return String(url).includes('diia') ? new Response('x', { status: 500 }) : new Response(new Uint8Array([48, 1, 2])); };
const call = async (m, path, body, cookie, headers = {}) => {
  const raw = body instanceof Uint8Array;
  const r = await createApp({ db, fetchFn }).request(path, { method: m, headers: { ...(raw ? {} : { 'Content-Type': 'application/json' }), ...headers, ...(cookie ? { Cookie: cookie } : {}) }, body: raw ? body : body ? JSON.stringify(body) : undefined });
  return { status: r.status, r, j: await r.clone().json().catch(() => ({})) };
};
const cookie = (x) => x.r.headers.get('set-cookie').split(';')[0];
const O = cookie(await call('POST', '/api/auth/setup', { login: 'o', password: 'secret123' }));
for (const role of ['admin', 'admin_lite', 'manager', 'viewer']) {
  assert.equal((await call('POST', '/api/users', { login: role, name: role, password: 'secret123', role }, O)).status, 200);
  const C = cookie(await call('POST', '/api/auth/login', { login: role, password: 'secret123' }));
  for (const [m, u] of [['GET', '/api/edo/docs'], ['POST', '/api/edo/docs'], ['GET', '/api/edo/docs/1'], ['GET', '/api/edo/docs/1/file'], ['POST', '/api/edo/docs/1/signs'], ['DELETE', '/api/edo/docs/1'], ['GET', '/api/edo/sources'], ['GET', '/api/edo/cas'], ['POST', '/api/edo/ca']]) {
    assert.equal((await call(m, u, m === 'POST' ? {} : null, C)).status, 403, `${role} ${u}`);
  }
}
assert.equal((await call('GET', '/api/edo/docs')).status, 401);

const add = (bytes, qs = '', name = 'Рахунок 1.pdf') => call('POST', `/api/edo/docs?${qs}`, bytes, O, { 'X-File-Name': encodeURIComponent(name) });
assert.equal((await add(new TextEncoder().encode('не pdf'))).status, 400);
const big = new Uint8Array(1_500_000).fill(65); big.set(pdf.subarray(0, 9));
const B = (await add(big, 'kind=xxx')).j.id;
assert.deepEqual(new Uint8Array(await (await call('GET', `/api/edo/docs/${B}/file`, null, O)).r.arrayBuffer()), big, 'файл з кількох частин — без змін');
const D = (await add(pdf, `kind=invoice&title=${encodeURIComponent('Рахунок № 1')}`)).j.id;
const dup = await add(pdf);
assert.equal(dup.status, 409);
assert.equal(dup.j.id, D);
const card = async () => (await call('GET', `/api/edo/docs/${D}`, null, O)).j;
await db.run(`INSERT INTO np_accounts (name, api_key, sender_code) VALUES ('ТОВ «Тест»', 'секрет', '12345678')`);
const first = await card();
const { doc } = first;
assert.deepEqual(first.ours, [{ name: 'ТОВ «Тест»', code: '12345678' }], 'код ТОВ — з кабінету Нової пошти, без ключа API');
assert.equal(doc.kind_name, 'Рахунок');
const body = { p7s: b64(s1.p7s), sha256: doc.sha256, serial: s1.info.serial, signer: s1.info.name, code: '1234567890', issuer: s1.info.issuer };
const sign = (b) => call('POST', `/api/edo/docs/${D}/signs`, b, O);
assert.equal((await sign({ ...body, sha256: 'x' })).status, 409, 'підписано інший файл');
assert.equal((await sign({ ...body, p7s: '<script>' })).status, 400);
assert.equal((await sign({ ...body, serial: '' })).status, 400);
assert.equal((await sign(body)).status, 200);
assert.equal((await sign(body)).status, 409, 'той самий ключ двічі');
const after = await card();
assert.equal(after.signs.length, 1);
assert.ok((await check({ data: pdf, p7s: Buffer.from(after.signs[0].p7s, 'base64') })).ok, 'збережений підпис перевіряється');
assert.match(after.events[0].text, /Підписано КЕП: Перша/);
assert.equal((await call('GET', '/api/edo/docs', null, O)).j.rows.find((r) => r.id === D).signs, 1);

// Запити надавачам: лише адреси з державного переліку.
for (const bad of ['http://localhost/', 'http://169.254.169.254/', 'http://ca.diia.gov.ua:8080/', 'http://ca.diia.gov.ua@evil.com/', 'http://ca.diia.gov.ua.evil.com/', 'file:///etc/passwd', 'http://a:b@ca.diia.gov.ua/']) assert.equal(caUrl(bad), null, bad);
assert.equal(caUrl('ca.tax.gov.ua/services/cmp/'), 'http://ca.tax.gov.ua/services/cmp/');
const net = (b) => call('POST', '/api/edo/ca', b, O);
assert.equal((await net({ kind: 'tsp', urls: ['http://evil.com/'], data: b64([48, 1]) })).status, 400);
assert.equal((await net({ kind: 'zzz', urls: ['http://ca.tax.gov.ua/'], data: b64([48, 1]) })).status, 400);
assert.equal((await net({ kind: 'cmp', urls: Array(13).fill('http://ca.tax.gov.ua/'), data: b64([48, 1]) })).status, 400);
assert.equal(asked.length, 0);
const ok = await net({ kind: 'tsp', urls: ['http://ca.tax.gov.ua/services/tsp/', 'http://ca.diia.gov.ua/services/tsp/'], data: b64([48, 1]) });
assert.deepEqual(ok.j.results, [b64([48, 1, 2]), null]);
assert.deepEqual(asked[0], { url: 'http://ca.tax.gov.ua/services/tsp/', type: 'application/timestamp-query', len: 2 });

assert.equal((await call('DELETE', `/api/edo/docs/${D}`, null, O)).status, 200);
assert.equal((await call('GET', `/api/edo/docs/${D}`, null, O)).status, 404);
assert.equal((await db.get(`SELECT COUNT(*) AS n FROM edo_signs WHERE doc_id = ?`, [D])).n, 1, 'підпис лишається в базі');
assert.ok(writeBlocked('/api/edo/docs/1/signs') && writeBlocked('/api/edo/docs'), 'ШІ не додає документів і підписів');
// Ключ і пароль не йдуть на сервер: у запитах сторінки їх немає.
const page = readFileSync(new URL('../public/pages/edo.js', import.meta.url), 'utf8');
for (const m of page.matchAll(/api\('POST'[^\n]*/g)) assert.ok(!/password|\bkey\b|pw\b/.test(m[0]), m[0]);
console.log('OK — документообіг: підпис КЕП, перевірка, доступ лише власнику, запити лише надавачам з переліку');
