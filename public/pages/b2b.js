// B2B (власник і адміністратори): партнери, їхні користувачі, бренди й маржа, каталог з цінами з LP-CRM,
// закупівлі (рахунок, накладна, файли), замовлення клієнтів партнерів (передача в LP-CRM).
import { esc, money } from '../invoice.js';
import { $, $$, main, api, toast, modal, confirmDanger, fmtDateTime, telLink } from '../core/ui.js';
import { downloadXlsx } from '../core/xlsx.js';
import { catalogPriceModal, partnerPriceModal } from './b2b-price.js';
import { npTtnModal } from './b2b-npttn.js';
import { npAddressText } from './np-picker.js';
import { marginRulesBlock } from './b2b-margins.js';
import { viewAdminSupplyForm } from './b2b-supply.js';
import { viewSiteStock, sitePairModal } from './b2b-site.js';
import { siteBadge, siteLine, siteLink, siteOutNames, uah, statusBadge, fmtDay, fileSize, itemsTable, uploadFile, payBadge, supplyMark, crmCell, phoneFmt, historyCard, teamTable, teamFormHtml, teamFormData, wireTeamForm, filterBar, wireFilterBar, filterQs, selCell, selHead, wireBulk, bulkBar, trackBtn, wireTracking, askNote, PAID_NOTE_HINT, pickupCard, wirePickupCard , crmBadge, crmStatusSelect, FEED_KIND, feedsList, wireFeedsList, apiKeysCard, urgentBadge, urgentRow, askCancel, cancelNote, deliveryReqText, deliveryReqMoney, returnCard } from './b2b-shared.js';

const pct = (v) => `${String(Number(v) || 0).replace('.', ',')}%`;

export function createB2bPages(ctx = {}) {
  // Додавати, змінювати й видаляти людей (користувачів партнерів) і партнерів — лише з правом «people».
  const people = () => !ctx.can || ctx.can('people');
  // B2B «лише перегляд» (доступ менеджера в «Користувачах»): без полів для змін.
  const ro = () => Boolean(ctx.can && !ctx.can('b2b.admin'));
  // ---------------------------------------------------------------- партнери
  // Список партнерів: фільтри, пошук, галочки і групові дії (зміни цін, оголошення, пауза, ліміти, маржа, Excel, видалення).
  const pFilter = { st: '', q: '', id: '' };
  const P_ST = { '': 'Усі', mine: 'Мої', active: 'Активні', paused: 'На паузі', debt: 'З боргом', overdue: 'Прострочено', postpay: 'З відстрочкою', sleep: 'Без замовлень 30+ дн.', off: 'Вимкнені' };
  // Скільки днів тому партнер востаннє замовляв (закупівля чи замовлення клієнта); null — ще не замовляв.
  const sinceOrder = (p) => (p.last_order_at ? Math.floor((Date.now() - Date.parse(p.last_order_at)) / 86400000) : null);
  const pMatch = (p) => {
    const st = pFilter.st;
    if (st === 'mine' && p.manager_id !== ctx.boot?.user?.id) return false;
    if (st === 'sleep' && !(p.active && (sinceOrder(p) == null || sinceOrder(p) >= 30))) return false;
    if (st === 'active' && !(p.active && !p.paused)) return false;
    if (st === 'paused' && !p.paused) return false;
    if (st === 'debt' && !p.debt) return false;
    if (st === 'overdue' && !p.debt_overdue) return false;
    if (st === 'postpay' && !p.postpay_days) return false;
    if (st === 'off' && p.active) return false;
    if (pFilter.id && String(p.id) !== String(pFilter.id)) return false;
    const q = pFilter.q.trim().toLowerCase();
    return !q || [p.name, p.phone, p.email, p.note].some((x) => String(x || '').toLowerCase().includes(q));
  };
  const pState = (p) => (!p.active ? '<span class="badge bad">вимкнений</span>' : p.paused ? `<span class="badge warn" title="${esc(p.pause_note || '')}">⏸ пауза</span>` : '<span class="badge ok">активний</span>');
  const limTxt = (p) => [p.open_limit != null ? `відкр. ${money(p.open_limit)}` : '', p.unpaid_limit != null ? `неопл. ${money(p.unpaid_limit)}` : '',
    p.price_grace_hours != null ? `відстрочка цін ${p.price_grace_hours} год` : ''].filter(Boolean).join(' · ');

  async function viewPartners(id) {
    if (id) return viewPartner(id);
    const [all, aging] = await Promise.all([api('GET', '/api/b2b/partners'), api('GET', '/api/b2b/debt-aging').catch(() => null)]);
    const rows = all.filter(pMatch);
    const cnt = (k) => { const f = pFilter.st; pFilter.st = k; const n = all.filter(pMatch).length; pFilter.st = f; return n; };
    main.innerHTML = `
      <div class="head-row"><h2>B2B партнери</h2><div class="btn-row"><button class="btn" id="pAuto">Автопауза…</button><button class="btn" id="pMd">Маржа за замовчуванням…</button><button class="btn" id="pGrace">Відстрочка цін…</button><button class="btn" id="pAnn">📢 Оголошення партнерам</button><button class="btn primary" id="pNew">+ Новий партнер</button></div></div>
      <div class="alert info help" style="margin-bottom:14px">Партнер бачить лише свій кабінет: каталог увімкнених йому брендів з РРЦ і своєю ціною (РРЦ − маржа).
        За замовчуванням партнер не бачить жодного бренду — увімкніть бренди й задайте маржу в картці партнера. Позначте кількох партнерів галочками — з'являться групові дії.</div>
      ${aging?.total ? `<div class="aging" aria-label="Борг партнерів за віком прострочки">${aging.buckets.map((b) => `<div class="aging-b ${b.key}"><span class="small muted">${esc(b.label)}</span><b>${money(b.sum)} грн</b><span class="small muted">${b.count} закуп.</span></div>`).join('')}</div>` : ''}
      ${all.length ? `<div class="btn-row" style="margin-bottom:8px;flex-wrap:wrap">${Object.entries(P_ST).map(([k, v]) => {
        const n = cnt(k);
        return k && !n ? '' : `<button class="chip ${pFilter.st === k ? 'on' : ''}" data-pst="${k}">${esc(v)} <span class="muted">${n}</span></button>`;
      }).join('')}</div>
      <div class="btn-row" style="margin-bottom:10px;flex-wrap:wrap">
        <select id="pSel" aria-label="Партнер" style="max-width:260px"><option value="">Усі партнери</option>${[...all].sort((a, b) => a.name.localeCompare(b.name, 'uk')).map((p) => `<option value="${p.id}" ${String(pFilter.id) === String(p.id) ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>
        <input id="pQ" placeholder="Пошук: назва, телефон, email, примітка" value="${esc(pFilter.q)}" style="max-width:340px">
        ${pFilter.id ? `<a class="btn sm" href="#/b2bpartners/${esc(pFilter.id)}">Відкрити картку</a>` : ''}</div>
      <div id="pBulk" class="btn-row card" hidden style="position:sticky;top:8px;z-index:5;margin-bottom:10px;padding:8px 12px;flex-wrap:wrap;align-items:center"></div>` : ''}
      ${rows.length ? `<table class="list"><thead><tr><th style="width:34px"><input type="checkbox" id="pSelAll" aria-label="Обрати всіх"></th><th>Партнер</th><th class="hide-m">Контакти</th><th class="r">Борг</th><th class="r hide-m">Користувачі</th><th class="r hide-m">Бренди</th><th>Стан</th><th class="r">Excel прайс</th></tr></thead><tbody>
        ${rows.map((p) => `<tr class="click ${p.ttn_by_us ? 'row-bad' : ''}" data-p="${p.id}">
          <td data-nosel style="width:34px"><input type="checkbox" data-psel="${p.id}" aria-label="Обрати"></td>
          <td><b>${esc(p.name)}</b>${p.ttn_by_us ? ' <span class="badge bad" title="Партнер оформлює замовлення без ТТН — ТТН створюємо ми з нашого кабінету НП">ТТН створює Ековент</span>' : ''}${limTxt(p) ? `<div class="small muted">ліміти: ${limTxt(p)}</div>` : ''}<div class="small muted">${sinceOrder(p) == null ? 'ще не замовляв' : sinceOrder(p) === 0 ? 'замовляв сьогодні' : `останнє замовлення ${sinceOrder(p)} дн. тому`}</div></td>
          <td class="small hide-m">${esc([p.phone, p.email].filter(Boolean).join(' · ') || '—')}</td>
          <td class="r nowrap">${p.debt ? `<b>${money(p.debt)} грн</b><div class="small muted">${[p.debt_cnt ? `за рахунками: ${p.debt_cnt}` : '', p.debt_shipped ? `без рахунку: ${money(p.debt_shipped)}` : '', p.postpay_days ? `відстрочка ${p.postpay_days} дн.` : ''].filter(Boolean).join(' · ')}</div>` : `<span class="muted">—</span>${p.postpay_days ? `<div class="small muted">відстрочка ${p.postpay_days} дн.</div>` : ''}`}
            ${p.debt_overdue ? `<div><span class="badge bad">прострочено ${money(p.debt_overdue)}</span></div>` : ''}</td>
          <td class="r hide-m">${p.users}${p.users_by_partner ? `<div class="small muted">з них додав партнер: ${p.users_by_partner}</div>` : ''}</td><td class="r hide-m">${p.brands}</td>
          <td>${pState(p)}</td>
          <td class="r" data-nosel>${p.brands ? `<button type="button" class="btn sm" data-xp="${p.id}" title="Прайс партнера: його бренди й ціни, аркуш на бренд">⬇ Excel</button>` : '<span class="small muted" title="Брендів не відкрито">—</span>'}</td>
        </tr>`).join('')}
        <tr class="bk-total"><td></td><td><b>Усього борг</b></td><td class="hide-m"></td><td class="r nowrap"><b>${money(rows.reduce((t, p) => t + (p.debt || 0), 0))} грн</b>
          ${rows.some((p) => p.debt_overdue) ? `<div><span class="badge bad">прострочено ${money(rows.reduce((t, p) => t + (p.debt_overdue || 0), 0))}</span></div>` : ''}</td><td class="hide-m"></td><td class="hide-m"></td><td></td><td></td></tr></tbody></table>`
        : all.length ? '<div class="card empty"><div class="big">Нікого не знайдено</div>Змініть фільтр або пошук.</div>'
        : '<div class="card empty"><div class="big">Партнерів ще немає</div>Створіть першого партнера, додайте йому користувача і ввімкніть бренди.</div>'}`;
    $$('[data-p]').forEach((tr) => (tr.onclick = () => { location.hash = `#/b2bpartners/${tr.dataset.p}`; }));
    $$('[data-nosel]').forEach((td) => (td.onclick = (e) => e.stopPropagation()));
    $$('[data-xp]').forEach((b) => (b.onclick = (e) => { e.stopPropagation(); partnerPriceModal(b.dataset.xp); }));
    $('#pNew').onclick = () => partnerForm(null);
    $('#pAnn').onclick = () => announce();
    $('#pAuto').onclick = async () => {
      const { days } = await api('GET', '/api/b2b/autopause');
      const m = modal('Автопауза при простроченні', `<form id="apF" class="form-stack">
          <p style="margin:0">Якщо оплату закупівлі прострочено довше, ніж вказано, партнер автоматично стає на паузу: кабінет працює, але нові закупівлі й замовлення не приймаються.
            Після оплати пауза знімається сама. Знята вручну автопауза не ставиться знову 7 днів.</p>
          <label class="f">Днів прострочки (0 — вимкнено)<input id="apDays" type="number" min="0" max="365" value="${days}"></label>
        </form>`, { footer: '<button class="btn" data-close>Скасувати</button><button class="btn primary" id="apSave">Зберегти</button>' });
      $('#apSave', m.el).onclick = async () => {
        try { const r = await api('PUT', '/api/b2b/autopause', { days: $('#apDays', m.el).value }); m.close(); toast(r.days ? `Автопауза: понад ${r.days} дн. прострочки` : 'Автопаузу вимкнено'); } catch (e) { toast(e.message, true); }
      };
    };
    // Маржа за замовчуванням — підставляється, коли вмикаєте бренд партнеру (у картці партнера).
    $('#pMd').onclick = async () => {
      const g = await api('GET', '/api/b2b/margin-defaults');
      const v = (x) => (x == null ? '' : String(x).replace('.', ','));
      const m = modal('Маржа за замовчуванням', `<form id="mdF" class="form-stack">
          <p style="margin:0">Коли в картці партнера вмикаєте бренд, ці відсотки підставляються самі — їх можна змінити перед збереженням. На вже ввімкнені бренди не впливає.</p>
          <div class="grid2"><label class="f">Відправка клієнтам, %<input id="mdM" inputmode="decimal" value="${v(g.margin)}" placeholder="без підказки"></label>
            <label class="f">Закупівля на склад партнера, %<input id="mdW" inputmode="decimal" value="${v(g.margin_wh)}" placeholder="як клієнтам"></label></div>
        </form>`, { footer: '<button class="btn" data-close>Скасувати</button><button class="btn primary" id="mdSave">Зберегти</button>' });
      $('#mdSave', m.el).onclick = async () => {
        try { await api('PUT', '/api/b2b/margin-defaults', { margin: $('#mdM', m.el).value.replace(',', '.'), margin_wh: $('#mdW', m.el).value.replace(',', '.') }); m.close(); toast('Маржу за замовчуванням збережено'); } catch (e) { toast(e.message, true); }
      };
    };
    // Відстрочка підвищення цін: загальна (для партнерів без власної) і список партнерів зі своєю.
    $('#pGrace').onclick = async () => {
      const g = await api('GET', '/api/b2b/price-grace');
      const m = modal('Відстрочка підвищення цін', `<form id="grF" class="form-stack">
          <p style="margin:0">Коли ціна товару в LP-CRM зростає, партнер ще стільки годин може замовляти за старою ціною (закупівлі, чернетки й замовлення клієнтів без закупівлі).
            Зниження ціни діє одразу. У картці партнера можна задати власну відстрочку — вона важливіша за загальну.</p>
          <label class="f">Загальна відстрочка, годин (0 — без відстрочки)<input id="grH" type="number" min="0" max="720" value="${g.hours}"></label>
          ${g.partners.length ? `<div class="small muted">Власна відстрочка: ${g.partners.map((x) => `${esc(x.name)} — ${x.price_grace_hours} год`).join('; ')}</div>` : ''}
        </form>`, { footer: '<button class="btn" data-close>Скасувати</button><button class="btn primary" id="grSave">Зберегти</button>' });
      $('#grSave', m.el).onclick = async () => {
        try { const r = await api('PUT', '/api/b2b/price-grace', { hours: Number($('#grH', m.el).value) }); m.close(); toast(r.hours ? `Відстрочка підвищення цін: ${r.hours} год` : 'Відстрочку вимкнено'); } catch (e) { toast(e.message, true); }
      };
    };
    $$('[data-pst]').forEach((b) => (b.onclick = () => { pFilter.st = b.dataset.pst; viewPartners(); }));
    if ($('#pSel')) $('#pSel').onchange = (e) => { pFilter.id = e.target.value; viewPartners(); };
    let qt;
    $('#pQ') && ($('#pQ').oninput = (e) => { clearTimeout(qt); qt = setTimeout(async () => { pFilter.q = e.target.value; await viewPartners(); const el = $('#pQ'); el.focus(); el.setSelectionRange(el.value.length, el.value.length); }, 300); });
    wirePartnerBulk(rows);
  }

  function wirePartnerBulk(rows) {
    const bar = $('#pBulk');
    if (!bar) return;
    const sel = () => $$('[data-psel]').filter((x) => x.checked).map((x) => Number(x.dataset.psel));
    const chosen = () => rows.filter((r) => sel().includes(r.id));
    const actions = [
      ['prices', '💲 Зміни цін'], ['ann', '📢 Оголошення'], ['margin', '％ Маржа'], ['limits', 'Ліміти й відстрочка'],
      ['pause', '⏸ Пауза'], ['resume', '▶ Зняти паузу'], ['xlsx', '⬇ Excel'], ...(people() ? [['del', 'Видалити']] : []),
    ];
    const draw = () => {
      const ids = sel();
      bar.hidden = !ids.length;
      bar.innerHTML = ids.length ? `<b>Обрано: ${ids.length}</b>${actions.map(([k, l]) => `<button class="btn sm ${k === 'del' ? 'danger' : ''}" data-pb="${k}">${esc(l)}</button>`).join('')}<button class="btn sm" data-pb="_clear">Зняти вибір</button>` : '';
      $$('[data-pb]', bar).forEach((b) => (b.onclick = () => run(b.dataset.pb)));
      const allBox = $('#pSelAll');
      if (allBox) allBox.checked = ids.length && ids.length === $$('[data-psel]').filter((x) => x.offsetParent).length;
    };
    $$('[data-psel]').forEach((cb) => (cb.onchange = draw));
    $('#pSelAll') && ($('#pSelAll').onchange = (e) => { $$('[data-psel]').filter((x) => x.offsetParent).forEach((x) => { x.checked = e.target.checked; }); draw(); });
    const bulk = async (body, label) => {
      const { results } = await api('POST', '/api/b2b/partners/bulk', { ids: sel(), ...body });
      const bad = results.filter((r) => !r.ok);
      const changed = results.filter((r) => r.ok && r.changed).length;
      toast(`${label}: змінено ${changed} з ${results.length}${bad.length ? ` · помилки: ${bad.length}` : ''}`, bad.length > 0);
      if (bad.length) modal('Не вдалося для частини партнерів', `<div class="form-stack small">${bad.map((r) => `<div><b>${esc(r.name)}</b>: ${esc(r.error)}</div>`).join('')}</div>`, { footer: '<button class="btn primary" data-close>Зрозуміло</button>' });
      viewPartners();
    };
    async function run(k) {
      const ids = sel();
      if (k === '_clear') { $$('[data-psel]').forEach((x) => { x.checked = false; }); draw(); return; }
      if (k === 'prices') return sendPrices(ids);
      if (k === 'ann') return announce(ids);
      if (k === 'xlsx') return partnersXlsx(chosen());
      if (k === 'resume') return bulk({ action: 'resume' }, 'Паузу знято');
      if (k === 'pause') return pauseForm(ids.length, (note) => bulk({ action: 'pause', note }, 'Пауза'));
      if (k === 'limits') return bulkLimitsForm(ids.length, (body) => bulk({ action: 'limits', ...body }, 'Ліміти'));
      if (k === 'margin') return bulkMarginForm(ids.length, (body) => bulk({ action: 'margin', ...body }, 'Маржа'));
      if (k === 'del') {
        const list = chosen();
        if (!(await confirmDanger(`Видалити партнерів: ${list.length}?`, `${esc(list.map((r) => r.name).join(', '))}. Їхні користувачі втратять доступ, бренди й маржа видаляться; замовлення лишаться в архіві.`, `Видалити ${list.length}`))) return;
        const fails = [];
        for (const r of list) { try { await api('DELETE', `/api/b2b/partners/${r.id}`); } catch (e) { fails.push(`${r.name}: ${e.message}`); } }
        toast(`Видалено: ${list.length - fails.length} з ${list.length}`, fails.length > 0);
        viewPartners();
      }
    }
    draw();
  }

  function pauseForm(n, done, note = '') {
    const m = modal(n === 1 ? 'Поставити партнера на паузу' : `Пауза для партнерів: ${n}`, `<div class="form-stack">
        <div class="small muted">На паузі партнер бачить кабінет, свої закупівлі й замовлення, може завантажувати документи, але не може створювати нові закупівлі й замовлення клієнтів і відправляти чернетки.</div>
        <label class="f"><span>Причина (бачить партнер, необов'язково)</span><input id="pzNote" maxlength="300" value="${esc(note)}" placeholder="Напр.: до оплати прострочених рахунків"></label></div>`,
    { footer: '<button class="btn" data-close>Скасувати</button><button class="btn primary" id="pzOk">Поставити на паузу</button>' });
    $('#pzOk', m.el).onclick = async () => { m.close(); await done($('#pzNote', m.el).value.trim()); };
  }

  // Ліміти групою: порожнє поле — не змінювати; «типовий» — скинути до типового.
  function bulkLimitsForm(n, done) {
    const fld = (k, label, hint) => `<div class="f"><span>${label}</span><div class="btn-row" style="flex-wrap:nowrap">
        <select data-lm="${k}" style="max-width:170px"><option value="keep">не змінювати</option><option value="set">задати</option><option value="default">${k === 'postpay_limit' ? 'без ліміту' : k === 'postpay_days' ? 'вимкнути' : 'типовий'}</option></select>
        <input data-lv="${k}" inputmode="decimal" placeholder="${hint}" disabled></div></div>`;
    const m = modal(`Ліміти й відстрочка — партнерів: ${n}`, `<div class="form-stack">
        ${fld('open_limit', 'Ліміт відкритої закупівлі, грн', 'типово 20 000')}
        ${fld('unpaid_limit', 'Ліміт неоплачених закупівель, грн', 'типово 100 000')}
        ${fld('postpay_days', 'Відстрочка оплати, днів', '0–180')}
        ${fld('postpay_limit', 'Ліміт відстрочки, грн', 'напр. 50 000')}
        ${fld('price_grace_hours', 'Відстрочка підвищення цін, годин («типовий» — загальна)', 'напр. 24')}
        <div class="small muted">Змінюються лише поля з «задати» / «${'типовий'}». Кожна зміна записується в історію партнера.</div></div>`,
    { footer: '<button class="btn" data-close>Скасувати</button><button class="btn primary" id="lmOk">Застосувати</button>' });
    $$('[data-lm]', m.el).forEach((s) => (s.onchange = () => { const i = $(`[data-lv="${s.dataset.lm}"]`, m.el); i.disabled = s.value !== 'set'; if (!i.disabled) i.focus(); }));
    $('#lmOk', m.el).onclick = async () => {
      const body = {};
      for (const s of $$('[data-lm]', m.el)) {
        const k = s.dataset.lm;
        if (s.value === 'keep') continue;
        const v = $(`[data-lv="${k}"]`, m.el).value.trim();
        if (s.value === 'set' && !v) { toast('Вкажіть значення або оберіть «не змінювати»', true); return; }
        body[k] = s.value === 'default' ? (k === 'postpay_days' ? 0 : '') : v;
      }
      if (!Object.keys(body).length) { toast('Нічого не обрано', true); return; }
      m.close();
      await done(body);
    };
  }

  // Маржа групою: бренд (усі увімкнені або конкретний) і дія — задати %, додати/відняти п.п., вимкнути бренд.
  async function bulkMarginForm(n, done) {
    const brands = await api('GET', '/api/b2b/brands');
    const m = modal(`Маржа — партнерів: ${n}`, `<div class="form-stack">
        <label class="f"><span>Бренд</span><select id="mgBrand"><option value="all">Усі бренди, увімкнені партнеру</option>${brands.map((b) => `<option value="${b.id}">${esc(b.name)}</option>`).join('')}</select></label>
        <div class="f"><span>Дія</span>
          <label class="check"><input type="radio" name="mgMode" value="set" checked> Задати маржу, %</label>
          <label class="check"><input type="radio" name="mgMode" value="add"> Змінити на ± п.п. (напр. 2 або -1,5)</label>
          <label class="check"><input type="radio" name="mgMode" value="disable"> Вимкнути бренд</label></div>
        <label class="f" id="mgValWrap"><span>Значення</span><input id="mgVal" inputmode="decimal" placeholder="напр. 20"></label>
        <label class="check" id="mgEnWrap" hidden><input type="checkbox" id="mgEnable"> Увімкнути бренд тим, у кого він вимкнений</label>
        <div class="small muted">Партнер отримає нові ціни, коли ви натиснете «Зміни цін» (усі зміни потрапляють у розсилку змін цін).</div></div>`,
    { footer: '<button class="btn" data-close>Скасувати</button><button class="btn primary" id="mgOk">Застосувати</button>' });
    const sync = () => {
      const mode = $('input[name="mgMode"]:checked', m.el).value;
      const brand = $('#mgBrand', m.el).value;
      $('#mgValWrap', m.el).hidden = mode === 'disable';
      $('#mgEnWrap', m.el).hidden = !(mode === 'set' && brand !== 'all');
      const dis = $('input[name="mgMode"][value="disable"]', m.el);
      dis.disabled = brand === 'all';
      if (dis.disabled && dis.checked) { $('input[name="mgMode"][value="set"]', m.el).checked = true; sync(); }
    };
    $('#mgBrand', m.el).onchange = sync;
    $$('input[name="mgMode"]', m.el).forEach((r) => (r.onchange = sync));
    sync();
    $('#mgOk', m.el).onclick = async () => {
      const mode = $('input[name="mgMode"]:checked', m.el).value;
      const value = $('#mgVal', m.el).value.trim();
      if (mode !== 'disable' && !value) { toast('Вкажіть значення', true); return; }
      const brand = $('#mgBrand', m.el).value;
      const bname = $('#mgBrand', m.el).selectedOptions[0].textContent;
      const what = mode === 'disable' ? `вимкнути «${bname}»` : mode === 'set' ? `маржа ${value}% — ${brand === 'all' ? 'усі увімкнені бренди' : `«${bname}»`}` : `маржа ${Number(value.replace(',', '.')) > 0 ? '+' : ''}${value} п.п. — ${brand === 'all' ? 'усі увімкнені бренди' : `«${bname}»`}`;
      if (!(await confirmDanger(`Застосувати для ${n} партнерів?`, what, 'Застосувати'))) return;
      m.close();
      await done({ brand, mode, value, enable: $('#mgEnable', m.el).checked });
    };
  }

  function partnersXlsx(list) {
    downloadXlsx(`partnery-${new Date().toISOString().slice(0, 10)}.xlsx`, [{ name: 'Партнери', cols: [
      { title: 'Партнер', width: 28 }, { title: 'Телефон', width: 16 }, { title: 'Email', width: 24 }, { title: 'Стан', width: 12 },
      { title: 'Борг, грн', width: 14, fmt: 'money' }, { title: 'Прострочено, грн', width: 16, fmt: 'money' }, { title: 'Закупівель у боргу', width: 12 },
      { title: 'Відстрочка, дн.', width: 12 }, { title: 'Ліміт відстрочки', width: 14, fmt: 'money' }, { title: 'Ліміт відкритої', width: 14, fmt: 'money' },
      { title: 'Ліміт неоплачених', width: 14, fmt: 'money' }, { title: 'Користувачі', width: 10 }, { title: 'Бренди', width: 10 }, { title: 'Примітка', width: 30 },
    ], rows: list.map((p) => [p.name, p.phone || '', p.email || '', !p.active ? 'вимкнений' : p.paused ? 'пауза' : 'активний',
      p.debt || 0, p.debt_overdue || 0, p.debt_cnt || 0, p.postpay_days || 0, p.postpay_limit ?? '', p.open_limit ?? '', p.unpaid_limit ?? '', p.users, p.brands, p.note || '']) }]);
  }


  function partnerForm(p) {
    const isNew = !p;
    const m = modal(isNew ? 'Новий партнер' : `Партнер «${p.name}»`, `<form id="pF" class="form-stack">
        <label class="f"><span>Назва партнера *</span><input name="name" value="${esc(p?.name || '')}" required autocomplete="off"></label>
        <div class="grid2"><label class="f"><span>Телефон</span><input name="phone" value="${esc(p?.phone || '')}"></label>
          <label class="f"><span>E-mail</span><input name="email" value="${esc(p?.email || '')}"></label></div>
        <label class="f"><span>Примітка (бачать лише адміністратори)</span><textarea name="note" rows="2">${esc(p?.note || '')}</textarea></label>
        ${isNew ? '' : `<label class="check"><input type="checkbox" name="active" ${p.active ? 'checked' : ''}> Активний (вимкнений партнер не може входити)</label>`}
        <label class="check np-flag"><input type="checkbox" name="ttn_by_us" ${p?.ttn_by_us ? 'checked' : ''}> <span><b>ТТН створює Ековент</b><span class="small muted">Партнер оформлює замовлення клієнтів без ТТН і маркування — заповнює отримувача (відділення, поштомат чи адреса НП), а ТТН створюємо ми з нашого кабінету Нової пошти перед передачею в LP-CRM. Партнер підсвічується червоним.</span></span></label>
        <div class="grid2">
          <label class="f"><span>Ліміт відкритої закупівлі, грн</span><input name="open_limit" inputmode="decimal" value="${esc(p?.open_limit ?? '')}" placeholder="20000 (типово)"></label>
          <label class="f"><span>Ліміт неоплачених закупівель, грн</span><input name="unpaid_limit" inputmode="decimal" value="${esc(p?.unpaid_limit ?? '')}" placeholder="100000 (типово)"></label>
        </div>
        <div class="small muted">Відкрита закупівля — замовлення клієнтів без закупівлі; понад ліміт нові такі замовлення не приймаються, доки партнер не сформує рахунок.
          Неоплачені закупівлі — сума всіх неоплачених з передоплатою (разом із відкритою); понад ліміт нові закупівлі не приймаються.</div>
        <div class="grid2">
          <label class="f"><span>Відстрочка оплати, днів (0 — лише передоплата)</span><input name="postpay_days" type="number" min="0" max="180" value="${esc(p?.postpay_days || 0)}"></label>
          <label class="f"><span>Ліміт відстрочки, грн</span><input name="postpay_limit" inputmode="decimal" value="${esc(p?.postpay_limit ?? '')}" placeholder="без окремого ліміту"></label>
        </div>
        <label class="f"><span>Відстрочка підвищення цін, годин</span><input name="price_grace_hours" type="number" min="0" max="720" value="${esc(p?.price_grace_hours ?? '')}" placeholder="загальна" style="max-width:340px"></label>
        <div class="small muted">Після підвищення ціни в LP-CRM партнер ще стільки годин замовляє за старою. Порожньо — загальна відстрочка (кнопка «Відстрочка цін…» у списку партнерів); 0 — без відстрочки.</div>
        <div class="small muted">Відстрочка: партнер може обрати в закупівлі «оплата з відстрочкою» — товар відвантажується до оплати, строк — N днів від дати рахунку.
          Ліміт — скільки максимум може бути неоплачено за такими закупівлями. З простроченою оплатою нових закупівель з відстрочкою не буде; про строк нагадує бот.</div>
      </form>`, { footer: `<button class="btn" data-close>Скасувати</button><button class="btn primary" id="pSave">${isNew ? 'Створити' : 'Зберегти'}</button>` });
    $('#pSave', m.el).onclick = async () => {
      const f = $('#pF', m.el);
      const d = Object.fromEntries(new FormData(f));
      if (f.active) d.active = f.active.checked;
      d.ttn_by_us = f.ttn_by_us.checked;
      try {
        if (isNew) {
          const r = await api('POST', '/api/b2b/partners', d);
          if (d.open_limit || d.unpaid_limit || Number(d.postpay_days) || d.postpay_limit || d.price_grace_hours !== '' || d.ttn_by_us) await api('PUT', `/api/b2b/partners/${r.id}`, { name: d.name, open_limit: d.open_limit, unpaid_limit: d.unpaid_limit, postpay_days: d.postpay_days, postpay_limit: d.postpay_limit, price_grace_hours: d.price_grace_hours, ttn_by_us: d.ttn_by_us });
          m.close(); location.hash = `#/b2bpartners/${r.id}`;
        }
        else { await api('PUT', `/api/b2b/partners/${p.id}`, d); m.close(); toast('Збережено'); viewPartner(p.id); }
      } catch (e) { toast(e.message, true); }
    };
  }

  // Посилання для партнера (або для всіх): назва, URL, тип (визначається сам), примітка, сповіщення в Telegram.
  function feedForm(p, f, onDone) {
    const m = modal(f ? 'Змінити посилання' : 'Нове посилання', `<form id="fF" class="form-stack">
        <label class="f"><span>Посилання *</span><input name="url" type="url" required value="${esc(f?.url || '')}" placeholder="https://… (XML-фід, Google-таблиця, прайс)"></label>
        <div class="grid2">
          <label class="f"><span>Назва</span><input name="title" value="${esc(f?.title || '')}" placeholder="напр. XML-фід Evoair для Prom" maxlength="120"></label>
          <label class="f"><span>Тип</span><select name="kind"><option value="">визначити за посиланням</option>${Object.entries(FEED_KIND).map(([k, v]) => `<option value="${k}" ${f?.kind === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
        </div>
        <label class="f"><span>Примітка для партнера</span><textarea name="note" rows="2" maxlength="500" placeholder="Що тут є, як часто оновлюється, для чого підходить">${esc(f?.note || '')}</textarea></label>
        ${f ? '' : '<label class="check"><input type="checkbox" name="common"> Показувати всім партнерам (не лише цьому)</label>'}
        <label class="check"><input type="checkbox" name="notify" ${f ? '' : 'checked'}> Повідомити в Telegram партнера${f && !f.partner_id ? ' (усіх партнерів)' : ''}</label>
      </form>`, { footer: `<button class="btn" data-close>Скасувати</button><button class="btn primary" id="fSave">${f ? 'Зберегти' : 'Додати'}</button>` });
    $('#fSave', m.el).onclick = async () => {
      const form = $('#fF', m.el);
      if (!form.reportValidity()) return;
      const d = Object.fromEntries(new FormData(form));
      d.common = Boolean(form.common?.checked);
      d.notify = form.notify.checked;
      try {
        const r = f ? await api('PUT', `/api/b2b/feeds/${f.id}`, d) : await api('POST', `/api/b2b/partners/${p.id}/feeds`, d);
        m.close();
        toast(r.sent ? `Збережено · повідомлено партнерів: ${r.sent}` : 'Збережено');
        onDone();
      } catch (e) { toast(e.message, true); }
    };
  }

  async function viewPartner(id) {
    const { partner: p, users, brands, entities = [], roles = {}, limits, postpay, debt, margin_defaults: md = {}, wh_price: whPrice = ['warehouse'] } = await api('GET', `/api/b2b/partners/${id}`);
    const d = { wh_price: whPrice };
    const byPartner = users.filter((u) => u.added_by_partner).length;
    main.innerHTML = `
      <div class="head-row"><h2>${esc(p.name)} ${p.active ? '' : '<span class="badge bad">вимкнений</span>'}${p.paused ? ` <span class="badge warn">⏸ ${p.paused_auto ? 'автопауза: прострочка' : 'пауза'}</span>` : ''}</h2>
        <div class="btn-row"><a class="btn" href="#/b2bpartners">← До списку</a><button class="btn" id="pEdit">Змінити</button><button class="btn" id="pPause">${p.paused ? '▶ Зняти паузу' : '⏸ Пауза'}</button>${people() ? '<button class="btn danger" id="pDel">Видалити</button>' : ''}</div></div>
      <div class="form-page">
        <div class="form-stack">
          <div class="card form-stack">
            <h3>Бренди й маржа</h3>
            <div class="muted small">Увімкніть бренди, які бачить партнер, і задайте маржу. Ціна партнера = РРЦ − маржа (з ПДВ, до копійок).
              <b>Клієнтам</b> — закупівлі з відправкою клієнтам${d.wh_price?.includes('pickup') ? '' : ' і самовивіз'}, замовлення клієнтів; <b>на склад</b> — закупівля на склад партнера${d.wh_price?.includes('pickup') ? ' і самовивіз' : ''} (порожньо — як клієнтам).
              Нова маржа діє на нові замовлення; партнер отримає повідомлення про зміну цін, коли ви натиснете «Надіслати зміни цін».</div>
            <table class="list"><thead><tr><th>Бренд</th><th class="r">Товарів з ціною</th><th>Бачить</th><th class="r">Маржа клієнтам, %</th><th class="r">На склад партнера, %</th></tr></thead><tbody>
              ${brands.map((b) => `<tr>
                <td><b>${esc(b.name)}</b></td>
                <td class="r small">${b.priced}${b.products !== b.priced ? ` <span class="muted">з ${b.products}</span>` : ''}</td>
                <td><input type="checkbox" data-be="${b.id}" ${b.enabled ? 'checked' : ''} aria-label="Показувати бренд ${esc(b.name)}"></td>
                <td class="r"><input data-bm="${b.id}" inputmode="decimal" value="${b.margin != null ? String(b.margin).replace('.', ',') : ''}" placeholder="${md.margin != null ? String(md.margin).replace('.', ',') : 'напр. 20'}" style="width:90px;text-align:right" ${b.enabled ? '' : 'disabled'} aria-label="Маржа клієнтам для ${esc(b.name)}"></td>
                <td class="r"><input data-bw="${b.id}" inputmode="decimal" value="${b.margin_wh != null ? String(b.margin_wh).replace('.', ',') : ''}" placeholder="як клієнтам" style="width:100px;text-align:right" ${b.enabled ? '' : 'disabled'} aria-label="Маржа на склад партнера для ${esc(b.name)}"></td>
              </tr>`).join('')}
            </tbody></table>
            ${brands.some((b) => b.enabled && !b.priced) ? `<div class="alert warn small">Для ввімкнених брендів ще немає цін — партнер бачить порожній каталог.
              Натисніть «Оновити ціни з LP-CRM». Якщо й після цього 0 — товарів бренду немає в аналітиці: додайте їх у «Каталог і ціни» → «+ Товари за ID».</div>` : ''}
            <div class="btn-row"><button class="btn primary" id="mSave">Зберегти бренди й маржу</button><button class="btn" id="mSync">Оновити ціни з LP-CRM</button></div>
          </div>
        </div>
        <div class="form-stack">
          ${debt ? `<div class="card form-stack">
            <h3>Заборгованість: ${money(debt.total)} грн${debt.overdue ? ` <span class="badge bad">прострочено ${money(debt.overdue)}</span>` : ''}</h3>
            ${debt.rows.length ? `<table class="list"><thead><tr><th>Закупівля</th><th class="r">Сума</th><th class="r">Оплачено</th><th class="r">Залишок</th><th>Строк</th></tr></thead><tbody>
              ${debt.rows.map((o) => `<tr class="click" data-dord="${o.id}"><td><b>${esc(o.number)}</b><div class="small muted">${o.invoice_no ? `рах. № ${esc(o.invoice_no)}` : ''}${o.invoice_date ? ` від ${esc(fmtDay(o.invoice_date))}` : ''}${o.pay_terms === 'postpay' ? ' · відстрочка' : ''}</div></td>
                <td class="r">${money(o.total)}</td><td class="r">${o.paid_amount ? money(o.paid_amount) : '—'}</td><td class="r"><b>${money(o.due)}</b></td>
                <td class="small nowrap">${o.due_date ? esc(fmtDay(o.due_date)) : 'передоплата'}${o.overdue ? `<div><span class="badge bad">прострочено ${o.overdue} дн.</span></div>` : ''}</td></tr>`).join('')}</tbody></table>`
              : '<div class="small muted">Неоплачених закупівель з рахунком немає.</div>'}
            ${debt.shipped?.length ? `<div><b>Відвантажено без рахунку: ${money(debt.shippedTotal)} грн</b></div>
              <table class="list"><thead><tr><th>Закупівля</th><th class="r">Замовлень у CRM</th><th class="r">Сума</th></tr></thead><tbody>
              ${debt.shipped.map((s) => `<tr class="click" data-dord="${s.id}"><td><b>${esc(s.number)}</b><div class="small muted">${s.open ? 'відкрита — рахунок ще не сформовано' : 'очікує рахунок'}</div></td>
                <td class="r">${s.orders}</td><td class="r"><b>${money(s.sum)}</b></td></tr>`).join('')}</tbody></table>` : ''}
            <div class="small muted">Борг = закупівлі з рахунком без повної оплати + замовлення клієнтів, уже передані в CRM, із закупівель, на які ще немає рахунку.</div>
          </div>` : ''}
          ${limits ? `<div class="card form-stack">
            <h3>Ліміти</h3>
            <div class="small">Відкрита закупівля${limits.openId ? ` <a href="#/b2borders/${limits.openId}">B2B-${limits.openId}</a>` : ''}: <b>${money(limits.openTotal)}</b> з ${money(limits.open)} грн</div>
            <div class="small">Неоплачені закупівлі: <b>${money(limits.unpaidTotal)}</b> з ${money(limits.unpaid)} грн</div>
            <div class="small">Відстрочка оплати: ${postpay?.days ? `<b>${postpay.days} дн.</b> · зараз за відстрочкою <b>${money(postpay.used)}</b>${postpay.limit != null ? ` з ${money(postpay.limit)} грн` : ' (без окремого ліміту)'}` : '<span class="muted">вимкнена (лише передоплата)</span>'}</div>
            <div class="small muted">Змінити — кнопка «Змінити» вгорі картки.</div>
          </div>` : ''}
          <div class="card form-stack" id="apiKeys"><span class="small muted">Завантаження…</span></div>
          <div class="card form-stack">
            <div class="head-row" style="margin:0"><h3 style="margin:0">Фіди й таблиці</h3>${!ro() ? '<button class="btn sm primary" id="fNew">+ Посилання</button>' : ''}</div>
            <div class="small muted">Довідкові посилання для партнера: XML-фід, Google-таблиця, прайс. Партнер бачить їх у своєму каталозі й може скопіювати. Товари й ціни на сайті — як і раніше з LP-CRM.</div>
            <div id="feeds"><span class="small muted">Завантаження…</span></div>
            <div class="small muted" id="fpInfo"></div>
          </div>
          <div class="card form-stack">
            <h3>Контакти</h3>
            <div class="small">${esc([p.phone, p.email].filter(Boolean).join(' · ') || 'Не вказано')}</div>
            ${p.note ? `<div class="small muted">${esc(p.note)}</div>` : ''}
          </div>
          ${people() || !ro() ? '<div class="card form-stack" id="mrPartner"><span class="small muted">Завантаження…</span></div>' : ''}
          <div class="card form-stack">
            <h3>Особливі ціни на товари</h3>
            <div class="small muted">Знижка від РРЦ на окремий товар замість маржі бренду. З датою «до» — акція, після неї діє маржа бренду. «На склад партнера» порожньо — та сама знижка на обидва способи отримання.</div>
            <form id="pmF" class="btn-row" style="align-items:flex-end">
              <label class="f" style="flex:1 1 160px">Товар (ID LP-CRM або артикул)<input id="pmProd" required></label>
              <label class="f" style="flex:0 1 110px">Знижка клієнтам, %<input id="pmMargin" inputmode="decimal" required></label>
              <label class="f" style="flex:0 1 130px">На склад партнера, %<input id="pmMarginWh" inputmode="decimal" placeholder="та сама"></label>
              <label class="f" style="flex:0 1 160px">До (необов'язково)<input id="pmUntil" type="date"></label>
              <button class="btn primary" type="submit">Зберегти</button>
            </form>
            <div id="pmList"><span class="small muted">Завантаження…</span></div>
          </div>
          <div class="card form-stack">
            <h3>Менеджер і нотатки</h3>
            <label class="f">Відповідальний менеджер<select id="pMgr"><option value="">— не призначено —</option></select></label>
            <form id="noteF" class="form-stack" style="gap:6px">
              <textarea id="noteText" rows="2" placeholder="Домовленість, дзвінок, що треба зробити…" aria-label="Текст нотатки"></textarea>
              <div class="btn-row" style="align-items:flex-end">
                <label class="f" style="flex:0 1 170px">Нагадати<input type="date" id="noteDate"></label>
                <button class="btn primary" type="submit">Додати нотатку</button>
              </div>
            </form>
            <div id="notes" class="note-list"><span class="small muted">Завантаження…</span></div>
          </div>
          <div class="card form-stack">
            <div class="head-row" style="margin:0"><h3 style="margin:0">Користувачі партнера</h3>${people() ? '<button class="btn sm primary" id="uNew">+ Користувач</button>' : ''}</div>
            <div class="small muted">Усього: ${users.length}${byPartner ? ` · додав сам партнер: <b>${byPartner}</b>` : ''}. Керівник партнера може сам додавати колег у вкладці «Команда» свого кабінету.</div>
            ${users.length ? teamTable(users, { editable: people() })
              : '<div class="small muted">Ще немає. Додайте логін і пароль — передайте їх партнеру; увійти він зможе на цьому ж сайті.</div>'}
          </div>
          <div class="card form-stack">
            <h3>Telegram-група</h3>
            ${p.tg_group ? `<div>✅ Прив'язано: <b>${esc(p.tg_group_title || p.tg_group)}</b></div>
              <div class="small muted">Сюди бот надсилає закупівлі й замовлення клієнтів (на кого рахунок і накладна, товари, ціни), рахунки й накладні файлами, оплату.</div>
              <div class="btn-row"><button class="btn sm" id="tgGrp">Прив'язати іншу групу</button><button class="btn sm danger" id="tgUnlink">Відв'язати</button></div>`
              : `<div class="small muted">Прив'яжіть групу з партнером — бот дублюватиме туди закупівлі, рахунки й накладні (файлами) та оплату.</div>
              <div class="btn-row"><button class="btn sm primary" id="tgGrp">Прив'язати групу</button></div>`}
          </div>
          <div class="card form-stack">
            <h3>Юрособи партнера</h3>
            ${entities.length ? entities.map((e) => `<div class="small"><b>${esc(e.name)}</b> · ${e.code.length === 8 ? 'ЄДРПОУ' : 'ІПН'} ${esc(e.code)}${e.vat ? ' · ПДВ' : ''}${e.active ? '' : ' <span class="badge">прихована</span>'}</div>`).join('')
              : '<div class="small muted">Партнер ще не додав юросіб (додає сам у своєму кабінеті).</div>'}
            <a class="small" href="#/b2borders" data-pord="${p.id}">Замовлення партнера →</a>
            <a class="small" href="#/b2bstats/${p.id}">Аналітика партнера →</a>
            <a class="small" href="#/b2bstatement/${p.id}">Взаєморозрахунки →</a>
          </div>
        </div>
      </div>`;
    $('#pEdit').onclick = () => partnerForm(p);
    // Фіди й таблиці партнера
    const loadFeeds = async () => {
      const list = await api('GET', `/api/b2b/partners/${p.id}/feeds`);
      const box = $('#feeds');
      if (!box) return;
      box.innerHTML = feedsList(list, { admin: !ro() });
      wireFeedsList(box, list, {
        onEdit: (f) => feedForm(p, f, loadFeeds),
        onDel: async (f) => {
          if (!await confirmDanger(`Прибрати посилання «${esc(f.title)}»?`, f.partner_id ? 'Партнер більше не бачитиме це посилання.' : 'Це посилання бачать <b>усі партнери</b> — воно зникне в усіх.', 'Прибрати')) return;
          try { await api('DELETE', `/api/b2b/feeds/${f.id}`); toast('Прибрано'); loadFeeds(); } catch (e) { toast(e.message, true); }
        },
      });
    };
    loadFeeds().catch(() => { $('#feeds') && ($('#feeds').innerHTML = '<span class="small muted">Не вдалося завантажити.</span>'); });
    $('#fNew') && ($('#fNew').onclick = () => feedForm(p, null, loadFeeds));
    // Ціни закупівлі у фіді нашого сайту: ключ один на сайт, номер партнера — для налаштувань модуля.
    const loadFeedPrices = async () => {
      if (ro()) return;
      const k = await api('GET', '/api/b2b/feed-prices/key');
      const box = $('#fpInfo');
      if (!box) return;
      box.innerHTML = `Ціна закупівлі у фіді сайту: номер партнера — <b>${p.id}</b>. ${k.exists ? `Ключ ${esc(k.prefix)}… (${esc(k.by)}), ціни забирали: ${k.used_at ? fmtDateTime(k.used_at) : 'ще ні'}.` : 'Ключа ще немає.'}
        <button class="btn sm" id="fpKey">${k.exists ? 'Новий ключ' : 'Створити ключ'}</button>`;
      $('#fpKey').onclick = async () => {
        if (k.exists && !await confirmDanger('Створити новий ключ?', 'Старий ключ одразу перестане діяти — новий треба вставити в модуль на сайті. До того у фідах лишаться останні отримані ціни.', 'Створити')) return;
        try {
          const { key } = await api('POST', '/api/b2b/feed-prices/key');
          const m = modal('Ключ цін для фідів', `<div class="form-stack"><div>Вставте його в адмінці сайту: модуль «Ecovent: ціна закупівлі у фідах». Ключ показується <b>лише один раз</b>.</div>
            <input id="fpVal" readonly value="${esc(key)}"></div>`, { footer: '<button class="btn" data-close>Закрити</button><button class="btn primary" id="fpCopy">Копіювати</button>' });
          $('#fpCopy', m.el).onclick = async () => {
            try { await navigator.clipboard.writeText(key); toast('Скопійовано'); } catch { $('#fpVal', m.el).select(); toast('Скопіюйте виділене: Ctrl+C'); }
          };
          loadFeedPrices().catch(() => 0);
        } catch (e) { toast(e.message, true); }
      };
    };
    loadFeedPrices().catch(() => 0);
    apiKeysCard($('#apiKeys'), `/api/b2b/partners/${p.id}/api-keys`, { canEdit: !ro(), admin: true }).catch(() => { $('#apiKeys') && ($('#apiKeys').innerHTML = '<span class="small muted">Не вдалося завантажити API-ключі.</span>'); });
    // Менеджер і нотатки
    api('GET', '/api/b2b/managers').then((list) => {
      const sel = $('#pMgr');
      if (!sel) return;
      sel.insertAdjacentHTML('beforeend', list.map((m) => `<option value="${m.id}" ${m.id === p.manager_id ? 'selected' : ''}>${esc(m.name)}</option>`).join(''));
      sel.onchange = async () => { try { await api('PUT', `/api/b2b/partners/${p.id}/manager`, { manager_id: sel.value || null }); toast('Менеджера збережено'); } catch (e) { toast(e.message, true); } };
    }).catch(() => 0);
    const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Kyiv' });
    const drawNotes = async () => {
      const box = $('#notes');
      if (!box) return;
      const list = await api('GET', `/api/b2b/partners/${p.id}/notes`);
      box.innerHTML = list.length ? list.map((n) => `<div class="note ${n.done ? 'done' : ''} ${!n.done && n.remind_at && n.remind_at <= today ? 'due' : ''}">
          <label class="check"><input type="checkbox" data-ndone="${n.id}" ${n.done ? 'checked' : ''} aria-label="Виконано"></label>
          <div class="note-body"><div>${esc(n.text)}</div><div class="small muted">${esc(n.user_name)} · ${fmtDateTime(n.created_at)}${n.remind_at ? ` · нагадати ${n.remind_at.split('-').reverse().join('.')}` : ''}</div></div>
          <button class="btn sm icon" data-ndel="${n.id}" aria-label="Видалити нотатку">✕</button></div>`).join('')
        : '<span class="small muted">Нотаток ще немає.</span>';
      for (const cb of box.querySelectorAll('[data-ndone]')) cb.onchange = async () => { await api('PUT', `/api/b2b/notes/${cb.dataset.ndone}`, { done: cb.checked }); drawNotes(); };
      for (const b of box.querySelectorAll('[data-ndel]')) b.onclick = async () => { await api('DELETE', `/api/b2b/notes/${b.dataset.ndel}`); drawNotes(); };
    };
    drawNotes().catch((e) => toast(e.message, true));
    // Акції й правила маржі партнера (бренд, категорія, товар, періоди)
    if ($('#mrPartner')) marginRulesBlock($('#mrPartner'), { partner: p, ro: ro() }).catch((e) => { $('#mrPartner').innerHTML = `<div class="alert bad">${esc(e.message)}</div>`; });
    // Особливі ціни на товари
    const drawPm = async () => {
      const box = $('#pmList');
      if (!box) return;
      const list = await api('GET', `/api/b2b/partners/${p.id}/product-margins`);
      box.innerHTML = list.length ? `<table class="list"><thead><tr><th>Товар</th><th class="r">Знижка</th><th class="r">Ціна партнера</th><th>Діє</th><th></th></tr></thead><tbody>
        ${list.map((x) => `<tr class="${x.expired ? 'muted' : ''}"><td>${esc(x.name || `ID ${x.product_id}`)}${x.article ? ` <span class="small muted">${esc(x.article)}</span>` : ''}${x.brand_enabled ? '' : '<div class="small" style="color:var(--bad)">бренд вимкнено партнеру — ціна не діє</div>'}</td>
          <td class="r">${pct(x.margin)}${x.margin_wh != null ? `<div class="small">на склад ${pct(x.margin_wh)}</div>` : ''}${x.brand_margin != null ? `<div class="small muted">бренд ${pct(x.brand_margin)}${x.brand_margin_wh != null ? ` / на склад ${pct(x.brand_margin_wh)}` : ''}</div>` : ''}</td>
          <td class="r">${x.rrp ? `${money(Math.round(x.rrp * (1 - x.margin / 100) * 100) / 100)} грн${x.margin_wh != null ? `<div class="small">на склад ${money(Math.round(x.rrp * (1 - x.margin_wh / 100) * 100) / 100)} грн</div>` : ''}` : '—'}</td>
          <td>${x.until ? `${x.expired ? 'завершилась ' : 'до '}${x.until.split('-').reverse().join('.')}` : 'постійно'}</td>
          <td class="r"><button class="btn sm icon" data-pmdel="${x.product_id}" aria-label="Прибрати особливу ціну">✕</button></td></tr>`).join('')}
        </tbody></table>` : '<span class="small muted">Немає — діє маржа бренду.</span>';
      for (const b of box.querySelectorAll('[data-pmdel]')) b.onclick = async () => { await api('DELETE', `/api/b2b/partners/${p.id}/product-margins/${b.dataset.pmdel}`); drawPm(); };
    };
    drawPm().catch((e) => toast(e.message, true));
    $('#pmF').onsubmit = async (e) => {
      e.preventDefault();
      try {
        const r = await api('POST', `/api/b2b/partners/${p.id}/product-margins`, { product: $('#pmProd').value, margin: $('#pmMargin').value, margin_wh: $('#pmMarginWh').value, until: $('#pmUntil').value });
        toast(`Особлива ціна: ${r.name}`);
        $('#pmProd').value = ''; $('#pmMargin').value = ''; $('#pmMarginWh').value = ''; $('#pmUntil').value = '';
        drawPm();
      } catch (er) { toast(er.message, true); }
    };
    $('#noteF').onsubmit = async (e) => {
      e.preventDefault();
      try {
        await api('POST', `/api/b2b/partners/${p.id}/notes`, { text: $('#noteText').value, remind_at: $('#noteDate').value });
        $('#noteText').value = ''; $('#noteDate').value = '';
        drawNotes();
      } catch (er) { toast(er.message, true); }
    };
    $('#tgGrp').onclick = async () => {
      try {
        const { code, bot } = await api('POST', `/api/b2b/partners/${p.id}/tg-group`);
        const m = modal('Прив’язати Telegram-групу', `<ol class="form-stack" style="padding-left:18px;margin:0">
            <li>Відкрийте групу з партнером у Telegram → «Додати учасників» → знайдіть <b>@${esc(bot)}</b> і додайте.</li>
            <li>Надішліть у групі повідомлення (натисніть, щоб скопіювати):<br><code id="tgCmd" style="font-size:16px;cursor:pointer">/link ${esc(code)}</code></li>
            <li>Бот відповість «Групу прив’язано» — натисніть «Перевірити».</li></ol>
          <div class="small muted" style="margin-top:8px">Код діє 30 хвилин. Інші повідомлення в групі бот не читає.</div>`,
        { footer: '<button class="btn" data-close>Закрити</button><button class="btn primary" id="tgCheck">Перевірити</button>' });
        $('#tgCheck', m.el).onclick = () => { m.close(); viewPartner(p.id); };
        $('#tgCmd').onclick = async () => { try { await navigator.clipboard.writeText(`/link ${code}`); toast('Скопійовано'); } catch { /* */ } };
      } catch (e) { toast(e.message, true); }
    };
    $('#tgUnlink') && ($('#tgUnlink').onclick = async () => {
      if (!(await confirmDanger('Відв’язати Telegram-групу?', 'Бот перестане надсилати туди повідомлення й файли.', 'Відв’язати'))) return;
      try { await api('DELETE', `/api/b2b/partners/${p.id}/tg-group`); toast('Відв’язано'); viewPartner(p.id); } catch (e) { toast(e.message, true); }
    });
    $('[data-pord]').onclick = () => { ordFilter = { status: '', partner: String(p.id) }; };
    // Увімкнули бренд — підставляємо маржу за замовчуванням (налаштування «Маржа за замовчуванням»).
    $$('[data-be]').forEach((cb) => (cb.onchange = () => {
      const inp = $(`[data-bm="${cb.dataset.be}"]`);
      const wi = $(`[data-bw="${cb.dataset.be}"]`);
      inp.disabled = !cb.checked; wi.disabled = !cb.checked;
      if (cb.checked && !inp.value && md.margin != null) inp.value = String(md.margin).replace('.', ',');
      if (cb.checked && !wi.value && md.margin_wh != null) wi.value = String(md.margin_wh).replace('.', ',');
      if (cb.checked && !inp.value) inp.focus();
    }));
    $$('[data-dord]').forEach((tr) => (tr.onclick = () => { location.hash = `#/b2borders/${tr.dataset.dord}`; }));
    $('#mSave').onclick = async () => {
      const list = [];
      for (const cb of $$('[data-be]')) {
        if (!cb.checked) continue;
        const v = $(`[data-bm="${cb.dataset.be}"]`).value.trim().replace(',', '.');
        if (v === '' || !Number.isFinite(Number(v))) { toast('Вкажіть маржу для кожного ввімкненого бренду', true); return; }
        const w = $(`[data-bw="${cb.dataset.be}"]`).value.trim().replace(',', '.');
        if (w !== '' && !Number.isFinite(Number(w))) { toast('Маржа «на склад партнера» — число або порожньо', true); return; }
        list.push({ brand_id: Number(cb.dataset.be), margin: Number(v), margin_wh: w === '' ? null : Number(w) });
      }
      try {
        const r = await api('PUT', `/api/b2b/partners/${p.id}/margins`, list);
        toast(r.changed ? 'Бренди й маржу збережено' : 'Змін немає');
        // Нові бренди без цін — одразу підтягуємо товари й РРЦ з LP-CRM, щоб партнер побачив каталог.
        const enabled = new Set(list.map((x) => x.brand_id));
        if (brands.some((b) => enabled.has(b.id) && !b.priced)) await syncCatalog($('#mSync'), () => viewPartner(p.id));
        else viewPartner(p.id);
      } catch (e) { toast(e.message, true); }
    };
    $('#mSync').onclick = (e) => syncCatalog(e.currentTarget, () => viewPartner(p.id));
    const userForm = (u) => {
      const isNew = !u;
      const m = modal(isNew ? `Новий користувач — ${p.name}` : `Користувач ${u.login}`, teamFormHtml(u, roles, { defaultRole: users.length ? 'staff' : 'head' }),
        { footer: `<button class="btn" data-close>Скасувати</button><button class="btn primary" id="puSave">Зберегти</button>` });
      wireTeamForm($('#puF', m.el));
      $('#puSave', m.el).onclick = async () => {
        const d = teamFormData($('#puF', m.el));
        try {
          if (isNew) await api('POST', `/api/b2b/partners/${p.id}/users`, d);
          else await api('PUT', `/api/b2b/partners/${p.id}/users/${u.id}`, d);
          m.close(); toast('Збережено'); viewPartner(p.id);
        } catch (e) { toast(e.message, true); }
      };
    };
    $('#uNew') && ($('#uNew').onclick = () => userForm(null));
    $('#pPause').onclick = () => {
      const save = async (body) => { try { await api('PUT', `/api/b2b/partners/${p.id}`, { name: p.name, ...body }); toast(body.paused ? 'Партнера поставлено на паузу' : 'Паузу знято'); viewPartner(p.id); } catch (e) { toast(e.message, true); } };
      if (p.paused) save({ paused: 0 });
      else pauseForm(1, (note) => save({ paused: 1, pause_note: note }));
    };
    $('#pDel') && ($('#pDel').onclick = async () => {
      if (!(await confirmDanger(`Видалити партнера «${p.name}»?`,
        `Усі його користувачі (${users.length}) втратять доступ, бренди й маржа видаляться. Якщо в партнера є замовлення — вони залишаться в списках закупівель і замовлень клієнтів (архів).`,
        'Видалити партнера'))) return;
      try { const r = await api('DELETE', `/api/b2b/partners/${p.id}`); toast(r.archived ? 'Партнера видалено, замовлення збережено' : 'Партнера видалено'); location.hash = '#/b2bpartners'; }
      catch (e) { toast(e.message, true); }
    });
    $$('[data-ue]').forEach((b) => (b.onclick = () => userForm(users.find((x) => String(x.id) === b.dataset.ue))));
  }

  // ---------------------------------------------------------------- новинки каталогу
  // Нічого не йде партнерам само: адмін обирає товари й партнерів і натискає «Надіслати» або «Без розсилки».
  async function newProducts() {
    let d;
    try { d = await api('GET', '/api/b2b/new-products'); } catch (e) { toast(e.message, true); return; }
    if (!d.items.length) { toast('Нових товарів немає — усе вже надіслано або відмічено'); return; }
    const day = (v) => (/^\d{4}-/.test(v || '') ? v.slice(0, 10).split('-').reverse().join('.') : '');
    const m = modal(`Нові товари · ${d.items.length}`, `<div class="form-stack">
        <p class="small muted" style="margin:0">Товари, що вперше отримали РРЦ у LP-CRM. Перевірте назву, бренд і ціну — партнери отримають лише відмічені, кожен лише свої бренди і зі своєю ціною.</p>
        <div class="table-wrap"><table class="list no-paging"><thead><tr><th><input type="checkbox" id="npAll" checked aria-label="Обрати всі товари"></th><th>Товар</th><th>Бренд</th><th class="r">РРЦ</th><th>З'явився</th></tr></thead><tbody>
          ${d.items.map((x) => `<tr><td><input type="checkbox" data-np="${x.product_id}" checked aria-label="Обрати ${esc(x.name)}"></td><td>${esc(x.name)}${x.article ? `<div class="small muted">${esc(x.article)}</div>` : ''}</td><td>${esc(x.brand)}</td><td class="r">${money(x.rrp)} грн</td><td class="small">${day(x.first_priced_at)}</td></tr>`).join('')}
        </tbody></table></div>
        <h4 style="margin:6px 0 0">Кому надіслати</h4>
        <div class="form-stack" id="npParts" style="gap:6px">${d.partners.map((p) => `<label class="check"><input type="checkbox" data-npp="${p.id}" data-brands="${p.brands.join(',')}" ${p.group || p.tgUsers ? 'checked' : 'disabled'}> ${esc(p.name)}
          <span class="small muted">· <span data-npc="${p.id}"></span> · ${p.group ? `група «${esc(p.group)}»` : p.tgUsers ? `бот (${p.tgUsers})` : 'Telegram не підключено'}</span></label>`).join('')}</div>
      </div>`, { wide: true, footer: '<button class="btn" data-close>Скасувати</button><button class="btn" id="npMark">Без розсилки</button><button class="btn primary" id="npSend">Надіслати обраним</button>' });
    const items = () => $$('[data-np]', m.el).filter((x) => x.checked).map((x) => Number(x.dataset.np));
    const brandOf = new Map(d.items.map((x) => [x.product_id, x.brand_id]));
    const recount = () => {
      const chosen = items();
      for (const cb of $$('[data-npp]', m.el)) {
        const bs = new Set(cb.dataset.brands.split(',').map(Number));
        const n = chosen.filter((id) => bs.has(brandOf.get(id))).length;
        $(`[data-npc="${cb.dataset.npp}"]`, m.el).textContent = `${n} товар.`;
      }
    };
    $('#npAll', m.el).onchange = (e) => { $$('[data-np]', m.el).forEach((x) => { x.checked = e.target.checked; }); recount(); };
    $$('[data-np]', m.el).forEach((x) => (x.onchange = recount));
    recount();
    const lock = (on) => $$('#npSend, #npMark', m.el).forEach((b) => { b.disabled = on; });
    $('#npMark', m.el).onclick = async () => {
      const ids = items();
      if (!ids.length) { toast('Оберіть товари', true); return; }
      if (!(await confirmDanger(`Відмітити ${ids.length} товар. без розсилки?`, 'Партнерам нічого не надійде; товари зникнуть зі списку новинок і в кабінеті будуть позначені як «Новинка».', 'Відмітити'))) return;
      try { await api('POST', '/api/b2b/new-products/mark', { product_ids: ids }); m.close(); toast('Відмічено без розсилки'); } catch (e) { toast(e.message, true); }
    };
    $('#npSend', m.el).onclick = async () => {
      const ids = items();
      const parts = $$('[data-npp]', m.el).filter((x) => x.checked && !x.disabled);
      if (!ids.length || !parts.length) { toast('Оберіть товари і хоча б одного партнера', true); return; }
      if (!(await confirmDanger(`Надіслати ${ids.length} товар. партнерам: ${parts.length}?`, 'Кожен партнер отримає в Telegram лише товари своїх брендів зі своєю ціною.', 'Надіслати'))) return;
      lock(true);
      const fails = [];
      let ok = 0;
      for (const cb of parts) {
        try { const r = await api('POST', '/api/b2b/new-products/send', { partner_id: Number(cb.dataset.npp), product_ids: ids }); if (r.sent) ok++; else if (r.products) fails.push(r.name); } catch (e) { fails.push(e.message); }
      }
      try { await api('POST', '/api/b2b/new-products/mark', { product_ids: ids }); } catch (e) { fails.push(e.message); }
      m.close();
      toast(fails.length ? `Надіслано: ${ok}. Не вдалося: ${fails.join('; ')}` : `Надіслано партнерам: ${ok}`, !!fails.length);
    };
  }

  // ---------------------------------------------------------------- розсилка змін цін
  // Перегляд: хто що отримає і куди (група партнера або його користувачі), потім «Надіслати».
  // Спершу — свіжі РРЦ з LP-CRM: у Telegram іде рівно те, що одразу бачить партнер у кабінеті (ціни з одного каталогу).
  async function sendPrices(only = null) {
    const wait = modal('Надіслати зміни цін партнерам', '<div class="form-stack"><div><span class="spinner"></span> <span id="spProg">Підтягую актуальні РРЦ з LP-CRM…</span></div></div>', { footer: '' });
    let items;
    try { items = await crmRefresh((n, left) => { const el = $('#spProg', wait.el); if (el) el.textContent = `Підтягую актуальні РРЦ з LP-CRM… ${n}${left ? ` / ${n + left}` : ''}`; }); }
    catch (e) { wait.close(); toast(`Не вдалося оновити ціни з LP-CRM — розсилку не відкрито: ${e.message}`, true); return; }
    wait.close();
    await priceModal({ items, only });
  }

  // Вікно: які РРЦ щойно змінилися + розсилка партнерам (за замовчуванням — усі, кому є що надіслати; можна зняти).
  // quiet — нічого не показувати, якщо немає ні змін РРЦ, ні неразісланих змін. Повертає true, якщо вікно відкрито.
  async function priceModal({ items = [], only = null, quiet = false }) {
    const rows = await api('GET', '/api/b2b/price-changes');
    const withCh = rows.filter((r) => !r.empty);
    if (quiet && !items.length && !withCh.length) return false;
    const reach = (r) => r.group || r.tgUsers;
    const dest = (r) => (r.group ? `група «${esc(r.group)}»` : r.tgUsers ? `особисто: ${r.tgUsers} корист.` : '<span class="badge bad">нікому — немає Telegram</span>');
    const pct = (o, n) => (o > 0 ? `${n > o ? '+' : ''}${String(Math.round(((n - o) / o) * 1000) / 10).replace('.', ',')}%` : '');
    const list = [...items].sort((a, b) => a.brand.localeCompare(b.brand, 'uk') || a.name.localeCompare(b.name, 'uk'));
    const m = modal('Зміни цін', `<div class="form-stack">
        ${list.length ? `<div><h3 style="margin:0 0 6px">Змінились РРЦ у LP-CRM: ${list.length}</h3>
          <div class="table-wrap" style="max-height:280px;overflow:auto"><table class="list"><thead><tr><th>Товар</th><th class="hide-m">Бренд</th><th class="r">Було</th><th class="r">Стало</th><th class="r"></th></tr></thead><tbody>
          ${list.map((x) => `<tr><td>${esc(x.name)}<div class="small muted">ID ${x.id}</div></td><td class="hide-m small">${esc(x.brand)}</td><td class="r nowrap">${money(x.old)}</td>
            <td class="r nowrap"><b>${money(x.now)}</b></td><td class="r nowrap small" style="color:var(${x.now > x.old ? '--bad' : '--ok'})">${x.now > x.old ? '▲' : '▼'} ${pct(x.old, x.now)}</td></tr>`).join('')}
          </tbody></table></div>
          <div class="small muted">Нові РРЦ уже в каталозі — партнери бачать нові ціни в кабінеті.</div></div>`
        : '<div class="small muted">РРЦ у LP-CRM не змінились. Нижче — неразіслані зміни знижок і брендів.</div>'}
        <h3 style="margin:6px 0 0">Розсилка партнерам</h3>
        ${withCh.length ? `<div class="small muted">Кожен отримає лише свої бренди й ціни: зміни з його минулої розсилки.</div>
          <label class="check"><input type="checkbox" id="ppAll"> <b>Усі</b></label>
          ${withCh.map((r) => `<div class="card form-stack" style="padding:8px 12px">
            <label class="check"><input type="checkbox" data-pp="${r.id}" ${!reach(r) ? 'disabled' : !only || only.includes(r.id) ? 'checked' : ''}> <b>${esc(r.name)}</b> — товарів: ${r.products}${r.brands ? `, брендів: ${r.brands}` : ''} → ${dest(r)}</label>
            <details><summary class="small">Переглянути повідомлення</summary>${r.preview.map((t) => `<pre class="small" style="white-space:pre-wrap;margin:6px 0">${t}</pre>`).join('')}</details>
          </div>`).join('')}
          ${rows.length > withCh.length ? `<div class="small muted">Не стосується (немає змін у їхніх брендах): ${rows.filter((r) => r.empty).map((r) => esc(r.name)).join(', ')}</div>` : ''}`
        : '<div class="small">Розсилати нічого: змінені товари не входять у бренди партнерів або все вже розіслано.</div>'}
      </div>`,
    { wide: true, footer: `<button class="btn" data-close>${withCh.length ? 'Не надсилати' : 'Закрити'}</button>${withCh.length ? '<button class="btn primary" id="ppSend">Надіслати</button>' : ''}` });
    const boxes = () => $$('[data-pp]', m.el).filter((x) => !x.disabled);
    const syncAll = () => { const all = $('#ppAll', m.el); if (all) all.checked = boxes().length > 0 && boxes().every((x) => x.checked); };
    $('#ppAll', m.el) && ($('#ppAll', m.el).onchange = (e) => boxes().forEach((x) => { x.checked = e.target.checked; }));
    boxes().forEach((x) => (x.onchange = syncAll));
    syncAll();
    $('#ppSend', m.el) && ($('#ppSend', m.el).onclick = async (e) => {
      const ids = boxes().filter((x) => x.checked).map((x) => Number(x.dataset.pp));
      if (!ids.length) { toast('Оберіть партнерів', true); return; }
      e.currentTarget.disabled = true;
      try {
        const { results } = await api('POST', '/api/b2b/price-changes/send', { partner_ids: ids });
        const ok = results.filter((r) => r.sent).length;
        toast(`Надіслано: ${ok} з ${results.length}`, ok < results.length);
        m.close();
      } catch (er) { toast(er.message, true); e.target.closest('button').disabled = false; }
    });
    return true;
  }

  // ---------------------------------------------------------------- оголошення партнерам
  // Довільний текст обраним партнерам: у їхні Telegram-групи та/або особисто в бот.
  async function announce(only = null) {
    const rows = await api('GET', '/api/b2b/announce/targets');
    const on = (id) => !only || only.includes(id);
    if (!rows.length) { toast('Немає активних партнерів', true); return; }
    const m = modal('Оголошення партнерам', `<div class="form-stack">
        <label class="f"><span>Текст</span><textarea id="anText" rows="6" maxlength="3500" placeholder="Напр.: з 1 листопада знижка 5% на бренд …"></textarea></label>
        <div class="small muted"><span id="anLen">0</span> / 3500 · надійде з позначкою 📢</div>
        <div class="f"><span>Куди надсилати</span>
          <label class="check"><input type="checkbox" id="anGroups" checked> У Telegram-групи партнерів</label>
          <label class="check"><input type="checkbox" id="anUsers"> Особисто в бот (користувачам партнера)</label></div>
        <div class="f"><span>Партнери</span>
          <label class="check"><input type="checkbox" id="anAll" ${rows.every((r) => on(r.id)) ? 'checked' : ''}> <b>Усі</b></label>
          ${rows.map((r) => `<label class="check"><input type="checkbox" data-an="${r.id}" ${on(r.id) ? 'checked' : ''}> ${esc(r.name)} <span class="small muted">— ${r.group ? `група «${esc(r.group)}»` : 'групу не прив’язано'} · у боті: ${r.tgUsers}</span></label>`).join('')}</div>
        <div class="small" id="anInfo"></div>
      </div>`,
    { wide: true, footer: '<button class="btn" data-close>Скасувати</button><button class="btn primary" id="anSend">Надіслати</button>' });
    const boxes = () => $$('[data-an]', m.el);
    const chosen = () => rows.filter((r) => boxes().some((x) => x.checked && Number(x.dataset.an) === r.id));
    const info = () => {
      const g = $('#anGroups', m.el).checked;
      const u = $('#anUsers', m.el).checked;
      const list = chosen();
      const none = list.filter((r) => !(g && r.group) && !(u && r.tgUsers));
      $('#anInfo', m.el).innerHTML = `Обрано: ${list.length} · груп: ${g ? list.filter((r) => r.group).length : 0} · людей у боті: ${u ? list.reduce((t, r) => t + r.tgUsers, 0) : 0}`
        + (none.length ? `<div class="muted">Не отримають (немає куди): ${none.map((r) => esc(r.name)).join(', ')}</div>` : '');
      $('#anLen', m.el).textContent = $('#anText', m.el).value.length;
    };
    $('#anAll', m.el).onchange = (e) => { boxes().forEach((x) => (x.checked = e.target.checked)); info(); };
    boxes().forEach((x) => (x.onchange = () => { $('#anAll', m.el).checked = boxes().every((y) => y.checked); info(); }));
    ['#anGroups', '#anUsers'].forEach((sel) => ($(sel, m.el).onchange = info));
    $('#anText', m.el).oninput = info;
    info();
    $('#anSend', m.el).onclick = async (e) => {
      const text = $('#anText', m.el).value.trim();
      const groups = $('#anGroups', m.el).checked;
      const users = $('#anUsers', m.el).checked;
      const list = chosen().filter((r) => (groups && r.group) || (users && r.tgUsers));
      if (!text) { toast('Напишіть текст оголошення', true); return; }
      if (!groups && !users) { toast('Оберіть, куди надсилати', true); return; }
      if (!list.length) { toast('Нікому надсилати — у обраних партнерів немає ні групи, ні бота', true); return; }
      const btn = e.currentTarget;
      btn.disabled = true;
      let ok = 0;
      const failed = [];
      for (const [i, r] of list.entries()) {
        btn.innerHTML = `<span class="spinner"></span> ${i + 1} / ${list.length}`;
        try { const x = await api('POST', '/api/b2b/announce', { partner_id: r.id, text, groups, users }); if (x.group || x.users) ok++; else failed.push(r.name); }
        catch { failed.push(r.name); }
      }
      toast(`Надіслано партнерам: ${ok} з ${list.length}${failed.length ? ` · не вдалося: ${failed.join(', ')}` : ''}`, failed.length > 0);
      m.close();
    };
  }

  // ---------------------------------------------------------------- каталог
  let catFilter = { brand: '', q: '' };
  // Перечитати з LP-CRM усі товари каталогу (навіть якщо сьогодні вже оновлювали); повертає кількість змінених РРЦ.
  async function crmRefresh(progress = () => {}) {
    const run = new Date().toISOString();
    const items = [];
    let done = 0;
    let found = 0;
    for (let i = 0; i < 100; i++) {
      const r = await api('POST', '/api/b2b/catalog/sync', { run });
      items.push(...(r.items || []));
      done += r.checked || 0;
      found += r.discovered || 0;
      progress(done, r.left || 0);
      if (!r.left || !r.checked) break;
    }
    items.checked = done;
    items.discovered = found;
    return items;
  }
  // «Оновити з LP-CRM»: якщо РРЦ змінилися (або є неразіслані зміни знижок) — одразу вікно зі списком і розсилкою.
  async function syncCatalog(btn, done = viewCatalog) {
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span> Оновлюю з LP-CRM…';
    try {
      const items = await crmRefresh((n, left) => { btn.innerHTML = `<span class="spinner"></span> Оновлюю з LP-CRM… ${n}${left ? ` / ${n + left}` : ''}`; });
      btn.disabled = false;
      done();
      // Нові товари LP-CRM (ще без продажів) — нагадування; розсилка лише через «Нові товари».
      if (items.discovered) toast(`Знайдено нових товарів у LP-CRM: ${items.discovered}. Перевірте їх у «Нові товари».`);
      if (!(await priceModal({ items, quiet: true }))) {
        modal('Оновлення з LP-CRM', `<div class="form-stack"><div style="font-size:16px"><b>✅ Змін цін не було</b></div>
          <div class="small muted">Перевірено товарів: ${items.checked || 0}. РРЦ у LP-CRM ті самі, що й у каталозі; розсилати партнерам нічого.</div></div>`,
        { footer: '<button class="btn primary" data-close>Зрозуміло</button>' });
      }
      return;
    } catch (e) { toast(e.message, true); }
    btn.disabled = false;
    done();
  }

  async function viewCatalog(sub) {
    if (sub === 'site') return viewSiteStock();
    const qs = new URLSearchParams(Object.entries(catFilter).filter(([, v]) => v !== '')).toString();
    const [{ rows, state }, brands] = await Promise.all([api('GET', `/api/b2b/catalog${qs ? `?${qs}` : ''}`), api('GET', '/api/b2b/brands')]);
    main.innerHTML = `
      <div class="head-row"><h2>Каталог і ціни</h2><div class="btn-row"><button class="btn" id="cAdd">+ Товари за ID</button><button class="btn" id="cNew">Нові товари</button><a class="btn" id="cSite" href="#/b2bcatalog/site">Наявність із сайту</a><button class="btn" id="cSend">Надіслати зміни цін</button><button class="btn" id="cAnn">📢 Оголошення</button><button class="btn" id="cXlsx">⬇ Excel прайс</button><button class="btn primary" id="cSync">Оновити з LP-CRM</button></div></div>
      <div class="alert info help" style="margin-bottom:14px">Товари — з аналітики (усе, що продавалося) і додані вручну за ID з LP-CRM. Назва, РРЦ і фото оновлюються з LP-CRM
        для брендів, увімкнених хоча б одному партнеру. ${state.lastSync ? `Останнє оновлення: ${esc(fmtDateTime(state.lastSync))}.` : 'Ще не оновлювався.'}
        ${state.stale ? `<b>Чекають оновлення: ${state.stale}.</b>` : ''}</div>
      <div class="btn-row" style="margin-bottom:12px">
        <select id="cBrand" aria-label="Бренд"><option value="">Усі бренди</option>${brands.map((b) => `<option value="${b.id}" ${String(catFilter.brand) === String(b.id) ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select>
        <input id="cQ" placeholder="Назва або ID товару" value="${esc(catFilter.q)}" style="max-width:260px">
      </div>
      ${rows.length ? `<table class="list"><thead><tr><th></th><th>Товар</th><th class="hide-m">Бренд</th><th class="r">РРЦ</th><th>Показувати</th></tr></thead><tbody>
        ${rows.map((r) => `<tr>
          <td style="width:48px">${r.image ? `<img src="${esc(r.image)}" alt="" loading="lazy" style="width:40px;height:40px;object-fit:contain">` : ''}</td>
          <td>${siteLink(r.site_url, `<b>${esc(r.name || `Товар ${r.product_id}`)}</b>`)}<div class="small muted">ID ${r.product_id}${r.article ? ` · ${esc(r.article)}` : ''}${r.manual ? ' · додано вручну' : ''}</div>
            <div class="site-line">${siteBadge(r.site_stock)}${ro() ? '' : `<button class="btn sm" data-pair="${r.product_id}">${r.site_id > 0 ? 'Змінити товар на сайті' : r.site_id === 0 ? 'На сайті немає · змінити' : 'Вибрати товар на сайті'}</button>`}</div></td>
          <td class="small hide-m">${esc(r.brand)}</td>
          <td class="r">${r.rrp > 0 ? `${money(r.rrp)} грн` : '<span class="muted small">немає</span>'}</td>
          <td><input type="checkbox" data-vis="${r.product_id}" ${r.hidden ? '' : 'checked'} aria-label="Показувати партнерам"></td>
        </tr>`).join('')}</tbody></table>${rows.length >= 500 ? '<div class="small muted">Показано перші 500 — уточніть пошук.</div>' : ''}`
        : '<div class="card empty"><div class="big">Товарів не знайдено</div>Каталог наповнюється з аналітики. Спершу оновіть аналітику або додайте товари за ID.</div>'}`;
    $('#cBrand').onchange = (e) => { catFilter.brand = e.target.value; viewCatalog(); };
    let t;
    $('#cQ').oninput = (e) => { clearTimeout(t); t = setTimeout(() => { catFilter.q = e.target.value.trim(); viewCatalog(); }, 400); };
    $('#cSync').onclick = (e) => syncCatalog(e.currentTarget);
    $('#cXlsx').onclick = () => catalogPriceModal();
    $('#cSend').onclick = () => sendPrices();
    $('#cNew').onclick = () => newProducts();
    $$('[data-pair]').forEach((b) => (b.onclick = () => sitePairModal(rows.find((r) => String(r.product_id) === b.dataset.pair), viewCatalog)));
    // Скільки новинок чекає перевірки — у підписі кнопки.
    api('GET', '/api/b2b/new-products').then((d) => { const b = $('#cNew'); if (b && d.items.length) b.insertAdjacentHTML('beforeend', ` <span class="nav-count">${d.items.length}</span>`); }).catch(() => 0);
    $('#cAnn').onclick = () => announce();
    $$('[data-vis]').forEach((cb) => (cb.onchange = async () => {
      try { await api('PUT', `/api/b2b/catalog/${cb.dataset.vis}`, { hidden: !cb.checked }); toast(cb.checked ? 'Товар показується партнерам' : 'Товар приховано від партнерів'); }
      catch (e) { toast(e.message, true); cb.checked = !cb.checked; }
    }));
    $('#cAdd').onclick = () => {
      const m = modal('Додати товари за ID з LP-CRM', `<label class="f"><span>ID товарів через кому</span><textarea id="cIds" rows="3" placeholder="965, 452, 701"></textarea></label>
        <div class="small muted">Після додавання натисніть «Оновити з LP-CRM» — підтягнуться назва, РРЦ і фото. Бренд визначиться автоматично, коли товар з’явиться в аналітиці.</div>`,
      { footer: '<button class="btn" data-close>Скасувати</button><button class="btn primary" id="cIdsSave">Додати</button>' });
      $('#cIdsSave', m.el).onclick = async () => {
        try { const r = await api('POST', '/api/b2b/catalog/add', { ids: $('#cIds', m.el).value }); m.close(); toast(`Додано: ${r.added}`); viewCatalog(); }
        catch (e) { toast(e.message, true); }
      };
    };
  }

  // ---------------------------------------------------------------- замовлення партнерів (бухгалтер)
  let ordFilter = { status: '', partner: '', q: '', from: '', to: '' };
  async function viewOrders(id) {
    if (id === 'new') return viewAdminSupplyForm(ordFilter.partner);
    if (id) return viewOrder(id);
    const qs = filterQs(ordFilter);
    const [{ rows, statuses, counts }, partners] = await Promise.all([api('GET', `/api/b2b/orders${qs ? `?${qs}` : ''}`), api('GET', '/api/b2b/partners')]);
    main.innerHTML = `
      <div class="head-row"><h2>Закупівлі партнерів</h2><div class="btn-row"><button class="btn" id="finGroup">Група «Фінансові питання»</button><a class="btn primary" href="#/b2borders/new">+ Закупівля для партнера</a></div></div>
      <div class="btn-row" style="margin-bottom:12px;flex-wrap:wrap">
        <button class="chip ${ordFilter.status ? '' : 'on'}" data-st="">Усі</button>
        ${Object.entries(statuses).map(([k, v]) => `<button class="chip ${ordFilter.status === k ? 'on' : ''}" data-st="${k}">${esc(v)}${counts[k] ? ` · ${counts[k]}` : ''}</button>`).join('')}
        <select id="oPartner" aria-label="Партнер"><option value="">Усі партнери</option>${partners.map((p) => `<option value="${p.id}" ${String(ordFilter.partner) === String(p.id) ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>
      </div>
      ${filterBar(ordFilter, { placeholder: '№, юрособа, № рахунку чи накладної…' })}
      ${bulkBar()}
      ${rows.length ? `<table class="list"><thead><tr>${selHead()}<th>№</th><th>Партнер</th><th class="hide-m">Дата</th><th class="r">Сума</th><th>Статус</th><th class="hide-m">Рахунок</th></tr></thead><tbody>
        ${rows.map((o) => `<tr class="click" data-o="${o.id}">
          ${selCell(o.id)}
          <td><b>${esc(o.number)}</b>${o.delivery === 'pickup' ? '<div><span class="badge info">🚗 самовивіз</span></div>' : o.delivery === 'warehouse' ? `<div><span class="badge info">🏬 на склад${o.crm_id || o.crm_ext ? ' · в LP-CRM' : ''}</span></div>` : ''}${o.delivery_req?.from === 'admin' ? '<div><span class="badge">⏳ чекає підтвердження партнера</span></div>' : o.delivery_req ? '<div><span class="badge warn">🔁 просить змінити отримання</span></div>' : ''}${o.reinvoice ? '<div><span class="badge warn">✏️ змінено — переробити рахунок</span></div>' : ''}</td>
          <td>${esc(o.partner)}<div class="small muted">${esc(o.status === 'confirm' ? 'юрособу обере партнер' : o.entity.split('\n')[0].split(',')[0])}</div></td>
          <td class="small hide-m">${esc(fmtDateTime(o.created_at))}</td>
          <td class="r"><b>${uah(o.total)}</b></td>
          <td>${statusBadge(o)}</td>
          <td class="small hide-m">${o.invoice_no ? `№ ${esc(o.invoice_no)}` : '—'}${o.files ? ` · 📎 ${o.files}` : ''}</td>
        </tr>`).join('')}</tbody></table>`
        : `<div class="card empty"><div class="big">Замовлень немає</div>${qs ? 'За цими фільтрами нічого не знайдено.' : 'Тут з’являться закупівлі, які оформлюють партнери.'}</div>`}`;
    wireFilterBar(ordFilter, () => viewOrders());
    $('#finGroup').onclick = () => groupModal('fin');
    const setSt = (status) => (id, note) => api('POST', `/api/b2b/orders/${id}/status`, { status, note });
    wireBulk([
      { key: 'paid', label: 'Оплачено (вручну)', ask: (n) => ({ title: `Оплачено вручну: ${n} закупівель`, text: 'Коментар піде в історію кожної закупівлі й партнеру в бот.', placeholder: PAID_NOTE_HINT }), run: setSt('paid') },
      { key: 'done', label: 'Завершено', run: setSt('done') },
      { key: 'cancelled', label: 'Скасувати', danger: true, confirm: (n) => `Скасувати ${n} закупівель?`, run: setSt('cancelled') },
      { key: 'del', label: 'Видалити в кошик', danger: true, confirm: (n) => `Перенести ${n} закупівель у кошик?`, run: (id) => api('DELETE', `/api/b2b/orders/${id}`) },
    ], { onDone: () => viewOrders(), confirmDanger });
    $$('[data-st]').forEach((b) => (b.onclick = () => { ordFilter.status = b.dataset.st; viewOrders(); }));
    $('#oPartner').onchange = (e) => { ordFilter.partner = e.target.value; viewOrders(); };
    $$('[data-o]').forEach((tr) => (tr.onclick = () => { location.hash = `#/b2borders/${tr.dataset.o}`; }));
  }

  // Таблиця товарів, де ціну й РРЦ можна змінити одразу (без «Змінити»): «Зберегти ціни» з'являється після правки.
  // Нова РРЦ без зміни ціни — ціна з тією ж знижкою від РРЦ.
  const fmtIn = (v) => String(Math.round(Number(v || 0) * 100) / 100).replace('.', ',');
  const numIn = (v) => { const x = parseFloat(String(v ?? '').replace(/\s/g, '').replace(',', '.')); return Number.isFinite(x) ? Math.round(x * 100) / 100 : NaN; };
  function priceTable(items, note = '') {
    const sum = (i) => Math.round(i.qty * i.price * 100) / 100;
    return `<table class="list"><thead><tr><th>Товар</th><th class="r">К-сть</th><th class="r">РРЦ</th><th class="r">Ціна</th><th class="r">Сума</th></tr></thead><tbody>
      ${items.map((i, n) => `<tr><td>${siteLink(i.site_url, esc(i.name))}${i.article ? `<div class="small muted">${esc(i.article)}</div>` : ''}${siteLine(i)}</td>
        <td class="r">${i.qty}</td>
        <td class="r"><input data-ir="${n}" inputmode="decimal" value="${fmtIn(i.rrp)}" style="width:96px;text-align:right" aria-label="РРЦ: ${esc(i.name)}"></td>
        <td class="r"><input data-ip="${n}" inputmode="decimal" value="${fmtIn(i.price)}" style="width:96px;text-align:right" aria-label="Ціна: ${esc(i.name)}"></td>
        <td class="r nowrap"><b data-is="${n}">${money(sum(i))}</b></td></tr>`).join('')}
      <tr><td colspan="4" class="r"><b>Разом (з ПДВ)</b></td><td class="r nowrap"><b id="ipTot">${uah(items.reduce((t, i) => t + sum(i), 0))}</b></td></tr></tbody></table>
      <div class="btn-row" id="ipBar" hidden style="margin-top:8px;align-items:center"><button class="btn primary" id="ipSave">Зберегти ціни</button><button class="btn" id="ipUndo">Скасувати</button></div>
      <div class="small muted" style="margin-top:6px">Ціну й РРЦ можна змінити прямо тут. Змінили РРЦ, а ціну ні — ціна перерахується з тією ж знижкою.${note ? ` ${note}` : ''}</div>`;
  }
  function wirePriceTable(items, save) {
    const cur = items.map((i) => ({ ...i }));
    const ip = (n) => $(`[data-ip="${n}"]`);
    const ir = (n) => $(`[data-ir="${n}"]`);
    const refresh = () => {
      let tot = 0;
      cur.forEach((r, n) => { const sm = Math.round(r.qty * r.price * 100) / 100; tot += sm; $(`[data-is="${n}"]`).textContent = money(sm); });
      $('#ipTot').textContent = uah(tot);
      $('#ipBar').hidden = !cur.some((r, n) => r.price !== items[n].price || r.rrp !== items[n].rrp);
    };
    cur.forEach((r, n) => {
      ir(n).onchange = () => {
        const v = numIn(ir(n).value);
        if (!(v >= 0)) { ir(n).value = fmtIn(r.rrp); return; }
        if (r.price === items[n].price && items[n].rrp > 0 && v !== items[n].rrp) { r.price = Math.round((items[n].price / items[n].rrp) * v * 100) / 100; ip(n).value = fmtIn(r.price); }
        r.rrp = v;
        refresh();
      };
      ip(n).onchange = () => { const v = numIn(ip(n).value); if (!(v >= 0)) { ip(n).value = fmtIn(r.price); return; } r.price = v; refresh(); };
    });
    $('#ipUndo').onclick = () => { cur.forEach((r, n) => { r.price = items[n].price; r.rrp = items[n].rrp; ip(n).value = fmtIn(r.price); ir(n).value = fmtIn(r.rrp); }); refresh(); };
    $('#ipSave').onclick = async (e) => {
      const b = e.currentTarget;
      b.disabled = true;
      try { if ((await save(cur)) === false) b.disabled = false; } catch (er) { toast(er.message, true); b.disabled = false; }
    };
  }

  async function viewOrder(id) {
    const d = await api('GET', `/api/b2b/orders/${id}`);
    if (d.order.kind === 'client') { location.hash = `#/b2bclients/${id}`; return; }
    const { order: o, items, files, history, partner, clients = [] } = d;
    const closed = o.status === 'cancelled';
    const siteOut = items.filter((i) => i.site_was === 0);
    const pkCouriers = o.delivery === 'pickup' && !closed ? await api('GET', `/api/b2b/partners/${o.partner_id}/couriers`).catch(() => []) : [];
    main.innerHTML = `
      <div class="head-row"><h2>${esc(o.number)} · ${esc(partner?.name || '')} ${statusBadge(o)}</h2><div class="btn-row"><a class="btn" href="#/b2borders">← До списку</a>${o.status === 'draft' ? '<button class="btn primary" id="oSendDraft">Відправити закупівлю</button>' : ''}${o.status === 'open' ? '<button class="btn primary" id="oForm">🧾 Сформувати закупівлю</button>' : ''}${['pay_wait', 'partial', 'paid', 'done'].includes(o.status) && !ro() ? '<button class="btn" id="oClaim">🛠 Брак / обмін</button>' : ''}${closed ? '' : '<button class="btn" id="oEdit">✏️ Змінити</button>'}<button class="btn danger" id="oDel">Видалити</button></div></div>
      ${cancelNote(o)}
      ${siteOut.length && ['invoice_wait', 'confirm'].includes(o.status) ? `<div class="alert warn" style="margin-bottom:12px"><b>Не було в наявності на сайті при замовленні:</b> ${siteOutNames(siteOut)}. Уточніть термін і повідомте партнера.</div>` : ''}
      ${o.delivery_req?.from === 'partner' ? `<div class="alert warn dr-req"><div>🔁 <b>Партнер просить змінити спосіб отримання:</b> ${deliveryReqText(o.delivery_req)}.
          ${deliveryReqMoney(o.delivery_req)}
          <div class="small">Зараз: «${esc(o.delivery_name || '')}». Запит: ${esc(o.delivery_req.by)}${o.delivery_req.at ? `, ${esc(fmtDateTime(o.delivery_req.at))}` : ''}. Зміна набере чинності лише після підтвердження${o.invoice_no ? '; якщо сума зміниться — закупівля отримає позначку «переробити рахунок/накладну»' : ''}.</div></div>
        ${ro() ? '' : '<div class="btn-row"><button class="btn primary" id="oDrOk">✅ Підтвердити зміну</button><button class="btn danger" id="oDrNo">Відхилити</button></div>'}</div>` : ''}
      ${o.delivery_req?.from === 'admin' ? `<div class="alert info dr-req"><div>⏳ <b>Чекає підтвердження партнера:</b> змінити спосіб отримання на ${deliveryReqText(o.delivery_req)}.
          ${deliveryReqMoney(o.delivery_req)}
          <div class="small">Запропонував ${esc(o.delivery_req.by)}${o.delivery_req.at ? `, ${esc(fmtDateTime(o.delivery_req.at))}` : ''}. Поки партнер не підтвердить, діє «${esc(o.delivery_name || '')}».</div></div>
        ${ro() ? '' : '<button class="btn sm" id="oDrWithdraw">Відкликати пропозицію</button>'}</div>` : ''}
      ${o.reinvoice ? `<div class="alert warn dr-req"><div>🔁 <b>Внесено зміни — потрібно переробити рахунок № ${esc(o.reinvoice)}</b>${o.paid_amount ? ` · оплачено ${uah(o.paid_amount)}${o.paid_amount < o.total - 0.004 ? `, <b>до доплати ${uah(o.total - o.paid_amount)}</b>` : ''}` : ''}
          <div class="small">${o.reinvoice_sent ? `Запит у «Фінансові питання» надіслано ${esc(fmtDateTime(o.reinvoice_sent))}.` : 'У «Фінансові питання» ще не надсилали — надішліть, коли закінчите зміни.'} Позначка зніметься, коли внесете новий № рахунку або додасте нові файли рахунку${o.waybill_no ? ' й накладної' : ''}.</div></div>
        ${ro() ? '' : `<div class="btn-row"><button class="btn ${o.reinvoice_sent ? '' : 'primary'}" id="oRiSend">${o.reinvoice_sent ? 'Надіслати запит ще раз' : '📨 Надіслати в «Фінансові питання»'}</button><button class="btn" id="oRiDone">✓ Перероблено</button></div>`}</div>` : ''}
      ${o.status === 'open' ? '<div class="alert info" style="margin-bottom:12px"><b>Відкрита закупівля</b> — сюди автоматично складаються замовлення клієнтів партнера без закупівлі. Сформуйте її («🧾 Сформувати закупівлю»): оберіть юрособу партнера й оплату — вона стане звичайною закупівлею «Очікує рахунок», а наступні замовлення без закупівлі підуть у нову відкриту.</div>' : ''}
      ${o.status === 'confirm' ? '<div class="alert warn" style="margin-bottom:12px"><b>Чекає підтвердження партнера</b> — закупівлю створили ми; партнер отримав її в кабінеті й у Telegram. Після підтвердження він обере юрособу, і в «Фінансові питання» піде запит рахунку. Склад ще можна змінити («✏️ Змінити»).</div>' : ''}
      ${o.status === 'draft' ? '<div class="alert warn" style="margin-bottom:12px"><b>Чернетка партнера</b> — команда партнера ще збирає товари. Відправити її (як від партнера) може керівник партнера або ви.</div>' : ''}
      <div class="form-page">
        <div class="form-stack">
          <div class="card">${closed || ro() ? itemsTable(items, { rrp: true }) : priceTable(items, o.status === 'open' ? 'Нові ціни перейдуть і в замовлення клієнтів цієї закупівлі.' : o.status === 'draft' ? 'Ціни в замовленнях клієнтів цієї чернетки теж оновляться.' : o.invoice_no ? `Рахунок № ${esc(o.invoice_no)} доведеться переробити.` : '')}</div>
          ${o.comment ? `<div class="card small"><b>Коментар:</b> ${esc(o.comment)}</div>` : ''}
          ${o.delivery === 'warehouse' && !closed ? `<div class="card form-stack"><h3>🏬 Відправка на склад партнера</h3>
            ${o.crm_id || o.crm_ext ? `<div>Передано в LP-CRM${o.crm_id ? `: № <b>${esc(o.crm_id)}</b>` : ` (код ${esc(o.crm_ext)})`}${o.crm_sent_at && !String(o.crm_sent_at).startsWith('sending') ? ` · ${esc(fmtDateTime(o.crm_sent_at))}` : ''}</div>${ro() ? '' : '<div class="btn-row"><button class="btn sm" id="oCrmLink">Змінити номер LP-CRM</button></div>'}`
              : o.status === 'confirm' ? '<div class="small muted">Передати в LP-CRM можна після підтвердження партнером.</div>'
                : `<div class="small">Уся закупівля піде одним замовленням у LP-CRM («Нові»), отримувач — склад партнера, ціни — партнера. Якщо замовлення в LP-CRM уже створено вручну — прив’яжіть його номер.</div><div class="btn-row"><button class="btn primary" id="oCrm">🚚 Додати в LP-CRM на відправку</button><button class="btn" id="oCrmLink">🔗 Прив’язати з LP-CRM</button></div>`}
          </div>` : ''}
          ${o.delivery === 'pickup' && !closed ? `<div class="card form-stack"><h3>🚗 Самовивіз зі складу</h3>
            ${o.crm_id || o.crm_ext ? `<div>Передано на склад (LP-CRM)${o.crm_id ? `: № <b>${esc(o.crm_id)}</b>` : ` (код ${esc(o.crm_ext)})`}${o.crm_sent_at && !String(o.crm_sent_at).startsWith('sending') ? ` · ${esc(fmtDateTime(o.crm_sent_at))}` : ''}</div><div class="small muted">Склад готує товар — партнер приїде забрати.</div>${ro() ? '' : '<div class="btn-row"><button class="btn sm" id="oCrmLink">Змінити номер LP-CRM</button></div>'}`
              : !o.invoice_no ? '<div class="small muted">Після рахунку закупівлю можна передати в LP-CRM, щоб склад підготував товар до приїзду партнера.</div>'
                : `<div class="small">Уся закупівля піде одним замовленням у LP-CRM («Нові») — склад підготує товар, партнер приїде забрати. Отримувач — хто забирає (або партнер, якщо ще не вказано), ціни — партнера, у коментарі — «САМОВИВІЗ», рахунок, хто забирає і стан оплати.</div>
                  ${o.pickup_by ? '' : '<div class="alert warn small">Партнер ще не вказав, хто забирає, — можна передати й так (у коментарі буде «уточніть у партнера») або вписати нижче.</div>'}
                  <div class="btn-row"><button class="btn primary" id="oCrm">📦 Передати на склад (LP-CRM)</button><button class="btn" id="oCrmLink">🔗 Прив’язати з LP-CRM</button></div>`}
          </div>
          ${pickupCard(o, { editable: !ro(), couriers: pkCouriers })}` : ''}
          <div class="card form-stack">
            <h3>Платник (юрособа партнера)</h3>
            <div class="small" style="white-space:pre-line" id="oEnt">${esc(o.entity || (o.status === 'confirm' ? 'Партнер обере юрособу при підтвердженні.' : '—'))}</div>
            ${closed || o.status === 'open' || o.crm_id || o.crm_ext ? `<div class="small"><b>Отримання:</b> ${esc(o.delivery_name || '')}</div>` : `<label class="f"><span>Отримання</span>
              <select id="oDeliv">${[['np', 'Відправка клієнтам (Нова пошта)'], ['pickup', '🚗 Самовивіз — партнер забирає всю закупівлю'], ['warehouse', '🏬 На склад партнера (уся закупівля — Новою поштою)']].map(([k, v]) => `<option value="${k}" ${o.delivery === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>`}
            ${o.delivery === 'warehouse' && o.ship_to ? `<div class="small"><b>Склад партнера:</b> ${esc([o.ship_to.name, phoneFmt(o.ship_to.phone), o.ship_to.address].filter(Boolean).join(', '))}${closed || o.crm_id || o.crm_ext ? '' : ' <button type="button" class="btn sm" id="oShipEd">Змінити</button>'}</div>` : ''}
            <div class="btn-row"><button class="btn sm" id="oCopy">Скопіювати реквізити</button></div>
          </div>
          ${clients.length ? `<div class="card form-stack"><h3>Замовлення клієнтів із цієї закупівлі</h3>
            ${clients.map((x) => `<a class="small" href="#/b2bclients/${x.id}">${esc(x.number)} · ${esc(x.client_name)} · ${uah(x.total)} · ${esc(x.status_name)}${x.restock_state === 'done' ? ' · ↩ товар повернуто в закупівлю' : x.restock_state === 'wait' ? ' · 📦 повернулось на склад' : ''}</a>`).join('')}
            <table class="list"><thead><tr><th>Товар</th><th class="r">Закуплено</th><th class="r">Розписано</th><th class="r">Залишок</th></tr></thead><tbody>
              ${d.left.map((r) => `<tr class="${r.restocked ? 'rs-row' : ''}"><td>${esc(r.name)}</td><td class="r">${r.qty}</td><td class="r">${r.used}${r.restocked ? `<div class="small rs-note" title="Повернуто в закупівлю після відмови клієнта — знову можна відправити">↩ ${r.restocked} повернуто</div>` : ''}</td><td class="r"><b>${r.left}</b></td></tr>`).join('')}</tbody></table></div>` : ''}
        </div>
        <div class="form-stack">
          <form class="card form-stack" id="oAcc">
            <h3>Рахунок і накладна</h3>
            <div class="grid2"><label class="f"><span>№ рахунку</span><input name="invoice_no" value="${esc(o.invoice_no)}" ${closed ? 'disabled' : ''}></label>
              <label class="f"><span>Дата рахунку</span><input name="invoice_date" type="date" value="${esc(o.invoice_date)}" ${closed ? 'disabled' : ''}></label></div>
            <div class="grid2"><label class="f"><span>№ накладної</span><input name="waybill_no" value="${esc(o.waybill_no)}" ${closed ? 'disabled' : ''}></label>
              <label class="f"><span>Дата накладної</span><input name="waybill_date" type="date" value="${esc(o.waybill_date || '')}" ${closed ? 'disabled' : ''}></label></div>
            <div class="grid2"><label class="f"><span>Постачальник (наша юрособа)</span><input name="seller" value="${esc(o.seller || '')}" placeholder="заповнюється з PDF рахунку / накладної" ${closed ? 'disabled' : ''}></label>
              <label class="f"><span>ЄДРПОУ / ІПН постачальника</span><input name="seller_code" inputmode="numeric" value="${esc(o.seller_code || '')}" ${closed ? 'disabled' : ''}></label></div>
            ${closed ? '' : '<div class="btn-row"><button class="btn primary">Зберегти</button></div><div class="small muted">Після збереження номера рахунку статус стає «Очікує оплату», а партнер отримує сповіщення.</div>'}
          </form>
          <div class="card form-stack">
            <h3>Файли</h3>
            ${files.length ? files.map((f) => `<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
              <a class="btn sm" href="/api/b2b/files/${f.id}" target="_blank" rel="noopener">📎 ${esc(f.kind_name)}: ${esc(f.name)}</a>
              <span class="small muted">${fileSize(f.size)} · ${esc(fmtDateTime(f.created_at))}</span>
              <button class="btn sm danger" data-fdel="${f.id}" aria-label="Видалити файл">✕</button></div>`).join('') : '<div class="small muted">Файлів ще немає.</div>'}
            ${closed ? '' : `<div class="btn-row">
              <label class="btn sm">+ Рахунок (файл)<input type="file" data-up="invoice" hidden></label>
              <label class="btn sm">+ Накладна (файл)<input type="file" data-up="waybill" hidden></label></div>
              <div class="small muted">PDF, Word, Excel або фото до 5 МБ. Рахунки й накладні зберігаються постійно, інші файли — 30 днів; партнер бачить і може завантажити їх.</div>`}
          </div>
          <div class="card form-stack">
            <h3>Статус</h3>
            <div class="btn-row" style="flex-wrap:wrap">
              ${['invoice_wait', 'pay_wait', 'partial'].includes(o.status) ? '<button class="btn primary" data-set="paid">Оплачено (вручну)</button>' : ''}
              ${o.status === 'partial' ? '<button class="btn" data-set="pay_wait">Зняти часткову оплату</button>' : ''}
              ${['paid'].includes(o.status) ? '<button class="btn primary" data-set="done">Завершено</button><button class="btn" data-set="pay_wait">Скасувати «Оплачено»</button>' : ''}
              ${['pay_wait', 'partial', 'paid', 'done'].includes(o.status) ? '<button class="btn" id="oCheckPay">Перевірити оплату (Opendatabot)</button>' : ''}
              ${o.status === 'done' ? '<button class="btn" data-set="paid">Повернути «Оплачено»</button>' : ''}
              ${closed ? '' : '<button class="btn danger" data-set="cancelled">Скасувати замовлення</button>'}
            </div>
            ${o.status === 'partial' ? `<div class="alert info small">Отримано ${uah(o.paid_amount)} з ${uah(o.total)} — <b>ще до оплати ${uah(o.due)}</b></div>` : ''}
            ${o.pay_terms === 'postpay' ? `<div class="small">⏳ <b>Відстрочка оплати ${o.pay_days} дн.</b>${o.due_date ? ` — оплатити до <b>${esc(fmtDay(o.due_date))}</b>` : ' — строк рахується від дати рахунку'}${o.overdue ? ` <span class="badge bad">прострочено ${o.overdue} дн.</span>` : ''}</div>` : ''}
            ${o.paid_at ? `<div class="small">Оплата: ${esc(fmtDateTime(o.paid_at))}${o.paid_by && o.paid_by !== 'Opendatabot' ? ` · позначив(ла) ${esc(o.paid_by)}` : ' · Opendatabot'}</div>` : ''}
            ${o.paid_note ? `<div class="alert info small">💬 <b>Оплачено вручну:</b> ${esc(o.paid_note)}</div>` : ''}
          </div>
          ${['pay_wait', 'partial', 'paid', 'done'].includes(o.status) ? '<div class="card form-stack" id="oPays"><h3>Платежі (Opendatabot)</h3><div class="small muted">Завантаження…</div></div>' : ''}
          ${historyCard(history)}
        </div>
      </div>`;
    $('#oCopy').onclick = async () => { try { await navigator.clipboard.writeText(o.entity); toast('Реквізити скопійовано'); } catch { toast('Не вдалося скопіювати', true); } };
    $('#oAcc').onsubmit = async (e) => {
      e.preventDefault();
      try { await api('PUT', `/api/b2b/orders/${o.id}`, Object.fromEntries(new FormData(e.target))); toast('Збережено'); viewOrder(o.id); } catch (er) { toast(er.message, true); }
    };
    $$('[data-up]').forEach((inp) => (inp.onchange = async () => {
      const file = inp.files[0];
      if (!file) return;
      try { const r = await uploadFile(`/api/b2b/orders/${o.id}/files?kind=${inp.dataset.up}`, file); toast(r.toGroup ? 'Файл додано й надіслано в Telegram-групу партнера' : 'Файл додано'); viewOrder(o.id); } catch (er) { toast(er.message, true); }
    }));
    $('#oDel').onclick = async () => {
      if (!(await confirmDanger(`Видалити закупівлю ${o.number}?`, 'Закупівля піде в «Кошик» (видно, хто видалив; можна відновити). Партнер побачить її в своєму кошику.', 'Видалити закупівлю'))) return;
      try { await api('DELETE', `/api/b2b/orders/${o.id}`); toast('Закупівлю перенесено в кошик'); location.hash = '#/b2borders'; } catch (er) { toast(er.message, true); }
    };
    $('#oEdit') && ($('#oEdit').onclick = () => editSupply(o, items));
    if ($('#oClaim')) $('#oClaim').onclick = () => ctx.openClaimForm(o.id, { admin: true }).catch((e) => toast(e.message, true));
    if (!closed && !ro()) wirePriceTable(items, async (rows) => {
      if (o.invoice_no && ['pay_wait', 'partial', 'paid', 'done'].includes(o.status)
        && !(await confirmDanger(`Змінити ціни в закупівлі з рахунком № ${o.invoice_no}?`, 'Рахунок доведеться переробити: бухгалтер отримає запит у «Фінансові питання», партнер — сповіщення.', 'Зберегти ціни'))) return false;
      const r = await api('PUT', `/api/b2b/orders/${o.id}/edit`, { items: rows.map((x) => ({ product_id: x.product_id, qty: x.qty, price: x.price, rrp: x.rrp })) });
      toast(!r.changed ? 'Змін немає' : r.reinvoice ? 'Ціни збережено — закупівля позначена «переробити рахунок/накладну»' : 'Ціни збережено, партнеру надіслано сповіщення');
      viewOrder(o.id);
    });
    $$('[data-fdel]').forEach((b) => (b.onclick = async () => {
      if (!(await confirmDanger('Видалити файл?', 'Партнер більше не зможе його завантажити.', 'Видалити'))) return;
      try { await api('DELETE', `/api/b2b/files/${b.dataset.fdel}`); toast('Видалено'); viewOrder(o.id); } catch (er) { toast(er.message, true); }
    }));
    if ($('#oPays')) loadPays(o);
    if ($('#oForm')) $('#oForm').onclick = async () => {
      let opt;
      try { opt = await api('GET', `/api/b2b/orders/${o.id}/edit-options`); } catch (er) { toast(er.message, true); return; }
      if (!opt.entities.length) {
        modal('Немає юросіб партнера', `<div class="small">У «${esc(partner?.name || '')}» ще немає жодної юрособи — рахунок нема на кого виставити. Попросіть партнера додати юрособу в кабінеті («Мої юрособи»), тоді сформуйте закупівлю.</div>`, { footer: '<button class="btn primary" data-close>Зрозуміло</button>' });
        return;
      }
      const m = modal(`Сформувати ${o.number}`, `<form id="fmF" class="form-stack">
          <div class="small">${items.length} поз. на <b>${uah(o.total)}</b> — із замовлень клієнтів без закупівлі.</div>
          <label class="f"><span>Юрособа партнера (на неї рахунок)</span><select name="entity_id">${opt.entities.map((e) => `<option value="${e.id}" ${e.id === opt.default_entity ? 'selected' : ''}>${esc(e.name)} · ${esc(e.code)}</option>`).join('')}</select></label>
          <label class="check"><input type="radio" name="pay_terms" value="prepay" checked> Передоплата</label>
          <label class="check"><input type="radio" name="pay_terms" value="postpay"> Відстрочка оплати</label>
          <label class="f" id="fmDays" hidden><span>Днів від дати рахунку</span><input name="pay_days" type="number" min="1" max="90" value="${opt.postpay_days || 14}" style="max-width:120px"></label>
          <label class="f"><span>Коментар</span><textarea name="comment" rows="2" maxlength="1000">${esc(o.comment || '')}</textarea></label>
          <div class="small muted">Закупівля стане «Очікує рахунок»: партнеру — сповіщення (особисто й у групу), у «Фінансові питання» — запит рахунку.</div>
        </form>`, { footer: '<button class="btn" data-close>Скасувати</button><button class="btn primary" id="fmOk">Сформувати закупівлю</button>' });
      $$('[name=pay_terms]', m.el).forEach((r) => (r.onchange = () => { $('#fmDays', m.el).hidden = r.value !== 'postpay' || !r.checked; }));
      $('#fmOk', m.el).onclick = async (e) => {
        e.currentTarget.disabled = true;
        try { const r = await api('POST', `/api/b2b/orders/${o.id}/form`, Object.fromEntries(new FormData($('#fmF', m.el)))); m.close(); toast(`Закупівлю ${r.number} сформовано — чекає рахунок`); viewOrder(o.id); }
        catch (er) { toast(er.message, true); e.target.closest('button').disabled = false; }
      };
    };
    if ($('#oSendDraft')) $('#oSendDraft').onclick = async () => {
      if (!(await confirmDanger(`Відправити чернетку ${o.number}?`, 'Вона стане закупівлею «Очікує рахунок»: прийдуть сповіщення, у «Фінансових питаннях» — запит рахунку.', 'Відправити закупівлю'))) return;
      try { await api('POST', `/api/b2b/orders/${o.id}/send`); toast('Закупівлю відправлено'); viewOrder(o.id); } catch (er) { toast(er.message, true); }
    };
    // Склад партнера (отримувач, телефон, відділення) — для «на склад партнера».
    const shipForm = (cur) => new Promise((resolve) => {
      const m = modal('Склад партнера', `<form id="shF" class="form-stack">
          <label class="f"><span>Отримувач (ПІБ)</span><input name="name" value="${esc(cur?.name || '')}" required></label>
          <label class="f"><span>Телефон</span><input name="phone" value="${esc(cur?.phone || '')}" inputmode="tel" required></label>
          <label class="f"><span>Місто й відділення Нової пошти</span><input name="address" value="${esc(cur?.address || '')}" required></label></form>`,
      { footer: '<button class="btn" data-close>Скасувати</button><button class="btn primary" id="shOk">Зберегти склад</button>' });
      let done = false;
      $('#shOk', m.el).onclick = () => { done = true; const d = Object.fromEntries(new FormData($('#shF', m.el))); m.close(); resolve(d); };
      new MutationObserver((_, obs) => { if (!document.contains(m.el)) { obs.disconnect(); if (!done) resolve(null); } }).observe(document.body, { childList: true });
    });
    // Закупівля в роботі — зміна йде партнеру на підтвердження (ціни можуть змінитися); чернетка чи завершена — одразу.
    const setDelivery = async (delivery, ship_to) => {
      try {
        const r = await api('POST', `/api/b2b/orders/${o.id}/delivery`, { delivery, ship_to });
        toast(r.pending ? 'Партнер отримав пропозицію — спосіб зміниться після його підтвердження' : 'Спосіб отримання змінено — партнеру надіслано повідомлення');
        viewOrder(o.id);
      }
      catch (er) { toast(er.message, true); if ($('#oDeliv')) $('#oDeliv').value = o.delivery; }
    };
    if ($('#oRiSend')) $('#oRiSend').onclick = async (e) => {
      const btn = e.currentTarget;
      const label = btn.textContent;
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner"></span> Надсилаю у «Фінансові питання»…';
      try { await api('POST', `/api/b2b/orders/${o.id}/reinvoice-request`); toast('Запит надіслано у «Фінансові питання»'); viewOrder(o.id); }
      catch (er) { toast(`Не надіслано: ${er.message}`, true); btn.disabled = false; btn.textContent = label; }
    };
    if ($('#oRiDone')) $('#oRiDone').onclick = async () => {
      if (!(await confirmDanger('Рахунок і накладну перероблено?', 'Позначку «переробити рахунок/накладну» буде знято. Якщо номер рахунку новий — просто внесіть його в «Рахунок і накладна», позначка зніметься сама.', 'Так, перероблено'))) return;
      try { await api('POST', `/api/b2b/orders/${o.id}/reinvoice-done`); toast('Позначку знято'); viewOrder(o.id); } catch (er) { toast(er.message, true); }
    };
    if ($('#oDrWithdraw')) $('#oDrWithdraw').onclick = async () => {
      try { await api('DELETE', `/api/b2b/orders/${o.id}/delivery-request`); toast('Пропозицію відкликано'); viewOrder(o.id); } catch (er) { toast(er.message, true); }
    };
    if ($('#oDrOk')) $('#oDrOk').onclick = async (e) => {
      e.currentTarget.disabled = true;
      try { await api('POST', `/api/b2b/orders/${o.id}/delivery-request`, { ok: true }); toast('Зміну підтверджено — партнеру надіслано повідомлення'); } catch (er) { toast(er.message, true); }
      viewOrder(o.id);
    };
    if ($('#oDrNo')) $('#oDrNo').onclick = async () => {
      const note = await askCancel(`Відхилити запит партнера — ${o.number}?`, `Спосіб отримання лишиться «${esc(o.delivery_name || '')}». Партнер отримає сповіщення.`, { verb: 'Відхилити запит', keep: 'Не відхиляти', reasons: ['Закупівлю вже зібрано на відправку', 'Немає можливості видати зі складу', 'Уточніть дані отримувача'] });
      if (note === null) return;
      try { await api('POST', `/api/b2b/orders/${o.id}/delivery-request`, { ok: false, note }); toast('Запит відхилено — партнеру надіслано повідомлення'); viewOrder(o.id); } catch (er) { toast(er.message, true); }
    };
    if ($('#oDeliv')) $('#oDeliv').onchange = async (e) => {
      if (e.target.value !== 'warehouse') return setDelivery(e.target.value);
      const opts = await api('GET', `/api/b2b/partners/${o.partner_id}/supply-options`).catch(() => null);
      const ship = await shipForm(opts?.partner?.warehouse);
      if (!ship) { e.target.value = o.delivery; return; }
      return setDelivery('warehouse', ship);
    };
    if ($('#oShipEd')) $('#oShipEd').onclick = async () => { const ship = await shipForm(o.ship_to); if (ship) setDelivery('warehouse', ship); };
    if (o.delivery === 'pickup' && !closed) wirePickupCard(o, `/api/b2b/orders/${o.id}/pickup`, () => viewOrder(o.id), pkCouriers);
    if ($('#oCrm')) $('#oCrm').onclick = async (e) => {
      const unpaid = !['paid', 'done'].includes(o.status) && o.pay_terms !== 'postpay';
      const pk = o.delivery === 'pickup';
      if (!(await confirmDanger(pk ? `Передати ${o.number} на склад (LP-CRM)?` : `Додати ${o.number} у LP-CRM на відправку?`, `Одне замовлення в «Нові» на ${esc(uah(o.total))}: ${pk ? `самовивіз — ${esc(partner?.name || 'партнер')} забирає зі складу${o.pickup_by ? ` (${esc(o.pickup_by.name)}, ${esc(o.pickup_by.phone)})` : ''}` : esc([o.ship_to?.name, o.ship_to?.address].filter(Boolean).join(', '))}.${unpaid ? ' <b>Закупівля ще не оплачена.</b>' : ''}`, pk ? 'Передати на склад' : 'Додати в LP-CRM'))) return;
      const b = e.target.closest("button");
      b.disabled = true;
      try { const r = await api('POST', `/api/b2b/orders/${o.id}/crm`); toast(r.crm_id ? `Додано в LP-CRM: № ${r.crm_id}` : 'Додано в LP-CRM'); viewOrder(o.id); }
      catch (er) { toast(er.message, true); b.disabled = false; }
    };
    if ($('#oCrmLink')) $('#oCrmLink').onclick = () => {
      const cur = o.crm_id || o.crm_ext || '';
      const m = modal(cur ? `Номер LP-CRM для ${o.number}` : `Прив’язати ${o.number} до замовлення LP-CRM`, `<form class="form-stack" id="oCrmLinkF">
          <label class="f"><span>Номер замовлення в LP-CRM (або його код)</span><input name="crm" inputmode="numeric" value="${esc(cur)}" placeholder="115197" autocomplete="off"></label>
          <div class="small muted">Для замовлення, яке вже створили в LP-CRM вручну: нове в LP-CRM не створюється, закупівля просто позначається переданою.${cur ? ' Порожнє поле — відв’язати.' : ' Партнер отримає сповіщення, що закупівлю передано.'}</div></form>`,
      { footer: '<button class="btn" data-close>Скасувати</button><button class="btn primary" id="oCrmLinkGo">Зберегти</button>' });
      $('#oCrmLinkGo', m.el).onclick = async (ev) => {
        const v = $('#oCrmLinkF', m.el).crm.value.trim();
        if (!v && !cur) return toast('Вкажіть номер замовлення LP-CRM.', true);
        ev.target.disabled = true;
        try { await api('PUT', `/api/b2b/orders/${o.id}/crm-link`, { crm_id: v }); m.close(); toast(v ? `Прив’язано: LP-CRM № ${v}` : 'Відв’язано від LP-CRM'); viewOrder(o.id); }
        catch (er) { toast(er.message, true); ev.target.disabled = false; }
      };
    };
    if ($('#oCheckPay')) $('#oCheckPay').onclick = () => checkPay(o);
    $$('[data-set]').forEach((b) => (b.onclick = async () => {
      const st = b.dataset.set;
      if (st === 'pay_wait' && !(await confirmDanger(o.status === 'partial' ? 'Зняти часткову оплату?' : 'Скасувати статус «Оплачено»?', 'Платежі Opendatabot відв’яжуться від закупівлі й більше не зараховуватимуться в неї автоматично.', 'Так, зняти оплату'))) return;
      let note;
      if (st === 'cancelled') { note = await askCancel(`Скасувати ${o.number}?`, 'Партнер отримає сповіщення.'); if (note === null) return; }
      if (st === 'paid' && o.status !== 'done') {
        note = await askNote(`Оплачено вручну: ${o.number}`, `${o.invoice_no ? '' : 'Рахунку немає — це нормально, якщо оплати не буде (гарантія, взаємозалік). '}Коментар піде в історію й партнеру в бот.`, { verb: 'Позначити «Оплачено»', placeholder: PAID_NOTE_HINT });
        if (note === null) return;
      }
      try { await api('POST', `/api/b2b/orders/${o.id}/status`, { status: st, note }); toast('Статус змінено'); viewOrder(o.id); } catch (er) { toast(er.message, true); }
    }));
  }


  // Платежі закупівлі: зараховані (можна відв'язати, якщо Opendatabot помилився) і можливі (від цієї юрособи або
  // ті, де Opendatabot не зміг вибрати закупівлю) — «Зарахувати».
  async function loadPays(o) {
    const box = $('#oPays');
    try {
      const d = await api('GET', `/api/b2b/orders/${o.id}/payments`);
      const row = (t, btn) => `<tr><td class="small nowrap">${esc(fmtDateTime(t.date))}</td><td class="r nowrap"><b>${uah(t.amount)}</b></td>
        <td class="small">${esc(t.payer_name || t.payer_code)}<div class="muted">${esc(t.purpose)}</div></td><td>${btn}</td></tr>`;
      const canAdd = ['pay_wait', 'partial', 'paid'].includes(d.status);
      box.innerHTML = `<h3>Платежі (Opendatabot)</h3>
        ${d.linked.length ? `<table class="list"><tbody>${d.linked.map((t) => row(t, `<span class="small muted">${t.auto ? 'авто' : 'вручну'}</span> <button class="btn sm danger" data-unpay="${esc(t.tx_id)}">Відв’язати</button>`)).join('')}</tbody></table>`
          : '<div class="small muted">Платежів ще не зараховано. Opendatabot зараховує їх автоматично: платник — ця юрособа, сума не більша за залишок.</div>'}
        ${canAdd && d.possible.length ? `<h4 style="margin:8px 0 4px">Можливо, це оплата за цією закупівлею</h4>
          <table class="list"><tbody>${d.possible.map((t) => row(t, `${t.hint ? '<span class="badge info">№ рахунку</span> ' : ''}<button class="btn sm" data-pay="${esc(t.tx_id)}">Зарахувати</button>`)).join('')}</tbody></table>` : ''}`;
      $$('[data-pay]', box).forEach((b) => (b.onclick = async () => {
        try { await api('POST', `/api/b2b/orders/${o.id}/payments`, { tx_id: b.dataset.pay }); toast('Платіж зараховано'); viewOrder(o.id); } catch (er) { toast(er.message, true); }
      }));
      $$('[data-unpay]', box).forEach((b) => (b.onclick = async () => {
        if (!(await confirmDanger('Відв’язати платіж?', 'Він більше не зараховуватиметься в цю закупівлю; статус оплати перерахується.', 'Відв’язати'))) return;
        try { await api('DELETE', `/api/b2b/orders/${o.id}/payments/${encodeURIComponent(b.dataset.unpay)}`); toast('Платіж відв’язано'); viewOrder(o.id); } catch (er) { toast(er.message, true); }
      }));
    } catch (er) { box.innerHTML = `<h3>Платежі (Opendatabot)</h3><div class="small muted">${esc(er.message)}</div>`; }
  }

  // «Перевірити оплату»: свіжі платежі з Opendatabot і висновок — чи підтверджена оплата цієї закупівлі.
  async function checkPay(o) {
    const btn = $('#oCheckPay');
    btn.disabled = true;
    btn.textContent = 'Перевіряю…';
    let d;
    try { d = await api('POST', `/api/b2b/orders/${o.id}/check-pay`); } catch (er) { toast(er.message, true); btn.disabled = false; btn.textContent = 'Перевірити оплату (Opendatabot)'; return; }
    const manualPaid = ['paid', 'done'].includes(d.status) && d.paid_by && d.paid_by !== 'Opendatabot';
    const VERDICT = {
      confirmed: ['ok', `✅ Оплату підтверджено Opendatabot: ${uah(d.paid)} з ${uah(d.total)}.`],
      partial: ['info', `💳 За Opendatabot оплачено частково: ${uah(d.paid)} з ${uah(d.total)}, ще ${uah(d.due)}.`],
      maybe: ['warn', `Від цієї юрособи є платежі, ще не зараховані в закупівлю — перевірте нижче і натисніть «Зарахувати», якщо це оплата.`],
      none: ['bad', `Opendatabot не бачив платежів від юрособи закупівлі (код ${esc(d.code || '—')}) за останні 120 днів після рахунку.${manualPaid ? ' Статус «Оплачено» поставлено вручну — якщо грошей не було, скасуйте його.' : ''}`],
    };
    const [cls, text] = VERDICT[d.verdict];
    const row = (t, extra) => `<tr><td class="small nowrap">${esc(fmtDateTime(t.date))}</td><td class="r nowrap"><b>${uah(t.amount)}</b></td>
      <td class="small">${esc(t.payer_name)}<div class="muted">${esc(t.purpose)}</div></td><td class="small">${extra}</td></tr>`;
    const m = modal(`Оплата ${o.number}`, `<div class="alert ${cls}">${text}</div>
      ${d.added ? `<div class="small muted">Щойно отримано нових платежів з Opendatabot: ${d.added}.</div>` : ''}
      ${d.linked.length ? `<h4 style="margin:12px 0 4px">Зараховані платежі</h4><table class="list"><tbody>${d.linked.map((t) => row(t, '')).join('')}</tbody></table>` : ''}
      ${d.others.length ? `<h4 style="margin:12px 0 4px">Інші платежі цієї юрособи (120 днів)</h4><table class="list"><tbody>${d.others.map((t) => row(t,
        t.order ? `у ${esc(t.order)}` : `${t.hint ? '<span class="badge info">№ рахунку</span> ' : ''}${t.before ? '<span class="muted">до рахунку</span> ' : ''}<button class="btn sm" data-cpay="${esc(t.tx_id)}">Зарахувати</button>`)).join('')}</tbody></table>` : ''}
      <div class="btn-row" style="margin-top:12px">${manualPaid && d.verdict !== 'confirmed' ? '<button class="btn danger" id="cpUnpaid">Скасувати «Оплачено»</button>' : ''}<button class="btn" id="cpClose">Закрити</button></div>`, { wide: true });
    $('#cpClose', m.el).onclick = () => { m.close(); viewOrder(o.id); };
    if ($('#cpUnpaid', m.el)) $('#cpUnpaid', m.el).onclick = async () => {
      try { await api('POST', `/api/b2b/orders/${o.id}/status`, { status: 'pay_wait' }); m.close(); toast('Статус «Оплачено» скасовано'); viewOrder(o.id); } catch (er) { toast(er.message, true); }
    };
    $$('[data-cpay]', m.el).forEach((b) => (b.onclick = async () => {
      try { await api('POST', `/api/b2b/orders/${o.id}/payments`, { tx_id: b.dataset.cpay }); m.close(); toast('Платіж зараховано'); viewOrder(o.id); } catch (er) { toast(er.message, true); }
    }));
  }

  // ---------------------------------------------------------------- замовлення клієнтів партнерів
  let clFilter = { view: '', partner: '', q: '', from: '', to: '', pay: '', crm_status: '' };
  const VIEWS = { '': 'Усі', urgent: '🔥 Термінові', restock: '📦 Повернулись на склад', new: 'Нові', crm: 'Передані в CRM', done: '✅ Завершені', returned: '↩️ Повернуто', nosupply: 'Без закупівлі', cancelled: 'Скасовані' };
  async function viewClients(id) {
    if (id === 'restock') { clFilter.view = 'restock'; location.hash = '#/b2bclients'; return; } // з «Потребує дій»
    if (id) return viewClient(id);
    const qs = filterQs(clFilter);
    const [{ rows, counts, crm, crm_statuses: crmSts = [] }, partners, cfg] = await Promise.all([
      api('GET', `/api/b2b/clients${qs ? `?${qs}` : ''}`), api('GET', '/api/b2b/partners'), api('GET', '/api/b2b/crm-settings'),
    ]);
    main.innerHTML = `
      <div class="head-row"><h2>Замовлення клієнтів</h2><div class="btn-row"><button class="btn" id="clLabels">Група маркувань</button><button class="btn" id="clRepair">Група «Ремонт»</button><button class="btn" id="clCfg">Налаштування CRM</button></div></div>
      <div class="alert ${crm ? 'info' : 'warn'}" style="margin-bottom:12px">${crm
        ? `Кнопка «Додати в CRM» створює замовлення в LP-CRM (відділ ID ${esc(cfg.office)}, ціни партнера, вкладка «Нові»).`
        : 'Передача в LP-CRM вимкнена: поки ключ не має дозволу на addNewOrder, створюйте замовлення в CRM вручну і вписуйте його номер — партнер бачитиме статус. Увімкнути — «Налаштування CRM».'}</div>
      <div class="btn-row" style="margin-bottom:12px;flex-wrap:wrap">
        ${Object.entries(VIEWS).filter(([k]) => !['urgent', 'restock'].includes(k) || counts[k] || clFilter.view === k).map(([k, v]) => `<button class="chip ${clFilter.view === k ? 'on' : ''} ${k === 'urgent' ? 'chip-urgent' : ''}" data-v="${k}">${esc(v)}${k && counts[k] ? ` · ${counts[k]}` : ''}</button>`).join('')}
        <select id="clPartner" aria-label="Партнер"><option value="">Усі партнери</option>${partners.map((p) => `<option value="${p.id}" ${String(clFilter.partner) === String(p.id) ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>
        ${crmStatusSelect(crmSts, clFilter.crm_status)}
      </div>
      ${filterBar(clFilter, { pay: true })}
      ${bulkBar()}
      ${rows.length ? `<table class="list"><thead><tr>${selHead()}<th>№</th><th>Партнер / клієнт</th><th class="r">Сума</th><th>Статус</th><th class="hide-m">Оплата</th><th>Статус LP-CRM</th></tr></thead><tbody>
        ${rows.map((o) => `<tr class="click ${o.pending ? 'row-info' : ((o.no_supply && o.pay !== 'paid') || (o.np && !o.ttn)) && o.status !== 'cancelled' ? 'row-bad' : ''} ${urgentRow(o)}" data-o="${o.id}">
          ${selCell(o.id)}
          <td><b>${esc(o.number)}</b>${urgentBadge(o) ? `<div>${urgentBadge(o)}</div>` : ''}<div>${supplyMark(o)}</div>${o.pending ? '<div><span class="badge info">🔵 чекає підтвердження партнера</span></div>' : ''}<div class="small muted hide-m">${esc(fmtDateTime(o.created_at))}</div></td>
          <td>${esc(o.partner)}<div class="small">${esc(o.client_name)} · ${telLink(o.client_phone, phoneFmt(o.client_phone))}</div><div class="small muted">${o.ttn ? `ТТН ${esc(o.ttn)} · ` : ''}${o.labels ? `📎 маркування: ${o.labels}` : (o.status === 'new' ? '<span class="badge bad">без маркування</span>' : '')}${o.files > (o.labels || 0) ? ` · 📄 документів: ${o.files - (o.labels || 0)}` : ''}</div></td>
          <td class="r"><b>${uah(o.total)}</b></td>
          <td>${statusBadge(o)}</td>
          <td class="hide-m">${payBadge(o)}</td>
          <td>${crmCell(o)}</td>
        </tr>`).join('')}</tbody></table>`
        : `<div class="card empty"><div class="big">Замовлень немає</div>${qs ? 'За цими фільтрами нічого не знайдено.' : 'Тут з’являться замовлення, які партнери оформлюють для своїх клієнтів.'}</div>`}`;
    wireFilterBar(clFilter, () => viewClients());
    const byId = new Map(rows.map((r) => [r.id, r]));
    wireBulk([
      ...(crm ? [{ key: 'crm', label: 'Додати в CRM', confirm: (n) => `Передати ${n} замовлень у LP-CRM?`,
        run: (id) => { const o = byId.get(id); if (o.status !== 'new') throw new Error(o.status === 'crm' ? 'вже в CRM' : 'скасовано'); if (o.pending) throw new Error('чекає підтвердження партнера'); return api('POST', `/api/b2b/clients/${id}/crm`); } }] : []),
      { key: 'paid', label: 'Оплачено (без закупівлі)', ask: (n) => ({ title: `Оплачено вручну: ${n} замовлень`, text: 'Замовлення вийдуть із відкритої закупівлі, і рахунок на ці товари партнеру вже не прийде. Коментар піде в історію кожного замовлення й партнеру в бот.', placeholder: PAID_NOTE_HINT }),
        run: (id, note) => { if (!byId.get(id).no_supply) throw new Error('оплата — за закупівлею'); return api('POST', `/api/b2b/clients/${id}/paid`, { paid: true, note }); } },
      { key: 'cancel', label: 'Скасувати', danger: true, confirm: (n) => `Скасувати ${n} замовлень? Ті, що вже в LP-CRM, скасуйте там вручну.`, run: (id) => api('POST', `/api/b2b/clients/${id}/cancel`) },
      { key: 'del', label: 'Видалити в кошик', danger: true, confirm: (n) => `Перенести ${n} замовлень у кошик? Ті, що вже в LP-CRM, видаліть там вручну.`, run: (id) => api('DELETE', `/api/b2b/orders/${id}`) },
    ], { onDone: () => viewClients(), confirmDanger });
    $$('[data-v]').forEach((b) => (b.onclick = () => { clFilter.view = b.dataset.v; viewClients(); }));
    $('#clPartner').onchange = (e) => { clFilter.partner = e.target.value; viewClients(); };
    if ($('#crmSt')) $('#crmSt').onchange = (e) => { clFilter.crm_status = e.target.value; viewClients(); };
    $$('[data-o]').forEach((tr) => (tr.onclick = () => { location.hash = `#/b2bclients/${tr.dataset.o}`; }));
    $('#clLabels').onclick = () => labelsGroup();
    $('#clRepair').onclick = () => groupModal('repair');
    $('#clCfg').onclick = () => {
      const TTN_F = { '': 'ніде більше', additional_2: 'Додаткове поле 2', additional_3: 'Додаткове поле 3', additional_4: 'Додаткове поле 4' };
      const m = modal('Передача замовлень у LP-CRM', `<form id="crmF" class="form-stack">
          <label class="f"><span>Вхідний ключ API (LP-CRM → Інтеграції → Landing page, рядок 'key')</span>
            <input name="in_key" value="${esc(cfg.in_key)}" autocomplete="off" placeholder="${cfg.in_key ? '' : 'порожньо — використовується основний ключ'}">${cfg.in_key_tail ? `<span class="small muted">Збережений ключ: ${esc(cfg.in_key_tail)}. Звірте з «Вхідним ключем API» в LP-CRM; якщо інший — вставте ключ із LP-CRM.</span>` : ''}</label>
          <div class="grid2"><label class="f"><span>ID відділу B2B *</span><input name="office" value="${esc(cfg.office)}" inputmode="numeric"></label>
            <label class="f"><span>ID позначки (необов’язково)</span><input name="notification" value="${esc(cfg.notification)}" inputmode="numeric"></label></div>
          <div class="grid2"><label class="f"><span>ID виду доставки (Нова пошта — 1)</span><input name="delivery" value="${esc(cfg.delivery)}" inputmode="numeric"></label>
            <label class="f"><span>ID виду доставки «Самовивіз» (закупівлі самовивозом; порожньо — без виду)</span><input name="pickup_delivery" value="${esc(cfg.pickup_delivery || '')}" inputmode="numeric"></label></div>
          <div class="grid2"><label class="f"><span>ID виду оплати, якщо закупівлю оплачено («Оплачено» — 1)</span><input name="payment_paid" value="${esc(cfg.payment_paid)}" inputmode="numeric"></label>
            <label class="f"><span>ID виду оплати, якщо не оплачено (порожньо — без значка)</span><input name="payment" value="${esc(cfg.payment)}" inputmode="numeric"></label></div>
          <label class="f"><span>Сайт-джерело замовлень (як буде видно в LP-CRM)</span><input name="site" value="${esc(cfg.site || '')}" placeholder="${esc(location.host)}"></label>
          <label class="f"><span>ТТН іде в поле «Адреса доставки»; додатково записувати ще в</span><select name="ttn_field">${Object.entries(TTN_F).map(([k, v]) => `<option value="${k}" ${cfg.ttn_field === k ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></label>
          <label class="check"><input type="checkbox" name="on" ${cfg.on ? 'checked' : ''}> Увімкнути кнопку «Додати в CRM»</label>
          <div class="small muted">Замовлення потрапляє у вкладку «Нові» вибраного відділу, ціни — партнерські, «Поле 1» лишається порожнім.
            ТТН — у полі «Адреса доставки» (окремого поля ТТН API не має; перенесіть її в поле ТТН у CRM), без ТТН — відділення з маркування. У коментарі — № B2B, партнер, ТТН і оплата: «ОПЛАЧЕНО» (рахунок, коли, скільки, від кого й на який рахунок — з Opendatabot)
            або «ОЧІКУЄМО ОПЛАТУ» (рахунок, на кого, від кого). Якщо оплата прийде вже після передачі — бот надішле адмінам номер у CRM і готовий текст коментаря
            (змінювати створене замовлення API LP-CRM не дає). Номер замовлення в CRM і статус підтягуються автоматично.</div>
          ${cfg.ready ? '' : '<div class="alert bad">Не вказано піддомен або основний API-ключ LP-CRM у «Налаштуваннях» — без нього не оновлюються статуси.</div>'}
        </form>`, { footer: '<button class="btn" data-close>Скасувати</button><button class="btn primary" id="crmSave">Зберегти</button>' });
      $('#crmSave', m.el).onclick = async () => {
        const f = $('#crmF', m.el);
        const d = Object.fromEntries(new FormData(f));
        d.on = f.on.checked;
        try { await api('PUT', '/api/b2b/crm-settings', d); m.close(); toast('Збережено'); viewClients(); }
        catch (e) { toast(e.message, true); }
      };
    };
  }

  // Службові Telegram-групи: маркування («накладні розетка») і «Фінансові питання» (рахунки й накладні).
  const GROUPS = {
    labels: {
      url: '/api/b2b/labels-group', title: 'Група маркувань у Telegram', example: '«накладні розетка»', ok: 'Групу прив’язано для маркувань',
      about: `Сюди бот надсилає кожне маркування замовлення клієнта (з сайту або з групи партнера) з підписом:
        <b>ПІБ клієнта · CRM № … (або «ще не в CRM») · B2B-… · ТТН</b>; коли замовлення отримує № у CRM — окремий рядок із номером.
        З маркування Нової пошти бот читає ТТН і телефон: порожню ТТН у замовленні заповнює, розбіжності показує.`,
    },
    repair: {
      url: '/api/b2b/repair-group', title: 'Група «Ремонт» у Telegram', example: '«Ремонт» (у гілці General, якщо в групі є гілки)', ok: 'Групу прив’язано як «Ремонт»',
      about: `Сюди бот надсилає <b>повернення</b> замовлень клієнтів (ТТН до нас, на кого їде посилка, № у LP-CRM, клієнт, товар, коментар партнера)
        і <b>усі події заявок «Брак / обмін»</b>: нова заявка, фото й відео, коментарі, ТТН браку, рішення, закриття.
        Команду <code>/link</code> надішліть у тій гілці, куди мають іти повідомлення — бот запам’ятає саме її.`,
    },
    fin: {
      url: '/api/b2b/fin-group', title: 'Група «Фінансові питання»', example: '«Фінансові питання»', ok: 'Групу прив’язано як «Фінансові питання»',
      about: `<b>Нова закупівля</b> → бот пише в гілку General запит рахунку (на кого, товари, сума). Бухгалтер надсилає PDF рахунку
        <b>відповіддю на запит</b>: якщо покупець, сума і всі товари збіглися — рахунок одразу в закупівлі й у групі партнера.
        <b>Після оплати</b> бот відповіддю на рахунок просить видаткову накладну — так само.
        Є розбіжності — бот показує їх і кнопки, які спрацьовують лише для адміністраторів групи або сайту.
        Щоб бот впізнавав і PDF без відповіді — зробіть його <b>адміністратором</b> групи (права можна мінімальні).`,
    },
  };
  async function groupModal(key) {
    const G = GROUPS[key];
    const g = await api('GET', G.url);
    const m = modal(G.title, `<div class="form-stack">
        ${g.chat ? `<div>✅ Прив’язано: <b>${esc(g.title || g.chat)}</b></div>` : '<div class="small muted">Групу ще не прив’язано.</div>'}
        <div class="small">${G.about}</div>
        ${key === 'repair' ? `<label class="f"><span>Номер гарантійного відділу — партнери бачать його у формі повернення</span>
          <div class="btn-row"><input id="grPhone" value="${esc(g.warranty_phone || '')}" placeholder="+380 67 123 45 67" maxlength="40" style="max-width:220px"><button class="btn" type="button" id="grPhoneSave">Зберегти номер</button></div></label>` : ''}
        <div id="grCode"></div>
      </div>`, { footer: `${g.chat ? '<button class="btn danger" id="grOff" style="margin-right:auto">Відв’язати</button>' : ''}<button class="btn" data-close>Закрити</button><button class="btn primary" id="grLink">${g.chat ? 'Прив’язати іншу' : 'Прив’язати групу'}</button>` });
    $('#grLink', m.el).onclick = async () => {
      try {
        const { code, bot } = await api('POST', G.url);
        $('#grCode', m.el).innerHTML = `<ol class="form-stack" style="padding-left:18px;margin:0">
          <li>Додайте <b>@${esc(bot)}</b> у групу ${G.example}.</li>
          <li>Надішліть у групі: <code style="font-size:16px">/link ${esc(code)}</code></li>
          <li>Бот відповість «${G.ok}». Код діє 30 хвилин.</li></ol>`;
      } catch (e) { toast(e.message, true); }
    };
    $('#grPhoneSave', m.el) && ($('#grPhoneSave', m.el).onclick = async () => {
      try { await api('PUT', '/api/b2b/warranty-phone', { phone: $('#grPhone', m.el).value }); toast('Номер збережено'); } catch (e) { toast(e.message, true); }
    });
    $('#grOff', m.el) && ($('#grOff', m.el).onclick = async () => { try { await api('DELETE', G.url); m.close(); toast('Відв’язано'); } catch (e) { toast(e.message, true); } });
  }
  const labelsGroup = () => groupModal('labels');

  // Повернення товару в закупівлю: посилка після відмови клієнта повернулась на наш склад (LP-CRM «Повернуто на склад»).
  function restockCard(o, items) {
    const st = o.restock_state;
    if (!st || o.status === 'cancelled') return '';
    const meta = [o.restock_by, o.restock_at ? fmtDateTime(o.restock_at) : ''].filter(Boolean).map(esc).join(' · ');
    if (st === 'done') {
      const got = items.filter((i) => i.restocked);
      return `<div class="alert ok rs-card"><b>↩ Товар повернуто в закупівлю <a href="#/b2borders/${o.supply_id}">${esc(o.supply_number)}</a></b>
        <div class="small">${got.map((i) => `${esc(i.name)} × ${i.restocked}`).join('; ')}${o.restock_note ? ` — ${esc(o.restock_note)}` : ''}</div>
        <div class="small muted">${meta}. Партнер може знову відправити ці одиниці з закупівлі.</div>
        ${ro() ? '' : '<div class="btn-row"><button class="btn sm" id="rsUndo">Скасувати повернення</button></div>'}</div>`;
    }
    const seen = o.restock_seen_at ? ` (з ${esc(fmtDateTime(o.restock_seen_at))})` : '';
    return `<div class="alert warn rs-card"><b>📦 Посилка повернулась на наш склад</b>
      <div class="small">${st === 'skip' ? `Товар <b>не повернуто</b> в закупівлю: ${esc(o.restock_note)}${meta ? ` · ${meta}` : ''}` : `Клієнт відмовився, у LP-CRM статус «Повернуто на склад»${seen}. Перевірте товар і поверніть його в закупівлю — партнер зможе відправити його іншому клієнту.`}</div>
      ${ro() ? '' : `<table class="list rs-items"><thead><tr><th>Товар</th><th class="r">К-сть</th><th class="r">Повернути</th></tr></thead><tbody>
        ${items.map((i) => `<tr><td>${esc(i.name)}${i.article ? ` <span class="small muted">${esc(i.article)}</span>` : ''}</td><td class="r">${i.qty}</td>
          <td class="r"><input type="number" min="0" max="${i.qty}" step="1" value="${i.qty}" data-rsq="${i.product_id}" aria-label="Скільки повернути: ${esc(i.name)}" style="width:70px"></td></tr>`).join('')}</tbody></table>
        <label class="f"><span>Коментар (необов'язково)</span><input id="rsNote" maxlength="500" placeholder="напр. коробка пом'ята, товар цілий"></label>
        <div class="btn-row"><button class="btn primary" id="rsGo">Повернути в закупівлю ${esc(o.supply_number)}</button>${st === 'wait' ? '<button class="btn" id="rsSkip">Не повертати (брак / інше)…</button>' : ''}</div>`}</div>`;
  }
  function wireRestock(o, re) {
    $('#rsGo') && ($('#rsGo').onclick = async (e) => {
      const btn = e.currentTarget; // після await (діалог підтвердження) e.currentTarget уже null
      const items = $$('[data-rsq]').map((x) => ({ product_id: Number(x.dataset.rsq), qty: Number(x.value) || 0 }));
      const n = items.reduce((t, x) => t + x.qty, 0);
      if (!n) { toast('Вкажіть, скільки одиниць повертаємо (або «Не повертати»).', true); return; }
      if (!(await confirmDanger(`Повернути ${n} шт. у закупівлю ${o.supply_number}?`, 'Переконайтесь, що товар фізично на нашому складі. Партнер отримає повідомлення в Telegram і зможе знову відправити ці одиниці з закупівлі.', 'Повернути в закупівлю'))) return;
      btn.disabled = true;
      try { await api('POST', `/api/b2b/clients/${o.id}/restock`, { items, note: $('#rsNote')?.value || '' }); toast('Товар повернуто в закупівлю — партнеру надіслано повідомлення'); re(); }
      catch (er) { toast(er.message, true); re(); }
    });
    $('#rsSkip') && ($('#rsSkip').onclick = () => {
      const m = modal('Не повертати товар у закупівлю', `<form class="form-stack" id="rsSkipF"><label class="f"><span>Чому (партнер побачить у Telegram)</span><input name="note" required maxlength="500" placeholder="напр. брак: пошкоджений корпус"></label></form>`,
        { footer: '<button class="btn" data-close>Скасувати</button><button class="btn primary" id="rsSkipGo">Зберегти</button>', focus: '[name=note]' });
      const go = async (ev) => {
        ev?.preventDefault();
        try { await api('POST', `/api/b2b/clients/${o.id}/restock-skip`, { note: $('#rsSkipF', m.el).note.value }); m.close(); toast('Збережено — партнеру надіслано повідомлення'); re(); }
        catch (er) { toast(er.message, true); }
      };
      $('#rsSkipGo', m.el).onclick = go;
      $('#rsSkipF', m.el).onsubmit = go;
    });
    $('#rsUndo') && ($('#rsUndo').onclick = async () => {
      if (!(await confirmDanger('Скасувати повернення в закупівлю?', 'Ці одиниці знову вважатимуться розписаними на це замовлення. Можна, лише поки партнер не відправив їх іншому клієнту.', 'Скасувати повернення'))) return;
      try { await api('POST', `/api/b2b/clients/${o.id}/unrestock`); toast('Повернення скасовано'); re(); } catch (er) { toast(er.message, true); }
    });
  }

  async function viewClient(id) {
    const [{ order: o, items, files, history, partner, missing = [] }, cfg] = await Promise.all([api('GET', `/api/b2b/orders/${id}`), api('GET', '/api/b2b/crm-settings')]);
    if (o.kind !== 'client') { location.hash = `#/b2borders/${id}`; return; }
    const closed = o.status === 'cancelled';
    main.innerHTML = `
      <div class="head-row"><h2>${esc(o.number)} · ${esc(partner?.name || '')} ${statusBadge(o)} ${payBadge(o)} ${urgentBadge(o)}</h2><div class="btn-row"><a class="btn" href="#/b2bclients">← До списку</a>${!closed && !ro() ? `<button class="btn ${o.urgent ? '' : 'urgent-btn'}" id="clUrgent" aria-pressed="${o.urgent ? 'true' : 'false'}">${o.urgent ? 'Зняти «Терміново»' : '🔥 Терміново'}</button>` : ''}${o.status === 'crm' && !ro() ? '<button class="btn" id="clClaim">🛠 Брак / обмін</button>' : ''}${closed ? '' : '<button class="btn" id="clEdit">✏️ Змінити</button>'}<button class="btn danger" id="clDel">Видалити</button></div></div>
      ${cancelNote(o)}
      ${restockCard(o, items)}
      ${o.status === 'returned' ? `<div style="margin-bottom:12px">${returnCard(o, { admin: !ro() })}</div>` : ''}
      ${o.pending ? `<div class="card form-stack card-info" style="margin-bottom:12px"><b>🔵 Чекає підтвердження партнера</b>
          ${o.pending.crm_old ? `<div class="small">Старе замовлення в LP-CRM № <b>${esc(o.pending.crm_old)}</b> анульовано — скасуйте його в CRM; нове передайте після підтвердження.</div>` : ''}
          ${o.pending.changes.length ? `<ul class="small" style="margin:0;padding-left:18px">${o.pending.changes.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
          <div class="small muted">Змінив(ла): ${esc(o.pending.by)}${o.pending.at ? ` · ${esc(fmtDateTime(o.pending.at))}` : ''}. Доки партнер не підтвердить, у LP-CRM не передається.</div></div>` : ''}
      ${o.no_supply && o.pay !== 'paid' && !closed ? `<div class="alert bad" style="margin-bottom:12px"><b>Без закупівлі.</b> ${o.open_supply ? `Товари — у відкритій закупівлі <a href="#/b2borders/${o.supply_id}">${esc(o.supply_number)}</a>, рахунку на неї ще немає. Партнер уже заплатив або рахунок не потрібен — натисніть «Оплачено (вручну)».` : 'Товари не з закупівлі партнера — виставте рахунок/накладну нижче і позначте оплату.'}</div>` : ''}
      ${!o.no_supply && o.pay !== 'paid' && !closed ? `<div class="alert warn" style="margin-bottom:12px">Закупівля <a href="#/b2borders/${o.supply_id}">${esc(o.supply_number)}</a> ще не оплачена.</div>` : ''}
      <div class="form-page">
        <div class="form-stack">
          <div class="card">${closed || ro() ? itemsTable(items, { rrp: true }) : priceTable(items, o.draft_supply ? `Замовлення в чернетці закупівлі <a href="#/b2borders/${o.supply_id}">${esc(o.supply_number)}</a>: ціна товару зміниться в усій чернетці (і в інших її замовленнях клієнтів).` : o.crm_id ? `У LP-CRM (№ ${esc(o.crm_id)}) ціни змініть вручну.` : '')}</div>
          ${o.comment ? `<div class="card small"><b>Коментар партнера:</b> ${esc(o.comment)}</div>` : ''}
          <div class="card form-stack ${o.no_supply && o.pay !== 'paid' && !closed ? 'card-bad' : ''}">
            <h3>Клієнт і доставка</h3>
            <div><b>${esc(o.client_name)}</b> · ${telLink(o.client_phone, phoneFmt(o.client_phone))}</div>
            ${o.np ? `<div class="alert ${o.ttn ? 'info' : 'bad'} small np-admin"><b>ТТН створює Ековент.</b> ${esc(npAddressText(o.np))}
                <div>${o.np.cod ? `Клієнт платить при отриманні: <b>${esc(String(o.np.cod))} грн</b>` : 'Без оплати при отриманні'}</div></div>
              <div>ТТН: ${o.ttn ? `<b>${esc(o.ttn)}</b>${o.np_meta ? ` <span class="small muted">· ${esc(o.np_meta.sender || '')}${o.np_meta.control ? ` · контроль оплати ${esc(String(o.np_meta.control))} грн` : ''}${o.np_meta.cost ? ` · доставка ${esc(String(o.np_meta.cost))} грн` : ''}${o.np_meta.by ? ` · створив(ла) ${esc(o.np_meta.by)}` : ''}</span>` : ''}` : '<span class="badge bad">ще не створено</span>'}</div>
              ${!closed && !ro() ? `<div class="btn-row">${!o.ttn && o.status === 'new' ? '<button class="btn primary" id="clTtn">📦 Створити ТТН</button>' : ''}
                ${o.ttn && o.np_meta ? `<a class="btn" href="/api/np/marking/${esc(o.ttn)}${o.np_meta.account ? `?account=${o.np_meta.account}` : ''}" target="_blank" rel="noopener">🖨 Маркування 100×100</a>` : ''}
                ${o.ttn && o.np_meta && o.status === 'new' ? '<button class="btn danger" id="clTtnDel">Видалити ТТН</button>' : ''}</div>` : ''}`
    : `<div>ТТН партнера: ${o.ttn ? `<b>${esc(o.ttn)}</b>` : '<span class="muted">не вказано</span>'}</div>`}
            ${o.ttn ? trackBtn() : ''}
            <div>${o.no_supply ? supplyMark(o) : `Із закупівлі <a href="#/b2borders/${o.supply_id}">${esc(o.supply_number)}</a>`}${!closed && !ro() && !o.draft_supply && o.restock_state !== 'done' ? ' <button class="btn small" id="clMove" type="button">↔ Перенести в іншу закупівлю</button>' : ''}</div>
          </div>
        </div>
        <div class="form-stack">
          <div class="card form-stack">
            <h3>LP-CRM</h3>
            ${missing.length ? `<div class="alert bad small">Бракує: <b>${missing.map(esc).join(', ')}</b> — «Додати в CRM» не спрацює${o.np && !o.ttn ? ', доки не створено ТТН' : ', доки партнер їх не додасть'}.</div>` : ''}
            ${o.crm_id ? `<div>Замовлення № <b>${esc(o.crm_id)}</b>${o.crm_status ? ` · ${crmBadge(o.crm_status)}` : ''}</div>` : ''}
            ${!closed && o.status === 'new' ? `<button class="btn primary" id="clCrm" ${cfg.on && !o.pending ? '' : 'disabled'}>Додати в CRM</button>${o.pending ? '<div class="small muted">Спершу партнер має підтвердити зміни.</div>' : ''}
              ${cfg.on ? '' : '<div class="small muted">Передача в LP-CRM ще вимкнена (вкладка «Замовлення клієнтів» → «Налаштування CRM»). Поки що створіть замовлення в CRM вручну і впишіть номер нижче.</div>'}` : ''}
            ${!closed ? `<form id="clLink" class="btn-row"><input name="crm_id" value="${esc(o.crm_id)}" inputmode="numeric" placeholder="№ або код замовлення LP-CRM" style="max-width:220px" aria-label="Номер замовлення LP-CRM">
              <button class="btn">${o.crm_id ? 'Змінити номер' : 'Прив’язати номер'}</button>${o.crm_id ? '<button type="button" class="btn" id="clRefresh">Оновити статус</button>' : ''}</form>` : ''}
          </div>
          ${o.no_supply ? `<form class="card form-stack" id="oAcc">
            <h3>Рахунок і накладна</h3>
            <div class="grid2"><label class="f"><span>№ рахунку</span><input name="invoice_no" value="${esc(o.invoice_no)}" ${closed ? 'disabled' : ''}></label>
              <label class="f"><span>Дата рахунку</span><input name="invoice_date" type="date" value="${esc(o.invoice_date)}" ${closed ? 'disabled' : ''}></label></div>
            <div class="grid2"><label class="f"><span>№ накладної</span><input name="waybill_no" value="${esc(o.waybill_no)}" ${closed ? 'disabled' : ''}></label>
              <label class="f"><span>Дата накладної</span><input name="waybill_date" type="date" value="${esc(o.waybill_date || '')}" ${closed ? 'disabled' : ''}></label></div>
            <div class="grid2"><label class="f"><span>Постачальник (наша юрособа)</span><input name="seller" value="${esc(o.seller || '')}" placeholder="заповнюється з PDF рахунку / накладної" ${closed ? 'disabled' : ''}></label>
              <label class="f"><span>ЄДРПОУ / ІПН постачальника</span><input name="seller_code" inputmode="numeric" value="${esc(o.seller_code || '')}" ${closed ? 'disabled' : ''}></label></div>
            ${closed ? '' : `<div class="btn-row"><button class="btn primary">Зберегти</button>
              <button type="button" class="btn" id="clPaid">${o.paid_at ? 'Зняти «Оплачено»' : 'Оплачено (вручну)'}</button></div>`}
            ${o.paid_at ? `<div class="small">Оплачено: ${esc(fmtDateTime(o.paid_at))}${o.paid_by ? ` · ${esc(o.paid_by)}` : ''}</div>` : ''}
            ${o.paid_note ? `<div class="alert info small">💬 <b>Оплачено вручну:</b> ${esc(o.paid_note)}</div>` : ''}
          </form>` : ''}
          <div class="card form-stack">
            <h3>Файли</h3>
            ${files.length ? files.map((f) => `<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
              <a class="btn sm" href="/api/b2b/files/${f.id}" target="_blank" rel="noopener">📎 ${esc(f.kind_name)}: ${esc(f.name)}</a>
              <span class="small muted">${fileSize(f.size)} · ${esc(fmtDateTime(f.created_at))}</span>
              ${f.kind === 'label' ? (f.ttn ? `<span class="badge ok" title="Сервіс знайшов у файлі номер ТТН Нової пошти">✓ ТТН ${esc(f.ttn)}</span>` : (f.mime || '').includes('pdf') ? `<span class="badge warn" title="У файлі не знайдено номера ТТН — відкрийте й перевірте">ТТН у файлі не знайдено</span> <button class="btn sm" data-frecheck="${f.id}" title="Сервіс ще раз прочитає файл і пошукає номер ТТН">Перевірити ще раз</button>` : '')
                : closed ? '' : `<button class="btn sm" data-flabel="${f.id}" title="Сервіс перевірить, що у файлі є ТТН Нової пошти">Це маркування</button>`}
              <button class="btn sm danger" data-fdel="${f.id}" aria-label="Видалити файл">✕</button></div>`).join('') : '<div class="small muted">Файлів ще немає (маркування додає партнер).</div>'}
            ${closed ? '' : `<div class="btn-row">
              ${o.no_supply ? '<label class="btn sm">+ Рахунок<input type="file" data-up="invoice" hidden></label><label class="btn sm">+ Накладна<input type="file" data-up="waybill" hidden></label>' : ''}
              <label class="btn sm">+ Маркування<input type="file" data-up="label" hidden></label></div>`}
          </div>
          ${closed ? '' : '<div class="card"><button class="btn danger" id="clCancel">Скасувати замовлення</button></div>'}
          ${historyCard(history)}
        </div>
      </div>`;
    const re = () => viewClient(o.id);
    wireRestock(o, re);
    wireTracking(`/api/b2b/clients/${o.id}/tracking`);
    $('#clUrgent') && ($('#clUrgent').onclick = async () => {
      try { await api('POST', `/api/b2b/clients/${o.id}/urgent`, { urgent: !o.urgent }); toast(o.urgent ? 'Позначку «Терміново» знято' : 'Позначено «Терміново»'); viewClient(o.id); }
      catch (er) { toast(er.message, true); }
    });
    // «ТТН створює Ековент»: створити / видалити ТТН Нової пошти з нашого кабінету.
    $('#clTtn') && ($('#clTtn').onclick = () => npTtnModal(o, items, () => viewClient(id)));
    $('#clTtnDel') && ($('#clTtnDel').onclick = async () => {
      if (!(await confirmDanger(`Видалити ТТН ${o.ttn}?`, 'ТТН буде видалено і в кабінеті Нової пошти. Потім можна створити нову.', 'Видалити ТТН'))) return;
      try { await api('DELETE', `/api/b2b/clients/${o.id}/ttn`); toast('ТТН видалено'); viewClient(id); }
      catch (er) {
        // ТТН уже видалили в кабінеті НП (або НП її не знаходить) — прибрати із замовлення, щоб створити нову.
        if (!er.data?.can_force) { toast(er.message, true); return; }
        if (!(await confirmDanger(`Прибрати ТТН ${o.ttn} із замовлення?`, `${esc(er.message)}<br><br>ТТН зникне із замовлення, і можна буде створити нову. У Новій пошті нічого не зміниться.`, 'Прибрати ТТН'))) return;
        try { await api('DELETE', `/api/b2b/clients/${o.id}/ttn?force=1`); toast('ТТН прибрано — можна створити нову'); viewClient(id); } catch (e2) { toast(e2.message, true); }
      }
    });
    $('#clCrm') && ($('#clCrm').onclick = async (e) => {
      e.currentTarget.disabled = true;
      try { const r = await api('POST', `/api/b2b/clients/${o.id}/crm`); toast(r.crm_id ? `Додано в CRM: № ${r.crm_id}` : 'Додано в CRM — номер не повернувся, впишіть його вручну'); re(); }
      catch (er) { toast(er.message, true); re(); }
    });
    $('#clLink') && ($('#clLink').onsubmit = async (e) => {
      e.preventDefault();
      try { await api('PUT', `/api/b2b/clients/${o.id}`, { crm_id: e.target.crm_id.value }); toast('Збережено'); re(); } catch (er) { toast(er.message, true); }
    });
    $('#clRefresh') && ($('#clRefresh').onclick = async () => { try { await api('POST', `/api/b2b/clients/${o.id}/refresh`); re(); } catch (er) { toast(er.message, true); } });
    $('#oAcc') && ($('#oAcc').onsubmit = async (e) => {
      e.preventDefault();
      try { await api('PUT', `/api/b2b/orders/${o.id}`, Object.fromEntries(new FormData(e.target))); toast('Збережено'); re(); } catch (er) { toast(er.message, true); }
    });
    $('#clPaid') && ($('#clPaid').onclick = async () => {
      let note;
      if (!o.paid_at) { note = await askNote(`Оплачено вручну: ${o.number}`, `${o.open_supply ? `Замовлення вийде з відкритої закупівлі ${o.supply_number}, і рахунок на ці товари партнеру вже не прийде. ` : ''}Коментар піде в історію й партнеру в бот.`, { verb: 'Позначити «Оплачено»', placeholder: PAID_NOTE_HINT }); if (note === null) return; }
      try { await api('POST', `/api/b2b/clients/${o.id}/paid`, { paid: !o.paid_at, note }); toast('Збережено'); re(); } catch (er) { toast(er.message, true); }
    });
    $$('[data-up]').forEach((inp) => (inp.onchange = async () => {
      const file = inp.files[0];
      if (!file) return;
      try { const r = await uploadFile(`/api/b2b/orders/${o.id}/files?kind=${inp.dataset.up}`, file); toast(r.warnings?.length ? `Додано. ⚠️ ${r.warnings.join('; ')}` : r.toGroup ? 'Файл додано й надіслано в Telegram-групу партнера' : 'Файл додано', !!r.warnings?.length); re(); } catch (er) { toast(er.message, true); }
    }));
    $$('[data-fdel]').forEach((b) => (b.onclick = async () => {
      if (!(await confirmDanger('Видалити файл?', 'Партнер більше не зможе його завантажити.', 'Видалити'))) return;
      try { await api('DELETE', `/api/b2b/files/${b.dataset.fdel}`); toast('Видалено'); re(); } catch (er) { toast(er.message, true); }
    }));
    $$('[data-flabel]').forEach((b) => (b.onclick = async () => {
      const f = files.find((x) => String(x.id) === b.dataset.flabel);
      if (!(await confirmDanger('Позначити файл як маркування?', `«${esc(f?.name || '')}» стане маркуванням замовлення ${esc(o.number)}. Сервіс перевірить, що у файлі є номер ТТН Нової пошти${o.ttn ? ` ${esc(o.ttn)}` : ''}, і надішле маркування в групу маркувань.`, 'Так, це маркування'))) return;
      b.disabled = true;
      try { const r = await api('POST', `/api/b2b/files/${b.dataset.flabel}/label`); toast(`Маркування перевірено: ТТН ${r.ttn}${r.warnings?.length ? `. ⚠️ ${r.warnings.join('; ')}` : ''}`, !!r.warnings?.length); re(); }
      catch (er) { toast(er.message, true); b.disabled = false; }
    }));
    $$('[data-frecheck]').forEach((b) => (b.onclick = async () => {
      b.disabled = true;
      try { const r = await api('POST', `/api/b2b/files/${b.dataset.frecheck}/recheck`); toast(`Знайдено ТТН ${r.ttn}${r.warnings?.length ? `. ⚠️ ${r.warnings.join('; ')}` : ''}`, !!r.warnings?.length); re(); }
      catch (er) { toast(er.message, true); b.disabled = false; }
    }));
    $('#clDel').onclick = async () => {
      if (!(await confirmDanger(`Видалити замовлення ${o.number}?`, `Замовлення піде в «Кошик» (можна відновити); товар повернеться в залишок закупівлі.${o.crm_id ? ` Замовлення № ${o.crm_id} у LP-CRM видаліть вручну.` : ''}`, 'Видалити замовлення'))) return;
      try { await api('DELETE', `/api/b2b/orders/${o.id}`); toast('Замовлення перенесено в кошик'); location.hash = '#/b2bclients'; } catch (er) { toast(er.message, true); }
    };
    $('#clEdit') && ($('#clEdit').onclick = () => editClient(o, items));
    $('#clMove') && ($('#clMove').onclick = () => moveClient(o, items));
    if ($('#clClaim')) $('#clClaim').onclick = () => ctx.openClaimForm(o.id, { admin: true }).catch((e) => toast(e.message, true));
    wireTracking(`/api/b2b/clients/${o.id}/tracking?return=1`, 'ret');
    $('#retUndo') && ($('#retUndo').onclick = async () => {
      if (!(await confirmDanger(`Скасувати повернення ${o.number}?`, 'Замовлення знову стане «Передано в CRM»; партнер і група «Ремонт» отримають повідомлення.', 'Скасувати повернення'))) return;
      try { await api('POST', `/api/b2b/clients/${o.id}/unreturn`); toast('Повернення скасовано'); viewClient(o.id); } catch (e) { toast(e.message, true); }
    });
    if (!closed && !ro()) wirePriceTable(items, async (rows) => {
      const r = await api('PUT', `/api/b2b/clients/${o.id}/prices`, { items: rows.map((x) => ({ product_id: x.product_id, price: x.price, rrp: x.rrp })) });
      toast(!r.changed ? 'Змін немає' : r.draft ? `Ціни змінено в чернетці ${r.draft} — для всіх її замовлень` : `Ціни збережено, партнеру надіслано сповіщення${r.crm ? `. У LP-CRM № ${r.crm} змініть вручну` : ''}`);
      viewClient(o.id);
    });
    $('#clCancel') && ($('#clCancel').onclick = async () => {
      const note = await askCancel(`Скасувати ${o.number}?`, o.crm_id ? `Партнер отримає сповіщення. Замовлення № ${esc(o.crm_id)} у LP-CRM скасуйте вручну.` : 'Партнер отримає сповіщення.');
      if (note === null) return;
      try { await api('POST', `/api/b2b/clients/${o.id}/cancel`, { note }); toast(note ? 'Скасовано, коментар надіслано партнеру' : 'Скасовано'); re(); } catch (er) { toast(er.message, true); }
    });
  }

  // ---------------------------------------------------------------- правки адміна
  const n2 = (v) => { const x = parseFloat(String(v ?? '').replace(/\s/g, '').replace(',', '.')); return Number.isFinite(x) ? x : 0; };
  // Закупівля: к-сть, ціна, РРЦ, прибрати, додати товар; юрособа; коментар. З рахунком — рахунок перевиставляється.
  // Відкрита — лише ціни й РРЦ (склад іде із замовлень клієнтів; їхні ціни теж оновляться).
  async function editSupply(o, items) {
    const opt = await api('GET', `/api/b2b/orders/${o.id}/edit-options`);
    const cat = new Map(opt.catalog.map((p) => [p.product_id, p]));
    const open = o.status === 'open';
    const rows = items.map((i, line) => ({ line, product_id: i.product_id, name: i.name, article: i.article, qty: i.qty, price: i.price, rrp: i.rrp, was: i.qty }));
    const r2 = (x) => Math.round(x * 100) / 100;
    // Окремий рядок того ж товару з іншою ціною — лише у відправленій закупівлі (чернетка й відкрита мають одну ціну на товар).
    const extraOk = !['draft', 'open'].includes(o.status);
    const several = (r, i) => rows.some((x, k) => k !== i && x.product_id === r.product_id && x.qty > 0);
    const m = modal(`Змінити закупівлю ${o.number}`, `<div class="form-stack">
        ${opt.invoiced ? `<div class="alert warn small">Рахунок № <b>${esc(o.invoice_no)}</b>${o.waybill_no ? ` і накладна № <b>${esc(o.waybill_no)}</b>` : ''} уже є. Після збереження закупівля лишиться у своєму статусі з позначкою
          «потрібно переробити рахунок/накладну»; у «Фінансові питання» нічого не піде, поки ви не натиснете «Надіслати» на сторінці закупівлі. Партнер отримає сповіщення.${o.paid_amount ? ` Оплата ${uah(o.paid_amount)} лишається зарахованою; якщо сума зросте — «Частково оплачено».` : ''}</div>`
          : o.status === 'invoice_wait' ? '<div class="small muted">Бухгалтер отримає оновлений запит рахунку, партнер — сповіщення в бот і групу (хто й що змінив).</div>'
            : open ? '<div class="alert info small">Відкрита закупівля: тут змінюються лише ціни й РРЦ — товари й кількість ідуть із замовлень клієнтів. Нові ціни перейдуть і в ці замовлення клієнтів; партнер отримає сповіщення в бот і групу.</div>'
              : '<div class="small muted">Партнер отримає сповіщення в бот і групу (хто й що змінив); ціни в замовленнях клієнтів цієї чернетки теж оновляться.</div>'}
        <div id="seRows"></div>
        ${open ? '' : `<div class="f se-add"><span>Додати товар (каталог партнера)</span><input id="seQ" placeholder="Назва, артикул або ID — далі оберіть зі списку" autocomplete="off" role="combobox" aria-expanded="false" aria-controls="seHits"><div id="seHits" class="se-hits" role="listbox" hidden></div><div id="seDup" class="alert warn small se-dup" hidden></div></div>
        <label class="f"><span>Юрособа (на кого рахунок)</span><select id="seEnt">${opt.entities.map((e) => `<option value="${e.id}" ${e.id === o.entity_id ? 'selected' : ''}>${esc(e.name)} · ${esc(e.code)}</option>`).join('')}</select></label>`}
        <label class="f"><span>Коментар</span><textarea id="seCom" rows="2">${esc(o.comment || '')}</textarea></label>
      </div>`, { wide: true, footer: '<button class="btn" data-close>Скасувати</button><button class="btn primary" id="seSave">Зберегти</button>' });
    // Нова РРЦ без ручної зміни ціни — ціна з тією ж знижкою від РРЦ (як і на сервері).
    const sync = () => rows.forEach((r, i) => {
      const q = $(`[data-sq="${i}"]`, m.el); const p = $(`[data-sp="${i}"]`, m.el); const rr = $(`[data-sr="${i}"]`, m.el);
      if (q && !open) r.qty = Math.max(0, Math.floor(n2(q.value)));
      const price = p ? n2(p.value) : r.price;
      const rrp = rr ? n2(rr.value) : r.rrp;
      if (rr && r2(rrp) !== r2(r.rrp) && r2(price) === r2(r.price) && r.rrp > 0) r.price = r2((r.price / r.rrp) * rrp);
      else r.price = price;
      r.rrp = rrp;
    });
    const draw = () => {
      const total = rows.reduce((t, r) => t + Math.round(r.qty * r.price * 100) / 100, 0);
      $('#seRows', m.el).innerHTML = `<table class="list"><thead><tr><th>Товар</th><th class="r">К-сть</th><th class="r">РРЦ, грн</th><th class="r">Ціна, грн</th><th class="r">Сума</th><th></th></tr></thead><tbody>
        ${rows.map((r, i) => `<tr style="${r.qty ? '' : 'opacity:.5;text-decoration:line-through'}"><td>${esc(r.name)}${r.extra ? ' <span class="badge warn">окрема ціна</span>' : r.was === undefined ? ' <span class="badge info">новий</span>' : several(r, i) ? ' <span class="badge">кілька цін</span>' : ''}<div class="small muted">ID ${r.product_id}${r.article ? ` · ${esc(r.article)}` : ''}</div></td>
          <td class="r"><input data-sq="${i}" type="number" min="0" step="1" value="${r.qty}" style="width:76px" aria-label="Кількість" ${open ? 'disabled' : ''}></td>
          <td class="r"><input data-sr="${i}" inputmode="decimal" value="${String(r.rrp ?? 0).replace('.', ',')}" style="width:100px" aria-label="РРЦ"></td>
          <td class="r"><input data-sp="${i}" inputmode="decimal" value="${String(r.price).replace('.', ',')}" style="width:100px" aria-label="Ціна"></td>
          <td class="r nowrap">${money(r2(r.qty * r.price))}</td>
          <td class="r">${open ? '' : `<button type="button" class="btn sm danger" data-sx="${i}" aria-label="Прибрати">✕</button>`}</td></tr>`).join('')}
        <tr><td colspan="4" class="r"><b>Разом</b></td><td class="r nowrap"><b>${uah(total)}</b></td><td></td></tr></tbody></table>
        <div class="small muted">Змінили РРЦ, а ціну ні — ціна перерахується з тією ж знижкою від РРЦ. ${open ? '' : 'К-сть 0 або ✕ — прибрати товар (запис потрапить у «Кошик»). Не можна менше, ніж уже розписано на замовлення клієнтів.'}</div>`;
      $$('[data-sq],[data-sp],[data-sr]', m.el).forEach((x) => (x.onchange = () => { sync(); draw(); }));
      $$('[data-sx]', m.el).forEach((b) => (b.onclick = () => { sync(); rows[Number(b.dataset.sx)].qty = 0; draw(); }));
    };
    draw();
    // Пошук товару: список під полем, клік або Enter — додати; товар уже є — +1 до кількості (рядок підсвічується).
    if ($('#seQ', m.el)) {
      const q = $('#seQ', m.el); const box = $('#seHits', m.el);
      let hits = []; let at = 0;
      const norm = (x) => String(x || '').toLowerCase().replace(/ё/g, 'е');
      const show = () => {
        const words = norm(q.value).split(/\s+/).filter(Boolean);
        hits = words.length ? opt.catalog.filter((p) => { const t = norm(`${p.product_id} ${p.name} ${p.article}`); return words.every((w) => t.includes(w)); }).slice(0, 12) : [];
        at = 0;
        box.hidden = !words.length; q.setAttribute('aria-expanded', String(!box.hidden));
        box.innerHTML = hits.length ? hits.map((p, i) => { const have = rows.find((r) => r.product_id === p.product_id && r.qty > 0);
          return `<button type="button" class="se-hit ${i === at ? 'on' : ''}" role="option" data-hit="${i}"><span>${esc(p.name)}<span class="small muted"> · ID ${p.product_id}${p.article ? ` · ${esc(p.article)}` : ''}</span></span>
            <span class="small nowrap">${have ? `<span class="badge warn">уже є: ${rows.filter((r) => r.product_id === p.product_id).reduce((t, r) => t + r.qty, 0)} шт</span> ` : ''}${uah(p.price)}</span></button>`; }).join('')
          : '<div class="small muted" style="padding:8px 10px">Нічого не знайдено в каталозі партнера.</div>';
        $$('[data-hit]', box).forEach((b) => (b.onmousedown = (ev) => { ev.preventDefault(); pick(hits[Number(b.dataset.hit)]); }));
      };
      const dup = $('#seDup', m.el);
      // Товар уже є — попередження й вибір: +1 до наявного рядка або окремий рядок з іншою ціною.
      const pick = (p) => {
        if (!p) return;
        sync();
        const have = rows.filter((r) => r.product_id === p.product_id && r.qty > 0);
        if (!have.length || !extraOk) { if (have.length) toast(`«${p.name}» уже є в закупівлі — додаю +1 шт.`); add(p); return; }
        q.value = ''; box.hidden = true; q.setAttribute('aria-expanded', 'false');
        dup.hidden = false;
        dup.innerHTML = `<div>⚠️ <b>${esc(p.name)}</b> уже є в закупівлі: ${have.map((r) => `${r.qty} шт по ${uah(r.price)}`).join(', ')}.</div>
          <div class="btn-row" style="margin-top:6px"><button type="button" class="btn sm" id="seDupPlus">+1 шт до наявного рядка</button>
            <button type="button" class="btn sm primary" id="seDupNew">Додати окремим рядком з іншою ціною</button>
            <button type="button" class="btn sm" id="seDupNo">Скасувати</button></div>`;
        $('#seDupPlus', m.el).onclick = () => { dup.hidden = true; add(p); };
        $('#seDupNo', m.el).onclick = () => { dup.hidden = true; q.focus(); };
        $('#seDupNew', m.el).onclick = () => {
          dup.hidden = true; sync();
          const base = have[have.length - 1];
          rows.push({ product_id: p.product_id, name: p.name, article: p.article, qty: 1, price: base.price, rrp: base.rrp, extra: true });
          draw();
          const k = rows.length - 1;
          const inp = $(`[data-sp="${k}"]`, m.el);
          inp?.closest('tr')?.classList.add('se-flash');
          inp?.scrollIntoView({ block: 'nearest' }); inp?.focus(); inp?.select();
          toast(`Новий рядок «${p.name}» — вкажіть ціну й кількість`);
        };
        $('#seDupNew', m.el).focus();
      };
      const add = (p) => {
        if (!p) return;
        sync();
        let i = rows.findIndex((r) => r.product_id === p.product_id && !r.extra);
        if (i < 0) i = rows.findIndex((r) => r.product_id === p.product_id);
        if (i >= 0) rows[i].qty = (rows[i].qty || 0) + 1; else { rows.push({ product_id: p.product_id, name: p.name, article: p.article, qty: 1, price: p.price, rrp: p.rrp }); i = rows.length - 1; }
        draw();
        q.value = ''; box.hidden = true; q.setAttribute('aria-expanded', 'false');
        const tr = $(`[data-sq="${i}"]`, m.el)?.closest('tr');
        if (tr) { tr.classList.add('se-flash'); tr.scrollIntoView({ block: 'nearest' }); setTimeout(() => tr.classList.remove('se-flash'), 1600); }
        toast(`${rows[i].was === undefined && rows[i].qty === 1 ? 'Додано' : 'Кількість +1'}: ${p.name} — ${rows[i].qty} шт`);
      };
      q.oninput = show;
      q.onkeydown = (ev) => {
        if (box.hidden || !hits.length) return;
        if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') { ev.preventDefault(); at = (at + (ev.key === 'ArrowDown' ? 1 : hits.length - 1)) % hits.length; $$('[data-hit]', box).forEach((b, i) => b.classList.toggle('on', i === at)); $$('[data-hit]', box)[at]?.scrollIntoView({ block: 'nearest' }); }
        if (ev.key === 'Enter') { ev.preventDefault(); pick(hits[at]); }
        if (ev.key === 'Escape') { ev.stopPropagation(); box.hidden = true; }
      };
      q.onblur = () => setTimeout(() => { box.hidden = true; q.setAttribute('aria-expanded', 'false'); }, 150);
      q.onfocus = () => q.value && show();
    }
    $('#seSave', m.el).onclick = async (e) => {
      sync();
      if (opt.invoiced && !(await confirmDanger(`Змінити закупівлю з рахунком № ${o.invoice_no}?`, 'Закупівля отримає позначку «потрібно переробити рахунок/накладну». Запит у «Фінансові питання» надішлете кнопкою на сторінці закупівлі, коли будете готові. Партнер отримає сповіщення.', 'Зберегти зміни'))) return;
      e.target.closest("button").disabled = true;
      try {
        const r = await api('PUT', `/api/b2b/orders/${o.id}/edit`, { items: rows.map((x) => ({ line: x.line, extra: x.extra || undefined, product_id: x.product_id, qty: x.qty, price: x.price, rrp: x.rrp })), entity_id: open ? undefined : Number($('#seEnt', m.el).value) || undefined, comment: $('#seCom', m.el).value });
        m.close();
        toast(!r.changed ? 'Змін немає' : r.reinvoice ? 'Збережено — закупівля позначена «переробити рахунок/накладну»' : 'Збережено');
        viewOrder(o.id);
      } catch (er) { toast(er.message, true); e.target.closest('button').disabled = false; }
    };
  }

  // Перенести замовлення клієнта в іншу закупівлю партнера: товари, ціни й LP-CRM не змінюються; показуємо, де вистачає залишку.
  async function moveClient(o, items) {
    const opt = await api('GET', `/api/b2b/clients/${o.id}/edit-options`);
    const want = new Map();
    for (const i of items) want.set(i.product_id, (want.get(i.product_id) || 0) + i.qty);
    const list = opt.supplies.filter((s) => s.id !== o.supply_id).map((s) => {
      const short = [...want].filter(([id, n]) => n > Math.max(0, s.items.find((x) => x.product_id === id)?.left ?? 0)).length;
      return { ...s, ok: !short };
    });
    const m = modal(`Перенести ${o.number} в іншу закупівлю`, list.length ? `<form id="mvF" class="form-stack">
        <div class="small muted">Зараз: ${o.no_supply ? 'без закупівлі' : `закупівля <b>${esc(o.supply_number)}</b>`}. Товари, ціни й замовлення в LP-CRM не змінюються — змінюється лише закупівля, з якої йде товар.</div>
        <div class="small">${items.map((i) => `${esc(i.name)} × ${i.qty}`).join('<br>')}</div>
        <fieldset class="form-stack" style="border:0;padding:0;margin:0">${list.map((s, k) => `<label><input type="radio" name="sid" value="${s.id}" ${s.ok ? '' : 'disabled'} ${s.ok && !list.slice(0, k).some((x) => x.ok) ? 'checked' : ''}>
          <b>${esc(s.number)}</b> · ${esc(s.status_name)} ${s.ok ? '<span class="badge ok">товару вистачає</span>' : '<span class="badge bad">бракує товару</span>'}</label>`).join('')}</fieldset>
      </form>` : '<div class="muted">У партнера немає інших закупівель із залишком товару.</div>',
    { footer: `<button class="btn" data-close>Скасувати</button>${list.some((s) => s.ok) ? '<button class="btn primary" id="mvGo">Перенести</button>' : ''}` });
    $('#mvGo', m.el) && ($('#mvGo', m.el).onclick = async (e) => {
      const btn = e.currentTarget;
      const sid = $('#mvF', m.el).querySelector('[name=sid]:checked')?.value;
      if (!sid) { toast('Оберіть закупівлю', true); return; }
      btn.disabled = true;
      try { const r = await api('PUT', `/api/b2b/clients/${o.id}/supply`, { supply_id: Number(sid) }); m.close(); toast(`Перенесено в закупівлю ${r.number}`); viewClient(o.id); }
      catch (er) { toast(er.message, true); btn.disabled = false; }
    });
  }

  // Замовлення клієнта: клієнт, телефон, ТТН, коментар, закупівля-джерело, товари — у будь-якому статусі, крім скасованого.
  // Зверху — товари, що вже в замовленні (к-сть, ціна, ✕ прибрати); нижче — додати або замінити на інший товар.
  async function editClient(o, items) {
    const opt = await api('GET', `/api/b2b/clients/${o.id}/edit-options`);
    const origSrc = o.no_supply ? '' : String(o.supply_id || '');
    let src = origSrc;
    if (src && !opt.supplies.some((s) => String(s.id) === src)) src = '';
    const catMap = new Map(opt.catalog.map((p) => [p.product_id, p]));
    // обрані товари: ціна — як зараз у замовленні; змінена вручну — priceSet
    const chosen = new Map(items.map((i) => [i.product_id, { product_id: i.product_id, name: i.name, article: i.article, qty: i.qty, price: i.price, rrp: i.rrp, orig: true, priceSet: false, rrpSet: false }]));
    const sup = () => opt.supplies.find((s) => String(s.id) === src);
    const leftOf = (id) => sup()?.items.find((x) => x.product_id === id)?.left;
    const srcPrice = (id) => (src ? sup()?.items.find((x) => x.product_id === id)?.price : undefined) ?? catMap.get(id)?.price;
    const srcRrp = (id) => (src ? sup()?.items.find((x) => x.product_id === id)?.rrp : undefined) ?? catMap.get(id)?.rrp;
    const m = modal(`Змінити замовлення ${o.number}`, `<form id="ceF" class="form-stack">
        ${o.status === 'crm' ? `<div class="alert warn small">Замовлення вже в LP-CRM${o.crm_id ? ` (№ <b>${esc(o.crm_id)}</b>)` : ''}. Після збереження старе замовлення вважається анульованим: партнер (особисто й у групі) отримає, що було і що буде, замовлення повернеться в «Нові»; скасуйте старе в CRM і передайте нове після підтвердження партнером.</div>`
          : '<div class="small muted">Після збереження партнер має підтвердити зміни — до того замовлення не передається в LP-CRM.</div>'}
        <div class="grid2"><label class="f"><span>ПІБ клієнта</span><input name="client_name" value="${esc(o.client_name)}"></label>
          <label class="f"><span>Телефон</span><input name="client_phone" value="${esc(o.client_phone)}" inputmode="tel"></label></div>
        <div class="grid2"><label class="f"><span>ТТН</span><input name="ttn" value="${esc(o.ttn || '')}" inputmode="numeric"></label>
          <label class="f"><span>Товари з</span><select id="ceSrc"><option value="">Без закупівлі (${o.draft_supply ? 'чернетка закупівлі' : 'відкрита закупівля'}, з каталогу)</option>
            ${opt.supplies.map((s) => `<option value="${s.id}" ${String(s.id) === src ? 'selected' : ''}>${esc(s.number)} · ${esc(s.status_name)}</option>`).join('')}</select></label></div>
        <div id="ceList"></div>
        <label class="f"><span>Додати або замінити товар</span><input id="ceAdd" list="ceCat" placeholder="Почніть вводити назву або ID"><datalist id="ceCat"></datalist></label>
        <label class="f"><span>Коментар</span><textarea name="comment" rows="2">${esc(o.comment || '')}</textarea></label>
      </form>`, { wide: true, footer: '<button class="btn" data-close>Скасувати</button><button class="btn primary" id="ceSave">Зберегти</button>' });
    const fillCat = () => {
      const sIt = src ? (sup()?.items || []) : [];
      $('#ceCat', m.el).innerHTML = [
        ...sIt.map((x) => `<option value="${x.product_id} · ${esc(x.name)} — із закупівлі, залишок ${x.left}">`),
        ...opt.catalog.filter((p) => !sIt.some((x) => x.product_id === p.product_id)).map((p) => `<option value="${p.product_id} · ${esc(p.name)}${src ? ' — немає в закупівлі' : ''}">`),
      ].join('');
    };
    const draw = () => {
      const rows = [...chosen.values()];
      const total = rows.reduce((t, r) => t + Math.round(r.qty * r.price * 100) / 100, 0);
      $('#ceList', m.el).innerHTML = `<div class="small" style="margin-bottom:4px"><b>Товари в замовленні</b></div>
        <table class="list"><thead><tr><th>Товар</th><th class="r">К-сть</th><th class="r">РРЦ, грн</th><th class="r">Ціна, грн</th><th class="r">Сума</th><th></th></tr></thead><tbody>
        ${rows.map((r) => { const left = leftOf(r.product_id); const hint = src ? (left == null ? 'немає в закупівлі — буде додано' : `залишок у закупівлі ${left}`) : ''; return `<tr>
          <td>${esc(r.name)}${r.orig ? '' : ' <span class="badge info">новий</span>'}<div class="small muted">ID ${r.product_id}${r.article ? ` · ${esc(r.article)}` : ''}${hint ? ` · ${esc(hint)}` : ''}</div></td>
          <td class="r"><input data-cq="${r.product_id}" type="number" min="1" step="1" value="${r.qty}" style="width:70px" aria-label="Кількість: ${esc(r.name)}"></td>
          <td class="r"><input data-cr="${r.product_id}" inputmode="decimal" value="${fmtIn(r.rrp)}" style="width:96px;text-align:right" aria-label="РРЦ: ${esc(r.name)}"></td>
          <td class="r"><input data-cp="${r.product_id}" inputmode="decimal" value="${fmtIn(r.price)}" style="width:96px;text-align:right" aria-label="Ціна: ${esc(r.name)}"></td>
          <td class="r nowrap">${money(Math.round(r.qty * r.price * 100) / 100)}</td>
          <td class="r"><button type="button" class="btn sm danger" data-cx="${r.product_id}" aria-label="Прибрати ${esc(r.name)}">✕</button></td></tr>`; }).join('')
          || '<tr><td colspan="6" class="small muted">Товарів немає — додайте нижче.</td></tr>'}
        <tr><td colspan="4" class="r"><b>Разом</b></td><td class="r nowrap"><b>${uah(total)}</b></td><td></td></tr></tbody></table>
        <div class="small muted">Зменшіть кількість, змініть ціну чи РРЦ (змінили лише РРЦ — ціна перерахується з тією ж знижкою) або ✕ — прибрати; щоб замінити товар, приберіть його й додайте інший нижче.</div>`;
      $$('[data-cq]', m.el).forEach((x) => (x.onchange = () => { const v = Math.floor(n2(x.value)); const r = chosen.get(Number(x.dataset.cq)); if (v > 0) r.qty = v; else chosen.delete(r.product_id); draw(); }));
      $$('[data-cp]', m.el).forEach((x) => (x.onchange = () => { const v = numIn(x.value); const r = chosen.get(Number(x.dataset.cp)); if (v >= 0) { r.price = v; r.priceSet = true; } draw(); }));
      $$('[data-cr]', m.el).forEach((x) => (x.onchange = () => {
        const v = numIn(x.value); const r = chosen.get(Number(x.dataset.cr));
        if (v >= 0 && v !== r.rrp) { if (!r.priceSet && r.rrp > 0) r.price = Math.round((r.price / r.rrp) * v * 100) / 100; r.rrp = v; r.rrpSet = true; }
        draw();
      }));
      $$('[data-cx]', m.el).forEach((b) => (b.onclick = () => { chosen.delete(Number(b.dataset.cx)); draw(); }));
    };
    $('#ceAdd', m.el).onchange = (e) => {
      const id = parseInt(e.target.value, 10);
      e.target.value = '';
      const p = catMap.get(id) || sup()?.items.find((x) => x.product_id === id);
      if (!p) { toast('Оберіть товар зі списку', true); return; }
      const have = chosen.get(id);
      if (have) have.qty += 1;
      else chosen.set(id, { product_id: id, name: p.name, article: p.article || '', qty: 1, price: srcPrice(id) ?? p.price, rrp: srcRrp(id) ?? p.rrp ?? 0, orig: false, priceSet: false, rrpSet: false });
      draw();
    };
    $('#ceSrc', m.el).onchange = (e) => {
      src = e.target.value;
      // інше джерело — ціни з нього (крім змінених вручну)
      for (const r of chosen.values()) if (!r.rrpSet) r.rrp = (src === origSrc && r.orig ? items.find((i) => i.product_id === r.product_id)?.rrp : undefined) ?? srcRrp(r.product_id) ?? r.rrp;
      for (const r of chosen.values()) if (!r.priceSet) r.price = (src === origSrc && r.orig ? items.find((i) => i.product_id === r.product_id)?.price : undefined) ?? srcPrice(r.product_id) ?? r.price;
      fillCat();
      draw();
    };
    fillCat();
    draw();
    $('#ceSave', m.el).onclick = async (e) => {
      const f = Object.fromEntries(new FormData($('#ceF', m.el)));
      const rows = [...chosen.values()].filter((r) => r.qty > 0);
      if (!rows.length) { toast('Додайте хоча б один товар', true); return; }
      // ціна йде на сервер, якщо змінена вручну або товар лишився з того самого джерела (щоб не загубити поточну ціну)
      const its = rows.map((r) => ({ product_id: r.product_id, qty: r.qty, ...(r.priceSet || r.rrpSet || (r.orig && src === origSrc) ? { price: r.price } : {}), ...(r.rrpSet ? { rrp: r.rrp } : {}) }));
      // Бракує в закупівлі — додати в закупівлю (з рахунком — перевиставлення).
      let addToSupply = false;
      if (src) {
        const short = rows.filter((r) => r.qty > Math.max(0, leftOf(r.product_id) ?? 0)).map((r) => `${r.name} × ${r.qty - Math.max(0, leftOf(r.product_id) ?? 0)}`);
        if (short.length) {
          if (!(await confirmDanger(`Додати в закупівлю ${sup()?.number || ''}?`, `Бракує в закупівлі: ${esc(short.join(', '))}. Товар буде додано в закупівлю${/Очікує рахунок|Чернетка/.test(sup()?.status_name || '') ? '' : ' — рахунок доведеться переробити (запит у «Фінансові питання»)'}.`, 'Додати й зберегти'))) return;
          addToSupply = true;
        }
      }
      const btn = e.target.closest('button');
      btn.disabled = true;
      try {
        const r = await api('PUT', `/api/b2b/clients/${o.id}/edit`, { ...f, supply_id: src || null, items: its, add_to_supply: addToSupply });
        m.close();
        toast(r.crmOld ? `Збережено. Скасуйте в LP-CRM старе замовлення № ${r.crmOld}; нове — після підтвердження партнером` : r.pending ? 'Збережено — партнер має підтвердити зміни' : 'Збережено');
        viewClient(o.id);
      } catch (er) { toast(er.message, true); btn.disabled = false; }
    };
  }

  // ---------------------------------------------------------------- кошик
  let trashPartner = '';
  async function viewTrash() {
    const [rows, partners] = await Promise.all([api('GET', `/api/b2b/trash${trashPartner ? `?partner=${trashPartner}` : ''}`), api('GET', '/api/b2b/partners')]);
    const KIND = { supply: 'Закупівля', client: 'Замовлення клієнта', item: 'Товар із закупівлі' };
    main.innerHTML = `
      <div class="head-row"><h2>Кошик</h2><select id="trP" aria-label="Партнер" style="max-width:260px"><option value="">Усі партнери</option>${partners.map((p) => `<option value="${p.id}" ${String(trashPartner) === String(p.id) ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div>
      <div class="alert info help" style="margin-bottom:12px">Видалені закупівлі й замовлення клієнтів (можна відновити) і прибрані з закупівель товари. Партнер бачить свій кошик, але видаляти не може (лише свої чернетки).</div>
      ${rows.length ? `<table class="list"><thead><tr><th>Коли</th><th>Що</th><th class="hide-m">Партнер</th><th class="r">Сума</th><th>Хто видалив</th><th></th></tr></thead><tbody>
        ${rows.map((r) => `<tr><td class="small nowrap">${esc(fmtDateTime(r.deleted_at))}</td>
          <td><span class="small muted">${KIND[r.kind] || r.kind}</span><div>${esc(r.title)}</div></td>
          <td class="hide-m small">${esc(r.partner)}</td><td class="r nowrap">${money(r.total)}</td>
          <td class="small">${esc(r.deleted_by)}${r.by_partner ? ' <span class="badge">партнер</span>' : ''}</td>
          <td class="r">${r.restored_at ? `<span class="small muted">відновлено ${esc(fmtDateTime(r.restored_at))}${r.restored_by ? ` · ${esc(r.restored_by)}` : ''}</span>${r.order_id ? ` <a class="btn sm" href="#/${r.kind === 'client' ? 'b2bclients' : 'b2borders'}/${r.order_id}">Відкрити</a>` : ''}`
            : r.can_restore ? `<button class="btn sm" data-rs="${r.id}">↩️ Відновити</button>` : ''}</td></tr>`).join('')}</tbody></table>`
        : '<div class="card empty"><div class="big">Кошик порожній</div>Тут з’являться видалені закупівлі, замовлення клієнтів і прибрані з закупівель товари.</div>'}`;
    $('#trP').onchange = (e) => { trashPartner = e.target.value; viewTrash(); };
    $$('[data-rs]').forEach((b) => (b.onclick = async () => {
      b.disabled = true;
      try { const r = await api('POST', `/api/b2b/trash/${b.dataset.rs}/restore`); toast('Відновлено'); location.hash = `#/${r.kind === 'client' ? 'b2bclients' : 'b2borders'}/${r.id}`; }
      catch (er) { toast(er.message, true); b.disabled = false; }
    }));
  }

  return { viewPartners, viewCatalog, viewOrders, viewClients, viewTrash, pct, fmtDay };
}
