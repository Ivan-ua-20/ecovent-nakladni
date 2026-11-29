// Маркетплейси → «Реклама» (варіант «Таблиця+»): рекламні кампанії Розетки. Сервер — src/modules/market/ads.js.
// Колонки Розетки (покази, кліки, витрати за весь час, замовлення з реклами, CPO, CPC) — за весь час кампанії;
// витрати «сьогодні» — бюджет − залишок / наші знімки; «за період» — зі знімків, а де їх бракує — минулі дні з графіка
// «Аналітика реклами» Розетки (/api/mp/ads/past-spend, дозавантажуємо частинами) + сьогодні; ДРР — витрати за період / сума
// замовлень з реклами за період (лише продажі); «Усі замовл.» — усі замовлення товарів у магазині від старту реклами кожного товару в межах періоду (без скасованих і не забраних); «Відгуки» — усього на картці товару Розетки.
import { esc } from '../invoice.js';
import { $, $$, main, api, toast, modal, confirmDanger } from '../core/ui.js';
import { rzWho, wireRzWho } from './rzme.js';

const STATUSES = [['active', 'Активні'], ['paused', 'Призупинені'], ['finished', 'Завершені']];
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
  if (sp.today_est) return `<span title="Оцінка: точні витрати кампанії за сьогодні (бюджет − залишок), розподілені між товарами пропорційно — знімки товарів сьогодні почались о ${sp.today_from ? hhmm(sp.today_from) : '—'}">≈ ${uah(sp.today)}</span>`;
  if (sp.today_from) return `<span title="Неповні: витрачене до ${hhmm(sp.today_from)} не враховано (перший знімок дня)">≥ ${uah(sp.today)}<div class="small muted">з ${hhmm(sp.today_from)}</div></span>`;
  return uah(sp.today);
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

  const presets = [['today', 'Сьогодні'], ['7', 'Тиждень'], ['30', '30 днів'], ['month', 'Цей місяць'], ['prev', 'Минулий місяць'], ['all', 'Весь час']];
  const ALL_FROM = '2024-01-01'; // «Весь час»: з початку реклами (до старту кампанії витрат і замовлень з реклами немає)
  const rangeOf = (k) => {
    const t = kyivDay();
    if (k === 'today') return [t, t];
    if (k === 'all') return [ALL_FROM, t];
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
        ${presets.map(([k, t]) => { const [f, to] = rangeOf(k); return `<button class="chip ${f === st.from && to === st.to ? 'on' : ''}" data-pr="${k}">${t}</button>`; }).join('')}
      </div></div>`;
  const wireHead = (reload) => {
    $('#adAcc').onchange = (e) => { st.account = e.target.value; save(); reload(); };
    $('#adFrom').onchange = (e) => { st.from = e.target.value; reload(); };
    $('#adTo').onchange = (e) => { st.to = e.target.value; reload(); };
    $$('[data-pr]').forEach((b) => (b.onclick = () => { [st.from, st.to] = rangeOf(b.dataset.pr); reload(); }));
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
    : x.spend.yesterday_est ? `<span title="Оцінка: витрати кампанії за вчора розподілено між товарами пропорційно (учорашні знімки товарів неповні)">≈ ${uah(x.spend.yesterday)}</span>` : uah(x.spend.yesterday));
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
    if (my !== gen) return;
    const allBy = new Map();
    const allCell = (v) => (v ? `<b>${v.orders}</b>${v.sum ? `<div class="small muted">${uah(v.sum)}</div>` : ''}` : '<span class="muted">—</span>');
    const draw = () => {
      const getters = { budget: (x) => x.budget, money: (x) => x.stat.money, today: (x) => x.spend.today, yest: (x) => x.spend.yesterday, period: (x) => x.spend.period, cpc: (x) => x.stat.cpc, cpo: (x) => (x.stat.orders ? x.stat.cpo : null),
        drr: (x) => x.period.drr, clicks: (x) => x.stat.clicks, ad: (x) => x.period.ad_orders, all: (x) => allBy.get(x.id)?.orders ?? null };
      const rows = sorted(d.campaigns, st.sort, st.dir, getters);
      const sum = (f) => d.campaigns.reduce((t, x) => t + (Number(f(x)) || 0), 0);
      for (const x of d.campaigns) if (x.spend.period != null && x.period.ad_sum > 0) x.period.drr = Math.round((x.spend.period / x.period.ad_sum) * 10000) / 100;
      const anyPeriod = d.campaigns.some((x) => x.spend.period != null);
      const waitP = d.campaigns.some((x) => x.spend.period == null && x.spend.wait);
      const spendP = anyPeriod ? sum((x) => x.spend.period) : null;
      const adSum = sum((x) => x.period.ad_sum);
      const drrAll = spendP != null && adSum > 0 ? Math.round((spendP / adSum) * 10000) / 100 : null;
      $('#adBody').innerHTML = `
        <nav class="f-chips" style="margin:6px 0 10px">${STATUSES.map(([k, t]) => `<button class="chip ${st.status === k ? 'on' : ''}" data-st="${k}">${t}</button>`).join('')}</nav>
        <div class="ad-kpi">
          <div class="mp-box"><div class="mp-cap">Рекламний баланс</div><b class="${d.balance < 0 ? 'ad-r' : ''}">${d.balance == null ? '—' : uah(d.balance)}</b>${d.limit != null ? `<div class="small muted">ліміт ${uah(d.limit)}</div>` : ''}</div>
          <div class="mp-box"><div class="mp-cap">Бюджет на день · ${d.campaigns.length} кампаній</div><b>${uah(sum((x) => x.budget))}</b></div>
          <div class="mp-box"><div class="mp-cap">Витрати сьогодні · вчора</div><b>${uah(sum((x) => x.spend.today))} · ${d.campaigns.some((x) => x.spend.ywait) ? WAIT : d.campaigns.some((x) => x.spend.yesterday != null) ? uah(sum((x) => x.spend.yesterday)) : '—'}</b></div>
          <div class="mp-box ad-perbox"><div class="mp-cap">Витрати за період</div><b>${waitP ? WAIT : spendP == null ? '—' : uah(spendP)}</b></div>
          <div class="mp-box ad-perbox"><div class="mp-cap">ДРР за період</div><b class="${drrCls(drrAll)}">${drrAll == null ? '—' : `${nf.format(drrAll)}%`}</b></div>
          <div class="mp-box ad-perbox"><div class="mp-cap">З реклами за ${dd(d.period.from)}–${dd(d.period.to)}</div><b>${n0(sum((x) => x.period.ad_orders))} · ${uah(adSum)}</b>${notSale(d.ad_not_sale)}</div>
        </div>
        ${d.adOrdersError ? `<div class="alert warn small">Замовлення з реклами за період не завантажились: ${esc(d.adOrdersError)}</div>` : ''}
        ${note(d.history_since)}
        ${rows.length ? `<div class="table-wrap"><table class="list ad-table"><thead><tr>
            <th>Кампанія</th>${th('budget', 'Бюджет / день', st)}${th('money', 'Витрати<br><span class="small">весь час</span>', st)}${th('today', 'Витрати<br><span class="small">сьогодні</span>', st)}${th('yest', 'Витрати<br><span class="small">вчора</span>', st)}${th('period', 'Витрати<br><span class="small">за період</span>', st, 'r ad-per')}
            ${th('cpc', 'CPC', st)}${th('cpo', 'CPO', st)}${th('drr', 'ДРР<br><span class="small">за період</span>', st, 'r ad-per')}${th('clicks', 'Кліки', st)}
            ${th('ad', 'З реклами<br><span class="small">за період</span>', st, 'r ad-per')}${th('all', 'Усі замовл.<br><span class="small">від старту реклами</span>', st, 'r ad-per')}<th>Статус</th>${canEdit() ? '<th></th>' : ''}</tr></thead>
          <tbody>${rows.map((x) => `<tr class="click" data-c="${x.id}">
            <td><b>${esc(x.title)}</b><div class="small muted">${x.items} тов. · ${dd(x.start)} – ${dd(x.end)}</div></td>
            <td class="r nowrap" ${canEdit() && x.editable && x.status !== 'finished' ? `data-bud="${x.id}" title="Змінити бюджет"` : ''}><span class="${canEdit() && x.editable ? 'ad-ed' : ''}">${uah(x.budget)}</span>${x.left_today != null && x.status === 'active' ? `<div class="small ${x.left_today <= 0 ? 'ad-r' : 'muted'}">${x.left_today <= 0 ? `<span title="${exhTitle(x.exhausted)}">${exhText(x.exhausted)}</span>` : `залишок ${uah(x.left_today)}`}</div>` : ''}</td>
            <td class="r nowrap">${uah(x.stat.money)}</td><td class="r nowrap">${todayCell(x)}</td><td class="r nowrap">${yCell(x)}</td><td class="r nowrap ad-per">${perCell(x)}</td>
            <td class="r">${n2(x.stat.cpc)}</td><td class="r">${x.stat.orders ? n2(x.stat.cpo) : '—'}</td><td class="r ad-per">${drrTag(x.period.drr)}</td><td class="r">${n0(x.stat.clicks)}</td>
            <td class="r ad-per"><b>${x.period.ad_orders}</b>${x.period.ad_sum ? `<div class="small muted">${uah(x.period.ad_sum)}</div>` : ''}</td>
            <td class="r ad-per" data-all="${x.id}">${allBy.has(x.id) ? allCell(allBy.get(x.id)) : '<span class="spinner"></span>'}</td>
            <td>${badge(x.status)}</td>
            ${canEdit() ? `<td class="nowrap">${x.editable && x.status !== 'finished' ? `<button class="btn sm" data-cst="${x.id}" data-to="${x.status === 'active' ? 'paused' : 'active'}">${x.status === 'active' ? '⏸ Пауза' : '▶ Запустити'}</button>` : ''}</td>` : ''}</tr>`).join('')}</tbody></table></div>`
          : '<div class="card empty">Кампаній у цьому статусі немає.</div>'}`;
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
      $$('[data-cst]').forEach((b) => (b.onclick = (e) => { e.stopPropagation(); campStatus(byId.get(b.dataset.cst), b.dataset.to, viewList); }));
    };
    draw();
    fillPast(d.campaigns, (x) => x.id, {}, draw, () => my === gen && Boolean($('#adBody')));
    fillYest(d.campaigns, (x) => x.id, {}, draw, () => my === gen && Boolean($('#adBody')));
    // «Усі замовлення за період» — частинами
    const ids = d.campaigns.map((x) => x.id);
    for (let i = 0; i < ids.length; i += 6) {
      const part = ids.slice(i, i + 6);
      try {
        const r = await api('GET', `/api/mp/ads/campaign-orders?${qs({ ids: part.join(',') })}`);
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
    picked.clear();
    const k = d.campaign;
    const again = () => viewCampaign(id);
    const getters = { reviews: (x) => x.reviews?.all ?? 0, start: (x) => Date.parse(x.start || 0) || 0, rate: (x) => x.rate, clicks: (x) => x.stat.clicks, money: (x) => x.stat.money, today: (x) => x.spend.today, yest: (x) => x.spend.yesterday, period: (x) => x.spend.period, ad: (x) => x.period.ad_orders, orders: (x) => x.period.orders, total: (x) => x.total?.orders ?? -1, cpo: (x) => (x.stat.orders ? x.stat.cpo : null) };
    const byAd = new Map(d.items.map((x) => [String(x.id), x]));
    const draw = () => {
      const cur = { sort: st.isort, dir: st.idir };
      const items = sorted(d.items, st.isort, st.idir, getters);
      const editable = d.items.filter((x) => x.editable && x.status !== 'finished');
      $('#adBody').innerHTML = `
        <div class="head-row" style="margin-top:4px"><h3 style="margin:0">${esc(k.title)} ${badge(k.status)} <span class="small muted" style="font-weight:400">реклама ${dd(k.start)} – ${dd(k.end)}</span></h3>
          <div class="btn-row">${canEdit() && k.status !== 'finished' ? `<button class="btn" id="adBud">✎ Бюджет</button><button class="btn" id="adCst">${k.status === 'active' ? '⏸ Призупинити' : '▶ Запустити'}</button>` : ''}<a class="btn" href="#/mpads">← До кампаній</a></div></div>
        <div class="ad-kpi">
          <div class="mp-box"><div class="mp-cap">Бюджет на день</div><b>${uah(k.budget)}</b>${k.left_today != null && k.status === 'active' ? `<div class="small ${k.left_today <= 0 ? 'ad-r' : 'muted'}">${k.left_today <= 0 ? `<span title="${exhTitle(k.exhausted)}">${exhText(k.exhausted)}</span>` : `залишок ${uah(k.left_today)}`}</div>` : ''}</div>
          <div class="mp-box"><div class="mp-cap">Витрати: весь час · сьогодні</div><b>${uah(k.stat.money)} · ${k.spend.today == null ? '—' : uah(k.spend.today)}</b></div>
          <div class="mp-box"><div class="mp-cap">Витрати вчора (${dd(yesterday())})</div><b>${yCell(k)}</b></div>
          <div class="mp-box ad-perbox"><div class="mp-cap">Витрати за період</div><b>${k.spend.period == null ? '—' : uah(k.spend.period)}</b></div>
          <div class="mp-box"><div class="mp-cap">Покази · кліки · CTR</div><b>${n0(k.stat.views)} · ${n0(k.stat.clicks)} · ${ctr(k.stat)}</b></div>
          <div class="mp-box" title="Дані Розетки за весь час кампанії — з усіма статусами, разом зі скасованими й не забраними"><div class="mp-cap">Замовлення · CPO · CPC <span class="small">(Розетка)</span></div><b>${k.stat.orders} · ${k.stat.orders ? n2(k.stat.cpo) : '—'} · ${n2(k.stat.cpc)}</b></div>
          <div class="mp-box ad-perbox"><div class="mp-cap">З реклами за період · ДРР</div><b>${n0(d.items.reduce((t, x) => t + x.period.ad_orders, 0))} · ${uah(d.items.reduce((t, x) => t + x.period.ad_sum, 0))}${(() => { const a = d.items.reduce((t, x) => t + x.period.ad_sum, 0); return k.spend.period != null && a > 0 ? ` · <span class="${drrCls((k.spend.period / a) * 100)}">${nf.format(Math.round((k.spend.period / a) * 10000) / 100)}%</span>` : ''; })()}</b>${notSale(d.ad_not_sale)}</div>
        </div>
        ${d.adOrdersError ? `<div class="alert warn small">Замовлення з реклами за період не завантажились: ${esc(d.adOrdersError)}</div>` : ''}
        ${note(d.history_since)}
        ${canEdit() ? `<div class="ad-bulk" id="adBulk" ${picked.size ? '' : 'hidden'}>
          <b>Обрано: <span id="adN">${picked.size}</span></b><button class="btn sm" id="adClr" aria-label="Зняти вибір">✕</button><span style="flex:1"></span>
          <button class="btn sm" data-bk="rate">✎ Встановити ставку…</button><button class="btn sm" data-bk="m10">Ставка −10%</button><button class="btn sm" data-bk="p10">Ставка +10%</button><button class="btn sm" data-bk="pct">± %…</button>
          <button class="btn sm" data-bk="active">▶ Запустити</button><button class="btn sm" data-bk="paused">⏸ Призупинити</button></div>` : ''}
        <div class="table-wrap"><table class="list ad-table"><thead><tr>
          ${canEdit() ? `<th><input type="checkbox" id="adAll" aria-label="Обрати всі" ${editable.length && editable.every((x) => picked.has(x.id)) ? 'checked' : ''}></th>` : ''}
          <th>Товар</th><th class="r">Ціна</th>${th('rate', 'Ставка', cur)}<th>Статус</th>${th('start', 'Період дії', cur, '')}<th class="r">Покази</th>${th('clicks', 'Кліки', cur)}<th class="r">CTR</th><th class="r">CPC</th>
          ${th('money', 'Витрати<br><span class="small">весь час</span>', cur)}${th('today', 'Витрати<br><span class="small">сьогодні</span>', cur)}${th('yest', 'Витрати<br><span class="small">вчора</span>', cur)}${th('period', 'Витрати<br><span class="small">за період</span>', cur, 'r ad-per')}
          <th class="r" title="Дані Розетки за весь час — з усіма статусами, разом зі скасованими й не забраними">Замовл.<br><span class="small">Розетка</span></th>${th('cpo', 'CPO', cur)}${th('reviews', 'Відгуки<br><span class="small">усього</span>', cur)}${th('ad', 'З реклами<br><span class="small">за період</span>', cur, 'r ad-per')}${th('orders', 'Усі замовл.<br><span class="small">від старту реклами</span>', cur, 'r ad-per')}${th('total', 'Усі замовл.<br><span class="small">за весь час</span>', cur)}</tr></thead>
        <tbody>${items.map((x) => { const ed = canEdit() && x.editable && x.status !== 'finished'; return `<tr class="${picked.has(x.id) ? 'ad-picked' : ''}">
          ${canEdit() ? `<td>${ed ? `<input type="checkbox" data-pick="${x.id}" aria-label="Обрати товар" ${picked.has(x.id) ? 'checked' : ''}>` : ''}</td>` : ''}
          <td><div class="ad-item">${x.photo ? `<img src="${esc(x.photo)}" alt="" loading="lazy">` : ''}<div><a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.name)}</a>
            <div class="small muted">${esc(x.article)}${x.category ? ` · ${esc(x.category)}` : ''}${x.stock != null ? ` · склад ${x.stock}` : ''}</div></div></div></td>
          <td class="r nowrap">${uah(x.price)}${x.price_old > x.price ? `<div class="small muted"><s>${uah(x.price_old)}</s></div>` : ''}</td>
          <td class="r nowrap" ${ed ? `data-rate="${x.id}" title="Змінити ставку"` : ''}><b class="${ed ? 'ad-ed' : ''}">${n2(x.rate)}</b><div class="small muted">мін. ${n2(x.rate_min)}</div></td>
          <td>${badge(x.status)}${ed && ['active', 'paused'].includes(x.status) ? `<div><button class="btn sm" data-ist="${x.id}" data-to="${x.status === 'active' ? 'paused' : 'active'}" aria-label="${x.status === 'active' ? 'Призупинити' : 'Запустити'}">${x.status === 'active' ? '⏸' : '▶'}</button></div>` : ''}</td>
          <td class="nowrap small">з ${dd(x.start)}<div class="muted">до ${dd(x.end)}</div></td>
          <td class="r">${n0(x.stat.views)}</td><td class="r">${n0(x.stat.clicks)}</td><td class="r">${ctr(x.stat)}</td><td class="r">${n2(x.stat.cpc)}</td>
          <td class="r nowrap">${uah(x.stat.money)}</td><td class="r nowrap">${todayCell(x)}</td><td class="r nowrap">${yCell(x)}</td><td class="r nowrap ad-per">${perCell(x)}</td>
          <td class="r">${x.stat.orders}</td><td class="r">${x.stat.orders ? n2(x.stat.cpo) : '—'}</td>
          <td class="r nowrap" title="Відгуки на картці товару Розетки за весь час">${x.reviews === undefined ? '<span class="spinner" title="Завантажую відгуки з Розетки…"></span>' : x.reviews === null ? '<span class="muted">—</span>' : `<b>${x.reviews.all}</b>${x.reviews.avg ? ` <span class="small">★ ${nf.format(x.reviews.avg)}</span>` : ''}`}</td>
          <td class="r ad-per"><b>${x.period.ad_orders}</b>${x.period.ad_sum ? `<div class="small muted">${uah(x.period.ad_sum)}</div>` : ''}</td>
          <td class="r ad-per" title="Усі наші замовлення товару (виконані, у дорозі, в обробці) з ${dd(x.since || d.period.from)} — з дати старту реклами товару, якщо вона пізніша за початок періоду"><b>${x.period.orders}</b>${x.since && x.since > d.period.from ? `<div class="small muted">з ${dd(x.since)}</div>` : ''}${x.period.qty > x.period.orders ? `<div class="small muted">${n0(x.period.qty)} шт</div>` : ''}${x.period.sum ? `<div class="small muted">${uah(x.period.sum)}</div>` : ''}</td>
          <td class="r" title="Усі наші замовлення товару за весь час, що є в сервісі${totalFrom ? ` (з ${dd(totalFrom)})` : ''}: виконані, у дорозі, в обробці">${x.total === undefined ? '<span class="spinner" title="Рахую замовлення за весь час…"></span>' : x.total === null ? '<span class="muted">—</span>' : `<b>${x.total.orders}</b>${x.total.qty > x.total.orders ? `<div class="small muted">${n0(x.total.qty)} шт</div>` : ''}${x.total.sum ? `<div class="small muted">${uah(x.total.sum)}</div>` : ''}`}</td>
        </tr>`; }).join('')}</tbody></table></div>`;

      $$('.ad-sort').forEach((b) => (b.onclick = () => { const key = b.dataset.s; if (st.isort === key) st.idir = -st.idir; else { st.isort = key; st.idir = -1; } draw(); }));
      if ($('#adBud')) $('#adBud').onclick = () => askNumber(`Бюджет на день — «${k.title}»`, 'Бюджет на день, грн', k.budget, 'Ставка жодного товару не може бути більшою за бюджет на день.', (v) => saveBudget(k, v, again));
      if ($('#adCst')) $('#adCst').onclick = () => campStatus(k, k.status === 'active' ? 'paused' : 'active', again);
      $$('[data-rate]').forEach((cell) => (cell.onclick = () => {
        if ($('input', cell)) return;
        const x = byAd.get(cell.dataset.rate);
        inlineEdit(cell, x.rate, async (v) => {
          await api('POST', `/api/mp/ads/items/${x.id}`, { account: st.account, campaign: k.id, rate: v });
          toast(`Ставку змінено: ${n2(v)} грн`); again();
        });
      }));
      $$('[data-ist]').forEach((b) => (b.onclick = async () => {
        const x = byAd.get(b.dataset.ist);
        const pause = b.dataset.to === 'paused';
        if (!(await confirmDanger(pause ? 'Призупинити рекламу товару?' : 'Запустити рекламу товару?', esc(x.name), pause ? 'Призупинити' : 'Запустити'))) return;
        try { await api('POST', `/api/mp/ads/items/${x.id}`, { account: st.account, campaign: k.id, status: b.dataset.to }); toast(pause ? 'Рекламу товару призупинено' : 'Рекламу товару запущено'); again(); }
        catch (er) { toast(er.message, true); }
      }));
      // вибір галочками і групові дії (як «Редагувати обрані оголошення» в Розетці)
      const sync = () => { const bar = $('#adBulk'); if (bar) { bar.hidden = !picked.size; $('#adN').textContent = picked.size; } };
      $$('[data-pick]').forEach((cb) => (cb.onchange = () => { const v = Number(cb.dataset.pick); if (cb.checked) picked.add(v); else picked.delete(v); cb.closest('tr').classList.toggle('ad-picked', cb.checked); sync(); }));
      if ($('#adAll')) $('#adAll').onchange = (e) => { for (const x of editable) { if (e.target.checked) picked.add(x.id); else picked.delete(x.id); } draw(); };
      if ($('#adClr')) $('#adClr').onclick = () => { picked.clear(); draw(); };
      const bulk = async (body, label) => {
        const ids = [...picked];
        let done = 0; const failed = []; const notes = [];
        for (let i = 0; i < ids.length; i += 30) {
          const r = await api('POST', '/api/mp/ads/items-bulk', { account: st.account, campaign: k.id, ids: ids.slice(i, i + 30), ...body });
          done += r.done.length; failed.push(...r.failed); notes.push(...(r.notes || []));
        }
        toast(`${label}: ${done} з ${ids.length}`);
        if (failed.length || notes.length) {
          const name = (fid) => byAd.get(String(fid))?.name || fid;
          modal('Результат групової зміни', `<div class="small">${failed.map((f) => `<div class="ad-r">${esc(name(f.id))}: ${esc(f.error)}</div>`).join('')}${notes.map((n) => `<div class="muted">${esc(n)}</div>`).join('')}</div>`,
            { footer: '<button class="btn primary" data-close>Зрозуміло</button>' });
        }
        picked.clear(); again();
      };
      $$('[data-bk]').forEach((b) => (b.onclick = async () => {
        const kind = b.dataset.bk;
        const n = picked.size;
        try {
          if (kind === 'rate') return askNumber(`Ставка для ${n} товарів`, 'Нова ставка за клік, грн', '', `Однакова для всіх обраних. Нижчу за мінімальну Розетки піднімемо до мінімальної; вищу за бюджет кампанії (${uah(k.budget)}) — обмежимо.`, (v) => bulk({ rate: v }, 'Ставку змінено'));
          if (kind === 'pct') return askNumber(`Змінити ставку ${n} товарів на %`, 'На скільки відсотків (напр. 15 або −20)', '', 'Від поточної ставки кожного товару.', (v) => bulk({ pct: v }, 'Ставки змінено'));
          if (kind === 'm10' || kind === 'p10') return await bulk({ pct: kind === 'p10' ? 10 : -10 }, kind === 'p10' ? 'Ставки +10%' : 'Ставки −10%');
          const pause = kind === 'paused';
          if (!(await confirmDanger(pause ? `Призупинити рекламу ${n} товарів?` : `Запустити рекламу ${n} товарів?`, 'Зміна піде в кабінет Розетки одразу.', pause ? 'Призупинити' : 'Запустити'))) return;
          await bulk({ status: kind }, pause ? 'Призупинено' : 'Запущено');
        } catch (er) { toast(er.message, true); }
      }));
    };
    draw();
    fillPast(d.items, (x) => x.item_id, { campaign: k.id }, draw, () => my === gen && Boolean($('#adBody')));
    fillReviews(d.items, draw, () => my === gen && Boolean($('#adBody')));
    fillTotal(d.items, draw, () => my === gen && Boolean($('#adBody')));
    fillYest([k], (x) => x.id, {}, draw, () => my === gen && Boolean($('#adBody')));
    fillYest(d.items, (x) => x.item_id, { campaign: k.id }, draw, () => my === gen && Boolean($('#adBody')));
  }

  return { viewMpAds: (id) => (id ? viewCampaign(id) : viewList()).catch((e) => toast(e.message, true)) };
}
