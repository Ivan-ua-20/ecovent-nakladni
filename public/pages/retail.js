// Рітейл → Розетка (кабінет постачальника): замовлення дропшипінгу з груповими діями (підтвердити, ТТН, маркування,
// у LP-CRM), товари й ціни закупівлі (завантаження з Кабінету, прайс на Розетку не відправляємо), налаштування кабінетів і вебхука.
import { esc, money } from '../invoice.js';
import { $, $$, main, api, toast, modal, telLink, confirmDanger, fmtDateTime, takeHashQuery, setTabBadge } from '../core/ui.js';
import { downloadXlsx } from '../core/xlsx.js';
import { icon } from '../core/icons.js';
import { fpLayout, wireFp, fpGroup, fpBtn, fpKpi } from './b2b-shared.js';

const VIEWS = { '': 'Усі', todo: 'До підтвердження', noinv: 'Чекає рахунок', ready: 'Можна створити ТТН', nottn: 'Без ТТН', ttnwait: 'ТТН створена — не передано', nocrm: 'Не в LP-CRM', crmnew: 'В LP-CRM — Нове', docs: 'З документами', ret_wait: 'Повернуто — очікуємо отримання', ret_got: 'Повернуто — отримано', ctl: 'Контроль LP-CRM' };
const RET_VIEWS = ['ret_wait', 'ret_got'];
// Контроль LP-CRM за ТТН: чому замовлення у списку (порожньо — усе гаразд). Звіряємо поле ТТН у LP-CRM, не статус.
const normT = (v) => String(v || '').replace(/\s/g, '').toUpperCase();
function ctlWhy(o) {
  if (!o.ttn || o.status === 'deleted') return '';
  if (!o.crm_id && !o.crm_code) return 'Не додано в LP-CRM';
  if (!o.crm_checked_at || normT(o.crm_ttn) === normT(o.ttn)) return '';
  if (/не знайдено/i.test(o.crm_status || '')) return 'Не знайдено в LP-CRM (перевірте номер або передайте знову)';
  return o.crm_ttn ? `У LP-CRM інша ТТН: ${o.crm_ttn}` : 'ТТН не внесена в LP-CRM';
}
// Копіювання: кнопка біля поля (№, ПІБ, телефон, ТТН, рахунок, № LP-CRM…) і «усе замовлення» одним текстом.
// Обробник один на документ (фаза перехоплення) — клік по кнопці не відкриває картку рядка.
const cp = (v, what, { label = icon('copy'), cls = '' } = {}) => (v || v === 0 ? `<button type="button" class="ret-cp rz-cp ${cls}" data-rcp="${esc(v)}" data-rcpw="${esc(what)}" title="Копіювати ${esc(what)}" aria-label="Копіювати ${esc(what)}">${label}</button>` : '');
export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* немає доступу до буфера — старий спосіб */ }
  const ta = document.createElement('textarea');
  ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.append(ta); ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { /* */ }
  ta.remove();
  return ok;
}
document.addEventListener?.('click', async (e) => {
  const b = e.target?.closest?.('[data-rcp]');
  if (!b) return;
  e.stopPropagation(); e.preventDefault();
  if (await copyText(b.dataset.rcp)) {
    toast(`Скопійовано ${b.dataset.rcpw}${b.dataset.rcp.length < 60 ? `: ${b.dataset.rcp}` : ''}`);
    b.classList.add('done'); setTimeout(() => b.classList.remove('done'), 1200);
  } else toast('Не вдалося скопіювати — виділіть текст і натисніть Ctrl+C', true);
}, true);
const prodText = (o) => o.products.map((p) => `${p.name || p.supplierCode} × ${p.quantity} (арт. ${p.supplierCode})`).join('; ');
// Код відділення з Розетки інколи — внутрішній ідентифікатор НП (UUID): людині він не потрібен, показуємо лише короткий номер.
const addrText = (o) => [o.city, o.street].filter(Boolean).join(', ') + (o.address_id && !/^[0-9a-f-]{20,}$/i.test(o.address_id) ? ` · відд. ${o.address_id}` : '');
// Усе замовлення одним текстом (для месенджера, листа, LP-CRM).
const orderText = (o) => [
  ['№ Розетки', o.order_num], ['Дата', o.created_at ? fmtDateTime(String(o.created_at).replace(' ', 'T')) : ''], ['Клієнт', o.customer], ['Телефон', o.phone],
  ['Адреса', addrText(o)], ['Товари', prodText(o)], ['Післяплата', o.cod ? `${money(o.cod)} грн` : ''], ['ТТН', o.ttn], ['ТТН повернення', o.return_ttn || o.ret_ttn],
  ['Статус', o.status_name], ['Рахунок Вчасно', o.invoice_no], ['LP-CRM', o.crm_id ? `№ ${o.crm_id}` : ''],
].filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join('\n');
// Вибрані замовлення — таблицею (вставляється в Excel / Google Таблиці по колонках).
const ordersTsv = (list) => [['№ Розетки', 'Дата', 'Клієнт', 'Телефон', 'Адреса', 'Товари', 'Післяплата', 'ТТН', 'ТТН повернення', 'Статус', 'Рахунок Вчасно', '№ LP-CRM'].join('\t'),
  ...list.map((o) => [o.order_num, String(o.created_at || '').slice(0, 16), o.customer, o.phone, addrText(o), prodText(o), o.cod || '', o.ttn, o.return_ttn || o.ret_ttn || '', o.status_name, o.invoice_no, o.crm_id]
    .map((v) => String(v ?? '').replace(/[\t\n]+/g, ' ')).join('\t'))].join('\n');
const isCtl = () => String(globalThis.location?.hash || '').startsWith('#/rzctl');
const isRet = (o) => !!(o.return_ttn || o.ret_ttn || o.status === 'delivery_refused' || [102, 103, 108].includes(Number(o.tracking_code)));
const retTtn = (o) => o.return_ttn || o.ret_ttn || '';
const daysSince = (iso) => (iso ? Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 864e5)) : 0);
const GAP_MS = 2000; // пауза між замовленнями в групових діях
const RETRY_MS = [5000, 10000, 20000]; // якщо Розетка все ж відповіла «забагато запитів»
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Етапи замовлення — строго по черзі: 1 підтвердити → 2 Розетка звіряє документи (ЮЗД) → 3 ТТН → 4 маркування і LP-CRM.
// blockedWhy(o, дія) — чому дію зараз не можна (порожньо — можна).
const UZD_OK = ['verified', 'skipped'];
// Автопідтвердження: опис розкладу й позначка в замовленні.
const autoText = (a) => `кожні ${a.auto_every} хв${a.auto_delay ? `, замовлення старші за ${a.auto_delay} хв` : ''}${a.auto_from && a.auto_to ? `, з ${a.auto_from} до ${a.auto_to}` : ', цілодобово'}`;
const autoNote = (o) => (o.auto_error && ['new', 'updated'].includes(o.status) ? `<div class="small" style="color:var(--bad);max-width:240px">${esc(o.auto_error)}</div>`
  : o.auto_at ? `<div class="small muted">підтверджено автоматично ${esc(fmtDateTime(o.auto_at))}</div>` : '');
const isConfirmed = (o) => !['new', 'updated', 'deleted'].includes(o.status);
function blockedWhy(o, k) {
  if (o.status === 'deleted') return 'замовлення видалене';
  if (k === 'confirm') return ['new', 'updated'].includes(o.status) ? '' : 'вже підтверджене';
  if (k === 'ttn') {
    if (!isConfirmed(o)) return 'спершу підтвердіть замовлення';
    if (o.ttn) return 'ТТН уже є';
    if (!['confirmed', 'problem'].includes(o.status)) return `статус «${o.status_name}»`;
    if (!UZD_OK.includes(o.uzd_status)) return 'Розетка ще не звірила документи (ЮЗД)';
    return '';
  }
  if (k === 'mark') return o.ttn ? '' : 'ще немає ТТН';
  if (k === 'crm') return o.crm_id || o.crm_code ? 'уже в LP-CRM' : !o.ttn ? 'спершу створіть ТТН' : '';
  if (k === 'retgot') return !isRet(o) ? 'не повернення' : o.ret_got_at ? 'вже позначено отриманим' : '';
  return '';
}
// ---------- Етапи замовлення: плитки над списком, стан у рядку, «наступна дія» ----------
const TILES = [['todo', 'Підтвердити'], ['s_docs', 'Документи'], ['s_ttn', 'Створити ТТН'], ['s_hand', 'Передати НП'], ['ret_wait', 'Повернення']];
// Панель «Фільтри» збоку. s_ttn, s_hand, s_road — ті самі умови, що й у плиток, тож числа завжди збігаються.
const STAGE_F = [['', 'Усі'], ['todo', 'До підтвердження'], ['noinv', 'Чекає рахунок'], ['s_ttn', 'Можна створити ТТН'], ['nottn', 'Без ТТН'], ['s_hand', 'ТТН створена — не передано'], ['s_road', 'У дорозі'], ['nocrm', 'Не в LP-CRM'], ['crmnew', 'В LP-CRM — Нове'], ['docs', 'З документами']];
const RET_F = [['ret_wait', 'Очікуємо отримання'], ['ret_got', 'Отримано']];
const plural = (n, a, b, c) => { const d = n % 10, h = n % 100; return d === 1 && h !== 11 ? a : d >= 2 && d <= 4 && (h < 12 || h > 14) ? b : c; };
const shortAt = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('uk-UA', { timeZone: 'Europe/Kyiv', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }); };
const agoText = (iso) => { const m = Math.floor((Date.now() - Date.parse(iso)) / 6e4); return m < 1 ? 'щойно' : m < 60 ? `${m} хв тому` : fmtDateTime(iso); };
// Скільки годин ще можна додати ТТН у реєстр НП (72 год від першого друку маркування з порталу); null — ще не друкували.
const regHours = (o) => (o.printed_at && o.printed_ttn === o.ttn ? Math.max(0, Math.ceil(72 - (Date.now() - Date.parse(o.printed_at)) / 36e5)) : null);
// Етап замовлення — ті самі умови, що й лічильники плиток на сервері (STAGE_SQL s_*).
export function stageOf(o) {
  if (o.status === 'deleted') return 'cancel';
  if (['new', 'updated'].includes(o.status)) return 'todo';
  if (isRet(o)) return 'ret';
  if (o.status === 'closed') return 'done';
  if (!o.ttn && ['confirmed', 'problem'].includes(o.status)) return UZD_OK.includes(o.uzd_status) ? 's_ttn' : 's_docs';
  if (o.ttn && ['confirmed', 'problem', 'shipping'].includes(o.status) && Number(o.tracking_code ?? 1) === 1) return 's_hand';
  return 's_road';
}
export function stateOf(o) {
  const k = stageOf(o);
  const d = daysSince(o.ttn_at);
  if (k === 'todo') return { k, cls: 'warn', label: o.status === 'updated' ? 'Оновлене' : 'Нове', why: o.auto_error || 'чекає підтвердження', bad: !!o.auto_error };
  if (k === 's_docs') {
    if (o.uzd_status === 'problem') return { k, cls: 'bad', label: 'Проблема з документами', why: o.uzd_reason || 'Розетка не прийняла документи', bad: true };
    return { k, cls: '', label: 'Чекаємо документи', why: o.document_link || o.invoice_no ? 'Розетка звіряє документи' : 'рахунку ще немає' };
  }
  if (k === 's_ttn') return { k, cls: 'info', label: 'Готове до ТТН', why: 'документи звірено' };
  if (k === 's_hand') return { k, cls: d >= 3 ? 'bad' : 'warn', label: 'ТТН створено', why: d ? `не передано ${d} ${plural(d, 'день', 'дні', 'днів')}` : 'ще не передано Новій пошті', bad: d >= 3 };
  if (k === 's_road') return { k, cls: 'info', label: 'У дорозі', why: o.tracking_status || o.status_name };
  if (k === 'ret') return o.ret_got_at ? { k, cls: 'ok', label: 'Повернення отримано', why: shortAt(o.ret_got_at) } : { k, cls: 'bad', label: 'Повертається', why: o.ret_note || o.ret_status || 'чекаємо посилку назад', bad: !!o.ret_note };
  if (k === 'done') return { k, cls: 'ok', label: 'Виконано', why: o.tracking_status || 'покупець отримав' };
  return { k, cls: 'bad', label: 'Видалене', why: 'скасовано в Розетці' };
}
// Одна наступна дія; free — доступна й тому, хто лише переглядає. Порожньо — від нас нічого не потрібно.
export function nextAct(o) {
  const k = stageOf(o);
  if (k === 'todo') return o.sn_required && !cardOpen() ? { k: 'open', label: 'Вписати серійні №' } : { k: 'confirm', label: 'Підтвердити' };
  if (k === 's_docs') return o.uzd_status === 'problem' ? (o.document_link ? { k: 'doc', label: 'Відкрити документ', bad: true, free: true } : { k: 'open', label: 'Переглянути', bad: true, free: true }) : null;
  if (k === 's_ttn') return { k: 'ttn', label: 'Створити ТТН' };
  if (k === 'ret') return o.ret_got_at ? null : { k: 'retgot', label: 'Отримали посилку' };
  if (['s_hand', 's_road'].includes(k) && o.ttn && !o.crm_id && !o.crm_code) return { k: 'crm', label: 'Додати в LP-CRM' };
  if (k === 's_hand') {
    const h = regHours(o);
    if (h == null) return { k: 'mark', label: 'Друк маркування', free: true };
    if (h && !o.registry_no) return { k: 'reg', label: 'Створити реєстр' };
  }
  return null;
}
const cardOpen = () => /^#\/rzorders\/[^?/]+/.test(String(globalThis.location?.hash || ''));
function nextText(o) {
  const k = stageOf(o), a = nextAct(o), s = stateOf(o);
  if (k === 'todo') return ['Підтвердьте замовлення', o.auto_error ? `Автоматично не вийшло: ${o.auto_error}` : `Після цього Розетка чекатиме рахунок у Вчасно і звірить документи.${o.sn_required ? ' Спершу впишіть серійні номери товарів нижче.' : ''}`];
  if (k === 's_docs') return o.uzd_status === 'problem' ? ['Документи не пройшли звірку', `${o.uzd_reason || 'Розетка не назвала причину'}. Виправте документ у Вчасно.`]
    : ['Чекаємо на Розетку', o.document_link || o.invoice_no ? 'Документи звіряються. Щойно буде готово, тут з’явиться кнопка «Створити ТТН».' : 'Рахунку ще немає. Коли він з’явиться і Розетка його звірить, можна буде створити ТТН.'];
  if (k === 's_ttn') return ['Можна створювати ТТН', 'Документи звірено. Перевірте місця й точку відвантаження нижче.'];
  if (a?.k === 'crm') return ['Додайте замовлення в LP-CRM', 'ТТН уже створено, але в LP-CRM цього замовлення немає.'];
  if (k === 's_hand') return a?.k === 'mark' ? ['Надрукуйте маркування й передайте посилку', s.bad ? `ТТН створено, але ${s.why}.` : 'ТТН готова.']
    : a?.k === 'reg' ? ['Додайте посилку в реєстр Нової пошти', 'Маркування надруковано. Реєстр зручний, коли здаєте кілька посилок разом: їх можна вибрати у списку.']
      : ['Передайте посилку Новій пошті', o.registry_no ? `ТТН у реєстрі № ${o.registry_no}.${s.bad ? ` Посилку ${s.why}.` : ''}` : s.bad ? `Посилку ${s.why}.` : 'Маркування надруковано.'];
  if (k === 's_road') return ['Дій не потрібно', s.why];
  if (k === 'ret') return o.ret_got_at ? ['Повернення отримано', `Посилку забрали ${shortAt(o.ret_got_at)}.`] : ['Посилка повертається до вас', o.ret_note || 'Коли заберете її, позначте це тут. Нову пошту перевіряємо щогодини самі.'];
  if (k === 'done') return ['Замовлення виконано', 'Покупець отримав посилку.'];
  return ['Замовлення скасовано', 'Розетка видалила це замовлення.'];
}
const n2 = (v) => { const x = parseFloat(String(v ?? '').replace(/\s/g, '').replace(',', '.')); return Number.isFinite(x) ? x : 0; };

export function createRetailPages(ctx) {
  const can = (p) => (ctx.can ? ctx.can(p) : true);
  let filter = { view: '', q: '' };
  let lastSyncTry = 0;
  let listIds = []; // порядок останнього списку — для «‹ 3 з 40 ›» у картці
  let backTo = '#/rzorders';
  let busy = false; // йде групова дія — список не перемальовуємо

  // ---------------------------------------------------------------- замовлення
  // Відкриття сторінки: оновлення з Розетки у фоні (не частіше разу на 2 хв); прийшли нові дані — перемальовуємо.
  function bgSync() {
    if (Date.now() - lastSyncTry < 120e3) return;
    lastSyncTry = Date.now();
    api('POST', '/api/rzs/sync', {}).then((r) => {
      const err = r?.results?.find((x) => x.error);
      if (err) toast(`Оновлення з Розетки: ${err.error}`, true);
      // Перемальовуємо лише якщо щось справді змінилось і людина зараз нічого не вибирає (інакше зник би вибір).
      if (!(r?.results || []).some((x) => x.changed || x.crm || x.crmNums) || !/^#\/rzorders(\?|$)/.test(location.hash)) return;
      if (!document.querySelector('.modal-bg') && !$$('[data-sel]').some((x) => x.checked) && !busy) viewOrders();
      else if (!$('#rzFresh') && $('#rzBulk')) {
        $('#rzBulk').insertAdjacentHTML('beforebegin', '<div class="alert info small" id="rzFresh" style="margin-bottom:8px">З Розетки прийшли зміни — <a href="#" id="rzFreshGo">оновити список</a>.</div>');
        $('#rzFreshGo').onclick = (ev) => { ev.preventDefault(); viewOrders(); };
      }
    }).catch(() => 0);
  }
  const cardId = () => (/^#\/rzorders\/([^?/]+)/.exec(String(location.hash)) || [])[1] || '';
  const listOpen = () => /^#\/(rzorders|rzctl)(\?|$)/.test(String(location.hash));
  // Після дії перемальовуємо те, що зараз відкрито: картку або список.
  const refresh = () => (cardId() ? viewOrder(decodeURIComponent(cardId())) : listOpen() ? viewOrders() : null);
  const openCard = (id) => { backTo = isCtl() ? '#/rzctl' : '#/rzorders'; location.hash = `#/rzorders/${encodeURIComponent(id)}`; };

  async function viewOrders(id) {
    if (id) return viewOrder(id);
    const hq = takeHashQuery();
    if (hq != null) filter = { view: '', q: hq };
    if (filter.view === 'ctl' && !isCtl()) filter.view = ''; // «Розетка» після «Контролю» — звичайний список
    bgSync();
    const qs = new URLSearchParams(Object.entries({ status: filter.view, q: filter.q }).filter(([, v]) => v)).toString();
    const d = await api('GET', `/api/rzs/orders${qs ? `?${qs}` : ''}`);
    if (!listOpen()) return; // поки вантажилось, відкрили інше
    const { rows, counts, statuses, accounts } = d;
    const stages = d.stages || {};
    listIds = rows.map((o) => o.id);
    setTabBadge('rzctl', counts.ctl || 0);
    const ctl = filter.view === 'ctl';
    const lastSync = accounts.map((a) => a.synced_at).filter(Boolean).sort().pop();
    const failed = accounts.filter((a) => a.sync_error);
    const cnt = (k) => (RET_VIEWS.includes(k) || statuses[k] ? counts[k] : k ? stages[k] : stages.total) || 0;
    const isTile = (k) => filter.view === k || (k === 'ret_wait' && filter.view === 'ret_got');
    const late = stages.ttnwait && daysSince(stages.ttnwait_at) >= 3;
    // «Документи» і «Чекає рахунок» — майже одне й те саме (плитка рахує ще й рахунки на звірці): підсвічуємо, лише коли збіглись.
    const isF = (k) => filter.view === k || (k === 'noinv' && filter.view === 's_docs' && cnt(k) === cnt('s_docs'));
    const fRow = ([k, t]) => fpBtn(`<span>${esc(t)}</span><span class="rzn-fn">${cnt(k)}</span>`, isF(k), `data-v="${esc(k)}" aria-pressed="${isF(k)}"${cnt(k) ? '' : ' data-zero'}${k === 's_hand' && cnt(k) ? ' data-alarm' : ''}`);
    const tile = TILES.find(([k]) => k === filter.view), ret = RET_F.find(([k]) => k === filter.view);
    const viewName = ret ? `Повернення: ${ret[1].toLowerCase()}` : (STAGE_F.find(([k]) => k === filter.view) || tile || [])[1] || (statuses[filter.view] ? `Статус Розетки: ${statuses[filter.view]}` : VIEWS[filter.view] || '');
    const shown = filter.q ? rows.length : cnt(filter.view);
    const layout = (body) => (ctl ? body : fpLayout(`${fpGroup('Пошук', `<input id="rzQ" type="search" placeholder="№, клієнт, телефон, ТТН…" value="${esc(filter.q)}" aria-label="Пошук замовлення: номер, клієнт, телефон, ТТН, рахунок">`)}
        ${fpGroup('Етапи', STAGE_F.map(fRow).join(''))}
        ${fpGroup('Повернення', RET_F.map(fRow).join(''))}
        ${fpGroup('Статус Розетки', Object.entries(statuses).map(fRow).join(''))}`,
      `<div class="rzn-cur"><b>${esc(viewName)}</b><span class="muted">${shown}${filter.q && rows.length >= 300 ? '+' : ''} ${plural(shown, 'замовлення', 'замовлення', 'замовлень')}${filter.q ? ` · пошук «${esc(filter.q)}»` : ''}</span>${filter.view || filter.q ? '<button type="button" class="btn rzn-link" id="rzReset">Скинути фільтр</button>' : ''}</div>${body}`,
      { summary: `${viewName} · ${shown}` }).replace('class="fp"', 'class="fp rzn-fp"'));
    main.innerHTML = `
      <div class="head-row"><h2>${ctl ? 'Розетка: контроль LP-CRM' : 'Розетка: замовлення'}</h2><div class="btn-row">
        ${accounts.length ? `<button class="btn rzn-link" id="rzState"><span class="rzn-dot${failed.length ? ' bad' : ''}"></span>${failed.length ? 'Оновлення не вдалося' : lastSync ? `Оновлено ${esc(agoText(lastSync))}` : 'Ще не оновлювалось'}</button>` : ''}
        ${can('retail.edit') ? '<button class="btn" id="rzFind" title="Знайти за ТТН замовлення, які вже є в LP-CRM, і прив’язати">Знайти в LP-CRM</button>' : ''}<button class="btn" id="rzSync">Оновити з Розетки</button></div></div>
      ${accounts.length ? failed.map((a) => `<div class="alert warn small" style="margin-bottom:10px">Останнє оновлення з Розетки${accounts.length > 1 ? ` («${esc(a.name)}»)` : ''} не вдалося${a.sync_error_at ? ` (${esc(fmtDateTime(a.sync_error_at))})` : ''}: ${esc(a.sync_error)}. Натисніть «Оновити з Розетки» ще раз.</div>`).join('')
        : `<div class="alert warn" style="margin-bottom:12px">Кабінет постачальника Розетки ще не підключено${can('api') ? ' — «Налаштування Розетки»' : ' — зверніться до адміністратора'}.</div>`}
      ${ctl ? '' : `<div class="rzn-stages" aria-label="Що потрібно зробити">${TILES.map(([k, t]) => `<button class="rzn-stage${isTile(k) ? ' on' : ''}${cnt(k) ? '' : ' zero'}${k === 's_hand' && late ? ' al' : ''}" data-v="${k}" aria-pressed="${isTile(k)}"><b>${cnt(k)}</b>${t}</button>`).join('')}</div>`}
      ${ctl ? `<div class="rzn-bar"><input id="rzQ" type="search" placeholder="Номер, клієнт, телефон, ТТН, рахунок" value="${esc(filter.q)}" aria-label="Пошук замовлення"></div>` : ''}
      ${layout(`
      ${ctl ? `<div class="card btn-row rzn-info"><b style="margin-right:auto${rows.length ? ';color:var(--bad)' : ''}">${rows.length ? `Потребують дій: ${rows.length}` : 'Усе гаразд'}</b><button class="btn" id="rzCtlCheck" title="Перечитати ТТН у замовленнях LP-CRM і знайти за ТТН ще не прив’язані">Перевірити в LP-CRM зараз</button>
        <div class="small muted" style="flex-basis:100%">Замовлення Розетки з ТТН за 30 днів, яких <b>немає в LP-CRM</b> (не знайдено за ТТН) або в замовленні LP-CRM <b>не внесена ТТН</b> чи внесена інша (не передано на відправку). Перевіряємо саме ТТН, не статус LP-CRM; автоматично — кожні 10 хв. Виправте в LP-CRM (або «У LP-CRM» тут) — замовлення зникне зі списку після перевірки.</div></div>` : ''}
      ${RET_VIEWS.includes(filter.view) ? `<div class="card btn-row rzn-info"><button class="btn" id="rzRetXls" title="Обидва статуси повернень — окремими аркушами">ТТН повернень (Excel)</button><button class="btn" id="rzRetCopy">Копіювати ТТН (${rows.length})</button><button class="btn" id="rzRetCheck" title="Статус ЕН повернення в Новій пошті">Перевірити в НП</button>
        <div class="small muted" style="flex-basis:100%">Повернення — замовлення з ТТН повернення від Розетки, статусом «Відмова від отримання» або відмовою в трекінгу НП (за 120 днів). «Отримали» — за статусом ЕН повернення в Новій пошті (перевірка щогодини) або позначено вручну.</div></div>` : ''}
      <div id="rzBulk" class="btn-row card rzn-bulk" hidden></div>
      ${rows.length ? `<div class="card rzn-tw"><table class="rzn-list"><thead><tr><th style="width:40px"><input type="checkbox" id="rzAll" aria-label="Обрати всі"></th>
        <th>Замовлення</th><th>Клієнт</th><th>Товар</th><th class="r">Післяплата</th><th>Стан</th><th>LP-CRM</th><th style="width:176px">Наступна дія</th></tr></thead><tbody>
        ${rows.map((o) => {
          const s = stateOf(o), a = can('retail.edit') || nextAct(o)?.free ? nextAct(o) : null, p = o.products[0] || {};
          return `<tr data-o="${esc(o.id)}">
          <td class="c0" data-nosel><input type="checkbox" data-sel="${esc(o.id)}" aria-label="Обрати ${esc(o.order_num)}"></td>
          <td class="c1 nowrap"><a href="#/rzorders/${encodeURIComponent(o.id)}"><b>${esc(o.order_num || o.id.slice(0, 8))}</b></a>${cp(o.order_num, '№ замовлення')}<div class="small muted">${esc(shortAt(o.created_at.replace(' ', 'T')))}</div>${accounts.length > 1 ? `<div class="small muted">${esc(o.account || '')}</div>` : ''}</td>
          <td class="c2">${esc(o.customer)}<div class="small muted">${esc(o.city || '')}</div></td>
          <td class="c3">${esc(p.name || p.supplierCode || '—')}${p.quantity > 1 ? ` × ${p.quantity}` : ''}${o.products.length > 1 ? `<div class="small muted">і ще ${o.products.length - 1} ${plural(o.products.length - 1, 'товар', 'товари', 'товарів')}</div>` : ''}</td>
          <td class="c4 r nowrap">${o.cod ? money(o.cod) : '<span class="small muted">без післяплати</span>'}</td>
          <td class="c5"><span class="badge ${s.cls}">${esc(s.label)}</span><div class="small${s.bad ? ' rzn-bad' : ' muted'}">${esc(s.why)}</div>${o.ttn && !['s_docs', 's_ttn'].includes(s.k) ? `<div class="small nowrap">${esc(o.ttn)}${cp(o.ttn, 'ТТН')}</div>` : ''}</td>
          <td class="c6">${o.crm_id ? `<span class="nowrap">№ ${esc(o.crm_id)}${cp(o.crm_id, '№ LP-CRM')}</span>` : o.crm_code ? 'передано' : '<span class="muted">немає</span>'}${o.crm_status ? `<div class="small muted">${esc(o.crm_status)}</div>` : ''}${ctlWhy(o) && (o.crm_id || o.crm_code) ? `<div class="small rzn-bad">${esc(ctlWhy(o))}</div>` : ''}</td>
          <td class="c7" data-nosel>${a ? `<button class="btn rzn-act${a.bad ? ' bad' : ''}" data-act="${a.k}" data-id="${esc(o.id)}">${esc(a.label)}</button>` : '<span class="small muted">дій не потрібно</span>'}</td></tr>`;
        }).join('')}</tbody></table></div>${rows.length >= 300 ? '<div class="small muted" style="margin-top:8px">Показано перші 300 — скористайтесь пошуком.</div>' : ''}`
        : `<div class="card empty"><div class="big">Замовлень немає</div>${filter.view || filter.q ? 'Змініть фільтр або пошук.' : 'Нові замовлення Розетки з’являються тут автоматично або кнопкою «Оновити з Розетки».'}</div>`}`)}`;
    if (!ctl) wireFp();
    $('#rzState') && ($('#rzState').onclick = () => stateDialog(d));
    $('#rzSync').onclick = async (e) => {
      e.currentTarget.disabled = true;
      e.currentTarget.innerHTML = '<span class="spinner"></span> Оновлюю…';
      try { const r = await api('POST', '/api/rzs/sync', { force: true }); const err = r.results?.find((x) => x.error); const lk = r.results?.reduce((t, x) => t + (x.crm || 0), 0) || 0; toast(err ? err.error : `Оновлено: ${r.results?.reduce((t, x) => t + (x.saved || 0), 0) || 0} замовлень${lk ? ` · знайдено в LP-CRM за ТТН: ${lk}` : ''}`, !!err); } catch (er) { toast(er.message, true); }
      refresh();
    };
    const setView = async (v, focus) => {
      filter.view = v;
      const box = $('.rzn-fp .fp-f'), top = box?.scrollTop || 0;
      if (box && !window.matchMedia?.('(min-width: 901px)').matches) box.open = false; // телефон: вибрали — показуємо список
      if (v === 'crmnew') { toast('Перевіряю статуси в LP-CRM…'); await api('POST', '/api/rzs/crm-status', {}).catch((e) => toast(e.message, true)); }
      await viewOrders();
      if ($('.rzn-fp .fp-f')) $('.rzn-fp .fp-f').scrollTop = top; // панель перемальована — лишаємось на тому ж місці
      if (focus) $(`.fp-f [data-v="${v}"]`)?.focus({ preventScroll: true });
      if (RET_VIEWS.includes(filter.view)) retCheck(true);
    };
    $$('[data-v]').forEach((b) => (b.onclick = () => setView(filter.view === b.dataset.v && b.classList.contains('rzn-stage') ? '' : b.dataset.v, b.classList.contains('an7-per'))));
    $('#rzReset') && ($('#rzReset').onclick = () => { filter.q = ''; setView(''); });
    $('#rzFind') && ($('#rzFind').onclick = () => findCrm(null));
    $('#rzCtlCheck') && ($('#rzCtlCheck').onclick = async (e) => {
      e.currentTarget.disabled = true;
      e.currentTarget.innerHTML = '<span class="spinner"></span> Перевіряю в LP-CRM…';
      try { const r = await api('POST', '/api/rzs/control-check', {}); toast(`Перевірено в LP-CRM: ${r.checked}${r.linked ? ` · знайдено за ТТН і прив’язано: ${r.linked}` : ''} · потребують дій: ${r.left}`); } catch (er) { toast(er.message, true); }
      refresh();
    });
    $('#rzRetXls') && ($('#rzRetXls').onclick = () => retExport());
    $('#rzRetCopy') && ($('#rzRetCopy').onclick = async () => {
      const list = [...new Set(rows.flatMap((o) => [retTtn(o) || o.ttn]).filter(Boolean))];
      try { await navigator.clipboard.writeText(list.join('\n')); toast(`Скопійовано ТТН: ${list.length}`); } catch { toast('Не вдалося скопіювати — скористайтесь вивантаженням в Excel', true); }
    });
    $('#rzRetCheck') && ($('#rzRetCheck').onclick = () => retCheck(false));
    let qt;
    $('#rzQ').oninput = (e) => { clearTimeout(qt); qt = setTimeout(async () => { filter.q = e.target.value; await viewOrders(); const el = $('#rzQ'); if (!el) return; el.focus(); el.setSelectionRange(el.value.length, el.value.length); }, 350); };
    $$('[data-nosel]').forEach((td) => (td.onclick = (e) => e.stopPropagation()));
    $$('[data-o]').forEach((tr) => (tr.onclick = (e) => { if (e.ctrlKey || e.metaKey) return; e.preventDefault(); openCard(tr.dataset.o); }));
    const byId = new Map(rows.map((o) => [o.id, o]));
    $$('[data-act]').forEach((b) => (b.onclick = () => runAct(byId.get(b.dataset.id), b.dataset.act, b)));
    wireBulk(rows);
  }

  // «Стан підключення»: оновлення, вебхук, автопідтвердження, файл цін — усе, що раніше стояло рядками над списком.
  function stateDialog(d) {
    const pr = d.prices || {};
    const line = (t, v) => `<dt>${t}</dt><dd>${v}</dd>`;
    modal('Стан підключення', `<div class="form-stack">${d.accounts.map((a) => `<dl class="rzn-dl">${d.accounts.length > 1 ? line('Кабінет', `<b>${esc(a.name)}</b>`) : ''}
        ${line('Оновлено', a.synced_at ? esc(fmtDateTime(a.synced_at)) : 'ще не оновлювалось')}${a.sync_error ? line('Помилка', `<span class="rzn-bad">${esc(a.sync_error)}</span>`) : ''}
        ${line('Миттєві сповіщення', a.hook_at ? `останнє ${esc(fmtDateTime(a.hook_at))}` : 'від Розетки ще не надходили')}
        ${line('Автопідтвердження', a.auto_confirm ? `${esc(autoText(a))}${a.auto_at ? `, останній запуск ${esc(fmtDateTime(a.auto_at))}` : ''}` : 'вимкнено')}</dl>`).join('')}
        <dl class="rzn-dl">${line('Ціни товарів', `${pr.imported_at ? `файл завантажено ${esc(fmtDateTime(pr.imported_at))}` : 'файл ще не завантажували'}${pr.changed_at ? `, остання зміна ціни ${esc(fmtDateTime(pr.changed_at))}` : ''}`)}</dl>
        <div class="btn-row">${can('refs.edit') ? '<a class="btn sm" href="#/rzpricelog" data-close>Журнал цін</a>' : ''}${can('api') ? '<a class="btn sm" href="#/rzsettings" data-close>Налаштування Розетки</a>' : ''}</div></div>`,
    { footer: '<button class="btn primary" data-close>Закрити</button>' });
  }

  // Одна дія над одним замовленням — з кнопки «Наступна дія» у списку або з картки. Повертає true, якщо виконано.
  async function runAct(o, k, btn, extra = {}) {
    if (k === 'open') { openCard(o.id); return false; }
    if (k === 'doc') { window.open(o.document_link, '_blank', 'noopener'); api('POST', `/api/rzs/orders/${encodeURIComponent(o.id)}/doc-opened`).catch(() => {}); return false; }
    if (k === 'mark') { await markings([o.id]); refresh(); return true; }
    if (k === 'reg') return registry([o]);
    const inCard = !!cardId();
    // У списку перепитуємо: дія йде одразу в Розетку чи LP-CRM, а натиснути рядок поруч — легко.
    const ask = { confirm: ['Підтвердити замовлення', 'Підтвердити'], ttn: ['Створити ТТН для замовлення', 'Створити ТТН'], crm: ['Додати в LP-CRM замовлення', 'Додати'], retgot: ['Посилку отримано? Замовлення', 'Отримали'] }[k];
    if (ask && !inCard && !(await confirmDanger(`${ask[0]} ${o.order_num}`, `${esc(o.customer)}: ${esc(prodText(o))}`, ask[1]))) return false;
    if (k === 'rettn') {
      if (!(await confirmDanger('Перевипустити ТТН?', `Нова ТТН замінить ${esc(o.ttn)}; стара в Новій пошті автоматично не скасовується.`, 'Перевипустити'))) return false;
    }
    if (btn) { btn.disabled = true; }
    try {
      if (k === 'confirm') {
        const r = await api('POST', `/api/rzs/orders/${o.id}/confirm`, { serials: extra.serials || {} });
        toast(r.warnings?.length ? `Підтверджено з попередженнями: ${r.warnings.join('; ')}` : 'Підтверджено', !!r.warnings?.length);
      } else if (k === 'ttn' || k === 'rettn') {
        const r = await api('POST', `/api/rzs/orders/${o.id}/ttn`, { ...(extra.seats ? { seats: extra.seats } : {}), point: extra.point || null, replace: k === 'rettn' });
        toast(`ТТН ${r.ttn || 'створено'}${r.point ? ` · ${r.point}` : ''}`);
      } else if (k === 'crm') {
        const r = await api('POST', `/api/rzs/orders/${o.id}/crm`, {});
        toast(r.crm_id ? `Додано в LP-CRM: № ${r.crm_id}` : 'Додано в LP-CRM');
      } else if (k === 'retgot' || k === 'retundo') {
        await api('POST', `/api/rzs/orders/${o.id}/return-got`, { got: k === 'retgot' });
        toast(k === 'retgot' ? 'Повернення позначено отриманим' : 'Позначку знято');
      }
    } catch (e) { toast(e.message, true); if (btn) btn.disabled = false; return false; }
    refresh();
    return true;
  }

  // Реєстр Нової пошти: Розетка сама ділить ТТН за точкою відправки. Показуємо, що створено і що не потрапило та чому.
  const regUrl = (acc, n) => `/api/rzs/registries/${acc}/${encodeURIComponent(n)}/pdf`;
  async function registry(list) {
    if (!(await confirmDanger(`Створити реєстр Нової пошти: ${list.length} ТТН?`, 'Після створення ці посилки передаються в Новій пошті одним списком. ТТН, які вже передано або вже в іншому реєстрі, Розетка пропустить.', 'Створити реєстр'))) return false;
    toast('Створюю реєстр…');
    let r;
    try { r = await api('POST', '/api/rzs/registries', { ids: list.map((o) => o.id) }); } catch (e) { toast(e.message, true); return false; }
    modal(r.ok ? 'Реєстр створено' : 'Реєстр не створено', `<div class="form-stack">
      ${r.registries.map((g) => `<div class="btn-row"><div style="margin-right:auto"><b>№ ${esc(g.number)}</b>${cp(g.number, '№ реєстру')}<div class="small muted">${esc([g.point, `посилок: ${g.n}`].filter(Boolean).join(' · '))}</div></div><a class="btn" href="${regUrl(r.account, g.number)}" target="_blank" rel="noopener">Друкувати</a></div>`).join('')}
      ${r.skipped.length ? `<div><b>Не потрапили в реєстр: ${r.skipped.length}</b>${r.skipped.map((x) => `<div class="small">${esc([x.order, x.ttn].filter(Boolean).join(' · '))}: ${esc(x.why)}</div>`).join('')}</div>` : ''}</div>`,
    { footer: '<button class="btn primary" data-close>Зрозуміло</button>' });
    refresh();
    return true;
  }

  // Групові дії: по одному замовленню за запит, з прогресом; що не вдалося — списком.
  function wireBulk(rows) {
    const bar = $('#rzBulk');
    const sel = () => $$('[data-sel]').filter((x) => x.checked).map((x) => x.dataset.sel);
    const byId = new Map(rows.map((r) => [r.id, r]));
    const draw = () => {
      const ids = sel();
      bar.hidden = !ids.length;
      $$('tr[data-o]').forEach((tr) => tr.classList.toggle('sel', ids.includes(tr.dataset.o)));
      bar.innerHTML = ids.length ? `<b>Обрано: ${ids.length}</b>
        ${can('retail.edit') ? '<button class="btn sm" data-b="confirm">Підтвердити</button><button class="btn sm" data-b="ttn">Створити ТТН</button>' : ''}
        <button class="btn sm" data-b="mark">Друк маркування</button>
        ${can('retail.edit') ? '<button class="btn sm" data-b="reg">Створити реєстр НП</button><button class="btn sm" data-b="crm">У LP-CRM</button><button class="btn sm" data-b="find">Знайти в LP-CRM</button>' : ''}
        ${can('retail.edit') && filter.view === 'ret_wait' ? '<button class="btn sm" data-b="retgot">Повернення отримано</button>' : ''}
        <button class="btn sm" data-b="_copy" title="Таблицею: вставляється в Excel / Google Таблиці по колонках">Копіювати</button><button class="btn sm" data-b="_copyttn">Копіювати ТТН</button>
        <button class="btn sm" data-b="_clear">Зняти вибір</button>` : '';
      $$('[data-b]', bar).forEach((b) => (b.onclick = () => run(b.dataset.b)));
      const all = $('#rzAll');
      if (all) all.checked = ids.length > 0 && ids.length === $$('[data-sel]').filter((x) => x.offsetParent).length;
    };
    $$('[data-sel]').forEach((x) => (x.onchange = draw));
    $('#rzAll') && ($('#rzAll').onchange = (e) => { $$('[data-sel]').filter((x) => x.offsetParent).forEach((x) => { x.checked = e.target.checked; }); draw(); });
    const ACT = {
      confirm: { label: 'Підтвердити', run: (id) => api('POST', `/api/rzs/orders/${id}/confirm`, {}) },
      ttn: { label: 'Створити ТТН', run: (id) => api('POST', `/api/rzs/orders/${id}/ttn`, {}) },
      crm: { label: 'У LP-CRM', run: (id) => api('POST', `/api/rzs/orders/${id}/crm`, {}) },
      retgot: { label: 'Повернення отримано', run: (id) => api('POST', `/api/rzs/orders/${id}/return-got`, { got: true }) },
    };
    async function run(k) {
      const ids = sel();
      if (k === '_copy' || k === '_copyttn') {
        const list = ids.map((id) => byId.get(id)).filter(Boolean);
        const text = k === '_copy' ? ordersTsv(list) : [...new Set(list.map((o) => o.ttn).filter(Boolean))].join('\n');
        if (!text) { toast('У вибраних замовленнях немає ТТН', true); return; }
        toast(await copyText(text) ? (k === '_copy' ? `Скопійовано замовлень: ${list.length} — вставте в Excel або Google Таблиці` : `Скопійовано ТТН: ${text.split('\n').length}`) : 'Не вдалося скопіювати', !text);
        return;
      }
      if (k === '_clear') { $$('[data-sel]').forEach((x) => { x.checked = false; }); draw(); return; }
      if (k === 'find') return findCrm(ids);
      if (k === 'mark') {
        const withTtn = ids.filter((id) => !blockedWhy(byId.get(id), 'mark'));
        if (!withTtn.length) { toast('У вибраних замовленнях ще немає ТТН — спершу створіть ТТН', true); return; }
        if (withTtn.length < ids.length) toast(`Без ТТН пропущено: ${ids.length - withTtn.length}`, true);
        return markings(withTtn);
      }
      if (k === 'reg') {
        const list = ids.map((id) => byId.get(id)).filter((o) => o?.ttn && !o.registry_no);
        if (!list.length) { toast('У вибраних замовленнях немає ТТН або вони вже в реєстрі', true); return; }
        if (list.length > 100) { toast('В один раз — до 100 замовлень', true); return; }
        return registry(list);
      }
      const a = ACT[k];
      const todo = ids.filter((id) => !blockedWhy(byId.get(id), k));
      const skipped = ids.filter((id) => blockedWhy(byId.get(id), k)).map((id) => `${byId.get(id).order_num}: ${blockedWhy(byId.get(id), k)}`);
      if (!todo.length) {
        modal(`«${a.label}» — зараз не можна`, `<div class="form-stack small"><div>Етапи йдуть по черзі: підтвердження → Розетка звіряє документи (ЮЗД) → ТТН → маркування і LP-CRM.</div>${skipped.map((x) => `<div>${esc(x)}</div>`).join('')}</div>`, { footer: '<button class="btn primary" data-close>Зрозуміло</button>' });
        return;
      }
      if (!(await confirmDanger(`${a.label}: ${todo.length} замовлень?`, skipped.length ? `Пропущено ${skipped.length} — попередній етап ще не завершено (деталі — після виконання).` : '', a.label))) return;
      const fails = [];
      let ok = 0;
      busy = true;
      bar.querySelectorAll('button').forEach((b) => { b.disabled = true; });
      const label = (t) => { bar.querySelector('b').textContent = t; };
      for (const [i, id] of todo.entries()) {
        if (i) await sleep(k === 'crm' ? 400 : k === 'retgot' ? 50 : GAP_MS); // Розетка блокує часті запити — пауза між замовленнями
        label(`${a.label}: ${i + 1} з ${todo.length}…`);
        for (let attempt = 0; ; attempt++) {
          try { const r = await a.run(id); ok++; if (r?.warnings?.length) fails.push(`${byId.get(id).order_num}: ⚠️ ${r.warnings.join('; ')}`); break; }
          catch (e) {
            if (e.status === 429 && attempt < RETRY_MS.length) {
              for (let s = RETRY_MS[attempt] / 1000; s > 0; s--) { label(`${a.label}: ${i + 1} з ${todo.length} — Розетка просить зачекати, ще ${s} с…`); await sleep(1000); }
              continue;
            }
            fails.push(`${byId.get(id).order_num}: ${e.message}`);
            break;
          }
        }
      }
      busy = false;
      toast(`${a.label}: виконано ${ok} з ${todo.length}`, ok < todo.length);
      if (fails.length || skipped.length) modal('Результат', `<div class="form-stack small">${[...fails, ...skipped].map((x) => `<div>${esc(x)}</div>`).join('')}</div>`, { footer: '<button class="btn primary" data-close>Зрозуміло</button>' });
      refresh();
    }
    draw();
  }

  // Повернення: перевірка ЕН повернення в НП (quiet — у фоні після відкриття вкладки, без повідомлень, якщо нічого нового).
  let retBusy = false;
  async function retCheck(quiet) {
    if (retBusy) return;
    retBusy = true;
    const btn = $('#rzRetCheck');
    if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Перевіряю в НП…'; }
    try {
      const r = await api('POST', '/api/rzs/returns/check', {});
      if (r.skipped) { if (!quiet) toast(r.skipped, true); }
      else if (!quiet || r.got || r.found) toast(`Перевірено в НП: ${r.checked}${r.got ? ` · отримано: ${r.got}` : ''}${r.found ? ` · знайдено ЕН повернення: ${r.found}` : ''}${r.left ? ` · ще ${r.left} — натисніть ще раз` : ''}${r.failed ? ` · помилок: ${r.failed}` : ''}`, !!r.failed);
      if ((!quiet || r.got || r.found) && listOpen() && RET_VIEWS.includes(filter.view) && !busy && !$$('[data-sel]').some((x) => x.checked)) await viewOrders();
    } catch (e) { if (!quiet) toast(e.message, true); }
    retBusy = false;
    const b2 = $('#rzRetCheck');
    if (b2) { b2.disabled = false; b2.textContent = 'Перевірити в НП'; }
  }
  // Excel: усі ТТН з обох статусів повернень — аркуш на статус (без урахування пошуку).
  async function retExport() {
    const d = await api('GET', '/api/rzs/orders?status=ret_all').catch((e) => { toast(e.message, true); return null; });
    if (!d) return;
    const cols = [
      { title: '№ Розетки', width: 14 }, { title: 'Дата замовлення', width: 17 }, { title: 'Клієнт', width: 26 }, { title: 'Телефон', width: 15 }, { title: 'ТТН відправлення', width: 18 },
      { title: 'ТТН повернення', width: 18 }, { title: 'Статус Розетки', width: 20 }, { title: 'Статус повернення (НП)', width: 34 }, { title: 'Отримано', width: 17 }, { title: 'Післяплата', width: 12, fmt: 'money' },
    ];
    const row = (o) => [o.order_num, fmtDateTime(o.created_at.replace(' ', 'T')), o.customer, o.phone, o.ttn, retTtn(o), o.status_name, o.ret_status,
      o.ret_got_at ? `${fmtDateTime(o.ret_got_at)}${o.ret_manual ? ' (вручну)' : ''}` : '', o.cod || ''];
    const wait = d.rows.filter((o) => !o.ret_got_at), got = d.rows.filter((o) => o.ret_got_at);
    downloadXlsx(`rozetka-povernennya-${new Date().toISOString().slice(0, 10)}.xlsx`, [
      { name: 'Очікуємо отримання', cols, rows: wait.map(row) },
      { name: 'Отримано', cols, rows: got.map(row) },
    ]);
    toast(`Вивантажено: очікуємо ${wait.length} · отримано ${got.length}`);
  }

  // Документи відкриває сам браузер з Розетки — повідомляємо портал, щоб це було в «Історії».
  document.addEventListener('click', (e) => {
    const a = e.target?.closest?.('[data-rzdoc]');
    if (a) api('POST', `/api/rzs/orders/${encodeURIComponent(a.dataset.rzdoc)}/doc-opened`).catch(() => {});
  });
  async function markings(ids) {
    const win = window.open('', '_blank');
    if (win) win.document.write('<p style="font:16px sans-serif;padding:24px">Отримую маркування з Розетки…</p>');
    try {
      const res = await fetch('/api/rzs/markings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }) });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Маркування не отримано.');
      const url = URL.createObjectURL(await res.blob());
      if (win) win.location.href = url; else window.open(url, '_blank');
      const skipped = Number(res.headers.get('X-Markings-Skipped')) || 0;
      toast(`Маркувань: ${res.headers.get('X-Markings-Printed') || '?'}${skipped ? ` · пропущено ${skipped} (без ТТН тощо)` : ''}`);
    } catch (e) { win?.close(); toast(e.message, true); }
  }

  // ---------------------------------------------------------------- картка замовлення (окрема сторінка #/rzorders/<id>)
  const seatsTable = (seats, editable = false) => `<div class="rzn-seats"><table class="list"><thead><tr><th>Місце</th><th class="r">Д, см</th><th class="r">Ш, см</th><th class="r">В, см</th><th class="r">Вага, кг</th>${editable ? '<th></th>' : ''}</tr></thead><tbody>
    ${seats.map((s, i) => `<tr><td>${i + 1}</td>${['lengthCm', 'widthCm', 'heightCm', 'weightKg'].map((k) => `<td class="r">${editable ? `<input data-seat="${i}" data-k="${k}" value="${esc(s[k] ?? '')}" inputmode="decimal" style="width:64px" aria-label="Місце ${i + 1}: ${{ lengthCm: 'довжина', widthCm: 'ширина', heightCm: 'висота', weightKg: 'вага' }[k]}">` : esc(s[k] ?? '—')}</td>`).join('')}
      ${editable ? `<td class="r"><button type="button" class="btn sm danger" data-sdel="${i}" aria-label="Прибрати місце ${i + 1}">✕</button></td>` : ''}</tr>`).join('')}</tbody></table></div>`;
  async function viewOrder(id) {
    let o;
    try { o = await api('GET', `/api/rzs/orders/${encodeURIComponent(id)}`); } catch (e) {
      main.innerHTML = `<div class="btn-row" style="margin-bottom:12px"><a class="btn" href="${backTo}">← До списку</a></div><div class="card empty"><div class="big">Замовлення не відкрилось</div>${esc(e.message)}</div>`;
      return;
    }
    if (decodeURIComponent(cardId()) !== o.id) return; // поки вантажилось, відкрили інше
    const edit = can('retail.edit');
    const s = stateOf(o), act = nextAct(o), txt = nextText(o);
    const i = listIds.indexOf(o.id);
    const lv = { todo: 0, s_docs: 1, s_ttn: 2, s_hand: 3, s_road: 4, ret: 4, done: 5, cancel: -1 }[s.k];
    const steps = ['Підтвердити', 'Документи', 'Створити ТТН', 'Передати НП', s.k === 'ret' ? 'Повернення' : 'Доставка'];
    const unitSeats = (p) => (p.own_seats?.length ? p.own_seats : p.cargoSeats || []);
    const canTtn = !blockedWhy(o, 'ttn');
    const reTtn = !!o.ttn && s.k === 's_hand';
    const seats = o.products.flatMap((p) => Array.from({ length: p.quantity }, () => unitSeats(p).map((x) => ({ ...x })))).flat();
    const hrs = regHours(o);
    const inCrm = !!(o.crm_id || o.crm_code);
    const row = (t, v) => (v ? `<dt>${t}</dt><dd>${v}</dd>` : '');
    const docBadge = o.uzd_status === 'problem' ? ['bad', 'є проблема'] : UZD_OK.includes(o.uzd_status) ? ['ok', 'звірено'] : o.document_link || o.invoice_no ? ['', 'звіряються'] : ['', 'ще немає'];
    const showAct = act && (edit || act.free) && !(act.k === 'open');
    main.innerHTML = `
      <div class="rzn-top"><a class="btn" href="${backTo}">← До списку</a>${i >= 0 && listIds.length > 1 ? `<span class="rzn-nav"><button class="btn icon" data-go="${i - 1}" ${i ? '' : 'disabled'} aria-label="Попереднє замовлення">‹</button><span class="small muted nowrap">${i + 1} з ${listIds.length}</span><button class="btn icon" data-go="${i + 1}" ${i < listIds.length - 1 ? '' : 'disabled'} aria-label="Наступне замовлення">›</button></span>` : ''}</div>
      <div class="rzn-title"><h2>Замовлення ${esc(o.order_num || '')}</h2>${cp(o.order_num, '№ замовлення')}<span class="badge ${s.cls}">${esc(s.label)}</span><span class="small muted">${esc(fmtDateTime(o.created_at.replace(' ', 'T')))}${o.account ? ` · ${esc(o.account)}` : ''}</span>
        <button type="button" class="btn" data-rcp="${esc(orderText(o))}" data-rcpw="усе замовлення" title="№, клієнт, телефон, адреса, товари, ТТН, рахунок, LP-CRM — одним текстом">Скопіювати все</button></div>
      ${lv < 0 ? '' : `<ol class="rzn-steps">${steps.map((t, k) => `<li data-n="${k + 1}" class="${k < lv ? 'done' : k === lv ? `cur${s.bad ? ' err' : ''}` : ''}"${k === lv ? ' aria-current="step"' : ''}>${t}</li>`).join('')}</ol>`}
      <div class="card rzn-next${s.bad ? ' err' : showAct ? '' : ' calm'}"><div><b>${esc(txt[0])}</b><br>${esc(txt[1])}</div>${showAct ? `<button class="btn primary" id="rcMain">${esc(act.label)}</button>` : ''}</div>
      <div class="rzn-cols"><div class="rzn-stack">
        <section class="card rzn-sec"><div class="rzn-h"><h3>Товари</h3></div>
          <table class="rzn-prod"><thead><tr><th>Товар</th><th class="r">Кількість</th><th class="r">Ціна закупівлі</th><th>Товар LP-CRM</th></tr></thead><tbody>
          ${o.products.map((p) => `<tr><td>${esc(p.name || '—')}${cp(p.name, 'назву товару')}<div class="small muted">Артикул ${esc(p.supplierCode)}${cp(p.supplierCode, 'артикул')}${p.rzCode ? ` · код Розетки ${esc(p.rzCode)}` : ''}</div>
              ${o.sn_required ? `<label class="small">Серійні номери<input data-sn="${esc(p.supplierCode)}" placeholder="${p.quantity} шт. через кому" value="${esc((p.serialNumbers || []).join(', '))}" ${edit && s.k === 'todo' ? '' : 'disabled'}></label>` : ''}</td>
            <td class="r" data-l="Кількість">${p.quantity} шт.${p.confirmedQuantity != null && p.confirmedQuantity !== p.quantity ? `<div class="small muted">підтв. ${p.confirmedQuantity}</div>` : ''}</td>
            <td class="r nowrap" data-l="Закупівля">${p.purchase_price ? money(p.purchase_price) : '<span class="badge bad">немає</span>'}</td>
            <td class="small" data-l="LP-CRM">${p.product_id ? `ID ${p.product_id}` : '<span class="badge bad">не зіставлено</span>'}</td></tr>`).join('')}</tbody></table>
          <div class="rzn-sum">${o.cod ? `Післяплата: <b>${money(o.cod)} грн</b>` : '<span class="muted">Без післяплати</span>'}</div></section>
        <section class="card rzn-sec"><div class="rzn-h"><h3>Доставка</h3>${o.ttn ? `<button class="btn sm" id="rcMark">Друк маркування</button>${edit && s.k === 's_hand' && !o.registry_no && hrs !== 0 ? '<button class="btn sm" id="rcReg">Створити реєстр НП</button>' : ''}` : ''}</div>
          <dl class="rzn-dl">${row('Куди', `${esc(addrText(o))}${cp(addrText(o), 'адресу')}`)}${row('Спосіб', esc([o.delivery_type, o.delivery_company].filter(Boolean).join(' · ')))}
            ${o.ttn ? `${row('ТТН', `<b>${esc(o.ttn)}</b>${cp(o.ttn, 'ТТН')}${o.ttn_at ? `<div class="small muted">створена ${esc(fmtDateTime(o.ttn_at))}</div>` : ''}`)}
              ${o.current_ttn && o.current_ttn !== o.ttn ? row('Переадресація', `нова ТТН <b>${esc(o.current_ttn)}</b>${cp(o.current_ttn, 'нову ТТН')}`) : ''}
              ${row('Стан посилки', esc(o.tracking_status || 'ще не передано'))}
              ${row('Реєстр НП', o.registry_no ? `№ <b>${esc(o.registry_no)}</b>${cp(o.registry_no, '№ реєстру')} <a href="${regUrl(o.account_id, o.registry_no)}" target="_blank" rel="noopener">друкувати</a>` : s.k === 's_hand' ? 'ще не додано' : '')}
              ${row('Маркування', hrs != null ? `надруковано ${esc(fmtDateTime(o.printed_at))}` : s.k === 's_hand' ? 'з порталу ще не друкували' : '')}` : ''}</dl>
          ${s.k === 's_hand' && !o.registry_no && hrs != null ? `<div class="rzn-note${hrs ? '' : ' bad'}">${hrs ? `У реєстр Нової пошти цю ТТН можна додати ще ${hrs} год (не пізніше 72 годин від першого друку).` : 'Минуло понад 72 години від першого друку: у реєстр ця ТТН уже не потрапить. Потрібен реєстр — перевипустіть ТТН.'}</div>` : ''}
          ${edit && (canTtn || reTtn) ? `<${reTtn ? 'details' : 'div'} class="rzn-ttn">${reTtn ? '<summary>Перевипустити ТТН</summary>' : ''}
            <label class="small">Звідки відправляємо<select id="rcPoint"><option value="">Основна точка відвантаження</option></select></label><div class="small muted" id="rcPointNote"></div>
            <div class="small" style="margin:10px 0 4px"><b>Місця</b> <span class="muted">— з каталогу Розетки або свої габарити товару («Товари»); можна змінити тут</span></div>
            <div id="rcSeats"></div><div class="btn-row" style="margin-top:8px"><button type="button" class="btn sm" id="rcSeatAdd">+ Місце</button>${reTtn ? '<button type="button" class="btn sm danger" id="rcRe">Перевипустити ТТН</button>' : ''}</div></${reTtn ? 'details' : 'div'}>`
            : !o.ttn && seats.length ? `<div class="small" style="margin:12px 0 4px"><b>Місця для ТТН</b></div>${seatsTable(seats)}` : ''}</section>
        ${isRet(o) ? `<section class="card rzn-sec"><div class="rzn-h"><h3>Повернення</h3><span class="badge ${o.ret_got_at ? 'ok' : 'warn'}">${o.ret_got_at ? 'отримано' : 'чекаємо посилку'}</span></div><dl class="rzn-dl">
            ${row('ТТН повернення', retTtn(o) ? `<b>${esc(retTtn(o))}</b>${cp(retTtn(o), 'ТТН повернення')}` : 'Нова пошта ще не створила')}${row('Стан', esc(o.ret_status))}${row('Подія', o.ret_note ? `<span class="rzn-bad">${esc(o.ret_note)}</span>` : '')}
            ${row('Отримано', o.ret_got_at ? `${esc(fmtDateTime(o.ret_got_at))}${o.ret_manual ? ' (позначено вручну)' : ''}` : '')}
            ${row('Накладна', o.ret_doc ? `${esc(o.ret_doc)}${cp(o.ret_doc, '№ накладної')} <span class="badge ${o.ret_doc_status === 'signed' ? 'ok' : 'warn'}">${o.ret_doc_status === 'signed' ? 'підписано' : 'чекає підпису'}</span>` : '')}</dl>
          ${edit ? `<div class="btn-row" style="margin-top:10px">${o.ret_got_at ? (o.ret_manual ? '<button class="btn sm" id="rcRetUndo">Зняти позначку «отримано»</button>' : '') : '<button class="btn sm" id="rcRetGot">Отримали посилку</button>'}</div>` : ''}</section>` : ''}
      </div><div class="rzn-stack">
        <section class="card rzn-sec"><div class="rzn-h"><h3>Клієнт</h3></div><div>${esc(o.customer)}${cp(o.customer, 'ПІБ')}</div><div>${telLink(o.phone)}${cp(o.phone, 'телефон')}</div></section>
        <section class="card rzn-sec"><div class="rzn-h"><h3>Документи</h3><span class="badge ${docBadge[0]}">${docBadge[1]}</span></div>
          ${o.invoice_no ? `<div>Рахунок Вчасно <b>${esc(o.invoice_no)}</b>${cp(o.invoice_no, '№ рахунку')}</div>` : '<div class="muted">Рахунку ще немає.</div>'}
          ${o.document_link ? `<a data-rzdoc="${esc(o.id)}" href="${esc(o.document_link)}" target="_blank" rel="noopener">Відкрити документи</a>${o.docs_at ? `<span class="small muted"> · з ${esc(fmtDateTime(o.docs_at))}</span>` : ''}` : ''}
          ${o.uzd_reason && !UZD_OK.includes(o.uzd_status) ? `<div class="rzn-note bad"><b>Причина від Розетки:</b> ${esc(o.uzd_reason)}</div>` : ''}</section>
        <section class="card rzn-sec"><div class="rzn-h"><h3>LP-CRM</h3>${inCrm && o.crm_status ? `<span class="badge ${o.crm_new ? 'warn' : 'info'}">${esc(o.crm_status)}</span>` : ''}</div>
          ${inCrm ? `<div>${o.crm_id ? `Замовлення <b>№ ${esc(o.crm_id)}</b>${cp(o.crm_id, '№ LP-CRM')}` : 'Передано, номер з’явиться після оновлення'}</div>` : `<div class="muted">${o.ttn ? 'Замовлення ще не додано.' : 'Додається після створення ТТН.'}</div>`}
          ${ctlWhy(o) && inCrm ? `<div class="rzn-note bad">${esc(ctlWhy(o))}</div>` : ''}
          ${edit ? `${!inCrm && o.ttn && act?.k !== 'crm' ? '<div class="btn-row" style="margin-top:8px"><button class="btn sm" id="rcCrm">Додати в LP-CRM</button></div>' : ''}
            <details class="rzn-more"><summary>${inCrm ? 'Змінити прив’язку' : 'Прив’язати наявне замовлення'}</summary><div class="btn-row"><input id="rcCrmNo" value="${esc(o.crm_id || '')}" placeholder="№ у LP-CRM" inputmode="numeric" style="max-width:150px" aria-label="Номер замовлення в LP-CRM"><button type="button" class="btn sm" id="rcLink">${inCrm ? 'Змінити' : 'Прив’язати'}</button>${inCrm ? '<button type="button" class="btn sm danger" id="rcUnlink">Відв’язати</button>' : '<button type="button" class="btn sm" id="rcFind">Знайти за ТТН</button>'}</div></details>` : ''}</section>
        ${autoNote(o) || o.note ? `<section class="card rzn-sec"><div class="rzn-h"><h3>Примітки</h3></div>${autoNote(o)}${o.note ? `<div class="small">${esc(o.note)}</div>` : ''}</section>` : ''}
        ${can('docs.view') ? '<section class="card rzn-sec"><div class="rzn-h"><h3>Історія</h3></div><div id="rcHist" class="small muted">Завантажую…</div></section>' : ''}
      </div></div>`;

    $$('[data-go]').forEach((b) => (b.onclick = () => { location.hash = `#/rzorders/${encodeURIComponent(listIds[Number(b.dataset.go)])}`; }));
    const extra = () => ({ serials: Object.fromEntries($$('[data-sn]').map((x) => [x.dataset.sn, x.value])), ...($('#rcSeats') ? { seats, point: Number($('#rcPoint')?.value) || null } : {}) });
    const on = (sel, k) => $(sel) && ($(sel).onclick = (e) => runAct(o, k, e.currentTarget, extra()));
    if (showAct) on('#rcMain', act.k);
    on('#rcMark', 'mark'); on('#rcReg', 'reg'); on('#rcCrm', 'crm'); on('#rcRe', 'rettn'); on('#rcRetGot', 'retgot'); on('#rcRetUndo', 'retundo');
    $('#rcFind') && ($('#rcFind').onclick = () => findCrm([o.id]));
    const link = async (crm, msg) => { try { const r = await api('PUT', `/api/rzs/orders/${o.id}/crm-link`, { crm }); toast(msg(r)); refresh(); } catch (e) { toast(e.message, true); } };
    $('#rcLink') && ($('#rcLink').onclick = () => {
      const v = $('#rcCrmNo').value.trim();
      if (!v) { toast('Впишіть номер замовлення з LP-CRM', true); return; }
      link(v, (r) => `Прив’язано до LP-CRM № ${r.crm_id || v}`);
    });
    $('#rcUnlink') && ($('#rcUnlink').onclick = async () => {
      if (await confirmDanger('Відв’язати від LP-CRM?', 'Замовлення в LP-CRM не зміниться — лише зникне прив’язка тут.', 'Відв’язати')) link('', () => 'Відв’язано');
    });
    if ($('#rcSeats')) {
      let points = [];
      const note = () => {
        const p = points.find((x) => String(x.id) === $('#rcPoint')?.value);
        const total = seats.reduce((t, x) => t + n2(x.weightKg), 0), top = Math.max(0, ...seats.map((x) => n2(x.weightKg)));
        if (!$('#rcPointNote')) return;
        const over = p && ((p.max_seat && top > p.max_seat) || (p.max_total && total > p.max_total));
        $('#rcPointNote').textContent = p ? [p.max_seat ? `до ${p.max_seat} кг на місце` : '', p.max_total ? `до ${p.max_total} кг разом` : '', over ? 'посилка заважка для цієї точки, оберіть іншу' : ''].filter(Boolean).join(' · ') : '';
        $('#rcPointNote').classList.toggle('rzn-bad', !!over);
      };
      const draw = () => {
        $('#rcSeats').innerHTML = seats.length ? seatsTable(seats, true) : '<div class="small muted">Габаритів немає — додайте місце або вкажіть габарити товару в «Товари».</div>';
        $$('[data-seat]').forEach((x) => (x.onchange = () => { seats[Number(x.dataset.seat)][x.dataset.k] = n2(x.value); note(); }));
        $$('[data-sdel]').forEach((b) => (b.onclick = () => { seats.splice(Number(b.dataset.sdel), 1); draw(); note(); }));
      };
      draw();
      $('#rcSeatAdd').onclick = () => { seats.push({ lengthCm: '', widthCm: '', heightCm: '', weightKg: '' }); draw(); };
      $('#rcPoint').onchange = note;
      // Точки — наживо з Розетки; не відповіла — лишається основна точка, як і раніше.
      api('GET', `/api/rzs/orders/${encodeURIComponent(o.id)}/points`).then((list) => {
        const el = $('#rcPoint');
        if (!el || decodeURIComponent(cardId()) !== o.id || !Array.isArray(list) || !list.length) return;
        points = list;
        el.innerHTML = `${list.some((p) => p.main) ? '' : '<option value="">Основна точка відвантаження</option>'}${list.map((p) => `<option value="${esc(p.id)}"${p.main ? ' selected' : ''}>${esc(p.name || `Точка ${p.id}`)}${p.main ? ' (основна)' : ''}</option>`).join('')}`;
        note();
      }).catch(() => 0);
    }
    if ($('#rcHist')) {
      const key = o.crm_id || o.order_num || o.id; // так само групує «Історія»: № LP-CRM, а поки його немає — № Розетки
      api('GET', `/api/activity/order?key=${encodeURIComponent(key)}`).then((h) => {
        const el = $('#rcHist');
        if (!el || decodeURIComponent(cardId()) !== o.id) return;
        const rows = [...(h?.rows || []).map((x) => [x.at, `${x.text}${x.auto ? ' (автоматично)' : x.user_name ? `, ${x.user_name}` : ''}`]), [o.created_at.replace(' ', 'T'), 'надійшло з Розетки']];
        el.className = '';
        el.innerHTML = `<ul class="rzn-hist">${rows.slice(0, 30).map(([t, x]) => `<li><span class="small muted nowrap">${esc(shortAt(t))}</span><span>${esc(x)}</span></li>`).join('')}</ul>`;
      }).catch(() => { const el = $('#rcHist'); if (el) el.textContent = 'Історію не вдалося завантажити.'; });
    }
  }

  // Пошук у LP-CRM за ТТН (і підказки за телефоном): точний збіг ТТН прив’язується одразу, решту — вибираєте самі.
  async function findCrm(ids) {
    toast('Шукаю в LP-CRM…');
    let r;
    try { r = await api('POST', '/api/rzs/crm-find', ids ? { ids } : {}); } catch (e) { toast(e.message, true); return; }
    const m = modal('Пошук у LP-CRM', `<div class="form-stack">
        <div>Перевірено замовлень без LP-CRM: <b>${r.checked}</b> · прив’язано за ТТН: <b>${r.linked.length}</b>${r.notFound ? ` · не знайдено: ${r.notFound}` : ''}</div>
        ${r.linked.length ? `<div class="small">${r.linked.map((x) => `${esc(x.order_num)} → LP-CRM № <b>${esc(x.crm_id)}</b>`).join('<br>')}</div>` : ''}
        ${r.suggest.length ? `<div><b>Можливі збіги — перевірте й прив’яжіть:</b></div>
          <table class="list"><thead><tr><th>Розетка</th><th>LP-CRM</th><th></th></tr></thead><tbody>
          ${r.suggest.flatMap((x) => x.crm.map((y) => `<tr><td><b>${esc(x.order_num)}</b><div class="small muted">${esc([x.customer, x.phone, x.ttn].filter(Boolean).join(' · '))}</div></td>
            <td>№ <b>${esc(y.id)}</b> <span class="badge info">за ${esc(y.by)}</span><div class="small muted">${esc([y.name, y.ttn ? `ТТН ${y.ttn}` : 'без ТТН'].filter(Boolean).join(' · '))}</div></td>
            <td class="r"><button class="btn sm" data-lk="${esc(x.id)}" data-crm="${esc(y.id)}">🔗 Прив’язати</button></td></tr>`)).join('')}</tbody></table>` : ''}
        ${r.notFound ? '<div class="small muted">Не знайдені — ще не внесені в LP-CRM, без ТТН у LP-CRM, або ТТН інша. Їх можна прив’язати вручну в картці замовлення (№ з LP-CRM) або передати кнопкою «➕ У LP-CRM».</div>' : ''}
      </div>`, { wide: true, footer: '<button class="btn primary" data-close>Готово</button>' });
    $$('[data-lk]', m.el).forEach((b) => (b.onclick = async () => {
      b.disabled = true;
      try { await api('PUT', `/api/rzs/orders/${b.dataset.lk}/crm-link`, { crm: b.dataset.crm }); b.textContent = '✅ Прив’язано'; $$(`[data-lk="${b.dataset.lk}"]`, m.el).forEach((x) => { x.disabled = true; }); }
      catch (e) { toast(e.message, true); b.disabled = false; }
    }));
    new MutationObserver((_, obs) => { if (!document.contains(m.el)) { obs.disconnect(); refresh(); } }).observe(document.body, { childList: true });
  }

  // ---------------------------------------------------------------- товари й ціни
  const RZ_ST = { available: ['є на сайті', 'ok'], unavailable: ['немає в наявності', 'warn'], archive: ['архів', 'bad'] };
  const PV = { '': 'Усі', nomap: 'Не прив’язані до LP-CRM', warn: 'Перевірити прив’язку', available: 'Є на сайті', noprice: 'Без ціни закупівлі' };
  const pf = { v: '', q: '', brand: '' };
  async function viewProducts() {
    const all = await api('GET', '/api/rzs/products');
    const edit = can('refs.edit');
    const q = pf.q.trim().toLowerCase();
    const brands = [...new Set(all.map((p) => p.brand).filter(Boolean))].sort((x, y) => x.localeCompare(y, 'uk'));
    if (pf.brand && !brands.includes(pf.brand)) pf.brand = '';
    const rows = all.filter((p) => (!pf.brand || p.brand === pf.brand) && (!pf.v || (pf.v === 'nomap' && !p.product_id) || (pf.v === 'available' && p.rz_status === 'available') || (pf.v === 'noprice' && !(p.purchase_price > 0)) || (pf.v === 'warn' && p.map_warn))
      && (!q || [p.code, p.rz_code, p.name, p.brand, p.product_id].some((x) => String(x ?? '').toLowerCase().includes(q))));
    const pvCount = (k) => (!k ? all.length : all.filter((p) => (k === 'nomap' && !p.product_id) || (k === 'available' && p.rz_status === 'available') || (k === 'noprice' && !(p.purchase_price > 0)) || (k === 'warn' && p.map_warn)).length);
    const lastImport = all.map((p) => p.imported_at).filter(Boolean).sort().pop();
    main.innerHTML = `
      <div class="head-row"><h2>Розетка — товари й ціни закупівлі</h2><div class="btn-row">
        ${edit ? '<label class="btn primary">📥 Завантажити товари з Розетки (CSV)<input type="file" id="rpImp" accept=".csv,text/csv" hidden></label><button class="btn" id="rpAdd">+ Товар</button>' : ''}<a class="btn" href="#/rzpricelog">🕘 Журнал змін</a>
</div></div>
      <div class="alert info help" style="margin-bottom:12px"><b>Як оновити:</b> Кабінет постачальника Розетки → вивантажте товари в CSV → «📥 Завантажити товари з Розетки». Нові артикули додадуться,
        у наявних оновляться назва, код Розетки, РРЦ, ціна закупівлі, залишок і статус; прив’язка до LP-CRM і габарити лишаються.
        <b>Ціна закупівлі</b> йде в LP-CRM у замовлення Розетки (не роздрібна). <b>Товар LP-CRM (ID)</b> підставляється сам, якщо артикул збігається з артикулом у каталозі, інакше — впишіть ID товару з LP-CRM.
        ${lastImport ? `<div class="small" style="margin-top:4px">Останнє завантаження: ${esc(fmtDateTime(lastImport))}</div>` : ''}</div>
      ${fpLayout(`${fpGroup('Пошук', `<input id="rpQ" type="search" placeholder="Артикул, код Розетки, назва, бренд" value="${esc(pf.q)}" aria-label="Пошук товару">`)}
        ${fpGroup('Показати', Object.entries(PV).map(([k, v]) => fpBtn(`<span>${esc(v)}</span><span class="small">${pvCount(k) || ''}</span>`, pf.v === k, `data-pv="${k}"`)).join(''))}
        ${brands.length > 1 ? fpGroup('Бренд', [['', 'Усі бренди'], ...brands.map((b) => [b, b])].map(([k, v]) => fpBtn(`<span>${esc(v)}</span><span class="small">${k ? all.filter((p) => p.brand === k).length : ''}</span>`, pf.brand === k, `data-pb="${esc(k)}"`)).join('')) : ''}`,
      `<div class="kpis">
        ${fpKpi('Товарів', String(all.length), rows.length !== all.length ? `у списку ${rows.length}` : '')}
        ${fpKpi('Не прив’язані до LP-CRM', String(pvCount('nomap')), pvCount('nomap') ? 'такі замовлення не підуть у LP-CRM' : '', pvCount('nomap') ? 'kpi-bad' : '')}
        ${fpKpi('Без ціни закупівлі', String(pvCount('noprice')))}
        ${fpKpi('Перевірити прив’язку', String(pvCount('warn')), pvCount('warn') ? 'товар LP-CRM схожий на інший' : '', pvCount('warn') ? 'kpi-bad' : '')}
      </div>
      ${rows.length ? `<div class="table-wrap"><table class="list"><thead><tr><th>Артикул</th><th>Товар LP-CRM (ID)</th><th>Назва</th><th class="r">Ціна закупівлі</th><th class="r">РРЦ</th><th class="r">Залишок</th><th>Габарити (на 1 шт.)</th></tr></thead><tbody>
        ${rows.map((p) => `<tr data-code="${esc(p.code)}">
          <td><b>${esc(p.code)}</b>${p.rz_code ? `<div class="small muted">Розетка ${esc(p.rz_code)}</div>` : ''}${RZ_ST[p.rz_status] ? `<div><span class="badge ${RZ_ST[p.rz_status][1]}">${RZ_ST[p.rz_status][0]}</span></div>` : ''}</td>
          <td><input data-f="product_id" value="${esc(p.product_id ?? '')}" inputmode="numeric" style="width:90px" ${edit ? '' : 'disabled'} class="${p.product_id ? '' : 'bad-input'}" aria-label="ID товару LP-CRM">${p.crm_name ? `<div class="small muted" style="max-width:220px">${esc(p.crm_name)}</div>` : ''}${p.map_warn ? `<div><span class="badge bad" title="${esc(p.map_warn)}">⚠ ${esc(p.map_warn)}</span></div>` : ''}</td>
          <td><input data-f="name" value="${esc(p.name || '')}" style="min-width:220px" ${edit ? '' : 'disabled'} aria-label="Назва">${p.brand ? `<div class="small muted">${esc(p.brand)}</div>` : ''}</td>
          <td class="r"><input data-f="purchase_price" value="${esc(p.purchase_price ?? '')}" inputmode="decimal" style="width:100px" ${edit ? '' : 'disabled'} aria-label="Ціна закупівлі"></td>
          <td class="r"><input data-f="rrp" value="${esc(p.rrp ?? '')}" inputmode="decimal" style="width:100px" ${edit ? '' : 'disabled'} aria-label="РРЦ"></td>
          <td class="r"><input data-f="stock" value="${esc(p.stock ?? '')}" inputmode="numeric" style="width:70px" ${edit ? '' : 'disabled'} aria-label="Залишок"></td>
          <td class="small">${p.seats.length ? p.seats.map((x) => `${x.lengthCm}×${x.widthCm}×${x.heightCm} см, ${x.weightKg} кг`).join('<br>') : '<span class="muted">з каталогу Розетки</span>'}
            ${edit ? `<button class="btn sm" data-seats="${esc(p.code)}" aria-label="Габарити">✎</button>` : ''}</td>
        </tr>`).join('')}</tbody></table></div>`
        : all.length ? '<div class="card empty"><div class="big">Нічого не знайдено</div>Змініть фільтр або пошук.</div>'
          : '<div class="card empty"><div class="big">Товарів ще немає</div>Завантажте вивантаження товарів з Кабінету постачальника (CSV) — або вони з’являться з першими замовленнями.</div>'}`, { summary: [PV[pf.v] || 'Усі', pf.brand, pf.q].filter(Boolean).join(' · ') })}`;
    wireFp();
    $$('[data-pb]').forEach((b) => (b.onclick = () => { pf.brand = b.dataset.pb; viewProducts(); }));
    $$('[data-pv]').forEach((b) => (b.onclick = () => { pf.v = b.dataset.pv; viewProducts(); }));
    let qt;
    $('#rpQ').oninput = (e) => { clearTimeout(qt); qt = setTimeout(async () => { pf.q = e.target.value; await viewProducts(); const el = $('#rpQ'); el.focus(); el.setSelectionRange(el.value.length, el.value.length); }, 300); };
    $('#rpImp') && ($('#rpImp').onchange = async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      try {
        const buf = await file.arrayBuffer();
        let text;
        try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { text = new TextDecoder('windows-1251').decode(buf); }
        const res = await fetch('/api/rzs/products/import', { method: 'POST', headers: { 'Content-Type': 'text/csv; charset=utf-8' }, body: text });
        const r = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(r.error || 'Не вдалося завантажити файл.');
        modal('Товари завантажено', `<div class="form-stack"><div>✅ У файлі: <b>${r.total}</b> товарів — нових <b>${r.added}</b>, оновлено <b>${r.updated}</b>${r.skipped ? `, пропущено без артикула: ${r.skipped}` : ''}.</div>
          ${r.updated ? `<div>${r.changed ? `Змінилось у <b>${r.changed}</b> товарах` : 'У наявних товарах змін порівняно з попереднім завантаженням немає'}${r.prices ? ` · цін закупівлі: <b>${r.prices}</b>` : ''}.</div>` : ''}
          ${r.price_list?.length ? `<div class="table-wrap" style="max-height:260px;overflow:auto"><table class="list"><thead><tr><th>Товар</th><th class="r">Було</th><th class="r">Стало</th></tr></thead><tbody>${r.price_list.map((x) => `<tr><td class="small">${esc(x.name || x.code)}<div class="muted">${esc(x.code)}</div></td><td class="r nowrap">${x.old ? money(Number(x.old)) : '—'}</td><td class="r nowrap"><b>${x.new ? money(Number(x.new)) : '—'}</b></td></tr>`).join('')}</tbody></table></div>` : ''}
          ${r.batch ? '<div class="small"><a href="#/rzpricelog" data-close>Усі зміни — у журналі змін цін →</a></div>' : ''}
          ${r.unmapped ? `<div class="alert warn small">Не прив’язано до товару LP-CRM: <b>${r.unmapped}</b> — впишіть ID у другій колонці (фільтр «Не прив’язані до LP-CRM»). Без цього такі замовлення не передадуться в LP-CRM.</div>` : '<div class="small">Усі товари прив’язані до LP-CRM.</div>'}</div>`,
        { footer: '<button class="btn primary" data-close>Зрозуміло</button>' });
        if (r.unmapped) pf.v = 'nomap';
        viewProducts();
      } catch (er) { toast(er.message, true); e.target.value = ''; }
    });
    $$('[data-f]').forEach((i) => (i.onchange = async () => {
      const code = i.closest('tr').dataset.code;
      try { await api('PUT', `/api/rzs/products/${encodeURIComponent(code)}`, { [i.dataset.f]: i.value }); toast('Збережено'); if (i.dataset.f === 'product_id') viewProducts(); }
      catch (e) { toast(e.message, true); }
    }));
    $$('[data-seats]').forEach((b) => (b.onclick = () => {
      const p = rows.find((x) => x.code === b.dataset.seats);
      let seats = p.seats.length ? p.seats.map((s) => ({ ...s })) : [{ lengthCm: '', widthCm: '', heightCm: '', weightKg: '' }];
      const m = modal(`Габарити ${p.code} (на 1 шт.)`, '<div class="form-stack"><div class="small muted">Кілька місць — якщо товар іде кількома коробками. Порожньо — брати з каталогу Розетки.</div><div id="psT"></div><button class="btn sm" id="psAdd">+ Місце</button></div>',
        { footer: '<button class="btn" data-close>Скасувати</button><button class="btn primary" id="psSave">Зберегти</button>' });
      const draw = () => {
        $('#psT', m.el).innerHTML = seatsTable(seats, true);
        $$('[data-seat]', m.el).forEach((i) => (i.onchange = () => { seats[Number(i.dataset.seat)][i.dataset.k] = i.value; }));
        $$('[data-sdel]', m.el).forEach((x) => (x.onclick = () => { seats.splice(Number(x.dataset.sdel), 1); draw(); }));
      };
      draw();
      $('#psAdd', m.el).onclick = () => { seats.push({ lengthCm: '', widthCm: '', heightCm: '', weightKg: '' }); draw(); };
      $('#psSave', m.el).onclick = async () => {
        try { await api('PUT', `/api/rzs/products/${encodeURIComponent(p.code)}`, { seats: seats.map((s) => Object.fromEntries(Object.entries(s).map(([k, v]) => [k, v === '' ? '' : n2(v)]))) }); m.close(); toast('Збережено'); viewProducts(); }
        catch (e) { toast(e.message, true); }
      };
    }));
    $('#rpAdd') && ($('#rpAdd').onclick = async () => {
      const m = modal('Додати товар Розетки', '<form id="rpF" class="form-stack"><label class="f"><span>Артикул постачальника (як заведено на Розетці)</span><input name="code" required autocomplete="off"></label></form>',
        { footer: '<button class="btn" data-close>Скасувати</button><button class="btn primary" id="rpSave">Додати товар</button>' });
      $('#rpSave', m.el).onclick = async () => {
        const code = $('#rpF', m.el).code.value.trim();
        if (!code) { toast('Вкажіть артикул', true); return; }
        try { await api('POST', '/api/rzs/products', { code }); m.close(); viewProducts(); } catch (e) { toast(e.message, true); }
      };
    });
  }

  // ---------------------------------------------------------------- налаштування кабінетів
  let accSel = null; // обраний кабінет у налаштуваннях
  async function viewSettings() {
    const rows = await api('GET', '/api/rzs/accounts');
    const cur = rows.find((a) => a.id === accSel) || rows[0];
    main.innerHTML = `
      <div class="head-row"><h2>Розетка — кабінети постачальника</h2><button class="btn primary" id="raNew">+ Підключити кабінет</button></div>
      <div class="alert info help" style="margin-bottom:14px">Токен: Кабінет постачальника Розетки → <b>Налаштування → Токени</b> → «Згенерувати токен».
        Після підключення вставте адресу, логін і пароль вебхука в Кабінеті Розетки (<b>Налаштування → Вебхуки</b>), позначте «Дропшипінг» (додавання, зміна, видалення) — замовлення з’являтимуться тут одразу.</div>
      ${rows.length ? `<div class="fp"><div class="card an7-f" style="padding:8px;gap:4px">${fpGroup('Кабінети', rows.map((a) => fpBtn(`<span>${esc(a.name)}</span><span class="small">${a.active ? (a.sync_error ? '⚠️' : '') : 'вимк.'}</span>`, a.id === cur.id, `data-acc="${a.id}"`)).join(''))}</div>
        <div class="fp-main">${[cur].map((a) => `<div class="card form-stack" style="margin:0">
          <div class="head-row" style="margin:0"><h3 style="margin:0">${esc(a.name)} ${a.active ? '' : '<span class="badge bad">вимкнено</span>'}</h3><button class="btn sm" data-ae="${a.id}">Змінити</button></div>
          <div class="form-stack" style="gap:6px;max-width:640px">${[
            ['Токен', esc(a.token)],
            ['Відділ LP-CRM', esc(a.crm_office || '<не вказано>')],
            ['Доставка LP-CRM', esc(a.crm_delivery || '—')],
            ['Оновлено з Розетки', a.synced_at ? esc(fmtDateTime(a.synced_at)) : '—'],
            ['Вебхук', a.hook_at ? esc(fmtDateTime(a.hook_at)) : 'ще не надходив'],
            ['Автопідтвердження', a.auto_confirm ? esc(autoText(a)) : 'вимкнено'],
            ['🔔 Telegram', `${[a.notify_inv ? 'з’явився рахунок' : '', a.notify_ttn ? 'можна створити ТТН' : ''].filter(Boolean).join(', ') || 'вимкнено'}${(a.notify_inv || a.notify_ttn) ? ` → ${a.notify_users.length ? `${a.notify_users.length} корист.` : 'власник і адміністратори'}` : ''}`],
          ].map(([k, v]) => `<div class="an7-kv small"><span>${k}</span><b>${v}</b></div>`).join('')}</div>
          <div class="f"><span>Вебхук для Кабінету Розетки (Налаштування → Вебхуки)</span>
            <div class="grid2"><div class="pl-url"><input readonly value="${esc(a.hook.url)}" aria-label="URL вебхука"><button type="button" class="btn sm" data-cp="${esc(a.hook.url)}">Копіювати</button></div>
              <div class="pl-url"><input readonly value="${esc(a.hook.user)}" aria-label="Логін"><button type="button" class="btn sm" data-cp="${esc(a.hook.user)}">Логін</button><input readonly value="${esc(a.hook.pass)}" aria-label="Пароль"><button type="button" class="btn sm" data-cp="${esc(a.hook.pass)}">Пароль</button></div></div></div>
        </div>`).join('')}</div></div>`
        : '<div class="card empty"><div class="big">Кабінет ще не підключено</div>Натисніть «Підключити кабінет» і вставте токен.</div>'}`;
    $$('[data-acc]').forEach((b) => (b.onclick = () => { accSel = Number(b.dataset.acc); viewSettings(); }));
    $$('[data-cp]').forEach((b) => (b.onclick = async () => { try { await navigator.clipboard.writeText(b.dataset.cp); toast('Скопійовано'); } catch { toast('Не вдалося скопіювати', true); } }));
    const form = async (a) => {
      const users = await api('GET', '/api/rzs/notify-users').catch(() => []);
      const sel = new Set((a?.notify_users || []).map(Number));
      const m = modal(a ? `Кабінет «${a.name}»` : 'Підключити кабінет постачальника Розетки', `<form id="raF" class="form-stack">
          <label class="f"><span>Назва</span><input name="name" value="${esc(a?.name || '')}" placeholder="Напр. Ековент на Розетці"></label>
          <label class="f"><span>Токен (JWT)</span><input name="token" value="${esc(a?.token || '')}" autocomplete="off" placeholder="Кабінет постачальника → Налаштування → Токени"></label>
          <label class="f"><span>ID відділу LP-CRM для замовлень</span><input name="crm_office" value="${esc(a?.crm_office || '')}" inputmode="numeric"></label>
          <div class="grid2"><label class="f"><span>ID доставки в LP-CRM (Нова пошта — 1)</span><input name="crm_delivery" value="${esc(a?.crm_delivery ?? '1')}" inputmode="numeric"></label>
            <label class="f"><span>Сайт-джерело в LP-CRM</span><input name="crm_site" value="${esc(a?.crm_site || '')}" placeholder="rozetka.com.ua"></label></div>
          <label class="f"><span>«Додаткове поле 1» в LP-CRM</span><input name="crm_field1" value="${esc(a ? a.crm_field1 ?? '' : 'Riteil(Rozetka)')}" placeholder="Riteil(Rozetka)"><span class="small muted">Заповнюється в кожному замовленні Розетки, переданому в LP-CRM (порожньо — не заповнювати).</span></label>
          ${a ? `<fieldset class="card form-stack" style="margin:0"><legend class="small"><b>✅ Автоматичне підтвердження</b></legend>
            <label class="check"><input type="checkbox" name="auto_confirm" ${a.auto_confirm ? 'checked' : ''}> Підтверджувати нові замовлення автоматично («Нове» → «Підтверджене», повна кількість)</label>
            <div class="grid2"><label class="f"><span>Як часто</span><select name="auto_every">${[[15, 'кожні 15 хв'], [30, 'кожні 30 хв'], [60, 'щогодини'], [120, 'кожні 2 години']].map(([v, t]) => `<option value="${v}" ${a.auto_every === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
              <label class="f"><span>Лише замовлення, старші за</span><select name="auto_delay">${[[0, 'одразу'], [15, '15 хв'], [30, '30 хв'], [60, '1 годину'], [120, '2 години']].map(([v, t]) => `<option value="${v}" ${a.auto_delay === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
              <label class="f"><span>Працює з (порожньо — цілодобово)</span><input type="time" name="auto_from" value="${esc(a.auto_from)}"></label>
              <label class="f"><span>до</span><input type="time" name="auto_to" value="${esc(a.auto_to)}"></label></div>
            <div class="small muted">Наявність товару портал не перевіряє. Менеджер підтверджує сам: «Оновлені» замовлення, із серійними номерами і з товаром, не прив'язаним до LP-CRM.</div>
          </fieldset>` : ''}
          <fieldset class="card form-stack" style="margin:0"><legend class="small"><b>🔔 Сповіщення в Telegram-бот</b></legend>
            <label class="check"><input type="checkbox" name="notify_inv" ${a?.notify_inv ? 'checked' : ''}> З’явився вхідний рахунок (Вчасно) — після підтвердження замовлення</label>
            <label class="check"><input type="checkbox" name="notify_ttn" ${a?.notify_ttn ? 'checked' : ''}> Можна створювати ТТН — документи звірено (ЮЗД)</label>
            <div class="small muted">Кому (нікого не вибрано — власник і адміністратори з підключеним ботом):</div>
            <div class="form-stack" style="gap:2px;max-height:180px;overflow:auto">${users.map((u) => `<label class="check"><input type="checkbox" name="nu" value="${u.id}" ${sel.has(u.id) ? 'checked' : ''}> ${esc(u.name)}${u.admin ? ' <span class="small muted">· адмін</span>' : ''}${u.tg ? '' : ' <span class="badge warn">бот не підключено</span>'}</label>`).join('')}</div>
          </fieldset>
          ${a ? `<label class="check"><input type="checkbox" name="active" ${a.active ? 'checked' : ''}> Увімкнено</label><label class="check"><input type="checkbox" name="new_hook_pass"> Новий пароль вебхука</label>` : ''}
        </form>`, { footer: `${a ? '<button class="btn danger" id="raDel" style="margin-right:auto">Видалити</button>' : ''}<button class="btn" data-close>Скасувати</button><button class="btn primary" id="raSave">Зберегти</button>` });
      $('#raSave', m.el).onclick = async (e) => {
        const f = $('#raF', m.el);
        const d = Object.fromEntries(new FormData(f));
        if (a) { d.active = f.active.checked; d.new_hook_pass = f.new_hook_pass.checked; d.auto_confirm = f.auto_confirm.checked; }
        d.notify_inv = f.notify_inv.checked;
        d.notify_ttn = f.notify_ttn.checked;
        d.notify_users = $$('[name=nu]', m.el).filter((x) => x.checked).map((x) => Number(x.value));
        delete d.nu;
        e.currentTarget.disabled = true;
        try { await api(a ? 'PUT' : 'POST', a ? `/api/rzs/accounts/${a.id}` : '/api/rzs/accounts', d); m.close(); toast('Збережено'); viewSettings(); }
        catch (er) { toast(er.message, true); e.target.closest('button').disabled = false; }
      };
      $('#raDel', m.el) && ($('#raDel', m.el).onclick = async () => {
        if (!(await confirmDanger(`Видалити кабінет «${a.name}»?`, 'Його замовлення зникнуть зі списку (на Розетці нічого не зміниться).', 'Видалити'))) return;
        try { await api('DELETE', `/api/rzs/accounts/${a.id}`); m.close(); viewSettings(); } catch (er) { toast(er.message, true); }
      });
    };
    $('#raNew').onclick = () => form(null);
    $$('[data-ae]').forEach((b) => (b.onclick = () => form(rows.find((x) => String(x.id) === b.dataset.ae))));
  }

  // ---------------------------------------------------------------- журнал змін цін і товарів
  const LOG_F = { purchase_price: 'Ціна закупівлі', rrp: 'РРЦ', stock: 'Залишок', rz_status: 'Статус на Розетці', product_id: 'Товар LP-CRM (ID)', seats: 'Габарити', added: 'Новий товар' };
  const LOG_SRC = { import: ['Файл Розетки', 'info'], manual: ['Вручну', 'warn'], auto: ['Автоприв’язка', ''] };
  const lf = { q: '', field: '', batch: '' };
  const logVal = (f, v) => (v === '' ? '—' : ['purchase_price', 'rrp'].includes(f) ? money(Number(v)) : f === 'rz_status' ? (RZ_ST[v]?.[0] || v) : f === 'seats' ? (v ? 'задано' : '—') : esc(v));
  async function viewPriceLog() {
    const qs = new URLSearchParams(Object.entries({ code: lf.q, field: lf.field, batch: lf.batch }).filter(([, v]) => v)).toString();
    const d = await api('GET', `/api/rzs/products/log${qs ? `?${qs}` : ''}`);
    const lastBatch = d.batches[0];
    main.innerHTML = `
      <div class="head-row"><h2>Розетка — журнал змін цін і товарів</h2><div class="btn-row"><a class="btn" href="#/rzproducts">← Товари й ціни</a></div></div>
      ${fpLayout(`${fpGroup('Пошук', `<input id="lgQ" type="search" placeholder="Артикул або назва" value="${esc(lf.q)}" aria-label="Пошук у журналі">`)}
        ${fpGroup('Що змінилось', [['', 'Усі зміни'], ...Object.entries(LOG_F)].map(([k, v]) => fpBtn(`<span>${esc(v)}</span>`, lf.field === k, `data-lf="${k}"`)).join(''))}
        ${fpGroup('Завантаження файлів', [fpBtn('<span>Усі</span>', !lf.batch, 'data-lb=""'), ...d.batches.map((b) => fpBtn(`<span>${esc(fmtDateTime(b.at))}${b.user_name ? `<div class="small muted">${esc(b.user_name)}</div>` : ''}</span><span class="small">${b.prices ? `${b.prices} цін` : `${b.products} тов.`}</span>`, lf.batch === b.batch, `data-lb="${esc(b.batch)}"`))].join(''))}`,
      `<div class="kpis">
        ${fpKpi('Остання зміна ціни', d.price_changed_at ? esc(fmtDateTime(d.price_changed_at)) : '—')}
        ${fpKpi('Останнє завантаження файлу', d.imported_at ? esc(fmtDateTime(d.imported_at)) : '—', lastBatch && lastBatch.at.slice(0, 16) === String(d.imported_at).slice(0, 16) ? `змін у товарах: ${lastBatch.products}${lastBatch.prices ? `, цін: ${lastBatch.prices}` : ''}` : d.imported_at ? 'без змін' : '')}
        ${fpKpi('Записів у списку', String(d.rows.length), d.rows.length >= 1000 ? 'показано останні 1000' : '')}
      </div>
      ${d.rows.length ? `<div class="table-wrap"><table class="list"><thead><tr><th>Коли</th><th>Звідки</th><th>Товар</th><th>Що</th><th class="r">Було</th><th class="r">Стало</th></tr></thead><tbody>
        ${d.rows.map((x) => {
          const delta = ['purchase_price', 'rrp'].includes(x.field) && x.old_value && x.new_value ? (Number(x.new_value) - Number(x.old_value)) / Number(x.old_value) * 100 : null;
          return `<tr><td class="small nowrap">${esc(fmtDateTime(x.at))}</td>
          <td class="small"><span class="badge ${LOG_SRC[x.source]?.[1] || ''}">${esc(LOG_SRC[x.source]?.[0] || x.source)}</span>${x.user_name ? `<div class="muted">${esc(x.user_name)}</div>` : ''}</td>
          <td class="small">${esc(x.name || '')}<div class="muted">${esc(x.code)}</div></td>
          <td class="small">${esc(LOG_F[x.field] || x.field)}</td>
          <td class="r small nowrap">${x.field === 'added' ? '' : logVal(x.field, x.old_value)}</td>
          <td class="r small nowrap"><b>${x.field === 'added' ? x.new_value.split(' / ').map((v, i) => (v ? `${i ? 'РРЦ' : 'закупівля'} ${money(v)}` : '')).filter(Boolean).join('<br>') : logVal(x.field, x.new_value)}</b>${delta !== null && Number.isFinite(delta) ? `<div class="${delta > 0 ? 'bad-t' : 'ok-t'}" style="color:${delta > 0 ? 'var(--bad, #b42318)' : 'var(--ok, #157f3b)'}">${delta > 0 ? '+' : ''}${delta.toFixed(1).replace('.', ',')}%</div>` : ''}</td></tr>`;
        }).join('')}</tbody></table></div>`
        : `<div class="card empty"><div class="big">Змін ще немає</div>${lf.q || lf.field || lf.batch ? 'Змініть фільтр або пошук.' : 'Журнал ведеться з цього оновлення: після наступного завантаження файлу з Розетки тут з’явиться, що змінилось.'}</div>`}`,
      { summary: [LOG_F[lf.field] || 'Усі зміни', lf.q].filter(Boolean).join(' · ') })}`;
    wireFp();
    $$('[data-lf]').forEach((b) => (b.onclick = () => { lf.field = b.dataset.lf; viewPriceLog(); }));
    $$('[data-lb]').forEach((b) => (b.onclick = () => { lf.batch = b.dataset.lb; viewPriceLog(); }));
    let qt;
    $('#lgQ').oninput = (e) => { clearTimeout(qt); qt = setTimeout(async () => { lf.q = e.target.value.trim(); await viewPriceLog(); const el = $('#lgQ'); el.focus(); el.setSelectionRange(el.value.length, el.value.length); }, 350); };
  }

  // Вкладка «Контроль LP-CRM»: той самий список, лише замовлення, яких немає в LP-CRM або з іншою / порожньою ТТН у LP-CRM.
  async function viewControl() {
    filter = { view: 'ctl', q: '' };
    await viewOrders();
  }
  return { viewOrders, viewControl, viewProducts, viewSettings, viewPriceLog };
}
