// Кабінет партнера (B2B): каталог, юрособи, закупівлі (оформлення, зміна до рахунку, файли), замовлення клієнтів, інструкція.
import { esc, money } from '../invoice.js';
import { $, $$, main, api, toast, modal, confirmDanger, fmtDateTime, telLink } from '../core/ui.js';
import { downloadXlsx } from '../core/xlsx.js';

const dDay = (s) => String(s || '').split('-').reverse().join('.');
import { npPickerHtml, wireNpPicker, npAddressText, NP_TYPES } from './np-picker.js';
import { siteBadge, siteLink, siteOutNames, uah, statusBadge, fmtDay, fileSize, itemsTable, payBadge, supplyMark, crmCell, phoneFmt, historyCard, uploadFile, teamTable, teamFormHtml, teamFormData, wireTeamForm, filterBar, wireFilterBar, filterQs, trackBtn, wireTracking, pickupCard, wirePickupCard, pickupFields, pickupRead, wirePickupFields, pickupPhone , crmBadge, crmStatusSelect, feedsList, wireFeedsList, apiKeysCard, fpLayout, wireFp, fpGroup, fpBtn, filterSide, fpKpi, psBar, wirePsBar, psMatch, psHl, psEmpty, urgentBadge, urgentRow, cancelNote, askDeliveryChange, deliveryReqText, deliveryReqMoney, askCancel, returnCard, askReturn } from './b2b-shared.js';

const KINDS = { fop: 'ФОП', tov: 'ТОВ', other: 'Інша юрособа' };

// Відстрочка підвищення ціни: до якого часу діє стара ціна і яка буде далі.
const graceAt = (iso) => new Date(iso).toLocaleString('uk-UA', { timeZone: 'Europe/Kyiv', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const graceTxt = (p) => (p.grace_until ? `<div class="small"><span class="badge warn">до ${graceAt(p.grace_until)} — стара ціна</span><div class="muted">далі ${money(p.price_new)} грн</div></div>` : '');

export function createPartnerPages(ctx = {}) {
  // «Лише перегляд» — без кнопок створення й зміни (сервер теж не дасть).
  const canEdit = () => !ctx.can || ctx.can('b2b.order');
  // Зона перетягування файлів: файл, кинутий на неї, — як вибраний кнопкою. onFiles(File[]).
  let dropGuard = false;
  function dropZone(el, onFiles) {
    if (!el) return;
    // Файл, кинутий повз зону, браузер відкрив би замість сторінки (і заповнена форма пропала б).
    if (!dropGuard) {
      dropGuard = true;
      for (const ev of ['dragover', 'drop']) {
        window.addEventListener(ev, (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files') && !e.target.closest?.('.drop-zone')) e.preventDefault(); });
      }
    }
    let depth = 0;
    const on = (v) => el.classList.toggle('drop-on', v);
    el.addEventListener('dragenter', (e) => { if (![...(e.dataTransfer?.types || [])].includes('Files')) return; e.preventDefault(); depth++; on(true); });
    el.addEventListener('dragover', (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
    el.addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) on(false); });
    el.addEventListener('drop', (e) => {
      e.preventDefault(); depth = 0; on(false);
      const files = [...(e.dataTransfer?.files || [])].filter((f) => /pdf|image\//i.test(f.type) || /\.(pdf|jpe?g|png|webp|heic)$/i.test(f.name));
      if (!files.length) { toast('Перетягніть PDF або фото маркування', true); return; }
      onFiles(files);
    });
  }
  const supFilter = { status: '', q: '', from: '', to: '' };
  const cliFilter = { status: '', q: '', from: '', to: '', pay: '', crm_status: '' };
  const filter = { brand: '', q: '', cat: '', sort: 'brand', show: '' };

  // Пауза: нові закупівлі й замовлення тимчасово недоступні (ставить менеджер).
  const pauseHtml = (lim) => (lim?.paused ? `<div class="alert bad" style="margin-bottom:12px"><b>⏸ Нові закупівлі й замовлення тимчасово призупинено</b>${lim.paused.note ? ` — ${esc(lim.paused.note)}` : ''}. Зверніться до менеджера.</div>` : '');

  // ---------------------------------------------------------------- відкрита закупівля (замовлення без закупівлі)
  // Червоний банер на всю ширину: сума відкритої закупівлі, ліміт, вибір юрособи і «Сформувати рахунок».
  async function openBanner() {
    const [lim, entities] = await Promise.all([api('GET', '/api/b2b/p/limits'), canEdit() ? api('GET', '/api/b2b/p/entities') : []]);
    const o = lim.open;
    const pz = pauseHtml(lim);
    const unpaidLine = `<div class="small" style="margin-top:6px">Неоплачені закупівлі: <b>${uah(lim.unpaid.total)}</b> з ліміту ${uah(lim.unpaid.limit)}</div>`;
    if (!o.id) return { html: pz + (lim.unpaid.total ? `<div class="small muted" style="margin-bottom:10px">Неоплачені закупівлі: ${uah(lim.unpaid.total)} з ліміту ${uah(lim.unpaid.limit)}</div>` : ''), wire: () => {} };
    const full = o.total >= o.limit - 0.01;
    const html = `${pz}<div class="alert bad open-banner" style="margin-bottom:12px">
        <div style="font-size:17px"><b>🔴 Закупівля не оплачена</b> — відкрита закупівля <a href="#/porders/${o.id}">${esc(o.number)}</a>:
          <b>${uah(o.total)}</b> з ліміту ${uah(o.limit)} · замовлень без закупівлі: ${o.orders}</div>
        <div class="small" style="margin:4px 0 8px">${full ? '<b>Ліміт вичерпано — нові замовлення без закупівлі неможливі.</b> ' : ''}Оберіть, на кого виставити рахунок, і сформуйте його — після цього можна продовжувати.</div>
        ${canEdit() ? (entities.length ? `<div class="btn-row" style="flex-wrap:wrap">
          <select id="obEnt" aria-label="Юрособа для рахунку" style="max-width:320px">${entities.map((e) => `<option value="${e.id}">${esc(e.name)} (${esc(e.code)})</option>`).join('')}</select>
          <button class="btn primary" id="obForm">Сформувати рахунок на закупівлю</button></div>`
          : '<a class="btn primary" href="#/pentities">Додати юрособу для рахунку</a>') : ''}
        ${unpaidLine}
      </div>`;
    const wire = (after) => {
      const b = $('#obForm');
      if (!b) return;
      b.onclick = async () => {
        if (!(await confirmDanger(`Сформувати рахунок на ${o.number} (${uah(o.total)})?`, 'Закупівля піде бухгалтеру на рахунок; нові замовлення без закупівлі почнуть нову відкриту закупівлю.', 'Сформувати рахунок'))) return;
        b.disabled = true;
        try { await api('POST', '/api/b2b/p/open/form', { entity_id: Number($('#obEnt').value) }); toast(`Рахунок на ${o.number} замовлено — сповістимо в Telegram`); after(); }
        catch (e) { toast(e.message, true); b.disabled = false; }
      };
    };
    return { html, wire };
  }

  // ---------------------------------------------------------------- каталог
  // Фільтри: бренд (зі знижкою від РРЦ), категорія (з кількістю, у межах бренду), пошук, сортування.
  // Список згрупований за брендами. Вибір запам'ятовується в браузері.
  const FKEY = 'b2b_cat_filter';
  try { Object.assign(filter, JSON.parse(localStorage.getItem(FKEY) || '{}')); } catch { /* приватний режим */ }
  if (filter.sortV !== 2) { filter.sort = 'often'; filter.sortV = 2; } // один раз: спершу те, що партнер замовляє найчастіше
  const saveFilter = () => { try { localStorage.setItem(FKEY, JSON.stringify(filter)); } catch { /* */ } };
  const SORTS = { often: 'Часто замовляю', brand: 'За брендом', name: 'За назвою', cheap: 'Дешевші спочатку', dear: 'Дорожчі спочатку', profit: 'Найбільша вигода' };
  const pct = (v) => `${String(Math.round((Number(v) || 0) * 100) / 100).replace('.', ',')}%`;
  // «Показати»: лише часто замовлювані, новинки, акції / особливі ціни, ті, де ціна скоро зміниться.
  const SHOWS = { '': ['Усі товари', () => true], often: ['Часто замовляю', (p) => p.ordered > 0], new: ['Новинки', (p) => p.is_new],
    special: ['Акції й особливі ціни', (p) => p.special], grace: ['Ціна скоро зміниться', (p) => p.grace_until], in: ['В наявності', (p) => p.site_stock === 1], out: ['Немає в наявності', (p) => p.site_stock === 0] };

  async function viewPartnerCatalog() {
    const { partner, brands, categories = [], products } = await api('GET', '/api/b2b/p/catalog');
    // Ціна закупівлі на ваш склад — окрема колонка, якщо хоч на щось вона відрізняється.
    const hasWh = products.some((p) => p.price_wh != null && Math.abs(p.price_wh - p.price) > 0.004);
    if (filter.brand && !brands.some((b) => String(b.id) === String(filter.brand))) filter.brand = '';
    filter.cat = filter.cat ?? '';
    filter.sort = SORTS[filter.sort] ? filter.sort : 'often';
    filter.show = SHOWS[filter.show] ? filter.show : '';
    const catName = new Map(categories.map((c) => [String(c.id), c.name]));
    const byBrand = (p) => !filter.brand || String(p.brand_id) === String(filter.brand);
    const matchQ = (p) => {
      const q = filter.q.toLowerCase();
      return !q || p.name.toLowerCase().includes(q) || String(p.article || '').toLowerCase().includes(q);
    };
    const draw = () => {
      // категорії — лише ті, що є в обраному бренді, з кількістю
      const inBrand = products.filter(byBrand);
      const counts = inBrand.reduce((m, p) => m.set(String(p.cat), (m.get(String(p.cat)) || 0) + 1), new Map());
      if (filter.cat !== '' && !counts.has(String(filter.cat))) filter.cat = '';
      $('#pcCats').innerHTML = counts.size > 1 ? fpGroup('Категорії', `${fpBtn(`<span>Усі категорії</span><span class="small">${inBrand.length}</span>`, filter.cat === '', 'data-cat=""')}
        ${[...counts].sort((a, b) => (catName.get(a[0]) || '').localeCompare(catName.get(b[0]) || '', 'uk'))
          .map(([id, n]) => fpBtn(`<span>${esc(catName.get(id) || 'Інше')}</span><span class="small">${n}</span>`, String(filter.cat) === id, `data-cat="${esc(id)}"`)).join('')}`) : '';
      $$('[data-cat]').forEach((b) => (b.onclick = () => { filter.cat = b.dataset.cat; saveFilter(); draw(); }));
      const show = SHOWS[filter.show][1];
      let list = inBrand.filter((p) => (filter.cat === '' || String(p.cat) === String(filter.cat)) && matchQ(p) && show(p));
      $$('[data-show]').forEach((b) => b.classList.toggle('on', b.dataset.show === filter.show));
      const byBrandName = (a, b) => a.brand.localeCompare(b.brand, 'uk') || a.name.localeCompare(b.name, 'uk');
      const by = {
        often: (a, b) => (b.ordered || 0) - (a.ordered || 0) || (b.ordered_qty || 0) - (a.ordered_qty || 0) || byBrandName(a, b),
        brand: byBrandName,
        name: (a, b) => a.name.localeCompare(b.name, 'uk'),
        cheap: (a, b) => a.price - b.price,
        dear: (a, b) => b.price - a.price,
        profit: (a, b) => (b.rrp - b.price) - (a.rrp - a.price),
      }[filter.sort];
      list = [...list].sort(by);
      const grouped = filter.sort === 'brand' || filter.sort === 'often';
      let lastBrand = null;
      const rowsHtml = list.map((p) => {
        const gk = filter.sort === 'often' && p.ordered ? 'fav' : p.brand_id; // «часто» — окремою групою зверху
        const head = grouped && gk !== lastBrand
          ? (gk === 'fav' ? `<tr class="grp"><td colspan="${hasWh ? 7 : 6}"><b>⭐ Часто замовляєте</b></td></tr>`
            : `<tr class="grp"><td colspan="${hasWh ? 7 : 6}"><b>${esc(p.brand)}</b> <span class="badge ok">ваша знижка ${pct(p.margin)} від РРЦ</span></td></tr>`) : '';
        lastBrand = gk;
        return `${head}<tr>
          <td style="width:56px">${p.image ? `<img src="${esc(p.image)}" alt="" loading="lazy" style="width:48px;height:48px;object-fit:contain">` : ''}</td>
          <td>${siteLink(p.site_url, `<b>${esc(p.name)}</b>`)}${p.is_new ? ' <span class="badge info">Новинка</span>' : ''}<div class="small muted">${[p.article, catName.get(String(p.cat)), p.ordered ? `замовляли ${p.ordered} раз` : ''].filter(Boolean).map(esc).join(' · ')}</div>${p.site_stock != null ? `<div class="site-line">${siteBadge(p.site_stock)}</div>` : ''}</td>
          <td class="small hide-m">${esc(p.brand)}</td>
          <td class="r small muted">${money(p.rrp)} грн</td>
          <td class="r small hide-m">${pct(p.margin)}<div class="muted">−${money(p.rrp - p.price)}</div></td>
          <td class="r"><b>${money(p.price)} грн</b>${p.special ? `<div><span class="badge ok">${p.special_until ? `акція до ${p.special_until.slice(5).split('-').reverse().join('.')}` : 'особлива ціна'}</span></div>` : ''}${graceTxt(p)}</td>
          ${hasWh ? `<td class="r"><b>${money(p.price_wh)} грн</b>${p.grace_until && p.price_wh_new != null ? `<div class="small muted">далі ${money(p.price_wh_new)} грн</div>` : ''}</td>` : ''}
        </tr>`;
      }).join('');
      $('#pcCount').textContent = `Знайдено: ${list.length} з ${products.length}`;
      $('#pcList').innerHTML = list.length ? `<table class="list"><thead><tr><th></th><th>Товар</th><th class="hide-m">Бренд</th><th class="r">РРЦ</th><th class="r hide-m">Знижка від РРЦ</th><th class="r">${hasWh ? 'Ціна з відправкою клієнтам' : 'Ваша ціна'}</th>${hasWh ? '<th class="r">Закупівля на ваш склад</th>' : ''}</tr></thead>
        <tbody>${rowsHtml}</tbody></table>`
        : `<div class="card empty"><div class="big">Нічого не знайдено</div>Змініть пошук, бренд, категорію чи «Показати».
          <div class="btn-row" style="justify-content:center;margin-top:10px"><button class="btn" id="pcReset">Скинути фільтри</button></div></div>`;
      $('#pcReset') && ($('#pcReset').onclick = () => { Object.assign(filter, { brand: '', cat: '', q: '', show: '' }); saveFilter(); viewPartnerCatalog(); });
    };
    const aside = `${fpGroup('Пошук', `<input id="pcQ" type="search" placeholder="Назва або артикул" value="${esc(filter.q)}" aria-label="Пошук товару">`)}
        ${fpGroup('Сортування', `<select id="pcSort" aria-label="Сортування">${Object.entries(SORTS).map(([k, v]) => `<option value="${k}" ${filter.sort === k ? 'selected' : ''}>${v}</option>`).join('')}</select>`)}
        ${fpGroup('Бренди · ваша знижка', `${brands.length > 1 ? fpBtn('<span>Усі бренди</span>', !filter.brand, 'data-br=""') : ''}
          ${brands.map((b) => fpBtn(`<span>${esc(b.name)}</span><span class="small">−${pct(b.margin)}</span>`, String(filter.brand) === String(b.id) || brands.length === 1, `data-br="${b.id}"`)).join('')}`)}
        <div id="pcCats"></div>
        ${fpGroup('Показати', Object.entries(SHOWS).map(([k, [label]]) => fpBtn(`<span>${label}</span>`, filter.show === k, `data-show="${k}"`)).join(''))}`;
    const body = `<div id="pcFeeds"></div>
        <div class="head-row" style="margin:0"><span class="small muted" id="pcCount"></span><span class="small muted">Ціни з ПДВ. «Ваша ціна» = РРЦ − ваша знижка на бренд.</span></div>
        <div id="pcList"></div>`;
    main.innerHTML = `
      <div class="head-row"><h2>Каталог — ${esc(partner.name)}</h2><div class="btn-row">${products.length ? '<button type="button" class="btn" id="pcXlsx">⬇ Excel — мої ціни</button>' : ''}${products.length && canEdit() ? '<a class="btn primary" href="#/porders/new">+ Нова закупівля</a>' : ''}</div></div>
      ${products.length ? fpLayout(aside, body, { summary: `${products.length} товарів` })
        : '<div id="pcFeeds"></div><div class="card empty"><div class="big">Каталог ще порожній</div>Ваш менеджер ще не відкрив вам бренди. Зверніться до нього — після цього товари з’являться тут.</div>'}`;
    wireFp();
    // Фіди й таблиці від менеджера — показуємо, лише якщо є.
    api('GET', '/api/b2b/p/feeds').then((list) => {
      const box = $('#pcFeeds');
      if (!box || !list.length) return;
      box.innerHTML = `<div class="card form-stack" style="margin-bottom:12px"><h3 style="margin:0">Фіди й таблиці</h3>
        <div class="small muted">Посилання від вашого менеджера — для сайту, маркетплейсів чи прайсу.</div>${feedsList(list)}</div>`;
      wireFeedsList(box, list);
    }).catch(() => {});
    if (!products.length) return;
    $$('[data-br]').forEach((b) => (b.onclick = () => { filter.brand = b.dataset.br; filter.cat = ''; saveFilter(); viewPartnerCatalog(); }));
    let t;
    $('#pcQ').oninput = (e) => { clearTimeout(t); t = setTimeout(() => { filter.q = e.target.value.trim(); saveFilter(); draw(); }, 200); };
    $('#pcSort').onchange = (e) => { filter.sort = e.target.value; saveFilter(); draw(); };
    $$('[data-show]').forEach((b) => (b.onclick = () => { filter.show = b.dataset.show; saveFilter(); draw(); }));
    // Excel-книга з вашими цінами: аркуш на кожен бренд (за замовчуванням) або на кожну категорію.
    // Колонки: товар, артикул, бренд/категорія, РРЦ, ваша ціна, знижка від РРЦ у %, (ціна на ваш склад — якщо інша).
    const xlsxBook = (by) => {
      const groups = new Map();
      for (const p of products) {
        const k = by === 'brand' ? String(p.brand || 'Інші') : String(p.cat);
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(p);
      }
      const catOf = (p) => catName.get(String(p.cat)) || 'Інше';
      const cols = [{ title: 'Товар', width: 60 }, { title: 'Артикул', width: 18 }, by === 'brand' ? { title: 'Категорія', width: 28 } : { title: 'Бренд', width: 16 },
        { title: 'РРЦ, грн', width: 13, fmt: 'money' }, { title: hasWh ? 'Ціна з відправкою клієнтам, грн' : 'Ваша ціна, грн', width: 15, fmt: 'money' }, { title: 'Знижка від РРЦ', width: 14, fmt: 'pct' },
        ...(hasWh ? [{ title: 'Закупівля на ваш склад, грн', width: 16, fmt: 'money' }] : [])];
      const sheets = [...groups].map(([k, list]) => ({
        name: by === 'brand' ? k : (catName.get(k) || 'Інше'),
        cols,
        rows: [...list].sort((a, b) => (by === 'brand' ? catOf(a).localeCompare(catOf(b), 'uk') : a.brand.localeCompare(b.brand, 'uk')) || a.name.localeCompare(b.name, 'uk'))
          .map((p) => [p.name, p.article || '', by === 'brand' ? catOf(p) : p.brand, Number(p.rrp), Number(p.price), Math.round((p.rrp ? ((p.rrp - p.price) / p.rrp) * 100 : 0) * 100) / 100, ...(hasWh ? [Number(p.price_wh)] : [])]),
      })).sort((a, b) => a.name.localeCompare(b.name, 'uk'));
      const day = new Date().toLocaleDateString('uk-UA');
      downloadXlsx(`Ціни ${partner.name} ${by === 'brand' ? 'за брендами' : 'за категоріями'} ${day}.xlsx`.replace(/[\\/:*?"<>|]+/g, '_'), sheets);
      toast(`Завантажено: ${products.length} товарів, ${sheets.length} ${sheets.length === 1 ? 'аркуш' : 'аркушів'}`);
    };
    $('#pcXlsx') && ($('#pcXlsx').onclick = () => {
      const nb = new Set(products.map((p) => p.brand)).size;
      const nc = new Set(products.map((p) => String(p.cat))).size;
      const m = modal('Вивантажити ціни в Excel', `<div class="form-stack">
          <div class="small muted">Книга з вашими цінами на всі ${products.length} товарів каталогу (РРЦ, ваша ціна, знижка від РРЦ${hasWh ? ', ціна на ваш склад' : ''}).</div>
          <label class="check"><input type="radio" name="pxBy" value="brand" checked> Аркуш на кожен бренд <span class="muted small">(${nb})</span></label>
          <label class="check"><input type="radio" name="pxBy" value="cat"> Аркуш на кожну категорію <span class="muted small">(${nc})</span></label>
        </div>`, { footer: '<button class="btn" data-close>Скасувати</button><button class="btn primary" id="pxGo">⬇ Завантажити</button>' });
      $('#pxGo', m.el).onclick = () => { const by = $('input[name="pxBy"]:checked', m.el)?.value || 'brand'; m.close(); xlsxBook(by); };
    });
    // Акційний прайс: кнопка з'являється, коли для партнера є чинна чи запланована акція.
    api('GET', '/api/b2b/p/promos').then(({ promos }) => {
      const row = $('#pcXlsx')?.parentElement;
      if (!row || !promos.length) return;
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn';
      b.id = 'pcPromo';
      b.textContent = promos.length === 1 ? `🔥 Акційний прайс · ${promos[0].name}` : '🔥 Акційні прайси';
      row.insertBefore(b, $('#pcXlsx'));
      b.onclick = () => {
        if (promos.length === 1) { promoXlsx(promos[0].id, partner.name); return; }
        const m = modal('Акційний прайс', `<div class="form-stack">${promos.map((x) => `<button type="button" class="btn" data-px="${x.id}" style="justify-content:space-between">
            <span><b>${esc(x.name)}</b> · ${dDay(x.date_from)} – ${dDay(x.date_to)}</span><span class="small muted">${x.products} тов. · ${x.status === 'active' ? 'діє' : 'заплановано'}</span></button>`).join('')}</div>`,
        { footer: '<button class="btn" data-close>Закрити</button>' });
        $$('[data-px]', m.el).forEach((x) => (x.onclick = () => { m.close(); promoXlsx(Number(x.dataset.px), partner.name); }));
      };
    }).catch(() => {});
    draw();
  }

  // Excel «акційний прайс»: аркуш «Про акцію» + аркуш на кожен бренд — звичайна ціна, ціна на акції, вигода.
  async function promoXlsx(id, who = '') {
    try {
      const { promo, products, wh } = await api('GET', `/api/b2b/p/promos/${id}/price-list`);
      if (!products.length) { toast('У цій акції немає товарів з вашого каталогу', true); return; }
      const period = `${dDay(promo.date_from)} – ${dDay(promo.date_to)}`;
      const sale = products.some((p) => p.sale_price);
      const cols = [{ title: 'Товар', width: 60 }, { title: 'Артикул', width: 18 }, { title: 'Категорія', width: 26 }, { title: 'РРЦ, грн', width: 12, fmt: 'money' },
        { title: wh ? 'Звичайна ціна (відправка клієнтам), грн' : 'Звичайна ціна, грн', width: 16, fmt: 'money' },
        { title: wh ? 'Ціна на акції (відправка клієнтам), грн' : 'Ціна на акції, грн', width: 16, fmt: 'money' },
        { title: 'Вигода, грн', width: 12, fmt: 'money' }, { title: 'Знижка від РРЦ на акції', width: 14, fmt: 'pct' },
        ...(wh ? [{ title: 'Звичайна ціна на ваш склад, грн', width: 16, fmt: 'money' }, { title: 'Ціна на акції на ваш склад, грн', width: 16, fmt: 'money' }] : []),
        ...(sale ? [{ title: 'Акційна роздрібна ціна, грн', width: 16, fmt: 'money' }] : [])];
      const groups = new Map();
      for (const p of products) { if (!groups.has(p.brand)) groups.set(p.brand, []); groups.get(p.brand).push(p); }
      const r2 = (n) => Math.round(Number(n) * 100) / 100;
      const sheets = [...groups].sort((a, b) => a[0].localeCompare(b[0], 'uk')).map(([brand, list]) => ({
        name: brand, cols,
        rows: [...list].sort((a, b) => a.category.localeCompare(b.category, 'uk') || a.name.localeCompare(b.name, 'uk'))
          .map((p) => [p.name, p.article, p.category, Number(p.rrp), Number(p.price), Number(p.price_promo), r2(p.price - p.price_promo), r2(p.margin_promo),
            ...(wh ? [Number(p.price_wh), Number(p.price_wh_promo)] : []), ...(sale ? [p.sale_price ? Number(p.sale_price) : ''] : [])]),
      }));
      const info = { name: 'Про акцію', cols: [{ title: 'Акція', width: 28 }, { title: promo.name, width: 70 }], rows: [
        ['Період', `${period} включно`], ['Товарів', String(products.length)],
        ['Ціни', 'з ПДВ; «Ціна на акції» діє в дати акції — на порталі вона ставиться автоматично'],
        ['Ціна закупівлі', 'фіксується в момент оформлення закупівлі на порталі'],
        ['Партнер', who], ['Сформовано', new Date().toLocaleString('uk-UA')]] };
      downloadXlsx(`Акційний прайс ${promo.name} ${period} ${who}.xlsx`.replace(/[\\/:*?"<>|]+/g, '_'), [info, ...sheets]);
      toast(`Завантажено: ${products.length} товарів, ${sheets.length} ${sheets.length === 1 ? 'бренд' : 'брендів'}`);
    } catch (er) { toast(er.message, true); }
  }

  // ---------------------------------------------------------------- юрособи
  // Кур'єри: хто забирає самовивіз зі складу (менеджер, водій, кур'єр) — у закупівлі обирається зі списку.
  async function viewCouriers() {
    const rows = await api('GET', '/api/b2b/p/couriers');
    main.innerHTML = `
      <div class="head-row"><h2>Кур’єри</h2>${canEdit() ? '<button class="btn primary" id="kNew">+ Додати кур’єра</button>' : ''}</div>
      <div class="alert info help" style="margin-bottom:14px">Люди, які забирають закупівлі зі складу при самовивозі: ваш менеджер, водій, кур’єр.
        У закупівлі з самовивозом їх обирають зі списку — склад готує товар на цю людину й знає, кого чекати. Можна й вписати іншу людину вручну.</div>
      ${rows.length ? `<table class="list"><thead><tr><th>ПІБ</th><th>Телефон</th><th class="hide-m">Примітка</th><th class="hide-m">Додав</th><th></th></tr></thead><tbody>
        ${rows.map((k) => `<tr><td><b>${esc(k.name)}</b></td><td class="nowrap">${telLink(k.phone, pickupPhone(k.phone))}</td><td class="small hide-m">${esc(k.note || '')}</td>
          <td class="small muted hide-m">${esc(k.created_by || '')}</td>
          <td style="text-align:right">${canEdit() ? `<button class="btn sm" data-ke="${k.id}">Змінити</button> <button class="btn sm danger" data-kd="${k.id}">Прибрати</button>` : ''}</td></tr>`).join('')}</tbody></table>`
        : '<div class="card empty"><div class="big">Кур’єрів ще немає</div>Додайте людей, які забиратимуть закупівлі зі складу, — або впишіть їх у першій закупівлі з самовивозом (галочка «Зберегти в Кур’єри»).</div>'}`;
    const form = (k) => {
      const m = modal(k ? `Кур’єр «${k.name}»` : 'Новий кур’єр', `<form id="kF" class="form-stack">
          <label class="f"><span>ПІБ *</span><input name="name" value="${esc(k?.name || '')}" placeholder="Прізвище Ім’я" required></label>
          <label class="f"><span>Телефон *</span><input name="phone" value="${esc(k?.phone ? pickupPhone(k.phone) : '')}" inputmode="tel" placeholder="067 123 45 67" required></label>
          <label class="f"><span>Примітка (авто, номер, хто це)</span><input name="note" value="${esc(k?.note || '')}" placeholder="напр. водій, VW Caddy АА1234ВВ"></label>
        </form>`, { footer: '<button class="btn" data-close>Скасувати</button><button class="btn primary" id="kSave">Зберегти</button>' });
      $('#kSave', m.el).onclick = async () => {
        const d = Object.fromEntries(new FormData($('#kF', m.el)));
        try { if (k) await api('PUT', `/api/b2b/p/couriers/${k.id}`, d); else await api('POST', '/api/b2b/p/couriers', d); m.close(); toast('Збережено'); viewCouriers(); } catch (er) { toast(er.message, true); }
      };
    };
    $('#kNew') && ($('#kNew').onclick = () => form(null));
    $$('[data-ke]').forEach((b) => (b.onclick = () => form(rows.find((x) => String(x.id) === b.dataset.ke))));
    $$('[data-kd]').forEach((b) => (b.onclick = async () => {
      try { await api('DELETE', `/api/b2b/p/couriers/${b.dataset.kd}`); toast('Прибрано зі списку (у старих закупівлях лишається)'); viewCouriers(); } catch (er) { toast(er.message, true); }
    }));
  }

  async function viewEntities() {
    const rows = await api('GET', '/api/b2b/p/entities');
    main.innerHTML = `
      <div class="head-row"><h2>Мої юрособи</h2>${canEdit() ? '<button class="btn primary" id="eNew">+ Додати юрособу</button>' : ''}</div>
      <div class="alert info help" style="margin-bottom:14px">На ці юрособи виставляються рахунки за закупівлі. Оплату ми бачимо за кодом (ЄДРПОУ / ІПН) —
        платіть, будь ласка, з рахунку тієї юрособи, на яку виставлено рахунок.</div>
      ${rows.length ? `<div class="fop-cards">${rows.map((e) => `<div class="card fop-card" ${e.is_default ? 'style="border-color:var(--accent, #0f766e);border-width:2px"' : ''}>
          <div class="name">${esc(e.name)}${e.is_default ? ' <span class="badge ok">за замовчуванням</span>' : ''}</div>
          <div class="muted small">${esc(KINDS[e.kind] || '')} · ${e.code.length === 8 ? 'ЄДРПОУ' : 'ІПН'} ${esc(e.code)}${e.vat ? ' · платник ПДВ' : ''}</div>
          ${e.iban ? `<div class="small">${esc(e.iban)}</div>` : ''}${e.address ? `<div class="small muted">${esc(e.address)}</div>` : ''}
          ${canEdit() ? `<div class="btn-row" style="margin-top:8px;flex-wrap:wrap"><button class="btn sm" data-ee="${e.id}">Змінити</button>
            ${e.is_default ? `<button class="btn sm" data-edef="${e.id}" data-on="0">Зняти «за замовчуванням»</button>` : `<button class="btn sm" data-edef="${e.id}" data-on="1">★ За замовчуванням</button>`}
            <button class="btn sm danger" data-ed="${e.id}">Видалити</button></div>` : ''}
        </div>`).join('')}</div>`
        : '<div class="card empty"><div class="big">Юросіб ще немає</div>Додайте ФОП або ТОВ, на який виставляти рахунки.</div>'}`;
    const form = (e) => {
      const isNew = !e;
      const m = modal(isNew ? 'Нова юрособа' : `Юрособа «${e.name}»`, `<form id="eF" class="form-stack">
          <label class="f"><span>Тип</span><select name="kind">${Object.entries(KINDS).map(([k, v]) => `<option value="${k}" ${(e?.kind || 'fop') === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
          <label class="f"><span>Повна назва (як у документах) *</span><input name="name" value="${esc(e?.name || '')}" placeholder="ФОП Іваненко Іван Іванович / ТОВ «…»" required></label>
          <label class="f"><span>ЄДРПОУ (8 цифр) або ІПН ФОП (10 цифр) *</span><input name="code" value="${esc(e?.code || '')}" inputmode="numeric" required></label>
          <label class="f"><span>Адреса</span><input name="address" value="${esc(e?.address || '')}"></label>
          <label class="f"><span>IBAN</span><input name="iban" value="${esc(e?.iban || '')}" placeholder="UA…"></label>
          <div class="grid2"><label class="f"><span>Телефон</span><input name="phone" value="${esc(e?.phone || '')}"></label>
            <label class="f"><span>E-mail</span><input name="email" value="${esc(e?.email || '')}"></label></div>
          <label class="check"><input type="checkbox" name="vat" ${e?.vat ? 'checked' : ''}> Платник ПДВ</label>
        </form>`, { footer: `<button class="btn" data-close>Скасувати</button><button class="btn primary" id="eSave">Зберегти</button>` });
      $('#eSave', m.el).onclick = async () => {
        const f = $('#eF', m.el);
        const d = Object.fromEntries(new FormData(f));
        d.vat = f.vat.checked;
        try {
          if (isNew) await api('POST', '/api/b2b/p/entities', d); else await api('PUT', `/api/b2b/p/entities/${e.id}`, d);
          m.close(); toast('Збережено'); viewEntities();
        } catch (er) { toast(er.message, true); }
      };
    };
    $('#eNew') && ($('#eNew').onclick = () => form(null));
    $$('[data-ee]').forEach((b) => (b.onclick = () => form(rows.find((x) => String(x.id) === b.dataset.ee))));
    $$('[data-edef]').forEach((b) => (b.onclick = async () => {
      try {
        await api('POST', `/api/b2b/p/entities/${b.dataset.edef}/default`, { on: b.dataset.on === '1' });
        toast(b.dataset.on === '1' ? 'Тепер ця юрособа обирається в нових закупівлях першою' : 'Знято');
        viewEntities();
      } catch (er) { toast(er.message, true); }
    }));
    $$('[data-ed]').forEach((b) => (b.onclick = async () => {
      const e = rows.find((x) => String(x.id) === b.dataset.ed);
      if (!(await confirmDanger(`Видалити «${e.name}»?`, 'Нові рахунки на неї виставити не вийде. Уже оформлені замовлення не зміняться.', 'Видалити'))) return;
      try { await api('DELETE', `/api/b2b/p/entities/${e.id}`); toast('Видалено'); viewEntities(); } catch (er) { toast(er.message, true); }
    }));
  }

  // ---------------------------------------------------------------- закупівлі
  async function viewOrders(id, mode) {
    if (id === 'new') return orderForm(null);
    if (id && mode === 'edit') return orderForm(id);
    if (id) return viewOrder(id);
    const qs = filterQs(supFilter);
    const [{ rows, statuses }, lim] = await Promise.all([api('GET', `/api/b2b/p/orders${qs ? `?${qs}` : ''}`), api('GET', '/api/b2b/p/limits').catch(() => null)]);
    const debt = lim?.debt;
    const sum = rows.reduce((t, o) => t + (Number(o.total) || 0), 0);
    const aside = `${filterSide(supFilter, { placeholder: '№, юрособа, № рахунку…' })}
      ${fpGroup('Статус', `${fpBtn('<span>Усі</span>', !supFilter.status, 'data-pst=""')}
        ${Object.entries(statuses).map(([k, v]) => fpBtn(`<span>${esc(v)}</span>`, supFilter.status === k, `data-pst="${k}"`)).join('')}`)}`;
    const bar = (v, max) => `<div class="limit-bar"><i class="${v >= max - 0.01 ? 'bad' : ''}" style="width:${max ? Math.min(100, Math.round((v / max) * 100)) : 0}%"></i></div>`;
    const kpis = `<div class="kpis">
        ${fpKpi('Знайдено', String(rows.length), uah(sum))}
        ${lim?.open?.id ? fpKpi('Відкрита закупівля', uah(lim.open.total), `${bar(lim.open.total, lim.open.limit)}<span>з ліміту ${uah(lim.open.limit)} · <a href="#/porders/${lim.open.id}">${esc(lim.open.number)}</a></span>`) : ''}
        ${lim?.unpaid ? fpKpi('Неоплачені закупівлі', uah(lim.unpaid.total), `${bar(lim.unpaid.total, lim.unpaid.limit)}<span>з ліміту ${uah(lim.unpaid.limit)}</span>`) : ''}
        ${debt ? fpKpi('До оплати', uah(debt.total || 0), debt.overdue ? `<span class="badge bad">прострочено ${uah(debt.overdue)}</span>` : 'прострочень немає', debt.overdue ? 'kpi-bad' : '') : ''}
      </div>`;
    const table = rows.length ? `<table class="list"><thead><tr><th>№</th><th class="hide-m">Дата</th><th>Сума</th><th>Статус</th><th class="hide-m">Рахунок</th></tr></thead><tbody>
        ${rows.map((o) => `<tr class="click" data-o="${o.id}">
          <td><b>${esc(o.number)}</b>${o.delivery_req?.from === 'admin' ? ' <span class="badge warn">🔁 підтвердіть спосіб отримання</span>' : ''}${o.delivery === 'pickup' ? ' <span class="badge info">🚗 самовивіз</span>' : o.delivery === 'warehouse' ? ' <span class="badge info">🏬 на ваш склад</span>' : ''}${o.status === 'confirm' ? ' <span class="badge warn">👉 підтвердіть</span>' : ''}${o.pay_terms === 'postpay' ? ` <span class="badge ${o.overdue ? 'bad' : 'warn'}">відстрочка${o.due_date ? ` до ${esc(fmtDay(o.due_date))}` : ''}</span>` : ''}<div class="small muted">${esc(o.entity.split('\n')[0].split(',')[0])}</div></td>
          <td class="small hide-m">${esc(fmtDateTime(o.created_at))}</td>
          <td><b>${uah(o.total)}</b></td>
          <td>${statusBadge(o)}</td>
          <td class="small hide-m">${o.invoice_no ? `№ ${esc(o.invoice_no)}${o.files ? ` · 📎 ${o.files}` : ''}` : '—'}</td>
        </tr>`).join('')}</tbody></table>`
      : `<div class="card empty"><div class="big">${qs ? 'Нічого не знайдено' : 'Закупівель ще немає'}</div>${qs ? 'Змініть фільтри.' : 'Оберіть товари в каталозі й оформіть першу закупівлю.'}</div>`;
    main.innerHTML = `
      <div class="head-row"><h2>Закупівлі</h2>${canEdit() && !lim?.paused ? '<a class="btn primary" href="#/porders/new">+ Нова закупівля</a>' : ''}</div>
      ${pauseHtml(lim)}
      ${fpLayout(aside, `${kpis}${debt?.total ? `<div class="alert ${debt.overdue ? 'bad' : 'info'}">До оплати: <b>${uah(debt.total)}</b>${debt.rows.length ? ` — за рахунками ${uah(debt.invoiced ?? debt.total)} (${debt.rows.length} ${debt.rows.length === 1 ? 'закупівля' : 'закупівлі'})` : ''}${debt.shippedTotal ? `${debt.rows.length ? ',' : ' —'} відвантажено без рахунку ${uah(debt.shippedTotal)}` : ''}${debt.overdue ? ` · <b>прострочено ${uah(debt.overdue)}</b> — оплатіть, будь ласка` : ''}
        ${lim.postpay?.days ? `<div class="small">Відстрочка оплати: ${lim.postpay.days} дн. від дати рахунку${lim.postpay.limit != null ? ` · використано ${uah(lim.postpay.used)} з ${uah(lim.postpay.limit)}` : ''}</div>` : ''}</div>` : ''}${table}`,
      { summary: supFilter.status ? statuses[supFilter.status] || '' : '' })}`;
    wireFp();
    wireFilterBar(supFilter, () => viewOrders());
    $$('[data-pst]').forEach((b) => (b.onclick = () => { supFilter.status = b.dataset.pst; viewOrders(); }));
    $$('[data-o]').forEach((tr) => (tr.onclick = () => { location.hash = `#/porders/${tr.dataset.o}`; }));
  }

  async function viewOrder(id) {
    const { order: o, items, files, history, clients = [], left = [], can_send: canSendOrder } = await api('GET', `/api/b2b/p/orders/${id}`);
    const isDraft = o.status === 'draft';
    const editable = ['invoice_wait', 'draft'].includes(o.status) && canEdit();
    const head = ctx.can ? ctx.can('b2b.team') : true;
    const pickup = o.delivery === 'pickup' || o.delivery === 'warehouse';
    const toConfirm = o.status === 'confirm';
    const send = canSendOrder ?? head; // керівник або менеджер, якому керівник дозволив відправляти закупівлі
    const ents = toConfirm && send ? await api('GET', '/api/b2b/p/entities').catch(() => []) : [];
    const hasLeft = !pickup && !['cancelled', 'open', 'confirm'].includes(o.status) && left.some((r) => r.left > 0);
    const ob = o.status === 'open' ? await openBanner() : { html: '', wire: () => {} };
    const pkLast = o.delivery === 'pickup' && !o.pickup_by ? (await api('GET', '/api/b2b/p/limits').catch(() => null))?.pickup_last || null : null;
    const couriers = o.delivery === 'pickup' ? await api('GET', '/api/b2b/p/couriers').catch(() => []) : [];
    // Спосіб отримання після рахунку партнер змінює запитом — чинним стає після підтвердження менеджера.
    const canReq = canEdit() && ['invoice_wait', 'pay_wait', 'partial', 'paid'].includes(o.status) && !(o.crm_id || o.crm_ext);
    main.innerHTML = `
      ${ob.html}
      <div class="head-row"><h2>Закупівля ${esc(o.number)} ${statusBadge(o)}</h2>
        <div class="btn-row"><a class="btn" href="#/porders">← До списку</a>
          ${['pay_wait', 'partial', 'paid', 'done'].includes(o.status) && canEdit() ? '<button class="btn" id="oClaim">🛠 Брак / обмін</button>' : ''}
          ${isDraft && send ? '<button class="btn primary" id="oSend">Відправити закупівлю</button>' : ''}
          ${editable ? `<a class="btn" href="#/porders/${o.id}/edit">Змінити</a><button class="btn danger" id="oCancel">${isDraft ? 'Видалити чернетку' : 'Скасувати'}</button>` : ''}</div></div>
      ${cancelNote(o)}
      ${o.delivery_req?.from === 'partner' ? `<div class="alert warn dr-req"><div>⏳ <b>Запит на зміну способу отримання чекає підтвердження менеджера:</b> ${deliveryReqText(o.delivery_req)}.${deliveryReqMoney(o.delivery_req)}<div class="small">Поки що діє поточний спосіб — «${esc(o.delivery_name || '')}».</div></div>
        ${canEdit() ? '<button class="btn sm" id="oDrUndo">Відкликати запит</button>' : ''}</div>` : ''}
      ${o.delivery_req?.from === 'admin' ? `<div class="alert warn dr-req"><div>🔁 <b>Менеджер пропонує змінити спосіб отримання</b> з «${esc(o.delivery_name || '')}» на ${deliveryReqText(o.delivery_req)}.${deliveryReqMoney(o.delivery_req)}
          <div class="small">Нічого не зміниться, доки ви не підтвердите.${o.invoice_no ? ' Якщо сума зміниться — рахунок буде перероблено.' : ''}</div></div>
        ${canEdit() ? '<div class="btn-row"><button class="btn primary" id="oDaOk">✅ Підтвердити</button><button class="btn danger" id="oDaNo">Відхилити</button></div>' : ''}</div>` : ''}
      ${toConfirm ? `<div class="card form-stack" style="margin-bottom:12px;border-color:var(--warn)">
        <h3 style="margin:0">📝 Цю закупівлю підготував наш менеджер — підтвердіть її</h3>
        <div class="small">${o.pay_terms === 'postpay' ? `Оплата: <b>відстрочка ${o.pay_days} дн.</b> від дати рахунку.` : 'Оплата: передоплата за рахунком.'} Отримання: <b>${esc(o.delivery_name || '')}</b>${o.ship_to ? ` — ${esc([o.ship_to.name, o.ship_to.phone, o.ship_to.address].filter(Boolean).join(', '))}` : ''}.</div>
        ${send ? (ents.length ? `<label class="f" style="max-width:480px"><span>Юрособа, на яку виставити рахунок</span><select id="oEntSel">${ents.map((e) => `<option value="${e.id}" ${e.is_default ? 'selected' : ''}>${esc(e.name)} · ${esc(e.code)}</option>`).join('')}</select></label>
            <div class="btn-row"><button class="btn primary" id="oConfirm">✅ Підтвердити закупівлю</button><button class="btn danger" id="oReject">Відхилити</button></div>`
          : '<div class="alert warn small">Щоб підтвердити, спершу додайте юрособу в «Мої юрособи».</div><div class="btn-row"><a class="btn primary" href="#/pentities">Додати юрособу</a><button class="btn danger" id="oReject">Відхилити</button></div>')
          : '<div class="small muted">Підтвердити або відхилити може керівник вашої команди.</div>'}
      </div>` : ''}
      ${isDraft ? `<div class="alert warn" style="margin-bottom:12px"><b>Чернетка</b> — її бачить лише ваша команда, нам вона ще не надійшла.
        Менеджери додають товари (у «Нова закупівля» → «Додати до чернетки» або «Змінити»), ${send ? 'а ви натискаєте «Відправити закупівлю», коли все зібрано.' : 'а керівник вашої команди відправляє її нам.'}</div>` : ''}
      <div class="form-page">
        <div class="form-stack">
          <div class="card">${itemsTable(items)}</div>
          ${o.comment ? `<div class="card small"><b>Коментар:</b> ${esc(o.comment)}</div>` : ''}
          ${o.delivery === 'pickup' ? `<div class="alert info">🚗 <b>Самовивіз</b> — усю закупівлю ви забираєте зі складу самі; замовлення клієнтів з неї не оформлюються.${o.crm_id || o.crm_ext ? ` <b>Передано на склад — товар готують${o.crm_id ? ` (№ ${esc(o.crm_id)})` : ''}.</b> Перед приїздом узгодьте час із менеджером.` : ''}</div>
            ${pickupCard({ ...o, pickup_last: o.pickup_by ? null : pkLast }, { editable: o.status !== 'cancelled' && canEdit(), partner: true, couriers })}` : ''}
          ${o.delivery === 'warehouse' ? `<div class="alert info">🏬 <b>Відправка на ваш склад</b> — усю закупівлю відправимо Новою поштою${o.ship_to ? `: ${esc([o.ship_to.name, o.ship_to.phone, o.ship_to.address].filter(Boolean).join(', '))}` : ''}; замовлення клієнтів з неї не оформлюються.${o.crm_id || o.crm_ext ? ' <b>Передано на відправку.</b>' : ''}</div>` : ''}
          ${!['cancelled', 'confirm'].includes(o.status) && !pickup ? `<div class="card form-stack">
            <div class="head-row"><h3>Замовлення клієнтів із цієї закупівлі</h3>${hasLeft && canEdit() ? `<a class="btn sm primary" href="#/pclients/new/${o.id}">+ Замовлення клієнта</a>` : ''}</div>
            <table class="list"><thead><tr><th>Товар</th><th class="r">Закуплено</th><th class="r">Розписано</th><th class="r">Залишок</th></tr></thead><tbody>
              ${left.map((r) => `<tr><td>${esc(r.name)}</td><td class="r">${r.qty}</td><td class="r">${r.used}</td><td class="r"><b>${r.left}</b></td></tr>`).join('')}</tbody></table>
            ${clients.length ? clients.map((x) => `<a class="small" href="#/pclients/${x.id}">${esc(x.number)} · ${esc(x.client_name)} · ${uah(x.total)} · ${esc(x.status_name)}</a>`).join('') : '<div class="small muted">Ще немає.</div>'}
          </div>` : ''}
        </div>
        <div class="form-stack">
          <div class="card form-stack">
            <h3>Рахунок</h3>
            <div class="small" style="white-space:pre-line"><b>Платник:</b> ${esc(o.entity || (toConfirm ? 'оберіть при підтвердженні' : '—'))}</div>
            <div class="small"><b>Отримання:</b> ${esc(o.delivery_name || '')}</div>
            ${canReq && !o.delivery_req ? '<div class="btn-row"><button class="btn sm" id="oDrAsk">🔁 Змінити спосіб отримання</button></div>' : ''}
            ${o.reinvoice ? `<div class="alert warn small">Закупівлю змінив менеджер — рахунок № ${esc(o.reinvoice)} буде перероблено, нові документи надійдуть у Telegram і з’являться тут.${o.paid_amount ? ` Уже оплачено: ${uah(o.paid_amount)}${o.paid_amount < o.total - 0.004 ? `, до доплати ${uah(o.total - o.paid_amount)}` : ''}.` : ''}</div>` : ''}
            ${o.pay_terms === 'postpay' ? `<div class="small"><b>Оплата:</b> відстрочка ${o.pay_days} дн.${o.due_date ? ` — до <b>${esc(fmtDay(o.due_date))}</b>` : ' від дати рахунку'}${o.overdue ? ` <span class="badge bad">прострочено ${o.overdue} дн.</span>` : ''}</div>` : ''}
            ${o.invoice_no ? `<div><b>Рахунок № ${esc(o.invoice_no)}</b>${o.invoice_date ? ` від ${esc(fmtDay(o.invoice_date))}` : ''}</div>` : '<div class="muted small">Рахунок ще готується — сповістимо в Telegram.</div>'}
            ${o.waybill_no ? `<div>Накладна № ${esc(o.waybill_no)}</div>` : ''}
            ${o.status === 'paid' || o.status === 'done' ? `<div class="badge ok">Оплачено ${esc(fmtDateTime(o.paid_at))}</div>` : ''}
            ${o.paid_note ? `<div class="small">💬 ${esc(o.paid_note)}</div>` : ''}
            ${files.length ? `<div class="form-stack">${files.map((f) => `<a class="btn sm" href="/api/b2b/p/files/${f.id}" target="_blank" rel="noopener">📎 ${esc(f.kind_name)}: ${esc(f.name)} <span class="muted">${fileSize(f.size)}</span></a>`).join('')}</div>
              <div class="small muted">Рахунок і накладна зберігаються постійно; усі за період — у «Акти звірки» (.zip).</div>` : ''}
          </div>
          ${historyCard(history)}
        </div>
      </div>`;
    ob.wire(() => viewOrder(o.id));
    if ($('#oClaim')) $('#oClaim').onclick = () => ctx.openClaimForm(o.id).catch((e) => toast(e.message, true));
    if (o.delivery === 'pickup') wirePickupCard(o, `/api/b2b/p/orders/${o.id}/pickup`, () => viewOrder(o.id), couriers);
    if ($('#oDrAsk')) $('#oDrAsk').onclick = async () => {
      const [lim, ks] = await Promise.all([api('GET', '/api/b2b/p/limits').catch(() => null), couriers.length ? couriers : api('GET', '/api/b2b/p/couriers').catch(() => [])]);
      const v = await askDeliveryChange(o, { couriers: ks, warehouse: lim?.warehouse, pickupLast: lim?.pickup_last, blocked: clients.some((x) => x.status !== 'cancelled') });
      if (!v) return;
      try { await api('POST', `/api/b2b/p/orders/${o.id}/delivery-request`, v); toast('Запит надіслано — менеджер підтвердить зміну'); viewOrder(o.id); } catch (e) { toast(e.message, true); }
    };
    // Пропозиція менеджера: підтвердити (самовивіз — хто забирає) або відхилити з коментарем.
    if ($('#oDaOk')) $('#oDaOk').onclick = async () => {
      const r = o.delivery_req;
      let body = { ok: true };
      if (r.delivery === 'pickup') {
        const ks = await api('GET', '/api/b2b/p/couriers').catch(() => []);
        const lim = await api('GET', '/api/b2b/p/limits').catch(() => null);
        const pk = await new Promise((resolve) => {
          let done = false;
          const m = modal('Хто забирає зі складу?', `<div class="form-stack"><div class="small">Самовивіз: склад підготує закупівлю на цю людину.</div>${pickupFields(ks.length ? null : lim?.pickup_last, 'daPk', ks)}</div>`,
            { footer: '<button class="btn" data-close>Скасувати</button><button class="btn primary" id="daOk">Підтвердити самовивіз</button>' });
          wirePickupFields(m.el, 'daPk');
          $('#daOk', m.el).onclick = () => {
            const v = pickupRead(m.el, 'daPk');
            if (!v.courier_id && (v.name.length < 3 || v.phone.replace(/\D/g, '').length < 10)) { toast('Оберіть кур’єра або впишіть ПІБ і телефон', true); return; }
            done = true; m.close(); resolve(v);
          };
          new MutationObserver((_, obs) => { if (!document.contains(m.el)) { obs.disconnect(); if (!done) resolve(null); } }).observe(document.body, { childList: true });
        });
        if (!pk) return;
        body = { ok: true, pickup_by: pk };
      } else if (!(await confirmDanger(`Підтвердити «${r.delivery_name}»?`, r.total_new != null && Math.abs(r.total_new - (r.total_now ?? o.total)) > 0.004 ? `Сума закупівлі стане ${uah(r.total_new)} (зараз ${uah(o.total)}).` : 'Сума закупівлі не зміниться.', 'Підтвердити'))) return;
      try { await api('POST', `/api/b2b/p/orders/${o.id}/delivery-request/answer`, body); toast('Підтверджено — спосіб отримання змінено'); viewOrder(o.id); } catch (e) { toast(e.message, true); }
    };
    if ($('#oDaNo')) $('#oDaNo').onclick = async () => {
      const note = await askCancel(`Відхилити зміну способу отримання — ${o.number}?`, `Лишиться «${esc(o.delivery_name || '')}». Менеджер отримає сповіщення.`, { verb: 'Відхилити', keep: 'Не відхиляти', reasons: ['Нам зручніше як є', 'Обговоримо з менеджером', 'Інша адреса доставки'] });
      if (note === null) return;
      try { await api('POST', `/api/b2b/p/orders/${o.id}/delivery-request/answer`, { ok: false, note }); toast('Відхилено — менеджер отримав сповіщення'); viewOrder(o.id); } catch (e) { toast(e.message, true); }
    };
    if ($('#oDrUndo')) $('#oDrUndo').onclick = async () => {
      try { await api('DELETE', `/api/b2b/p/orders/${o.id}/delivery-request`); toast('Запит відкликано'); viewOrder(o.id); } catch (e) { toast(e.message, true); }
    };
    $('#oCancel') && ($('#oCancel').onclick = async () => {
      if (isDraft) {
        if (!(await confirmDanger(`Видалити чернетку ${o.number}?`, 'Товари з неї буде видалено; нам вона не надходила.', 'Видалити чернетку'))) return;
        try { await api('POST', `/api/b2b/p/orders/${o.id}/cancel`); toast('Чернетку видалено'); location.hash = '#/porders'; } catch (e) { toast(e.message, true); }
        return;
      }
      if (!(await confirmDanger(`Скасувати закупівлю ${o.number}?`, 'Замовлення буде скасовано, менеджер отримає сповіщення.', 'Скасувати закупівлю'))) return;
      try { await api('POST', `/api/b2b/p/orders/${o.id}/cancel`); toast('Скасовано'); viewOrder(o.id); } catch (e) { toast(e.message, true); }
    });
    $('#oConfirm') && ($('#oConfirm').onclick = async (e) => {
      const ent = ents.find((x) => String(x.id) === $('#oEntSel').value);
      if (!(await confirmDanger(`Підтвердити закупівлю ${o.number} на ${uah(o.total)}?`, `Рахунок буде виставлено на ${esc(ent?.name || '')}.`, 'Підтвердити закупівлю'))) return;
      e.target.closest("button").disabled = true;
      try { await api('POST', `/api/b2b/p/orders/${o.id}/confirm`, { entity_id: ent.id }); toast('Закупівлю підтверджено — готуємо рахунок'); viewOrder(o.id); } catch (er) { toast(er.message, true); viewOrder(o.id); }
    });
    $('#oReject') && ($('#oReject').onclick = async () => {
      if (!(await confirmDanger(`Відхилити закупівлю ${o.number}?`, 'Менеджер отримає сповіщення. Якщо потрібні зміни — напишіть йому, він підготує нову.', 'Відхилити закупівлю'))) return;
      try { await api('POST', `/api/b2b/p/orders/${o.id}/cancel`); toast('Закупівлю відхилено'); viewOrder(o.id); } catch (er) { toast(er.message, true); }
    });
    $('#oSend') && ($('#oSend').onclick = async () => {
      if (!(await confirmDanger(`Відправити закупівлю ${o.number} на ${uah(o.total)}?`, 'Ми підготуємо рахунок на вибрану юрособу; змінити закупівлю можна, доки рахунку немає.', 'Відправити закупівлю'))) return;
      try { await api('POST', `/api/b2b/p/orders/${o.id}/send`); toast(`Закупівлю ${o.number} відправлено`); viewOrder(o.id); } catch (e) { toast(e.message, true); }
    });
  }

  // Оформлення або зміна закупівлі: товари з каталогу з кількістю, юрособа, коментар.
  async function orderForm(id) {
    const [{ products, brands, wh_price: catWh }, entities, cur] = await Promise.all([
      api('GET', '/api/b2b/p/catalog'), api('GET', '/api/b2b/p/entities'), id ? api('GET', `/api/b2b/p/orders/${id}`) : null,
    ]);
    if (cur && !['invoice_wait', 'draft'].includes(cur.order.status)) { location.hash = `#/porders/${id}`; return; }
    const head = ctx.can ? ctx.can('b2b.team') : true;
    // Чернетки команди: нову закупівлю можна додати до наявної чернетки (кількості сумуються).
    const drafts = id ? [] : (await api('GET', '/api/b2b/p/orders?status=draft').catch(() => ({ rows: [] }))).rows || [];
    const qty = new Map((cur?.items || []).map((i) => [i.product_id, i.qty]));
    const [plim, couriers] = await Promise.all([api('GET', '/api/b2b/p/limits').catch(() => null), api('GET', '/api/b2b/p/couriers').catch(() => [])]);
    const send = plim?.can_send ?? head; // керівник або менеджер з дозволом відправляти закупівлі
    const pp = plim?.postpay || { days: 0 };
    let fb = '';
    const ps = { q: '', sel: false }; // пошук у списку товарів
    // Ціна залежить від способу отримання: «на ваш склад» (і, якщо так налаштовано, самовивіз) — окрема ціна.
    const whModes = new Set(catWh || ['warehouse']);
    const delNow = () => $('input[name="ofDel"]:checked')?.value || 'np';
    const priceOf = (p, d = delNow()) => (whModes.has(d) && p.price_wh != null ? p.price_wh : p.price);
    const twoPrices = products.some((p) => p.price_wh != null && Math.abs(p.price_wh - p.price) > 0.004);
    const wh0 = cur?.order.ship_to || plim?.warehouse || {};
    if (!entities.length) {
      main.innerHTML = `<h2>${id ? 'Зміна закупівлі' : 'Нова закупівля'}</h2><div class="card empty"><div class="big">Спершу додайте юрособу</div>
        На неї виставлятиметься рахунок.<div class="btn-row" style="justify-content:center;margin-top:12px"><a class="btn primary" href="#/pentities">Додати юрособу</a></div></div>`;
      return;
    }
    main.innerHTML = `
      <div class="head-row"><h2>${id ? `Зміна закупівлі ${esc(cur.order.number)}` : 'Нова закупівля'}</h2><a class="btn" href="#/porders${id ? `/${id}` : ''}">← Назад</a></div>
      <div class="form-page">
        <div class="form-stack">
          <div class="btn-row" style="flex-wrap:wrap">
            <button class="chip on" data-fb="">Усі бренди</button>
            ${brands.map((b) => `<button class="chip" data-fb="${b.id}">${esc(b.name)}</button>`).join('')}
          </div>
          <div class="card ps-card">${psBar('ofPs', ps)}<div id="ofList"></div></div>
        </div>
        <div class="form-stack">
          <div class="card form-stack" style="position:sticky;top:12px">
            <h3>Ваше замовлення</h3>
            <div id="ofSum"></div>
            <div class="f"><span>Як отримуєте товар</span>
              <label class="check"><input type="radio" name="ofDel" value="np" ${['pickup', 'warehouse'].includes(cur?.order.delivery) ? '' : 'checked'}> Відправка клієнтам Новою поштою (оформлюю замовлення на клієнтів)</label>
              <label class="check"><input type="radio" name="ofDel" value="pickup" ${cur?.order.delivery === 'pickup' ? 'checked' : ''}> Самовивіз — забираю всю закупівлю зі складу</label>
              <label class="check"><input type="radio" name="ofDel" value="warehouse" ${cur?.order.delivery === 'warehouse' ? 'checked' : ''}> На мій склад — відправте всю закупівлю Новою поштою${twoPrices ? ' <span class="badge info">окремі ціни</span>' : ''}</label></div>
            <div id="ofWh" class="form-stack" hidden style="padding:10px;border:1px solid var(--line);border-radius:8px;gap:8px"><div class="small"><b>🏬 Куди відправити *</b></div>
              <label class="f"><span>Отримувач (ПІБ)</span><input id="ofWhName" value="${esc(wh0.name || '')}" autocomplete="off"></label>
              <div class="grid2"><label class="f"><span>Телефон</span><input id="ofWhPhone" value="${esc(wh0.phone || '')}" inputmode="tel" placeholder="067 123 45 67" autocomplete="off"></label>
                <label class="f"><span>Місто й відділення Нової пошти</span><input id="ofWhAddr" value="${esc(wh0.address || '')}" placeholder="Київ, відділення №25" autocomplete="off"></label></div></div>
            <div id="ofPick" class="form-stack" hidden style="padding:10px;border:1px solid var(--line);border-radius:8px"><div class="small"><b>🚗 Хто забирає зі складу *</b> <span class="muted">— склад підготує закупівлю на цю людину. Список — у вкладці «Кур’єри».</span></div>
              ${pickupFields(cur?.order.pickup_by || (couriers.length ? null : plim?.pickup_last), 'ofPk', couriers)}</div>
            ${pp.days ? `<div class="f"><span>Оплата</span>
              <label class="check"><input type="radio" name="ofPay" value="prepay" ${cur?.order.pay_terms === 'postpay' ? '' : 'checked'}> Передоплата</label>
              <label class="check"><input type="radio" name="ofPay" value="postpay" ${cur?.order.pay_terms === 'postpay' ? 'checked' : ''} ${pp.overdue?.length ? 'disabled' : ''}> Відстрочка ${pp.days} дн. від дати рахунку${pp.limit != null ? ` (доступно ${uah(Math.max(0, pp.limit - pp.used))})` : ''}</label>
              ${pp.overdue?.length ? `<div class="small" style="color:var(--bad, #b42318)">Є прострочена оплата (${pp.overdue.map((x) => esc(x.number)).join(', ')}) — відстрочка після її оплати.</div>` : ''}</div>` : ''}
            <label class="f"><span>Рахунок виставити на</span><select id="ofEnt">${entities.map((e) => `<option value="${e.id}" ${String(cur?.order.entity_id) === String(e.id) ? 'selected' : ''}>${esc(e.name)} (${esc(e.code)})</option>`).join('')}</select></label>
            <label class="f"><span>Коментар</span><textarea id="ofComment" rows="2">${esc(cur?.order.comment || '')}</textarea></label>
            ${drafts.length ? `<label class="f"><span>Чернетка</span><select id="ofDraft"><option value="">Нова закупівля</option>
              ${drafts.map((d) => `<option value="${d.id}">Додати до чернетки ${esc(d.number)} (${uah(d.total)}, ${esc(d.created_by || '')})</option>`).join('')}</select></label>` : ''}
            ${id ? `<button class="btn primary" id="ofSave">Зберегти зміни</button>`
              : `${send ? '<button class="btn primary" id="ofSave">Оформити закупівлю</button>' : ''}<button class="btn ${send ? '' : 'primary'}" id="ofDraftSave">${send ? 'Зберегти як чернетку' : 'Зберегти в чернетку'}</button>`}
            <div class="small muted">${send ? 'Після оформлення бухгалтер підготує рахунок — він з’явиться в закупівлі, а вам прийде повідомлення в Telegram. Доки рахунку немає, замовлення можна змінити або скасувати. Чернетку бачить лише ваша команда — відправити її можете ви або колега з таким дозволом.'
              : 'Закупівля зберігається в чернетку вашої команди — її відправляє нам керівник (або попросіть його дозволити вам відправляти самостійно). Кілька менеджерів можуть додавати товари в одну чернетку.'}</div>
          </div>
        </div>
      </div>`;
    const sum = () => {
      const lines = products.filter((p) => qty.get(p.id) > 0);
      const total = lines.reduce((t, p) => t + Math.round(priceOf(p) * qty.get(p.id) * 100) / 100, 0);
      // інший спосіб — для порівняння (якщо ціни різні)
      const alt = whModes.has(delNow()) ? 'np' : 'warehouse';
      const out = lines.filter((p) => p.site_stock === 0);
      const totalAlt = lines.reduce((t, p) => t + Math.round(priceOf(p, alt) * qty.get(p.id) * 100) / 100, 0);
      $('#ofSum').innerHTML = lines.length ? `${lines.map((p) => `<div class="small" style="display:flex;justify-content:space-between;gap:8px"><span>${esc(p.name)} × ${qty.get(p.id)}</span><b>${money(Math.round(priceOf(p) * qty.get(p.id) * 100) / 100)}</b></div>`).join('')}
        <div style="display:flex;justify-content:space-between;border-top:1px solid var(--line);padding-top:6px;margin-top:4px"><b>Разом з ПДВ</b><b>${uah(total)}</b></div>
        ${Math.abs(totalAlt - total) > 0.004 ? `<div class="small muted">${alt === 'np' ? 'З відправкою клієнтам' : 'На ваш склад'} було б ${uah(totalAlt)}</div>` : ''}
        ${out.length ? `<div class="alert warn small" style="margin-top:8px"><b>Немає в наявності на сайті:</b> ${siteOutNames(out)}. Закупівлю можна надіслати, термін поставки уточнить менеджер.</div>` : ''}`
        : '<div class="small muted">Вкажіть кількість біля товарів зліва.</div>';
    };
    const draw = () => {
      const inBrand = products.filter((p) => !fb || String(p.brand_id) === fb);
      const list = inBrand.filter((p) => psMatch(p, ps.q) && (!ps.sel || qty.get(p.id) > 0));
      psCount(list.length, inBrand.length, products.filter((p) => qty.get(p.id) > 0).length);
      $('#ofList').innerHTML = list.length ? `<table class="list"><thead><tr><th>Товар</th><th class="r">Ціна</th><th class="r">К-сть</th></tr></thead><tbody>
        ${list.map((p) => `<tr class="${qty.get(p.id) > 0 ? 'ps-on' : ''}"><td>${p.ordered ? '<span title="Часто замовляєте">⭐</span> ' : ''}${siteLink(p.site_url, psHl(p.name, ps.q))}${p.article || p.ordered ? `<div class="small muted">${[p.article ? psHl(p.article, ps.q) : '', p.ordered ? `замовляли ${p.ordered} раз` : ''].filter(Boolean).join(' · ')}</div>` : ''}${p.site_stock != null ? `<div class="site-line">${siteBadge(p.site_stock)}</div>` : ''}</td><td class="r"><b>${money(priceOf(p))}</b>${twoPrices && Math.abs(p.price_wh - p.price) > 0.004 ? `<div class="small muted">${whModes.has(delNow()) ? 'клієнтам' : 'на ваш склад'} ${money(whModes.has(delNow()) ? p.price : p.price_wh)}</div>` : ''}<div class="small muted">РРЦ ${money(p.rrp)}</div>${graceTxt(p)}</td>
          <td class="r"><input type="number" min="0" step="1" inputmode="numeric" data-q="${p.id}" value="${qty.get(p.id) || ''}" style="width:80px;text-align:right" aria-label="Кількість: ${esc(p.name)}"></td></tr>`).join('')}</tbody></table>`
        : psEmpty(ps);
      $$('#ofList [data-q]').forEach((inp) => (inp.oninput = () => {
        const v = Math.max(0, Math.floor(Number(inp.value) || 0));
        if (v) qty.set(Number(inp.dataset.q), v); else qty.delete(Number(inp.dataset.q));
        inp.closest('tr').classList.toggle('ps-on', v > 0);
        psCount(list.length, inBrand.length, products.filter((p) => qty.get(p.id) > 0).length);
        sum();
      }));
      $('#ofList .ps-reset') && ($('#ofList .ps-reset').onclick = () => { ps.q = ''; ps.sel = false; $('#ofPs .ps-q').value = ''; $('#ofPs .ps-x').hidden = true; $('#ofPs .ps-sel').classList.remove('on'); draw(); $('#ofPs .ps-q').focus(); });
    };
    const psCount = wirePsBar($('#ofPs'), ps, () => draw());
    $$('[data-fb]').forEach((b) => (b.onclick = () => { fb = b.dataset.fb; $$('[data-fb]').forEach((x) => x.classList.toggle('on', x === b)); draw(); }));
    const pickSync = () => { $('#ofPick').hidden = delNow() !== 'pickup'; $('#ofWh').hidden = delNow() !== 'warehouse'; };
    // Змінили спосіб — ціни в списку й у підсумку перераховуються.
    $$('input[name="ofDel"]').forEach((r) => (r.onchange = () => { pickSync(); draw(); sum(); }));
    wirePickupFields(document, 'ofPk');
    pickSync();
    const submit = async (draft) => {
      const items = [...qty].filter(([, q]) => q > 0).map(([product_id, q]) => ({ product_id, qty: q }));
      if (!items.length) { toast('Вкажіть кількість хоча б одного товару', true); return; }
      const body = { entity_id: Number($('#ofEnt').value), items, comment: $('#ofComment').value, delivery: $('input[name="ofDel"]:checked')?.value || 'np', pay_terms: $('input[name="ofPay"]:checked')?.value || 'prepay' };
      const toDraft = draft && $('#ofDraft')?.value ? Number($('#ofDraft').value) : 0;
      const pk = body.delivery === 'pickup' && !toDraft ? pickupRead(document, 'ofPk') : null;
      if (pk) {
        if (!pk.courier_id && (pk.name.length < 3 || pk.phone.replace(/\D/g, '').length < 10)) { toast('Самовивіз: вкажіть, хто забирає — оберіть кур’єра або впишіть ПІБ і телефон', true); $('#ofPk' + (pk.name ? 'Phone' : 'Name'))?.focus(); return; }
        body.pickup_by = pk;
      }
      if (body.delivery === 'warehouse' && !toDraft) {
        body.ship_to = { name: $('#ofWhName').value.trim(), phone: $('#ofWhPhone').value.trim(), address: $('#ofWhAddr').value.trim() };
        if (!body.ship_to.name || !body.ship_to.address || body.ship_to.phone.replace(/\D/g, '').length < 10) { toast('На ваш склад: вкажіть отримувача, телефон і відділення Нової пошти', true); $('#ofWhName').focus(); return; }
      }
      $$('#ofSave, #ofDraftSave').forEach((b) => { b.disabled = true; });
      try {
        if (id) {
          await api('PUT', `/api/b2b/p/orders/${id}`, body);
          toast('Зміни збережено'); location.hash = `#/porders/${id}`;
        }
        else {
          const r = await api('POST', '/api/b2b/p/orders', { ...body, draft, to_draft: toDraft || undefined });
          toast(r.draft ? (toDraft ? `Товари додано до чернетки ${r.number}` : `Чернетку ${r.number} збережено`) : `Закупівлю ${r.number} оформлено`);
          location.hash = `#/porders/${r.id}`;
        }
      } catch (e) { toast(e.message, true); $$('#ofSave, #ofDraftSave').forEach((b) => { b.disabled = false; }); }
    };
    $('#ofSave') && ($('#ofSave').onclick = () => submit(false));
    $('#ofDraftSave') && ($('#ofDraftSave').onclick = () => submit(true));
    $('#ofDraft') && ($('#ofDraft').onchange = (e) => { if ($('#ofSave')) $('#ofSave').hidden = !!e.target.value; });
    draw();
    sum();
  }


  // ---------------------------------------------------------------- замовлення клієнтів
  async function viewClients(id, mode) {
    if (id === 'new') return clientForm(null, mode);
    if (id && mode === 'edit') return clientForm(id);
    if (id) return viewClient(id);
    const qs = filterQs(cliFilter);
    const [{ rows, statuses, crm_statuses: crmSts = [] }, ob] = await Promise.all([api('GET', `/api/b2b/p/clients${qs ? `?${qs}` : ''}`), openBanner()]);
    const live = rows.filter((o) => o.status !== 'cancelled');
    const noSup = live.filter((o) => o.no_supply).length;
    const pend = rows.filter((o) => o.pending).length;
    const crmSel = crmStatusSelect(crmSts, cliFilter.crm_status);
    const aside = `${filterSide(cliFilter, { pay: true })}
      ${fpGroup('Статус', `${fpBtn('<span>Усі</span>', !cliFilter.status, 'data-pst=""')}
        ${Object.entries(statuses).map(([k, v]) => fpBtn(`<span>${esc(v)}</span>`, cliFilter.status === k, `data-pst="${k}"`)).join('')}`)}
      ${crmSel ? fpGroup('Статус у LP-CRM', crmSel) : ''}`;
    const table = rows.length ? `<table class="list"><thead><tr><th>№</th><th>Клієнт</th><th class="r">Сума</th><th>Статус</th><th class="hide-m">Оплата</th><th>Статус відправлення</th></tr></thead><tbody>
        ${rows.map((o) => `<tr class="click ${o.pending ? 'row-info' : o.no_supply && o.pay !== 'paid' && o.status !== 'cancelled' ? 'row-bad' : ''} ${urgentRow(o)}" data-o="${o.id}">
          <td><b>${esc(o.number)}</b>${urgentBadge(o) ? `<div>${urgentBadge(o)}</div>` : ''}<div>${supplyMark(o)}</div>${o.pending ? '<div><span class="badge info">🔵 зміни менеджера — підтвердіть</span></div>' : ''}<div class="small muted hide-m">${esc(fmtDateTime(o.created_at))}</div></td>
          <td>${esc(o.client_name)}<div class="small muted">${telLink(o.client_phone, phoneFmt(o.client_phone))}${o.ttn ? ` · ТТН ${esc(o.ttn)}` : ''}</div></td>
          <td class="r"><b>${uah(o.total)}</b></td>
          <td>${statusBadge(o)}</td>
          <td class="hide-m">${payBadge(o)}</td>
          <td>${crmCell(o)}</td>
        </tr>`).join('')}</tbody></table>`
      : `<div class="card empty"><div class="big">${qs ? 'Нічого не знайдено' : 'Замовлень клієнтів ще немає'}</div>${qs ? 'Змініть фільтри.' : 'Відкрийте закупівлю і натисніть «+ Замовлення клієнта» або створіть замовлення тут.'}</div>`;
    main.innerHTML = `
      <div class="head-row"><h2>Замовлення клієнтів</h2>${canEdit() ? '<a class="btn primary" href="#/pclients/new">+ Замовлення клієнта</a>' : ''}</div>
      ${ob.html}
      ${fpLayout(aside, `<div class="kpis">
          ${fpKpi('Знайдено', String(rows.length), uah(live.reduce((t, o) => t + (Number(o.total) || 0), 0)))}
          ${fpKpi('Без закупівлі', String(noSup), noSup ? 'менеджер виставить рахунок окремо' : 'усе із закупівель', noSup ? 'kpi-bad' : '')}
          ${fpKpi('Чекають вашого підтвердження', String(pend), pend ? 'зміни менеджера' : 'нічого не чекає')}
        </div>
        <div class="small muted">Замовлення, яке ви оформлюєте для свого клієнта: товари з вашої закупівлі, ваша ТТН і маркування.
          <span class="badge bad">Без закупівлі</span> — товари не з закупівлі, менеджер виставить рахунок окремо.</div>
        ${table}`, { summary: [cliFilter.status && statuses[cliFilter.status], cliFilter.crm_status].filter(Boolean).join(' · ') })}`;
    wireFp();
    wireFilterBar(cliFilter, () => viewClients());
    ob.wire(() => viewClients());
    $$('[data-pst]').forEach((b) => (b.onclick = () => { cliFilter.status = b.dataset.pst; viewClients(); }));
    if ($('#crmSt')) $('#crmSt').onchange = (e) => { cliFilter.crm_status = e.target.value; viewClients(); };
    $$('[data-o]').forEach((tr) => (tr.onclick = () => { location.hash = `#/pclients/${tr.dataset.o}`; }));
  }

  async function viewClient(id) {
    const [{ order: o, items, files, history, missing = [] }, docTypes] = await Promise.all([api('GET', `/api/b2b/p/clients/${id}`), api('GET', '/api/b2b/p/doc-types').catch(() => [])]);
    const editable = o.status === 'new' && canEdit() && !o.pending;
    main.innerHTML = `
      <div class="head-row"><h2>Замовлення ${esc(o.number)} ${statusBadge(o)} ${payBadge(o)} ${urgentBadge(o)}</h2>
        <div class="btn-row"><a class="btn" href="#/pclients">← До списку</a>
          ${canEdit() && o.status !== 'cancelled' ? `<button class="btn ${o.urgent ? '' : 'urgent-btn'}" id="cUrgent" aria-pressed="${o.urgent ? 'true' : 'false'}">${o.urgent ? 'Зняти «Терміново»' : '🔥 Терміново'}</button>` : ''}
          ${o.status === 'crm' && canEdit() ? '<button class="btn" id="cClaim">🛠 Брак / обмін</button><button class="btn" id="cReturn">↩️ Повернення</button>' : ''}
          ${editable ? `<a class="btn" href="#/pclients/${o.id}/edit">Змінити</a><button class="btn danger" id="cCancel">Скасувати</button>` : ''}</div></div>
      ${cancelNote(o)}
      ${o.status === 'returned' ? `<div style="margin-bottom:12px">${returnCard(o)}</div>` : ''}
      ${o.pending ? `<div class="card form-stack card-info" style="margin-bottom:12px">
          <h3 style="margin:0">🔵 Менеджер змінив замовлення — підтвердіть або відхиліть</h3>
          ${o.pending.crm_old ? `<div class="small">Старе замовлення в LP-CRM № <b>${esc(o.pending.crm_old)}</b> анульовано — після підтвердження буде створене нове.</div>` : ''}
          ${o.pending.changes.length ? `<ul class="small" style="margin:0;padding-left:18px">${o.pending.changes.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
          <div class="small muted">${esc(o.pending.by || 'Менеджер')}${o.pending.at ? ` · ${esc(fmtDateTime(o.pending.at))}` : ''}. Доки ви не підтвердите, замовлення не передається в роботу.</div>
          ${canEdit() ? '<div class="btn-row"><button class="btn primary" id="cpOk">Підтвердити зміни</button><button class="btn" id="cpNo">Відхилити (повернути як було)</button></div>' : ''}
        </div>` : ''}
      ${o.no_supply && o.pay !== 'paid' && o.status !== 'cancelled' ? '<div class="alert bad" style="margin-bottom:12px"><b>Без закупівлі.</b> Товари не з вашої закупівлі — менеджер виставить на них рахунок окремо.</div>' : ''}
      ${o.draft_supply && o.status !== 'cancelled' ? `<div class="alert warn" style="margin-bottom:12px">Товари замовлення — у чернетці закупівлі <a href="#/porders/${o.supply_id}">${esc(o.supply_number)}</a>: рахунок на них прийде разом із нею, коли чернетку відправлять.</div>`
    : !o.no_supply && o.pay !== 'paid' && o.status !== 'cancelled' ? `<div class="alert warn" style="margin-bottom:12px">Закупівля <a href="#/porders/${o.supply_id}">${esc(o.supply_number)}</a> ще не оплачена — замовлення позначене як неоплачене.</div>` : ''}
      <div class="form-page">
        <div class="form-stack">
          <div class="card">${itemsTable(items)}</div>
          ${o.comment ? `<div class="card small"><b>Коментар:</b> ${esc(o.comment)}</div>` : ''}
        </div>
        <div class="form-stack">
          <div class="card form-stack">
            <h3>Клієнт і доставка</h3>
            <div><b>${esc(o.client_name)}</b><div>${telLink(o.client_phone, phoneFmt(o.client_phone))}</div></div>
            ${o.np ? `<div>Доставка: <b>${esc(npAddressText(o.np))}</b></div>
              <div class="small">${o.np.cod ? `Клієнт платить при отриманні: <b>${uah(o.np.cod)}</b>` : 'Без оплати при отриманні'}</div>` : ''}
            <div>ТТН: ${o.ttn ? `<b>${esc(o.ttn)}</b>${o.np ? ' <span class="badge info">створив Ековент</span>' : ''}` : o.np ? '<span class="badge warn">створить Ековент</span>' : '<span class="muted">не вказано</span>'}</div>
            ${o.ttn ? trackBtn() : ''}
            <div>${o.no_supply ? supplyMark(o) : `${o.draft_supply ? 'У чернетці закупівлі' : 'Із закупівлі'} <a href="#/porders/${o.supply_id}">${esc(o.supply_number)}</a>`}</div>
          </div>
          <div class="card form-stack">
            <h3>Статус у CRM</h3>
            ${o.crm_id ? `<div>Замовлення № <b>${esc(o.crm_id)}</b></div><div>${o.crm_status ? crmBadge(o.crm_status) : '<span class="small muted">статус оновиться за кілька хвилин</span>'}</div>`
              : (o.status === 'crm' ? '<div>Передано в роботу.</div>' : '<div class="small muted">Ще не передано — менеджер перевірить замовлення й передасть його в роботу.</div>')}
          </div>
          <div class="card form-stack">
            <h3>Файли</h3>
            ${missing.length && o.status === 'new' ? `<div class="alert bad small">Бракує: <b>${missing.map(esc).join(', ')}</b> — без цього замовлення не передадуть у роботу.</div>` : ''}
            ${files.length ? files.map((f) => `<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
              <a class="btn sm" href="/api/b2b/p/files/${f.id}" target="_blank" rel="noopener">${f.kind === 'doc' ? '📄' : '📎'} ${esc(f.kind_name)}: ${esc(f.name)}</a><span class="small muted">${fileSize(f.size)}</span>
              ${editable && ['label', 'doc'].includes(f.kind) ? `<button class="btn sm danger" data-fdel="${f.id}" aria-label="Видалити файл">✕</button>` : ''}</div>`).join('') : '<div class="small muted">Файлів ще немає.</div>'}
            ${editable ? `<div class="drop-zone" id="cDrop"><div class="drop-hint">Перетягніть файл маркування сюди або <label class="btn sm">+ Файл маркування (етикетка ТТН)<input type="file" id="cUp" accept=".pdf,image/*" hidden></label></div></div>
              ${docTypes.map((t) => `<div class="drop-zone" id="cDocZone${t.id}"><div class="drop-hint">${esc(t.name)}${t.required ? ' *' : ''}: перетягніть сюди або <label class="btn sm">+ Додати<input type="file" data-cdoc="${t.id}" accept=".pdf,image/*" hidden></label></div></div>`).join('')}
              <div class="small muted">PDF або фото до 5 МБ. Файли зберігаються 30 днів.</div>` : ''}
          </div>
          ${historyCard(history)}
        </div>
      </div>`;
    wireTracking(`/api/b2b/p/clients/${o.id}/tracking`);
    $('#cpOk') && ($('#cpOk').onclick = async () => {
      try { await api('POST', `/api/b2b/p/clients/${o.id}/confirm`); toast('Зміни підтверджено'); viewClient(o.id); } catch (e) { toast(e.message, true); }
    });
    $('#cpNo') && ($('#cpNo').onclick = async () => {
      if (!(await confirmDanger(`Відхилити зміни в ${o.number}?`, 'Замовлення повернеться таким, яким було до змін менеджера; менеджер отримає сповіщення.', 'Відхилити зміни'))) return;
      try { await api('POST', `/api/b2b/p/clients/${o.id}/reject`); toast('Зміни відхилено — повернуто як було'); viewClient(o.id); } catch (e) { toast(e.message, true); }
    });
    if ($('#cClaim')) $('#cClaim').onclick = () => ctx.openClaimForm(o.id).catch((e) => toast(e.message, true));
    wireTracking(`/api/b2b/p/clients/${o.id}/tracking?return=1`, 'ret');
    $('#cReturn') && ($('#cReturn').onclick = () => askReturn(o, async (d) => {
      await api('POST', `/api/b2b/p/clients/${o.id}/return`, d);
      toast('Повернення оформлено — інформацію передано Ековенту');
      viewClient(o.id);
    }).catch((e) => toast(e.message, true)));
    $('#cUrgent') && ($('#cUrgent').onclick = async () => {
      try {
        await api('POST', `/api/b2b/p/clients/${o.id}/urgent`, { urgent: !o.urgent });
        toast(o.urgent ? 'Позначку «Терміново» знято' : 'Позначено «Терміново» — менеджер отримав сповіщення');
        viewClient(o.id);
      } catch (er) { toast(er.message, true); }
    });
    $('#cCancel') && ($('#cCancel').onclick = async () => {
      // замовлення в чернетці — його товари приберуться з чернетки (сервер вимагає підтвердження)
      const txt = o.draft_supply ? `Товари цього замовлення буде <b>прибрано з чернетки закупівлі ${esc(o.supply_number)}</b>.` : 'Товари повернуться в залишок закупівлі.';
      if (!(await confirmDanger(`Скасувати замовлення ${o.number}?`, txt, 'Скасувати замовлення'))) return;
      try { await api('POST', `/api/b2b/p/clients/${o.id}/cancel`, { confirm: true }); toast('Скасовано'); viewClient(o.id); } catch (e) { toast(e.message, true); }
    });
    const upLabels = async (files) => {
      for (const file of files) {
        if (file.size > 5 * 1024 * 1024) { toast(`Файл «${file.name}» завеликий (до 5 МБ)`, true); continue; }
        try { const r = await uploadFile(`/api/b2b/p/clients/${o.id}/files`, file); toast(r.warnings?.length ? `Маркування додано. ⚠️ ${r.warnings.join('; ')}` : 'Маркування додано', !!r.warnings?.length); } catch (er) { toast(`${file.name}: ${er.message}`, true); }
      }
      viewClient(o.id);
    };
    $('#cUp') && ($('#cUp').onchange = (e) => { const f = [...e.target.files]; e.target.value = ''; if (f.length) upLabels(f); });
    dropZone($('#cDrop'), upLabels);
    const upDocs = async (tid, list) => {
      for (const file of list) {
        if (file.size > 5 * 1024 * 1024) { toast(`Файл «${file.name}» завеликий (до 5 МБ)`, true); continue; }
        try { await uploadFile(`/api/b2b/p/clients/${o.id}/files?type=${tid}`, file); toast('Документ додано'); } catch (er) { toast(`${file.name}: ${er.message}`, true); }
      }
      viewClient(o.id);
    };
    for (const t of editable ? docTypes : []) dropZone($(`#cDocZone${t.id}`), (f) => upDocs(t.id, f));
    $$('[data-cdoc]').forEach((inp) => (inp.onchange = () => { const f = [...inp.files]; inp.value = ''; if (f.length) upDocs(Number(inp.dataset.cdoc), f); }));
    $$('[data-fdel]').forEach((b) => (b.onclick = async () => {
      if (!(await confirmDanger('Видалити файл?', '', 'Видалити'))) return;
      try { await api('DELETE', `/api/b2b/p/clients/${o.id}/files/${b.dataset.fdel}`); toast('Видалено'); viewClient(o.id); } catch (er) { toast(er.message, true); }
    }));
  }

  // Оформлення / зміна: джерело товарів (закупівля із залишком або «без закупівлі» — каталог), клієнт, ТТН.
  async function clientForm(id, presetSupply) {
    const [supplies, catalog, cur, docTypes] = await Promise.all([
      api('GET', '/api/b2b/p/supplies'), api('GET', '/api/b2b/p/catalog'), id ? api('GET', `/api/b2b/p/clients/${id}`) : null,
      api('GET', '/api/b2b/p/doc-types').catch(() => []),
    ]);
    if (cur && cur.order.status !== 'new') { location.hash = `#/pclients/${id}`; return; }
    // Закупівля поточного замовлення — із залишком з урахуванням його власних позицій.
    if (cur?.order.supply_id && !cur.order.open_supply && !cur.order.draft_supply) {
      const own = new Map(cur.items.map((i) => [i.product_id, i.qty]));
      const s = supplies.find((x) => x.id === cur.order.supply_id);
      if (s) s.items.forEach((i) => { i.left += own.get(i.product_id) || 0; });
      else {
        const d = await api('GET', `/api/b2b/p/orders/${cur.order.supply_id}`).catch(() => null);
        if (d) supplies.unshift({ id: d.order.id, number: d.order.number, pay: '', items: d.left.map((r) => ({ ...r, left: r.left + (own.get(r.product_id) || 0) })) });
      }
    }
    const lim = await api('GET', '/api/b2b/p/limits');
    // «ТТН створює Ековент»: партнер заповнює отримувача НП замість ТТН і маркування (або обирає «У мене своя ТТН»).
    const npMode = Boolean(lim.ttn_by_us);
    let useNp = npMode && (!cur || Boolean(cur.order.np) || !(cur.order.ttn || (cur.files || []).some((f) => f.kind === 'label')));
    // Без закупівлі — лише керівник команди; менеджер обирає закупівлю (оплачену або ту, що чекає на оплату).
    const head = ctx.can ? ctx.can('b2b.team') : true;
    let source = cur ? String(cur.order.open_supply || cur.order.draft_supply ? '' : (cur.order.supply_id || '')) : (presetSupply || (supplies[0] ? String(supplies[0].id) : ''));
    if (!head && source === '' && supplies[0]) source = String(supplies[0].id);
    // Без закупівлі: у чернетку закупівлі (за замовчуванням — найновішу; при зміні — ту, де замовлення зараз) або нова закупівля.
    const drafts = lim.drafts || [];
    let into = cur ? (cur.order.draft_supply ? String(cur.order.supply_id) : 'new') : (drafts[0] ? String(drafts[0].id) : 'new');
    if (into !== 'new' && !drafts.some((d) => String(d.id) === into)) into = drafts[0] ? String(drafts[0].id) : 'new';
    const intoName = () => (into === 'new' ? '' : drafts.find((d) => String(d.id) === into)?.number || '');
    const qty = new Map((cur?.items || []).map((i) => [i.product_id, i.qty]));
    const ps = { q: '', sel: false }; // пошук у списку товарів
    const o = cur?.order || {};
    const payTxt = { paid: 'оплачено', partial: 'частково оплачено', unpaid: 'не оплачено' };
    main.innerHTML = `
      <div class="head-row"><h2>${id ? `Зміна замовлення ${esc(o.number)}` : 'Нове замовлення клієнта'}</h2><a class="btn" href="#/pclients${id ? `/${id}` : ''}">← Назад</a></div>
      <div class="form-page">
        <div class="form-stack">
          <div class="card form-stack">
            <h3>1. З якої закупівлі відправляємо</h3>
            <div class="src-cards" role="radiogroup" aria-label="Закупівля">
              ${supplies.map((s) => `<label class="src-card ${String(s.id) === source ? 'on' : ''}">
                <input type="radio" name="cfSrc" value="${s.id}" ${String(s.id) === source ? 'checked' : ''}>
                <span class="src-head"><b>${esc(s.number)}</b>${s.pay ? `<span class="badge ${s.pay === 'paid' ? 'ok' : 'warn'}">${esc(payTxt[s.pay] || '')}</span>` : ''}</span>
                <span class="small muted">${s.invoice_no ? `Рахунок № ${esc(s.invoice_no)} · ` : 'Рахунок ще готується · '}${esc(fmtDay(s.created_at))}${s.total ? ` · ${uah(s.total)}` : ''}</span>
                <span class="small">Залишок: ${s.items.filter((i) => i.left > 0).map((i) => `${esc(i.name)} — ${i.left}`).join('; ')}</span>
              </label>`).join('')}
              ${head ? `<label class="src-card bad ${source === '' ? 'on' : ''}">
                <input type="radio" name="cfSrc" value="" ${source === '' ? 'checked' : ''}>
                <span class="src-head"><b>Без закупівлі</b>${drafts.length ? '<span class="badge warn">у чернетку</span>' : '<span class="badge bad">червоним</span>'}</span>
                ${drafts.length ? `<span class="small muted">Товари з каталогу за вашою ціною — додаються в чернетку закупівлі; рахунок прийде разом із нею.</span>
                  <select id="cfInto" aria-label="Куди додати товари" style="margin-top:4px">
                    ${drafts.map((d) => `<option value="${d.id}" ${String(d.id) === into ? 'selected' : ''}>У чернетку ${esc(d.number)}${d.entity ? ` · ${esc(d.entity)}` : ''} · ${uah(d.total)}</option>`).join('')}
                    <option value="new" ${into === 'new' ? 'selected' : ''}>Нова закупівля (окремо від чернетки)</option>
                  </select>` : ''}
                <span class="small muted" id="cfOpenNote" ${drafts.length && into !== 'new' ? 'hidden' : ''}>Товари з каталогу за вашою ціною — додаються у відкриту закупівлю${lim.open.id ? ` ${esc(lim.open.number)}` : ''}:
                  <b>${uah(lim.open.total)}</b> з ліміту ${uah(lim.open.limit)}. Рахунок на неї формуєте самі.</span>
              </label>` : ''}
            </div>
            ${head ? (supplies.length ? '' : '<div class="small muted">Закупівель із залишком немає — можна оформити без закупівлі або спершу оформити закупівлю.</div>')
    : `<div class="small muted">${supplies.length ? '' : '<b>Закупівель із залишком немає.</b> '}Замовлення без закупівлі оформлює лише керівник вашої команди.</div>`}
          </div>
          <h3 style="margin:4px 0 0">2. Товари й кількість</h3>
          <div id="cfWarn"></div>
          <div class="card ps-card">${psBar('cfPs', ps)}<div id="cfList"></div></div>
        </div>
        <div class="form-stack">
          <form class="card form-stack" id="cfForm" style="position:sticky;top:12px">
            <h3>Клієнт</h3>
            ${npMode ? `<div class="np-mode" role="radiogroup" aria-label="Хто створює ТТН">
                <label class="chip ${useNp ? 'on' : ''}"><input type="radio" name="cfMode" value="np" ${useNp ? 'checked' : ''}> ТТН створює Ековент</label>
                <label class="chip ${useNp ? '' : 'on'}"><input type="radio" name="cfMode" value="own" ${useNp ? '' : 'checked'}> У мене своя ТТН</label></div>
              <div id="cfNpBox" ${useNp ? '' : 'hidden'}>
                ${o.ttn && o.np ? `<div class="alert info small">ТТН <b>${esc(o.ttn)}</b> уже створено — змінити отримувача може менеджер.</div>` : '<div class="small muted">Заповніть отримувача — ТТН Нової пошти створить наш менеджер перед відправкою. Маркування додавати не потрібно.</div>'}
                ${npPickerHtml(o.np || {})}</div>` : ''}
            <div id="cfOwn" class="form-stack" ${npMode && useNp ? 'hidden' : ''}>
            <label class="f"><span>ПІБ клієнта *</span><input name="client_name" value="${esc(o.client_name || '')}" ${npMode && useNp ? '' : 'required'} autocomplete="off"></label>
            <label class="f"><span>Телефон *</span><input name="client_phone" value="${esc(o.client_phone || '')}" inputmode="tel" placeholder="0XXXXXXXXX" ${npMode && useNp ? '' : 'required'}></label>
            <label class="f"><span>ТТН (ваша)</span><input name="ttn" value="${esc(o.np ? '' : o.ttn || '')}" inputmode="numeric" placeholder="20450000000000"></label>
            </div>
            <label class="f"><span>Коментар</span><textarea name="comment" rows="2">${esc(o.comment || '')}</textarea></label>
            <label class="urgent-check"><input type="checkbox" name="urgent" ${o.urgent ? 'checked' : ''}>
              <span><b>🔥 Терміново</b><span class="small muted">Замовлення виділимо в списку й зберемо першим. Позначку можна зняти пізніше.</span></span></label>
            <div class="f" id="cfLabelBox" ${npMode && useNp ? 'hidden' : ''}><span>Маркування (етикетка ТТН) *</span>
              <div class="drop-zone" id="cfDrop">
                <div id="cfFileList" class="form-stack" style="gap:6px"></div>
                <div class="drop-hint">Перетягніть файл сюди або <label class="btn sm">+ Додати маркування<input type="file" id="cfFiles" accept=".pdf,image/*" multiple hidden></label></div>
              </div></div>
            <div class="small muted" id="cfLabelHint" ${npMode && useNp ? 'hidden' : ''}>PDF або фото до 5 МБ; можна кілька, зайве — ✕. Те саме маркування двічі (в одне чи різні замовлення) додати не можна.</div>
            ${docTypes.map((t) => `<div class="f"><span>${esc(t.name)}${t.required ? ' *' : ''}</span>
              <div class="drop-zone" id="cfDocZone${t.id}"><div id="cfDocList${t.id}" class="form-stack" style="gap:6px"></div>
                <div class="drop-hint">Перетягніть файл сюди або <label class="btn sm">+ Додати<input type="file" data-doc="${t.id}" accept=".pdf,image/*" multiple hidden></label></div></div></div>`).join('')}
            ${docTypes.length ? '' : '<div class="small muted">Свої документи для клієнта (чек, накладна тощо) можна додати у «Налаштуваннях».</div>'}
            <div id="cfSum"></div>
            <button class="btn primary" id="cfSave">${id ? 'Зберегти зміни' : 'Оформити замовлення'}</button>
          </form>
        </div>
      </div>`;
    const siteOf = new Map(catalog.products.map((p) => [p.id, p])); // посилання на сайт і наявність
    const often = new Map(catalog.products.map((p, i) => [p.id, { n: p.ordered || 0, i }]));
    const byOften = (a, b) => (often.get(b.product_id)?.n || 0) - (often.get(a.product_id)?.n || 0) || (often.get(a.product_id)?.i ?? 1e9) - (often.get(b.product_id)?.i ?? 1e9);
    const lines = () => {
      if (!source) return head ? catalog.products.map((p) => ({ product_id: p.id, name: p.name, article: p.article, price: p.price, left: null })) : [];
      return [...(supplies.find((s) => String(s.id) === source)?.items || [])].sort(byOften); // часті — першими
    };
    const sum = () => {
      const ls = lines().filter((l) => qty.get(l.product_id) > 0);
      const total = ls.reduce((t, l) => t + Math.round(l.price * qty.get(l.product_id) * 100) / 100, 0);
      $('#cfSum').innerHTML = ls.length ? `<div style="display:flex;justify-content:space-between"><b>Разом з ПДВ</b><b>${uah(total)}</b></div>` : '<div class="small muted">Вкажіть кількість товарів.</div>';
    };
    const draw = () => {
      const s = supplies.find((x) => String(x.id) === source);
      $('#cfWarn').innerHTML = !source && !head ? '<div class="alert warn">Оберіть закупівлю — замовлення без закупівлі оформлює лише керівник вашої команди.</div>'
        : !source && into !== 'new' ? `<div class="alert warn"><b>У чернетку закупівлі ${esc(intoName())}.</b> Товари буде додано в чернетку — рахунок на них прийде разом із нею, коли чернетку відправлять.</div>`
        : !source ? '<div class="alert bad"><b>Без закупівлі.</b> Замовлення буде підсвічене червоним; менеджер виставить рахунок на ці товари окремо.</div>'
        : (s && s.pay && s.pay !== 'paid' ? `<div class="alert warn">Закупівля ${esc(s.number)} ще не оплачена — замовлення буде позначене як неоплачене.</div>` : '');
      drawList();
      sum();
    };
    // Список товарів з пошуком: перемальовується лише таблиця — поле пошуку не втрачає фокус.
    const drawList = () => {
      const all = lines();
      const ls = all.filter((l) => psMatch(l, ps.q) && (!ps.sel || qty.get(l.product_id) > 0));
      const selN = all.filter((l) => qty.get(l.product_id) > 0).length;
      $('#cfPs').hidden = !all.length;
      psCount(ls.length, all.length, selN);
      $('#cfList').innerHTML = !all.length ? '<div class="small muted" style="padding:12px 14px">Немає доступних товарів.</div>'
        : ls.length ? `<table class="list"><thead><tr><th>Товар</th><th class="r">Ціна</th>${source ? '<th class="r">Залишок</th>' : ''}<th class="r">К-сть</th></tr></thead><tbody>
        ${ls.map((l) => `<tr class="${qty.get(l.product_id) > 0 ? 'ps-on' : ''}"><td>${siteLink(siteOf.get(l.product_id)?.site_url, psHl(l.name, ps.q))}${l.article ? `<div class="small muted">${psHl(l.article, ps.q)}</div>` : ''}${siteOf.get(l.product_id)?.site_stock != null ? `<div class="site-line">${siteBadge(siteOf.get(l.product_id).site_stock)}</div>` : ''}</td><td class="r">${money(l.price)}</td>
          ${source ? `<td class="r">${l.left}</td>` : ''}
          <td class="r"><input type="number" min="0" step="1" ${source ? `max="${l.left}"` : ''} inputmode="numeric" data-q="${l.product_id}" value="${qty.get(l.product_id) || ''}" style="width:80px;text-align:right" aria-label="Кількість: ${esc(l.name)}"></td></tr>`).join('')}</tbody></table>`
        : psEmpty(ps);
      $$('#cfList [data-q]').forEach((inp) => (inp.oninput = () => {
        let v = Math.max(0, Math.floor(Number(inp.value) || 0));
        if (inp.max && v > Number(inp.max)) { v = Number(inp.max); inp.value = v; }
        if (v) qty.set(Number(inp.dataset.q), v); else qty.delete(Number(inp.dataset.q));
        inp.closest('tr').classList.toggle('ps-on', v > 0);
        psCount(ls.length, all.length, all.filter((l) => qty.get(l.product_id) > 0).length);
        sum();
      }));
      $('#cfList .ps-reset') && ($('#cfList .ps-reset').onclick = () => { ps.q = ''; ps.sel = false; $('#cfPs .ps-q').value = ''; $('#cfPs .ps-x').hidden = true; $('#cfPs .ps-sel').classList.remove('on'); drawList(); $('#cfPs .ps-q').focus(); });
    };
    const psCount = wirePsBar($('#cfPs'), ps, () => drawList());
    const npPick = npMode ? wireNpPicker($('#cfNpBox'), o.np || {}, { base: '/api/b2b/p/np' }) : null;
    $$('input[name="cfMode"]').forEach((r) => (r.onchange = () => {
      useNp = r.value === 'np';
      $$('.np-mode .chip').forEach((c) => c.classList.toggle('on', c.contains($('input[name="cfMode"]:checked'))));
      $('#cfNpBox').hidden = !useNp;
      $('#cfOwn').hidden = useNp;
      $('#cfLabelBox').hidden = useNp;
      $('#cfLabelHint').hidden = useNp;
      $('#cfForm').client_name.required = !useNp;
      $('#cfForm').client_phone.required = !useNp;
    }));
    if ($('#cfInto')) $('#cfInto').onchange = (e) => {
      into = e.target.value;
      $('#cfOpenNote').hidden = into !== 'new';
      draw();
    };
    $$('input[name="cfSrc"]').forEach((r) => (r.onchange = () => {
      source = r.value; qty.clear();
      $$('.src-card').forEach((c) => c.classList.toggle('on', c.contains(r)));
      draw();
    }));
    // Маркування: уже збережені (при зміні замовлення) — з ✕ одразу на сайті; нові — у списку до збереження.
    const saved = [...(cur?.files || []).filter((f) => f.kind === 'label')];
    const pending = []; // { file, ttn }
    const drawFiles = () => {
      $('#cfFileList').innerHTML = [...saved.map((f) => ({ name: f.name, size: f.size, saved: f.id })), ...pending.map((x, i) => ({ name: x.file.name, size: x.file.size, idx: i, ttn: x.ttn }))]
        .map((f) => `<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap"><span class="small">📎 ${esc(f.name)} <span class="muted">${fileSize(f.size)}${f.ttn ? ` · ТТН ${esc(f.ttn)}` : ''}${f.saved ? ' · збережено' : ''}</span></span>
          <button type="button" class="btn sm danger" ${f.saved ? `data-fsaved="${f.saved}"` : `data-fpend="${f.idx}"`} aria-label="Прибрати маркування ${esc(f.name)}">✕</button></div>`).join('')
        || '<div class="small muted">Ще не додано.</div>';
      $$('[data-fpend]').forEach((b) => (b.onclick = () => { pending.splice(Number(b.dataset.fpend), 1); drawFiles(); }));
      $$('[data-fsaved]').forEach((b) => (b.onclick = async () => {
        if (!(await confirmDanger('Видалити маркування?', 'Файл буде видалено із замовлення.', 'Видалити'))) return;
        try { await api('DELETE', `/api/b2b/p/clients/${id}/files/${b.dataset.fsaved}`); saved.splice(saved.findIndex((f) => String(f.id) === b.dataset.fsaved), 1); drawFiles(); toast('Маркування видалено'); } catch (er) { toast(er.message, true); }
      }));
    };
    drawFiles();
    // Документи партнера за видами (з «Налаштувань»): збережені — з ✕ одразу, нові — до збереження замовлення.
    const docSaved = new Map(docTypes.map((t) => [t.id, (cur?.files || []).filter((f) => f.kind === 'doc' && f.doc_type === t.id)]));
    const docPend = new Map(docTypes.map((t) => [t.id, []]));
    const drawDocs = (tid) => {
      const box = $(`#cfDocList${tid}`);
      if (!box) return;
      box.innerHTML = [...docSaved.get(tid).map((f) => ({ name: f.name, size: f.size, saved: f.id })), ...docPend.get(tid).map((f, i) => ({ name: f.name, size: f.size, idx: i }))]
        .map((f) => `<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap"><span class="small">📄 ${esc(f.name)} <span class="muted">${fileSize(f.size)}${f.saved ? ' · збережено' : ''}</span></span>
          <button type="button" class="btn sm danger" ${f.saved ? `data-dsaved="${f.saved}"` : `data-dpend="${f.idx}"`} data-dt="${tid}" aria-label="Прибрати ${esc(f.name)}">✕</button></div>`).join('')
        || '<div class="small muted">Ще не додано.</div>';
      $$(`[data-dpend][data-dt="${tid}"]`, box).forEach((b) => (b.onclick = () => { docPend.get(tid).splice(Number(b.dataset.dpend), 1); drawDocs(tid); }));
      $$(`[data-dsaved][data-dt="${tid}"]`, box).forEach((b) => (b.onclick = async () => {
        if (!(await confirmDanger('Видалити документ?', 'Файл буде видалено із замовлення.', 'Видалити'))) return;
        try { await api('DELETE', `/api/b2b/p/clients/${id}/files/${b.dataset.dsaved}`); docSaved.set(tid, docSaved.get(tid).filter((f) => String(f.id) !== b.dataset.dsaved)); drawDocs(tid); } catch (er) { toast(er.message, true); }
      }));
    };
    const addDocs = (tid, files) => {
      for (const f of files) {
        if (f.size > 5 * 1024 * 1024) { toast(`Файл «${f.name}» завеликий (до 5 МБ)`, true); continue; }
        if (docPend.get(tid).some((x) => x.name === f.name && x.size === f.size)) { toast(`«${f.name}» уже додано`, true); continue; }
        docPend.get(tid).push(f);
      }
      drawDocs(tid);
    };
    for (const t of docTypes) {
      drawDocs(t.id);
      dropZone($(`#cfDocZone${t.id}`), (files) => addDocs(t.id, files));
    }
    $$('[data-doc]').forEach((inp) => (inp.onchange = () => { const f = [...inp.files]; inp.value = ''; addDocs(Number(inp.dataset.doc), f); }));
    // Новий файл: перевірка на дубль (той самий файл чи ТТН в іншому замовленні), і з маркування НП — ПІБ, телефон, ТТН.
    const addLabels = async (files) => {
      for (const file of files) {
        if (file.size > 5 * 1024 * 1024) { toast(`Файл «${file.name}» завеликий (до 5 МБ)`, true); continue; }
        if (pending.some((x) => x.file.name === file.name && x.file.size === file.size)) { toast(`«${file.name}» уже додано`, true); continue; }
        let r = {};
        try {
          const res = await fetch(`/api/b2b/p/parse-label${id ? `?except=${id}` : ''}`, { method: 'POST', headers: { 'Content-Type': file.type || 'application/octet-stream' }, body: file });
          r = await res.json();
        } catch { /* розбір не вдався — додаємо без перевірки, сервер перевірить при збереженні */ }
        if (r.dup) { toast(`«${file.name}»: ${r.dup_text}`, true); continue; }
        if (r.ttn && pending.some((x) => x.ttn === r.ttn)) { toast(`«${file.name}»: маркування з ТТН ${r.ttn} уже додано`, true); continue; }
        pending.push({ file, ttn: r.ttn || '' });
        drawFiles();
        if (r.found) fillFromLabel(r);
      }
    };
    $('#cfFiles').onchange = () => { const files = [...$('#cfFiles').files]; $('#cfFiles').value = ''; addLabels(files); };
    dropZone($('#cfDrop'), addLabels);
    // Маркування Нової пошти → ПІБ, телефон і ТТН клієнта (порожні поля заповнюються, різницю показуємо).
    const fillFromLabel = (r) => {
      {
        const fm = $('#cfForm');
        const diff = [];
        for (const [k, label] of [['client_name', 'ПІБ'], ['client_phone', 'телефон'], ['ttn', 'ТТН']]) {
          if (!r[k]) continue;
          const cur = fm[k].value.trim();
          const norm = (v) => String(v).replace(/\D/g, '').replace(/^38(?=0)/, '');
          if (!cur) fm[k].value = r[k];
          else if ((k === 'client_name' ? cur.toLowerCase() !== r[k].toLowerCase() : norm(cur) !== norm(r[k]))) diff.push(`${label}: у маркуванні «${r[k]}»`);
        }
        if (r.address && !fm.comment.value.trim()) fm.comment.value = `НП: ${r.address}`;
        toast(diff.length ? `⚠️ Дані відрізняються від маркування — ${diff.join('; ')}` : 'Дані клієнта підтягнуто з маркування', diff.length > 0);
      }
    };
    $('#cfForm').onsubmit = async (e) => {
      e.preventDefault();
      const allowed = new Set(lines().map((l) => l.product_id));
      const items = [...qty].filter(([pid, q]) => q > 0 && allowed.has(pid)).map(([product_id, q]) => ({ product_id, qty: q }));
      if (!items.length) { toast('Вкажіть кількість хоча б одного товару', true); return; }
      const body = { ...Object.fromEntries(new FormData(e.target)), urgent: e.target.urgent.checked, supply_id: source ? Number(source) : null, items, ...(source ? {} : { into }) };
      delete body.cfMode;
      if (npMode && useNp) {
        const bad = npPick.check();
        if (bad) { toast(bad, true); return; }
        body.np = npPick.get();
        Object.assign(body, { client_name: [body.np.last, body.np.first, body.np.middle].filter(Boolean).join(' '), client_phone: body.np.phone, ttn: '' });
      }
      const files = npMode && useNp ? [] : pending.map((x) => x.file);
      // Обов'язкові: маркування (крім «ТТН створює Ековент»), документи з позначкою «обов'язковий».
      const lack = [...(saved.length + pending.length || (npMode && useNp) ? [] : ['маркування']), ...docTypes.filter((t) => t.required && !docSaved.get(t.id).length && !docPend.get(t.id).length).map((t) => t.name)];
      if (lack.length) { toast(`Додайте: ${lack.join(', ')}`, true); return; }
      if (!(await confirmOrder(body, items))) return;
      $('#cfSave').disabled = true;
      let orderId = id;
      try {
        if (id) await api('PUT', `/api/b2b/p/clients/${id}`, body);
        else orderId = (await api('POST', '/api/b2b/p/clients', body)).id;
      } catch (er) { toast(er.message, true); $('#cfSave').disabled = false; return; }
      // Маркування — після збереження замовлення; якщо файл не пройшов, замовлення вже є — його можна додати на сторінці замовлення.
      let failed = 0;
      for (const f of files) { try { await uploadFile(`/api/b2b/p/clients/${orderId}/files`, f); } catch (er) { failed++; toast(`${f.name}: ${er.message}`, true); } }
      for (const [tid, list] of docPend) for (const f of list) { try { await uploadFile(`/api/b2b/p/clients/${orderId}/files?type=${tid}`, f); } catch (er) { failed++; toast(`${f.name}: ${er.message}`, true); } }
      toast(id ? 'Зміни збережено' : 'Замовлення оформлено' + (files.length && !failed ? ' разом із маркуванням' : ''));
      location.hash = `#/pclients/${orderId}`;
    };
    // Підтвердження перед збереженням: товари й кількість, звідки, клієнт, телефон, ТТН, маркування.
    const confirmOrder = (body, items) => new Promise((resolve) => {
      const byId = new Map(lines().map((l) => [l.product_id, l]));
      const rows = items.map((x) => ({ ...byId.get(x.product_id), qty: x.qty }));
      const total = rows.reduce((t, l) => t + Math.round(l.price * l.qty * 100) / 100, 0);
      const s = supplies.find((x) => String(x.id) === source);
      const labels = [...saved.map((f) => f.name), ...pending.map((x) => x.file.name)];
      const m = modal('Перевірте замовлення', `<div class="form-stack">
          <table class="list"><thead><tr><th>Товар</th><th class="r">К-сть</th><th class="r">Сума</th></tr></thead><tbody>
            ${rows.map((l) => `<tr><td>${esc(l.name)}${l.article ? `<div class="small muted">${esc(l.article)}</div>` : ''}</td><td class="r"><b>${l.qty} шт</b></td><td class="r">${money(Math.round(l.price * l.qty * 100) / 100)}</td></tr>`).join('')}
            <tr><td colspan="2"><b>Разом з ПДВ</b></td><td class="r"><b>${uah(total)}</b></td></tr></tbody></table>
          <div>${source ? `Із закупівлі <b>${esc(s?.number || '')}</b>` : into !== 'new' ? `Без закупівлі — <b>у чернетку закупівлі ${esc(intoName())}</b>` : '<span class="badge bad">Без закупівлі</span> — у відкриту закупівлю'}</div>
          <div class="card form-stack" style="gap:4px">
            <div>Отримувач: <b>${esc(body.client_name)}</b></div>
            <div>Телефон: <b>${esc(phoneFmt(body.client_phone))}</b></div>
            ${body.np ? `<div>Доставка: <b>${esc(npAddressText(body.np))}</b></div>
              <div>${body.np.cod ? `Клієнт платить при отриманні: <b>${uah(body.np.cod)}</b>` : 'Клієнт уже оплатив (без оплати при отриманні)'}</div>
              <div>ТТН: <span class="badge info">створить Ековент</span></div>`
    : `<div>ТТН: ${body.ttn ? `<b>${esc(body.ttn)}</b>` : '<span class="badge warn">не вказано</span>'}</div>
            <div>Маркування: ${labels.length ? labels.map(esc).join(', ') : '<span class="badge warn">не додано</span>'}</div>`}
            ${docTypes.map((t) => { const n = [...docSaved.get(t.id).map((f) => f.name), ...docPend.get(t.id).map((f) => f.name)]; return `<div>${esc(t.name)}: ${n.length ? n.map(esc).join(', ') : `<span class="badge ${t.required ? 'bad' : 'warn'}">не додано</span>`}</div>`; }).join('')}
            ${body.comment ? `<div class="small">Коментар: ${esc(body.comment)}</div>` : ''}
          </div>
          <div class="small muted">Перевірте товари, кількість і дані отримувача — після передачі в роботу змінити їх зможе лише менеджер.</div></div>`,
        { footer: '<button class="btn" id="coBack">← Виправити</button><button class="btn primary" id="coOk">Усе правильно — оформити</button>', wide: true });
      let done = false;
      const finish = (v) => { if (done) return; done = true; m.close(); resolve(v); };
      $('#coBack', m.el).onclick = () => finish(false);
      $('#coOk', m.el).onclick = () => finish(true);
      $$('[data-close]', m.el).forEach((b) => b.addEventListener('click', () => finish(false)));
    });
    draw();
  }


  // ---------------------------------------------------------------- команда (керівник партнера)
  // Команда — блок у «Налаштуваннях» (box) або окрема сторінка (старі посилання #/pteam ведуть у «Налаштування»).
  async function viewTeam(box = null) {
    if (!box) { location.hash = '#/psettings'; return; }
    const { users, roles, max, me } = await api('GET', '/api/b2b/p/team');
    box.innerHTML = `
      <div class="head-row" style="margin:0"><h3 style="margin:0">Команда</h3>${users.length < max ? '<button class="btn primary sm" id="uNew">+ Додати колегу</button>' : ''}</div>
      <div class="small muted">Додавайте колег, щоб кожен входив під своїм логіном. Ролі:
        <b>Керівник</b> — усе, включно з командою, налаштуваннями й відправкою закупівель; <b>Менеджер</b> — каталог, чернетки закупівель, замовлення клієнтів, юрособи; відправляти закупівлі сам — якщо ви поставите йому галочку «Може сам відправляти закупівлі» («Змінити»);
        <b>Лише перегляд</b> — бачить усе, але нічого не змінює. Ваш менеджер у Ековент бачить склад команди. До ${max} користувачів.</div>
      ${teamTable(users, { me, showAdded: false })}`;
    const form = (u) => {
      const self = u && u.id === me;
      const m = modal(u ? `Користувач ${u.login}` : 'Новий колега', teamFormHtml(u, roles, { self }),
        { footer: '<button class="btn" data-close>Скасувати</button><button class="btn primary" id="puSave">Зберегти</button>' });
      wireTeamForm($('#puF', m.el));
      $('#puSave', m.el).onclick = async () => {
        try {
          const d = teamFormData($('#puF', m.el));
          if (u) await api('PUT', `/api/b2b/p/team/${u.id}`, d); else await api('POST', '/api/b2b/p/team', d);
          m.close(); toast(u ? 'Збережено' : 'Колегу додано — передайте йому логін і пароль'); viewTeam(box);
        } catch (e) { toast(e.message, true); }
      };
    };
    $('#uNew', box) && ($('#uNew', box).onclick = () => form(null));
    $$('[data-ue]', box).forEach((b) => (b.onclick = () => form(users.find((x) => String(x.id) === b.dataset.ue))));
  }

  // ---------------------------------------------------------------- інструкція
  function viewPartnerHelp() {
    main.innerHTML = `
      <h2>Інструкція для партнера</h2>
      <div class="card form-stack help-text" style="max-width:820px">
        <h3>1. Каталог</h3>
        <p>У «Каталозі» — товари брендів, відкритих вам менеджером: <b>РРЦ</b> (рекомендована роздрібна ціна) і <b>ваша ціна</b> партнера. Ціни з ПДВ.
          Фільтр — за брендом і категорією, пошук — за назвою або артикулом. Сортування «Часто замовляю» показує першими товари, які ви замовляєте найчастіше (⭐).
          Кнопка <b>«⬇ Excel — мої ціни»</b> вгорі каталогу вивантажує книгу з вашими цінами: аркуш на кожен бренд (або на кожну категорію), з РРЦ, вашою ціною і знижкою у %.</p>

        <h3>2. Юрособи</h3>
        <p>У «Мої юрособи» додайте ФОП або ТОВ, на які виставляти рахунки: повна назва, ЄДРПОУ (8 цифр) або ІПН ФОП (10 цифр), адреса, IBAN.
          Одну юрособу можна зробити <b>«за замовчуванням»</b> — вона підставлятиметься в нові закупівлі.</p>

        <h3>3. Закупівля</h3>
        <p>«Закупівлі» → «+ Нова закупівля»: вкажіть кількість товарів, юрособу і спосіб отримання — <b>Нова пошта</b> (відправляємо вашим клієнтам за замовленнями)
          або <b>самовивіз</b> усієї закупівлі.</p>
        <p><b>Чернетки.</b> Менеджер вашої команди зберігає закупівлю в чернетку (кілька людей можуть додавати товари в одну), а відправляє її нам керівник
          кнопкою «Відправити закупівлю». Керівник може й одразу «Оформити закупівлю». Менеджеру, якому керівник поставив галочку «Може сам відправляти закупівлі», — так само.</p>
        <p><b>Статуси:</b> Чернетка → Очікує рахунок → Очікує оплату (рахунок готовий — файл у закупівлі) → Частково оплачено → Оплачено → Завершено.
          Позначка <b>«Закрито»</b> — усі товари закупівлі вже розписані на замовлення клієнтів. Доки рахунку немає, закупівлю можна змінити або скасувати.
          Файли рахунку й накладної зберігаються постійно; акт звірки й архів документів за період — у розділі «Акти звірки».</p>
        <p><b>Ліміт неоплачених закупівель</b> (типово 100 000 грн, задає менеджер): нову закупівлю не оформити, якщо разом із неоплаченими сума його перевищить.</p>

        <h3>4. Оплата і відстрочка</h3>
        <p>Оплачуйте рахунок з рахунку тієї юрособи, на яку його виставлено, — оплата зарахується автоматично. Якщо оплачено частково, у закупівлі видно, скільки ще потрібно доплатити.</p>
        <p>Якщо менеджер відкрив вам <b>відстрочку оплати</b>, у новій закупівлі з'явиться вибір «Передоплата / Відстрочка N днів». Строк оплати — дата рахунку + N днів;
          за день до строку і при простроченні приходить нагадування в Telegram. Поки є прострочена оплата або вичерпано ліміт відстрочки, нові закупівлі з відстрочкою недоступні.
          Скільки ви маєте оплатити і що прострочено — угорі сторінки «Закупівлі».</p>

        <h3>5. Замовлення клієнтів</h3>
        <p>«Замовлення клієнтів» → «+ Замовлення клієнта» (або кнопка в самій закупівлі): оберіть закупівлю, з якої відправляємо товар, і кількість (не більше залишку),
          ПІБ і телефон клієнта, ТТН.</p>
        <p><b>Маркування (етикетка ТТН) обов'язкове</b> — додайте його в формі: перетягніть файл у поле або оберіть кнопкою (PDF Нової пошти або фото).
          З PDF Нової пошти ПІБ, телефон клієнта і ТТН підставляються в порожні поля самі. Одне маркування не можна використати двічі.
          Якщо керівник налаштував додаткові документи (чек, гарантійний талон тощо — «Налаштування»), для кожного буде окреме поле; обов'язкові — позначені *.</p>
        <p><b>Без закупівлі.</b> Можна оформити замовлення з товарів каталогу без закупівлі — воно потрапляє у <b>відкриту закупівлю</b> (червоний банер угорі,
          ліміт типово 20 000 грн). Коли зберете потрібне, натисніть «Сформувати рахунок на закупівлю» — ми виставимо рахунок, а нові замовлення почнуть нову відкриту закупівлю.</p>
        <p>Замовлення без закупівлі оформлює лише <b>керівник</b> команди; менеджер оформлює замовлення клієнтів тільки з закупівель.</p>
        <p><b>Є чернетка закупівлі?</b> Тоді замовлення без закупівлі за замовчуванням додається в неї (у найновішу; можна обрати іншу або «Нова закупівля») —
          рахунок на ці товари прийде разом із чернеткою, коли її відправлять. Скасоване замовлення прибирає свої товари з чернетки; видалена чернетка повертає
          свої замовлення у відкриту закупівлю.</p>
        <p>Стан оплати замовлення — за закупівлею: «В процесі оплати», «Частково оплачено» або «Оплачено». Менеджер перевіряє замовлення і передає його в роботу (у нашу CRM) —
          статус стає «Передано в CRM», видно номер і статус у CRM. Перед оформленням ви ще раз побачите товари й дані отримувача. Доки замовлення «Нове», його можна змінити або скасувати.</p>

        <h3>6. Аналітика</h3>
        <p>У «Аналітиці» — ваші продажі за період: кількість і сума замовлень, ваш заробіток, закупівлі, топ товарів, категорії, бренди, дні тижня і статуси в CRM.</p>

        <h3>7. Налаштування і команда</h3>
        <p>У «Налаштуваннях» керівник додає колег із власним логіном і паролем (блок «Команда») і обирає роль: <b>Керівник</b> (усе, включно з командою і відправленням закупівель),
          <b>Менеджер</b> (каталог, закупівлі в чернетку, замовлення клієнтів, юрособи; з галочкою «Може сам відправляти закупівлі» — ще й відправляє їх) або <b>Лише перегляд</b>. Вимкнений користувач більше не зможе увійти.
          Там же — документи до замовлень клієнтів (до 5): «Обов'язковий» і «Друкувати» (ми вкладемо його в посилку).</p>

        <h3>8. Telegram</h3>
        <p>Натисніть «Telegram» угорі сторінки, потім «Підключити Telegram» і «Start» у боті. Особисто приходять: рахунок, оплата, нагадування про строк оплати,
          передача замовлення в роботу. Зміни цін і оголошення приходять у групу команди, а якщо її немає — особисто.</p>
        <p>У <b>групу</b> вашої команди з ботом (якщо менеджер її прив'язав) приходять: нова закупівля, файли рахунку й накладної, зміни цін, оголошення та підсумок
          «усі замовлення закупівлі взято в роботу складом» — з номерами в CRM, клієнтами й товарами.</p>

        <h3>9. Пауза</h3>
        <p>Якщо вгорі червоний банер «⏸ Нові закупівлі й замовлення тимчасово призупинено» — кабінет, закупівлі й документи доступні, але нові закупівлі й замовлення
          оформити не вийде. Зверніться до менеджера.</p>

        <h3>10. Пароль і безпека</h3>
        <p>Змінити пароль — кнопка «Пароль» угорі. Не передавайте логін іншим: для кожного співробітника керівник створює окремий вхід у «Налаштуваннях».</p>

        <h3>Питання</h3>
        <p>Звертайтеся до вашого менеджера в ТОВ «Ековент Дистриб’юшн».</p>
      </div>`;
  }

  // ---------------------------------------------------------------- налаштування партнера: види документів
  async function viewSettings() {
    let types = await api('GET', '/api/b2b/p/doc-types');
    const head = ctx.can ? ctx.can('b2b.team') : true;
    main.innerHTML = `<div class="head-row"><h2>Налаштування</h2></div>
      ${head ? '<div class="card form-stack" id="setTeam" style="max-width:980px;margin-bottom:14px"><span class="spinner"></span></div>' : ''}
      <div id="setDocs"></div>
      ${head ? '<div class="card form-stack" id="setApi" style="max-width:980px;margin-top:14px"><span class="spinner"></span></div>' : ''}`;
    if (head) apiKeysCard($('#setApi'), '/api/b2b/p/api-keys').catch((e) => { $('#setApi').innerHTML = `<div class="alert bad">${esc(e.message)}</div>`; });
    if (head) viewTeam($('#setTeam')).catch((e) => { $('#setTeam').innerHTML = `<div class="alert bad">${esc(e.message)}</div>`; });
    const draw = () => {
      $('#setDocs').innerHTML = `
        <div class="card form-stack" style="max-width:980px">
          <h3>Документи до замовлень клієнтів</h3>
          <div class="small muted">Маркування (етикетка ТТН) потрібне завжди. Тут — ваші документи для клієнта: чек, накладна, гарантійний талон тощо (до 5).
            У замовленні для кожного буде окреме поле. <b>Обов’язковий</b> — без нього замовлення не оформити й не передати в роботу.
            <b>Друкувати</b> — ми отримуємо його разом із маркуванням і вкладаємо в посилку.</div>
          <table class="list"><thead><tr><th>Назва документа</th><th class="r">Обов’язковий</th><th class="r">Друкувати</th>${head ? '<th></th>' : ''}</tr></thead><tbody>
            ${types.map((t, i) => `<tr>
              <td>${head ? `<input data-tn="${i}" value="${esc(t.name)}" maxlength="60" aria-label="Назва документа" placeholder="Напр. Чек для клієнта" style="width:100%">` : esc(t.name)}</td>
              <td class="r"><input type="checkbox" data-tr="${i}" ${t.required ? 'checked' : ''} ${head ? '' : 'disabled'} aria-label="Обов’язковий"></td>
              <td class="r"><input type="checkbox" data-tp="${i}" ${t.print ? 'checked' : ''} ${head ? '' : 'disabled'} aria-label="Друкувати"></td>
              ${head ? `<td class="r"><button class="btn sm danger" data-tdel="${i}" aria-label="Прибрати">✕</button></td>` : ''}</tr>`).join('')
              || `<tr><td colspan="4" class="small muted">Ще немає — лише маркування.</td></tr>`}
          </tbody></table>
          ${head ? `<div class="btn-row">${types.length < 5 ? '<button class="btn" id="tAdd">+ Додати документ</button>' : ''}<button class="btn primary" id="tSave">Зберегти</button></div>`
            : '<div class="small muted">Змінює керівник вашої команди.</div>'}
        </div>`;
      if (!head) return;
      const sync = () => {
        types = types.map((t, i) => ({ ...t, name: $(`[data-tn="${i}"]`)?.value ?? t.name, required: $(`[data-tr="${i}"]`)?.checked ?? t.required, print: $(`[data-tp="${i}"]`)?.checked ?? t.print }));
      };
      $('#tAdd') && ($('#tAdd').onclick = () => { sync(); types.push({ id: 0, name: '', required: false, print: true }); draw(); $(`[data-tn="${types.length - 1}"]`)?.focus(); });
      $$('[data-tdel]').forEach((b) => (b.onclick = () => { sync(); types.splice(Number(b.dataset.tdel), 1); draw(); }));
      $('#tSave').onclick = async () => {
        sync();
        try { types = (await api('PUT', '/api/b2b/p/doc-types', { types: types.filter((t) => t.name.trim()) })).types; toast('Збережено'); draw(); } catch (e) { toast(e.message, true); }
      };
    };
    draw();
  }

  // Кошик: що видалив наш менеджер (або ваша команда — чернетки). Партнер нічого звідси не видаляє і не відновлює.
  async function viewTrash() {
    const rows = await api('GET', '/api/b2b/p/trash');
    const KIND = { supply: 'Закупівля', client: 'Замовлення клієнта', item: 'Товар прибрано з закупівлі' };
    main.innerHTML = `<div class="head-row"><h2>Кошик</h2></div>
      <div class="alert info help" style="margin-bottom:12px">Тут видно, що й коли видалив наш менеджер (а також чернетки, які видалила ваша команда). Якщо щось видалено помилково — напишіть менеджеру, він може відновити.</div>
      ${rows.length ? `<table class="list"><thead><tr><th>Коли</th><th>Що</th><th class="r">Сума</th><th>Хто видалив</th></tr></thead><tbody>
        ${rows.map((r) => `<tr><td class="small nowrap">${esc(fmtDateTime(r.deleted_at))}</td><td><span class="small muted">${KIND[r.kind] || r.kind}</span><div>${esc(r.title)}</div>
          ${r.restored_at ? `<div class="small"><span class="badge ok">відновлено</span> ${esc(fmtDateTime(r.restored_at))}</div>` : ''}</td>
          <td class="r nowrap">${uah(r.total)}</td><td class="small">${esc(r.deleted_by)}</td></tr>`).join('')}</tbody></table>`
        : '<div class="card empty"><div class="big">Кошик порожній</div>Нічого не видалено.</div>'}`;
  }

  return { viewCouriers, viewPartnerCatalog, viewPartnerHelp, viewEntities, viewOrders, viewClients, viewTeam, viewSettings, viewTrash };
}
