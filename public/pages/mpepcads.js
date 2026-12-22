// Маркетплейси → «Реклама Епіцентру»: статистика Epicentr Ads з файлів CSV (API реклами в Епіцентру немає).
// Сервер — src/modules/market/epcads.js. Цифри у файлі — за весь час кампанії; період — від дати старту реклами
// (вводять при першому завантаженні кампанії, далі вона з пам'яті) до дня «станом на». Екран рахує за обраний період
// (GET /api/mp/epc-ads/stat): продажі — по днях, реклама — різниця між файлами; відсотки витрат від реклами, усіх продажів і магазину.
import { esc } from '../invoice.js';
import { $, $$, main, api, toast, modal, confirmDanger } from '../core/ui.js';
import { readXlsx } from '../core/xlsx.js';

const nf = new Intl.NumberFormat('uk-UA', { maximumFractionDigits: 2 });
const n0 = (v) => nf.format(Math.round(Number(v) || 0));
const uah = (v) => `${nf.format(Number(v) || 0)} ₴`;
const pct = (v) => (v == null ? '—' : `${nf.format(v)}%`);
const dd = (d) => (d ? String(d).slice(0, 10).split('-').reverse().join('.') : '');
const drrCls = (v) => (v == null ? '' : v <= 10 ? 'ad-g' : v <= 20 ? 'ad-w' : 'ad-r');

// Текст файлу: UTF-8, а якщо ні — Windows-1251 (Excel інколи зберігає так).
async function fileText(f) {
  const buf = await f.arrayBuffer();
  const utf = new TextDecoder('utf-8').decode(buf);
  return utf.includes('�') ? new TextDecoder('windows-1251').decode(buf) : utf;
}

export function createMpEpcAdsPage({ can = () => true } = {}) {
  const canEdit = () => can('market.edit');
  const st = { account: '', sort: 'spend', dir: -1, p: 'files', from: '', to: '', g: '', cols: ['ad', 'sal', 'res', 'day'] };
  try { Object.assign(st, JSON.parse(localStorage.getItem('mpEpcAds') || '{}')); } catch { /* */ }
  const save = () => { try { localStorage.setItem('mpEpcAds', JSON.stringify({ account: st.account, sort: st.sort, dir: st.dir, p: st.p || 'files', cols: st.cols })); } catch { /* */ } };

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
    Дату старту реклами вказуєте при першому завантаженні кампанії — далі вона береться з пам'яті. Можна й не завантажувати вручну: «📁 Папка на ПК» — програма сама надсилає файли з папки. Реклама за період — різниця між файлами,
    тому що частіше файли, то точніші витрати.</div>`;
  const ordersNote = (d, from) => (d.orders_from && from && Date.parse(d.orders_from) - Date.parse(from) > 3 * 86400e3 // до 3 днів — просто не було замовлень
    ? `<div class="alert warn small">Замовлення Епіцентру на порталі є лише з ${dd(d.orders_from)} — продажі до цієї дати не враховано.</div>` : '');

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
      <div class="small muted">Запам'ятається для всіх файлів цієї кампанії: продажі рахуємо від неї.</div>`, {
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

  // ---------- екран: період, відсотки витрат, графік, таблиці ----------
  const PERS = [['files', 'Від попереднього файлу'], ['7', '7 днів'], ['14', '14 днів'], ['30', '30 днів'], ['m', 'Цей місяць'], ['pm', 'Минулий місяць'], ['all', 'Весь час реклами']];
  const GROUPS = [['ad', 'Реклама за період'], ['sal', 'Продажі за період'], ['res', 'Відсоток витрат'], ['day', 'Усі продажі по днях'], ['life', 'За весь час реклами']];
  const n1 = new Intl.NumberFormat('uk-UA', { maximumFractionDigits: 1 });
  const p1 = (v) => (v == null ? '—' : `${n1.format(v)} %`);
  const u0 = (v) => `${n0(v)} ₴`;
  const ds = (d) => `${d.slice(8)}.${d.slice(5, 7)}`;
  let seq = 0;

  // Висновок за період. Менше 100 кліків — рано судити (порада Епіцентру), якщо реклама ще не окупилась.
  function verdict(x) {
    if (x.need_start) return ['', 'Вкажіть дату старту', 'Без дати старту кампанії продажі й витрати за період не порахувати'];
    if (x.spend < 1) return ['', 'Немає витрат', 'За цей період реклама не витрачала коштів'];
    if (x.ad_sum > 0 && x.drr <= 5) return ['ok', 'Окупається — можна більше', 'Витрати — до 5 % від продажів з реклами'];
    if (x.ad_sum > 0 && x.drr <= 10) return ['ok', 'Окупається', 'Витрати — до 10 % від продажів з реклами'];
    if (x.clicks < 100) return ['', `Мало кліків — ${n0(x.clicks)}`, 'Епіцентр радить оцінювати рекламу після ~100 кліків'];
    const low = x.share != null && x.share <= 10;
    if (x.ad_sum > 0) {
      if (low) return ['warn', 'Стежити', `Від продажів з реклами — ${p1(x.drr)}, але від усіх продажів лише ${p1(x.share)}`];
      return x.drr <= 20 ? ['warn', 'Стежити', 'Витрати — 10–20 % від продажів з реклами'] : ['bad', 'Дорого', 'Витрати — понад 20 % від продажів з реклами'];
    }
    return low ? ['warn', 'Продається без реклами', 'Кліки є, продажів з реклами немає, але товар купують'] : ['bad', 'Кліки є, продажів немає', 'Перевірте ціну, фото й відгуки товару'];
  }

  // Стовпчики: два окремі графіки (різний масштаб) з підказкою під курсором.
  function chart(el, d, step) {
    const B = [];
    for (let i = 0; i < d.days.length; i += step) {
      const part = d.days.slice(i, i + step);
      const sum = (k) => part.reduce((s, x) => s + x[k], 0);
      B.push({ d: part[0].d, e: part[part.length - 1].d, sum: sum('sum'), orders: sum('orders'), spend: sum('spend'), approx: !(i ? d.days[i - 1].known : d.known0) || !part[part.length - 1].known });
    }
    const W = Math.max(300, Math.round(el.clientWidth || 900)); const L = 54; const H = 118; const bw = (W - L - 6) / B.length;
    const lab = Math.ceil(B.length / (W < 600 ? 5 : 12));
    const pane = (k, col, title, hatch) => {
      const mx = Math.max(1, ...B.map((b) => b[k]));
      const pw = 10 ** Math.floor(Math.log10(mx));
      const top = [1, 2, 2.5, 5, 10].map((q) => q * pw).find((v) => v >= mx) || mx;
      const y = (v) => H - (v / top) * (H - 14);
      const bars = B.map((b, i) => {
        const v = Math.max(0, b[k]); const w = Math.min(34, Math.max(1.5, bw - 2)); const x = L + i * bw + (bw - w) / 2; const yy = y(v); const q = Math.min(4, w / 2, H - yy);
        return `${v > 0 ? `<path d="M${x} ${H}V${yy + q}q0 ${-q} ${q} ${-q}h${w - 2 * q}q${q} 0 ${q} ${q}V${H}z" fill="${hatch && b.approx ? 'url(#eaHatch)' : col}"/>` : ''}
          ${i % lab === 0 ? `<text x="${L + i * bw + bw / 2}" y="${H + 15}" text-anchor="middle">${ds(b.d)}</text>` : ''}<rect data-i="${i}" x="${L + i * bw}" y="0" width="${bw}" height="${H}" fill="transparent"/>`;
      }).join('');
      return `<div class="small ea-ct"><i style="background:${col}"></i>${title}</div><svg viewBox="0 0 ${W} ${H + 20}" role="img" aria-label="${title.replace(/<[^>]+>/g, '')}">
        ${hatch ? `<defs><pattern id="eaHatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" fill="#fbe3cf"/><rect width="3" height="6" fill="${col}"/></pattern></defs>` : ''}
        ${[0, 0.5, 1].map((q) => `<line x1="${L}" x2="${W - 6}" y1="${y(top * q)}" y2="${y(top * q)}"/><text x="${L - 6}" y="${y(top * q) + 4}" text-anchor="end">${top * q >= 1000 ? `${n1.format((top * q) / 1000)} тис` : n1.format(top * q)}</text>`).join('')}${bars}</svg>`;
    };
    el.innerHTML = `${pane('sum', '#0f766e', 'Усі продажі рекламованих товарів, ₴')}${pane('spend', '#c2570c', 'Витрати на рекламу, ₴ <span class="muted">(штриховка — приблизно: сума між файлами розподілена рівномірно)</span>', true)}<div class="ea-tip" hidden></div>`;
    const tip = $('.ea-tip', el);
    $$('[data-i]', el).forEach((r) => {
      r.onpointermove = (e) => {
        const b = B[r.dataset.i]; const o = el.getBoundingClientRect();
        tip.hidden = false;
        tip.innerHTML = `<b>${ds(b.d)}${b.e !== b.d ? `–${ds(b.e)}` : ''}</b><br>Продажі: ${u0(b.sum)} · ${n0(b.orders)} замовл.<br>Витрати: ${b.approx ? '≈ ' : ''}${u0(b.spend)}<br>Витрати від продажів: ${b.sum > 0 ? p1((b.spend / b.sum) * 100) : '—'}`;
        tip.style.left = `${Math.max(0, Math.min(o.width - tip.offsetWidth, e.clientX - o.left + 12))}px`;
        tip.style.top = `${e.clientY - o.top + 12}px`;
      };
      r.onpointerleave = () => { tip.hidden = true; };
    });
  }

  async function view(id = '') {
    const list = await shops();
    if (!list.length) { main.innerHTML = '<div class="card empty">Немає доступних магазинів Епіцентру.</div>'; return; }
    if (!list.some((s) => String(s.id) === String(st.account))) st.account = String(list[0].id);
    main.innerHTML = `${head(list, id ? '<a href="#/mpepcads" class="muted" aria-label="До всіх кампаній">←</a> ' : '')}<div id="eaBody"><div class="card"><span class="spinner"></span> Завантажую…</div></div>`;
    wireHead(list, () => view(''));
    let tab = id ? 'prod' : 'camp';
    let d;
    const load = async () => {
      const my = ++seq;
      const box = $('#eaBody');
      box.classList.add('ea-busy');
      const per = st.p ? `p=${st.p}` : `from=${st.from}&to=${st.to}`;
      try {
        const r = await api('GET', `/api/mp/epc-ads/stat?account=${encodeURIComponent(st.account)}${id ? `&campaign=${encodeURIComponent(id)}` : ''}&${per}`);
        if (my !== seq || !box.isConnected) return;
        d = r;
      } catch (e) {
        if (my !== seq || !box.isConnected) return;
        if (d) toast(e.message, true); else box.innerHTML = `<div class="alert bad">${esc(e.message)}</div>`;
        box.classList.remove('ea-busy');
        return;
      }
      box.classList.remove('ea-busy');
      draw();
    };

    const note = () => {
      const L = d.campaigns.filter((x) => x.approx && !x.need_start);
      if (!L.length) return d.campaigns.some((x) => x.need_start) ? '' : `<div class="alert ok small">Усі цифри за ${dd(d.from)} – ${dd(d.to)} точні: є файли реклами на початок і кінець періоду.</div>`;
      const before = new Date(Date.parse(`${d.from}T00:00:00Z`) - 86400e3).toISOString().slice(0, 10);
      const miss = [L.some((x) => x.no_from) ? ds(before) : '', L.some((x) => x.no_to) ? ds(d.to) : ''].filter(Boolean).join(' і ');
      const who = L.length < d.campaigns.length ? ` для ${L.length <= 3 ? L.map((x) => `«${esc(x.title)}»`).join(', ') : `${L.length} кампаній`}` : '';
      const last = L.map((x) => x.last_to).sort()[0];
      return `<div class="alert warn small"><b>Продажі за ${dd(d.from)} – ${dd(d.to)} точні, а витрати й дані реклами — приблизні (≈).</b> Немає файлу реклами на ${miss}${who}, тому суму між файлами розподілено рівномірно по днях.
        ${last < d.to ? `Після ${dd(last)} даних реклами ще немає.` : ''} Щоб витрати за будь-який період були точними, кладіть файли в папку щодня.</div>`;
    };

    const draw = () => {
      const box = $('#eaBody');
      if (!d.campaigns.length) { box.innerHTML = `<div class="card empty">Ще немає завантажених кампаній.${canEdit() ? ' Натисніть «Завантажити файл статистики» вгорі.' : ''}</div>${help}`; return; }
      const t = d.total; const ap = t.approx ? '≈ ' : ''; const camp = id ? d.campaigns[0] : null;
      const hero = (cap, v, sub, title) => `<div class="card ea-k" title="${esc(title)}"><div class="small muted">${cap}</div><b class="${drrCls(v)}">${v == null ? '—' : ap + p1(v)}</b>
        <div class="ea-meter ${drrCls(v)}"><i style="width:${Math.min(100, (v || 0) * 5)}%"></i></div><div class="small muted">${sub}</div></div>`;
      const kpi = (cap, v, sub, title = '') => `<div class="card ea-k" title="${esc(title)}"><div class="small muted">${cap}</div><b>${v}</b><div class="small muted">${sub}</div></div>`;
      const up = t.prev && t.prev.sum > 0 ? Math.round((t.sum / t.prev.sum - 1) * 100) : null;
      const waste = d.campaigns.flatMap((x) => x.items).filter((x) => x.spend >= 1 && !(x.ad_sum > 0));
      const noStart = d.campaigns.filter((x) => x.need_start);
      const step = st.g === '7' || (st.g !== '1' && d.days.length > 45) ? 7 : 1;
      box.innerHTML = `
        ${camp ? `<div class="card ea-camp"><b>${esc(camp.title)}</b> <span class="small muted">ID ${esc(camp.id)} · ${camp.start ? `реклама з ${dd(camp.start)}` : 'дата старту не вказана'} · останній файл — ${dd(camp.last_to)}${canEdit() && camp.start ? ` · <a href="#" data-start="${esc(camp.id)}">змінити дату старту</a>` : ''}</span></div>` : ''}
        <div class="card ea-per"><div class="ea-chips">${PERS.map(([k, n]) => `<button class="chip ${st.p === k ? 'on' : ''}" data-p="${k}">${n}</button>`).join('')}</div>
          <div class="ea-dates"><label>з <input type="date" id="eaFrom" value="${d.from}" max="${d.today}"></label><label>до <input type="date" id="eaTill" value="${d.to}" max="${d.today}"></label></div></div>
        ${noStart.map((x) => `<div class="alert warn small">Кампанія «${esc(x.title)}» — нова: вкажіть дату старту реклами, щоб порахувати продажі й витрати.${canEdit() ? ` <button class="btn sm primary" data-start="${esc(x.id)}">Вказати дату старту</button>` : ''}</div>`).join('')}
        ${note()}${ordersNote(d, d.from)}
        <div class="ea-hero">
          ${hero('Витрати від продажів <b>з реклами</b> (ДРР)', t.drr, t.ad_sum > 0 ? `${ap}${u0(t.spend)} з ${ap}${u0(t.ad_sum)}` : 'За період продажів з реклами немає', 'Витрати ÷ сума замовлень, які Епіцентр зарахував рекламі')}
          ${hero('Витрати від <b>усіх продажів</b> рекламованих товарів', t.share, `${ap}${u0(t.spend)} з ${u0(t.sum)}`, 'Витрати ÷ усі продажі цих товарів у магазині, з реклами й без')}
          ${hero('Витрати від продажів <b>усього магазину</b>', t.shop.share, `${ap}${u0(t.spend)} з ${u0(t.shop.sum)} · ${n0(t.shop.orders)} замовл.`, 'Витрати ÷ усі продажі магазину Епіцентру за період')}
        </div>
        <div class="ea-kpi">
          ${kpi('Витрати', ap + u0(t.spend), `${ap}${u0(t.per_day)} на день`)}
          ${kpi('Продажі з реклами', ap + u0(t.ad_sum), `${ap}${n0(t.ad_orders)} замовл.`)}
          ${kpi('Усі продажі товарів', u0(t.sum), `${n0(t.orders)} замовл.${up == null ? '' : ` · ${up > 0 ? '+' : ''}${up} % до попереднього періоду`}`, t.prev ? `Попередній період ${dd(t.prev.from)} – ${dd(t.prev.to)}: ${u0(t.prev.sum)}` : '')}
          ${kpi('Частка реклами', t.ad_share == null ? '—' : ap + p1(t.ad_share), 'у продажах цих товарів')}
          ${kpi('Ціна замовлення', t.cpo == null ? '—' : ap + u0(t.cpo), 'витрати на 1 замовлення з реклами')}
          ${kpi('Кліки', ap + n0(t.clicks), `CTR ${pct(t.ctr)} · ${t.cpc == null ? '—' : uah(t.cpc)} за клік`)}
        </div>
        ${waste.length ? `<div class="small muted ea-waste">Без продажів з реклами за період: <b>${waste.length} тов.</b>, витрати ${ap}${u0(waste.reduce((s, x) => s + x.spend, 0))}.</div>` : ''}
        <div class="card"><div class="ea-line"><b>Продажі та витрати</b><span class="ad-sw"><button class="chip ${step === 1 ? 'on' : ''}" data-g="1">Дні</button><button class="chip ${step === 7 ? 'on' : ''}" data-g="7">Тижні</button></span></div><div id="eaChart" class="ea-chart"></div></div>
        <div class="ea-line ea-tabs"><span class="ad-sw">${[...(id ? [['prod', `Товари · ${camp.items.length}`]] : [['camp', `Кампанії · ${d.campaigns.length}`], ['prod', `Усі товари · ${d.campaigns.reduce((s, x) => s + x.items.length, 0)}`]]), ['file', 'Файли']].map(([k, n]) => `<button class="chip ${tab === k ? 'on' : ''}" data-tab="${k}">${n}</button>`).join('')}</span>
          ${tab === 'file' ? '' : `<details class="ea-cols"><summary class="btn sm">Колонки ▾</summary><div class="card">${GROUPS.map(([k, n]) => `<label><input type="checkbox" data-col="${k}" ${st.cols.includes(k) ? 'checked' : ''}> ${n}</label>`).join('')}</div></details>`}</div>
        <div id="eaTab"></div>${help}`;
      chart($('#eaChart'), d, step);
      drawTab();
      $$('[data-p]', box).forEach((b) => (b.onclick = () => { st.p = b.dataset.p; save(); load(); }));
      const dates = () => {
        const a = $('#eaFrom').value; const b = $('#eaTill').value;
        if (!a || !b) return;
        if (a > b) { toast('Початок періоду пізніший за кінець.', true); return; }
        st.p = ''; st.from = a; st.to = b; load();
      };
      $('#eaFrom').onchange = dates; $('#eaTill').onchange = dates;
      $$('[data-g]', box).forEach((b) => (b.onclick = () => { st.g = b.dataset.g; draw(); }));
      $$('[data-tab]', box).forEach((b) => (b.onclick = () => { tab = b.dataset.tab; const y = scrollY; draw(); scrollTo(0, y); }));
      $$('[data-col]', box).forEach((b) => (b.onchange = () => { st.cols = GROUPS.map((g) => g[0]).filter((k) => (k === b.dataset.col ? b.checked : st.cols.includes(k))); save(); drawTab(); }));
      $$('[data-start]', box).forEach((b) => (b.onclick = (e) => { e.preventDefault(); const k = d.campaigns.find((x) => x.id === b.dataset.start); askStart(k.id, k.title, k.start, load); }));
    };

    // Колонки: [ключ сортування, заголовок, вміст, числове значення]
    const A = (x) => (x.approx ? '≈ ' : '');
    const two = (sum, n, a = '') => (sum || n ? `<b class="nowrap">${a}${u0(sum)}</b><div class="small muted nowrap">${a}${n0(n)} замовл.</div>` : '<span class="muted">0</span>');
    const per = (v) => `<b class="${drrCls(v)} nowrap">${p1(v)}</b>`;
    const COLS = {
      ad: ['ad-per', [['spend', 'Витрати', (x) => `<b class="nowrap">${A(x)}${u0(x.spend)}</b>`], ['views', 'Покази', (x) => A(x) + n0(x.views)], ['clicks', 'Кліки', (x) => A(x) + n0(x.clicks)], ['ctr', 'CTR', (x) => pct(x.ctr)], ['cpc', 'За клік', (x) => (x.cpc == null ? '—' : uah(x.cpc))]]],
      sal: ['ad-res', [['ad_sum', 'З реклами', (x) => two(x.ad_sum, x.ad_orders, A(x))], ['sum', 'Усі продажі', (x) => two(x.sum, x.orders)], ['ad_share', 'Частка<br>реклами', (x) => p1(x.ad_share)]]],
      res: ['ad-per', [['drr', 'від продажів<br>з реклами', (x) => per(x.drr)], ['share', 'від усіх<br>продажів', (x) => per(x.share)]]],
      day: ['ad-day', [['td', 'Сьогодні', (x) => two(x.td.sum, x.td.orders), (x) => x.td.sum], ['yd', 'Вчора', (x) => two(x.yd.sum, x.yd.orders), (x) => x.yd.sum], ['d7', '7 днів', (x) => two(x.d7.sum, x.d7.orders), (x) => x.d7.sum]]],
      life: ['', [['lsp', 'Витрати', (x) => u0(x.life.spend), (x) => x.life.spend], ['lad', 'З реклами', (x) => two(x.life.ad_sum, x.life.ad_orders), (x) => x.life.ad_sum], ['lsum', 'Усі продажі', (x) => two(x.life.sum, x.life.orders), (x) => x.life.sum], ['ldrr', '% від<br>реклами', (x) => per(x.life.drr), (x) => x.life.drr], ['lsh', '% від<br>усіх', (x) => per(x.life.share), (x) => x.life.share]]],
    };
    function drawTab() {
      const el = $('#eaTab');
      if (tab === 'file') { drawFiles(el); return; }
      const g = GROUPS.filter(([k]) => st.cols.includes(k)).map(([k, n]) => [n, ...COLS[k]]);
      const rows = tab === 'camp' ? [...d.campaigns] : d.campaigns.flatMap((k) => k.items.map((x) => ({ ...x, need_start: k.need_start, camp: k.title })));
      const col = Object.values(COLS).flatMap((x) => x[1]).find((x) => x[0] === st.sort);
      const val = col ? (col[3] || ((x) => x[col[0]])) : null;
      const nm = (x) => x.title || x.name;
      rows.sort((a, b) => (val ? st.dir * ((val(a) ?? -1) - (val(b) ?? -1)) : st.dir * nm(a).localeCompare(nm(b), 'uk')));
      const arrow = (k) => (st.sort === k ? (st.dir > 0 ? ' ↑' : ' ↓') : '');
      const cells = (x) => g.map(([, cls, cs]) => cs.map((q, i) => `<td class="r ${cls} ${i ? '' : 'ad-sep'}">${q[2](x)}</td>`).join('')).join('');
      const first = (x) => (tab === 'camp' ? `<a href="#/mpepcads/${esc(x.id)}"><b>${esc(x.title)}</b></a><div class="small muted">${x.items.length} тов. · ${x.start ? `з ${dd(x.start)}` : 'без дати старту'}</div>`
        : `<div class="ea-item">${x.photo ? `<img src="${esc(x.photo)}" alt="" width="40" height="40" loading="lazy">` : ''}<div>${/^https:\/\//.test(x.url) ? `<a href="${esc(x.url)}" target="_blank" rel="noopener" class="ea-name" title="${esc(x.name)}">${esc(x.name)}</a>` : `<span class="ea-name" title="${esc(x.name)}">${esc(x.name)}</span>`}<div class="small muted">${uah(x.price)}${x.code ? ` · ${esc(x.code)}` : ''}${id ? '' : ` · ${esc(x.camp)}`}</div></div></div>`);
      el.innerHTML = `<div class="table-wrap card ea-wrap"><table class="list no-cards ad-table ad-v1 ea-table"><thead>
          <tr class="ad-gh"><th>${tab === 'camp' ? 'Кампанія' : 'Товар'}</th><th></th>${g.map(([n, cls, cs]) => `<th colspan="${cs.length}" class="${cls} ad-sep">${n}</th>`).join('')}</tr>
          <tr><th><a href="#" class="ad-sort" data-s="name">Назва${arrow('name')}</a></th><th>Висновок</th>${g.map(([, cls, cs]) => cs.map((q, i) => `<th class="r ${cls} ${i ? '' : 'ad-sep'}"><a href="#" class="ad-sort" data-s="${q[0]}">${q[1]}${arrow(q[0])}</a></th>`).join('')).join('')}</tr></thead>
        <tbody>${rows.map((x) => { const v = verdict(x); return `<tr><td>${first(x)}</td><td><span class="ad-v ${v[0]}" title="${esc(v[2])}">${v[1]}</span></td>${cells(x)}</tr>`; }).join('')}</tbody>
        <tfoot><tr><td>Разом · ${rows.length}</td><td></td>${cells(d.total)}</tr></tfoot></table></div>
        <div class="small muted ea-leg">Відсоток витрат: <span class="ad-g">до 10 % — добре</span> · <span class="ad-w">10–20 % — стежити</span> · <span class="ad-r">понад 20 % — дорого</span>. Продажі — без скасованих, відмов і повернень. Кількість замовлень з реклами по товарах приблизна: Епіцентр дає лише суму.</div>`;
      $$('[data-s]', el).forEach((a) => (a.onclick = (e) => {
        e.preventDefault();
        const k = a.dataset.s; const pos = ['.ea-wrap', '.ea-table'].map((q) => [q, $(q, el).scrollLeft]); // на телефоні гортається сама таблиця
        st.dir = st.sort === k ? -st.dir : (k === 'name' ? 1 : -1); st.sort = k; save(); drawTab();
        for (const [q, x] of pos) $(q, el).scrollLeft = x;
      }));
    }
    function drawFiles(el) {
      el.innerHTML = `<div class="small muted">Витрати точні між будь-якими двома датами, на які є файл. Щоб видалити помилковий файл, натисніть ×.</div>
        <div class="table-wrap card ea-wrap"><table class="list"><thead><tr><th>Кампанія</th><th>Файли станом на</th></tr></thead><tbody>${d.campaigns.map((k) => `<tr><td><b>${esc(k.title)}</b><div class="small muted">ID ${esc(k.id)}</div></td>
          <td><div class="ea-files">${k.files.map((f) => `<span class="ea-file" title="Завантажив: ${esc(f.by || '—')}, ${dd(f.at)}">${dd(f.to)}${canEdit() ? `<button data-del="${f.id}" data-to="${f.to}" data-c="${esc(k.title)}" aria-label="Видалити файл станом на ${dd(f.to)}">×</button>` : ''}</span>`).join('')}</div></td></tr>`).join('')}</tbody></table></div>`;
      $$('[data-del]', el).forEach((b) => (b.onclick = async () => {
        if (!(await confirmDanger(`Файл «${b.dataset.c}» станом на ${dd(b.dataset.to)}`, 'Статистику з цього файлу буде видалено з порталу. У кабінеті Epicentr Ads нічого не зміниться.', 'Видалити'))) return;
        try {
          const r = await api('DELETE', `/api/mp/epc-ads/upload/${b.dataset.del}`);
          toast('Файл видалено.');
          if (id && !r.campaign_left) location.hash = '#/mpepcads'; else load();
        } catch (e) { toast(e.message, true); }
      }));
    }
    await load();
  }

  return { viewMpEpcAds: (id) => view(id || '').catch((e) => toast(e.message, true)) };
}
