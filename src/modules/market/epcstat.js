// «Реклама Епіцентру» — статистика за період (без бази: рахує з уже прочитаних файлів і рядків замовлень).
// Цифри у файлі Epicentr Ads накопичені від старту кампанії, тож реклама за період = значення на кінець періоду мінус значення
// на день перед його початком. Точно — коли на обидві дати є файл (або реклама ще не почалась). Інакше суму між двома сусідніми
// файлами розподіляємо рівномірно по днях і позначаємо approx. Після останнього файлу даних немає — беремо останні й теж approx.
import { fail } from '../../core/common.js';

const D = 86400e3;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const ms = (d) => Date.parse(`${d}T00:00:00Z`);
const isDay = (d) => DAY_RE.test(String(d || '')) && Number.isFinite(ms(d)) && new Date(ms(d)).toISOString().slice(0, 10) === d;
export const addDay = (d, k) => new Date(ms(d) + k * D).toISOString().slice(0, 10);
const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
const pc = (a, b) => (b > 0 ? r2((a / b) * 100) : null);
const F = ['views', 'clicks', 'spend', 'ad_sum'];
const MAX_DAYS = 1500;

// Період: p = files (від попереднього файлу) | 7 | 14 | 30 | m (цей місяць) | pm (минулий) | all (весь час реклами) або from + to.
export function periodOf({ p, from, to }, camps, today) {
  let r;
  if (from || to) {
    if (!isDay(from) || !isDay(to)) throw fail(400, 'Вкажіть обидві дати періоду.');
    r = { p: '', from, to };
  } else {
    const kind = p || 'files';
    const start = camps.map((k) => k.start || k.files[0].to).sort()[0];
    if (['7', '14', '30'].includes(kind)) r = { p: kind, from: addDay(today, 1 - Number(kind)), to: today };
    else if (kind === 'm') r = { p: kind, from: `${today.slice(0, 8)}01`, to: today };
    else if (kind === 'pm') { const e = addDay(`${today.slice(0, 8)}01`, -1); r = { p: kind, from: `${e.slice(0, 8)}01`, to: e }; }
    else if (kind === 'all' || kind === 'files') {
      const n = new Map();
      for (const k of camps) for (const f of k.files) n.set(f.to, (n.get(f.to) || 0) + 1);
      const days = [...n.keys()].sort().reverse();
      // попередній файл — остання дата, на яку він є хоча б у половини кампаній; якщо такої немає — остання з файлів
      const prev = kind === 'files' ? days.slice(1).find((d) => n.get(d) * 2 >= camps.length) || days[1] : '';
      r = { p: kind, from: prev ? addDay(prev, 1) : start, to: days[0] };
    } else throw fail(400, 'Невідомий період.');
  }
  if (r.to > today) throw fail(400, 'Кінець періоду не може бути в майбутньому.');
  if (r.from > r.to) throw fail(400, 'Початок періоду пізніший за кінець.');
  if ((ms(r.to) - ms(r.from)) / D > MAX_DAYS) throw fail(400, 'Період завеликий — оберіть до 4 років.');
  return r;
}

// Де лежить день серед файлів кампанії: між a і b (частка k); a = null — нуль (день перед стартом реклами).
function place(k, day) {
  const fs = k.files;
  if (k.start && day < k.start) return { a: null, b: null, k: 0, exact: true };
  let a = null;
  for (const f of fs) {
    if (f.to === day) return { a: f, b: f, k: 0, exact: true };
    if (f.to > day) {
      if (!a && !k.start) return { a: f, b: f, k: 0, exact: false }; // старт невідомий — рахуємо від першого файлу
      const t0 = ms(a ? a.to : addDay(k.start, -1));
      return { a, b: f, k: (ms(day) - t0) / (ms(f.to) - t0), exact: false };
    }
    a = f;
  }
  return { a, b: a, k: 0, exact: false };
}
const mix = (x, y, k) => x + (y - x) * k;
const totalAt = (pl, f) => mix(Number(pl.a?.total[f]) || 0, Number(pl.b?.total[f]) || 0, pl.k);

const newSale = () => ({ ids: new Set(), qty: 0, sum: 0 });
const addSale = (s, l) => { s.ids.add(l.order); s.qty += l.qty; s.sum += l.sum; };
const outSale = (s) => ({ orders: s.ids.size, qty: s.qty, sum: r2(s.sum) });

export function adsStat({ camps, from, to, today, nameKey }) {
  const before = addDay(from, -1);
  const len = (ms(to) - ms(from)) / D + 1;
  const prevFrom = addDay(from, -len);
  const minStart = camps.map((k) => k.start).filter(Boolean).sort()[0] || '';
  const cs = camps.map((k) => ({ ...k, p0: place(k, before), p1: place(k, to), last: k.files[k.files.length - 1] }));
  const need = [...new Set(cs.flatMap((k) => [k.p0.a, k.p0.b, k.p1.a, k.p1.b, k.last]).filter(Boolean).map((f) => f.id))];
  const linesFrom = [from, minStart && prevFrom >= minStart ? prevFrom : '', minStart, addDay(today, -6)].filter(Boolean).sort()[0];
  const W = { period: [from, to], prev: [prevFrom, before], td: [today, today], yd: [addDay(today, -1), addDay(today, -1)], d7: [addDay(today, -6), today], life: ['', today] };
  const sales = () => Object.fromEntries(Object.keys(W).map((w) => [w, newSale()]));
  const put = (s, l) => { for (const w of Object.keys(W)) if (l.day >= W[w][0] && l.day <= W[w][1]) addSale(s[w], l); };

  // ad — реклама за період, life — за весь час (останній файл), s — продажі.
  const metrics = (ad, life, s, approx) => {
    const m = { spend: r2(ad.spend), views: Math.round(ad.views), clicks: Math.round(ad.clicks), ad_sum: r2(ad.ad_sum), ad_orders: Math.round(ad.ad_orders), approx, ...outSale(s.period) };
    m.ctr = pc(m.clicks, m.views);
    m.cpc = m.clicks > 0 ? r2(m.spend / m.clicks) : null;
    m.cpo = m.ad_orders > 0 ? r2(m.spend / m.ad_orders) : null;
    m.drr = pc(m.spend, m.ad_sum); // від продажів з реклами
    m.share = pc(m.spend, m.sum); // від усіх продажів товару
    m.ad_share = m.ad_sum <= m.sum ? pc(m.ad_sum, m.sum) : null; // понад 100 % — Епіцентр зарахував рекламі й скасовані
    m.td = outSale(s.td); m.yd = outSale(s.yd); m.d7 = outSale(s.d7);
    const l = outSale(s.life);
    m.life = { spend: r2(life.spend), ad_sum: r2(life.ad_sum), ad_orders: Math.round(life.ad_orders), views: Math.round(life.views), clicks: Math.round(life.clicks), orders: l.orders, sum: l.sum, drr: pc(life.spend, life.ad_sum), share: pc(life.spend, l.sum) };
    m.life.ctr = pc(m.life.clicks, m.life.views);
    m.life.cpc = m.life.clicks > 0 ? r2(m.life.spend / m.life.clicks) : null;
    m.life.cpo = m.life.ad_orders > 0 ? r2(m.life.spend / m.life.ad_orders) : null;
    return m;
  };
  const zero = () => ({ views: 0, clicks: 0, spend: 0, ad_sum: 0, ad_orders: 0 });
  const plus = (a, b) => { for (const f of Object.keys(a)) a[f] += b[f]; };

  function run(itemsById, lines) {
    const keyOf = (x) => x.code || `n:${nameKey(x.name)}`;
    const maps = new Map();
    for (const [id, items] of itemsById) {
      const m = new Map();
      for (const x of items) {
        const o = m.get(keyOf(x));
        if (o) for (const f of F) o[f] += Number(x[f]) || 0; else m.set(keyOf(x), { ...x });
      }
      maps.set(id, m);
    }
    // Значення товару на день: немає в пізнішому файлі (прибрали з кампанії) — лишається попереднє.
    const itemAt = (pl, key, f, miss) => {
      if (!pl.a && !pl.b) return 0;
      const av = pl.a ? maps.get(pl.a.id)?.get(key)?.[f] ?? miss : 0;
      return mix(av, maps.get(pl.b.id)?.get(key)?.[f] ?? av, pl.k);
    };
    const total = { ad: zero(), life: zero(), s: sales() };
    const shop = newSale();
    const byKey = new Map(); // товар → де рекламується
    const list = cs.map((k) => {
      const seen = new Map();
      for (const f of [k.last, k.p1.b, k.p1.a, k.p0.b, k.p0.a]) if (f) for (const [key, x] of maps.get(f.id) || []) if (!seen.has(key)) seen.set(key, x);
      const node = { k, s: sales(), ad: zero(), life: zero(), items: [] };
      for (const [key, x] of seen) {
        const ad = zero();
        for (const f of F) { const v0 = itemAt(k.p0, key, f, 0); ad[f] = itemAt(k.p1, key, f, v0) - v0; }
        const l = maps.get(k.last.id)?.get(key) || x;
        const n = (sum) => (sum > 0 && x.price > 0 ? Math.round(sum / x.price) || (sum >= x.price / 4 ? 1 : 0) : 0); // по товарах Епіцентр дає лише суму
        ad.ad_orders = n(ad.ad_sum);
        const it = { x, key, ad, life: { views: Number(l.views) || 0, clicks: Number(l.clicks) || 0, spend: l.spend, ad_sum: l.ad_sum, ad_orders: n(l.ad_sum) }, s: sales() };
        node.items.push(it);
        node.ad.spend += ad.spend;
        node.life.spend += l.spend;
        if (!byKey.has(key)) byKey.set(key, []);
        byKey.get(key).push({ node, it });
      }
      for (const f of ['views', 'clicks', 'ad_sum']) node.ad[f] = totalAt(k.p1, f) - totalAt(k.p0, f);
      node.ad.ad_orders = totalAt(k.p1, 'orders') - totalAt(k.p0, 'orders');
      for (const f of ['views', 'clicks']) node.life[f] = Number(k.last.total[f]) || 0;
      node.life.ad_sum = Number(k.last.total.ad_sum) || 0;
      node.life.ad_orders = Number(k.last.total.orders) || 0;
      plus(total.ad, node.ad);
      plus(total.life, node.life);
      return node;
    });
    const day = new Map();
    for (const l of lines) {
      if (l.day >= from && l.day <= to) addSale(shop, l);
      const at = (byKey.get(l.code) || byKey.get(`n:${nameKey(l.name)}`) || []).filter(({ node }) => node.k.start && l.day >= node.k.start);
      if (!at.length) continue;
      for (const { node, it } of at) { put(it.s, l); put(node.s, l); }
      put(total.s, l); // товар у двох кампаніях у підсумку — один раз
      if (l.day >= from && l.day <= to) { if (!day.has(l.day)) day.set(l.day, newSale()); addSale(day.get(l.day), l); }
    }
    // По днях: продажі й витрати; known — чи точні накопичені витрати на кінець дня.
    const days = [];
    const cum = (d) => cs.map((k) => place(k, d));
    const sum = (pls) => pls.reduce((s, pl) => s + totalAt(pl, 'spend'), 0);
    const known0 = cum(before).every((x) => x.exact);
    let was = sum(cum(before));
    for (let d = from; d <= to; d = addDay(d, 1)) {
      const pls = cum(d);
      const v = sum(pls);
      const s = day.get(d);
      days.push({ d, sum: r2(s?.sum), orders: s?.ids.size || 0, spend: r2(v - was), known: pls.every((x) => x.exact) });
      was = v;
    }
    const approxOf = (k) => !k.p0.exact || !k.p1.exact;
    const prev = outSale(total.s.prev);
    const t = metrics(total.ad, total.life, total.s, cs.some(approxOf));
    const shopOut = outSale(shop);
    return {
      total: { ...t, per_day: r2(t.spend / len), shop: { orders: shopOut.orders, sum: shopOut.sum, share: pc(t.spend, shopOut.sum) }, prev: minStart && prevFrom >= minStart ? { from: prevFrom, to: before, orders: prev.orders, sum: prev.sum } : null },
      known0, days,
      campaigns: list.map(({ k, s, ad, life, items }) => ({
        id: k.id, title: k.title, start: k.start, need_start: !k.start, last_to: k.last.to, no_from: !k.p0.exact, no_to: !k.p1.exact,
        files: k.files.map((f) => ({ id: f.id, to: f.to, at: f.at, by: f.by })).reverse(),
        ...metrics(ad, life, s, approxOf(k)),
        items: items.map(({ x, ad: a, life: l, s: q }) => ({ code: x.code, name: x.name, price: x.price, url: x.url, photo: x.photo, ...metrics(a, l, q, approxOf(k)) })),
      })),
    };
  }
  return { need, linesFrom, run };
}
