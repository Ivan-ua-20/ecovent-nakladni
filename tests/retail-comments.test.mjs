// Рітейл → «Відгуки й питання»: файл Excel з кабінету постачальника → звернення, «без відповіді», повторний файл, чернетка ШІ. Дані вигадані.
import assert from 'node:assert/strict';
import { openDb } from '../src/core/db-node.js';
import { migrate } from '../src/migrate.js';
import { createApp } from '../src/app.js';
import { writeBlocked } from '../src/modules/mcp/index.js';

const db = openDb(':memory:');
await migrate(db);
const mk = () => createApp({ db, fetchFn: async (u) => { throw new Error(`зовнішній запит ${u}`); } });
const setup = await mk().request('/api/auth/setup', { method: 'POST', body: JSON.stringify({ login: 'o', password: 'secret123' }), headers: { 'Content-Type': 'application/json' } });
const H = { 'Content-Type': 'application/json', Cookie: setup.headers.get('set-cookie').split(';')[0] };
const send = (m, p, b, h = H) => mk().request(`https://e.test${p}`, { method: m, headers: h, body: b === undefined ? undefined : JSON.stringify(b) });
const req = async (...a) => { const r = await send(...a); const j = await r.json(); if (r.status >= 400) throw Object.assign(new Error(j.error), { status: r.status }); return j; };
const err = async (fn) => { try { await fn(); } catch (e) { return `${e.status} ${e.message}`; } return ''; };

const HEAD = ['ID коментаря', 'Статус', 'Код товару на сайті', 'Назва товару', 'Категорія', 'Бренд', 'Автор коментаря', 'Придбав товар', 'Оцінка', 'Дата створення', 'Текст коментаря', 'Текст батьківського коментаря', 'Посилання на коментар', 'Вкладення', 'Кількість файлів'];
const row = (id, root, kind, author, mark, at, text, x = {}) => [id, 'Опрацьовано', '700', 'Осушувач Тест', 'К', 'evoair', author, 'Так', mark, at, text, x.parent || '', `https://bt.rozetka.com.ua/test/p700/${kind}/#id=${root}`, '', '0'];
const SHOP = 'Представник постачальника';
const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Kyiv' });
const d = (n, t) => `${new Date(Date.parse(today) - n * 864e5).toISOString().slice(0, 10)} ${t}`;
const ROWS = [HEAD,
  // відгук із відповіддю: вона і в тексті («Ответы»), і окремим рядком — має бути одна
  row('1', '1', 'comments', 'Олена', '5', d(3, '10:00:00'), `<p>Тихий &amp; гарний</p><b>Переваги:</b><p>Легкий</p><b>Недоліки:</b><p>Немає</p>\n-------\nОтветы:\n\nДякуємо!\n一 Менеджер Тест, ${d(2, '10:00:00')}, ID ответа: 11\n\n`),
  row('11', '1', 'comments', SHOP, '0', d(2, '10:00:00'), '<p>Дякуємо!</p>', { parent: 'Тихий & гарний' }),
  row('2', '2', 'questions', 'Роман', '0', d(1, '09:00:00'), '<p>Є шланг?</p>'),
  row('3', '3', 'comments', 'Денис', '2', d(1, '12:00:00'), '<p>Шумить <script>alert(1)</script></p>'),
  row('31', '3', 'comments', 'Експерт Rozetka', '0', d(0, '00:10:00'), '<p>Уточніть модель</p>'),
  row('99', '90', 'comments', SHOP, '0', d(1, '08:00:00'), '<p>Раді допомогти</p>', { parent: '<p>Давній відгук</p>' }),
];

assert.match(await err(() => req('POST', '/api/rzs/comments/import', { rows: [['Артикул', 'Ціна'], ['1', '2']] })), /400 Це не файл коментарів/);
const i1 = await req('POST', '/api/rzs/comments/import', { rows: ROWS });
assert.deepEqual([i1.threads, i1.added, i1.waiting, i1.skipped], [4, 4, 2, 0]);
let g = await req('GET', '/api/rzs/comments');
const by = (id) => g.rows.find((r) => r.id === id);
assert.deepEqual([by('1').state, by('1').text, by('1').pros, by('1').cons, by('1').mark], ['done', 'Тихий & гарний', 'Легкий', 'Немає', 5]);
assert.equal(by('1').msgs.filter((m) => m.who === 'shop').length, 1, 'відповідь не подвоюється');
assert.equal(by('1').msgs.find((m) => m.id === '11').name, 'Менеджер Тест', 'видно, хто відповів');
assert.deepEqual([by('2').kind, by('2').state], ['question', 'wait']);
assert.equal(by('3').state, 'wait', 'відповідь експерта Розетки — не наша відповідь');
assert.ok(!/<|script>/.test(by('3').text), 'розмітку прибрано');
assert.deepEqual([by('90').state, by('90').known, by('90').msgs[0].text], ['done', 0, 'Давній відгук']);
assert.deepEqual([g.stats.mark, g.stats.hours], [3.5, 24]);
assert.equal(g.rows[0].state, 'wait', 'без відповіді — зверху');
assert.equal((await req('GET', '/api/rzs/comments/count')).n, 2);
assert.ok((await req('GET', '/api/home')).items.some((x) => x.key === 'rz_comments' && x.count === 2), '«Потребує дій»');

// Чернетка ШІ: лише на запит менеджера; застаріла — 409; контакти — попередження.
assert.equal((await req('GET', '/api/rzs/comments/ai/queue')).items.length, 0);
await req('POST', '/api/rzs/comments/ask', { id: '2' });
const q = await req('GET', '/api/rzs/comments/ai/queue');
assert.deepEqual(q.items.map((x) => x.id), ['2']);
assert.match(await err(() => req('POST', '/api/rzs/comments/ai/draft', { id: '2', for: 'x', text: 'т' })), /409/);
await req('POST', '/api/rzs/comments/ai/draft', { id: '2', for: q.items[0].for, text: 'Шланг є. Дзвоніть 067 111 22 33', check: 'чи є шланг у комплекті.' });
g = await req('GET', '/api/rzs/comments');
assert.equal(by('2').ai_ask, '');
assert.match(by('2').ai_note.check, /комплекті.*контакти/);
assert.equal(by('2').state, 'wait', 'чернетка — ще не відповідь');
assert.match(await err(() => req('POST', '/api/rzs/comments/text', { id: '2', text: 'Дзвоніть 067 111 22 33', copied: true })), /400/);
for (const ok of ['Модель 634474731698, до 16 л', 'Дивіться https://bt.rozetka.com.ua/p1/']) await req('POST', '/api/rzs/comments/text', { id: '2', text: ok, copied: true });
await req('POST', '/api/rzs/comments/skip', { id: '3' });
assert.ok(writeBlocked('/api/rzs/comments/skip') && writeBlocked('/api/rzs/comments/text') && !writeBlocked('/api/rzs/comments/ai/draft'), 'ШІ лише пише чернетку');

// Наступний файл: на «2» відповіли; покупець «3» дописав — знову чекає; чернетки не губляться; повтор нічого не змінює.
const NEXT = [HEAD, ROWS[3], row('21', '2', 'questions', SHOP, '0', d(0, '00:20:00'), '<p>Так</p>'), ROWS[4], row('32', '3', 'comments', 'Денис', '0', d(0, '00:30:00'), '<p>То як?</p>')];
const i2 = await req('POST', '/api/rzs/comments/import', { rows: NEXT });
assert.deepEqual([i2.added, i2.answered, i2.waiting], [0, 1, 1]);
g = await req('GET', '/api/rzs/comments');
assert.deepEqual([by('2').state, by('3').state, by('3').msgs.length, by('1').state], ['done', 'wait', 3, 'done']);
assert.match(by('2').draft, /rozetka/);
const i3 = await req('POST', '/api/rzs/comments/import', { rows: ROWS });
assert.deepEqual([i3.added, i3.answered, i3.waiting], [0, 0, 1], 'старіший файл не скасовує новіших відповідей');

// Права: перегляд читає, але не змінює.
await req('POST', '/api/users', { login: 'viewer', password: 'pass1234', role: 'viewer' });
const l = await send('POST', '/api/auth/login', { login: 'viewer', password: 'pass1234' }, { 'Content-Type': 'application/json' });
const V = { 'Content-Type': 'application/json', Cookie: l.headers.get('set-cookie').split(';')[0] };
assert.equal((await send('GET', '/api/rzs/comments', undefined, V)).status, 200);
for (const p of ['import', 'text', 'skip', 'ask', 'ai/draft']) assert.equal((await send('POST', `/api/rzs/comments/${p}`, { id: '3' }, V)).status, 403, p);
console.log('OK — Рітейл: відгуки й питання Розетки');
