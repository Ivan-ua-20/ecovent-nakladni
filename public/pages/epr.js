// Рітейл → Епіцентр: відправки на склади Епіцентру. Кроки: замовлення → ТТН (за шаблоном договору) → покупець з ТТН →
// товари й ціни (товари LP-CRM) → LP-CRM. Друк: експрес-накладна НП A4 (обов'язково) і маркування — з перевіркою забору кур'єром.
import { esc, money } from '../invoice.js';
import { $, $$, main, api, toast, modal, confirmDanger, fmtDateTime, todayKyiv } from '../core/ui.js';
import { renderTtnForm, ttnDoneHtml, wireTtnDone } from './npttn.js';
import { printNp, printFiles } from './np-print.js';

const FILTERS = { '': 'Усі', nodocs: 'Чекаємо рахунок / накладну', nottn: 'Без ТТН', noprod: 'Без товарів', nocrm: 'Не в LP-CRM', noprint: 'Не надруковано A4' };
const ua = (d) => (/^\d{4}-\d{2}-\d{2}/.test(d || '') ? d.slice(0, 10).split('-').reverse().join('.') : d || '');
export const descOf = (tpl, o) => String(tpl || 'Замовлення № {номер} від {дата}').replace(/\{номер\}/g, o.num).replace(/\{дата\}/g, o.num_date || '').slice(0, 100);
const EPC = { edrpou: '32490244', orgName: 'ТОВ «ЕПІЦЕНТР К»' }; // отримувач завжди Епіцентр (сервер підставляє те саме)
const phone0 = (p) => String(p || '').replace(/\D/g, '').replace(/^38(?=0\d{9}$)/, '');
const phoneFmt = (p) => phone0(p).replace(/^(\d{3})(\d{3})(\d{2})(\d{2})$/, '$1 $2 $3 $4');
const pointAddr = (p) => [p.city?.name, p.type === 'warehouse' ? p.warehouse?.name : [p.street?.name, p.house, p.flat ? `оф. ${p.flat}` : ''].filter(Boolean).join(' ')].filter(Boolean).join(', ');
const pointWho = (p) => [p.last, p.first, p.middle].filter(Boolean).join(' ');
// Пошук точки: усі слова запиту — у місті, вулиці, прізвищі, телефоні чи GLN.
const pointMatch = (p, q) => { const h = `${p.name} ${pointAddr(p)} ${pointWho(p)} ${phone0(p.phone)} ${p.gln || ''}`.toLowerCase(); return q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => h.includes(w)); };
const pointHtml = (p) => `<b>${esc(pointAddr(p))}</b>${p.name ? ` <span class="badge">${esc(p.name)}</span>` : ''}<div class="small muted">${esc(pointWho(p))} · ${esc(phoneFmt(p.phone))}</div>`;
const HOW = { saved: ['ok', 'як минулого разу'], barcode: ['ok', 'за штрихкодом'], sku: ['ok', 'за артикулом'], check: ['warn', 'перевірте'], manual: ['ok', 'обрано вручну'], '': ['bad', 'оберіть товар'] };
const MAX_PDF = 5 * 1024 * 1024;
// Файл із диска → { name, data: base64 } для сервера.
export const readPdf = (file) => new Promise((resolve, reject) => {
  if (!file || !(/pdf/i.test(file.type) || /\.pdf$/i.test(file.name))) { reject(new Error('Потрібен файл PDF.')); return; }
  if (file.size > MAX_PDF) { reject(new Error('Файл завеликий (до 5 МБ).')); return; }
  const r = new FileReader();
  r.onload = () => resolve({ name: file.name, data: String(r.result).replace(/^data:[^,]*,/, '') });
  r.onerror = () => reject(new Error('Не вдалося прочитати файл — спробуйте ще раз.'));
  r.readAsDataURL(file);
});
const nm = (v) => Number(String(v ?? '').replace(/\s/g, '').replace(',', '.')) || 0;

// Підказки з довідника Нової пошти під полем.
const npSearch = (inp, res, url, pick, minLen = 2) => {
  let t = 0;
  inp.oninput = () => { clearTimeout(t); t = setTimeout(async () => {
    const u = url(inp.value.trim());
    if (!u || inp.value.trim().length < minLen) { res.innerHTML = ''; return; }
    try { const r = await api('GET', u); res.innerHTML = r.rows.slice(0, 30).map((x, i) => `<button type="button" data-i="${i}">${esc(x.name)}</button>`).join('') || '<div class="small muted" style="padding:7px 10px">Нічого не знайдено</div>'; $$('[data-i]', res).forEach((b) => (b.onmousedown = (e) => { e.preventDefault(); pick(r.rows[Number(b.dataset.i)]); res.innerHTML = ''; })); }
    catch (e) { res.innerHTML = `<div class="small" style="padding:7px 10px;color:var(--bad)">${esc(e.message)}</div>`; }
  }, 350); };
  inp.onblur = () => setTimeout(() => { res.innerHTML = ''; }, 150);
};

export function createEprPages(ctx) {
  const { can } = ctx;
  let accs = null;
  const loadAccs = async () => (accs = await api('GET', '/api/epr/accounts'));

  // ---------- додати замовлення: PDF Епіцентру заповнює все сам, або вручну ----------
  // tgId — PDF, який кинули в групу «Фінансові питання» (посилання бота).
  async function addOrder(tgId = '') {
    const list = (await loadAccs()).filter((a) => a.active);
    if (!list.length) { toast(can('api') ? 'Спершу додайте договір у «Епіцентр: налаштування»' : 'Власник ще не налаштував договір Епіцентру', true); return; }
    let r = null; // прочитане з PDF
    let pdf = null;
    const m = modal('Нове замовлення Епіцентру', `<div id="eoDrop" class="ep-drop"><input type="file" accept="application/pdf,.pdf" id="eoFile" hidden><div id="eoDropT"></div></div>
      <form id="eoF" class="form-stack" style="margin-top:12px">
      <div class="grid3"><label class="f"><span>Номер замовлення *</span><input name="num" required inputmode="numeric" placeholder="29041606089" autocomplete="off"></label>
        <label class="f"><span>Дата замовлення *</span><input type="date" name="num_date" value="${todayKyiv()}" required></label>
        <label class="f"><span>Дата поставки</span><input type="date" name="delivery_date"></label></div>
      ${list.length > 1 ? `<label class="f"><span>Договір Епіцентру *</span><select name="account"><option value="">— оберіть —</option>${list.map((a) => `<option value="${a.id}">${esc(a.name)}</option>`).join('')}</select></label>` : `<input type="hidden" name="account" value="${list[0].id}">`}
      <div id="eoPdf"></div></form>`, {
      wide: true, footer: `<button class="btn" data-close>Скасувати</button><button class="btn" id="eoSave">Створити</button>${can('np.ttn.create') ? '<button class="btn primary" id="eoTtn">Створити і перейти до ТТН</button>' : ''}`, focus: '[name=num]',
    });
    const f = $('#eoF', m.el);
    const box = $('#eoPdf', m.el);
    const drop = $('#eoDrop', m.el);
    const dropText = (html) => { $('#eoDropT', m.el).innerHTML = html; const p = $('#eoPick', m.el); if (p) p.onclick = () => $('#eoFile', m.el).click(); };
    const idle = () => dropText('<b>Перетягніть сюди PDF замовлення</b><div class="small muted" style="margin:4px 0 8px">Номер, точка, товари й ціни заповняться самі. Або впишіть номер і дату нижче.</div><button type="button" class="btn" id="eoPick">Обрати файл</button>');
    idle();
    const drawPdf = () => {
      if (!r) { box.innerHTML = '<div class="small muted">Номер перевіряється на повтор. Товари додасте в замовленні.</div>'; return; }
      const acc = list.find((a) => String(a.id) === f.account.value);
      if (acc && !r.point) r.point = acc.points.find((p) => p.gln && p.gln === r.gln) || null;
      const sum = r.lines.reduce((t, l) => t + l.price * l.qty, 0);
      box.innerHTML = `${r.dup ? `<div class="alert bad">Замовлення № ${esc(r.num)} уже є на порталі. <a href="#/eprorders/${r.dup.id}" data-close>Відкрити його</a></div>` : ''}
        <label class="f"><span>Точка доставки</span><select name="point"><option value="">— оберу під час створення ТТН —</option>${(acc?.points || []).map((p) => `<option value="${esc(p.id)}" ${p.id === r.point?.id ? 'selected' : ''}>${esc([p.name, pointAddr(p)].filter(Boolean).join(': '))}</option>`).join('')}</select></label>
        <div class="small" style="margin:4px 0 10px;color:var(--${r.point ? 'ok' : 'warn'})">${r.point ? `✓ Знайдено за кодом GLN ${esc(r.gln)}` : `У списку немає точки з GLN ${esc(r.gln || '—')}${r.place ? ` (${esc(r.place)})` : ''} — додайте GLN у «Точках Епіцентру»`}</div>
        <table class="list ep-lines"><thead><tr><th>У PDF</th><th>Товар LP-CRM</th><th>К-сть</th><th>Ціна з ПДВ</th></tr></thead><tbody>${r.lines.map((l, i) => `<tr class="${l.product && l.how !== 'check' ? '' : 'ep-warn'}">
          <td>${esc(l.name)}<div class="small muted">штрихкод ${esc(l.barcode || '—')}</div></td>
          <td>${l.product ? `<b>${esc(l.product.name)}</b> ` : ''}<span class="badge ${HOW[l.how][0]}">${HOW[l.how][1]}</span>
            <div class="btn-row" style="margin-top:4px">${l.how === 'check' ? `<button type="button" class="btn sm" data-yes="${i}">Так, це він</button>` : ''}<button type="button" class="btn sm" data-pick="${i}">${l.product ? 'Інший товар' : 'Обрати товар'}</button></div></td>
          <td style="white-space:nowrap">${l.qty} шт</td><td style="white-space:nowrap">${money(l.price)} грн</td></tr>
          <tr class="ep-pickrow" data-box="${i}" hidden><td colspan="4"><div class="ep-pick"><div class="ep-pick-h"><input placeholder="Пошук у LP-CRM: назва, артикул або ID" aria-label="Пошук товару LP-CRM" autocomplete="off"><button type="button" class="btn sm" data-pickx="${i}">Закрити</button></div><div class="np-res"></div></div></td></tr>`).join('')}</tbody></table>
        ${r.sum_ok && r.count_ok ? `<div class="alert ok">Сума товарів ${money(sum)} грн з ПДВ збігається із сумою в PDF.</div>` : `<div class="alert bad">Прочитано ${r.lines.length} з ${r.count ?? '?'} рядків на ${money(sum)} грн, у PDF — ${money(r.total || 0)} грн. Звірте із PDF: товари можна доповнити в замовленні.</div>`}
        <label class="check"><input type="checkbox" name="request" ${r.sum_ok && r.count_ok ? 'checked' : ''}> Одразу надіслати у «Фінансові питання» запит на рахунок і накладну</label>`;
      $$('[data-yes]', box).forEach((b) => (b.onclick = () => { keep(); const l = r.lines[b.dataset.yes]; l.how = 'manual'; l.remember = true; drawPdf(); }));
      $$('[data-pick]', box).forEach((b) => (b.onclick = () => {
        const i = Number(b.dataset.pick);
        const bx = $(`[data-box="${i}"]`, box);
        $$('[data-box]', box).forEach((x) => { x.hidden = x !== bx; });
        const inp = $('input', bx);
        $('[data-pickx]', bx).onclick = () => { bx.hidden = true; };
        productSearch(inp, $('.np-res', bx), (p) => { keep(); Object.assign(r.lines[i], { product: { id: String(p.id), name: p.name, sku: p.sku || p.code || '' }, how: 'manual', remember: true }); drawPdf(); }, { stay: true });
        inp.focus();
        bx.scrollIntoView({ block: 'nearest' });
      }));
    };
    // перемальовуємо список товарів — обрана точка й галочка лишаються
    const keep = () => { r.point = list.find((a) => String(a.id) === f.account.value)?.points.find((p) => p.id === f.point.value) || null; };
    const fill = (x, file) => {
      r = x; pdf = file;
      f.num.value = r.num; f.num_date.value = r.num_date; f.delivery_date.value = r.delivery_date || '';
      if (r.account_id) f.account.value = String(r.account_id);
      dropText(`<b>${esc(file.name)}</b> <span class="badge ok">прочитано</span> <button type="button" class="btn sm" id="eoPick">Інший файл</button>`);
      drawPdf();
    };
    const load = async (file) => {
      dropText('<span class="spinner"></span> Читаю PDF…');
      try { const x = await readPdf(file); fill(await api('POST', '/api/epr/pdf', x), x); } catch (e) { toast(e.message, true); r = null; pdf = null; idle(); drawPdf(); }
    };
    $('#eoFile', m.el).onchange = (e) => { if (e.target.files[0]) load(e.target.files[0]); e.target.value = ''; };
    drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('on'); };
    drop.ondragleave = () => drop.classList.remove('on');
    drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('on'); if (e.dataTransfer.files[0]) load(e.dataTransfer.files[0]); };
    if (f.account.tagName === 'SELECT') f.account.onchange = () => { if (r) r.point = null; drawPdf(); };
    drawPdf();
    if (tgId) {
      dropText('<span class="spinner"></span> Беру PDF із групи…');
      try { const x = await api('GET', `/api/epr/tg/${tgId}`); fill(x, x.pdf); } catch (e) { toast(e.message, true); idle(); }
    }
    const go = async (ttn) => {
      if (!f.reportValidity()) return;
      if (!f.account.value) { toast('Оберіть договір Епіцентру', true); return; }
      if (r?.lines.some((l) => !l.product || l.how === 'check')) { toast('Оберіть товар LP-CRM у жовтих рядках', true); return; }
      const btns = $$('#eoSave, #eoTtn', m.el);
      btns.forEach((b) => { b.disabled = true; });
      try {
        const o = await api('POST', '/api/epr/orders', {
          account_id: Number(f.account.value), num: f.num.value.trim(), num_date: f.num_date.value, delivery_date: f.delivery_date.value,
          ...(r ? { gln: r.gln, point_id: f.point.value, pdf, tg_id: r.tg_id || undefined, request: f.request.checked,
            products: r.lines.map((l) => ({ product_id: l.product.id, name: l.product.name, sku: l.product.sku, qty: l.qty, price: l.price, barcode: l.barcode, remember: !!l.remember })) } : {}),
        });
        m.close();
        if (o.warning) toast(`Замовлення створено, але: ${o.warning}`, true); else toast(o.fin_at ? 'Створено, запит бухгалтеру надіслано' : 'Замовлення створено');
        location.hash = ttn ? `#/eprorders/${o.id}/ttn` : `#/eprorders/${o.id}`;
      } catch (e) {
        toast(e.message, true);
        btns.forEach((b) => { b.disabled = false; });
        if (e.data?.id) { m.close(); location.hash = `#/eprorders/${e.data.id}`; }
      }
    };
    $('#eoSave', m.el).onclick = () => go(false);
    if ($('#eoTtn', m.el)) $('#eoTtn', m.el).onclick = () => go(true);
  }

  // Пошук товару LP-CRM під полем. stay — список лишається відкритим (окремий рядок у вікні), а не ховається після кліку повз.
  // ↑ ↓ — вибір у списку, Enter — взяти товар.
  function productSearch(inp, res, pick, { stay = false } = {}) {
    let t = 0;
    let seq = 0;
    inp.oninput = () => { clearTimeout(t); t = setTimeout(async () => {
      const q = inp.value.trim();
      const my = ++seq;
      if (q.length < 2) { res.innerHTML = ''; return; }
      try {
        const r = await api('GET', `/api/epr/products?q=${encodeURIComponent(q)}`);
        if (my !== seq) return; // уже шукають інше
        res.innerHTML = r.products.length ? r.products.map((p, i) => `<button type="button" data-pi="${i}"><b>${esc(p.name)}</b> <span class="muted small">ID ${esc(p.id)}${p.sku ? ` · ${esc(p.sku)}` : ''}${p.price ? ` · ${money(p.price)} грн` : ''}${p.active ? '' : ' · неактивний'}</span></button>`).join('') : '<div class="small muted" style="padding:7px 10px">Нічого не знайдено. Якщо товар новий — оновіть каталог LP-CRM.</div>';
        $$('[data-pi]', res).forEach((b) => (b.onmousedown = (e) => { e.preventDefault(); inp.value = ''; res.innerHTML = ''; pick(r.products[Number(b.dataset.pi)]); }));
        res.scrollTop = 0;
        if (stay) res.scrollIntoView({ block: 'nearest' });
      } catch (e) { res.innerHTML = `<div class="small" style="padding:7px 10px;color:var(--bad)">${esc(e.message)}</div>`; }
    }, 300); };
    inp.onkeydown = (e) => {
      const all = $$('[data-pi]', res);
      const at = all.findIndex((b) => b.classList.contains('on'));
      if (e.key === 'Enter') { e.preventDefault(); if (all.length) all[Math.max(0, at)].onmousedown(e); return; } // без списку Enter не надсилає форму
      if (!all.length || !['ArrowDown', 'ArrowUp'].includes(e.key)) return;
      e.preventDefault();
      const next = all[Math.min(all.length - 1, Math.max(0, at + (e.key === 'ArrowDown' ? 1 : -1)))];
      all.forEach((b) => b.classList.toggle('on', b === next));
      next.scrollIntoView({ block: 'nearest' });
    };
    if (!stay) inp.onblur = () => setTimeout(() => { res.innerHTML = ''; }, 150);
  }

  // ---------- список ----------
  async function viewList() {
    let f = '';
    let q = '';
    main.innerHTML = `<div class="head-row"><div><h2>Епіцентр — замовлення рітейлу</h2><div class="small muted">Відправки на склади Епіцентру. Кроки: <b>замовлення з PDF → рахунок і накладна → ТТН → LP-CRM</b>.</div></div>
      <div class="btn-row"><a class="btn" href="#/eprorders/points">Точки Епіцентру</a>${can('retail.edit') ? '<button class="btn primary" id="eoNew">+ Додати замовлення</button>' : ''}</div></div>
      <div class="btn-row" style="margin-bottom:10px"><div class="btn-row" id="eoF"></div><input id="eoQ" placeholder="№ Епіцентру, ТТН, телефон, № LP-CRM" style="width:260px"></div><div id="eoBody"><div class="card empty"><span class="spinner"></span></div></div>`;
    if ($('#eoNew')) $('#eoNew').onclick = () => addOrder();
    const load = async () => {
      let r;
      try { r = await api('GET', `/api/epr/orders?f=${f}&q=${encodeURIComponent(q)}`); } catch (e) { $('#eoBody').innerHTML = `<div class="alert bad">${esc(e.message)}</div>`; return; }
      $('#eoF').innerHTML = Object.entries(FILTERS).map(([k, t]) => `<button class="chip ${k === f ? 'on' : ''}" data-f="${k}">${t}${k && r.counts?.[k] ? ` · ${r.counts[k]}` : ''}</button>`).join('');
      $$('[data-f]').forEach((b) => (b.onclick = () => { f = b.dataset.f; load(); }));
      const step = (on, t, warn) => `<span class="badge ${on ? 'ok' : warn ? 'warn' : ''}">${on ? '✓ ' : ''}${t}</span>`;
      $('#eoBody').innerHTML = r.rows.length ? `<table class="list"><thead><tr><th>№ Епіцентру</th><th>Додано</th><th>ТТН / куди</th><th>Покупець (з ТТН)</th><th>Товари</th><th>Кроки</th></tr></thead><tbody>
        ${r.rows.map((o) => `<tr class="click" data-id="${o.id}"><td><b>${esc(o.num)}</b><div class="small muted">від ${esc(ua(o.num_date))}</div></td>
          <td class="small">${esc(fmtDateTime(o.created_at))}<div class="muted">${esc(o.user)}</div></td>
          <td>${o.ttn ? `<b>${esc(o.ttn)}</b><div class="small muted">${esc(o.place)}</div>` : '<span class="small muted">ТТН ще немає</span>'}</td>
          <td>${o.customer ? `${esc(o.customer)}<div class="small muted">${esc(o.phone)}</div>` : '<span class="small muted">—</span>'}</td>
          <td class="small">${o.products.length ? `${o.products.map((p) => `${esc(p.name || `ID ${p.product_id}`)} × ${p.qty}`).join('<br>')}<div class="muted">${money(o.total)} грн</div>` : '<span class="muted">—</span>'}</td>
          <td>${step(o.products.length, 'товари', !o.products.length)} ${o.fin_at || o.docs.some((k) => k !== 'order') ? `${step(o.docs.includes('invoice'), 'рахунок', true)} ${step(o.docs.includes('waybill'), 'накладна', true)}` : ''} ${step(o.ttn, 'ТТН', !o.ttn)} ${step(o.crm_id, o.crm_id ? `LP-CRM ${esc(o.crm_id)}` : 'LP-CRM', o.products.length && !o.crm_id)} ${o.ttn && o.require_doc ? step(o.doc_printed_at, 'A4', !o.doc_printed_at) : ''}</td></tr>`).join('')}</tbody></table>`
        : `<div class="card empty"><div class="big">Замовлень немає</div>${can('retail.edit') ? 'Додайте замовлення Епіцентру — «+ Додати замовлення».' : ''}</div>`;
      $$('[data-id]').forEach((tr) => (tr.onclick = () => { location.hash = `#/eprorders/${tr.dataset.id}`; }));
    };
    let t = 0;
    $('#eoQ').oninput = (e) => { clearTimeout(t); t = setTimeout(() => { q = e.target.value.trim(); load(); }, 300); };
    load();
  }

  // ---------- ТТН для замовлення (форма за шаблоном договору) ----------
  async function viewTtn(id) {
    main.innerHTML = '<div id="eoT"><div class="card empty"><span class="spinner"></span></div></div>';
    let o;
    try { o = await api('GET', `/api/epr/orders/${id}`); } catch (e) { main.innerHTML = `<div class="alert bad">${esc(e.message)}</div>`; return; }
    if (o.ttn) { location.replace(`#/eprorders/${o.id}`); return; }
    const a = o.acc || { tpl: {}, points: [] };
    const tpl = a.tpl || {};
    const points = a.points || [];
    let cur = null; // обрана точка
    let save = true; // зберегти виправлене в точку
    let addNew = false; // точку не обрано: додати введену адресу в список
    const v = {
      account: a.np_account || undefined,
      sender: { contact: tpl.sender?.contact, from: tpl.sender?.from || 'doors', city: tpl.sender?.city, warehouse: tpl.sender?.warehouse, address: tpl.sender?.address },
      recipient: { kind: 'org', ...EPC }, to: { type: 'doors' }, lockOrg: true,
      cargo: { type: 'Parcel', description: descOf(tpl.desc, o), declared: o.total || '', seats: [{ weight: '', length: '', width: '', height: '' }] },
      pay: { payer: tpl.payer || 'Sender', method: tpl.method || 'NonCash' }, money: { kind: 'none' }, order_ref: o.num, lockRef: true,
    };
    const banner = `<div class="alert info" style="margin-bottom:12px">ТТН для замовлення <b>№ ${esc(o.num)} від ${esc(ua(o.num_date))}</b> (${esc(o.account)}). Отримувач — завжди <b>${EPC.orgName}</b>, ЄДРПОУ ${EPC.edrpou}.
      <b>Контактна особа й телефон з ТТН підуть у LP-CRM як покупець.</b>
      <div class="f np-ac" style="max-width:640px;margin:8px 0 0"><span>Точка Епіцентру *</span><input id="eoPoint" autocomplete="off" placeholder="${points.length ? `Оберіть зі списку (${points.length}) або шукайте: місто, вулиця, прізвище` : 'Список точок порожній — заповніть отримувача вручну'}"><div class="np-res" id="eoPointRes"></div></div>
      <div id="eoPointInfo" class="small" style="margin-top:6px"></div></div>`;
    renderTtnForm($('#eoT'), {
      v, title: `ТТН для Епіцентру № ${o.num}`, back: `#/eprorders/${o.id}`, banner,
      onBanner: (el, st, { setTo }) => {
        const inp = $('#eoPoint', el);
        const res = $('#eoPointRes', el);
        const info = $('#eoPointInfo', el);
        const show = (q) => {
          const rows = points.filter((p) => pointMatch(p, q));
          res.innerHTML = rows.map((p) => `<button type="button" data-pid="${esc(p.id)}">${pointHtml(p)}</button>`).join('') || '<div class="small muted" style="padding:7px 10px">Такої точки в списку немає — заповніть отримувача й адресу нижче.</div>';
          $$('[data-pid]', res).forEach((b) => (b.onmousedown = (e) => {
            e.preventDefault();
            cur = points.find((p) => p.id === b.dataset.pid);
            save = true; addNew = false; last = '';
            inp.value = pointAddr(cur);
            res.innerHTML = '';
            setTo(cur, cur);
          }));
        };
        // Обрану точку показуємо з усім списком (щоб змінити), а недописаний пошук не скидаємо — напр. після повернення у вікно.
        const open = () => { const same = cur && inp.value === pointAddr(cur); if (same) inp.select(); show(same ? '' : inp.value.trim()); };
        inp.onfocus = open;
        inp.onclick = () => { if (!res.innerHTML) open(); };
        inp.oninput = () => show(inp.value.trim());
        inp.onblur = () => setTimeout(() => { res.innerHTML = ''; inp.value = cur ? pointAddr(cur) : ''; }, 150);
        // Точка з PDF замовлення (GLN) — одразу у формі.
        const first = points.find((p) => p.id === o.point_id) || points.find((p) => p.gln && p.gln === o.gln);
        if (first) { cur = first; inp.value = pointAddr(cur); setTo(cur, cur); }
        // Після кожної зміни у формі: чим вона відрізняється від обраної точки.
        let last = '';
        return (b) => {
          const now = { ...b.recipient, ...b.to };
          const pm = b.to.type === 'postomat';
          const diff = cur ? [['ПІБ', pointWho(cur), pointWho(now)], ['телефон', phone0(cur.phone), phone0(now.phone)], ['адреса', pointAddr(cur), pointAddr(now)]].filter(([, x, y]) => x !== y) : [];
          const html = pm ? '' : diff.length ? `<div class="alert warn" style="margin:0"><b>Дані точки змінено:</b> ${diff.map(([k, x, y]) => `${k}: ${esc(x || '—')} → <b>${esc(y || '—')}</b>`).join('; ')}
              <label class="check" style="margin:6px 0 0"><input type="checkbox" data-save ${save ? 'checked' : ''}> Зберегти ці зміни в точку для всіх (після створення ТТН)</label></div>`
            : cur ? 'Дані взято з точки. Якщо щось неправильно — виправте нижче: зміни збережуться в точку.'
              : now.city && now.last ? `<label class="check" style="margin:0"><input type="checkbox" data-add ${addNew ? 'checked' : ''}> Додати цю адресу й контактну особу в список точок</label>` : '';
          if (html === last) return;
          last = html;
          info.innerHTML = html;
          if ($('[data-save]', info)) $('[data-save]', info).onchange = (e) => { save = e.target.checked; };
          if ($('[data-add]', info)) $('[data-add]', info).onchange = (e) => { addNew = e.target.checked; };
        };
      },
      submit: (b) => api('POST', `/api/epr/orders/${o.id}/ttn`, { ...b, point_id: cur?.id || '', save_point: cur ? save : addNew }),
      onDone: (r) => {
        const pt = r.point;
        if (pt?.error) toast(`ТТН ${r.ttn} створено, але точку не збережено: ${pt.error}`, true);
        else toast(`ТТН ${r.ttn} створено${pt?.saved ? (pt.added ? ', точку додано в список' : ', точку оновлено') : ''}${o.products.length ? '' : ' — далі товари й ціни'}`);
        location.hash = `#/eprorders/${o.id}`;
      },
    });
  }

  // ---------- точки Епіцентру: список, правки, історія ----------
  async function viewPoints() {
    main.innerHTML = '<div class="card empty"><span class="spinner"></span></div>';
    let list;
    try { list = await loadAccs(); } catch (e) { main.innerHTML = `<div class="alert bad">${esc(e.message)}</div>`; return; }
    if (!list.length) { main.innerHTML = '<div class="card empty"><div class="big">Договорів Епіцентру ще немає</div>Спершу власник додає договір у «Епіцентр: налаштування».</div>'; return; }
    const edit = can('retail.edit') && can('np.ttn.create');
    let a = list.find((x) => x.active) || list[0];
    main.innerHTML = `<div class="head-row"><div><h2>Точки Епіцентру</h2><div class="small muted">Куди й на кого відправляємо. Отримувач — ${EPC.orgName}, ЄДРПОУ ${EPC.edrpou}. Зміни діють для всіх менеджерів.</div></div>
      <div class="btn-row">${edit ? '<button class="btn primary" id="epNew">+ Додати точку</button>' : ''}<button class="btn" id="epLog">Історія змін</button><a class="btn" href="#/eprorders">← до замовлень</a></div></div>
      <div class="btn-row" style="margin-bottom:10px">${list.length > 1 ? `<select id="epAcc">${list.map((x) => `<option value="${x.id}" ${x.id === a.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>` : ''}<input id="epQ" placeholder="Місто, вулиця, прізвище, телефон" style="width:280px"></div><div id="epBody"></div>`;
    const draw = () => {
      const rows = a.points.filter((p) => pointMatch(p, $('#epQ').value.trim()));
      $('#epBody').innerHTML = rows.length ? `<table class="list"><thead><tr><th>Адреса</th><th>Контактна особа</th><th>Телефон для НП</th><th>GLN</th><th>Змінено</th><th></th></tr></thead><tbody>
        ${rows.map((p) => `<tr><td><b>${esc(pointAddr(p))}</b>${p.name ? `<div class="small muted">${esc(p.name)}</div>` : ''}</td><td>${esc(pointWho(p))}</td><td style="white-space:nowrap">${esc(phoneFmt(p.phone))}</td><td class="small muted">${esc(p.gln || '—')}</td>
          <td class="small muted">${p.upd ? `${esc(fmtDateTime(p.upd.at))}<br>${esc(p.upd.who)}` : '—'}</td><td>${edit ? `<button class="btn sm" data-pe="${esc(p.id)}">Змінити</button>` : ''}</td></tr>`).join('')}</tbody></table>`
        : `<div class="card empty"><div class="big">${a.points.length ? 'Нічого не знайдено' : 'Точок ще немає'}</div></div>`;
      $$('[data-pe]').forEach((b) => (b.onclick = () => editPoint(a, a.points.find((p) => p.id === b.dataset.pe), reload)));
    };
    const reload = async () => { list = await loadAccs(); a = list.find((x) => x.id === a.id) || list[0]; draw(); };
    if ($('#epAcc')) $('#epAcc').onchange = (e) => { a = list.find((x) => String(x.id) === e.target.value); draw(); };
    $('#epQ').oninput = draw;
    if ($('#epNew')) $('#epNew').onclick = () => editPoint(a, null, reload);
    $('#epLog').onclick = async () => {
      try {
        const r = await api('GET', `/api/epr/accounts/${a.id}/points-log`);
        modal('Історія змін точок', r.rows.length ? r.rows.map((x) => `<div style="padding:6px 0;border-bottom:1px dashed var(--line)"><div class="small muted">${esc(fmtDateTime(x.at))} · ${esc(x.who)}</div><b>${esc(x.addr)}</b><div class="small">${esc(x.text)}</div></div>`).join('') : '<div class="muted">Змін ще не було.</div>', { wide: true, footer: '<button class="btn" data-close>Закрити</button>' });
      } catch (e) { toast(e.message, true); }
    };
    draw();
  }
  function editPoint(a, src, done) {
    const p = src ? { ...src } : { type: 'doors' };
    const m = modal(src ? 'Точка Епіцентру' : 'Нова точка Епіцентру', `<form id="epF" class="form-stack" autocomplete="off">
      <label class="f"><span>Доставка</span><select name="type"><option value="doors">Кур’єром на адресу</option><option value="warehouse" ${p.type === 'warehouse' ? 'selected' : ''}>У відділення</option></select></label>
      <div class="f np-ac"><span>Населений пункт *</span><input data-a="city" value="${esc(p.city?.name || '')}" placeholder="Почніть вводити"><div class="np-res" data-r="city"></div></div>
      <div data-pb="doors"><div class="f np-ac"><span>Вулиця * (Нова пошта шукає за початком назви: «Степана Бандери», а не «Бандери»)</span><input data-a="street" value="${esc(p.street?.name || '')}"><div class="np-res" data-r="street"></div></div>
        <div class="grid2"><label class="f"><span>Будинок *</span><input name="house" value="${esc(p.house || '')}" placeholder="13В"></label><label class="f"><span>Офіс</span><input name="flat" value="${esc(p.flat || '')}"></label></div></div>
      <div data-pb="wh"><div class="f np-ac"><span>Відділення *</span><input data-a="wh" value="${esc(p.warehouse?.name || '')}"><div class="np-res" data-r="wh"></div></div></div>
      <div class="grid3"><label class="f"><span>Прізвище *</span><input name="last" value="${esc(p.last || '')}"></label><label class="f"><span>Ім’я *</span><input name="first" value="${esc(p.first || '')}"></label><label class="f"><span>По батькові</span><input name="middle" value="${esc(p.middle || '')}"></label></div>
      <div class="grid3"><label class="f"><span>Телефон для Нової пошти (номер ЦВЗ) *</span><input name="phone" inputmode="tel" value="${esc(phone0(p.phone))}" placeholder="0XXXXXXXXX"></label>
        <label class="f"><span>GLN</span><input name="gln" inputmode="numeric" value="${esc(p.gln || '')}"></label><label class="f"><span>Позначка (для себе)</span><input name="name" value="${esc(p.name || '')}"></label></div></form>`, {
      wide: true, footer: `${src ? '<button class="btn danger" id="epDel" style="margin-right:auto">Прибрати точку</button>' : ''}<button class="btn" data-close>Скасувати</button><button class="btn primary" id="epSave">Зберегти</button>`,
    });
    const f = $('#epF', m.el);
    f.onsubmit = (e) => e.preventDefault();
    const A = (k) => $(`[data-a="${k}"]`, m.el);
    const R = (k) => $(`[data-r="${k}"]`, m.el);
    const q = `&account=${a.np_account || ''}`;
    const sync = () => { $('[data-pb="doors"]', m.el).hidden = p.type === 'warehouse'; $('[data-pb="wh"]', m.el).hidden = p.type !== 'warehouse'; };
    f.type.onchange = () => { p.type = f.type.value; sync(); };
    npSearch(A('city'), R('city'), (s) => `/api/npttn/np/cities?q=${encodeURIComponent(s)}${q}`, (x) => { p.city = { ref: x.ref, name: x.name }; A('city').value = x.name; p.street = null; p.warehouse = null; A('street').value = ''; A('wh').value = ''; });
    npSearch(A('street'), R('street'), (s) => (p.city ? `/api/npttn/np/streets?city=${encodeURIComponent(p.city.ref)}&q=${encodeURIComponent(s)}${q}` : ''), (x) => { p.street = { ref: x.ref, name: x.name }; A('street').value = x.name; });
    npSearch(A('wh'), R('wh'), (s) => (p.city ? `/api/npttn/np/warehouses?city=${encodeURIComponent(p.city.ref)}&kind=warehouse&q=${encodeURIComponent(s)}${q}` : ''), (x) => { p.warehouse = { ref: x.ref, name: x.name }; A('wh').value = x.name; }, 0);
    // Текст змінили, але зі списку не обрали — вибір скидаємо, щоб не зберегти стару адресу.
    [['city', 'city'], ['street', 'street'], ['wh', 'warehouse']].forEach(([k, pk]) => A(k).addEventListener('input', () => { if (p[pk] && A(k).value !== p[pk].name) p[pk] = null; }));
    sync();
    $('#epSave', m.el).onclick = async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      const body = { type: p.type, city: p.city || null, street: p.street || null, warehouse: p.warehouse || null, ...Object.fromEntries(['house', 'flat', 'last', 'first', 'middle', 'phone', 'gln', 'name'].map((k) => [k, f[k].value.trim()])) };
      try { await api(src ? 'PUT' : 'POST', `/api/epr/accounts/${a.id}/points${src ? `/${encodeURIComponent(src.id)}` : ''}`, body); m.close(); toast('Точку збережено'); done(); } catch (er) { toast(er.message, true); btn.disabled = false; }
    };
    if ($('#epDel', m.el)) $('#epDel', m.el).onclick = async () => {
      if (!(await confirmDanger('Прибрати точку зі списку?', `${esc(pointAddr(src))}. Уже створені ТТН не зміняться.`, 'Прибрати'))) return;
      try { await api('DELETE', `/api/epr/accounts/${a.id}/points/${encodeURIComponent(src.id)}`); m.close(); toast('Точку прибрано'); done(); } catch (er) { toast(er.message, true); }
    };
  }

  // ---------- картка ----------
  async function viewCard(id) {
    main.innerHTML = '<div class="card empty"><span class="spinner"></span></div>';
    let o;
    try { o = await api('GET', `/api/epr/orders/${id}`); } catch (e) { main.innerHTML = `<div class="alert bad">${esc(e.message)}</div>`; return; }
    const edit = can('retail.edit');
    const cancelled = o.status === 'cancelled';
    let items = o.products.map((p) => ({ ...p }));
    const tr = o.ttn_row || {};
    const door = /^Doors/.test(tr.service || '');
    const file = (k) => (o.files || []).find((x) => x.kind === k);
    const docsOk = Boolean(file('invoice') && file('waybill'));
    main.innerHTML = `<div class="head-row"><div><h2>Епіцентр № ${esc(o.num)} <span class="small muted" style="font-weight:400">від ${esc(ua(o.num_date))}${o.delivery_date ? ` · поставка ${esc(ua(o.delivery_date))}` : ''}</span> ${cancelled ? '<span class="badge bad">скасовано</span>' : ''}</h2>
      <div class="small muted">Додав(ла) ${esc(o.user)} ${esc(fmtDateTime(o.created_at))} · ${esc(o.account)}</div></div>
      <div class="btn-row">${edit && !cancelled && !o.ttn && !o.crm_id ? '<button class="btn danger" id="eoCancel">Скасувати замовлення</button>' : ''}<a class="btn" href="#/eprorders">← до списку</a></div></div>
    <div class="tt-layout"><div>
      <section class="card tt-sec" ><h3><span class="tt-num ${o.products.length ? 'ok' : ''}">${o.products.length ? '✓' : '1'}</span> Товари й ціни</h3>
        ${edit && !cancelled && !o.crm_id ? '<div class="f np-ac"><span>Додати товар LP-CRM (назва, артикул або ID)</span><input id="eoPq" placeholder="Почніть вводити…" autocomplete="off"><div class="np-res" id="eoPr"></div></div>' : ''}
        <table class="list"><thead><tr><th>Товар LP-CRM</th><th style="width:100px">Кількість</th><th style="width:140px">Ціна, грн</th><th style="width:110px">Сума</th><th></th></tr></thead><tbody id="eoItems"></tbody></table>
        <div class="head-row" style="margin:8px 0 0"><span class="small" id="eoMatch"></span><span><span class="muted">Разом:</span> <b id="eoTotal" style="font-size:16px"></b></span></div>
        ${edit && !cancelled && !o.crm_id ? '<div class="btn-row" style="margin-top:8px"><button class="btn primary" id="eoSaveItems">Зберегти товари</button></div>' : ''}</section>
      <section class="card tt-sec"><h3><span class="tt-num ${docsOk ? 'ok' : ''}">${docsOk ? '✓' : '2'}</span> Рахунок і накладна від бухгалтера</h3><div id="eoDocs"></div></section>
      <section class="card tt-sec"><h3><span class="tt-num ${o.ttn ? 'ok' : ''}">${o.ttn ? '✓' : '3'}</span> ТТН Нової пошти</h3>
        ${o.ttn ? `<div class="head-row" style="align-items:flex-start;margin:0"><div><div class="tt-ttn" style="text-align:left;font-size:22px">${esc(o.ttn)}</div><div class="small muted">${esc(o.place)}${tr.seats ? ` · ${tr.seats} місц., ${tr.weight} кг` : ''}${tr.cost ? ` · доставка ${money(tr.cost)} грн` : ''}${tr.send_date ? ` · відправка ${esc(ua(tr.send_date))}` : ''}</div></div>
            ${edit && can('np.ttn.create') && !o.crm_id ? '<button class="btn sm danger" id="eoDelTtn">Видалити ТТН</button>' : ''}</div>
          ${door ? '<div class="alert warn" style="margin:10px 0 0"><b>Забір кур’єром з адреси.</b> Перед друком портал попросить дату відправки й заявку на виклик кур’єра — ТТН оновиться в НП і додасться до заявки.</div>' : ''}
          <div class="btn-row" style="margin-top:10px"><button class="btn primary" data-pr="doc">🖨 Експрес-накладна НП (A4)${o.require_doc ? ' — обов’язково' : ''}</button><button class="btn" data-pr="mark">🖨 Маркування 100×100</button></div>
          <div class="small muted" style="margin-top:6px">A4: ${o.doc_printed_at ? `надруковано ${esc(fmtDateTime(o.doc_printed_at))}` : '<b style="color:var(--bad)">ще не друкувалась</b>'} · маркування: ${o.mark_printed_at ? `надруковано ${esc(fmtDateTime(o.mark_printed_at))}` : 'ще не друкувалось'}</div>`
        : cancelled ? '<div class="small muted">Замовлення скасоване.</div>'
          : can('np.ttn.create') && edit ? `<div class="small muted" style="margin-bottom:8px">Відкриється форма ТТН, заповнена за шаблоном договору Епіцентру: відправник, ТОВ «ЕПІЦЕНТР К», склад і контактна особа, опис «Замовлення № … від …».</div><a class="btn primary" href="#/eprorders/${o.id}/ttn">Створити ТТН…</a>`
            : '<div class="alert warn">Створювати ТТН може той, кому власник увімкнув «Нова пошта — створювати ТТН».</div>'}
      </section>
      <section class="card tt-sec" ${o.ttn ? '' : 'style="opacity:.55"'}><h3><span class="tt-num ${o.customer ? 'ok' : ''}">${o.customer ? '✓' : '4'}</span> Покупець для LP-CRM — з ТТН</h3>
        <div class="grid2"><label class="f"><span>ПІБ (контактна особа отримувача в ТТН)</span><input value="${esc(o.customer)}" readonly></label><label class="f"><span>Телефон (з ТТН)</span><input value="${esc(o.phone)}" readonly></label></div>
        <div class="small muted">Підставляється з ТТН. Щоб змінити — видаліть ТТН і створіть нову з іншою контактною особою.</div></section>
      <section class="card tt-sec" ${o.products.length ? '' : 'style="opacity:.55"'}><h3><span class="tt-num ${o.crm_id ? 'ok' : ''}">${o.crm_id ? '✓' : '5'}</span> LP-CRM</h3>
        ${o.crm_id ? `<div class="alert ok">Передано в LP-CRM: <b>№ ${esc(o.crm_id)}</b>${o.crm_at ? ` · ${esc(fmtDateTime(o.crm_at))}` : ''}</div>`
          : `<dl class="kv"><dt>Покупець</dt><dd>${esc(o.customer || '—')}${o.phone ? `, ${esc(o.phone)}` : ''}</dd><dt>Товари</dt><dd>${o.products.map((p) => `ID ${esc(p.product_id)} × ${p.qty} по ${money(p.price)}`).join('; ') || '—'}</dd>
            <dt>Адреса доставки</dt><dd>${esc(o.ttn || 'ТТН (після створення)')}</dd><dt>Коментар</dt><dd>Епіцентр ${esc(o.num)} від ${esc(ua(o.num_date))} · ТТН: ${esc(o.ttn || '…')}</dd></dl>
            <div class="small muted" style="margin-top:6px">У LP-CRM замовлення з’явиться в статусі «Новий».</div>
            ${edit ? `<button class="btn primary" id="eoCrm" style="margin-top:8px" ${o.ttn && o.products.length && !cancelled ? '' : 'disabled'}>Передати в LP-CRM</button>` : ''}`}
      </section>
    </div>
    <aside class="tt-side"><div class="card"><h3>Кроки</h3><ul class="tt-checks">
      <li class="ok">Замовлення додано</li><li class="${o.products.length ? 'ok' : 'bad'}">${o.products.length ? 'Товари додано' : 'Товари не додано'}</li>
      <li class="${docsOk ? 'ok' : 'warn'}">${docsOk ? 'Рахунок і накладна є' : 'Немає рахунку або накладної'}</li><li class="${o.ttn ? 'ok' : 'bad'}">${o.ttn ? 'ТТН створено' : 'ТТН ще немає'}</li><li class="${o.crm_id ? 'ok' : 'bad'}">${o.crm_id ? 'У LP-CRM' : 'Не в LP-CRM'}</li>
      ${o.require_doc ? `<li class="${o.doc_printed_at ? 'ok' : 'bad'}">${o.doc_printed_at ? 'Експрес-накладну надруковано' : 'Експрес-накладну не надруковано'}</li>` : ''}</ul>
      <h3 style="margin-top:12px">Історія</h3><div class="small">${o.log.slice().reverse().map((l) => `<div style="padding:4px 0;border-bottom:1px dashed var(--line)"><span class="muted">${esc(fmtDateTime(l.at))}</span> · ${esc(l.who)}: ${esc(l.text)}</div>`).join('') || '<span class="muted">—</span>'}</div>
    </div></aside></div>`;

    // товари
    const ttlBox = () => {
      const total = Math.round(items.reduce((a, p) => a + nm(p.qty) * nm(p.price), 0) * 100) / 100;
      $('#eoTotal').textContent = `${money(total)} грн`;
      $('#eoMatch').innerHTML = o.declared && items.length ? (Math.abs(total - o.declared) < 0.01 ? `<span style="color:var(--ok)">Сума збігається з оголошеною вартістю в ТТН (${money(o.declared)} грн) ✓</span>` : `<span style="color:var(--warn)">Оголошена вартість у ТТН — ${money(o.declared)} грн, товарів — ${money(total)} грн</span>`) : '';
    };
    const ro = !(edit && !cancelled && !o.crm_id);
    const drawItems = () => {
      $('#eoItems').innerHTML = items.length ? items.map((p, i) => `<tr><td><b>${esc(p.name || `ID ${p.product_id}`)}</b><div class="small muted">ID ${esc(p.product_id)}${p.sku ? ` · ${esc(p.sku)}` : ''}</div></td>
        <td>${ro ? p.qty : `<input data-q="${i}" value="${esc(p.qty)}" inputmode="numeric">`}</td><td>${ro ? money(p.price) : `<input data-p="${i}" value="${esc(p.price)}" inputmode="decimal">`}</td>
        <td><b data-s="${i}">${money(nm(p.qty) * nm(p.price))}</b></td><td>${ro ? '' : `<button class="btn sm" data-x="${i}">Прибрати</button>`}</td></tr>`).join('') : '<tr><td colspan="5" class="small muted">Товарів ще немає</td></tr>';
      $$('[data-q]').forEach((n) => (n.oninput = () => { items[n.dataset.q].qty = n.value; $(`[data-s="${n.dataset.q}"]`).textContent = money(nm(items[n.dataset.q].qty) * nm(items[n.dataset.q].price)); ttlBox(); }));
      $$('[data-p]').forEach((n) => (n.oninput = () => { items[n.dataset.p].price = n.value; $(`[data-s="${n.dataset.p}"]`).textContent = money(nm(items[n.dataset.p].qty) * nm(items[n.dataset.p].price)); ttlBox(); }));
      $$('[data-x]').forEach((b) => (b.onclick = () => { items.splice(Number(b.dataset.x), 1); drawItems(); }));
      ttlBox();
    };
    drawItems();
    if ($('#eoPq')) productSearch($('#eoPq'), $('#eoPr'), (p) => { items.push({ product_id: String(p.id), name: p.name, sku: p.sku || p.code || '', qty: 1, price: p.price || '' }); drawItems(); });

    // рахунок і накладна
    const row = (k, title) => {
      const x = file(k);
      const diff = x && k !== 'order' && x.total != null && o.total && Math.abs(x.total - o.total) >= 0.01;
      return `<div class="ep-doc"><div><b>${title}${x?.number && k !== 'order' ? ` № ${esc(x.number)}` : ''}</b> ${x || k === 'order' ? '' : `<span class="badge warn">${o.fin_at ? 'чекаємо' : 'ще немає'}</span>`}
        <div class="small muted">${x ? `${esc(x.name)} · ${esc(fmtDateTime(x.created_at))} · ${esc(x.created_by)}${x.printed_at ? ` · надруковано ${esc(fmtDateTime(x.printed_at))}, ${esc(x.printed_by)}` : ''}` : k === 'order' ? 'PDF не завантажено — замовлення додано вручну' : o.fin_at ? `запит надіслано ${esc(fmtDateTime(o.fin_at))}` : 'запит бухгалтеру ще не надіслано'}</div>
        ${diff ? `<div class="small" style="color:var(--bad)">Сума в документі ${money(x.total)} грн, у замовленні ${money(o.total)} грн</div>` : ''}</div>
        <div class="btn-row">${x ? `<button class="btn sm" data-open="${x.id}" data-kind="${k}">Відкрити</button>` : ''}${edit && !cancelled && k !== 'order' ? `<label class="btn sm">${x ? 'Замінити' : 'Додати файл'}<input type="file" accept="application/pdf,.pdf" data-up="${k}" hidden></label>` : ''}</div></div>`;
    };
    $('#eoDocs').innerHTML = `${row('order', 'Замовлення Епіцентру')}${row('invoice', 'Рахунок')}${row('waybill', 'Видаткова накладна')}
      ${edit && !cancelled && !docsOk ? `<div class="btn-row" style="margin-top:10px"><button class="btn ${o.fin_at ? '' : 'primary'}" id="eoReq" ${o.products.length ? '' : 'disabled'}>${o.fin_at ? 'Нагадати бухгалтеру' : 'Запросити документи в бухгалтера'}</button></div>${o.products.length ? '' : '<div class="small muted" style="margin-top:4px">Спершу збережіть товари й ціни.</div>'}` : ''}`;
    $$('[data-open]').forEach((b) => (b.onclick = () => printFiles([`/api/epr/files/${b.dataset.open}`], 'Документ відкрито')));
    $$('[data-up]').forEach((n) => (n.onchange = async () => {
      try {
        const r = await api('POST', `/api/epr/orders/${o.id}/files`, { kind: n.dataset.up, ...(await readPdf(n.files[0])) });
        if (r.problems.length) toast(`Файл додано, але перевірте: ${r.problems.join('; ')}`, true); else toast('Файл додано, дані збігаються');
        viewCard(o.id);
      } catch (e) { toast(e.message, true); n.value = ''; }
    }));
    if ($('#eoReq')) $('#eoReq').onclick = async (e) => {
      e.currentTarget.disabled = true;
      try { await api('POST', `/api/epr/orders/${o.id}/fin-request`); toast(o.fin_at ? 'Нагадування надіслано' : 'Запит надіслано у «Фінансові питання»'); } catch (er) { toast(er.message, true); }
      viewCard(o.id);
    };
    if ($('#eoSaveItems')) $('#eoSaveItems').onclick = async (e) => {
      e.currentTarget.disabled = true;
      try { await api('PUT', `/api/epr/orders/${o.id}/products`, { products: items }); toast('Товари збережено'); viewCard(o.id); } catch (er) { toast(er.message, true); e.currentTarget.disabled = false; }
    };
    if ($('#eoCrm')) $('#eoCrm').onclick = async (e) => {
      if (JSON.stringify(items.map((p) => [p.product_id, nm(p.qty), nm(p.price)])) !== JSON.stringify(o.products.map((p) => [p.product_id, nm(p.qty), nm(p.price)]))) { toast('Спершу збережіть товари', true); return; }
      e.currentTarget.disabled = true; e.currentTarget.innerHTML = '<span class="spinner"></span> Передаю…';
      try { const r = await api('POST', `/api/epr/orders/${o.id}/crm`); toast(`Передано в LP-CRM${r.crm_id ? `: № ${r.crm_id}` : ''}`); viewCard(o.id); } catch (er) { toast(er.message, true); viewCard(o.id); }
    };
    $$('[data-pr]').forEach((b) => (b.onclick = async () => {
      b.disabled = true;
      const kind = b.dataset.pr;
      const ok = await printNp(o.ttn, { kind, account: tr.account_id || o.np_account || '', order: o.crm_id || '' });
      if (ok) { await api('POST', `/api/epr/orders/${o.id}/printed?kind=${kind}`).catch(() => {}); viewCard(o.id); } else b.disabled = false;
    }));
    if ($('#eoDelTtn')) $('#eoDelTtn').onclick = async () => {
      if (!(await confirmDanger(`Видалити ТТН ${o.ttn}?`, 'ТТН буде видалено в кабінеті Нової пошти, покупця із замовлення прибрано. Якщо посилку вже здали — Нова пошта не дозволить видалити.', 'Видалити ТТН'))) return;
      try { await api('DELETE', `/api/epr/orders/${o.id}/ttn`); toast('ТТН видалено'); viewCard(o.id); } catch (er) { toast(er.message, true); }
    };
    if ($('#eoCancel')) $('#eoCancel').onclick = async () => {
      if (!(await confirmDanger(`Скасувати замовлення Епіцентру № ${o.num}?`, 'Замовлення зникне зі списку (номер лишиться зайнятим).', 'Скасувати замовлення'))) return;
      try { await api('POST', `/api/epr/orders/${o.id}/cancel`); toast('Замовлення скасовано'); location.hash = '#/eprorders'; } catch (er) { toast(er.message, true); }
    };
  }

  // #/eprorders, #/eprorders/<id>, #/eprorders/<id>/ttn, #/eprorders/new[/<PDF з Telegram>], #/eprorders/points
  async function viewOrders(id, sub) {
    if (id === 'points') return viewPoints();
    if (id === 'new') { await viewList(); addOrder(/^\d+$/.test(sub || '') ? sub : ''); return; }
    if (/^\d+$/.test(id || '')) return sub === 'ttn' ? viewTtn(id) : viewCard(id);
    return viewList();
  }

  // ---------- налаштування договорів ----------
  async function viewSettings() {
    main.innerHTML = '<div class="card empty"><span class="spinner"></span></div>';
    let list;
    let np;
    try { [list, np] = await Promise.all([loadAccs(), api('GET', '/api/npttn/accounts')]); } catch (e) { main.innerHTML = `<div class="alert bad">${esc(e.message)}</div>`; return; }
    main.innerHTML = `<div class="head-row"><div><h2>Епіцентр: налаштування рітейлу</h2><div class="small muted">Звідси форма ТТН бере шаблон — менеджер нічого не вводить двічі. Кожен договір — свій відділ LP-CRM.</div></div><button class="btn primary" id="eaNew">+ Додати договір</button></div>
      ${list.length ? `<table class="list"><thead><tr><th>Договір</th><th>Кабінет НП</th><th>Точки Епіцентру</th><th>LP-CRM</th><th>Стан</th><th></th></tr></thead><tbody>
        ${list.map((a) => `<tr><td><b>${esc(a.name)}</b></td><td class="small">${esc(np.accounts.find((x) => x.id === a.np_account)?.name || '—')}</td>
          <td class="small"><a href="#/eprorders/points">${a.points.length} точок</a></td><td class="small">відділ ${esc(a.crm_office || '—')} · ${esc(a.crm_site || '—')}</td>
          <td>${a.active ? '<span class="badge ok">увімкнено</span>' : '<span class="badge bad">вимкнено</span>'}</td><td><button class="btn sm" data-ed="${a.id}">Змінити</button></td></tr>`).join('')}</tbody></table>`
        : '<div class="card empty"><div class="big">Договорів ще немає</div>Додайте договір Епіцентру: кабінет НП, шаблон ТТН і відділ LP-CRM.</div>'}`;
    $('#eaNew').onclick = () => editAcc(null, np.accounts);
    $$('[data-ed]').forEach((b) => (b.onclick = () => editAcc(list.find((a) => String(a.id) === b.dataset.ed), np.accounts)));
  }
  async function editAcc(a, npAccs) {
    const tpl = a?.tpl || { sender: { from: 'doors' }, payer: 'Sender', method: 'NonCash', desc: 'Замовлення № {номер} від {дата}' };
    const st = { np: a?.np_account || npAccs[0]?.id, snd: null, from: tpl.sender?.from || 'doors', sCity: tpl.sender?.city || null, sWh: tpl.sender?.warehouse || null, sAddr: tpl.sender?.address || null, contact: tpl.sender?.contact || '' };
    const m = modal(a ? `Договір «${a.name}»` : 'Новий договір Епіцентру', `<form id="eaF" class="form-stack" autocomplete="off">
      <div class="grid2"><label class="f"><span>Назва *</span><input name="name" value="${esc(a?.name || '')}" placeholder="Епіцентр · ТОВ «Ековент»"></label>
        <label class="f"><span>Кабінет Нової пошти (відправник) *</span><select name="np">${npAccs.map((x) => `<option value="${x.id}" ${x.id === st.np ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label></div>
      <div class="grid2"><label class="f"><span>Контактна особа відправника *</span><select name="contact"><option>Завантаження…</option></select></label>
        <label class="f"><span>Звідки відправляємо *</span><select name="from"><option value="doors" ${st.from === 'doors' ? 'selected' : ''}>Кур’єр забирає з адреси складу</option><option value="warehouse" ${st.from === 'warehouse' ? 'selected' : ''}>Здаємо у відділенні</option></select></label></div>
      <label class="f" data-b="addr"><span>Адреса складу (звідки забирає кур’єр) *</span><select name="addr"><option>Завантаження…</option></select></label>
      <div class="grid2" data-b="wh"><div class="f np-ac"><span>Місто відправки</span><input data-a="sCity" value="${esc(st.sCity?.name || '')}"><div class="np-res" data-r="sCity"></div></div>
        <div class="f np-ac"><span>Відділення відправки</span><input data-a="sWh" value="${esc(st.sWh?.name || '')}"><div class="np-res" data-r="sWh"></div></div></div>
      <div class="grid3"><label class="f"><span>Хто платить за доставку</span><select name="payer"><option value="Sender">Відправник</option><option value="Recipient" ${tpl.payer === 'Recipient' ? 'selected' : ''}>Отримувач</option></select></label>
        <label class="f"><span>Спосіб оплати</span><select name="method"><option value="NonCash">Безготівка</option><option value="Cash" ${tpl.method === 'Cash' ? 'selected' : ''}>Готівка</option></select></label>
        <label class="f"><span>Опис відправлення (шаблон)</span><input name="desc" value="${esc(tpl.desc || '')}"></label></div>
      <div class="small muted">Отримувач у всіх ТТН — <b>${EPC.orgName}</b>, ЄДРПОУ ${EPC.edrpou}. Куди й на кого відправляти — «Точки Епіцентру».</div>
      <div class="grid2"><label class="f"><span>ID відділу LP-CRM *</span><input name="crm_office" value="${esc(a?.crm_office || '')}" inputmode="numeric"></label>
        <label class="f"><span>Сайт (поле «сайт» у LP-CRM) *</span><input name="crm_site" value="${esc(a?.crm_site || '')}" placeholder="epicentrk.ua"></label>
        <label class="f"><span>Служба доставки в LP-CRM</span><input name="crm_delivery" value="${esc(a?.crm_delivery || '')}"></label>
        <label class="f"><span>Додаткове поле 1 (ФОП / ТОВ)</span><input name="crm_field1" value="${esc(a?.crm_field1 || '')}"></label></div>
      <label class="check"><input type="checkbox" name="require_doc" ${a ? (a.require_doc ? 'checked' : '') : 'checked'}> У «Накладних» вимагати друк експрес-накладної НП (A4)</label>
      <label class="check"><input type="checkbox" name="active" ${a ? (a.active ? 'checked' : '') : 'checked'}> Увімкнено</label></form>`, {
      wide: true, footer: '<button class="btn" data-close>Скасувати</button><button class="btn primary" id="eaSave">Зберегти</button>',
    });
    const f = $('#eaF', m.el);
    const q = () => `&account=${st.np}`;
    const sync = () => { $('[data-b="addr"]', m.el).hidden = st.from !== 'doors'; $('[data-b="wh"]', m.el).hidden = st.from !== 'warehouse'; };
    npSearch($('[data-a="sCity"]', m.el), $('[data-r="sCity"]', m.el), (s) => `/api/npttn/np/cities?q=${encodeURIComponent(s)}${q()}`, (x) => { st.sCity = { ref: x.ref, name: x.name }; $('[data-a="sCity"]', m.el).value = x.name; });
    npSearch($('[data-a="sWh"]', m.el), $('[data-r="sWh"]', m.el), (s) => (st.sCity ? `/api/npttn/np/warehouses?city=${encodeURIComponent(st.sCity.ref)}&kind=warehouse&q=${encodeURIComponent(s)}${q()}` : ''), (x) => { st.sWh = { ref: x.ref, name: x.name }; $('[data-a="sWh"]', m.el).value = x.name; }, 0);
    const loadSnd = async () => {
      try { st.snd = await api('GET', `/api/npttn/sender?account=${st.np}`); } catch (e) { toast(e.message, true); return; }
      f.contact.innerHTML = st.snd.sender.contacts.map((x) => `<option value="${esc(x.ref)}" ${x.ref === st.contact ? 'selected' : ''}>${esc(x.name)}${x.phone ? ` · ${esc(x.phone)}` : ''}</option>`).join('') || '<option value="">—</option>';
      const ad = st.snd.addresses;
      f.addr.innerHTML = ad.map((x) => `<option value="${esc(x.ref)}" ${x.ref === st.sAddr?.ref ? 'selected' : ''}>${esc([x.city, x.name].filter(Boolean).join(', '))}</option>`).join('') || '<option value="">У кабінеті немає адрес</option>';
    };
    f.np.onchange = () => { st.np = Number(f.np.value); st.contact = ''; st.sAddr = null; loadSnd(); };
    f.from.onchange = () => { st.from = f.from.value; sync(); };
    sync();
    loadSnd();
    $('#eaSave', m.el).onclick = async (e) => {
      const sAddr = st.snd?.addresses.find((x) => x.ref === f.addr.value) || st.sAddr;
      const body = {
        name: f.name.value.trim(), np_account: st.np,
        tpl: { sender: { contact: f.contact.value, from: st.from, city: st.from === 'doors' ? (sAddr?.cityRef ? { ref: sAddr.cityRef, name: sAddr.city } : st.sCity) : st.sCity, warehouse: st.sWh, address: sAddr ? { ref: sAddr.ref, name: sAddr.name, cityRef: sAddr.cityRef, city: sAddr.city } : null },
          payer: f.payer.value, method: f.method.value, desc: f.desc.value.trim() },
        crm_office: f.crm_office.value.trim(), crm_site: f.crm_site.value.trim(), crm_delivery: f.crm_delivery.value.trim(), crm_field1: f.crm_field1.value.trim(),
        require_doc: f.require_doc.checked, active: f.active.checked,
      };
      if (!body.name) { toast('Вкажіть назву договору', true); return; }
      e.currentTarget.disabled = true;
      try { await api(a ? 'PUT' : 'POST', a ? `/api/epr/accounts/${a.id}` : '/api/epr/accounts', body); m.close(); toast('Збережено'); viewSettings(); } catch (er) { toast(er.message, true); e.currentTarget.disabled = false; }
    };
  }

  return { viewOrders, viewSettings };
}
