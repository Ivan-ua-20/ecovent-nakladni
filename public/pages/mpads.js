// Маркетплейси → «Реклама» (варіант «Таблиця+»): рекламні кампанії Розетки. Сервер — src/modules/market/ads.js.
// Колонки Розетки (покази, кліки, витрати за весь час, замовлення з реклами, CPO, CPC) — за весь час кампанії;
// витрати «сьогодні» — бюджет − залишок / наші знімки; «за період» — зі знімків, а де їх бракує — минулі дні з графіка
// «Аналітика реклами» Розетки (/api/mp/ads/past-spend, дозавантажуємо частинами) + сьогодні; ДРР — витрати за період / сума
// замовлень з реклами за період (лише продажі); «Усі замовл.» — усі замовлення товарів у магазині від старту реклами кожного товару в межах періоду (без скасованих і не забраних); «Відгуки» — усього на картці товару Розетки.
import { esc } from '../invoice.js';
import { $, $$, main, api, toast, modal, confirmDanger } from '../core/ui.js';
import { rzWho, wireRzWho } from './rzme.js';

// «Бюджет закінчився сьогодні» — активні кампанії з вичерпаним денним бюджетом (сервер віддає активні, фільтруємо тут).
const STATUSES = [['active', 'Активні'], ['exhausted', 'Бюджет закінчився сьогодні'], ['paused', 'Призупинені'], ['finished', 'Завершені']];
const isExh = (x) => x.status === 'active' && x.left_today != null && x.left_today <= 0;
const ST_NAME = { active: ['ok', 'Активна'], paused: ['warn', 'Призупинена'], finished: ['', 'Завершена'], not_active: ['', 'Неактивна'] };
const nf = new Intl.NumberFormat('uk-UA', { maximumFractionDigits: 2 });
const n0 = (v) => nf.format(Math.round(Number(v) || 0));
const n2 = (v) => nf.format(Number(v) || 0);
const uah = (v) => `${n2(v)} ₴`;
const uahN = (v) => (v == null ? '<span class="muted" title="Ще немає історії за цей період">—</span>' : uah(v));
const ctr = (s) => (s.views ? `${nf.format(Math.round((s.clicks / s.views) * 10000) / 100)}%` : '—');
const kyivDay = (d = new Date()) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv' }).format(d);
const addDays = (day, k) => new Date(Date.parse(`${day}T12:00:00Z`) + k * 86400e3).toISOString().slice(0, 10);
const dd = (d) => (d ? String(d).slice(0, 10).split('-').reverse().join('.') : '');
// ДРР: до 10% — добре, 10–20% — увага, понад 20% — дорого
const drrCls = (v) => (v == null ? '' : v <= 10 ? 'ad-g' : v <= 20 ? 'ad-w' : 'ad-r');
const drrTag = (v) => (v == null ? '<span class="muted">—</span>' : `<span class="ad-tag ${drrCls(v)}">${nf.format(v)}%</span>`);
// «вичерпано о 14:05» (точно — бачили перехід, ±3 хв) або «вичерпано · помітили о 14:05» (уже було вичерпано при першій перевірці дня)
const hhmm = (iso) => new Intl.DateTimeFormat('uk-UA', { timeZone: 'Europe/Kyiv', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
const exhText = (e) => (e?.at ? (e.exact ? `вичерпано о ${hhmm(e.at)}` : `вичерпано · помітили о ${hhmm(e.at)}`) : 'вичерпано сьогодні');
const exhTitle = (e) => (e?.at ? (e.exact ? 'Час, коли сервіс побачив, що бюджет на день вичерпано (перевіряє кожні 3 хв)' : 'Бюджет уже був вичерпаний, коли сервіс уперше перевірив кампанію сьогодні') : '');
// Витрати «сьогодні»: ≈ — розподілено точні витрати кампанії між товарами (знімки товарів почались пізно); ≥ — неповні (з ЧЧ:ХХ).
const todayCell = (x) => {
  const sp = x.spend || {};
  if (sp.today == null) return uahN(null);
  if (sp.today_est) return `<span title="Оцінка: точні витрати кампанії за сьогодні (бюджет − залишок), розподілені між товарами пропорційно — ${sp.today_from ? `знімки товарів сьогодні почались о ${hhmm(sp.today_from)}` : 'Розетка дописує кліки в лічильник товару із запізненням, тож сума товарів не збігалася з витратами кампанії'}">≈ ${uah(sp.today)}</span>`;
  if (sp.today_from) return `<span title="Неповні: витрачене до ${hhmm(sp.today_from)} не враховано (перший знімок дня)">≥ ${uah(sp.today)}<div class="small muted">з ${hhmm(sp.today_from)}</div></span>`;
  return uah(sp.today);
};
// Наявність товару на Розетці: статус продажу (якщо Розетка дала) або залишок на складі.
const STOCK = { available: ['ok', 'В наявності'], limited: ['warn', 'Закінчується'], out_of_stock: ['bad', 'Немає в наявності'], unavailable: ['bad', 'Недоступний'], waiting_for_supply: ['warn', 'Очікується'], archive: ['bad', 'В архіві'], hidden: ['bad', 'Прихований'] };
export const stockOf = (x) => STOCK[x.sell_status] || (x.stock == null ? null : Number(x.stock) > 0 ? ['ok', 'В наявності'] : STOCK.out_of_stock);
const stockTag = (x) => {
  const v = stockOf(x);
  if (!v) return '';
  const warn = v[0] === 'bad' && x.status === 'active';
  return `<div class="ad-stock ${v[0]}" title="${esc(`${v[1]}${x.stock != null ? ` · на складі ${x.stock}` : ''}${warn ? ' — реклама йде, а купити не можна: поставте на паузу' : ''}`)}">${v[1]}${warn ? ' · реклама йде!' : ''}</div>`;
};
const badge = (s) => (([cls, t]) => `<span class="badge ${cls}">${t}</span>`)(ST_NAME[s] || ['', s]);
const WAIT = '<span class="spinner" title="Рахую витрати за період у Розетці…"></span>';
let gen = 0; // номер відкритої сторінки — щоб запізнілі відповіді не малювали чужу

export function createMpAdsPage({ can = () => true } = {}) {
  const canEdit = () => can('market.edit');
  const st = { account: '', status: 'active', from: addDays(kyivDay(), -6), to: kyivDay(), sort: '', dir: -1, isort: '', idir: -1 };
  try { Object.assign(st, JSON.parse(localStorage.getItem('mpAds') || '{}')); } catch { /* */ }
  const save = () => { try { localStorage.setItem('mpAds', JSON.stringify({ account: st.account, status: st.status })); } catch { /* */ } };
  const picked = new Set(); // обрані оголошення в кампанії

  const presets = [['today', 'Сьогодні'], ['7', 'Тиждень'], ['30', '30 днів'], ['month', 'Цей місяць'], ['prev', 'Минулий місяць'], ['ad', 'Період реклами'], ['all', 'Весь час']];
  const ALL_FROM = '2024-01-01'; // «Весь час»: з початку реклами (до старту кампанії витрат і замовлень з реклами немає)
  const rangeOf = (k) => {
    const t = kyivDay();
    if (k === 'today') return [t, t];
    if (k === 'all') return [ALL_FROM, t];
    // «Період реклами»: від дня старту реклами (у кампанії — її старт; у списку — найраніший старт серед кампаній) до сьогодні
    if (k === 'ad') return [st.adStart && st.adStart <= t ? st.adStart : ALL_FROM, t];
    if (k === 'month') return [`${t.slice(0, 7)}-01`, t];
    if (k === 'prev') { const to = addDays(`${t.slice(0, 7)}-01`, -1); return [`${to.slice(0, 7)}-01`, to]; }
    return [addDays(t, -(Number(k) - 1)), t];
  };

  async function shops() {
    const all = await api('GET', '/api/mp/shops').catch(() => []);
    return (all.find((m) => m.key === 'rozetka')?.shops || []).filter((s) => s.active !== 0 && s.active !== false);
  }
  const head = (list) => `<div class="head-row"><h2>Реклама Розетки</h2>
      <div class="btn-row ad-filters">
        <select id="adAcc" aria-label="Магазин">${list.map((s) => `<option value="${s.id}" ${String(s.id) === String(st.account) ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select>
        <label class="small">з <input type="date" id="adFrom" value="${esc(st.from)}"></label>
        <label class="small">по <input type="date" id="adTo" value="${esc(st.to)}"></label>
        ${presets.map(([k, t]) => { const [f, to] = rangeOf(k); return `<button class="chip ${(k === 'ad' ? st.pr === 'ad' : st.pr !== 'ad' && f === st.from && to === st.to) ? 'on' : ''}" data-pr="${k}" ${k === 'ad' ? 'title="Від дня старту реклами до сьогодні"' : ''}>${t}</button>`; }).join('')}
      </div></div>`;
  const wireHead = (reload) => {
    $('#adAcc').onchange = (e) => { st.account = e.target.value; save(); reload(); };
    $('#adFrom').onchange = (e) => { st.from = e.target.value; st.pr = ''; reload(); };
    $('#adTo').onchange = (e) => { st.to = e.target.value; st.pr = ''; reload(); };
    $$('[data-pr]').forEach((b) => (b.onclick = () => { st.pr = b.dataset.pr; [st.from, st.to] = rangeOf(b.dataset.pr); reload(); }));
  };
  // «Період реклами»: дата старту відома лише після завантаження — підставляємо її й перезавантажуємо один раз, якщо інша.
  const adStartIs = (start, reload) => {
    const d = String(start || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
    st.adStart = d;
    if (st.pr !== 'ad') return false;
    const [f, t] = rangeOf('ad');
    if (f === st.from && t === st.to) return false;
    [st.from, st.to] = [f, t];
    reload();
    return true;
  };
  const qs = (extra = {}) => new URLSearchParams({ account: st.account, from: st.from, to: st.to, status: st.status, ...extra });
  const note = (since) => (st.from === ALL_FROM ? '<div class="small muted ad-note"><b>Весь час</b>: витрати й замовлення з реклами — від старту кожної кампанії.</div>' : '') + noteP(since);
  // Замовлення з реклами, які не враховано (скасовані, не оплачені, не забрані, повернення)
  const notSale = (b) => (b?.orders ? `<div class="small muted" title="Скасовані, не оплачені, не забрані, повернення — у «З реклами» і ДРР не враховано">не враховано: ${n0(b.orders)} скас./не забраних · ${uah(b.sum)}</div>` : '');
  const noteP = () => '<div class="small muted ad-note">Сині колонки — <b>за обраний період</b>; решта — від Розетки за весь час кампанії. Замовлення за період — лише продажі: виконані, у дорозі, в обробці (без скасованих, не оплачених, не забраних і повернень). Витрати «за період»: минулі дні — з «Аналітики реклами» Розетки (по днях), сьогодні — бюджет − залишок або наші знімки статистики. ДРР = витрати за період / сума замовлень з реклами: <span class="ad-g">до 10%</span> · <span class="ad-w">10–20%</span> · <span class="ad-r">понад 20%</span>.</div>';

  // Витрати за період для рядків, де зі знімків невідомо: минулі дні — з Розетки, + сьогодні (якщо період його містить).
  // Частинами по 8; після кожної — after() перемальовує. alive() — чи ще відкрита ця сторінка.
  async function fillPast(rows, keyOf, extra, after, alive) {
    const need = rows.filter((x) => x.spend.period == null);
    need.forEach((x) => { x.spend.wait = true; });
    if (need.length) after();
    for (let i = 0; i < need.length; i += 8) {
      const part = need.slice(i, i + 8);
      let r = null;
      try { r = await api('GET', `/api/mp/ads/past-spend?${qs({ ...extra, [extra.campaign ? 'goods' : 'ids']: part.map(keyOf).join(',') })}`); } catch { /* лишиться «—» */ }
      if (!alive()) return;
      for (const x of part) {
        x.spend.wait = false;
        const v = r?.values?.[keyOf(x)];
        if (!v || v.money > x.stat.money + 1) continue; // більше, ніж за весь час, — Розетка не відфільтрувала, не довіряємо
        const t = r.period.to >= r.today ? x.spend.today : 0;
        if (t == null) continue;
        x.spend.period = Math.round((v.money + t) * 100) / 100;
        if (x.spend.period_clicks == null && v.clicks != null) x.spend.period_clicks = v.clicks;
      }
      after();
    }
  }
  // Наші замовлення товарів за весь час (лише продажі) — одним запитом на кампанію.
  let totalFrom = null;
  async function fillTotal(items, after, alive) {
    const ids = [...new Set(items.map((x) => x.item_id))];
    for (let i = 0; i < ids.length; i += 40) {
      const part = ids.slice(i, i + 40);
      let r = null;
      try { r = await api('GET', `/api/mp/ads/all-orders?${qs({ goods: part.join(',') })}`); } catch { /* лишиться «—» */ }
      if (!alive()) return;
      totalFrom = r?.from || totalFrom;
      for (const x of items) if (part.includes(x.item_id)) x.total = r?.values?.[x.item_id] ?? null;
      after();
    }
  }
  // Історія змін реклами: магазину (k = null) або кампанії — хто, коли, що; зміни ставок у кабінеті Розетки — окремою позначкою.
  async function histDialog(k) {
    const m = modal(k ? `Історія змін — «${k.title}»` : 'Історія змін реклами', '<div id="adHL"><span class="spinner"></span> Завантажую…</div>', { wide: true, footer: '<button class="btn" data-close>Закрити</button>' });
    let rows = [];
    try { rows = (await api('GET', `/api/mp/ads/history?${qs(k ? { campaign: k.id } : {})}`)).rows || []; } catch (e) { $('#adHL', m.el).innerHTML = `<div class="alert bad">${esc(e.message)}</div>`; return; }
    $('#adHL', m.el).innerHTML = rows.length ? `<div class="table-wrap ad-gl"><table class="list ad-table"><thead><tr><th>Коли</th><th>Хто</th><th>Що змінено</th></tr></thead><tbody>
      ${rows.map((r) => `<tr><td class="nowrap small">${dtm(r.at)}</td><td class="nowrap">${r.source === 'rozetka' ? '<span class="ad-v warn" title="Змінено в кабінеті Розетки — сервіс помітив зміну під час перевірки">кабінет Розетки</span>' : esc(r.who || '—')}</td><td>${esc(r.what)}</td></tr>`).join('')}</tbody></table></div>
      <div class="small muted" style="margin-top:6px">Зміни через сервіс — з часом і ім'ям; зміни ставок у кабінеті Розетки — з часом, коли сервіс їх помітив.</div>`
      : '<div class="card empty">Змін ще не було.</div>';
  }
  // Підказка до ставки: останні 3 зміни (коли, з → на, хто; «у кабінеті Розетки» — помічено сервісом).
  const dtm = (iso) => new Intl.DateTimeFormat('uk-UA', { timeZone: 'Europe/Kyiv', day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
  function rateTip(x, ed) {
    const h = x.rate_hist || [];
    const lines = h.map((r) => (r.prev == null ? `${dtm(r.at)} — ${n2(r.rate)} (відтоді відстежуємо)` : `${dtm(r.at)} — ${n2(r.prev)} → ${n2(r.rate)} · ${r.by ? r.by : 'у кабінеті Розетки (помічено)'}`));
    return `${ed ? 'Клік — змінити ставку.\n' : ''}Історія ставки${lines.length ? ` (останні ${Math.min(3, lines.length)}):\n${lines.slice(0, 3).join('\n')}` : ': ще немає змін'}`;
  }
  // «Ставки змінено» у списку кампаній: коли, скільки товарів, хто (або «у кабінеті Розетки»), для одного товару — було → стало.
  const who = (by) => esc(by || 'у кабінеті Розетки');
  const arrow = (prev, rate) => (rate < prev ? '<span class="ad-g">↓</span>' : '<span class="ad-w">↑</span>');
  const rchCell = (r) => (r ? `<b>${dtm(r.at)}</b><div class="small muted">${r.n > 1 ? `${r.n} тов.` : `${n2(r.prev)} → ${n2(r.rate)} ${arrow(r.prev, r.rate)}`} · ${who(r.by)}</div>` : '<span class="muted">—</span>');
  // «Зміна ставки» в товарах кампанії: остання зміна — було → стало, хто
  const rateChgCell = (x) => {
    const h = (x.rate_hist || []).find((r) => r.prev != null);
    if (h) return `<b>${dtm(h.at)}</b><div class="small"><s class="muted">${n2(h.prev)}</s> → <b>${n2(h.rate)}</b> ${arrow(h.prev, h.rate)}</div><div class="small muted">${who(h.by)}</div>`;
    const first = (x.rate_hist || []).at(-1);
    return `<span class="muted">—</span>${first ? `<div class="small muted">не змінювали з ${dtm(first.at).slice(0, 8)}</div>` : ''}`;
  };
  // Уся історія ставки товару: коли, було, стало, хто
  function rateHistDialog(x) {
    if (!x) return;
    const h = x.rate_hist || [];
    modal(`Історія ставки · ${x.name.slice(0, 60)}`, h.length ? `<table class="list ad-hist"><thead><tr><th>Коли</th><th class="r">Було</th><th class="r">Стало</th><th>Хто</th></tr></thead><tbody>
      ${h.map((r) => `<tr><td class="nowrap">${dtm(r.at)}</td><td class="r">${r.prev == null ? '—' : n2(r.prev)}</td><td class="r"><b>${n2(r.rate)}</b> ${r.prev == null ? '' : arrow(r.prev, r.rate)}</td><td>${r.prev == null ? '<span class="muted">відтоді відстежуємо</span>' : who(r.by)}</td></tr>`).join('')}</tbody></table>
      <div class="small muted" style="margin-top:8px">↓ ставку знизили · ↑ підняли (більше витрат). «У кабінеті Розетки» — змінили не в сервісі, сервіс помітив зміну.</div>`
      : '<div class="muted">Змін ставки ще не було.</div>', { footer: '<button class="btn primary" data-close>Закрити</button>' });
  }
  // Перемикач «Деталі за весь час» у товарах кампанії (пам'ятається в цьому браузері)
  const detOn = () => { try { return localStorage.getItem('mpads.det') === '1'; } catch { return false; } };
  const detSet = (v) => { try { localStorage.setItem('mpads.det', v ? '1' : '0'); } catch { /* приватний режим */ } };
  // Відгуки на картці товару (усього, з Розетки) — частинами по 8 товарів.
  async function fillReviews(items, after, alive) {
    const ids = [...new Set(items.map((x) => x.item_id))];
    for (let i = 0; i < ids.length; i += 8) {
      const part = ids.slice(i, i + 8);
      let r = null;
      try { r = await api('GET', `/api/mp/ads/reviews?${qs({ goods: part.join(',') })}`); } catch { /* лишиться «—» */ }
      if (!alive()) return;
      for (const x of items) if (part.includes(x.item_id)) x.reviews = r?.values?.[x.item_id] ?? null;
      after();
    }
  }
  // Витрати за вчора (попередній день): з «Аналітики реклами» Розетки по днях — частинами по 8 рядків.
  const yesterday = () => addDays(kyivDay(), -1);
  async function fillYest(all, keyOf, extra, after, alive) {
    const day = yesterday();
    const rows = all.filter((x) => x.spend.yesterday == null); // сервіс уже порахував зі знімків — графік не питаємо
    if (!rows.length) return;
    rows.forEach((x) => { x.spend.ywait = true; });
    for (let i = 0; i < rows.length; i += 8) {
      const part = rows.slice(i, i + 8);
      let r = null;
      try { r = await api('GET', `/api/mp/ads/past-spend?${qs({ ...extra, from: day, to: day, [extra.campaign ? 'goods' : 'ids']: part.map(keyOf).join(',') })}`); } catch { /* лишиться «—» */ }
      if (!alive()) return;
      for (const x of part) {
        x.spend.ywait = false;
        const v = r?.values?.[keyOf(x)];
        if (v && v.money <= x.stat.money + 1) x.spend.yesterday = v.money; // більше, ніж за весь час, — Розетка не відфільтрувала
      }
      after();
    }
  }
  const yCell = (x) => (x.spend.yesterday == null ? (x.spend.ywait ? WAIT : uahN(null))
    : x.spend.yesterday_est ? `<span title="Оцінка: витрати кампанії за вчора розподілено між товарами пропорційно (знімки товарів неповні або Розетка дописала кліки із запізненням)">≈ ${uah(x.spend.yesterday)}</span>` : uah(x.spend.yesterday));
  const perCell = (x) => (x.spend.period == null && x.spend.wait ? WAIT : uahN(x.spend.period));

  // Вікно з одним числом (бюджет / ставка) + хто змінює в Розетці.
  async function askNumber(title, label, value, hint, submit) {
    const m = modal(title, `<form class="form-stack" id="adNumF"><label class="f"><span>${label}</span><input name="v" inputmode="decimal" value="${esc(String(value ?? ''))}" required></label>
        ${hint ? `<div class="small muted">${hint}</div>` : ''}<div id="adWho"></div></form>`,
    { footer: '<button class="btn" data-close>Скасувати</button><button class="btn primary" id="adNumGo">Зберегти в Розетці</button>', focus: '[name=v]' });
    rzWho(st.account).then((h) => { const w = $('#adWho', m.el); if (w) { w.innerHTML = h; wireRzWho(m.el); } });
    const go = $('#adNumGo', m.el);
    const run = async (e) => {
      e?.preventDefault();
      const v = $('#adNumF', m.el).v.value.trim().replace(',', '.').replace('−', '-');
      if (v === '' || !Number.isFinite(Number(v))) return toast('Вкажіть число.', true);
      go.disabled = true;
      try { await submit(Number(v)); m.close(); } catch (er) { toast(er.message, true); go.disabled = false; }
    };
    go.onclick = run;
    $('#adNumF', m.el).onsubmit = run;
  }
  // ---------------------------------------------------------------- створення й редагування кампаній
  // mode: 'new' | 'edit' | 'copy'. k — кампанія (для edit / copy), campaigns — список для «скопіювати з», money — { balance, limit }.
  function campDialog(mode, k, { campaigns = [], money = null, after } = {}) {
    const today = kyivDay();
    const edit = mode === 'edit';
    const started = edit && k.start && k.start <= today;
    const v = edit ? { title: k.title, budget: k.budget, start: k.start, end: k.end }
      : { title: mode === 'copy' ? `${k.title} (копія)` : '', budget: mode === 'copy' ? k.budget : 300, start: today, end: addDays(today, 365 * 3) };
    const copyOpts = campaigns.filter((x) => !k || x.id !== k.id).map((x) => `<option value="${x.id}">${esc(x.title)}</option>`).join('');
    const title = edit ? `Редагувати кампанію «${k.title}»` : mode === 'copy' ? `Копія кампанії «${k.title}»` : 'Нова рекламна кампанія';
    const m = modal(title, `<form class="form-stack" id="adCF">
        ${mode === 'new' ? '<div class="small muted">Крок 1 з 2 · параметри · далі — товари</div>' : ''}
        <label class="f"><span>Назва кампанії</span><input name="title" maxlength="100" value="${esc(v.title)}" required></label>
        <div class="ad-cf3">
          <label class="f"><span>Бюджет на день, грн</span><input name="budget" inputmode="decimal" value="${esc(String(v.budget ?? ''))}" required></label>
          <label class="f"><span>Початок</span><input name="start" type="date" value="${esc(v.start || '')}" min="${today}" ${started ? 'disabled title="Кампанія вже почалась — початок не змінюється"' : ''}></label>
          <label class="f"><span>Кінець</span><input name="end" type="date" value="${esc(v.end || '')}" required></label>
        </div>
        ${mode === 'new' && copyOpts ? `<fieldset class="ad-cfrom"><legend class="small muted">Товари</legend>
          <label><input type="radio" name="src" value="pick" checked> Обрати на наступному кроці</label>
          <label><input type="radio" name="src" value="copy"> Скопіювати з кампанії <select name="copy">${copyOpts}</select></label></fieldset>` : ''}
        ${mode === 'copy' ? '<div class="small muted">Розетка скопіює кампанію разом з її товарами й ставками.</div>' : ''}
        ${edit ? '<div class="small muted">Бюджет на день не може бути меншим за найвищу ставку товарів кампанії.</div>' : ''}
        ${money && money.balance != null ? `<div class="alert ${money.balance < 0 ? 'warn' : ''} small">Рекламний баланс ${uah(money.balance)}${money.limit != null ? `, кредитний ліміт ${uah(money.limit)}` : ''}. Бюджет ${uah(Number(v.budget) || 0)}/день — до ${uah((Number(v.budget) || 0) * 30)} на місяць.</div>` : ''}
        <div id="adWho"></div></form>`,
    { footer: `<button class="btn" data-close>Скасувати</button><button class="btn primary" id="adCGo">${edit ? 'Зберегти в Розетці' : mode === 'copy' ? 'Створити копію' : 'Далі — товари →'}</button>`, focus: '[name=title]' });
    rzWho(st.account).then((h) => { const w = $('#adWho', m.el); if (w) { w.innerHTML = h; wireRzWho(m.el); } });
    const f = $('#adCF', m.el);
    const go = $('#adCGo', m.el);
    const run = async (e) => {
      e?.preventDefault();
      const body = { account: st.account, title: f.title.value.trim(), budget: f.budget.value.trim().replace(',', '.'), end: f.end.value };
      if (!started) body.start = f.start.value;
      const copyFrom = mode === 'copy' ? k.id : f.src?.value === 'copy' ? Number(f.copy.value) : 0;
      if (copyFrom) body.copy_from = copyFrom;
      if (!edit && !(await confirmDanger(copyFrom ? 'Створити копію кампанії в Розетці?' : 'Створити кампанію в Розетці?', `«${esc(body.title)}» · ${esc(body.budget)} грн/день · ${dd(body.start)} – ${dd(body.end)}${copyFrom ? '<br>Товари й ставки — як у кампанії, з якої копіюємо.' : '<br>Кампанія без товарів нічого не витрачає — товари додасте на наступному кроці.'}`, copyFrom ? 'Створити копію' : 'Створити'))) return;
      go.disabled = true;
      try {
        if (edit) {
          await api('POST', `/api/mp/ads/campaigns/${k.id}/edit`, body);
          toast('Кампанію змінено в Розетці');
          m.close(); after?.();
          return;
        }
        const r = await api('POST', '/api/mp/ads/campaigns', body);
        m.close();
        toast(copyFrom ? 'Копію кампанії створено' : 'Кампанію створено');
        if (!r.id) { after?.(); return toast('Розетка не повернула номер кампанії — знайдіть її в списку.', true); }
        if (copyFrom) { location.hash = `#/mpads/${r.id}`; return; }
        goodsDialog({ id: r.id, title: body.title, budget: Number(body.budget), start: body.start, end: body.end }, () => { location.hash = `#/mpads/${r.id}`; });
      } catch (er) { toast(er.message, true); go.disabled = false; }
    };
    go.onclick = run;
    f.onsubmit = run;
  }

  // Товари в кампанію: пошук по товарах магазину на Розетці, вибір галочками, одна ставка для всіх, дати реклами.
  function goodsDialog(k, after) {
    const today = kyivDay();
    const start0 = k.start && k.start > today ? k.start : today;
    const picked = new Map(); // id → товар
    let found = [];
    const m = modal(`Товари в кампанію «${k.title}»`, `<div class="form-stack">
        <form id="adGS" class="ad-gs"><input name="q" placeholder="Назва, код товару Розетки або артикул" aria-label="Пошук товару"><button class="btn">Знайти</button></form>
        <div id="adGL" class="ad-gl"><div class="small muted">Знайдіть товари магазину на Розетці й позначте галочками.</div></div>
        <div class="ad-cf3">
          <label class="f"><span>Ставка за клік, грн (для всіх обраних)</span><input name="rate" id="adGR" inputmode="decimal"></label>
          <label class="f"><span>Реклама з</span><input type="date" id="adGF" value="${start0}" min="${today}"></label>
          <label class="f"><span>по</span><input type="date" id="adGT" value="${esc(k.end || '')}" ${k.end ? `max="${esc(k.end)}"` : ''}></label>
        </div>
        <div class="small muted" id="adGB">Мінімальна й рекомендована ставка з'являться, коли оберете товари. Ставка не може бути більшою за бюджет кампанії (${uah(k.budget)}).</div>
        <div id="adWho"></div></div>`,
    { wide: true, footer: '<span class="small" id="adGN">Обрано: 0</span><span style="flex:1"></span><button class="btn" data-close>Пізніше</button><button class="btn primary" id="adGGo" disabled>Додати в кампанію</button>', focus: '[name=q]' });
    rzWho(st.account).then((h) => { const w = $('#adWho', m.el); if (w) { w.innerHTML = h; wireRzWho(m.el); } });
    const go = $('#adGGo', m.el);
    const draw = () => {
      const rows = [...picked.values(), ...found.filter((x) => !picked.has(x.id))];
      $('#adGL', m.el).innerHTML = rows.length ? `<table class="list ad-table"><thead><tr><th></th><th>Товар</th><th class="r">Ціна</th><th class="r">Склад</th><th>Категорія</th></tr></thead><tbody>
        ${rows.map((x) => `<tr class="${picked.has(x.id) ? 'ad-picked' : ''}"><td><input type="checkbox" data-g="${esc(x.id)}" aria-label="Обрати товар" ${picked.has(x.id) ? 'checked' : ''} ${x.category_id ? '' : 'disabled title="Розетка не дала категорію товару"'}></td>
          <td><div class="ad-item">${x.photo ? `<img src="${esc(x.photo)}" alt="" loading="lazy">` : ''}<div>${esc(x.name)}<div class="small muted">код ${esc(x.id)}${x.article ? ` · ${esc(x.article)}` : ''}</div></div></div></td>
          <td class="r nowrap">${uah(x.price)}</td><td class="r">${x.stock ?? '—'}</td><td class="small">${esc(x.category || '—')}</td></tr>`).join('')}</tbody></table>`
        : '<div class="small muted">Нічого не знайдено. Спробуйте іншу назву, код товару Розетки або артикул.</div>';
      $('#adGN', m.el).textContent = `Обрано: ${picked.size}`;
      go.disabled = !picked.size;
      $$('[data-g]', m.el).forEach((cb) => (cb.onchange = () => {
        const x = [...found, ...picked.values()].find((y) => y.id === cb.dataset.g);
        if (cb.checked) picked.set(x.id, x); else picked.delete(x.id);
        draw(); bids();
      }));
    };
    let bt = 0;
    const bids = () => {
      clearTimeout(bt);
      if (!picked.size) return;
      bt = setTimeout(async () => {
        const list = [...picked.values()];
        try {
          const r = await api('GET', `/api/mp/ads/bid?${qs({ categories: [...new Set(list.map((x) => x.category_id))].join(','), items: list.map((x) => x.id).join(','), rate: $('#adGR', m.el).value || 1 })}`);
          const inp = $('#adGR', m.el);
          if (!inp.value && (r.recommended || r.min)) inp.value = String(r.recommended || r.min);
          $('#adGB', m.el).innerHTML = `${r.min != null ? `Мінімальна ставка ${uah(r.min)}` : 'Мінімальну ставку Розетка не повідомила'}${r.recommended ? ` · рекомендована Розеткою <b>${uah(r.recommended)}</b>` : ''} · не більше за бюджет кампанії ${uah(k.budget)}.`;
        } catch { /* підказка не обов'язкова */ }
      }, 400);
    };
    $('#adGS', m.el).onsubmit = async (e) => {
      e.preventDefault();
      const q = e.target.q.value.trim();
      if (q.length < 2) return toast('Введіть хоча б 2 символи.', true);
      $('#adGL', m.el).innerHTML = '<span class="spinner"></span> Шукаю в Розетці…';
      try { found = (await api('GET', `/api/mp/ads/goods?${qs({ q })}`)).items || []; } catch (er) { found = []; toast(er.message, true); }
      draw();
    };
    go.onclick = async () => {
      const rate = $('#adGR', m.el).value.trim().replace(',', '.');
      if (!(Number(rate) > 0)) return toast('Вкажіть ставку за клік.', true);
      const list = [...picked.values()];
      if (!(await confirmDanger(`Додати ${list.length} товар(ів) у кампанію «${k.title}»?`, `Ставка ${esc(rate)} грн за клік, ${dd($('#adGF', m.el).value)} – ${dd($('#adGT', m.el).value)}. Реклама почне витрачати бюджет кампанії.`, 'Додати'))) return;
      go.disabled = true;
      try {
        const r = await api('POST', `/api/mp/ads/campaigns/${k.id}/items`, { account: st.account, rate, start: $('#adGF', m.el).value, end: $('#adGT', m.el).value,
          items: list.map((x) => ({ item_id: x.id, category_id: x.category_id, name: x.name })) });
        m.close();
        const bad = r.errors || [];
        toast(`Надіслано в Розетку: ${r.sent}${bad.length ? `, з помилками: ${bad.length}` : ''}`, Boolean(bad.length));
        if (bad.length) {
          const name = (id) => list.find((x) => String(x.id) === String(id))?.name || id;
          modal('Не всі товари додано', `<div class="small">${bad.map((b) => `<div class="ad-r">${esc(name(b.item_id))}: ${esc(b.error)}</div>`).join('')}</div>`, { footer: '<button class="btn primary" data-close>Зрозуміло</button>' });
        }
        const ids = list.map((x) => String(x.id)).filter((x) => !bad.some((b) => String(b.item_id) === x));
        st.wait = ids.length ? { campaign: String(k.id), ids, tries: 0 } : null;
        after?.();
      } catch (er) { toast(er.message, true); go.disabled = false; }
    };
  }
  // Щойно додані товари Розетка показує в кампанії не одразу (до кількох хвилин): самі перевіряємо й оновлюємо список.
  const WAIT_S = [4, 8, 15, 25, 40, 60];
  const waiting = (d) => (st.wait && st.wait.campaign === String(d.campaign.id) ? st.wait.ids.filter((x) => !d.items.some((i) => String(i.item_id) === x && i.status !== 'finished')) : []);
  const waitHtml = (n) => (st.wait.tries < WAIT_S.length
    ? `<span class="spinner"></span> Розетка додає товари в кампанію: ще ${n}. Список оновиться сам.`
    : `Розетка ще не показала додані товари (${n}). Оновіть сторінку за кілька хвилин; якщо їх не буде — перевірте кампанію в кабінеті Розетки. <button class="btn sm" id="adWaitGo">Перевірити зараз</button>`);
  // Правка «на місці»: клітинка стає полем з ✓; Enter — зберегти, Esc — скасувати.
  function inlineEdit(cell, value, saveFn) {
    const was = cell.innerHTML;
    cell.innerHTML = `<span class="ad-inline"><input inputmode="decimal" value="${esc(String(value))}" aria-label="Нове значення"><button class="btn sm primary" type="button" aria-label="Зберегти">✓</button></span>`;
    const inp = $('input', cell);
    const ok = $('button', cell);
    inp.focus(); inp.select();
    const back = () => { cell.innerHTML = was; };
    const go = async () => {
      const v = Number(inp.value.trim().replace(',', '.'));
      if (!(v > 0)) return toast('Вкажіть число більше за 0.', true);
      ok.disabled = true;
      try { await saveFn(v); } catch (er) { toast(er.message, true); ok.disabled = false; }
    };
    ok.onclick = (e) => { e.stopPropagation(); go(); };
    inp.onclick = (e) => e.stopPropagation();
    inp.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } if (e.key === 'Escape') back(); };
  }
  const saveBudget = async (k, v, after) => {
    await api('POST', `/api/mp/ads/campaigns/${k.id}/budget`, { account: st.account, budget: v });
    toast(`Бюджет «${k.title}»: ${uah(v)} на день`); after();
  };
  const campStatus = async (k, status, after) => {
    const pause = status === 'paused';
    if (!(await confirmDanger(pause ? `Призупинити кампанію «${k.title}»?` : `Запустити кампанію «${k.title}»?`,
      pause ? 'Реклама всіх товарів кампанії зупиниться в Розетці, доки ви її не запустите.' : 'Реклама товарів кампанії знову показуватиметься в Розетці (у межах бюджету на день).', pause ? 'Призупинити' : 'Запустити'))) return;
    try { await api('POST', `/api/mp/ads/campaigns/${k.id}/status`, { account: st.account, status, title: k.title }); toast(pause ? 'Кампанію призупинено' : 'Кампанію запущено'); after(); }
    catch (er) { toast(er.message, true); }
  };
  // Завершити кампанію назавжди (не пауза): у Розетці її вже не можна запустити, лише скопіювати.
  const campFinish = async (k, after) => {
    if (!(await confirmDanger(`Завершити кампанію «${k.title}» назавжди?`,
      'Реклама всіх товарів кампанії зупиниться в Розетці. <b>Запустити цю кампанію знову не можна</b> — лише створити копію. Статистика залишиться у «Завершених». Якщо потрібна перерва — натисніть «Призупинити».', 'Завершити назавжди'))) return;
    try { await api('POST', `/api/mp/ads/campaigns/${k.id}/status`, { account: st.account, status: 'finished', title: k.title }); toast('Кампанію завершено. У Розетці статус може оновитися за кілька хвилин'); after(); }
    catch (er) { toast(er.message, true); }
  };
  const th = (key, label, cur, cls = 'r') => `<th class="${cls}"><button class="linkbtn ad-sort" data-s="${key}">${label}${cur.sort === key ? (cur.dir < 0 ? ' ↓' : ' ↑') : ''}</button></th>`;
  const sorted = (rows, key, dir, getters) => (key && getters[key] ? [...rows].sort((a, b) => ((getters[key](a) ?? -1e15) - (getters[key](b) ?? -1e15)) * dir) : rows);

  // ---------------------------------------------------------------- список кампаній
  async function viewList() {
    const list = await shops();
    if (!list.length) { main.innerHTML = '<div class="card empty">Немає доступних магазинів Розетки.</div>'; return; }
    if (!list.some((s) => String(s.id) === String(st.account))) st.account = String(list[0].id);
    main.innerHTML = `${head(list)}<div id="adBody"><div class="card"><span class="spinner"></span> Завантажую кампанії з Розетки… (зазвичай 5–15 секунд)</div></div>`;
    wireHead(viewList);
    const my = ++gen;
    let d;
    try { d = await api('GET', `/api/mp/ads/campaigns?${qs()}`); } catch (e) { $('#adBody').innerHTML = `<div class="alert bad">${esc(e.message)}</div>`; return; }
    if (my === gen && adStartIs(d.campaigns.map((x) => String(x.start || '').slice(0, 10)).filter(Boolean).sort()[0], viewList)) return;
    if (my !== gen) return;
    if (['active', 'exhausted'].includes(st.status)) st.exhN = d.campaigns.filter(isExh).length;
    // вичерпані сьогодні — найраніше вичерпані зверху
    if (st.status === 'exhausted') d.campaigns = d.campaigns.filter(isExh).sort((a, b) => String(a.exhausted?.at || '9').localeCompare(String(b.exhausted?.at || '9')));
    const allBy = new Map();
    let shop; // загальна аналітика: усі замовлення магазину і товарів у рекламі за період (undefined — рахуємо, null — не вдалося)
    const allCell = (v) => (v ? (v.orders ? `<b class="nowrap">${uah(v.sum)}</b><div class="small muted nowrap">${n0(v.orders)} замовл.</div>` : '<span class="muted">0</span>') : '<span class="muted">—</span>');
    // Усі замовлення магазину за період і замовлення товарів, що в рекламі (усі, не лише ті, що Розетка зарахувала рекламі)
    const pctOf = (a, b) => (a != null && b > 0 ? `${nf.format(Math.round((a / b) * 1000) / 10)} %` : '—');
    const shopBoxes = (spendP) => {
      const box = (cap, title, body) => `<div class="mp-box ad-perbox" title="${title}"><div class="mp-cap">${cap}</div>${body}</div>`;
      const t1 = 'Усі замовлення магазину на Розетці за обраний період — лише продажі: виконані, у дорозі, в обробці (без скасованих, не оплачених, не забраних і повернень). ДРР від усіх = витрати на рекламу ÷ сума всіх замовлень.';
      const t2 = 'Усі замовлення (не лише ті, що Розетка зарахувала рекламі) на товари, які є в кампаніях цього списку (крім завершених оголошень), за обраний період — лише продажі. ДРР = витрати на рекламу ÷ сума цих замовлень.';
      if (shop === undefined) return box('Усі замовлення магазину', t1, `<b>${WAIT}</b>`) + box('Замовлення товарів у рекламі', t2, `<b>${WAIT}</b>`);
      if (shop === null) return box('Усі замовлення магазину', t1, '<b>—</b>') + box('Замовлення товарів у рекламі', t2, '<b>—</b>');
      return box('Усі замовлення магазину', t1, `<b>${n0(shop.all.orders)} · ${uah(shop.all.sum)}</b><div class="small muted">ДРР від усіх: ${pctOf(spendP, shop.all.sum)}</div>`)
        + box('Замовлення товарів у рекламі', t2, `<b>${n0(shop.ad.orders)} · ${uah(shop.ad.sum)}</b><div class="small muted">${pctOf(shop.ad.sum, shop.all.sum)} від усіх · ДРР ${pctOf(spendP, shop.ad.sum)} · ${n0(shop.goods)} тов.</div>`);
    };
    const draw = () => {
      const getters = { budget: (x) => x.budget, money: (x) => x.stat.money, today: (x) => x.spend.today, yest: (x) => x.spend.yesterday, period: (x) => x.spend.period, cpc: (x) => x.stat.cpc, cpo: (x) => (x.stat.orders ? x.stat.cpo : null),
        drr: (x) => x.period.drr, clicks: (x) => x.stat.clicks, ad: (x) => x.period.ad_sum, all: (x) => allBy.get(x.id)?.sum ?? null, rch: (x) => Date.parse(x.rates_changed?.at || '') || null };
      const rows = sorted(d.campaigns, st.sort, st.dir, getters);
      const sum = (f) => d.campaigns.reduce((t, x) => t + (Number(f(x)) || 0), 0);
      for (const x of d.campaigns) if (x.spend.period != null && x.period.ad_sum > 0) x.period.drr = Math.round((x.spend.period / x.period.ad_sum) * 10000) / 100;
      const anyPeriod = d.campaigns.some((x) => x.spend.period != null);
      const waitP = d.campaigns.some((x) => x.spend.period == null && x.spend.wait);
      const spendP = anyPeriod ? sum((x) => x.spend.period) : null;
      const adSum = sum((x) => x.period.ad_sum);
      const drrAll = spendP != null && adSum > 0 ? Math.round((spendP / adSum) * 10000) / 100 : null;
      $('#adBody').innerHTML = `
        <div class="ad-lhead"><nav class="f-chips" style="margin:6px 0 10px">${STATUSES.map(([k, t]) => `<button class="chip ${st.status === k ? 'on' : ''} ${k === 'exhausted' && st.exhN ? 'ad-exh-chip' : ''}" data-st="${k}">${t}${k === 'exhausted' && st.exhN != null ? ` · ${st.exhN}` : ''}</button>`).join('')}</nav>
          <span class="btn-row"><button class="btn" id="adHist">🕘 Історія змін</button>${canEdit() ? '<button class="btn primary" id="adNew">+ Нова кампанія</button>' : ''}</span></div>
        <div class="ad-kpi">
          <div class="mp-box"><div class="mp-cap">Рекламний баланс</div><b class="${d.balance < 0 ? 'ad-r' : ''}">${d.balance == null ? '—' : uah(d.balance)}</b>${d.limit != null ? `<div class="small muted">ліміт ${uah(d.limit)}</div>` : ''}</div>
          <div class="mp-box"><div class="mp-cap">Бюджет на день · ${d.campaigns.length} кампаній</div><b>${uah(sum((x) => x.budget))}</b></div>
          <div class="mp-box"><div class="mp-cap">Витрати сьогодні · вчора</div><b>${uah(sum((x) => x.spend.today))} · ${d.campaigns.some((x) => x.spend.ywait) ? WAIT : d.campaigns.some((x) => x.spend.yesterday != null) ? uah(sum((x) => x.spend.yesterday)) : '—'}</b></div>
          <div class="mp-box ad-perbox"><div class="mp-cap">Витрати за період</div><b>${waitP ? WAIT : spendP == null ? '—' : uah(spendP)}</b></div>
          <div class="mp-box ad-perbox"><div class="mp-cap">ДРР за період</div><b class="${drrCls(drrAll)}">${drrAll == null ? '—' : `${nf.format(drrAll)}%`}</b></div>
          <div class="mp-box ad-perbox"><div class="mp-cap">З реклами за ${dd(d.period.from)}–${dd(d.period.to)}</div><b>${n0(sum((x) => x.period.ad_orders))} · ${uah(adSum)}</b>${notSale(d.ad_not_sale)}</div>
          ${shopBoxes(spendP)}
        </div>
        ${d.adOrdersError ? `<div class="alert warn small">Замовлення з реклами за період не завантажились: ${esc(d.adOrdersError)}</div>` : ''}
        ${note(d.history_since)}
        ${rows.length ? `<div class="table-wrap"><table class="list ad-table"><thead><tr>
            <th>Кампанія</th>${th('budget', 'Бюджет / день', st)}${th('money', 'Витрати<br><span class="small">весь час</span>', st)}${th('today', 'Витрати<br><span class="small">сьогодні</span>', st)}${th('yest', 'Витрати<br><span class="small">вчора</span>', st)}${th('period', 'Витрати<br><span class="small">за період</span>', st, 'r ad-per')}
            ${th('cpc', 'CPC', st)}${th('cpo', 'CPO', st)}${th('drr', 'ДРР<br><span class="small">за період</span>', st, 'r ad-per')}${th('clicks', 'Кліки', st)}
            ${th('ad', 'З реклами<br><span class="small">за період</span>', st, 'r ad-per')}${th('all', 'Усі замовл.<br><span class="small">від старту реклами</span>', st, 'r ad-per')}${th('rch', 'Ставки<br><span class="small">змінено</span>', st)}<th>Статус</th>${canEdit() ? '<th></th>' : ''}</tr></thead>
          <tbody>${rows.map((x) => `<tr class="click" data-c="${x.id}">
            <td><b>${esc(x.title)}</b><div class="small muted">${x.items} тов. · ${dd(x.start)} – ${dd(x.end)}</div></td>
            <td class="r nowrap" ${canEdit() && x.editable && x.status !== 'finished' ? `data-bud="${x.id}" title="Змінити бюджет"` : ''}><span class="${canEdit() && x.editable ? 'ad-ed' : ''}">${uah(x.budget)}</span>${x.left_today != null && x.status === 'active' ? `<div class="small ${x.left_today <= 0 ? 'ad-r' : 'muted'}">${x.left_today <= 0 ? `<span title="${exhTitle(x.exhausted)}">${exhText(x.exhausted)}</span>` : `залишок ${uah(x.left_today)}`}</div>` : ''}</td>
            <td class="r nowrap">${uah(x.stat.money)}</td><td class="r nowrap">${todayCell(x)}</td><td class="r nowrap">${yCell(x)}</td><td class="r nowrap ad-per">${perCell(x)}</td>
            <td class="r">${n2(x.stat.cpc)}</td><td class="r">${x.stat.orders ? n2(x.stat.cpo) : '—'}</td><td class="r ad-per">${drrTag(x.period.drr)}</td><td class="r">${n0(x.stat.clicks)}</td>
            <td class="r ad-per">${x.period.ad_orders ? `<b class="nowrap">${uah(x.period.ad_sum)}</b><div class="small muted nowrap">${n0(x.period.ad_orders)} замовл.</div>` : '<span class="muted">0</span>'}</td>
            <td class="r ad-per" data-all="${x.id}">${allBy.has(x.id) ? allCell(allBy.get(x.id)) : '<span class="spinner"></span>'}</td>
            <td class="nowrap ad-rch" data-rch="${x.id}" title="Остання зміна ставки товарів кампанії. Клік — історія змін">${rchCell(x.rates_changed)}</td>
            <td>${badge(x.status)}</td>
            ${canEdit() ? `<td class="nowrap">${x.editable && x.status !== 'finished' ? `<button class="btn sm" data-cedit="${x.id}" title="Редагувати кампанію" aria-label="Редагувати кампанію">✎</button> ` : ''}<button class="btn sm" data-ccopy="${x.id}" title="Копія кампанії з товарами" aria-label="Копія кампанії">⧉</button> ${x.editable && x.status !== 'finished' ? `<button class="btn sm" data-cst="${x.id}" data-to="${x.status === 'active' ? 'paused' : 'active'}">${x.status === 'active' ? '⏸ Пауза' : '▶ Запустити'}</button> <button class="btn sm danger" data-cfin="${x.id}" title="Завершити кампанію назавжди (не пауза)">⏹ Завершити</button>` : ''}</td>` : ''}</tr>`).join('')}</tbody></table></div>`
          : `<div class="card empty">${st.status === 'exhausted' ? 'Сьогодні в жодній активній кампанії бюджет не закінчився.' : 'Кампаній у цьому статусі немає.'}</div>`}`;
      const byId = new Map(d.campaigns.map((x) => [String(x.id), x]));
      $$('[data-st]').forEach((b) => (b.onclick = () => { st.status = b.dataset.st; save(); viewList(); }));
      $$('.ad-sort').forEach((b) => (b.onclick = (e) => { e.stopPropagation(); const k = b.dataset.s; if (st.sort === k) st.dir = -st.dir; else { st.sort = k; st.dir = -1; } draw(); }));
      $$('[data-c]').forEach((tr) => (tr.onclick = () => { location.hash = `#/mpads/${tr.dataset.c}`; }));
      $$('[data-bud]').forEach((cell) => (cell.onclick = (e) => {
        e.stopPropagation();
        if ($('input', cell)) return;
        const k = byId.get(cell.dataset.bud);
        inlineEdit(cell, k.budget, (v) => saveBudget(k, v, viewList));
      }));
      // пауза / запуск — міняємо лише статус у рядку, без перезавантаження сторінки
      $$('[data-rch]').forEach((td) => (td.onclick = (e) => { e.stopPropagation(); histDialog(byId.get(td.dataset.rch)); }));
      $$('[data-cfin]').forEach((b) => (b.onclick = (e) => { e.stopPropagation(); const k = byId.get(b.dataset.cfin); campFinish(k, () => { k.status = 'finished'; draw(); }); }));
      $$('[data-cst]').forEach((b) => (b.onclick = (e) => { e.stopPropagation(); const k = byId.get(b.dataset.cst); const to = b.dataset.to; campStatus(k, to, () => { k.status = to; draw(); }); }));
      const money = { balance: d.balance, limit: d.limit };
      $$('[data-cedit]').forEach((b) => (b.onclick = (e) => { e.stopPropagation(); campDialog('edit', byId.get(b.dataset.cedit), { after: viewList }); }));
      $$('[data-ccopy]').forEach((b) => (b.onclick = (e) => { e.stopPropagation(); campDialog('copy', byId.get(b.dataset.ccopy), { money, after: viewList }); }));
      if ($('#adNew')) $('#adNew').onclick = () => campDialog('new', null, { campaigns: d.campaigns, money, after: viewList });
      $('#adHist').onclick = () => histDialog(null);
    };
    draw();
    fillPast(d.campaigns, (x) => x.id, {}, draw, () => my === gen && Boolean($('#adBody')));
    fillYest(d.campaigns, (x) => x.id, {}, draw, () => my === gen && Boolean($('#adBody')));
    // «Усі замовлення за період» — частинами, у фоні: сторінка вже показана, маршрут не чекає
    // (інакше після дорахунку app.js прокручує нагору — посеред того, як людина гортає)
    // після «Усі замовл.» (товари кампаній уже в кеші сервера) — загальна аналітика: усі замовлення магазину й товарів у рекламі
    fillAll(d, allBy, allCell, my).then(() => fillShop(d, my, (v) => { shop = v; draw(); }));
  }
  async function fillShop(d, my, set) {
    try {
      const r = await api('GET', `/api/mp/ads/shop-orders?${qs({ ids: d.campaigns.map((x) => x.id).join(',') })}`);
      if (my === gen) set(r);
    } catch { if (my === gen) set(null); }
  }
  async function fillAll(d, allBy, allCell, my) {
    const ids = d.campaigns.map((x) => x.id);
    for (let i = 0; i < ids.length; i += 6) {
      const part = ids.slice(i, i + 6);
      try {
        const r = await api('GET', `/api/mp/ads/campaign-orders?${qs({ ids: part.join(','), starts: part.map((id) => `${id}:${String(d.campaigns.find((x) => x.id === id)?.start || '').slice(0, 10)}`).join(',') })}`);
        for (const id of part) {
          allBy.set(id, r.campaigns[id]);
          const el = $(`[data-all="${id}"]`);
          if (!el || my !== gen) return; // сторінку вже змінили
          el.innerHTML = allCell(r.campaigns[id]);
        }
      } catch { part.forEach((id) => { allBy.set(id, null); const el = $(`[data-all="${id}"]`); if (el) el.innerHTML = '<span class="muted">—</span>'; }); }
    }
  }

  // ---------------------------------------------------------------- кампанія: товари
  async function viewCampaign(id) {
    const list = await shops();
    if (!list.some((s) => String(s.id) === String(st.account)) && list[0]) st.account = String(list[0].id);
    main.innerHTML = `${head(list)}<div id="adBody"><div class="card"><span class="spinner"></span> Завантажую товари кампанії…</div></div>`;
    wireHead(() => viewCampaign(id));
    const my = ++gen;
    let d;
    try { d = await api('GET', `/api/mp/ads/campaigns/${id}?${qs()}`); } catch (e) { $('#adBody').innerHTML = `<div class="alert bad">${esc(e.message)}</div><a class="btn" href="#/mpads">← До кампаній</a>`; return; }
    if (my !== gen) return;
    if (adStartIs(d.campaign.start, () => viewCampaign(id))) return;
    picked.clear();
    const k = d.campaign;
    // змінені, ще не збережені ставки: id оголошення → нова ставка; зберігаються всі разом кнопкою «Зберегти всі зміни»
    const edits = new Map();
    const changedN = () => [...edits].filter(([aid, v]) => Number(String(v).replace(',', '.')) !== Number(byAd.get(aid)?.rate)).length;
    const again = () => viewCampaign(id);
    const getters = { porders: (x) => x.period.p_sum ?? 0, dtoday: (x) => x.days?.today?.sum ?? 0, dyest: (x) => x.days?.yesterday?.sum ?? 0, d3: (x) => x.days?.d3?.sum ?? 0, pclicks: (x) => x.spend.period_clicks ?? null, drr: (x) => (x.period.p_sum > 0 && x.spend.period != null ? (x.spend.period / x.period.p_sum) * 100 : null), pcpo: (x) => (x.period.ad_orders > 0 && x.spend.period != null ? x.spend.period / x.period.ad_orders : null), reviews: (x) => x.reviews?.all ?? 0, rch: (x) => Date.parse((x.rate_hist || []).find((h) => h.prev != null)?.at || '') || null, start: (x) => Date.parse(x.start || 0) || 0, rate: (x) => x.rate, clicks: (x) => x.stat.clicks, money: (x) => x.stat.money, today: (x) => x.spend.today, yest: (x) => x.spend.yesterday, period: (x) => x.spend.period, ad: (x) => x.period.ad_sum, orders: (x) => x.period.sum, total: (x) => x.total?.sum ?? -1, cpo: (x) => (x.stat.orders ? x.stat.cpo : null) };
    const byAd = new Map(d.items.map((x) => [String(x.id), x]));
    let showFin = false;
    let showHid = false;
    // Прибрати товари зі списку сервісу; у Розетці — пауза / завершення / як є.
    const hideDialog = (ids) => {
      const list = ids.map((id) => byAd.get(String(id))).filter(Boolean);
      const anyActive = list.some((x) => x.status === 'active');
      const anyLive = list.some((x) => x.status !== 'finished');
      const m = modal(`Прибрати ${list.length} ${list.length === 1 ? 'товар' : 'товари'} з сервісу`, `<form class="form-stack" id="adHF">
          <div class="small">${list.slice(0, 5).map((x) => `• ${esc(x.name)}`).join('<br>')}${list.length > 5 ? `<br>… і ще ${list.length - 5}` : ''}</div>
          <div class="small muted">Товари зникнуть зі списку кампанії в сервісі й не рахуватимуться в підсумках. Повернути можна будь-коли («Прибрані» над таблицею).</div>
          ${anyLive ? `<fieldset class="ad-cfrom"><legend class="small muted">Що зробити в Розетці</legend>
            ${anyActive ? '<label><input type="radio" name="rz" value="pause" checked> Поставити на паузу</label>' : ''}
            <label><input type="radio" name="rz" value="complete"> Завершити рекламу (товар прибереться з кампанії в Розетці)</label>
            <label><input type="radio" name="rz" value="" ${anyActive ? '' : 'checked'}> Нічого не змінювати</label></fieldset>` : ''}</form>`,
      { footer: '<button class="btn" data-close>Скасувати</button><button class="btn danger solid" id="adHGo">Прибрати</button>' });
      $('#adHGo', m.el).onclick = async (e) => {
        const btn0 = e.currentTarget; btn0.disabled = true;
        const rz = $('#adHF', m.el).rz?.value ?? '';
        try {
          const r = await api('POST', '/api/mp/ads/hide', { account: st.account, campaign: k.id, ids: list.map((x) => x.id), rozetka: rz });
          m.close();
          toast(`Прибрано: ${r.done.length}${r.failed.length ? `, не вдалося: ${r.failed.length}` : ''}`, Boolean(r.failed.length));
          picked.clear(); again();
        } catch (er) { toast(er.message, true); btn0.disabled = false; }
      };
    };
    // busy — людина щось редагує або вибирає: не перемальовуємо сторінку під руками
    const busyNow = () => edits.size > 0 || picked.size > 0 || Boolean(document.querySelector('.modal-bg'));
    const waitAdded = () => {
      const n = waiting(d).length;
      if (!n) { if (st.wait?.campaign === String(k.id)) st.wait = null; return; }
      if (st.wait.tries >= WAIT_S.length) return;
      setTimeout(async () => {
        if (my !== gen || !$('#adBody') || !st.wait) return;
        if (busyNow()) return waitAdded();
        st.wait.tries++;
        const f = await api('GET', `/api/mp/ads/campaigns/${id}?${qs()}`).catch(() => null);
        if (my !== gen || !$('#adBody') || !st.wait) return;
        if (f && waiting(f).length < n && !busyNow()) return again();
        if (st.wait.tries >= WAIT_S.length) { if (!busyNow()) draw(); return; }
        waitAdded();
      }, WAIT_S[st.wait.tries] * 1000);
    };
    const draw = () => {
      const cur = { sort: st.isort, dir: st.idir };
      // Прибрані в сервісі й завершені в Розетці — сховані (перемикачі над таблицею); підсумки — лише по видимих.
      const finN = d.items.filter((x) => x.status === 'finished' && !x.hidden).length;
      const hidN = d.items.filter((x) => x.hidden).length;
      const items = sorted(d.items.filter((x) => (x.hidden ? showHid : x.status !== 'finished' || showFin)), st.isort, st.idir, getters);
      const editable = items.filter((x) => x.editable && x.status !== 'finished');
      // ---- варіант «Групи колонок»: головне за період + висновок; деталі за весь час — за перемикачем
      const det = detOn();
      const pclk = (x) => x.spend.period_clicks ?? null;
      const drrOf = (x) => (x.period.ad_sum > 0 && x.spend.period != null ? (x.spend.period / x.period.ad_sum) * 100 : null);
      const cpoOf = (x) => (x.period.ad_orders > 0 && x.spend.period != null ? x.spend.period / x.period.ad_orders : null);
      const pct = (v) => (v == null ? '—' : `${nf.format(Math.round(v * 10) / 10)} %`);
      const verdict = (x) => {
        if (x.status === 'finished') return ['gr', 'Завершена', 'Реклама товару завершена'];
        if (x.status !== 'active') return ['gr', 'На паузі', 'Реклама товару призупинена'];
        if (x.spend.period == null) return ['gr', '—', 'Ще немає витрат за період'];
        const drr = drrOf(x);
        if (x.period.ad_orders > 0) {
          if (drr <= 5) return ['ok', 'Окупається — можна +10 %', `ДРР ${pct(drr)}: витрати набагато менші за продажі — можна підняти ставку, щоб отримати більше показів`];
          if (drr <= 10) return ['ok', 'Окупається', `ДРР ${pct(drr)} — до 10 %`];
          const all = x.period.p_sum > 0 ? (x.spend.period / x.period.p_sum) * 100 : null; // ДРР від усіх замовлень товару за період
          if (all != null && all <= 10) return ['warn', `Стежити — від усіх ${pct(all)}`, `ДРР з реклами ${pct(drr)}, але від усіх замовлень товару за період — ${pct(all)}: реклама, ймовірно, допомагає й іншим продажам`];
          if (drr <= 20) return ['warn', 'ДРР 10–20 % — стежити', `ДРР ${pct(drr)}`];
          return ['bad', 'Дорого — знизити ставку', `ДРР ${pct(drr)} — понад 20 %`];
        }
        if (x.price > 0 && x.spend.period >= x.price * 0.1) return ['bad', 'Дорого без продажів', `Витрачено ${uah(x.spend.period)} — понад 10 % ціни товару, а продажів з реклами немає`];
        const c = pclk(x);
        if (c == null || c < 30) return ['warn', `Мало даних${c != null ? ` — ${n0(c)} кл.` : ''}`, 'Для висновку потрібно хоча б 30 кліків за період'];
        return ['warn', 'Кліки є, продажів немає', `${n0(c)} кліків без продажу — перевірте ціну, фото й відгуки`];
      };
      const sumBy = (f) => items.reduce((t, x) => t + (f(x) || 0), 0);
      // той самий товар може бути в кампанії кількома оголошеннями (напр. старе завершене + нове) — замовлення товару рахуємо один раз
      const uniq = [...new Map(items.map((x) => [x.item_id, x])).values()];
      const sumU = (f) => uniq.reduce((t, x) => t + (f(x) || 0), 0);
      const known = items.filter((x) => x.spend.period != null);
      const spendP = known.length ? sumBy((x) => x.spend.period) : null;
      const adN = sumU((x) => x.period.ad_orders);
      const adS = sumU((x) => x.period.ad_sum);
      const drrK = spendP != null && adS > 0 ? (spendP / adS) * 100 : null;
      const drrC = k.spend.period != null && adS > 0 ? (k.spend.period / adS) * 100 : null;
      // ДРР від усіх замовлень за період (основний) і від замовлень з реклами (дрібно)
      const pS = sumU((x) => x.period.p_sum);
      const drrP = k.spend.period != null && pS > 0 ? (k.spend.period / pS) * 100 : null;
      const drrPK = spendP != null && pS > 0 ? (spendP / pS) * 100 : null;
      const drrAllOf = (x) => (x.period.p_sum > 0 && x.spend.period != null ? (x.spend.period / x.period.p_sum) * 100 : null);
      const drrCell = (all, ad) => `<b class="${drrCls(all)}">${pct(all)}</b><div class="small muted" title="Від замовлень, які Розетка зарахувала рекламі">з реклами ${pct(ad)}</div>`;
      const noSale = known.filter((x) => !x.period.ad_orders);
      const noSaleSum = noSale.reduce((t, x) => t + x.spend.period, 0);
      const clkKnown = items.some((x) => pclk(x) != null);
      const revCell = (x) => (x.reviews === undefined ? '<span class="spinner" title="Завантажую відгуки з Розетки…"></span>' : x.reviews === null ? '<span class="muted">—</span>'
        : `<b>${x.reviews.all}</b>${x.reviews.avg ? `<div class="small">★ ${nf.format(x.reviews.avg)}</div>` : ''}`);
      // Замовлення: сума — великим, кількість — малим під нею
      const ordCell = (n, sum) => (n ? `<b class="nowrap">${uah(sum)}</b><div class="small muted nowrap">${n0(n)} замовл.</div>` : '<span class="muted">0</span>');
      const dayCell = (v) => ordCell(v?.orders, v?.sum);
      const revAll = uniq.filter((x) => x.reviews);
      const revN = revAll.reduce((t, x) => t + x.reviews.all, 0);
      const revAvg = revN ? revAll.reduce((t, x) => t + (x.reviews.avg || 0) * x.reviews.all, 0) / revAll.reduce((t, x) => t + (x.reviews.avg ? x.reviews.all : 0), 0) : null;
      // «Усі замовлення за період» — від дати «з» (p_*), а не «від старту реклами» (orders/sum — окрема колонка)
      const ordN = sumU((x) => x.period.p_orders);
      const ordS = sumU((x) => x.period.p_sum);
      const drrAll = k.spend.period != null && ordS > 0 ? (k.spend.period / ordS) * 100 : null;
      const dSum = (key) => ({ orders: sumU((x) => x.days?.[key]?.orders), sum: sumU((x) => x.days?.[key]?.sum) });
      const totCell = (x) => (x.total === undefined ? '<span class="spinner" title="Рахую замовлення за весь час…"></span>' : x.total === null ? '<span class="muted">—</span>' : ordCell(x.total.orders, x.total.sum));
      const cb = canEdit() ? 1 : 0;
      const tw = (n) => (n === 1 ? 'товар' : n >= 2 && n <= 4 ? 'товари' : 'товарів');
      // фонове дозавантаження перемальовує таблицю — не губимо поле ставки, яке зараз редагують
      const act = document.activeElement?.dataset?.redit ? { id: document.activeElement.dataset.redit, a: document.activeElement.selectionStart, b: document.activeElement.selectionEnd } : null;
      const wn = waiting(d).length;
      $('#adBody').innerHTML = `${wn ? `<div class="alert info" id="adWait" role="status">${waitHtml(wn)}</div>` : ''}
        <div class="head-row" style="margin-top:4px"><h3 style="margin:0">${esc(k.title)} ${badge(k.status)} <span class="small muted" style="font-weight:400">реклама ${dd(k.start)} – ${dd(k.end)} · бюджет ${uah(k.budget)}/день${k.left_today != null && k.status === 'active' ? ` · ${k.left_today <= 0 ? `<span class="ad-r" title="${exhTitle(k.exhausted)}">${exhText(k.exhausted)}</span>` : `залишок ${uah(k.left_today)}`}` : ''}</span></h3>
          <div class="btn-row">${canEdit() && k.status !== 'finished' ? `<button class="btn" id="adCEd">✎ Редагувати</button><button class="btn" id="adBud">Бюджет</button><button class="btn primary" id="adAddG">+ Додати товари</button><button class="btn" id="adCst">${k.status === 'active' ? '⏸ Призупинити' : '▶ Запустити'}</button><button class="btn danger" id="adCfin" title="Завершити кампанію назавжди (не пауза)">⏹ Завершити</button>` : ''}<button class="btn" id="adHistC">🕘 Історія змін</button><a class="btn" href="#/mpads">← До кампаній</a></div></div>
        <div class="ad-kpi">
          <div class="mp-box ad-perbox"><div class="mp-cap">Витрати за період</div><b>${k.spend.period == null ? '—' : uah(k.spend.period)}</b><div class="small muted">сьогодні ${k.spend.today == null ? '—' : uah(k.spend.today)} · вчора ${yCell(k)}</div></div>
          <div class="mp-box ad-perbox"><div class="mp-cap">З реклами за період</div><b>${n0(adN)} · ${uah(adS)}</b>${notSale(d.ad_not_sale) || '<div class="small muted">лише продажі</div>'}</div>
          <div class="mp-box ad-perbox" title="ДРР — частка рекламних витрат у продажах: витрати за період ÷ сума всіх замовлень товарів за період × 100 %. Дрібно — від замовлень, які Розетка зарахувала рекламі. До 10 % — добре, 10–20 % — стежити, понад 20 % — дорого."><div class="mp-cap">ДРР ⓘ</div><b class="${drrCls(drrP)}">${pct(drrP)}</b><div class="small muted">${k.spend.period != null && pS > 0 ? `${uah(k.spend.period)} ÷ ${uah(pS)}` : 'витрати ÷ усі замовлення'} · з реклами ${pct(drrC)}</div></div>
          <div class="mp-box ad-perbox" title="Усі наші замовлення товарів кампанії за обраний період: виконані, у дорозі, в обробці — не лише ті, що Розетка зарахувала рекламі. ДРР від усіх = витрати ÷ сума всіх замовлень."><div class="mp-cap">Усі замовлення за період</div><b>${n0(ordN)} · ${uah(ordS)}</b><div class="small muted">ДРР від усіх: <span class="${drrCls(drrAll)}">${pct(drrAll)}</span>${ordN ? ` · з реклами ${Math.round((adN / ordN) * 100)} %` : ''}</div></div>
          <div class="mp-box ad-perbox"><div class="mp-cap">Ціна замовлення</div><b>${k.spend.period != null && adN > 0 ? uah(k.spend.period / adN) : '—'}</b><div class="small muted" title="Дані Розетки за весь час кампанії — з усіма статусами, разом зі скасованими й не забраними">Розетка за весь час: ${k.stat.orders} замовл. · CPO ${k.stat.orders ? uah(k.stat.cpo) : '—'}</div></div>
          <div class="mp-box"><div class="mp-cap">Кліки · CTR · CPC <span class="small">(весь час)</span></div><b>${n0(k.stat.clicks)} · ${ctr(k.stat)} · ${n2(k.stat.cpc)} ₴</b><div class="small muted">покази ${n0(k.stat.views)} · витрати ${uah(k.stat.money)}</div></div>
          <div class="mp-box" title="Відгуки на картках товарів Розетки за весь час"><div class="mp-cap">Відгуки</div><b>${items.some((x) => x.reviews === undefined) ? '<span class="spinner"></span>' : `${n0(revN)}${revAvg ? ` · ★ ${nf.format(Math.round(revAvg * 10) / 10)}` : ''}`}</b><div class="small muted">${revAll.filter((x) => !x.reviews.all).length} ${tw(revAll.filter((x) => !x.reviews.all).length)} без відгуків</div></div>
          <div class="mp-box"><div class="mp-cap">Без продажів за період</div><b class="${noSaleSum > 0 ? 'ad-r' : ''}">${known.length ? uah(noSaleSum) : '—'}</b><div class="small muted">${noSale.length} ${tw(noSale.length)} з ${items.length}${spendP ? ` · ${Math.round((noSaleSum / spendP) * 100)} % витрат` : ''}</div></div>
        </div>
        ${d.adOrdersError ? `<div class="alert warn small">Замовлення з реклами за період не завантажились: ${esc(d.adOrdersError)}</div>` : ''}
        ${canEdit() ? `<div class="ad-bulk ad-savebar" id="adSave" ${changedN() ? '' : 'hidden'}><b>Змінено ставок: <span id="adSaveN">${changedN()}</span></b><span class="small">— ще не збережено в Розетці</span><span style="flex:1"></span>
          <button class="btn sm" id="adSaveX">Скасувати зміни</button><button class="btn sm primary" id="adSaveGo">Зберегти всі зміни</button></div>` : ''}
        ${canEdit() ? `<div class="ad-bulk" id="adBulk" ${picked.size ? '' : 'hidden'}>
          <b>Обрано: <span id="adN">${picked.size}</span></b><button class="btn sm" id="adClr" aria-label="Зняти вибір">✕</button><span style="flex:1"></span>
          <button class="btn sm" data-bk="rate">✎ Встановити ставку…</button><button class="btn sm" data-bk="m10">Ставка −10%</button><button class="btn sm" data-bk="p10">Ставка +10%</button><button class="btn sm" data-bk="pct">± %…</button>
          <button class="btn sm" data-bk="active">▶ Запустити</button><button class="btn sm" data-bk="paused">⏸ Призупинити</button><button class="btn sm danger" data-bk="complete">⏹ Завершити рекламу</button><button class="btn sm danger" data-bk="hide">🗑 Прибрати з сервісу</button></div>` : ''}
        <div class="ad-tools"><span class="small muted">Сині й зелені колонки — за період ${dd(d.period.from)}–${dd(d.period.to)}; замовлення — лише продажі (виконані, у дорозі, в обробці).</span>
          <span class="ad-sw" role="group" aria-label="Які товари показувати">${finN ? `<button class="chip ${showFin ? 'on' : ''}" data-fin>Завершені в Розетці (${finN})</button>` : ''}${hidN ? `<button class="chip ${showHid ? 'on' : ''}" data-hid>Прибрані (${hidN})</button>` : ''}</span>
          <span class="ad-sw" role="group" aria-label="Які колонки показувати"><button class="chip ${det ? '' : 'on'}" data-det="0">Лише головне</button><button class="chip ${det ? 'on' : ''}" data-det="1">+ Деталі за весь час</button></span></div>
        <div class="table-wrap"><table class="list ad-table ad-v1"><thead>
          <tr class="ad-gh"><th colspan="${5 + cb}">Товар</th>${det ? '<th colspan="8" class="ad-sep">За весь час кампанії (Розетка)</th>' : ''}<th colspan="5" class="ad-per ad-sep">Реклама за період</th><th colspan="4" class="ad-res ad-sep">Замовлення</th><th colspan="3" class="ad-day ad-sep">Замовлення по днях</th><th class="ad-sep">Висновок</th></tr>
          <tr>${cb ? `<th><input type="checkbox" id="adAll" aria-label="Обрати всі" ${editable.length && editable.every((x) => picked.has(x.id)) ? 'checked' : ''}></th>` : ''}
          <th>Назва</th>${th('rate', 'Ставка', cur)}${th('rch', 'Зміна<br><span class="small">ставки</span>', cur)}${th('reviews', 'Відгуки', cur)}<th>Статус</th>
          ${det ? `${th('start', 'Період дії', cur, 'ad-sep')}<th class="r">Покази</th>${th('clicks', 'Кліки', cur)}<th class="r">CTR</th><th class="r">CPC</th>${th('money', 'Витрати', cur)}<th class="r" title="Дані Розетки за весь час — з усіма статусами, разом зі скасованими й не забраними">Замовл.</th>${th('cpo', 'CPO', cur)}` : ''}
          ${th('period', 'Витрати', cur, 'r ad-per ad-sep')}${th('porders', 'Замовлення<br><span class="small">усі за період</span>', cur, 'r ad-per')}${th('pclicks', 'Кліки', cur, 'r ad-per')}${th('yest', 'Сьогодні<br><span class="small">/ вчора</span>', cur, 'r ad-per')}${th('drr', 'ДРР<br><span class="small">від усіх</span>', cur, 'r ad-per')}
          ${th('ad', 'З реклами', cur, 'r ad-res ad-sep')}${th('pcpo', 'CPO', cur, 'r ad-res')}${th('orders', 'Від старту<br><span class="small">реклами</span>', cur, 'r ad-res')}${th('total', 'За весь<br><span class="small">час</span>', cur, 'r ad-res')}
          ${th('dtoday', 'Сьогодні', cur, 'r ad-day ad-sep')}${th('dyest', 'Вчора', cur, 'r ad-day')}${th('d3', '3 дні', cur, 'r ad-day')}
          <th class="ad-sep">&nbsp;</th></tr></thead>
        <tbody>${items.map((x) => { const ed = canEdit() && x.editable && x.status !== 'finished'; const [vc, vt, vh] = verdict(x); const drr = drrOf(x); const cpo = cpoOf(x); return `<tr class="${picked.has(x.id) ? 'ad-picked' : ''}">
          ${cb ? `<td>${ed ? `<input type="checkbox" data-pick="${x.id}" aria-label="Обрати товар" ${picked.has(x.id) ? 'checked' : ''}>` : ''}</td>` : ''}
          <td><div class="ad-item">${x.photo ? `<img src="${esc(x.photo)}" alt="" loading="lazy">` : ''}<div><a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.name)}</a>
            <div class="small muted">${uah(x.price)}${x.price_old > x.price ? ` <s>${uah(x.price_old)}</s>` : ''}${x.stock != null ? ` · склад ${x.stock}` : ''} · з ${dd(x.start)}${x.article ? ` · ${esc(x.article)}` : ''}</div></div></div></td>
          <td class="r nowrap" ${ed ? `data-rate="${x.id}"` : ''} title="${esc(rateTip(x, ed))}">${ed && edits.has(String(x.id)) ? `<input class="ad-redit" data-redit="${x.id}" inputmode="decimal" value="${esc(edits.get(String(x.id)))}" aria-label="Нова ставка">`
    : `<b class="${ed ? 'ad-ed' : ''}">${n2(x.rate)}</b>`}${(x.rate_hist || []).some((h) => h.prev != null) ? ' <span class="ad-rh" aria-hidden="true">🕘</span>' : ''}<div class="small muted">${edits.has(String(x.id)) ? `було ${n2(x.rate)} · ` : ''}мін. ${n2(x.rate_min)}</div></td>
          <td class="nowrap ad-rch" data-rhist="${x.id}" title="Клік — уся історія ставки товару">${rateChgCell(x)}</td>
          <td class="r nowrap" title="Відгуки на картці товару Розетки за весь час">${revCell(x)}</td>
          <td>${badge(x.status)}${stockTag(x)}${x.hidden ? `<div class="small muted">прибрано</div>${canEdit() ? `<button class="btn sm" data-unhide="${x.id}" title="Повернути в список сервісу">↩ Повернути</button>` : ''}` : x.status === 'finished' && canEdit() ? `<div><button class="btn sm" data-hide1="${x.id}" title="Прибрати зі списку сервісу">🗑</button></div>` : ''}${ed && ['active', 'paused'].includes(x.status) ? `<div><button class="btn sm" data-ist="${x.id}" data-to="${x.status === 'active' ? 'paused' : 'active'}" aria-label="${x.status === 'active' ? 'Призупинити' : 'Запустити'}">${x.status === 'active' ? '⏸' : '▶'}</button></div>` : ''}</td>
          ${det ? `<td class="nowrap small ad-sep">з ${dd(x.start)}<div class="muted">до ${dd(x.end)}</div></td><td class="r">${n0(x.stat.views)}</td><td class="r">${n0(x.stat.clicks)}</td><td class="r">${ctr(x.stat)}</td><td class="r">${n2(x.stat.cpc)}</td><td class="r nowrap">${uah(x.stat.money)}</td><td class="r">${x.stat.orders}</td><td class="r">${x.stat.orders ? n2(x.stat.cpo) : '—'}</td>` : ''}
          <td class="r nowrap ad-per ad-sep"><b>${perCell(x)}</b></td><td class="r ad-per" title="Усі наші замовлення товару за обраний період (лише продажі), не лише з реклами">${ordCell(x.period.p_orders, x.period.p_sum)}</td><td class="r ad-per">${pclk(x) == null ? '<span class="muted">—</span>' : n0(pclk(x))}</td>
          <td class="r nowrap ad-per small">${todayCell(x)}<div class="muted">${yCell(x)}</div></td><td class="r nowrap ad-per">${drrCell(drrAllOf(x), drr)}</td>
          <td class="r ad-res ad-sep">${ordCell(x.period.ad_orders, x.period.ad_sum)}</td>
          <td class="r nowrap ad-res">${cpo == null ? '—' : uah(cpo)}${cpo != null && x.price ? `<div class="small muted">${pct((cpo / x.price) * 100)} ціни</div>` : ''}</td>
          <td class="r ad-res" title="Усі наші замовлення товару (лише продажі) з ${dd(x.since || d.period.from)}">${ordCell(x.period.orders, x.period.sum)}</td>
          <td class="r ad-res" title="Усі наші замовлення товару за весь час, що є в сервісі${totalFrom ? ` (з ${dd(totalFrom)})` : ''}">${totCell(x)}</td>
          <td class="r ad-day ad-sep" title="Усі замовлення товару сьогодні (лише продажі)">${dayCell(x.days?.today)}</td><td class="r ad-day" title="Усі замовлення товару вчора">${dayCell(x.days?.yesterday)}</td><td class="r ad-day" title="Усі замовлення товару за 3 дні: сьогодні й 2 попередні">${dayCell(x.days?.d3)}</td>
          <td class="ad-sep"><span class="ad-v ${vc}" title="${esc(vh)}">${esc(vt)}</span></td>
        </tr>`; }).join('')}</tbody>
        <tfoot><tr class="ad-sum">${cb ? '<td></td>' : ''}<td>Разом · ${items.length} ${tw(items.length)}</td><td></td><td></td><td class="r">${n0(revN)}</td><td></td>
          ${det ? `<td class="ad-sep"></td><td class="r">${n0(sumBy((x) => x.stat.views))}</td><td class="r">${n0(sumBy((x) => x.stat.clicks))}</td><td></td><td></td><td class="r nowrap">${uah(sumBy((x) => x.stat.money))}</td><td class="r">${n0(sumBy((x) => x.stat.orders))}</td><td></td>` : ''}
          <td class="r nowrap ad-per ad-sep">${spendP == null ? '—' : uah(spendP)}</td><td class="r ad-per">${ordCell(sumU((x) => x.period.p_orders), sumU((x) => x.period.p_sum))}</td><td class="r ad-per">${clkKnown ? n0(sumBy(pclk)) : '—'}</td>
          <td class="r nowrap ad-per small">${uah(sumBy((x) => x.spend.today))}<div class="muted">${uah(sumBy((x) => x.spend.yesterday))}</div></td><td class="r nowrap ad-per">${drrCell(drrPK, drrK)}</td>
          <td class="r ad-res ad-sep">${ordCell(adN, adS)}</td><td class="r nowrap ad-res">${spendP != null && adN ? uah(spendP / adN) : '—'}</td>
          <td class="r ad-res">${ordCell(sumU((x) => x.period.orders), sumU((x) => x.period.sum))}</td><td class="r ad-res">${uniq.every((x) => x.total) ? ordCell(sumU((x) => x.total.orders), sumU((x) => x.total.sum)) : ''}</td>
          <td class="r ad-day ad-sep">${dayCell(dSum('today'))}</td><td class="r ad-day">${dayCell(dSum('yesterday'))}</td><td class="r ad-day">${dayCell(dSum('d3'))}</td><td class="ad-sep"></td></tr></tfoot></table></div>
        <div class="small muted" style="margin-top:6px">Висновок: ДРР до 10 % — окупається (до 5 % — можна підняти ставку), 10–20 % — стежити, понад 20 % — дорого (але якщо ДРР від усіх замовлень товару до 10 % — «стежити»); без продажів і витрати понад 10 % ціни товару — дорого; менше 30 кліків за період — мало даних.</div>`;
      $$('[data-det]').forEach((b) => (b.onclick = () => { detSet(b.dataset.det === '1'); draw(); }));
      if ($('[data-fin]')) $('[data-fin]').onclick = () => { showFin = !showFin; draw(); };
      if ($('[data-hid]')) $('[data-hid]').onclick = () => { showHid = !showHid; draw(); };
      $$('[data-unhide]').forEach((b) => (b.onclick = async () => {
        try { await api('POST', '/api/mp/ads/hide', { account: st.account, campaign: k.id, ids: [Number(b.dataset.unhide)], back: true }); toast('Товар повернуто в список'); again(); } catch (er) { toast(er.message, true); }
      }));
      $$('[data-hide1]').forEach((b) => (b.onclick = () => hideDialog([Number(b.dataset.hide1)])));

      $$('.ad-sort').forEach((b) => (b.onclick = () => { const key = b.dataset.s; if (st.isort === key) st.idir = -st.idir; else { st.isort = key; st.idir = -1; } draw(); }));
      if ($('#adCEd')) $('#adCEd').onclick = () => campDialog('edit', k, { after: again });
      $('#adHistC').onclick = () => histDialog(k);
      $$('[data-rhist]').forEach((td) => (td.onclick = () => rateHistDialog(byAd.get(td.dataset.rhist))));
      if ($('#adWaitGo')) $('#adWaitGo').onclick = () => { st.wait.tries = 0; again(); };
      if ($('#adAddG')) $('#adAddG').onclick = () => goodsDialog(k, again);
      if ($('#adBud')) $('#adBud').onclick = () => askNumber(`Бюджет на день — «${k.title}»`, 'Бюджет на день, грн', k.budget, 'Ставка жодного товару не може бути більшою за бюджет на день.', (v) => saveBudget(k, v, again));
      if ($('#adCfin')) $('#adCfin').onclick = () => campFinish(k, () => { k.status = 'finished'; draw(); });
      if ($('#adCst')) $('#adCst').onclick = () => { const to = k.status === 'active' ? 'paused' : 'active'; campStatus(k, to, () => { k.status = to; draw(); }); };
      // ставка: клік — поле; зміни копляться й зберігаються всі разом (без перезавантаження після кожної)
      const saveBar = () => { const bar = $('#adSave'); if (bar) { const n = changedN(); bar.hidden = !n; $('#adSaveN').textContent = n; } };
      const wireEdit = (inp) => {
        const aid = inp.dataset.redit;
        const x = byAd.get(aid);
        inp.oninput = () => { edits.set(aid, inp.value.trim()); saveBar(); };
        inp.onclick = (e) => e.stopPropagation();
        inp.onblur = () => { const v = Number(inp.value.trim().replace(',', '.')); if (v === Number(x.rate)) { edits.delete(aid); saveBar(); } };
        inp.onkeydown = (e) => {
          if (e.key === 'Escape') { edits.delete(aid); draw(); }
          if (e.key === 'Enter') { e.preventDefault(); const all = $$('[data-rate]'); const i = all.findIndex((c) => c.dataset.rate === aid); all[i + 1]?.click(); if (!all[i + 1]) inp.blur(); }
        };
      };
      $$('[data-redit]').forEach(wireEdit);
      $$('[data-rate]').forEach((cell) => (cell.onclick = () => {
        if ($('input', cell)) return;
        const x = byAd.get(cell.dataset.rate);
        edits.set(String(x.id), String(x.rate));
        draw();
        const inp = $(`[data-redit="${x.id}"]`);
        if (inp) { inp.focus(); inp.select(); }
      }));
      if (act) { const inp = $(`[data-redit="${act.id}"]`); if (inp) { inp.focus(); try { inp.setSelectionRange(act.a, act.b); } catch { /* */ } } }
      if ($('#adSaveX')) $('#adSaveX').onclick = () => { edits.clear(); draw(); };
      if ($('#adSaveGo')) $('#adSaveGo').onclick = async (e) => {
        const btn = e.currentTarget;
        const changed = [...edits].map(([aid, v]) => [aid, Number(String(v).replace(',', '.'))]).filter(([aid, v]) => v !== Number(byAd.get(aid)?.rate));
        const bad = changed.find(([, v]) => !(v > 0));
        if (bad) { toast(`Ставка «${byAd.get(bad[0])?.name || bad[0]}» — вкажіть число більше за 0.`, true); return; }
        if (!changed.length) { edits.clear(); draw(); return; }
        btn.disabled = true;
        btn.textContent = 'Зберігаю…';
        let done = 0; const failed = []; const notes = [];
        try {
          let left = changed;
          for (let round = 0; round < 3 && left.length; round++) {
            const retry = [];
            for (let i = 0; i < left.length; i += 30) {
              const part = left.slice(i, i + 30);
              const r = await api('POST', '/api/mp/ads/items-bulk', { account: st.account, campaign: k.id, rates: Object.fromEntries(part) });
              done += r.done.length; notes.push(...(r.notes || []));
              for (const f of r.failed) { if (f.retry) retry.push(part.find(([aid]) => Number(aid) === Number(f.id))); else failed.push(f); }
              // що не встигли (ліміт запитів) — у наступне коло
              const touched = new Set([...r.done, ...r.failed.map((f) => f.id)].map(Number));
              retry.push(...part.filter(([aid]) => !touched.has(Number(aid))));
            }
            left = retry.filter(Boolean);
          }
          failed.push(...left.map(([aid]) => ({ id: aid, error: 'не встигли — натисніть «Зберегти» ще раз' })));
        } catch (er) { toast(er.message, true); btn.disabled = false; btn.textContent = 'Зберегти всі зміни'; return; }
        toast(`Ставки збережено: ${done} з ${changed.length}`);
        if (failed.length || notes.length) {
          const name = (fid) => byAd.get(String(fid))?.name || fid;
          modal('Результат збереження ставок', `<div class="small">${failed.map((f) => `<div class="ad-r">${esc(name(f.id))}: ${esc(f.error)}</div>`).join('')}${notes.map((n) => `<div class="muted">${esc(n)}</div>`).join('')}</div>`,
            { footer: '<button class="btn primary" data-close>Зрозуміло</button>' });
        }
        edits.clear();
        again();
      };
      $$('[data-ist]').forEach((b) => (b.onclick = async () => {
        const x = byAd.get(b.dataset.ist);
        const pause = b.dataset.to === 'paused';
        if (!(await confirmDanger(pause ? 'Призупинити рекламу товару?' : 'Запустити рекламу товару?', esc(x.name), pause ? 'Призупинити' : 'Запустити'))) return;
        try { await api('POST', `/api/mp/ads/items/${x.id}`, { account: st.account, campaign: k.id, status: b.dataset.to }); toast(pause ? 'Рекламу товару призупинено' : 'Рекламу товару запущено'); x.status = b.dataset.to; draw(); }
        catch (er) { toast(er.message, true); }
      }));
      // вибір галочками і групові дії (як «Редагувати обрані оголошення» в Розетці)
      const sync = () => { const bar = $('#adBulk'); if (bar) { bar.hidden = !picked.size; $('#adN').textContent = picked.size; } };
      $$('[data-pick]').forEach((cb) => (cb.onchange = () => { const v = Number(cb.dataset.pick); if (cb.checked) picked.add(v); else picked.delete(v); cb.closest('tr').classList.toggle('ad-picked', cb.checked); sync(); }));
      if ($('#adAll')) $('#adAll').onchange = (e) => { for (const x of editable) { if (e.target.checked) picked.add(x.id); else picked.delete(x.id); } draw(); };
      if ($('#adClr')) $('#adClr').onclick = () => { picked.clear(); draw(); };
      const bulk = async (body, label, local = null) => {
        const ids = [...picked];
        let done = 0; const failed = []; const notes = []; const doneIds = [];
        for (let i = 0; i < ids.length; i += 30) {
          const r = await api('POST', '/api/mp/ads/items-bulk', { account: st.account, campaign: k.id, ids: ids.slice(i, i + 30), ...body });
          done += r.done.length; doneIds.push(...r.done); failed.push(...r.failed); notes.push(...(r.notes || []));
        }
        toast(`${label}: ${done} з ${ids.length}`);
        if (failed.length || notes.length) {
          const name = (fid) => byAd.get(String(fid))?.name || fid;
          modal('Результат групової зміни', `<div class="small">${failed.map((f) => `<div class="ad-r">${esc(name(f.id))}: ${esc(f.error)}</div>`).join('')}${notes.map((n) => `<div class="muted">${esc(n)}</div>`).join('')}</div>`,
            { footer: '<button class="btn primary" data-close>Зрозуміло</button>' });
        }
        picked.clear();
        if (local) { local(doneIds); draw(); } else again();
      };
      $$('[data-bk]').forEach((b) => (b.onclick = async () => {
        const kind = b.dataset.bk;
        const n = picked.size;
        try {
          if (kind === 'rate') return askNumber(`Ставка для ${n} товарів`, 'Нова ставка за клік, грн', '', `Однакова для всіх обраних. Нижчу за мінімальну Розетки піднімемо до мінімальної; вищу за бюджет кампанії (${uah(k.budget)}) — обмежимо.`, (v) => bulk({ rate: v }, 'Ставку змінено'));
          if (kind === 'pct') return askNumber(`Змінити ставку ${n} товарів на %`, 'На скільки відсотків (напр. 15 або −20)', '', 'Від поточної ставки кожного товару.', (v) => bulk({ pct: v }, 'Ставки змінено'));
          if (kind === 'm10' || kind === 'p10') return await bulk({ pct: kind === 'p10' ? 10 : -10 }, kind === 'p10' ? 'Ставки +10%' : 'Ставки −10%');
          if (kind === 'hide') return hideDialog([...picked]);
          if (kind === 'complete') {
            if (!(await confirmDanger(`Завершити рекламу ${n} товарів?`, 'Товари приберуться з кампанії (статистика лишиться). Повернути — лише додавши товар знову.', 'Завершити'))) return;
            return await bulk({ complete: true }, 'Рекламу завершено');
          }
          const pause = kind === 'paused';
          if (!(await confirmDanger(pause ? `Призупинити рекламу ${n} товарів?` : `Запустити рекламу ${n} товарів?`, 'Зміна піде в кабінет Розетки одразу.', pause ? 'Призупинити' : 'Запустити'))) return;
          await bulk({ status: kind }, pause ? 'Призупинено' : 'Запущено', (ids) => ids.forEach((aid) => { const x = byAd.get(String(aid)); if (x) x.status = kind; }));
        } catch (er) { toast(er.message, true); }
      }));
    };
    draw();
    waitAdded();
    fillPast(d.items, (x) => x.item_id, { campaign: k.id }, draw, () => my === gen && Boolean($('#adBody')));
    fillReviews(d.items, draw, () => my === gen && Boolean($('#adBody')));
    fillTotal(d.items, draw, () => my === gen && Boolean($('#adBody')));
    fillYest([k], (x) => x.id, {}, draw, () => my === gen && Boolean($('#adBody')));
    fillYest(d.items, (x) => x.item_id, { campaign: k.id }, draw, () => my === gen && Boolean($('#adBody')));
  }

  return { viewMpAds: (id) => (id ? viewCampaign(id) : viewList()).catch((e) => toast(e.message, true)) };
}
