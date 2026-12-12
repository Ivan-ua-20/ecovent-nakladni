// Маркетплейси → «Реклама Епіцентру»: статистика Epicentr Ads з файлів CSV (API реклами в Епіцентру немає).
// Сервер — src/modules/market/epcads.js. Цифри у файлі — за весь час кампанії; період — від дати старту реклами
// (вводять при першому завантаженні кампанії, далі вона з пам'яті) до дня «станом на». Як для Розетки:
// витрати, CPC, CPO, ДРР (витрати ÷ сума замовлень з реклами), «З реклами» і «Усі замовлення» товарів у магазині Епіцентру за період.
import { esc } from '../invoice.js';
import { $, $$, main, api, toast, modal, confirmDanger } from '../core/ui.js';

const nf = new Intl.NumberFormat('uk-UA', { maximumFractionDigits: 2 });
const n0 = (v) => nf.format(Math.round(Number(v) || 0));
const uah = (v) => `${nf.format(Number(v) || 0)} ₴`;
const pct = (v) => (v == null ? '—' : `${nf.format(v)}%`);
const dd = (d) => (d ? String(d).slice(0, 10).split('-').reverse().join('.') : '');
const drrCls = (v) => (v == null ? '' : v <= 10 ? 'ad-g' : v <= 20 ? 'ad-w' : 'ad-r');
const drrTag = (v) => (v == null ? '<span class="muted">—</span>' : `<span class="ad-tag ${drrCls(v)}">${nf.format(v)}%</span>`);
const sumCell = (sum, orders, approx = false) => (orders ? `<b class="nowrap">${uah(sum)}</b><div class="small muted nowrap">${approx ? '≈ ' : ''}${n0(orders)} замовл.</div>` : '<span class="muted">0</span>');

// Текст файлу: UTF-8, а якщо ні — Windows-1251 (Excel інколи зберігає так).
async function fileText(f) {
  const buf = await f.arrayBuffer();
  const utf = new TextDecoder('utf-8').decode(buf);
  return utf.includes('�') ? new TextDecoder('windows-1251').decode(buf) : utf;
}

export function createMpEpcAdsPage({ can = () => true } = {}) {
  const canEdit = () => can('market.edit');
  const st = { account: '', sort: 'spend', dir: -1 };
  try { Object.assign(st, JSON.parse(localStorage.getItem('mpEpcAds') || '{}')); } catch { /* */ }
  const save = () => { try { localStorage.setItem('mpEpcAds', JSON.stringify({ account: st.account })); } catch { /* */ } };

  async function shops() {
    const all = await api('GET', '/api/mp/shops').catch(() => []);
    return (all.find((m) => m.key === 'epc')?.shops || []).filter((s) => s.active !== 0 && s.active !== false);
  }
  const head = (list, back = '') => `<div class="head-row"><h2>${back}Реклама Епіцентру</h2>
      <div class="btn-row ad-filters">
        <select id="eaAcc" aria-label="Магазин">${list.map((s) => `<option value="${s.id}" ${String(s.id) === String(st.account) ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select>
        ${canEdit() ? '<label class="btn primary">Завантажити файл статистики<input type="file" id="eaFile" accept=".csv,text/csv" hidden></label>' : ''}
      </div></div>`;
  const help = `<div class="small muted ad-note">Як отримати файл: Epicentr Ads → «Статистика» кампанії → «Завантажити в Excel» (файл .csv). Цифри у файлі — за весь час кампанії.
    Дату старту реклами вказуєте при першому завантаженні кампанії — далі вона береться з пам'яті. «Усі замовлення» — усі замовлення товару в магазині Епіцентру
    від старту реклами до дня «станом на» (без скасованих і відмов). ДРР = витрати ÷ сума замовлень з реклами: <span class="ad-g">до 10%</span> · <span class="ad-w">10–20%</span> · <span class="ad-r">понад 20%</span>.</div>`;
  const ordersNote = (d, from) => (d.orders_from && from < d.orders_from
    ? `<div class="alert warn small">Замовлення Епіцентру сервіс зберігає з ${dd(d.orders_from)} (останні ~45 днів) — «Усі замовлення» до цієї дати не враховано.</div>` : '');

  function wireHead(list, reload) {
    $('#eaAcc').onchange = (e) => { st.account = e.target.value; save(); location.hash = '#/mpepcads'; reload(); };
    const inp = $('#eaFile');
    if (inp) inp.onchange = async () => { const f = inp.files[0]; inp.value = ''; if (f) await upload(f, list); };
  }

  // Завантаження файлу: перевірка → вікно з датою старту (перше завантаження) і «станом на» → збереження.
  async function upload(f, list) {
    let text;
    try { text = await fileText(f); } catch { toast('Не вдалося прочитати файл.', true); return; }
    let chk;
    try { chk = await api('POST', '/api/mp/epc-ads/check', { account: st.account, text }); } catch (e) { toast(e.message, true); return; }
    const shop = list.find((s) => String(s.id) === String(st.account))?.name || '';
    const known = Boolean(chk.start);
    const m = modal(`Статистика кампанії «${esc(chk.campaign.title || chk.campaign.id)}»`, `
      <p class="small muted" style="margin-top:0">Магазин: <b>${esc(shop)}</b> · кампанія ${esc(chk.campaign.id)} · товарів у файлі: ${chk.items}${chk.no_code ? ` (без коду в назві: ${chk.no_code} — шукатимемо за повною назвою)` : ''}</p>
      <p class="small">У файлі: ${n0(chk.campaign.views)} показів · ${n0(chk.campaign.clicks)} кліків · ${n0(chk.campaign.orders)} замовл. на ${uah(chk.campaign.ad_sum)}</p>
      <div class="f"><span>Дата старту реклами</span>
        <input type="date" id="eaStart" value="${esc(chk.start)}" max="${esc(chk.today)}" ${known ? 'disabled' : ''}>
        ${known ? `<div class="small muted">З пам'яті (вказали при першому завантаженні). <a href="#" id="eaChg">Змінити</a></div>` : '<div class="small muted">Перше завантаження цієї кампанії — дата запам\'ятається для наступних файлів.</div>'}</div>
      <div class="f"><span>Дані станом на</span><input type="date" id="eaTo" value="${esc(chk.today)}" max="${esc(chk.today)}">
        <div class="small muted">День, коли вивантажили файл.${chk.last_to ? ` Попереднє завантаження — станом на ${dd(chk.last_to)}.` : ''} Файл за той самий день замінить попередній.</div></div>`, {
      footer: '<button class="btn" data-close>Скасувати</button><button class="btn primary" id="eaOk">Зберегти</button>',
    });
    let change = false;
    const chg = $('#eaChg', m.el);
    if (chg) chg.onclick = (e) => { e.preventDefault(); change = true; $('#eaStart', m.el).disabled = false; $('#eaStart', m.el).focus(); chg.parentElement.textContent = 'Нова дата старту застосується до всіх завантажень кампанії.'; };
    $('#eaOk', m.el).onclick = async (e) => {
      const btn = e.currentTarget;
      const start = $('#eaStart', m.el).value;
      if (!known && !start) { toast('Вкажіть дату старту реклами.', true); return; }
      btn.disabled = true;
      try {
        const r = await api('POST', '/api/mp/epc-ads/upload', { account: st.account, text, start, to: $('#eaTo', m.el).value, change_start: change });
        m.close();
        toast(r.replaced ? 'Статистику оновлено (замінено файл за цей день).' : 'Статистику завантажено.');
        location.hash = `#/mpepcads/${r.campaign}`;
      } catch (err) { toast(err.message, true); btn.disabled = false; }
    };
  }

  async function viewList() {
    const list = await shops();
    if (!list.length) { main.innerHTML = '<div class="card empty">Немає доступних магазинів Епіцентру.</div>'; return; }
    if (!list.some((s) => String(s.id) === String(st.account))) st.account = String(list[0].id);
    main.innerHTML = `${head(list)}<div id="eaBody"><div class="card"><span class="spinner"></span> Завантажую…</div></div>`;
    wireHead(list, viewList);
    let d;
    try { d = await api('GET', `/api/mp/epc-ads?account=${encodeURIComponent(st.account)}`); } catch (e) { $('#eaBody').innerHTML = `<div class="alert bad">${esc(e.message)}</div>`; return; }
    const rows = d.campaigns.filter((x) => x.upload);
    if (!rows.length) {
      $('#eaBody').innerHTML = `<div class="card empty">Ще немає завантажених кампаній.${canEdit() ? ' Натисніть «Завантажити файл статистики» вгорі.' : ''}</div>${help}`;
      return;
    }
    const tot = rows.reduce((a, x) => ({ spend: a.spend + x.stat.spend, ad: a.ad + x.stat.ad_sum, orders: a.orders + x.stat.orders, all: a.all + x.stat.all.sum, allN: a.allN + x.stat.all.orders }), { spend: 0, ad: 0, orders: 0, all: 0, allN: 0 });
    const box = (cap, body, title = '') => `<div class="mp-box" title="${esc(title)}"><div class="mp-cap">${cap}</div>${body}</div>`;
    $('#eaBody').innerHTML = `
      <div class="ad-kpi">
        ${box('Витрати', `<b>${uah(tot.spend)}</b>`, 'Сума витрат кампаній за весь час (з останніх файлів)')}
        ${box('З реклами', `<b>${uah(tot.ad)}</b><div class="small muted">${n0(tot.orders)} замовл.</div>`)}
        ${box('ДРР', `<b>${drrTag(tot.ad > 0 ? Math.round((tot.spend / tot.ad) * 10000) / 100 : null)}</b>`)}
        ${box('Усі замовлення товарів', `<b>${uah(tot.all)}</b><div class="small muted">${n0(tot.allN)} замовл.</div>`, 'Усі замовлення товарів кампаній у магазині Епіцентру за період реклами кожної кампанії')}
      </div>
      ${ordersNote(d, rows.map((x) => x.upload.from).sort()[0])}
      <div class="table-wrap"><table class="list ad-table"><thead><tr>
        <th>Кампанія</th><th>Період</th><th class="r">Витрати</th><th class="r">Покази</th><th class="r">Кліки</th><th class="r">CTR</th><th class="r">CPC</th><th class="r">CPO</th>
        <th class="r ad-per">ДРР</th><th class="r ad-per">З реклами</th><th class="r ad-per">Усі замовл.<br><span class="small">за період реклами</span></th></tr></thead>
      <tbody>${rows.map((x) => `<tr class="click" data-c="${esc(x.id)}">
        <td><b>${esc(x.title)}</b><div class="small muted">ID ${esc(x.id)} · ${x.items} тов.</div></td>
        <td class="nowrap">${dd(x.upload.from)} – ${dd(x.upload.to)}<div class="small muted">завантажено ${dd(x.upload.at)}</div></td>
        <td class="r nowrap">${uah(x.stat.spend)}</td><td class="r">${n0(x.stat.views)}</td><td class="r">${n0(x.stat.clicks)}</td><td class="r">${pct(x.stat.ctr)}</td>
        <td class="r nowrap">${x.stat.cpc == null ? '—' : uah(x.stat.cpc)}</td><td class="r nowrap">${x.stat.cpo == null ? '—' : uah(x.stat.cpo)}</td>
        <td class="r ad-per">${drrTag(x.stat.drr)}</td><td class="r ad-per">${sumCell(x.stat.ad_sum, x.stat.orders)}</td><td class="r ad-per">${sumCell(x.stat.all.sum, x.stat.all.orders)}</td>
      </tr>`).join('')}</tbody></table></div>${help}`;
    $$('[data-c]').forEach((tr) => (tr.onclick = () => { location.hash = `#/mpepcads/${tr.dataset.c}`; }));
  }

  const COLS = [
    ['name', 'Товар'], ['price', 'Ціна', 'r'], ['spend', 'Витрати', 'r'], ['views', 'Покази', 'r'], ['clicks', 'Кліки', 'r'], ['ctr', 'CTR', 'r'], ['cpc', 'CPC', 'r'],
    ['drr', 'ДРР', 'r ad-per'], ['ad', 'З реклами', 'r ad-per'], ['all', 'Усі замовл.<br><span class="small">за період реклами</span>', 'r ad-per'], ['share', 'Частка<br><span class="small">реклами</span>', 'r ad-per'],
  ];
  const val = (x, k) => (k === 'ad' ? x.ad_sum : k === 'all' ? x.all.sum : k === 'share' ? share(x) : k === 'name' ? x.name : x[k]);
  // частка замовлень з реклами серед усіх; понад 100% — Епіцентр зарахував рекламі замовлення, яких у сервісі немає (скасовані, давніші за ~45 днів) — не показуємо
  const shareOf = (ad, all) => (all && ad <= all ? Math.round((ad / all) * 1000) / 10 : null);
  const share = (x) => shareOf(x.ad_orders, x.all.orders);

  async function viewCampaign(id, uploadId = '') {
    const list = await shops();
    if (!list.length) { main.innerHTML = '<div class="card empty">Немає доступних магазинів Епіцентру.</div>'; return; }
    if (!list.some((s) => String(s.id) === String(st.account))) st.account = String(list[0].id);
    main.innerHTML = `${head(list, '<a href="#/mpepcads" class="muted">←</a> ')}<div id="eaBody"><div class="card"><span class="spinner"></span> Завантажую…</div></div>`;
    wireHead(list, () => viewCampaign(id));
    let d;
    try { d = await api('GET', `/api/mp/epc-ads/${encodeURIComponent(id)}?account=${encodeURIComponent(st.account)}${uploadId ? `&upload=${uploadId}` : ''}`); } catch (e) { $('#eaBody').innerHTML = `<div class="alert bad">${esc(e.message)}</div>`; return; }
    const c = d.campaign;
    const draw = () => {
      const items = [...d.items].sort((a, b) => {
        const va = val(a, st.sort); const vb = val(b, st.sort);
        if (typeof va === 'string') return st.dir * String(va).localeCompare(String(vb), 'uk');
        return st.dir * ((va ?? -1) - (vb ?? -1));
      });
      const noSale = d.items.filter((x) => !x.ad_sum && x.spend > 0);
      const waste = noSale.reduce((s, x) => s + x.spend, 0);
      const dl = d.delta;
      $('#eaBody').innerHTML = `
        <div class="card"><b>${esc(c.title)}</b> <span class="small muted">ID ${esc(c.id)}</span>
          <div class="small muted">Період реклами: ${dd(c.start)} – ${dd(d.upload.to)} · завантажив ${esc(d.upload.by || '—')} ${dd(d.upload.at)}</div>
          ${d.uploads.length > 1 ? `<div class="small" style="margin-top:6px">Файл станом на: <select id="eaUp">${d.uploads.map((u) => `<option value="${u.id}" ${u.id === d.upload.id ? 'selected' : ''}>${dd(u.to)}</option>`).join('')}</select></div>` : ''}
        </div>
        <div class="ad-kpi">
          <div class="mp-box"><div class="mp-cap">Витрати</div><b>${uah(c.spend)}</b><div class="small muted">CPC ${c.cpc == null ? '—' : uah(c.cpc)}</div></div>
          <div class="mp-box"><div class="mp-cap">З реклами</div><b>${uah(c.ad_sum)}</b><div class="small muted">${n0(c.orders)} замовл. · CPO ${c.cpo == null ? '—' : uah(c.cpo)}</div></div>
          <div class="mp-box"><div class="mp-cap">ДРР</div><b>${drrTag(c.drr)}</b></div>
          <div class="mp-box"><div class="mp-cap">Покази / кліки</div><b>${n0(c.views)} / ${n0(c.clicks)}</b><div class="small muted">CTR ${pct(c.ctr)}</div></div>
          <div class="mp-box" title="Усі замовлення товарів кампанії в магазині Епіцентру від старту реклами до дня «станом на» (без скасованих і відмов)"><div class="mp-cap">Усі замовлення товарів</div><b>${uah(c.all.sum)}</b><div class="small muted">${n0(c.all.orders)} замовл.${shareOf(c.orders, c.all.orders) != null ? ` · з реклами ${nf.format(shareOf(c.orders, c.all.orders))}%` : ''}</div></div>
        </div>
        ${dl ? `<div class="alert small">Від попереднього файлу (${dd(dl.from)} → ${dd(dl.to)}): витрати <b>${uah(dl.spend)}</b> · кліки ${n0(dl.clicks)} · з реклами ${n0(dl.orders)} замовл. на ${uah(dl.ad_sum)} · ДРР ${drrTag(dl.drr)}</div>` : ''}
        ${noSale.length ? `<div class="alert warn small">Без продажів з реклами: ${noSale.length} тов., витрати ${uah(waste)} (${nf.format(c.spend ? Math.round((waste / c.spend) * 1000) / 10 : 0)}% бюджету). Епіцентр радить оцінювати товар після ~100 кліків.</div>` : ''}
        ${ordersNote(d, c.start)}
        <div class="table-wrap"><table class="list ad-table"><thead><tr>${COLS.map(([k, t, cls = '']) => `<th class="${cls} click" data-s="${k}">${t}${st.sort === k ? (st.dir > 0 ? ' ↑' : ' ↓') : ''}</th>`).join('')}</tr></thead>
        <tbody>${items.map((x) => `<tr>
          <td><div style="display:flex;gap:8px;align-items:center">${x.photo ? `<img src="${esc(x.photo)}" alt="" width="40" height="40" loading="lazy" style="object-fit:contain">` : ''}
            <div>${x.url ? `<a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.name)}</a>` : esc(x.name)}${x.code ? `<div class="small muted">код ${esc(x.code)}</div>` : ''}</div></div></td>
          <td class="r nowrap">${uah(x.price)}</td><td class="r nowrap">${uah(x.spend)}</td><td class="r">${n0(x.views)}</td><td class="r">${n0(x.clicks)}</td>
          <td class="r">${pct(x.ctr)}</td><td class="r nowrap">${uah(x.cpc)}</td><td class="r ad-per">${drrTag(x.drr)}</td>
          <td class="r ad-per" title="Епіцентр дає по товару лише суму замовлень — кількість оцінено як суму ÷ ціну">${sumCell(x.ad_sum, x.ad_orders, true)}</td>
          <td class="r ad-per">${sumCell(x.all.sum, x.all.orders)}${x.all.qty > x.all.orders ? `<div class="small muted">${n0(x.all.qty)} шт.</div>` : ''}</td>
          <td class="r ad-per">${pct(share(x))}</td></tr>`).join('')}</tbody></table></div>
        ${canEdit() ? `<div class="btn-row" style="margin-top:8px"><button class="btn sm danger" id="eaDel">Видалити файл станом на ${dd(d.upload.to)}</button></div>` : ''}
        ${help}`;
      $$('[data-s]').forEach((th) => (th.onclick = () => { const k = th.dataset.s; st.dir = st.sort === k ? -st.dir : (k === 'name' ? 1 : -1); st.sort = k; draw(); }));
      const up = $('#eaUp');
      if (up) up.onchange = () => viewCampaign(id, up.value);
      const del = $('#eaDel');
      if (del) del.onclick = async () => {
        if (!(await confirmDanger(`Файл станом на ${dd(d.upload.to)}`, 'Статистику з цього файлу буде видалено з сервісу. У кабінеті Epicentr Ads нічого не зміниться.', 'Видалити'))) return;
        try {
          const r = await api('DELETE', `/api/mp/epc-ads/upload/${d.upload.id}`);
          toast('Файл видалено.');
          if (r.campaign_left) viewCampaign(id); else location.hash = '#/mpepcads';
        } catch (e) { toast(e.message, true); }
      };
    };
    draw();
  }

  return { viewMpEpcAds: (id) => (id ? viewCampaign(id) : viewList()).catch((e) => toast(e.message, true)) };
}
