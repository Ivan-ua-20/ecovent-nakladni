// Підпис КЕП в окремому потоці браузера. Ключ і пароль існують лише тут, у пам'яті цього потоку, і зникають разом з ним
// (public/core/kep.js закриває потік після підпису або закриття вікна). На сервер звідси йдуть тільки запити до надавача
// (відбитки, номер сертифіката) і готовий підпис.
import { createKep } from '../vendor/kep.js';

let net = 0;
const waits = new Map();
let queue = [];
const send = (kind, urls, data) => new Promise((resolve) => { waits.set(++net, resolve); postMessage({ net, kind, urls, data }); });
// Пошук сертифіката йде до багатьох надавачів одразу — по 12 адрес одним зверненням до порталу.
const flush = () => {
  const all = queue;
  queue = [];
  while (all.length) {
    const part = all.splice(0, 12);
    send('cmp', part.map((x) => x.url), part[0].data).then((res) => part.forEach((x, i) => x.resolve(res?.[i] || null)));
  }
};
const post = (kind, url, data) => {
  if (kind !== 'cmp') return send(kind, [url], data).then((r) => r?.[0] || null);
  return new Promise((resolve) => { if (!queue.length) setTimeout(flush, 0); queue.push({ url, data, resolve }); });
};

let kep;
const ready = () => (kep ||= fetch('/vendor/kep-cas.p7b').then(async (r) => {
  if (!r.ok) throw new Error('Не вдалося завантажити перелік надавачів КЕП. Оновіть сторінку.');
  return createKep({ cas: await r.arrayBuffer(), post });
}));
let opened = null;
const OPS = {
  open: async (k, a) => { opened = null; opened = await k.openKey(a); return opened.list; },
  sign: async (k, a) => { if (!opened) throw new Error('Спершу відкрийте ключ.'); return opened.sign(a.i, a.data); },
  verify: (k, a) => k.verify(a),
  pack: (k, a) => k.pack(a),
};
onmessage = async ({ data: m }) => {
  if (m.net) { waits.get(m.net)?.(m.res); waits.delete(m.net); return; }
  try { postMessage({ id: m.id, res: await OPS[m.op](await ready(), m.args) }); }
  catch (e) { postMessage({ id: m.id, err: e?.message || 'Не вдалося виконати дію.', code: e?.code || '' }); }
};
