// Рітейл → Аналітика: замовлення Розетки (кабінет постачальника) за період — показники, графік по днях,
// розбивка за брендами, категоріями, товарами, статусами й кабінетами; порівняння з попереднім таким самим періодом.
// Сервер віддає замовлення з рядками товарів і довідник товарів, а рахує все браузер — фільтри працюють без перезавантаження.
// Суми — за ціною закупівлі для Розетки і за РРЦ з довідника «Розетка: товари й ціни».
import { esc } from '../invoice.js';
import { $, $$, main, api, toast } from '../core/ui.js';
import { downloadXlsx } from '../core/xlsx.js';
import { fpLayout, wireFp, fpGroup, fpBtn } from './b2b-shared.js';

const nf0 = new Intl.NumberFormat('uk-UA', { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat('uk-UA', { maximumFractionDigits: 1 });
const uah = (v) => `${nf0.format(Math.round(v || 0))} ₴`;
const kday = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Kyiv' });
const shift = (d, n) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const fmtD = (d) => d.slice(5).split('-').reverse().join('.');
const fmtDate = (d) => d.split('-').reverse().join('.');
const PERIODS = [
  ['7', 'Останні 7 днів', () => [shift(kday(), -6), kday()]],
  ['month', 'Цей місяць', () => [`${kday().slice(0, 8)}01`, kday()]],
  ['lastmonth', 'Минулий місяць', () => { const e = shift(`${kday().slice(0, 8)}01`, -1); return [`${e.slice(0, 8)}01`, e]; }],
  ['30', 'Останні 30 днів', () => [shift(kday(), -29), kday()]],
  ['90', 'Останні 90 днів', () => [shift(kday(), -89), kday()]],
];
const RZS_STATUS = { new: 'Нове', updated: 'Оновлене', confirmed: 'Підтверджене', shipping: 'Відправляється', problem: 'Проблема', closed: 'Закрите',
  delivery_refused: 'Відмова від отримання', shipped_from_rozetka: 'Відправлено з Розетки', deleted: 'Видалене' };
const KIND = { ok: ['Виконано', '#157f3b'], work: ['У роботі', '#0f766e'], refused: ['Відмова / повернення', '#b42318'], cancel: ['Скасовано', '#9aa5a1'] };
const NO_BRAND = 'Без бренду';
const NO_CAT = 'Без категорії';
const DIMS = { brand: 'бренд', cat: 'категорія', code: 'товар', acc: 'кабінет' };

const af = { per: 'month', from: '', to: '', acc: '', brand: '', cat: '', code: '', sort: {} };
let data = null;

function delta(cur, prev, { lowerBetter = false, points = false } = {}) {
  if (!prev && !points) return cur ? '<span class="small muted">нове</span>' : '';
  const p = points ? cur - prev : ((cur - prev) / Math.abs(prev)) * 100;
  const good = lowerBetter ? p < -0.05 : p > 0.05;
  const bad = lowerBetter ? p > 0.05 : p < -0.05;
  const color = good ? 'var(--ok, #157f3b)' : bad ? 'var(--bad, #b42318)' : 'var(--muted)';
  return `<span class="small nowrap" style="color:${color};font-weight:600">${p > 0 ? '▲' : p < 0 ? '▼' : '•'} ${nf1.format(Math.abs(p))}${points ? ' п.' : '%'}</span>`;
}
const kpi = (label, value, sub = '') => `<div class="kpi"><div class="kpi-l">${label}</div><div class="kpi-v">${value}</div><div class="kpi-s">${sub}</div></div>`;

// Рядки товарів замовлення з брендом, категорією і сумами; фільтр бренд / категорія / товар — по рядках, кабінет — по замовленню.
function linesOf(o) {
  return o.p.map(([code, qty]) => {
    const p = data.products[code] || { name: code, brand: '', cat: '', purchase: 0, rrp: 0, stock: null };
    return { code, qty, name: p.name, brand: p.brand || NO_BRAND, cat: p.cat || NO_CAT, purchase: qty * p.purchase, rrp: qty * p.rrp, noPrice: !(p.purchase > 0) };
  });
}
const lineOk = (l, skip = '') => (skip === 'brand' || !af.brand || l.brand === af.brand) && (skip === 'cat' || !af.cat || l.cat === af.cat) && (skip === 'code' || !af.code || l.code === af.code);
// Замовлення періоду, що підходять під фільтри (skip — який фільтр не застосовувати: для списку варіантів у самому фільтрі).
function pick(from, to, skip = '') {
  const out = [];
  for (const o of data.orders) {
    if (o.d < from || o.d > to) continue;
    if (skip !== 'acc' && af.acc && String(o.a) !== af.acc) continue;
    const lines = linesOf(o).filter((l) => lineOk(l, skip));
    if (!lines.length && (af.brand || af.cat || af.code) && skip !== 'all') continue;
    out.push({ ...o, lines });
  }
  return out;
}
function totals(list) {
  const t = { orders: 0, units: 0, purchase: 0, rrp: 0, ok: 0, work: 0, refused: 0, cancel: 0, noPrice: 0 };
  for (const o of list) {
    t[o.k]++;
    if (o.k === 'cancel') continue;
    t.orders++;
    for (const l of o.lines) { t.units += l.qty; t.purchase += l.purchase; t.rrp += l.rrp; if (l.noPrice) t.noPrice += l.qty; }
  }
  t.avg = t.orders ? t.rrp / t.orders : 0;
  t.okPct = t.orders ? (t.ok / t.orders) * 100 : 0;
  t.refPct = t.orders ? (t.refused / t.orders) * 100 : 0;
  return t;
}
// Розбивка за ознакою рядка товару: замовлень, штук, сум, відмов; prev — сума закупівлі за попередній період.
function group(list, prevList, keyOf, nameOf = (l) => keyOf(l)) {
  const m = new Map();
  const add = (o, l, prev) => {
    const k = keyOf(l, o);
    if (!m.has(k)) m.set(k, { key: k, name: nameOf(l, o), orders: new Set(), units: 0, purchase: 0, rrp: 0, refused: 0, prev: 0, code: l.code });
    const g = m.get(k);
    if (prev) { g.prev += l.purchase; return; }
    g.orders.add(o.id); g.units += l.qty; g.purchase += l.purchase; g.rrp += l.rrp;
    if (o.k === 'refused') g.refused += l.qty;
  };
  for (const o of list) if (o.k !== 'cancel') o.lines.forEach((l) => add(o, l, false));
  for (const o of prevList) if (o.k !== 'cancel') o.lines.forEach((l) => add(o, l, true));
  return [...m.values()].filter((g) => g.units).map((g) => ({ ...g, orders: g.orders.size }));
}
function sortRows(id, rows) {
  const s = af.sort[id] || { k: 'purchase', dir: -1 };
  return rows.sort((a, b) => (typeof a[s.k] === 'string' ? a[s.k].localeCompare(b[s.k], 'uk') : (a[s.k] ?? -1) - (b[s.k] ?? -1)) * s.dir || b.units - a.units);
}
function table(id, title, rows, dim, { stock = false, note = '' } = {}) {
  if (!rows.length) return `<div class="card"><h3 style="margin:0 0 6px">${title}</h3><div class="muted small">Немає продажів за цими фільтрами.</div></div>`;
  const total = rows.reduce((s, r) => s + r.purchase, 0) || 1;
  const s = af.sort[id] || { k: 'purchase', dir: -1 };
  const th = (k, label, r = true) => `<th class="${r ? 'r' : ''}" style="cursor:pointer;white-space:nowrap" data-sort="${id}:${k}" title="Сортувати">${label}${s.k === k ? (s.dir < 0 ? ' ▾' : ' ▴') : ''}</th>`;
  return `<div class="card"><h3 style="margin:0 0 6px">${title}</h3>${note}<div class="table-wrap"><table class="list"><thead><tr>
    ${th('name', 'Назва', false)}${th('orders', 'Замовл.')}${th('units', 'Шт.')}${th('purchase', 'Закупівля')}${th('rrp', 'За РРЦ')}<th>Частка</th>${th('refused', 'Відмови, шт.')}${stock ? th('stock', 'Залишок') : ''}<th class="r">До мин. періоду</th></tr></thead><tbody>
    ${sortRows(id, rows).map((r) => {
      const on = af[dim] && af[dim] === String(r.key);
      return `<tr data-dim="${dim}" data-key="${esc(r.key)}" style="cursor:pointer${on ? ';background:var(--accent-soft)' : ''}" title="${on ? 'Зняти фільтр' : `Фільтр: ${DIMS[dim]}`}">
      <td>${esc(r.name)}${r.sub ? `<div class="small muted">${esc(r.sub)}</div>` : ''}</td><td class="r">${nf0.format(r.orders)}</td><td class="r">${nf0.format(r.units)}</td>
      <td class="r nowrap">${uah(r.purchase)}</td><td class="r nowrap">${uah(r.rrp)}</td>
      <td style="min-width:90px"><div style="display:flex;align-items:center;gap:6px"><div style="flex:1;background:#eef0ef;border-radius:3px;height:6px"><div style="width:${Math.max(1, (r.purchase / total) * 100).toFixed(1)}%;background:var(--accent);height:6px;border-radius:3px"></div></div><span class="small muted">${nf0.format((r.purchase / total) * 100)}%</span></div></td>
      <td class="r ${r.refused ? '' : 'muted'}" style="${r.refused ? 'color:var(--bad, #b42318)' : ''}">${nf0.format(r.refused)}</td>
      ${stock ? `<td class="r ${r.stock === 0 ? '' : 'muted'}" style="${r.stock === 0 ? 'color:var(--bad, #b42318)' : ''}">${r.stock ?? '—'}</td>` : ''}
      <td class="r">${delta(r.purchase, r.prev)}</td></tr>`;
    }).join('')}</tbody></table></div></div>`;
}
// Стовпчики по днях: висота — кількість замовлень, колір — підсумок (виконано, у роботі, відмова, скасовано).
function chart(list, from, to) {
  const days = [];
  for (let d = from; d <= to && days.length < 400; d = shift(d, 1)) days.push(d);
  const by = new Map(days.map((d) => [d, { ok: 0, work: 0, refused: 0, cancel: 0, sum: 0 }]));
  for (const o of list) { const x = by.get(o.d); if (!x) continue; x[o.k]++; if (o.k !== 'cancel') x.sum += o.lines.reduce((s, l) => s + l.purchase, 0); }
  const W = 900; const H = 170; const L = 28; const B = 20;
  const max = Math.max(1, ...[...by.values()].map((x) => x.ok + x.work + x.refused + x.cancel));
  const bw = (W - L) / days.length;
  const y = (v) => ((H - B) * v) / max;
  const step = Math.max(1, Math.ceil(days.length / 12));
  const bars = days.map((d, i) => {
    const x = by.get(d);
    let top = H - B;
    const segs = ['ok', 'work', 'refused', 'cancel'].map((k) => {
      if (!x[k]) return '';
      const h = y(x[k]); top -= h;
      return `<rect x="${(L + i * bw + bw * 0.15).toFixed(1)}" y="${top.toFixed(1)}" width="${Math.max(1, bw * 0.7).toFixed(1)}" height="${h.toFixed(1)}" fill="${KIND[k][1]}"></rect>`;
    }).join('');
    const n = x.ok + x.work + x.refused + x.cancel;
    return `<g><title>${fmtDate(d)}: ${n} замовл. · закупівля ${uah(x.sum)}${n ? ` (${['ok', 'work', 'refused', 'cancel'].filter((k) => x[k]).map((k) => `${KIND[k][0].toLowerCase()} ${x[k]}`).join(', ')})` : ''}</title>
      <rect x="${(L + i * bw).toFixed(1)}" y="0" width="${bw.toFixed(1)}" height="${H - B}" fill="transparent"></rect>${segs}
      ${i % step === 0 || i === days.length - 1 ? `<text x="${(L + i * bw + bw / 2).toFixed(1)}" y="${H - 5}" font-size="11" text-anchor="middle" fill="var(--muted)">${fmtD(d)}</text>` : ''}</g>`;
  }).join('');
  const grid = [0, 0.5, 1].map((f) => { const v = Math.round(max * f); const yy = (H - B - y(v)).toFixed(1); return `<line x1="${L}" x2="${W}" y1="${yy}" y2="${yy}" stroke="#eef0ef"></line><text x="${L - 4}" y="${Number(yy) + 4}" font-size="11" text-anchor="end" fill="var(--muted)">${v}</text>`; }).join('');
  return `<div class="card"><div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;align-items:baseline"><h3 style="margin:0">Замовлення по днях</h3>
    <div class="small">${Object.values(KIND).map(([n, c]) => `<span class="nowrap" style="margin-left:10px"><span style="display:inline-block;width:10px;height:10px;border-radius:2px;background:${c};vertical-align:-1px"></span> ${n}</span>`).join('')}</div></div>
    <svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block;margin-top:6px" role="img" aria-label="Замовлення по днях">${grid}${bars}</svg></div>`;
}

export function createRetailAnalyticsPages() {
  async function load() {
    const per = PERIODS.find((p) => p[0] === af.per);
    if (per) [af.from, af.to] = per[2]();
    data = await api('GET', `/api/rzs/analytics?from=${af.from}&to=${af.to}`);
    af.from = data.from; af.to = data.to;
  }
  async function viewAnalytics() {
    main.innerHTML = '<div class="card muted">Завантаження аналітики…</div>';
    await load();
    render();
  }
  function render() {
    const cur = pick(data.from, data.to);
    const prev = pick(data.prevFrom, data.prevTo);
    const t = totals(cur);
    const p = totals(prev);
    const accName = (id) => data.accounts.find((a) => a.id === id)?.name || `Кабінет ${id}`;
    // Варіанти для фільтрів — з продажів періоду (без урахування самого фільтра), щоб було видно, що є.
    const opts = (dim, keyOf) => [...new Set(pick(data.from, data.to, dim).filter((o) => o.k !== 'cancel').flatMap((o) => o.lines.map(keyOf)))].sort((a, b) => a.localeCompare(b, 'uk'));
    const brands = opts('brand', (l) => l.brand);
    const cats = opts('cat', (l) => l.cat);
    const prodList = [...new Map(pick(data.from, data.to, 'code').flatMap((o) => o.lines.map((l) => [l.code, l.name]))).entries()].sort((a, b) => a[1].localeCompare(b[1], 'uk'));
    const sel = (id, label, cur, list) => `<select id="${id}" aria-label="${label}"><option value="">Усі</option>${list.map(([v, n]) => `<option value="${esc(v)}" ${String(cur) === String(v) ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>`;
    const brandRows = group(cur, prev, (l) => l.brand);
    const catRows = group(cur, prev, (l) => l.cat);
    const prodRows = group(cur, prev, (l) => l.code, (l) => l.name).map((r) => ({ ...r, sub: r.key, stock: data.products[r.key]?.stock ?? null }));
    const accRows = group(cur, prev, (l, o) => String(o.a), (l, o) => accName(o.a));
    const stCount = {};
    cur.forEach((o) => { stCount[o.st] = (stCount[o.st] || 0) + 1; });
    const unmapped = prodRows.filter((r) => !data.products[r.key]).length;
    const active = ['acc', 'brand', 'cat', 'code'].filter((k) => af[k]);
    const chips = active.map((k) => `<button type="button" class="btn sm" data-clear="${k}" title="Зняти фільтр">${DIMS[k]}: ${esc(k === 'acc' ? accName(Number(af.acc)) : k === 'code' ? data.products[af.code]?.name || af.code : af[k])} ✕</button>`).join(' ');
    const periodName = PERIODS.find((x) => x[0] === af.per)?.[1] || 'Свій період';
    main.innerHTML = `
      <div class="head-row"><h2>Рітейл — аналітика Розетки</h2><div class="btn-row"><button class="btn" id="raXlsx">Excel</button></div></div>
      ${fpLayout(`${fpGroup('Період', `${PERIODS.map(([k, n]) => fpBtn(`<span>${n}</span>`, af.per === k, `data-per="${k}"`)).join('')}
          <div class="an7-dates ${af.per === 'custom' ? 'on' : ''}"><span class="small muted">Свій період</span><input id="raFrom" type="date" value="${esc(af.from)}" aria-label="З дати"><input id="raTo" type="date" value="${esc(af.to)}" aria-label="По дату"></div>`)}
        ${data.accounts.length > 1 ? fpGroup('Кабінет', sel('raAcc', 'Кабінет', af.acc, data.accounts.map((a) => [a.id, a.name]))) : ''}
        ${fpGroup('Бренд', sel('raBrand', 'Бренд', af.brand, brands.map((b) => [b, b])))}
        ${fpGroup('Категорія', sel('raCat', 'Категорія', af.cat, cats.map((b) => [b, b])))}
        ${fpGroup('Товар', sel('raCode', 'Товар', af.code, prodList))}
        ${active.length ? '<button type="button" class="btn sm" id="raReset">Скинути фільтри</button>' : ''}`,
      `<div class="small muted">${fmtDate(data.from)} – ${fmtDate(data.to)} · порівняння з ${fmtDate(data.prevFrom)} – ${fmtDate(data.prevTo)}${chips ? ` · ${chips}` : ''}</div>
      <div class="kpis">
        ${kpi('Замовлень', nf0.format(t.orders), `${delta(t.orders, p.orders)} <span class="muted">було ${nf0.format(p.orders)}</span>`)}
        ${kpi('Продано, шт.', nf0.format(t.units), `${delta(t.units, p.units)} <span class="muted">було ${nf0.format(p.units)}</span>`)}
        ${kpi('Сума закупівлі', uah(t.purchase), `${delta(t.purchase, p.purchase)} <span class="muted">що платить Розетка</span>`)}
        ${kpi('Сума за РРЦ', uah(t.rrp), `<span class="muted">середній чек ${uah(t.avg)}</span> ${delta(t.avg, p.avg)}`)}
        ${kpi('Виконано', `${nf0.format(t.okPct)}%`, `<span class="muted">${nf0.format(t.ok)} закритих · у роботі ${nf0.format(t.work)}</span>`)}
        ${kpi('Відмови / скасовані', `${nf0.format(t.refused)} · ${nf0.format(t.cancel)}`, `<span class="muted">відмов ${nf1.format(t.refPct)}%</span> ${delta(t.refPct, p.refPct, { lowerBetter: true, points: true })}`)}
      </div>
      ${t.noPrice || unmapped ? `<div class="alert info small">${t.noPrice ? `Для ${nf0.format(t.noPrice)} шт. немає ціни закупівлі в довіднику — їх суми рахуються як 0. ` : ''}${unmapped ? `${unmapped} товар(ів) немає в довіднику «Розетка: товари й ціни» — вони в рядку «${NO_BRAND}» / «${NO_CAT}». ` : ''}<a href="#/rzproducts">Відкрити товари й ціни</a></div>` : ''}
      ${chart(cur, data.from, data.to)}
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(420px,1fr));gap:12px">
        ${table('brand', 'Бренди', brandRows, 'brand')}
        ${table('cat', 'Категорії', catRows, 'cat', { note: catRows.some((r) => r.key === NO_CAT) ? '<div class="small muted" style="margin-bottom:6px">Категорія — з довідника товарів LP-CRM (Аналітика → Налаштування → Товари).</div>' : '' })}
      </div>
      ${table('code', 'Товари', prodRows, 'code', { stock: true })}
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:12px">
        <div class="card"><h3 style="margin:0 0 6px">Статуси Розетки</h3>${Object.keys(stCount).length ? `<table class="list"><tbody>${Object.entries(stCount).sort((a, b) => b[1] - a[1]).map(([k, n]) => `<tr><td>${esc(RZS_STATUS[k] || k)}</td><td class="r">${nf0.format(n)}</td></tr>`).join('')}</tbody></table>` : '<div class="small muted">Немає замовлень.</div>'}</div>
        ${table('acc', 'Кабінети', accRows, 'acc')}
      </div>`, { summary: [periodName, ...active.map((k) => DIMS[k])].join(' · ') })}`;
    wireFp();
    $$('[data-per]').forEach((b) => (b.onclick = async () => { af.per = b.dataset.per; await viewAnalytics(); }));
    const onDate = async () => { const f = $('#raFrom').value; const to = $('#raTo').value; if (!f || !to) return; af.per = 'custom'; af.from = f; af.to = to; await viewAnalytics(); };
    $('#raFrom').onchange = onDate; $('#raTo').onchange = onDate;
    [['raAcc', 'acc'], ['raBrand', 'brand'], ['raCat', 'cat'], ['raCode', 'code']].forEach(([id, k]) => { const el = $(`#${id}`); if (el) el.onchange = () => { af[k] = el.value; render(); }; });
    $('#raReset')?.addEventListener('click', () => { af.acc = af.brand = af.cat = af.code = ''; render(); });
    $$('[data-clear]').forEach((b) => (b.onclick = () => { af[b.dataset.clear] = ''; render(); }));
    $$('tr[data-dim]').forEach((tr) => (tr.onclick = () => { const k = tr.dataset.dim; af[k] = af[k] === tr.dataset.key ? '' : tr.dataset.key; render(); }));
    $$('[data-sort]').forEach((th) => (th.onclick = () => {
      const [id, k] = th.dataset.sort.split(':');
      const s = af.sort[id];
      af.sort[id] = { k, dir: s?.k === k ? -s.dir : k === 'name' ? 1 : -1 };
      render();
    }));
    $('#raXlsx').onclick = () => {
      const cols = [{ title: 'Назва', width: 44 }, { title: 'Замовлень', width: 11 }, { title: 'Шт', width: 8 }, { title: 'Закупівля', width: 15, fmt: 'money' }, { title: 'За РРЦ', width: 15, fmt: 'money' }, { title: 'Відмови, шт', width: 12 }, { title: 'Закупівля мин. період', width: 18, fmt: 'money' }];
      const rows = (list) => sortRows('x', [...list]).map((r) => [r.name, r.orders, r.units, r.purchase, r.rrp, r.refused, r.prev]);
      const curF = pick(data.from, data.to);
      downloadXlsx(`Рітейл аналітика ${data.from}_${data.to}.xlsx`, [
        { name: 'Підсумок', cols: [{ title: 'Показник', width: 30 }, { title: 'Значення', width: 16 }, { title: 'Попередній період', width: 18 }], rows: [
          ['Період', `${data.from} – ${data.to}`, `${data.prevFrom} – ${data.prevTo}`],
          ['Фільтри', active.map((k) => `${DIMS[k]}: ${k === 'acc' ? accName(Number(af.acc)) : k === 'code' ? data.products[af.code]?.name || af.code : af[k]}`).join('; ') || 'усі', ''],
          ['Замовлень', t.orders, p.orders], ['Продано, шт', t.units, p.units], ['Сума закупівлі, грн', Math.round(t.purchase), Math.round(p.purchase)],
          ['Сума за РРЦ, грн', Math.round(t.rrp), Math.round(p.rrp)], ['Середній чек (РРЦ), грн', Math.round(t.avg), Math.round(p.avg)],
          ['Виконано', t.ok, p.ok], ['У роботі', t.work, p.work], ['Відмови / повернення', t.refused, p.refused], ['Скасовано', t.cancel, p.cancel],
        ] },
        { name: 'Бренди', cols, rows: rows(brandRows) },
        { name: 'Категорії', cols, rows: rows(catRows) },
        { name: 'Товари', cols: [{ title: 'Артикул', width: 16 }, ...cols, { title: 'Залишок', width: 10 }], rows: sortRows('x', [...prodRows]).map((r) => [r.key, r.name, r.orders, r.units, r.purchase, r.rrp, r.refused, r.prev, r.stock ?? '']) },
        { name: 'Замовлення', cols: [{ title: 'Дата', width: 12 }, { title: '№ Розетки', width: 14 }, { title: 'Кабінет', width: 20 }, { title: 'Статус', width: 22 }, { title: 'Підсумок', width: 20 }, { title: 'Товари', width: 60 }, { title: 'Шт', width: 8 }, { title: 'Закупівля', width: 14, fmt: 'money' }, { title: 'За РРЦ', width: 14, fmt: 'money' }],
          rows: curF.map((o) => [o.d, o.num, accName(o.a), RZS_STATUS[o.st] || o.st, KIND[o.k][0], o.lines.map((l) => `${l.name} × ${l.qty}`).join(', '), o.lines.reduce((s, l) => s + l.qty, 0), o.lines.reduce((s, l) => s + l.purchase, 0), o.lines.reduce((s, l) => s + l.rrp, 0)]) },
      ]);
      toast('Файл Excel завантажено');
    };
  }
  return { viewAnalytics };
}
