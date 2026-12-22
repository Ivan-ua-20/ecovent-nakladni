// Маркетплейси → «Реклама Епіцентру»: статистика Epicentr Ads з файлів CSV (API реклами в Епіцентру немає).
// Сервер — src/modules/market/epcads.js. Цифри у файлі — за весь час кампанії; період — від дати старту реклами
// (вводять при першому завантаженні кампанії, далі вона з пам'яті) до дня «станом на». Як для Розетки:
// витрати, CPC, CPO, ДРР (витрати ÷ сума замовлень з реклами), «З реклами» і «Усі замовлення» товарів у магазині Епіцентру за період.
import { esc } from '../invoice.js';
import { $, $$, main, api, toast, modal, confirmDanger } from '../core/ui.js';
import { readXlsx } from '../core/xlsx.js';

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
        ${can('api') ? '<button class="btn" id="eaFolder" title="Програма для ПК: файли з папки самі потрапляють на портал">📁 Папка на ПК</button>' : ''}
        ${canEdit() ? '<button class="btn" id="eaGoods" title="Список товарів магазину — щоб портал сам знав, чия реклама у файлі">Товари магазину</button>' : ''}
        ${canEdit() ? '<label class="btn primary">Завантажити файл статистики<input type="file" id="eaFile" accept=".csv,text/csv" hidden></label>' : ''}
      </div></div>`;
  const help = `<div class="small muted ad-note">Як отримати файл: Epicentr Ads → «Статистика» кампанії → «Завантажити в Excel» (файл .csv). Цифри у файлі — за весь час кампанії.
    Дату старту реклами вказуєте при першому завантаженні кампанії — далі вона береться з пам'яті. Можна й не завантажувати вручну: «📁 Папка на ПК» — програма сама надсилає файли з папки. «Усі замовлення» — усі замовлення товару в магазині Епіцентру
    від старту реклами до дня «станом на» (без скасованих і відмов). ДРР = витрати ÷ сума замовлень з реклами: <span class="ad-g">до 10%</span> · <span class="ad-w">10–20%</span> · <span class="ad-r">понад 20%</span>.</div>`;
  const ordersNote = (d, from) => (d.orders_from && from && Date.parse(d.orders_from) - Date.parse(from) > 3 * 86400e3 // до 3 днів — просто не було замовлень
    ? `<div class="alert warn small">Замовлення Епіцентру на порталі є лише з ${dd(d.orders_from)} — «Усі замовлення» до цієї дати не враховано.</div>` : '');

  function wireHead(list, reload) {
    $('#eaAcc').onchange = (e) => { st.account = e.target.value; save(); location.hash = '#/mpepcads'; reload(); };
    const inp = $('#eaFile');
    if (inp) inp.onchange = async () => { const f = inp.files[0]; inp.value = ''; if (f) await upload(f, list); };
    const gb = $('#eaGoods');
    if (gb) gb.onclick = () => goodsDialog(list);
    const fb = $('#eaFolder');
    if (fb) fb.onclick = () => folderDialog(list);
  }

  // «Папка на ПК»: ключ epa_… для програми-помічника (показується один раз) і команда встановлення.
  // Список товарів магазину (.xlsx з кабінету Епіцентру): беремо лише повні назви українською.
  async function goodsDialog(list) {
    const acc = st.account;
    const shop = list.find((s) => String(s.id) === String(acc))?.name || '';
    let g;
    try { g = await api('GET', `/api/mp/epc-ads/goods?account=${encodeURIComponent(acc)}`); } catch (e) { toast(e.message, true); return; }
    const m = modal(`Товари магазину «${esc(shop)}»`, `
      <p style="margin-top:0">За цим списком портал визначає, з якого магазину файл реклами, — навіть якщо товар ще ніхто не купував.</p>
      <p>${g.n ? `Зараз у списку: <b>${n0(g.n)}</b> · завантажено ${dd(g.at)}${g.by ? `, ${esc(g.by)}` : ''}` : '<b>Список ще не завантажено.</b>'}</p>
      <p class="small muted">Файл — вивантаження товарів з кабінету продавця Епіцентру (.xlsx, з колонкою «Назва товару [ua]»). Новий файл замінює попередній; оновлюйте, коли додаєте товари.</p>`, {
      footer: '<button class="btn" data-close>Закрити</button><label class="btn primary">Вибрати файл .xlsx<input type="file" id="eaGoodsF" accept=".xlsx" hidden></label>',
    });
    $('#eaGoodsF', m.el).onchange = async (e) => {
      const f = e.target.files[0];
      e.target.value = '';
      if (!f) return;
      try {
        const rows = await readXlsx(await f.arrayBuffer());
        const col = (rows[0] || []).findIndex((h) => /назва/i.test(h) && /\[ua\]/i.test(h));
        if (col < 0) throw new Error('У файлі немає колонки «Назва товару [ua]». Потрібне вивантаження товарів з кабінету Епіцентру.');
        const r = await api('POST', '/api/mp/epc-ads/goods', { account: acc, names: rows.slice(1).map((x) => x[col]).filter(Boolean) });
        m.close();
        toast(`Список товарів «${shop}» збережено: ${r.n}.`);
      } catch (err) { toast(err.message, true); }
    };
  }
  async function folderDialog(list) {
    const tmp = '$env:TEMP\\epc-install.ps1';
    const cmd = `powershell -NoProfile -ExecutionPolicy Bypass -Command "iwr ${location.origin}/tools/epc-folder/install.ps1 -OutFile ${tmp} -UseBasicParsing; & ${tmp}"`;
    const m = modal('Папка на ПК — реклама Епіцентру', `
      <p style="margin-top:0">Програма на ПК стежить за папкою <b>C:\\Ековент\\Реклама Епіцентру</b>: у ній — окрема підпапка для кожного магазину (${list.map((s) => `«${esc(s.name)}»`).join(', ')}), програма створює їх сама.
        Покладіть файл статистики Epicentr Ads (.csv) у підпапку магазину, з кабінету якого його вивантажили, — за ~20 секунд він з'явиться тут саме в цьому магазині,
        а файл переїде в підпапку «Завантажено» (не прийнятий — у «Помилки»). «Станом на» — дата файлу. Для нової кампанії дату старту реклами вкажете тут один раз.</p>
      <p class="small">Магазин програма не вгадує: файл, покладений просто в «Реклама Епіцентру», не надсилається — він переїде в «Помилки» з підказкою. Стара версія програми (до 21.12.2026) вгадувала магазин сама — щоб з'явились підпапки, виконайте команду нижче ще раз.</p>
      <ol class="small" style="padding-left:18px">
        <li>Створіть ключ (нижче) — він показується <b>один раз</b> і вміє лише надсилати файли статистики реклами Епіцентру.</li>
        <li>На ПК відкрийте PowerShell і виконайте команду: вона створить папку, попросить вставити ключ і запустить програму (далі вона запускатиметься сама при вході в Windows).
          <pre class="small" style="white-space:pre-wrap;word-break:break-all;background:var(--surface);padding:6px;border-radius:6px">${esc(cmd)}</pre>
          <button class="btn sm" id="eaCopyCmd">Копіювати команду</button></li>
      </ol>
      <div id="eaKeys"><span class="spinner"></span></div>`, { wide: true, footer: '<button class="btn" data-close>Закрити</button>' });
    $('#eaCopyCmd', m.el).onclick = () => navigator.clipboard?.writeText(cmd).then(() => toast('Команду скопійовано.'), () => toast('Не вдалося скопіювати — виділіть текст вручну.', true));
    const draw = async (fresh = '') => {
      let r;
      try { r = await api('GET', '/api/mp/epc-ads/keys'); } catch (e) { $('#eaKeys', m.el).innerHTML = `<div class="alert bad">${esc(e.message)}</div>`; return; }
      $('#eaKeys', m.el).innerHTML = `
        ${fresh ? `<div class="alert ok"><b>Новий ключ</b> — скопіюйте зараз, більше він не показується:<div style="margin:6px 0"><code style="word-break:break-all">${esc(fresh)}</code></div><button class="btn sm" id="eaCopyKey">Копіювати ключ</button></div>` : ''}
        ${r.keys.length ? `<table class="list"><thead><tr><th>Ключ</th><th>Магазини</th><th>Створив</th><th>Останній файл</th><th></th></tr></thead><tbody>${r.keys.map((k) => `<tr>
          <td><code>${esc(k.prefix)}…</code></td><td>${esc(k.shop)}</td><td>${esc(k.by)} ${dd(k.created_at)}</td><td>${k.used_at ? dd(k.used_at) : '<span class="muted">ще не було</span>'}</td>
          <td><button class="btn sm danger" data-rev="${esc(k.prefix)}">Відкликати</button></td></tr>`).join('')}</tbody></table>` : '<p class="small muted">Ключів ще немає.</p>'}
        <button class="btn primary" id="eaNewKey">Створити ключ</button>`;
      const ck = $('#eaCopyKey', m.el);
      if (ck) ck.onclick = () => navigator.clipboard?.writeText(fresh).then(() => toast('Ключ скопійовано.'), () => toast('Виділіть ключ вручну.', true));
      $('#eaNewKey', m.el).onclick = async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        try { const k = await api('POST', '/api/mp/epc-ads/keys', {}); await draw(k.key); } catch (err) { toast(err.message, true); btn.disabled = false; }
      };
      $$('[data-rev]', m.el).forEach((b) => (b.onclick = async () => {
        const prefix = b.dataset.rev;
        if (!(await confirmDanger(`Ключ ${prefix}…`, 'Програма на ПК з цим ключем перестане надсилати файли.', 'Відкликати'))) return;
        try { await api('DELETE', `/api/mp/epc-ads/keys/${encodeURIComponent(prefix)}`); toast('Ключ відкликано.'); draw(); } catch (err) { toast(err.message, true); }
      }));
    };
    draw();
  }

  // Дата старту для кампанії з папки на ПК (або змінити): одне поле.
  function askStart(id, title, cur, done) {
    const m = modal(`Дата старту реклами — «${esc(title)}»`, `
      <div class="f"><span>Дата старту реклами</span><input type="date" id="eaS" value="${esc(cur || '')}"></div>
      <div class="small muted">Запам'ятається для всіх файлів цієї кампанії: «Усі замовлення» рахуємо від неї.</div>`, {
      footer: '<button class="btn" data-close>Скасувати</button><button class="btn primary" id="eaSOk">Зберегти</button>', focus: '#eaS',
    });
    $('#eaSOk', m.el).onclick = async (e) => {
      const btn = e.currentTarget;
      const v = $('#eaS', m.el).value;
      if (!v) { toast('Вкажіть дату.', true); return; }
      btn.disabled = true;
      try { await api('POST', `/api/mp/epc-ads/${encodeURIComponent(id)}/start`, { account: st.account, start: v }); m.close(); toast('Дату старту збережено.'); done(); } catch (err) { toast(err.message, true); btn.disabled = false; }
    };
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
      ${chk.other_shop ? `<div class="alert warn">Схоже, ці товари — з магазину <b>«${esc(chk.other_shop)}»</b>, а вибрано «${esc(shop)}». Перевірте магазин перед збереженням.</div>` : ''}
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
        <td class="nowrap">${x.need_start ? `<span class="badge warn">Вкажіть дату старту</span>${canEdit() ? ` <button class="btn sm" data-start="${esc(x.id)}" data-title="${esc(x.title)}">Вказати</button>` : ''} – ${dd(x.upload.to)}` : `${dd(x.upload.from)} – ${dd(x.upload.to)}`}<div class="small muted">завантажено ${dd(x.upload.at)}${/^Папка/.test(x.upload.by || '') ? ' · з папки на ПК' : ''}</div></td>
        <td class="r nowrap">${uah(x.stat.spend)}</td><td class="r">${n0(x.stat.views)}</td><td class="r">${n0(x.stat.clicks)}</td><td class="r">${pct(x.stat.ctr)}</td>
        <td class="r nowrap">${x.stat.cpc == null ? '—' : uah(x.stat.cpc)}</td><td class="r nowrap">${x.stat.cpo == null ? '—' : uah(x.stat.cpo)}</td>
        <td class="r ad-per">${drrTag(x.stat.drr)}</td><td class="r ad-per">${sumCell(x.stat.ad_sum, x.stat.orders)}</td><td class="r ad-per">${sumCell(x.stat.all.sum, x.stat.all.orders)}</td>
      </tr>`).join('')}</tbody></table></div>${help}`;
    $$('[data-c]').forEach((tr) => (tr.onclick = (e) => { if (e.target.closest('[data-start]')) return; location.hash = `#/mpepcads/${tr.dataset.c}`; }));
    $$('[data-start]').forEach((b) => (b.onclick = (e) => { e.stopPropagation(); askStart(b.dataset.start, b.dataset.title, '', viewList); }));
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
          <div class="small muted">Період реклами: ${c.start ? dd(c.start) : '<b class="ad-w">дата старту не вказана</b>'} – ${dd(d.upload.to)} · завантажив ${esc(d.upload.by || '—')} ${dd(d.upload.at)}${canEdit() && c.start ? ' · <a href="#" id="eaChgStart">змінити дату старту</a>' : ''}</div>
          ${d.uploads.length > 1 ? `<div class="small" style="margin-top:6px">Файл станом на: <select id="eaUp">${d.uploads.map((u) => `<option value="${u.id}" ${u.id === d.upload.id ? 'selected' : ''}>${dd(u.to)}</option>`).join('')}</select></div>` : ''}
        </div>
        <div class="ad-kpi">
          <div class="mp-box"><div class="mp-cap">Витрати</div><b>${uah(c.spend)}</b><div class="small muted">CPC ${c.cpc == null ? '—' : uah(c.cpc)}</div></div>
          <div class="mp-box"><div class="mp-cap">З реклами</div><b>${uah(c.ad_sum)}</b><div class="small muted">${n0(c.orders)} замовл. · CPO ${c.cpo == null ? '—' : uah(c.cpo)}</div></div>
          <div class="mp-box"><div class="mp-cap">ДРР</div><b>${drrTag(c.drr)}</b></div>
          <div class="mp-box"><div class="mp-cap">Покази / кліки</div><b>${n0(c.views)} / ${n0(c.clicks)}</b><div class="small muted">CTR ${pct(c.ctr)}</div></div>
          <div class="mp-box" title="Усі замовлення товарів кампанії в магазині Епіцентру від старту реклами до дня «станом на» (без скасованих і відмов)"><div class="mp-cap">Усі замовлення товарів</div><b>${uah(c.all.sum)}</b><div class="small muted">${n0(c.all.orders)} замовл.${shareOf(c.orders, c.all.orders) != null ? ` · з реклами ${nf.format(shareOf(c.orders, c.all.orders))}%` : ''}</div></div>
        </div>
        ${d.need_start ? `<div class="alert warn">Кампанія прийшла з папки на ПК — вкажіть дату старту реклами, щоб порахувати «Усі замовлення».${canEdit() ? ' <button class="btn sm primary" id="eaSetStart">Вказати дату старту</button>' : ''}</div>` : ''}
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
      const ss = $('#eaSetStart') || $('#eaChgStart');
      if (ss) ss.onclick = (e) => { e.preventDefault(); askStart(id, c.title, c.start, () => viewCampaign(id, uploadId)); };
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
