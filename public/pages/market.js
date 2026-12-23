// Маркетплейси: замовлення магазинів Розетки (кабінет продавця), Prom і Епіцентру — вкладка на маркетплейс,
// підвкладки — магазини (назви як у «Налаштування → Доставка»; адміни можуть перейменувати). Лише перегляд.
// Розетка: історія за обраний період, типово 4 роки (завантажується у фоні; поки сторінка відкрита — можна швидше);
// відгуки на товари — фільтр «хто ще не залишив відгук» і нагадування (Viber, Telegram, дзвінок, чат Розетки).
import { esc } from '../invoice.js';
import { $, $$, main, api, toast, modal, confirmDanger, fmtDateTime, todayKyiv, telLink } from '../core/ui.js';
import { crmCreateFlow } from './mpcrm.js';
import { createTtn } from './mpttn.js';
import { rzMe, rzWho, wireRzWho } from './rzme.js';

const uah = (n) => `${Number(n || 0).toLocaleString('uk-UA', { minimumFractionDigits: 0, maximumFractionDigits: 2 })} ₴`;
const dt = (s) => String(s || '').slice(0, 16).replace(/^(\d{4})-(\d{2})-(\d{2})/, '$3.$2.$1');
const dDay = (s) => String(s || '').slice(0, 10).split('-').reverse().join('.');
const addDays = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
// Телефон покупця → +380XXXXXXXXX (для Viber, Telegram і дзвінка).
const intlPhone = (p) => {
  const d = String(p || '').replace(/\D/g, '');
  if (!d) return '';
  if (d.length === 10 && d.startsWith('0')) return `+38${d}`;
  if (d.length === 9) return `+380${d}`;
  return `+${d}`;
};
const firstName = (full) => { const w = String(full || '').trim().split(/\s+/); return w.length > 1 ? w[1] : w[0] || ''; }; // «Прізвище Ім'я»
const mmss = (sec) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
// Дзвінок Binotel: коли, вхідний/вихідний, розмова чи без відповіді, хто з менеджерів.
const callLine = (x) => `${dt(x.at)} · ${x.dir === 'in' ? 'вхідний' : 'вихідний'} · ${x.disp === 'ANSWER' && x.billsec ? `розмова ${mmss(x.billsec)}` : 'без відповіді'}${x.who ? ` · ${x.who}` : ''}`;
// Позначка «чи був дзвінок до замовлення» і дзвінки після (якщо Binotel підключено).
const callsHtml = (o) => {
  if (!o.calls) return '';
  const { before: b, after: a } = o.calls;
  const pre = b.n ? `<span class="badge ok" title="${esc(`За 30 днів до замовлення: ${b.n} дзв.\nОстанній: ${callLine(b.last)}`)}">📞 був дзвінок до замовлення${b.n > 1 ? ` ×${b.n}` : ''}</span>`
    : '<span class="badge" title="За 30 днів до замовлення дзвінків з цього номера чи на нього не було">без дзвінка до замовлення</span>';
  const post = a.n ? `<div class="small muted" title="${esc(`Після замовлення: ${a.n} дзв., з них з розмовою ${a.answered}`)}">☎ після: ${esc(callLine(a.last))}${a.n > 1 ? ` (усього ${a.n})` : ''}</div>` : '';
  return `<div style="margin-top:3px">${pre}</div>${post}`;
};
// Іконки бічної панелі груп (обведення, колір — від тексту кнопки).
const ICON = {
  '': '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18"/>',
  new: '<path d="M12 3v3M12 18v3M3 12h3M18 12h3"/><circle cx="12" cy="12" r="5"/>',
  work: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  ttn: '<path d="M4 4h16v16H4z"/><path d="M8 8v8M11 8v8M14 8v8M17 8v8"/>',
  call: '<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2"/>',
  dups: '<rect x="3" y="3" width="10" height="10" rx="2"/><rect x="11" y="11" width="10" height="10" rx="2"/>',
  delivery: '<path d="M3 7h11v9H3zM14 10h4l3 3v3h-7z"/><circle cx="7" cy="18" r="1.5"/><circle cx="17" cy="18" r="1.5"/>',
  success: '<path d="m5 13 4 4L19 7"/>',
  failed: '<path d="M4 12a8 8 0 1 0 2.3-5.6L4 9"/><path d="M4 4v5h5"/>',
  cancelled: '<path d="M6 6l12 12M18 6 6 18"/>',
  recall: '<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2"/><path d="M15 3h6v6M21 3l-6 6"/>',
  'rv-ask': '<path d="m12 3 2.7 5.6 6.3.9-4.5 4.4 1 6.1L12 17l-5.5 3 1-6.1L3 9.5l6.3-.9z"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  st: '<circle cx="12" cy="12" r="4"/>',
};
const ico = (k, size = 22) => `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICON[k] ?? ICON.st}</svg>`;
// Знак Binotel: синє коло з білою слухавкою.
const BINOTEL = '<svg class="mp3-bt" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="#1D6FD1"/><path d="M8 7.5h2.2l1 2.6-1.4 1a7.5 7.5 0 0 0 3.1 3.1l1-1.4 2.6 1V16a1.3 1.3 0 0 1-1.3 1.3A9.6 9.6 0 0 1 6.7 8.8 1.3 1.3 0 0 1 8 7.5" fill="#fff"/></svg>';
const hm = (s) => String(s || '').slice(11, 16);
// Період списку: дні від сьогодні ('' — увесь час); «Рік» — лише Розетка (там є історія).
const PERIODS = [['0', 'Сьогодні'], ['7', 'Тиждень'], ['30', '30 днів'], ['365', 'Рік'], ['', 'Увесь час']];
// Контакт з покупцем (Розетка): ключ, кнопка, підказка, заголовок списку.
const CONTACTS = [
  ['', 'Усі', 'Усі замовлення за період', ''],
  ['none', '⚠ Без дзвінка і без чату', 'Ні дзвінка Binotel з номером покупця чи отримувача (30 днів до й після), ні позначки «Подзвонив», ні повідомлення магазину в чаті Розетки. Скасовані сюди не потрапляють.', 'Без дзвінка і без чату'],
  ['call', 'Був дзвінок', 'Дзвінок Binotel (зокрема без відповіді) або позначка «Подзвонив»', 'Був дзвінок'],
  ['chat', 'Писали в чат Розетки', 'Магазин писав покупцю в чат замовлення на Розетці', 'Писали в чат Розетки'],
];
const SITE_CONTACTS = [
  ['', 'Усі', 'Усі замовлення за період', ''],
  ['none', '⚠ Без дзвінка', 'Ні дзвінка Binotel з номером покупця (30 днів до й після), ні позначки «Подзвонив». Скасовані сюди не потрапляють.', 'Без дзвінка'],
  ['call', 'Був дзвінок', 'Дзвінок Binotel (зокрема без відповіді) або позначка «Подзвонив»', 'Був дзвінок'],
];
// Сайт iHunt: чи надійшла оплата на рахунок (надходження Opendatabot).
const BANKS = [
  ['', 'Усі', ''],
  ['no', 'Платежу не знайдено', 'Оплата на рахунок або карткою, а платежу в Opendatabot ще не видно. Оплата при отриманні й скасовані сюди не потрапляють.'],
  ['check', '⚠ Перевірити', 'Прийшла інша сума або знайшли схожий платіж без номера замовлення — відкрийте замовлення й підтвердьте'],
  ['ok', 'Оплата надійшла', 'Платіж знайдено за номером замовлення і сумою або підтверджено менеджером'],
];
const bankChip = (o) => {
  const day = o.bank_tx?.length ? ` · ${dt(o.bank_tx[o.bank_tx.length - 1].date).slice(0, 5)}` : '';
  if (o.bank_state === 'ok') return `<span class="mp-tag ok" title="${esc(o.bank_by ? `Підтвердив: ${o.bank_by}` : 'Знайдено за номером замовлення і сумою')}">✓ надійшло ${uah(o.bank_sum)}${day}</span>`;
  if (o.bank_state === 'sum') return `<span class="mp-tag warn" title="У призначенні є номер цього замовлення, але сума інша">⚠ прийшло ${uah(o.bank_sum)} замість ${uah(o.total)}</span>`;
  if (o.bank_state === 'maybe') return `<span class="mp-tag warn" title="Та сама сума й прізвище, але без номера замовлення — підтвердьте в картці">⚠ схожий платіж${day}</span>`;
  if (o.pay_kind === 'cod' || Number(o.status_group) === 3) return '';
  return '<span class="mp-tag" title="Серед надходжень Opendatabot платежу з номером цього замовлення немає">у банку не знайдено</span>';
};
// Без жодного контакту: не скасоване, без дзвінків, без «Подзвонив» і без повідомлення магазину в чаті.
const noContact = (o) => Number(o.status_group) !== 3 && !o.called_at && !o.chat_at && !(o.calls && (o.calls.before.n || o.calls.after.n));
// Плашка дзвінка Binotel у рядку: зелена — розмова, жовта — без відповіді, помаранчева — дзвінків не було.
const callChip = (o) => {
  if (!o.calls) return '<span class="muted small" title="Binotel не підключено">—</span>';
  const { before: b, after: a } = o.calls;
  const x = a.n ? a.last : b.n ? b.last : null;
  if (!x) return `<span class="mp3-call no" title="За 30 днів до замовлення і після дзвінків з цим номером не було">${BINOTEL}без дзвінка</span>`;
  const talk = x.disp === 'ANSWER' && x.billsec;
  const when = `${String(x.at).slice(0, 10) === String(o.created_at).slice(0, 10) ? '' : `${dt(x.at).slice(0, 5)} `}${hm(x.at)}`;
  const tip = [b.n ? `до замовлення: ${b.n}` : '', a.n ? `після: ${a.n}, з розмовою ${a.answered}` : ''].filter(Boolean).join(' · ');
  return `<span class="mp3-call ${talk ? 'ok' : 'miss'}" title="${esc(tip)}">${BINOTEL}${when} <span class="d">· ${talk ? `${mmss(x.billsec)}${x.who ? ` · ${esc(x.who)}` : ''}` : `без відповіді${a.n > 1 ? ` ×${a.n}` : ''}`}${!a.n ? ' · до замовл.' : ''}</span></span>`;
};
// Плашка чату замовлення на Розетці: магазин писав покупцю / писав лише покупець / чату не було.
const chatChip = (o) => {
  if (o.chat_at) return `<span class="mp3-call chat" title="Останнє повідомлення магазину в чаті Розетки: ${esc(dt(o.chat_at))}">💬 чат · ${esc(dt(o.chat_at).slice(0, 5))} ${esc(hm(o.chat_at))}</span>`;
  if (o.chat_buyer_at) return `<span class="mp3-call miss" title="Покупець писав у чат Розетки ${esc(dt(o.chat_buyer_at))}, магазин не відповідав">💬 писав покупець</span>`;
  return '<span class="mp3-call nochat" title="У чаті Розетки магазин покупцю не писав">💬 без чату</span>';
};
// Колір крапки статусу Розетки (група за кодом).
const stColor = (o) => {
  const s = String(o.status);
  if (Number(o.status_group) === 2 || o.ok) return '#00A046';
  if (Number(o.status_group) === 3) return '#9AA7A2';
  if (s === '1') return '#F58220';
  if (['3', '4', '5', '81', '82'].includes(s)) return '#14B8A6';
  if (s === '55') return '#F5B301';
  if (['61', '80'].includes(s) || o.ttn) return '#7C3AED';
  return '#2F6FED';
};
const VIA = { viber: 'Viber', telegram: 'Telegram', phone: 'дзвінок', copy: 'текст', chat: 'чат Розетки', manual: 'вручну' };
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* немає доступу до буфера — старий спосіб */ }
  const ta = document.createElement('textarea');
  ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.append(ta); ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { /* */ }
  ta.remove();
  return ok;
}

export function createMarketPages({ can }) {
  const state = { status: '', q: '', from: '', to: '', rv: '', grp: '', cancel: '', sel: '', crm: '', contact: '', bank: '' };
  const picked = new Set(); // вибрані «Нові» для групового переведення в обробку
  // Бічна панель: згорнуті групи і вузький режим — пам'ятаємо в цьому браузері.
  const pref = {
    get(k, d) { try { return JSON.parse(localStorage.getItem(`mp.${k}`)) ?? d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(`mp.${k}`, JSON.stringify(v)); } catch { /* приватний режим */ } },
  };
  let lastMp = '';
  let detailKeys = () => {};
  document.addEventListener('keydown', (e) => detailKeys(e));
  let pump = 0; // id «швидшого» завантаження історії (зупиняється, коли пішли зі сторінки)

  async function viewMarket(mp, account = '') {
    // за замовчуванням — останні 30 днів (історія Розетки — десятки тисяч замовлень, «Увесь час» — кнопкою)
    if (mp !== lastMp) { Object.assign(state, { status: '', q: '', from: addDays(todayKyiv(), -30), to: '', rv: '', grp: '', cancel: '', sel: '', crm: '', contact: '', bank: '' }); lastMp = mp; }
    pump++;
    const rz = mp === 'rozetka';
    const site = mp === 'site';
    const tels = rz || site; // дзвінки Binotel і позначка «Подзвонив»
    const contacts = site ? SITE_CONTACTS : CONTACTS;
    const [all, rvSet] = await Promise.all([api('GET', '/api/mp/shops'), rz ? api('GET', '/api/mp/review/settings') : null]);
    const m = all.find((x) => x.key === mp);
    const shops = m.shops;
    const acc = shops.find((s) => String(s.id) === String(account)) || null;
    const route = { rozetka: 'mprz', prom: 'mpprom', epc: 'mpepc', site: 'mpsite' }[mp];
    if (!shops.length) {
      main.innerHTML = `<div class="head-row"><h2>${esc(m.title)}</h2></div>
        <div class="card empty"><div class="big">${site ? 'Сайт ще не підключено' : `Магазинів ${esc(m.title)} ще не підключено`}</div>
          ${site ? 'Встановіть плагін і вставте код підключення в' : 'Додайте магазин у'} ${can('api') ? '<a href="#/np">Налаштування → Доставка</a>' : '«Налаштування → Доставка» (адміністратор)'} — і його замовлення з'являться тут за кілька хвилин.</div>`;
      return;
    }
    const total = shops.reduce((a, s) => a + s.orders, 0);
    const syncInfo = (s) => [s.synced_at ? `оновлено ${esc(fmtDateTime(s.synced_at))}` : 'ще не оновлювався', s.loading ? 'довантажує…' : '', !s.active ? 'вимкнено' : '']
      .filter(Boolean).join(' · ');
    const hist = (s) => {
      const h = s.history;
      if (!h) return '';
      if (!h.started) {
        return can('api') ? `<div class="small muted mp-note">Історія «${esc(s.name)}»: зараз лише останні 30 днів.
          <button class="btn sm" data-hstart="${s.id}">Завантажити історію…</button></div>` : '';
      }
      const other = can('api') ? ` <button class="btn sm" data-hstart="${s.id}">${h.done ? 'Завантажити інший період' : 'Змінити період'}</button>` : '';
      if (h.done && !acc) return ''; // завантажену історію показуємо лише на сторінці магазину
      if (h.done) return `<div class="small muted mp-note">✅ Історія «${esc(s.name)}» завантажена за ${esc(dDay(h.from))} – ${esc(dDay(h.end))} · ${h.saved} замовлень${other}</div>`;
      const pausedNote = h.paused ? '<div class="small muted" style="margin:4px 0">На сьогодні денну норму завантажено — продовжиться завтра автоматично (щоб не перевищити ліміт бази для решти сайту).</div>' : '';
      return `<div class="card small" style="margin-bottom:10px">
        <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap"><span>⏳ Історія «${esc(s.name)}» за ${esc(dDay(h.from))} – ${esc(dDay(h.end))}: завантажено до ${esc(dDay(h.to))} · ${h.saved} замовлень${other}</span><b>${h.pct}%</b></div>
        <div style="height:6px;background:var(--line);border-radius:4px;margin:6px 0"><div style="height:6px;width:${h.pct}%;background:var(--accent);border-radius:4px"></div></div>
        ${h.error ? `<div class="alert warn small" style="margin:6px 0">Остання спроба: ${esc(h.error)}</div>` : ''}${pausedNote}
        ${h.paused ? '' : `<span class="muted">Вантажиться у фоні (кожні 3 хв). </span><button class="btn sm" data-hfast="${s.id}">Вантажити швидше, поки сторінка відкрита</button>`}</div>`;
    };
    const many = !acc && shops.length > 1;
    const qs = new URLSearchParams(String(location.hash || '').split('?')[1] || '');
    if (rz && qs.get('grp') === 'recall') { Object.assign(state, { grp: 'recall', status: '', cancel: '', rv: '' }); try { history.replaceState(null, '', String(location.hash).split('?')[0]); } catch { /* */ } }
    main.innerHTML = `
      <div class="mp-top">
        <nav class="f-chips mp-shops" aria-label="Магазини">
          <a class="chip ${acc ? '' : 'on'}" href="#/${route}" title="Усі замовлення в базі сервісу (за весь час)">Усі магазини · ${total}</a>
          ${shops.map((s) => `<a class="chip ${acc?.id === s.id ? 'on' : ''}" href="#/${route}/${s.id}" title="${esc(syncInfo(s))} · замовлень у базі за весь час">${esc(s.name)} · ${s.orders}${s.error ? ' ⚠️' : ''}</a>`).join('')}
        </nav>
        <span class="small muted">${acc ? syncInfo(acc) : 'оновлюється само кожні кілька хвилин'}</span>
        ${rz ? '<a class="btn sm" href="#/mpset" title="Передача в LP-CRM, товари, ранкове нагадування, LP-CRM магазинів">⚙ Налаштування</a>' : ''}${acc && can('api') ? '<button class="btn sm" id="mpRename">Перейменувати</button>' : ''}${acc && can('market.edit') ? `<button class="btn sm" id="mpSync" ${acc.active ? '' : 'disabled'}>Оновити зараз</button>` : ''}
      </div>
      ${(acc ? [acc] : shops).filter((s) => s.error).map((s) => `<div class="alert warn small" style="margin-bottom:10px">⚠️ «${esc(s.name)}»: не вдалося оновити${s.error_at ? ` (${esc(fmtDateTime(s.error_at))})` : ''} — ${esc(s.error)}</div>`).join('')}
      ${(acc ? [acc] : shops).filter((s) => s.active).map(hist).join('')}
      ${(acc ? [acc] : shops).filter((s) => s.active && s.reviews).map((s) => (s.reviews.error ? `<div class="alert warn small" style="margin-bottom:6px">Відгуки «${esc(s.name)}»: ${esc(s.reviews.error)}</div>`
    : !s.reviews.full ? `<div class="small muted" style="margin-bottom:6px">⏳ Відгуки «${esc(s.name)}» завантажуються у фоні${s.reviews.n ? '' : ' — перші з\'являться за кілька хвилин'}.</div>` : '')).join('')}
      <div class="mp3" id="mpShell">
      <nav class="mp3-rail" id="mpNav" aria-label="Групи замовлень"></nav>
      <section class="mp3-col" aria-label="Замовлення">
        <div class="mp3-head">
          <div class="mp3-top"><div class="mp3-title"><h2 id="mpTitle">${esc(m.title)}</h2><span id="mpTotal" class="muted"></span></div>
          <div class="mp3-tools">
            <label class="mp3-search"><span class="sr-only">Пошук</span>${ico('search', 16)}<input id="mpQ" type="search" placeholder="№, клієнт, телефон, ТТН або назва товару" title="Номер замовлення, клієнт, телефон, ТТН, назва або код товару. Слова назви — у будь-якому порядку" value="${esc(state.q)}"></label>
            ${rz ? `<select id="mpRvSel" class="mp3-rvsel" aria-label="Відгук на товар">${[['', 'Відгук: усі'], ['has', 'Є відгук'], ['none', 'Немає відгуку'], ['ask', 'Можна нагадати'], ['asked', 'Нагадали, чекаємо']].map(([k, t]) => `<option value="${k}">${t}</option>`).join('')}</select>` : ''}
            <div class="mp3-seg" role="group" aria-label="Період">${PERIODS.filter(([k]) => k !== '365' || tels).map(([k, t]) => `<button type="button" data-per="${k}">${t}</button>`).join('')}</div>
            <label class="small muted mp3-date">з <input type="date" id="mpFrom" value="${esc(state.from)}"></label>
            <label class="small muted mp3-date">по <input type="date" id="mpTo" value="${esc(state.to)}"></label>
          </div></div>
          <div id="mpGrpHead"></div>
          <div id="mpStatuses" class="f-chips"></div>
          ${tels ? `<div class="f-chips" id="mpCrmF" style="align-items:center"><span class="small muted">LP-CRM:</span>
            ${[['', 'Усі'], ['no', 'Не в LP-CRM'], ['yes', 'У LP-CRM']].map(([k, t]) => `<button class="chip ${state.crm === k ? 'on' : ''}" data-crmf="${k}">${t}<span data-crmn="${k}"></span></button>`).join('')}
            ${can('market.edit') ? '<button class="btn sm" id="mpCrmFind" title="Знайти в LP-CRM замовлення, внесені туди не через сервіс (вручну), за обраний період: точні збіги прив\'язуються одразу, схожі за телефоном — пропозиції. Статуси LP-CRM: від «Новый» до «Завершено», а також відмови на пошті й повернення на склад">Знайти в LP-CRM…</button>' : ''}</div>` : ''}
          ${rz ? `<div id="mpRvBox"><div class="f-chips" style="align-items:center"><span class="small muted">Відгуки:</span><span id="mpRv" class="f-chips"></span>
            ${can('api') ? '<button class="btn sm" id="mpRvSet">Текст нагадування</button>' : ''}</div><div id="mpRvStats" class="small muted"></div></div>` : ''}
          ${site ? `<div class="f-chips" id="mpBank" style="align-items:center"><span class="small muted">Оплата в банку:</span>
            ${BANKS.map(([k, t, tip]) => `<button class="chip ${state.bank === k ? 'on' : ''}" data-bank="${k}" title="${esc(tip)}">${t}<span data-bankn="${k}"></span></button>`).join('')}<span class="small muted" id="mpOdbOff"></span></div>` : ''}
          ${tels ? `<div class="mp3-contact"><div class="f-chips" id="mpContact" style="align-items:center"><span class="small muted">📞 Контакт з покупцем:</span>
            ${contacts.map(([k, t, tip]) => `<button class="chip${k === 'none' ? ' chip-urgent' : ''} ${state.contact === k ? 'on' : ''}" data-contact="${k}" title="${esc(tip)}">${t}<span data-contactn="${k}"></span></button>`).join('')}</div>
            <div class="mp3-legend small muted">${BINOTEL} Binotel (30 днів до й після):
            <span class="mp3-call ok">розмова</span><span class="mp3-call miss">без відповіді</span><span class="mp3-call no">без дзвінка</span>
            ${rz ? '<span class="mp3-call chat">💬 чат</span><span class="mp3-call nochat">💬 без чату</span>' : ''}</div></div>` : ''}
        </div>
        <div id="mpBulk"></div>
        <div id="mpList" class="mp3-list${rz ? ' rz' : site ? ' site' : ''}"><div class="mp-empty"><span class="spinner"></span> Завантажую…</div></div>
      </section>
      </div>
      <div class="mp3-back" id="mpBack" hidden></div>
      <aside class="mp3-detail" id="mpDetail" aria-label="Замовлення" hidden></aside>`;

    const name = new Map(shops.map((s) => [s.id, s.name]));
    const byKey = new Map(); // замовлення на екрані — для вікна нагадування
    // Відгуки замовлення по товарах: на які товари вже є відгук (за кодом товару, для старих рядків — за назвою).
    const revInfo = (o) => {
      const seen = new Set();
      const items = o.items.filter((it) => { const k = it.id || it.name; if (seen.has(k)) return false; seen.add(k); return true; });
      const revs = o.reviews || [];
      const norm = (x) => String(x || '').trim().toLowerCase();
      const done = items.map((it) => revs.some((v) => (it.id && v.goods_id && v.goods_id === it.id) || (it.name && norm(v.goods) === norm(it.name))));
      let doneN = done.filter(Boolean).length;
      if (!doneN && o.review_n > 0) doneN = Math.min(items.length || 1, new Set(revs.map((v) => v.goods_id || v.goods)).size || 1); // не зіставилось — хоча б кількість
      return { items, done, doneN, total: Math.max(items.length, 1), two: Boolean(o.recipient) };
    };
    const rvCell = (o) => {
      byKey.set(`${o.account_id}:${o.id}`, o);
      const ri = revInfo(o);
      const twoNote = ri.two && o.review_n < 2 ? '<div class="muted" title="Замовник і отримувач — різні люди: відгук може залишити кожен">👥 можна 2 відгуки</div>' : '';
      const asked = o.asked_at ? `<div class="muted">нагадав ${esc(dDay(o.asked_at.slice(0, 10)))}${o.asked_by ? ` · ${esc(o.asked_by)}` : ''}${o.asked_via ? ` · ${esc(VIA[o.asked_via] || o.asked_via)}` : ''}</div>` : '';
      if (o.review_n > 0) {
        const tip = (o.reviews || []).map((v) => `★${v.mark || '—'} ${v.goods}${v.name ? ` — ${v.name}` : ''}`).join('\n');
        const part = ri.total > 1 ? `<div class="${ri.doneN < ri.total ? '' : 'muted'}">товарів з відгуком: ${ri.doneN} з ${ri.total}</div>` : '';
        const more = o.ok && (ri.doneN < ri.total || (ri.two && o.review_n < 2));
        return `<span class="badge ok" title="${esc(tip)}">✓ відгук${o.review_mark ? ` ★${o.review_mark}` : ''}</span>${o.review_n > 1 ? ` <span class="muted">×${o.review_n}</span>` : ''}${part}${twoNote}${more && can('market.edit') ? `${asked}<button class="btn sm" data-rvask="${esc(o.account_id)}:${esc(o.id)}">Нагадати ще</button>` : ''}`;
      }
      if (!o.ok) return asked || '<span class="muted">—</span>';
      if (!can('market.edit')) return `<span class="muted">без відгуку</span>${twoNote}${asked}`;
      return `${twoNote}${asked}<button class="btn sm ${o.asked_at ? '' : 'primary'}" data-rvask="${esc(o.account_id)}:${esc(o.id)}">${o.asked_at ? 'Ще раз' : 'Нагадати'}</button>`;
    };
    const keyOf = (o) => `${o.account_id}:${o.id}`;
    const canPick = (o) => rz && state.grp === 'new' && can('market.edit') && String(o.status) === '1';
    // скільки чекає нове замовлення (дати Розетки — за Києвом)
    const kyivNow = () => Date.parse(`${new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(new Date()).replace(' ', 'T')}Z`);
    const waitOf = (o) => {
      const min = Math.max(0, Math.round((kyivNow() - Date.parse(`${String(o.created_at).slice(0, 19).replace(' ', 'T')}Z`)) / 60e3));
      if (!Number.isFinite(min)) return '';
      const t = min < 60 ? `${min} хв` : min < 1440 ? `${Math.floor(min / 60)} год ${min % 60} хв` : `${Math.floor(min / 1440)} дн`;
      return `<span class="${min >= 30 ? 'mp-late' : 'muted'}">чекає ${t}</span>`;
    };
    const callMini = (o) => {
      if (!o.calls) return '';
      const b = o.calls.before;
      const a = o.calls.after;
      return `<div class="mp-l4">${b.n ? '<span class="mp-tag ok">📞 був дзвінок до замовлення</span>' : '<span class="mp-tag">без дзвінка до замовлення</span>'}${a.n ? ` <span class="muted">☎ менеджер: ${esc(dt(a.last.at))}${a.answered ? '' : ' · без відповіді'}</span>` : ''}</div>`;
    };
    // кнопка «скопіювати» біля поля (обробник — один на картку)
    const cp = (v, what = 'Скопійовано') => (v ? `<button type="button" class="mp-cp" data-copy="${esc(v)}" data-what="${esc(what)}" title="Скопіювати" aria-label="Скопіювати: ${esc(what)}">⧉</button>` : '');
    const payTag = (o) => {
      if (!o.pay_type && !o.pay_status) return '';
      return o.paid ? `<span class="mp-tag ok" title="${esc(o.pay_type)}">${site ? 'Оплачено на сайті' : '✓ Оплачено'}${o.pay_type ? ` · ${esc(o.pay_type)}` : ''}</span>`
        : `<span class="mp-tag${/карт|google|apple|pay|онлайн|кредит|частин/i.test(o.pay_type) ? ' warn' : ''}">${esc(o.pay_type || '')}${o.pay_status ? ` · ${esc(o.pay_status)}` : ''}</span>`;
    };
    const dupLine = (x) => `№${x.number} · ${dt(x.created_at)} · ${x.status_name || x.status} · ${uah(x.total)}${x.paid ? ' · оплачено' : x.pay_type ? ` · ${x.pay_type}` : ''}${many || x.account_id !== undefined ? ` · ${name.get(x.account_id) || ''}` : ''}`;
    const dupTag = (o) => (o.dups?.length ? `<span class="mp-tag warn" title="${esc(`Інші замовлення цього покупця (±14 днів):\n${o.dups.map(dupLine).join('\n')}`)}">+${o.dups.length} замовл. покупця${(() => { const sh = [...new Set(o.dups.filter((x) => x.account_id !== o.account_id).map((x) => name.get(x.account_id) || x.account_id))]; return sh.length ? ` · є в «${esc(sh.join('», «'))}»` : ''; })()}</span>` : '')
      + (o.dup_of ? ` <span class="mp-tag warn" title="Розетка позначила це замовлення дублем">дубль №${esc(o.dup_of)}</span>` : '');
    const showRv = () => rz && (state.grp === 'success' || state.rv);
    // Колонка «Відгук на товар» (Розетка): в усіх розділах; кнопки нагадування — лише в «Успішних». Відгуки про магазин сюди не входять.
    const rvCol = (o) => {
      if (showRv()) return rvCell(o);
      if (o.review_n > 0) {
        const ri = revInfo(o);
        const tip = `Відгук на товар:\n${(o.reviews || []).map((v) => `★${v.mark || '—'} ${v.goods}${v.name ? ` — ${v.name}` : ''}${v.created_at ? `, ${dDay(v.created_at.slice(0, 10))}` : ''}`).join('\n')}`;
        return `<span class="badge ok" title="${esc(tip)}">✓ відгук${o.review_mark ? ` ★${o.review_mark}` : ''}</span><span class="muted ell">${ri.total > 1 ? `на ${ri.doneN} з ${ri.total} товарів` : `на товар${o.review_n > 1 ? ` ×${o.review_n}` : ''}`}</span>`;
      }
      if (!o.ok) return '<span class="muted" title="Відгук на товар ще не залишили: замовлення не завершене">—</span>';
      return `<span class="muted" title="На товар із цього замовлення відгуку немає">без відгуку</span>${o.asked_at ? `<span class="muted ell" title="${esc(o.asked_by || '')}">нагадали ${esc(dDay(o.asked_at.slice(0, 10)).slice(0, 5))}</span>` : ''}`;
    };
    const thumb = (o) => { const ph = o.items.find((x) => x.photo)?.photo; return ph ? `<img class="mp3-thumb" src="${esc(ph)}" alt="" loading="lazy">` : '<span class="mp3-thumb"></span>'; };
    const rowHtml = (o) => {
      byKey.set(keyOf(o), o);
      const it = o.items[0];
      const ph = intlPhone(o.phone);
      // Колонка «LP-CRM» (Розетка, сайт iHunt): номер замовлення в LP-CRM (копіюється) і його статус там.
      const crm = !tels ? '' : o.crm_id ? `<span class="mp3-c mp3-crmc"><span class="num" title="${esc(o.crm_by || '')}">№${esc(o.crm_id)}${cp(o.crm_id, 'Номер у LP-CRM')}</span>${o.crm_status ? `<span class="muted small ell" title="Статус у LP-CRM">${esc(o.crm_status)}</span>` : ''}</span>`
        : o.crm_code ? `<span class="mp3-c mp3-crmc"><span class="muted small" title="${esc(o.crm_by || '')}">передається…</span></span>`
          : '<span class="mp3-c mp3-crmc"><span><span class="mp-tag warn">Не в LP-CRM</span></span></span>';
      const status = rz && String(o.status) === '1' && Number(o.status_group) !== 3 ? `<b>Нове</b> ${waitOf(o)}` : esc(o.status_name || o.status || '—');
      return `<div class="mp3-r${canPick(o) ? ' pick' : ''}${state.sel === keyOf(o) ? ' on' : ''}" data-ok="${esc(keyOf(o))}" tabindex="0">
          ${canPick(o) ? `<label class="mp-pick"><input type="checkbox" data-pick="${esc(keyOf(o))}" ${picked.has(keyOf(o)) ? 'checked' : ''} aria-label="Вибрати ${esc(o.number)}"></label>` : ''}
          ${thumb(o)}
          <span class="mp3-c mp3-no"><span class="num">${esc(o.number)}${cp(o.number, 'Номер замовлення')}</span><span class="muted small ell">${esc(hm(o.created_at))}${many ? ` · ${esc(name.get(o.account_id) || '')}` : ''}</span></span>
          <span class="mp3-c"><span class="ell" style="font-weight:500">${it ? esc(it.name) : '—'}${it ? cp(it.name, 'Назва товару') : ''}</span><span class="muted small ell">${it?.qty > 1 ? `× ${it.qty} · ` : ''}${o.items.length > 1 ? `+${o.items.length - 1} товар · ` : ''}${it?.id ? `код ${esc(it.id)}${cp(it.id, 'Код товару')}` : ''}</span></span>
          <span class="mp3-c"><span class="ell">${esc(o.customer || '—')}${o.customer ? cp(o.customer, 'ПІБ') : ''} ${dupTag(o)}</span><span class="muted small ell">${ph ? `${telLink(ph)}${cp(ph, 'Телефон')} · ` : ''}${esc(o.delivery || '')}${o.ttn ? ` · ТТН ${esc(o.ttn)}${cp(o.ttn, 'ТТН')}` : ''}</span></span>
          ${crm}<span class="mp3-c mp3-tags">${payTag(o)}${o.called_at ? `<span class="mp-tag ok" title="${esc(fmtDateTime(o.called_at))}">подзвонив${o.called_by ? ` · ${esc(o.called_by)}` : ''}</span>` : ''}${site ? bankChip(o) : ''}</span>
          ${rz ? `<span class="mp3-c mp3-rv small" data-rvcell="${esc(keyOf(o))}">${rvCol(o)}</span>` : ''}
          <span class="mp3-st"><span class="mp3-dot" style="background:${stColor(o)}"></span>${status}</span>
          ${tels ? `<span class="mp3-calls">${callChip(o)}${rz ? chatChip(o) : ''}</span>` : ''}
          <span class="mp3-sum${Number(o.status_group) === 3 ? ' x' : ''}">${uah(o.total)}${cp(String(o.total), 'Сума')}</span>
        </div>`;
    };
    const dayLabel = (day) => { const t = todayKyiv(); return day === t ? 'Сьогодні' : day === addDays(t, -1) ? 'Вчора' : dDay(day); };
    const dayHead = (day, rows) => {
      const sum = rows.reduce((a, o) => a + (Number(o.total) || 0), 0);
      const nocall = tels ? rows.filter(noContact).length : 0;
      return `<div class="mp3-day"><b>${esc(dayLabel(day))}</b><span class="muted">${rows.length} замовл. · ${uah(sum)}</span>${nocall ? `<span class="muted" style="margin-left:auto" title="Ні дзвінка Binotel, ні позначки «Подзвонив», ${rz ? 'ні повідомлення магазину в чаті Розетки ' : ''}(скасовані не враховано)">без дзвінка${rz ? ' і без чату' : ''} ${nocall}</span>` : ''}</div>`;
    };
    // Назви колонок над списком — та сама сітка, що в рядку (на вузькому екрані рядки складаються в картки, і заголовок ховається).
    const colHead = (rows) => {
      const cols = [['Фото'], ['Замовлення', 'Номер і час замовлення'], ['Товар', 'Назва, кількість і код товару'], ['Покупець і доставка', 'Ім\'я, телефон, служба доставки і ТТН'],
        ...(tels ? [['LP-CRM', 'Номер і статус замовлення в LP-CRM']] : []), ['Оплата', 'Спосіб і стан оплати'], ...(rz ? [['Відгук', 'Відгук покупця на товар або нагадування про нього']] : []),
        ['Статус', `Статус замовлення: ${m.title}`], ...(tels ? [[rz ? 'Дзвінок / чат' : 'Дзвінок', rz ? 'Дзвінки Binotel і повідомлення в чаті Розетки' : 'Дзвінки Binotel']] : []), ['Сума', 'Сума замовлення']];
      return `<div class="mp3-r mp3-cols${canPick(rows[0]) ? ' pick' : ''}">${canPick(rows[0]) ? '<span></span>' : ''}${cols.map(([t, tip]) => `<span${tip ? ` title="${esc(tip)}"` : ''}>${t}</span>`).join('')}</div>`;
    };
    let lastDay = '';
    const listHtml = (rows, cont = false) => {
      if (!cont) lastDay = '';
      const out = cont ? [] : [colHead(rows)];
      let i = 0;
      while (i < rows.length) {
        const day = String(rows[i].created_at).slice(0, 10);
        let j = i;
        while (j < rows.length && String(rows[j].created_at).slice(0, 10) === day) j++;
        if (day !== lastDay) out.push(dayHead(day, rows.slice(i, j)));
        out.push(...rows.slice(i, j).map(rowHtml));
        lastDay = day;
        i = j;
      }
      return out.join('');
    };
    let offset = 0;
    const load = async (more = false) => {
      offset = more ? offset + 300 : 0;
      const qs = new URLSearchParams({ mp, offset: String(offset), ...(acc ? { account: acc.id } : {}), ...(state.status ? { status: state.status } : {}),
        ...(state.q ? { q: state.q } : {}), ...(state.from ? { from: state.from } : {}), ...(state.to ? { to: state.to } : {}), ...(state.rv ? { rv: state.rv } : {}),
        ...(state.grp ? { grp: state.grp } : {}), ...(state.cancel ? { cancel: state.cancel } : {}), ...(state.crm ? { crm: state.crm } : {}), ...(state.contact ? { contact: state.contact } : {}), ...(state.bank ? { bank: state.bank } : {}) });
      const d = await api('GET', `/api/mp/orders?${qs}`);
      renderNav(d);
      // підстатуси: у групі Розетки — лише її статуси; Prom і Епіцентр — статуси в бічній панелі
      const inGrp = rz ? d.statuses.filter((x) => !state.grp || state.grp === 'call' || x.grp === state.grp) : [];
      const grpSum = inGrp.reduce((a, x) => a + x.n, 0);
      $('#mpStatuses').innerHTML = rz && state.grp && state.grp !== 'call' && inGrp.length > 1 ? `<button class="chip ${state.status ? '' : 'on'}" data-st="">Усі · ${grpSum}</button>${inGrp.map((x) => `<button class="chip ${state.status === x.status ? 'on' : ''}" data-st="${esc(x.status)}">${esc(x.status_name || x.status || '—')} · ${x.n}</button>`).join('')}` : '';
      $$('#mpStatuses [data-st]').forEach((b) => (b.onclick = () => { state.status = b.dataset.st; load(); }));
      $('#mpGrpHead').innerHTML = grpHead(d);
      $$('#mpGrpHead [data-cancel]').forEach((b) => (b.onclick = () => { state.cancel = b.dataset.cancel; state.status = ''; load(); }));
      if ($('#mpRvSel')) $('#mpRvSel').value = state.rv;
      if ($('#mpRvBox')) $('#mpRvBox').hidden = state.grp !== 'success'; // відгуки — у «Успішних» (і «Відгуки: можна нагадати»)
      if (rz && d.reviews) {
        const s = d.reviews.stats;
        const pct = s.done ? Math.round((s.reviewed / s.done) * 100) : 0;
        const chips = [['', 'Усі'], ['ask', `Можна нагадати · ${s.toask}`], ['none', `Без відгуку · ${s.done - s.reviewed}`], ['asked', `Нагадали, чекаємо · ${s.asked - s.asked_reviewed}`], ['has', `З відгуком · ${s.reviewed}`]];
        $('#mpRv').innerHTML = chips.map(([k, t]) => `<button class="chip ${state.rv === k ? 'on' : ''}" data-rv="${k}" ${k === 'ask' ? `title="Виконані замовлення без відгуку, отримані щонайменше ${d.reviews.days} дн. тому, яким ще не нагадували"` : ''}>${esc(t)}</button>`).join('');
        $$('[data-rv]').forEach((b) => (b.onclick = () => { state.rv = b.dataset.rv; load(); }));
        $('#mpRvStats').innerHTML = s.done ? `Виконано ${s.done} замовлень · з відгуком на товар <b>${s.reviewed}</b> (${pct}%) · нагадали ${s.asked}, з них залишили відгук <b>${s.asked_reviewed}</b>${
          d.reviews.by.length ? ` · ${d.reviews.by.map((m) => `${esc(m.who || 'без імені')}: ${m.n} (відгуків ${m.reviewed})`).join(', ')}` : ''}` : '';
      }
      // лічильники фільтрів «Контакт з покупцем» і LP-CRM — за обраний період (за «увесь час» не рахуємо)
      const setN = (attr, m) => $$(`[${attr}]`).forEach((el) => { const v = m?.[el.getAttribute(attr)]; el.textContent = v === undefined ? '' : ` · ${v}`; });
      setN('data-contactn', d.contact ? { '': d.contact.all, none: d.contact.none, call: d.contact.call, chat: d.contact.chat } : null);
      setN('data-bankn', d.bank ? { '': d.bank.all, no: d.bank.no, check: d.bank.check, ok: d.bank.ok } : null);
      if ($('#mpOdbOff')) $('#mpOdbOff').textContent = d.odb === false ? 'Opendatabot не підключено — платежів не видно' : '';
      setN('data-crmn', d.crm ? { '': d.crm.all, no: d.crm.no, yes: d.crm.yes } : null);
      $$('[data-contact]').forEach((b) => b.classList.toggle('on', b.dataset.contact === state.contact));
      const tot = d.total || { n: 0, sum: 0 };
      $('#mpTotal').innerHTML = tot.n ? `${tot.n} замовл. · ${uah(tot.sum)}` : '';
      $$('[data-per]').forEach((b) => b.classList.toggle('on', (b.dataset.per ? addDays(todayKyiv(), -Number(b.dataset.per)) : '') === state.from && !state.to));
      $('#mpTitle').textContent = tels && state.contact ? contacts.find(([k]) => k === state.contact)[3] : rz ? (state.grp === 'recall' ? 'Передзвонити' : state.grp === 'success' && state.rv === 'ask' ? 'Відгуки: можна нагадати' : GROUPS.find(([k]) => k === state.grp)?.[1] || 'Усі замовлення') : (d.statuses.find((x) => x.status === state.status)?.status_name || 'Усі замовлення');
      const moreBtn = d.more ? '<div class="mp-more"><button class="btn sm" id="mpMore">Показати ще</button></div>' : '';
      if (more) {
        $('#mpMore')?.parentElement.insertAdjacentHTML('beforebegin', listHtml(d.rows, true));
        bindAsk();
        $('#mpMore')?.parentElement.remove();
        $('#mpList').insertAdjacentHTML('beforeend', moreBtn);
      } else {
        $('#mpList').innerHTML = d.rows.length ? `${listHtml(d.rows)}${moreBtn}`
          : `<div class="mp-empty">${state.q || state.status || state.from || state.to || state.rv ? 'Нічого не знайдено.' : 'Замовлень ще немає — вони з\'являться після першого оновлення (кілька хвилин).'}</div>`;
      }
      if ($('#mpMore')) $('#mpMore').onclick = () => load(true);
      if (!more) bindAsk();
      bindRows();
      bindPick();
      if (!more) {
        // картка — лише якщо вже була відкрита (вона поверх списку)
        if (byKey.has(state.sel)) showDetail(byKey.get(state.sel)); else closeDetail();
      }
    };

    // ---------- бічна панель: групи замовлень Розетки (або статуси Prom і Епіцентру), згортання ----------
    const GROUPS = [
      ['', 'Усі замовлення'], ['new', 'Нові', 'red'], ['work', 'В обробці'], ['ttn', 'Створено ТТН'], ['call', 'Потрібно зателефонувати', 'amber'], ['dups', 'Кілька замовлень', 'amber'], ['delivery', 'Доставляється'],
      ['success', 'Успішні'], ['failed', 'Неуспішні'], ['cancelled', 'Скасовані'],
    ];
    const SHORT = { '': 'Усі', new: 'Нові', work: 'В обробці', ttn: 'ТТН', dups: 'Дублі', call: 'Дзвінки', delivery: 'В дорозі', success: 'Успішні', failed: 'Неуспішні', cancelled: 'Скасовані', recall: 'Передзвон.', 'rv-ask': 'Відгуки' };
    const fmtN = (n) => Number(n || 0).toLocaleString('uk-UA');
    function renderNav(d) {
      const nav = $('#mpNav');
      const total = d.statuses.reduce((a, x) => a + x.n, 0);
      const items = rz ? GROUPS.map(([k, t, kind]) => ({ k, t, kind, n: k ? d.groups?.[k] || 0 : total, on: state.grp === k && !(k === 'success' && state.rv === 'ask') }))
        : [{ k: '', t: 'Усі', n: total, on: !state.status }, ...d.statuses.map((x) => ({ k: x.status, t: x.status_name || x.status || '—', n: x.n, on: state.status === x.status, st: true }))];
      const extra = rz ? [{ k: 'recall', t: 'Передзвонити', kind: 'orange', n: d.recall || 0, on: state.grp === 'recall' },
        ...(d.reviews ? [{ k: 'rv-ask', t: 'Відгуки: можна нагадати', kind: '', n: d.reviews.stats.toask || 0, on: state.grp === 'success' && state.rv === 'ask' }] : [])] : [];
      const btn = (it) => `<button type="button" class="${it.on ? 'on' : ''}" data-nav="${esc(it.k)}" title="${esc(`${it.t} · ${fmtN(it.n)}`)}">${ico(it.st ? 'st' : it.k)}<span class="t">${esc(it.st ? it.t : SHORT[it.k] ?? it.t)}</span>${it.n ? `<span class="b ${it.kind && !it.on ? it.kind : ''}">${fmtN(it.n)}</span>` : ''}</button>`;
      nav.innerHTML = `${items.map(btn).join('')}${extra.length ? `<span class="sep"></span>${extra.map(btn).join('')}` : ''}`;
      $$('[data-nav]', nav).forEach((b) => (b.onclick = () => {
        const k = b.dataset.nav;
        if (!rz) state.status = k;
        else if (k === 'rv-ask') Object.assign(state, { grp: 'success', rv: 'ask', status: '', cancel: '' });
        else Object.assign(state, { grp: k, status: '', cancel: '', rv: '' });
        picked.clear();
        load();
      }));
    }
    function grpHead(d) {
      if (!rz) return '';
      if (state.grp === 'recall') {
        return '<div class="card small" style="margin:0">Передзвонити: скасовані за 3 дні — запропонувати інший варіант, знижку чи допомогу з оплатою; «Клієнт не оплатив» — оплата не пройшла. Не показуємо, якщо покупець уже зробив нове замовлення або ви відмітили «Подзвонив». Щоранку цей список приходить менеджерам у Telegram.</div>';
      }
      if (state.grp === 'call') {
        return '<div class="card small" style="margin-bottom:10px">Потрібно зателефонувати: планується повторний дзвінок; очікує оплату понад добу; посилка 4+ дні в пункті видачі; нове замовлення понад 30 хв без обробки.</div>';
      }
      if (state.grp === 'dups') {
        return '<div class="card small" style="margin-bottom:10px">Покупці, у яких зараз кілька активних замовлень (той самий телефон, усі магазини). Відкрийте замовлення — у картці видно інші замовлення покупця, їх оплату, і можна скасувати зайві.</div>';
      }
      if (state.grp !== 'cancelled') return '';
      const c = d.cancels || {};
      const all = (c.client || 0) + (c.manager || 0) + (c.auto || 0);
      return `<div class="f-chips" style="margin-bottom:8px"><span class="small muted" style="align-self:center">Хто скасував:</span>
        ${[['', `Усі · ${all}`, 'Усі скасовані'], ['client', `Покупцем · ${c.client || 0}`, 'Покупець скасував сам у Розетці'], ['manager', `Менеджером · ${c.manager || 0}`, 'Менеджер скасував з причиною (передумав, немає в наявності, не вдалося зв\'язатися…)'], ['auto', `Автоматично · ${c.auto || 0}`, 'Розетка сама: не оплатив вчасно, повторне замовлення (дубль)']]
    .map(([k, t, tip]) => `<button class="chip ${state.cancel === k ? 'on' : ''}" data-cancel="${k}" title="${esc(tip)}">${esc(t)}</button>`).join('')}</div>`;
    }

    // ---------- групове переведення «Нових» в «Обробляється менеджером» ----------
    function bindPick() {
      const boxes = $$('#mpList [data-pick]');
      const keys = boxes.map((x) => x.dataset.pick);
      for (const k of [...picked]) if (!keys.includes(k)) picked.delete(k); // лише ті, що на екрані
      const bar = $('#mpBulk');
      if (!boxes.length) { bar.innerHTML = ''; return; }
      const n = picked.size;
      bar.innerHTML = `<div class="mp-bulk${n ? ' on' : ''}"><label class="check"><input type="checkbox" id="mpPickAll" ${n && n === keys.length ? 'checked' : ''}> <b>${n ? `Вибрано ${n} з ${keys.length}` : 'Вибрати всі'}</b></label>
        <button type="button" class="btn sm primary" id="mpPickGo" ${n ? '' : 'disabled'}>Перевести вибрані в «Обробляється менеджером»</button>
        <button type="button" class="btn sm" id="mpPickAllGo">Перевести всі ${keys.length}</button>
        ${n ? '<button type="button" class="btn sm" id="mpPickNone">Зняти вибір</button>' : '<span class="small muted">Позначте замовлення або переведіть усі одразу</span>'}</div>`;
      $('#mpPickAll').indeterminate = n > 0 && n < keys.length;
      $('#mpPickAll').onchange = (e) => { picked.clear(); if (e.target.checked) keys.forEach((k) => picked.add(k)); boxes.forEach((x) => { x.checked = picked.has(x.dataset.pick); }); bindPick(); };
      boxes.forEach((x) => (x.onchange = () => { if (x.checked) picked.add(x.dataset.pick); else picked.delete(x.dataset.pick); bindPick(); }));
      if ($('#mpPickNone')) $('#mpPickNone').onclick = () => { picked.clear(); boxes.forEach((x) => { x.checked = false; }); bindPick(); };
      $('#mpPickGo').onclick = () => moveToWork([...picked]);
      $('#mpPickAllGo').onclick = () => moveToWork(keys);
    }
    // скасування з причиною (лише активні замовлення — група «у роботі» Розетки)
    const canCancel = (x) => rz && can('market.edit') && Number(x.status_group) === 1 && !['delivery'].includes(x.grp || '');
    const REASONS = [[31, 'Створено дублююче замовлення (дубль)'], [50, 'Клієнт не оплатив'], [40, 'Клієнт передумав'], [18, 'Не вдалося зв\'язатися'],
      [42, 'Немає в наявності'], [28, 'Неправильні контактні дані'], [44, 'Фейкове замовлення']];
    // ---------- LP-CRM: прив'язка, пошук, створення ----------
    const canCrm = () => tels && can('market.edit');
    function crmBox(o) {
      if (o.crm_id || o.crm_code) {
        return `<div class="btn-row" style="align-items:center;flex-wrap:wrap"><span>Замовлення LP-CRM <b>№${esc(o.crm_id || '…')}</b>${cp(o.crm_id, 'Номер LP-CRM')}</span>
          ${o.crm_status ? `<span class="badge info">${esc(o.crm_status)}</span>` : ''}<span class="small muted">${esc(o.crm_by || '')}</span>
          ${canCrm() ? '<button type="button" class="btn sm" id="mpCrmUnlink" style="margin-left:auto">Відв\'язати</button>' : ''}</div>`;
      }
      if (!canCrm()) return '<span class="muted">Не прив\'язано до LP-CRM</span>';
      return `<div class="btn-row" style="align-items:center;flex-wrap:wrap">
          ${(site ? Number(o.status_group) !== 3 : String(o.status) === '26') ? '<button type="button" class="btn primary sm" id="mpCrmNew">Створити в LP-CRM…</button>' : site ? '<span class="small muted">Скасоване на сайті — у LP-CRM не створюємо</span>' : '<span class="small muted" title="Створити в LP-CRM можна, коли замовлення в статусі «Обробляється менеджером»">Створити — з «Обробляється менеджером»</span>'}
          <button type="button" class="btn sm" id="mpCrmSearch">Знайти в LP-CRM</button>
          <span style="display:inline-flex;gap:6px;align-items:center;margin-left:auto"><input id="mpCrmNum" inputmode="numeric" placeholder="№ замовлення LP-CRM" style="width:170px"><button type="button" class="btn sm" id="mpCrmLink">Прив'язати</button></span>
        </div><div id="mpCrmHits"></div>`;
    }
    // Освіжити дані замовлень LP-CRM перед пошуком (порціями; свіжі — одразу). Повертає попередження LP-CRM.
    const crmRefresh = async (show, alive = () => true) => {
      for (;;) {
        const x = await api('POST', '/api/mp/crm/index', {});
        if (x.done || !alive()) return x.warnings || [];
        show(x.read ? `Читаю замовлення з LP-CRM… ${x.read}` : 'Читаю список замовлень з LP-CRM…');
        if (x.busy) await new Promise((r) => setTimeout(r, 2500));
      }
    };
    const crmWhen = (y) => [y.day ? dDay(y.day) : '', y.status ? `«${y.status}»` : ''].filter(Boolean).join(', ');
    const linkCrm = async (o, crm) => {
      const r = await api('PUT', '/api/mp/crm/link', { mp, account: o.account_id, id: o.id, crm });
      toast(crm ? `Прив'язано до LP-CRM №${r.crm_id}` : 'Відв\'язано від LP-CRM');
      load();
    };
    function bindCrmBox(o) {
      if ($('#mpCrmUnlink')) $('#mpCrmUnlink').onclick = async () => { if (await confirmDanger(`Відв'язати від LP-CRM №${o.crm_id}?`, 'Замовлення в LP-CRM залишиться, зникне лише зв\'язок.', 'Відв\'язати')) linkCrm(o, '').catch((er) => toast(er.message, true)); };
      if ($('#mpCrmLink')) $('#mpCrmLink').onclick = () => { const v = $('#mpCrmNum').value.trim(); if (!v) { toast('Вкажіть № замовлення LP-CRM', true); return; } linkCrm(o, v).catch((er) => toast(er.message, true)); };
      if ($('#mpCrmNum')) $('#mpCrmNum').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#mpCrmLink').click(); } };
      if ($('#mpCrmNew')) $('#mpCrmNew').onclick = () => crmCreate(o);
      if ($('#mpCrmSearch')) $('#mpCrmSearch').onclick = async (e) => {
        const b = e.currentTarget;
        b.disabled = true; b.innerHTML = '<span class="spinner"></span> Шукаю…';
        try {
          const find = () => api('POST', '/api/mp/crm/find', { mp, orders: [{ account: o.account_id, id: o.id }] });
          let r = await find();
          // не знайшли за ТТН серед уже відомих — освіжити замовлення LP-CRM і пошукати ще раз
          if (!r.linked.length && r.checked) {
            await crmRefresh((t) => { b.innerHTML = `<span class="spinner"></span> ${esc(t)}`; }, () => document.body.contains(b));
            if (!document.body.contains(b)) return;
            r = await find();
          }
          if (r.linked.length) { toast(`Знайдено${site ? '' : ' за ТТН'} і прив'язано: LP-CRM №${r.linked[0].crm_id}`); load(); return; }
          const s = r.suggest[0];
          $('#mpCrmHits').innerHTML = s ? `<div class="small" style="margin-top:8px">Схожі замовлення в LP-CRM:</div>${s.crm.map((x) => `<div class="mp-dup"><span><b>№${esc(x.id)}</b> ${esc(x.name || '')}${x.ttn ? ` · ТТН ${esc(x.ttn)}` : ''}${x.total ? ` · ${uah(x.total)}` : ''}${crmWhen(x) ? ` · ${esc(crmWhen(x))}` : ''}</span><span class="mp-tag">збіг: ${esc(x.by)}</span><button type="button" class="btn sm" style="margin-left:auto" data-crmpick="${esc(x.id)}">Прив'язати</button></div>`).join('')}`
            : `<div class="small muted" style="margin-top:8px">У LP-CRM не знайдено замовлень з цим телефоном${site ? '' : ' чи ТТН'} (за телефоном — серед замовлень за останні 60 днів).</div>`;
          $$('[data-crmpick]', $('#mpCrmHits')).forEach((x) => (x.onclick = () => linkCrm(o, x.dataset.crmpick).catch((er) => toast(er.message, true))));
        } catch (er) { toast(er.message, true); }
        b.disabled = false; b.textContent = 'Знайти в LP-CRM';
      };
    }
    // «Створити в LP-CRM»: перше підтвердження товарів, перевірка даних (вікна — у mpcrm.js) і створення.
    const crmCreate = (o) => crmCreateFlow(o, { can, done: load, link: (id) => linkCrm(o, id) });
    // дубль можна скасувати лише в межах магазину відкритого замовлення
    const cancelIn = (x, o) => canCancel(x) && x.account_id === o.account_id;
    // перейти до замовлення (і в іншому магазині): сторінка магазину, пошук за номером за весь час, картка відкрита
    function goToOrder(key, number) {
      if (byKey.has(key)) { showDetail(byKey.get(key)); return; }
      const account = key.split(':')[0];
      Object.assign(state, { q: String(number), from: '', to: '', grp: '', status: '', cancel: '', rv: '', sel: key });
      const target = `#/${route}/${account}`;
      if (location.hash === target) load(); else location.hash = target;
    }
    function cancelModal(list, def = 40, inAccount = null) {
      const m = modal(list.length > 1 ? `Скасувати ${list.length} замовл.` : `Скасувати замовлення №${list[0].number}`, `
        <div class="form-stack">
          ${list.length > 1 ? `<div class="small">${list.map((x) => `№${esc(x.number)}`).join(', ')}</div>` : ''}
          <label class="f"><span>Причина (так побачить Розетка)</span><select id="mpCR">${REASONS.map(([k, t]) => `<option value="${k}" ${k === def ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>
          <div class="small muted">Статус зміниться в кабінеті Розетки. Відновити скасоване замовлення звідси не можна.</div>
          <div id="mpCWho"></div>
        </div>`, { footer: '<button class="btn" data-close>Не скасовувати</button><button class="btn danger" id="mpCGo">Скасувати в Розетці</button>' });
      rzWho(list[0].key.split(':')[0]).then((h) => { if ($('#mpCWho', m.el)) { $('#mpCWho', m.el).innerHTML = h; wireRzWho(m.el); } });
      $('#mpCGo', m.el).onclick = async (e) => {
        const b = e.currentTarget;
        b.disabled = true; b.innerHTML = '<span class="spinner"></span> Скасовую…';
        const bad = [];
        let ok = 0;
        for (const x of list) {
          const [account, ...id] = x.key.split(':');
          try { await api('POST', '/api/mp/rz/cancel', { account: Number(account), id: id.join(':'), status: Number($('#mpCR', m.el).value), ...(inAccount ? { in_account: Number(inAccount) } : {}) }); ok++; }
          catch (er) { bad.push(`№${x.number}: ${er.message}`); }
        }
        m.close();
        if (ok) toast(`Скасовано: ${ok}`);
        if (bad.length) modal('Не всі замовлення скасовано', `<div class="small">${bad.map(esc).join('<br>')}</div>`, { footer: '<button class="btn primary" data-close>Зрозуміло</button>' });
        load();
      };
    }
    async function moveToWork(keys) {
      const nums = keys.map((k) => { const o = byKey.get(k); return o ? `№${o.number} · ${uah(o.total)}` : k.split(':')[1]; });
      const me = await rzMe();
      const accIds = [...new Set(keys.map((k) => Number(k.split(':')[0])))];
      const notMine = (me?.accounts || []).filter((a) => accIds.includes(Number(a.id)) && a.state !== 'ok').map((a) => `«${a.name}»`);
      const who = notMine.length ? ` Ваш вхід не підключено для ${notMine.join(', ')} — там статус змінить службовий вхід «Для сервісу»${me.require && !me.exempt ? ' (або дію буде заборонено)' : ''}.` : ' Зміна йде від вашого імені в Розетці.';
      if (!(await confirmDanger(`Перевести ${keys.length} замовл. в «Обробляється менеджером»?`,
        `${nums.slice(0, 12).join(', ')}${nums.length > 12 ? ` і ще ${nums.length - 12}` : ''}.${esc(who)} Статус зміниться в кабінеті Розетки — покупець побачить, що замовлення обробляється. Повернути «Нове» не можна. Переводимо по 10 за раз; якщо Розетка відхилить якесь замовлення, решта все одно переведуться.`, `Перевести ${keys.length}`))) return;
      const b = $('#mpPickGo');
      if (b) { b.disabled = true; b.innerHTML = '<span class="spinner"></span> Переводжу…'; }
      let todo = keys.map((k) => { const [account, ...id] = k.split(':'); return { account: Number(account), id: id.join(':'), key: k }; });
      const done = [];
      const failed = [];
      let guard = 0;
      while (todo.length && guard++ < 200) {
        const part = todo.slice(0, 10);
        try {
          const r = await api('POST', '/api/mp/rz/status', { status: 26, orders: part.map(({ account, id }) => ({ account, id })) });
          done.push(...r.done);
          const retry = new Set(r.failed.filter((x) => x.retry).map((x) => x.key));
          failed.push(...r.failed.filter((x) => !x.retry));
          const handled = new Set([...r.done, ...r.failed.filter((x) => !x.retry).map((x) => x.key)]);
          todo = [...part.filter((x) => !handled.has(x.key) || retry.has(x.key)), ...todo.slice(10)];
          if (b) b.innerHTML = `<span class="spinner"></span> Переведено ${done.length} з ${keys.length}…`;
        } catch (er) { failed.push(...part.map((x) => ({ key: x.key, error: er.message }))); todo = todo.slice(10); }
      }
      picked.clear();
      if (done.length) toast(`Переведено в «Обробляється менеджером»: ${done.length}`);
      if (failed.length) {
        const num = (k) => byKey.get(k)?.number || k.split(':')[1];
        modal('Не всі замовлення переведено', `<div class="small">${failed.map((x) => `<div>№${esc(num(x.key))}: ${esc(x.error)}</div>`).join('')}</div>`, { footer: '<button class="btn primary" data-close>Зрозуміло</button>' });
      }
      load();
    }

    // ---------- картка замовлення праворуч ----------
    const copyClick = async (e) => {
      const b = e.target.closest('[data-copy]');
      if (!b) return false;
      e.stopPropagation();
      if (await copyText(b.dataset.copy)) toast(`${b.dataset.what} скопійовано`);
      return true;
    };
    function bindRows() {
      const list = $('#mpList');
      list.onclick = async (e) => {
        if (await copyClick(e)) return;
        if (e.target.closest('button, a, input, select, label')) return;
        const row = e.target.closest('[data-ok]');
        const o = row && byKey.get(row.dataset.ok);
        if (o) showDetail(o);
      };
      list.onkeydown = (e) => { const row = e.target.closest?.('[data-ok]'); if (row && e.target === row && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); const o = byKey.get(row.dataset.ok); if (o) showDetail(o); } };
    }
    // сусіднє замовлення в списку (стрілки ↑ ↓ у відкритій картці)
    const neighbour = (dir) => { const keys = $$('#mpList [data-ok]').map((x) => x.dataset.ok); const i = keys.indexOf(state.sel); return keys[i + dir] ? byKey.get(keys[i + dir]) : null; };
    detailKeys = (e) => {
      if ($('#mpDetail')?.hidden !== false || e.target?.closest?.('input, textarea, select')) return;
      if (e.key === 'Escape') closeDetail();
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { const o = neighbour(e.key === 'ArrowDown' ? 1 : -1); if (o) { e.preventDefault(); showDetail(o); } }
    };
    function closeDetail() {
      state.sel = '';
      const box = $('#mpDetail');
      if (box) { box.hidden = true; box.innerHTML = ''; }
      if ($('#mpBack')) $('#mpBack').hidden = true;
      $$('#mpList .mp3-r.on').forEach((x) => x.classList.remove('on'));
    }
    // Увесь текст замовлення одним блоком — для LP-CRM чи месенджера.
    const allText = (o) => [`Замовлення ${rz ? 'Розетки' : site ? 'сайту' : esc(m.title)} №${o.number} від ${dt(o.created_at)} (${name.get(o.account_id) || ''})`, `Покупець: ${o.customer || '—'}, ${intlPhone(o.phone)}`,
      o.recipient ? `Отримувач: ${o.recipient}${o.recipient_phone ? `, ${intlPhone(o.recipient_phone)}` : ''}` : '', `Доставка: ${o.delivery || '—'}${o.address ? `, ${o.address}` : ''}${o.ttn ? `, ТТН ${o.ttn}` : ''}`,
      o.pay_type ? `Оплата: ${o.pay_type}${o.paid ? ' (оплачено)' : o.pay_status ? ` (${o.pay_status})` : ''}` : '',
      ...o.items.map((it) => `• ${it.name}${it.id ? ` (код ${it.id})` : ''} × ${it.qty || 1} — ${uah((it.price || 0) * (it.qty || 1))}`), `Разом: ${uah(o.total)}`, o.comment ? `Коментар покупця: ${o.comment}` : '']
      .filter(Boolean).join('\n');
    async function showDetail(o) {
      state.sel = keyOf(o);
      $$('#mpList [data-ok]').forEach((x) => x.classList.toggle('on', x.dataset.ok === state.sel));
      const box = $('#mpDetail');
      box.hidden = false;
      $('#mpBack').hidden = false;
      $('#mpBack').onclick = closeDetail;
      const ph = intlPhone(o.phone);
      const nocall = o.calls && !o.calls.before.n && !o.calls.after.n;
      const calledBtn = tels && can('market.edit') ? `<button type="button" class="btn sm" id="mpDCalled">${o.called_at ? 'Зняти відмітку «Подзвонив»' : 'Відмітити: подзвонив'}</button>` : '';
      const items = o.items.map((it) => `<div class="mp3-good">${it.photo ? `<img class="mp3-thumb" src="${esc(it.photo)}" alt="" loading="lazy">` : '<span class="mp3-thumb"></span>'}<div class="mp3-c"><span>${esc(it.name)}${cp(it.name, 'Назва товару')}</span><span class="small muted">${it.id ? `код ${esc(it.id)}${cp(it.id, 'Код товару')}` : ''}${it.article ? ` · артикул ${esc(it.article)}` : ''}</span></div><b class="mp3-goodsum">${it.qty > 1 ? `${it.qty} × ` : ''}${uah(it.price || 0)}</b></div>`).join('') || '<div class="muted">—</div>';
      const wait = rz && String(o.status) === '1' && Number(o.status_group) !== 3 ? ` ${waitOf(o)}` : '';
      box.innerHTML = `<div class="mp-d-head mp3-dh">
          <div class="mp3-dh-row"><div style="flex:1;min-width:0"><b style="font-size:18px">№ ${esc(o.number)}</b>${cp(o.number, 'Номер замовлення')} <span class="badge info">${esc(o.status_name || o.status || '—')}</span>${wait}
            <div class="small muted">${esc(dt(o.created_at))} · ${esc(name.get(o.account_id) || '')}${o.changed_at ? ` · змінено ${esc(dt(o.changed_at))}` : ''}</div></div>
            <button type="button" class="btn sm" id="mpDPrev" aria-label="Попереднє замовлення (стрілка вгору)">↑</button><button type="button" class="btn sm" id="mpDNext" aria-label="Наступне замовлення (стрілка вниз)">↓</button>
            <button type="button" class="btn sm" id="mpDClose" aria-label="Закрити картку (Esc)">✕</button></div>
          <div class="mp3-dh-row">${rz && can('market.edit') && String(o.status) === '1' && Number(o.status_group) !== 3 ? '<button type="button" class="btn sm primary" id="mpDTake" title="Статус у Розетці зміниться на «Обробляється менеджером»">Взяти в обробку</button>' : ''}${ph ? `<a class="btn sm" href="tel:${esc(ph)}">${BINOTEL} Подзвонити</a>` : ''}<button type="button" class="btn sm" id="mpDCopyAll">Скопіювати все</button>${site && o.url ? `<a class="btn sm" href="${esc(o.url)}" target="_blank" rel="noopener">Відкрити на сайті ↗</a>` : ''}
            ${canCancel(o) ? '<button type="button" class="btn sm danger" id="mpDCancel" style="margin-left:auto">Скасувати…</button>' : ''}</div></div>
        <div class="mp-d-body">
          ${tels && o.calls ? `<div class="mp-box mp-wide-box${nocall && !o.called_at ? ' mp3-nocall' : ''}"><div class="mp-cap">${BINOTEL} Дзвінки Binotel</div>
            ${nocall ? `<div><b>Дзвінків із цим номером не було</b></div><div class="small muted">За 30 днів до замовлення й після, номер ${esc(ph)}</div>` : ''}
            <div id="mpDCalls" class="small muted"><span class="spinner"></span></div>
            ${o.called_at ? `<div class="small" style="margin-top:6px">✓ Подзвонив${o.called_by ? ` ${esc(o.called_by)}` : ''} · ${esc(fmtDateTime(o.called_at))}</div>` : ''}
            ${calledBtn ? `<div style="margin-top:8px">${calledBtn}</div>` : ''}</div>` : calledBtn ? `<div class="mp-wide-box">${calledBtn}</div>` : ''}
          <div class="mp-box"><div class="mp-cap">Покупець</div><b>${esc(o.customer || '—')}</b>${cp(o.customer, 'ПІБ')}
            ${ph ? `<div style="margin-top:2px">${telLink(ph)}${cp(ph, 'Телефон')}</div>` : ''}
            ${o.recipient ? `<div class="small" style="margin-top:4px"><span class="muted">Отримувач:</span> ${esc(o.recipient)}${cp(o.recipient, 'ПІБ отримувача')}${o.recipient_phone ? ` · ${telLink(intlPhone(o.recipient_phone))}${cp(intlPhone(o.recipient_phone), 'Телефон отримувача')}` : ''}</div>` : ''}</div>
          <div class="mp-box"><div class="mp-cap">Доставка</div><b>${esc(o.delivery || '—')}</b>${o.address ? `<div class="small">${esc(o.address)}${cp(o.address, 'Адресу')}</div>` : ''}${o.ttn ? `<div class="small">ТТН <b>${esc(o.ttn)}</b>${cp(o.ttn, 'ТТН')}</div>${rz ? `<div style="margin-top:6px"><a class="btn sm" target="_blank" rel="noopener" href="/api/mp/ttn/label?${new URLSearchParams({ account: o.account_id, id: o.id })}">🖨 ТТН / наліпка</a></div>` : ''}`
              : `${site ? '' : '<div class="small muted">ТТН ще не створено</div>'}${rz && can('market.edit') && Number(o.status_group) === 1 ? '<div style="margin-top:6px"><button type="button" class="btn sm primary" id="mpDTtn">Створити ТТН</button></div>' : ''}`}</div>
          ${tels ? `<div class="mp-box"><div class="mp-cap">${site ? 'Оплата: спосіб' : 'Оплата'}</div><b>${esc(o.pay_type || '—')}</b><div class="small ${o.paid ? '' : 'muted'}">${site ? esc(o.pay_status || 'на сайті не позначено оплаченим') : o.paid ? '<b style="color:var(--ok)">✓ Оплачено</b>' : esc(o.pay_status || (o.pay_type ? 'не оплачено' : 'ще не отримано з Розетки'))}</div><div style="margin-top:4px"><b>${uah(o.total)}</b>${cp(String(o.total), 'Сума')}</div></div>` : ''}
          ${site ? `<div class="mp-box mp-wide-box"><div class="mp-cap">Оплата в банку (Opendatabot)</div><div id="mpDBank" class="small">${bankChip(o) || '<span class="muted">Оплата при отриманні — платежу від покупця в банку не чекаємо</span>'} <span class="spinner"></span></div></div>` : ''}
          ${tels ? `<div class="mp-box mp3-crm${site ? ' mp-wide-box' : ''}" id="mpDCrm"><div class="mp-cap">LP-CRM</div>${crmBox(o)}</div>` : ''}
          ${o.dups?.length || o.dup_of ? `<div class="mp-box mp-wide-box"><div class="mp-cap">Інші замовлення цього покупця</div>
            ${o.dup_of ? `<div class="small" style="margin-bottom:6px">Розетка позначила це замовлення дублем №${esc(o.dup_of)}${cp(o.dup_of, 'Номер')}</div>` : ''}
            ${(o.dups || []).map((x) => { const other = x.account_id !== o.account_id; return `<div class="mp-dup${other ? ' other' : ''}">
              <span><button type="button" class="mp-link" data-dgo="${esc(`${x.account_id}:${x.id}`)}" data-dnum="${esc(x.number)}" title="Перейти до замовлення${other ? ' в іншому магазині' : ''}"><b>№${esc(x.number)}</b></button>${cp(x.number, 'Номер замовлення')}
                <span class="small muted">${esc(dt(x.created_at))}</span> ${other ? `<span class="mp-tag warn">інший магазин: «${esc(name.get(x.account_id) || x.account_id)}»</span>` : `<span class="small muted">«${esc(name.get(x.account_id) || '')}»</span>`}</span>
              <span class="badge">${esc(x.status_name || x.status)}</span><b>${uah(x.total)}</b>${payTag(x) || '<span class="mp-tag">оплата —</span>'}
              <span class="btn-row" style="margin-left:auto"><button type="button" class="btn sm" data-dgo="${esc(`${x.account_id}:${x.id}`)}" data-dnum="${esc(x.number)}">${other ? 'Перейти в магазин' : 'Відкрити'}</button>${cancelIn(x, o) ? `<button type="button" class="btn sm danger" data-dcancel="${esc(`${x.account_id}:${x.id}`)}" data-dnum="${esc(x.number)}">Скасувати…</button>` : ''}</span></div>`; }).join('')}
            ${(o.dups || []).some((x) => x.account_id !== o.account_id) ? '<div class="small muted" style="margin-top:6px">Замовлення іншого магазину звідси змінювати не можна — відкрийте його в тому магазині.</div>' : ''}
            ${(o.dups || []).filter((x) => cancelIn(x, o) && !x.paid).length > 1 ? `<div style="margin-top:8px"><button type="button" class="btn sm danger" id="mpDCancelUnpaid">Скасувати неоплачені в цьому магазині (${(o.dups || []).filter((x) => cancelIn(x, o) && !x.paid).length})…</button></div>` : ''}</div>` : ''}
          <div class="mp-box mp-wide-box"><div class="mp-cap">Товари</div>${items}<div class="mp-goods" style="border-top:1px solid var(--line);padding-top:6px;margin-top:6px"><span>Разом</span><b>${uah(o.total)}${cp(String(o.total), 'Сума')}</b></div></div>
          ${o.comment ? `<div class="mp-box"><div class="mp-cap">Коментар покупця</div>${esc(o.comment)}${cp(o.comment, 'Коментар')}</div>` : ''}
          ${rz && (o.ok || o.review_n > 0) ? `<div class="mp-box mp-wide-box"><div class="mp-cap">Відгук</div><div class="small">${rvCell(o)}</div></div>` : ''}
          <div class="mp-wide-box small muted mp3-keys"><span><span class="kbd">Esc</span> закрити</span><span><span class="kbd">↑</span> <span class="kbd">↓</span> сусіднє замовлення</span></div>
        </div>`;
      $('#mpDClose').onclick = closeDetail;
      $('#mpDPrev').onclick = () => { const x = neighbour(-1); if (x) showDetail(x); };
      $('#mpDNext').onclick = () => { const x = neighbour(1); if (x) showDetail(x); };
      $('#mpDCopyAll').onclick = async () => { if (await copyText(allText(o))) toast('Замовлення скопійовано'); };
      if ($('#mpDTtn')) $('#mpDTtn').onclick = () => createTtn(o, { done: (r) => { o.ttn = r.ttn; load(); showDetail(o); } });
      if ($('#mpDCalled')) $('#mpDCalled').onclick = async () => {
        try { Object.assign(o, await api('POST', '/api/mp/called', { mp, account: o.account_id, id: o.id, undo: Boolean(o.called_at) })); toast(o.called_at ? 'Відмічено: подзвонив' : 'Відмітку знято'); showDetail(o); load(); }
        catch (er) { toast(er.message, true); }
      };
      if ($('#mpDTake')) $('#mpDTake').onclick = () => moveToWork([keyOf(o)]);
      bindCrmBox(o);
      if ($('#mpDCancel')) $('#mpDCancel').onclick = () => cancelModal([{ key: keyOf(o), number: o.number }], o.dups?.length || o.dup_of ? 31 : 40, o.account_id);
      $$('[data-dcancel]', box).forEach((b) => (b.onclick = () => cancelModal([{ key: b.dataset.dcancel, number: b.dataset.dnum }], 31, o.account_id)));
      $$('[data-dgo]', box).forEach((b) => (b.onclick = () => goToOrder(b.dataset.dgo, b.dataset.dnum)));
      if ($('#mpDCancelUnpaid')) $('#mpDCancelUnpaid').onclick = () => cancelModal(o.dups.filter((x) => cancelIn(x, o) && !x.paid).map((x) => ({ key: `${x.account_id}:${x.id}`, number: x.number })), 31, o.account_id);
      $$('[data-copy]', box).forEach((b) => (b.onclick = async () => { if (await copyText(b.dataset.copy)) toast(`${b.dataset.what} скопійовано`); }));
      $$('[data-rvask]', box).forEach((b) => (b.onclick = () => askModal(byKey.get(b.dataset.rvask))));
      if (site) loadBank(o);
      if ($('#mpDCalls')) {
        const key = state.sel;
        try {
          const r = await api('GET', `/api/tel/calls?${new URLSearchParams({ phones: [o.phone, o.recipient_phone].filter(Boolean).join(',') })}`);
          if (state.sel !== key || !$('#mpDCalls')) return;
          $('#mpDCalls').classList.remove('muted');
          $('#mpDCalls').innerHTML = r.calls.length ? r.calls.slice(-8).map((x) => `<div class="mp-call${x.at > o.created_at ? '' : ' pre'}">${esc(callLine(x))}${x.at <= o.created_at ? ' <span class="muted">· до замовлення</span>' : ''}</div>`).join('')
            : '';
        } catch (er) { if ($('#mpDCalls')) $('#mpDCalls').textContent = er.message; }
      }
    }

    // ---------- сайт iHunt: платежі замовлення (знайдені й схожі) ----------
    async function loadBank(o) {
      const key = state.sel;
      const show = (r) => {
        const box = $('#mpDBank');
        if (state.sel !== key || !box) return;
        const edit = can('market.edit') && can('docs.edit') && !r.limited;
        const line = (t, btns) => `<div class="mp-dup"><span><b>${uah(t.amount)}</b> · ${esc(dt(t.date).replace('T', ' '))}${t.payer_name ? ` · ${esc(t.payer_name)}` : ''}${t.account ? ` <span class="muted">на ${esc(t.account)}</span>` : ''}${t.purpose ? `<div class="muted">${esc(t.purpose)}</div>` : ''}</span>${edit ? `<span class="btn-row" style="margin-left:auto">${btns}</span>` : ''}</div>`;
        const yes = (t) => `<button type="button" class="btn sm primary" data-bankyes="${esc(t.id)}">Це оплата замовлення</button>`;
        const no = (t) => `<button type="button" class="btn sm" data-bankno="${esc(t.id)}">Не той платіж</button>`;
        const head = r.state === 'ok' ? `<b style="color:var(--ok)">✓ Оплата надійшла: ${uah(o.bank_sum)}</b>${r.by ? ` <span class="muted">підтвердив ${esc(r.by)}</span>` : ''}`
          : r.state === 'sum' ? `<b>⚠ Прийшло ${uah(o.bank_sum)} замість ${uah(o.total)}</b> — у призначенні є номер замовлення. Перевірте суму.`
            : r.state === 'maybe' ? '<b>⚠ Схожий платіж</b>: та сама сума й прізвище, але без номера замовлення.'
              : r.connected === false ? '<span class="muted">Opendatabot не підключено — платежів не видно.</span>'
                : o.pay_kind === 'cod' ? '<span class="muted">Оплата при отриманні — платежу від покупця в банку не чекаємо.</span>'
                  : `<span class="muted">Платежу з номером ${esc(o.number)} серед надходжень немає.${o.pay_kind === 'online' ? ' Платіжний сервіс може перераховувати кілька оплат однією сумою — тоді звіряйте в його кабінеті.' : ''}</span>`;
        box.innerHTML = `${head}${r.tx.map((t) => line(t, `${r.state === 'ok' ? '' : yes(t)}${no(t)}`)).join('')}
          ${r.similar.length ? `<div class="muted" style="margin-top:8px">Платежі на таку саму суму від дня замовлення:</div>${r.similar.map((t) => line(t, yes(t))).join('')}` : ''}`;
        const put = async (tx, extra) => {
          try {
            const x = await api('PUT', '/api/mp/site/pay', { account: o.account_id, id: o.id, tx, ...extra });
            Object.assign(o, x.row);
            toast(extra.no ? 'Платіж відв\'язано' : 'Оплату підтверджено');
            show(x);
            load();
          } catch (er) { toast(er.message, true); }
        };
        $$('[data-bankyes]', box).forEach((b) => (b.onclick = () => put(b.dataset.bankyes, {})));
        $$('[data-bankno]', box).forEach((b) => (b.onclick = () => put(b.dataset.bankno, { no: true })));
      };
      try { show(await api('GET', `/api/mp/site/pay?${new URLSearchParams({ account: o.account_id, id: o.id })}`)); }
      catch (er) { if (state.sel === key && $('#mpDBank')) $('#mpDBank').textContent = er.message; }
    }

    // ---------- нагадування про відгук ----------
    function bindAsk() {
      $$('[data-rvask]').forEach((b) => (b.onclick = () => askModal(byKey.get(b.dataset.rvask))));
    }
    const fillTpl = (o) => String(rvSet?.tpl || '')
      .replaceAll("{ім'я}", firstName(o.customer)).replaceAll('{імʼя}', firstName(o.customer))
      .replaceAll('{товар}', String((revInfo(o).items.find((_, i) => !revInfo(o).done[i]) || o.items[0])?.name || 'товар').slice(0, 90)).replaceAll('{замовлення}', o.number).replaceAll('{магазин}', name.get(o.account_id) || '')
      .replace(/ ,/g, ',').replace(/\s{2,}/g, ' ');
    function askModal(o) {
      if (!o) return;
      const ri = revInfo(o);
      // замовник і (якщо інша людина) отримувач — кожному свої кнопки
      const people = [{ role: 'Замовник', name: o.customer, phone: o.phone }, ...(o.recipient ? [{ role: 'Отримувач', name: o.recipient, phone: o.recipient_phone }] : [])];
      const personHtml = (p, i) => {
        const ph = intlPhone(p.phone);
        const d = ph.replace(/\D/g, '');
        return `<div style="margin:6px 0"><span class="small muted">${p.role}:</span> <b>${esc(p.name || '—')}</b>${ph ? ` · ${esc(ph)}` : ''}
          <div class="btn-row" style="flex-wrap:wrap;margin-top:4px">${ph ? `<a class="btn sm" data-via="viber" data-p="${i}" href="viber://chat?number=%2B${d}">Viber</a>
          <a class="btn sm" data-via="telegram" data-p="${i}" href="https://t.me/+${d}" target="_blank" rel="noopener">Telegram</a>
          <a class="btn sm" data-via="phone" data-p="${i}" href="tel:${esc(ph)}">Подзвонити</a>` : '<span class="small muted">телефону немає</span>'}</div></div>`;
      };
      const md = modal(`Нагадати про відгук · №${o.number}`, `
        <div class="small" style="margin-bottom:8px">
          <div class="muted">${esc(o.status_name || '')} · ${esc(dt(o.changed_at))}</div>
          <div style="margin:4px 0">${ri.items.map((it, i) => `${ri.done[i] ? '✅' : '▫️'} ${esc(it.name)}`).join('<br>') || '—'}</div>
          ${ri.items.length > 1 ? '<div class="muted">✅ — на цей товар відгук уже є; відгук можна залишити на кожен товар.</div>' : ''}
          ${o.recipient ? '<div class="muted">👥 Замовник і отримувач — різні люди: відгук може залишити кожен.</div>' : ''}
          ${people.map(personHtml).join('')}</div>
        <label class="f"><span>Повідомлення (можна змінити)</span><textarea id="rvText" rows="6" style="width:100%">${esc(fillTpl(o))}</textarea></label>
        <div class="small muted" style="margin:4px 0 10px">Viber і Telegram відкриють чат — текст уже буде скопійовано (з ім'ям того, кому пишете), лишиться вставити. У чат Розетки (його бачить замовник) — без посилань і телефонів.</div>
        <div class="btn-row" style="flex-wrap:wrap">
          <button class="btn" data-via="copy">Скопіювати текст</button>
          <button class="btn" id="rvChat">Надіслати в чат Розетки</button>
        </div><div id="rvWho" style="margin-top:6px"></div>`,
      { footer: `${o.asked_at ? '<button class="btn" id="rvUndo">Зняти позначку</button>' : ''}<button class="btn" id="rvManual">Нагадав іншим способом</button><button class="btn primary" data-close>Готово</button>` });
      rzWho(o.account_id).then((h) => { if ($('#rvWho', md.el)) { $('#rvWho', md.el).innerHTML = h; wireRzWho(md.el); } });
      const text = () => $('#rvText', md.el).value.trim();
      const mark = async (via) => {
        try { Object.assign(o, await api('POST', '/api/mp/review/ask', { account: o.account_id, id: o.id, via })); toast(`Позначено: нагадав (${VIA[via]})`); load(); }
        catch (er) { toast(er.message, true); }
      };
      // текст для отримувача — з його ім'ям замість імені замовника
      const textFor = (i) => {
        const t = text();
        const was = firstName(o.customer);
        const now = firstName(people[Number(i) || 0]?.name);
        return was && now && was !== now ? t.split(was).join(now) : t;
      };
      $$('[data-via]', md.el).forEach((b) => (b.onclick = async () => {
        if (b.dataset.via !== 'phone') await copyText(textFor(b.dataset.p));
        mark(b.dataset.via); // посилання відкривається саме (href)
      }));
      $('#rvManual', md.el).onclick = async () => { await mark('manual'); md.close(); };
      if ($('#rvUndo', md.el)) $('#rvUndo', md.el).onclick = async () => {
        try { await api('POST', '/api/mp/review/ask', { account: o.account_id, id: o.id, undo: true }); md.close(); load(); } catch (er) { toast(er.message, true); }
      };
      $('#rvChat', md.el).onclick = async (e) => {
        const b = e.currentTarget;
        b.disabled = true; b.innerHTML = '<span class="spinner"></span> Надсилаю…';
        try { await api('POST', '/api/mp/review/chat', { account: o.account_id, id: o.id, text: text() }); toast('Надіслано в чат Розетки'); md.close(); load(); }
        catch (er) { toast(er.message, true); b.disabled = false; b.textContent = 'Надіслати в чат Розетки'; }
      };
    }
    if ($('#mpRvSet')) $('#mpRvSet').onclick = () => {
      const md = modal('Нагадування про відгук', `<form id="rvSetF" class="form-stack">
        <label class="f"><span>Пропонувати нагадати через (днів після отримання)</span><input name="days" type="number" min="0" max="60" value="${esc(rvSet.days)}" required></label>
        <label class="f"><span>Текст повідомлення. Підставляються: {ім'я}, {товар}, {замовлення}, {магазин}</span><textarea name="tpl" rows="6" required>${esc(rvSet.tpl)}</textarea></label>
        <div class="small muted">Для чату Розетки — без посилань, телефонів і реклами. Просимо саме чесний відгук: за накручені відгуки Розетка накладає санкції.</div></form>`,
      { footer: '<button class="btn" data-close>Скасувати</button><button class="btn primary" id="rvSetSave">Зберегти</button>' });
      $('#rvSetSave', md.el).onclick = async () => {
        const f = $('#rvSetF', md.el);
        try { Object.assign(rvSet, await api('PUT', '/api/mp/review/settings', { days: Number(f.days.value), tpl: f.tpl.value })); md.close(); toast('Збережено'); load(); }
        catch (er) { toast(er.message, true); }
      };
    };
    let t = 0;
    $('#mpQ').oninput = (e) => { clearTimeout(t); t = setTimeout(() => { state.q = e.target.value.trim(); load(); }, 300); };
    if ($('#mpRvSel')) $('#mpRvSel').onchange = (e) => { state.rv = e.target.value; load(); };
    $('#mpFrom').onchange = (e) => { state.from = e.target.value; load(); };
    $('#mpTo').onchange = (e) => { state.to = e.target.value; load(); };
    $$('[data-per]').forEach((b) => (b.onclick = () => {
      state.to = '';
      state.from = b.dataset.per ? addDays(todayKyiv(), -Number(b.dataset.per)) : '';
      $('#mpFrom').value = state.from; $('#mpTo').value = '';
      load();
    }));
    if ($('#mpSync')) $('#mpSync').onclick = async (e) => {
      const b = e.currentTarget;
      b.disabled = true; b.innerHTML = '<span class="spinner"></span> Оновлюю…';
      try { const r = await api('POST', '/api/mp/sync', { mp, account: acc.id }); toast(`Оновлено: ${r.saved} замовлень${r.more ? ' — решту довантажить автоматично' : ''}`); viewMarket(mp, acc.id); }
      catch (er) { toast(er.message, true); b.disabled = false; b.textContent = 'Оновити зараз'; }
    };
    if ($('#mpRename')) $('#mpRename').onclick = () => {
      const md = modal(`Перейменувати «${acc.name}»`, `<form id="mpRn" class="form-stack"><label class="f"><span>Назва магазину (так само зміниться в налаштуваннях доставки)</span><input name="name" value="${esc(acc.name)}" required autocomplete="off"></label></form>`,
        { footer: '<button class="btn" data-close>Скасувати</button><button class="btn primary" id="mpRnSave">Зберегти</button>' });
      $('#mpRnSave', md.el).onclick = async () => {
        try { await api('PUT', `/api/mp/shops/${mp}/${acc.id}`, { name: $('#mpRn', md.el).name.value }); md.close(); toast('Перейменовано'); viewMarket(mp, acc.id); }
        catch (er) { toast(er.message, true); }
      };
    };
    $$('[data-contact]').forEach((b) => (b.onclick = () => { state.contact = b.dataset.contact; load(); }));
    $$('[data-bank]').forEach((b) => (b.onclick = () => { state.bank = b.dataset.bank; $$('[data-bank]').forEach((x) => x.classList.toggle('on', x === b)); load(); }));
    $$('[data-crmf]').forEach((b) => (b.onclick = () => { state.crm = b.dataset.crmf; $$('[data-crmf]').forEach((x) => x.classList.toggle('on', x === b)); load(); }));
    // Знайти в LP-CRM замовлення, внесені туди не через сервіс: за обраний період (як фільтр списку), порціями по 150.
    if ($('#mpCrmFind')) $('#mpCrmFind').onclick = () => {
      const today = todayKyiv();
      const md = modal('Знайти в LP-CRM', `<form id="crmFindF" class="form-stack">
        <div class="small muted">Замовлення ${site ? 'сайту' : 'Розетки'}${acc ? ` магазину «${esc(acc.name)}»` : ''}, які ще не прив'язані до LP-CRM (менеджер вніс їх у LP-CRM вручну, не через сервіс).
          ${site ? 'Якщо збігаються телефон і сума (або в коментарі LP-CRM є номер замовлення сайту) — прив\'язуються одразу, схожі лише за телефоном — показуємо пропозиції.' : 'За ТТН прив\'язуються одразу, за телефоном — показуємо пропозиції.'} У LP-CRM нічого не змінюється.<br>
          Статуси LP-CRM: Новый, Ведеться переписка, Обработано менеджером, Принят, Отправлен, Ожидает выкупа, Завершено, Відмова на пошті, Повернуто на склад. За телефоном — замовлення LP-CRM за останні 60 днів. Перший пошук може тривати кілька хвилин, наступні — швидше.</div>
        <div class="mp3-seg" role="group" aria-label="Період пошуку" style="align-self:flex-start">${PERIODS.map(([k, t]) => `<button type="button" data-fper="${k}">${t}</button>`).join('')}</div>
        <div class="btn-row" style="flex-wrap:wrap">
          <label class="f"><span>З</span><input type="date" name="from" max="${today}" value="${esc(state.from)}"></label>
          <label class="f"><span>По</span><input type="date" name="to" max="${today}" value="${esc(state.to)}"></label>
        </div>
        <div id="crmFindOut" class="small"></div>
      </form>`, { footer: '<button class="btn" data-close>Закрити</button><button class="btn primary" id="crmFindGo">Шукати</button>' });
      const f = $('#crmFindF', md.el);
      const mark = () => $$('[data-fper]', md.el).forEach((x) => x.classList.toggle('on', (x.dataset.fper ? addDays(today, -Number(x.dataset.fper)) : '') === f.from.value && !f.to.value));
      $$('[data-fper]', md.el).forEach((x) => (x.onclick = () => { f.from.value = x.dataset.fper ? addDays(today, -Number(x.dataset.fper)) : ''; f.to.value = ''; mark(); }));
      f.from.onchange = mark; f.to.onchange = mark;
      mark();
      $('#crmFindGo', md.el).onclick = async (e) => {
        const b = e.currentTarget;
        const out = $('#crmFindOut', md.el);
        const sum = { checked: 0, linked: [], suggest: [], notFound: 0 };
        b.disabled = true;
        try {
          out.innerHTML = '<span class="spinner"></span> Читаю замовлення з LP-CRM…';
          const warn = await crmRefresh((t) => { out.innerHTML = `<span class="spinner"></span> ${esc(t)}`; }, () => document.body.contains(out));
          if (!document.body.contains(out)) return;
          let before = '';
          do {
            out.innerHTML = `<span class="spinner"></span> Шукаю… перевірено ${sum.checked}`;
            const r = await api('POST', '/api/mp/crm/find', { mp, period: true, from: f.from.value, to: f.to.value, before, ...(acc ? { account: acc.id } : {}) });
            sum.checked += r.checked; sum.linked.push(...r.linked); sum.suggest.push(...r.suggest); sum.notFound += r.notFound;
            before = r.next;
          } while (before && document.body.contains(out));
          out.innerHTML = `Перевірено замовлень без LP-CRM: ${sum.checked}.<br>${site ? 'Точний збіг, прив\'язано' : 'За ТТН прив\'язано'} одразу: <b>${sum.linked.length}</b>${sum.linked.length ? ` (${sum.linked.slice(0, 50).map((x) => `№${esc(x.number)} → ${esc(x.crm_id)}`).join(', ')}${sum.linked.length > 50 ? '…' : ''})` : ''}.<br>
            Схожі за телефоном (прив'язати вручну в картці): <b>${sum.suggest.length}</b>${sum.suggest.length ? `<div style="margin-top:6px;max-height:220px;overflow:auto">${sum.suggest.map((x) => `№${esc(x.number)}${x.customer ? ` · ${esc(x.customer)}` : ''} — LP-CRM ${x.crm.map((y) => `№${esc(y.id)}${crmWhen(y) || y.total ? ` (${[esc(crmWhen(y)), y.total ? uah(y.total) : ''].filter(Boolean).join(', ')})` : ''}`).join(', ')}`).join('<br>')}</div>` : ''}
            Не знайдено в LP-CRM: <b>${sum.notFound}</b>${sum.notFound ? ' — їх видно у фільтрі «Не в LP-CRM».' : ''}${warn.length ? `<br><span class="muted">LP-CRM віддала не все: ${esc([...new Set(warn)].join('; '))}. Спробуйте ще раз за 10 хвилин.</span>` : ''}`;
          if (sum.linked.length) load();
        } catch (er) { out.innerHTML = ''; toast(er.message, true); }
        b.disabled = false;
      };
    };
    // Період історії: типово 4 роки до сьогодні; можна давніший (старий кабінет) або інший відрізок.
    $$('[data-hstart]').forEach((b) => (b.onclick = () => {
      const s = shops.find((x) => x.id === Number(b.dataset.hstart));
      const h = s?.history || {};
      const today = todayKyiv();
      const md = modal(`Історія «${s?.name || ''}»`, `<form id="hsF" class="form-stack">
        <div class="btn-row" style="flex-wrap:wrap">
          <label class="f"><span>З</span><input type="date" name="from" min="2010-01-01" max="${today}" value="${addDays(today, -4 * 365)}" required></label>
          <label class="f"><span>По</span><input type="date" name="to" min="2010-01-01" max="${today}" value="${today}" required></label>
        </div>
        <div class="btn-row" style="flex-wrap:wrap"><span class="small muted">Швидко:</span>
          ${[[1, 'рік'], [2, '2 роки'], [4, '4 роки'], [8, '8 років']].map(([y, t]) => `<button type="button" class="btn sm" data-hy="${y}">${t}</button>`).join('')}
          <button type="button" class="btn sm" data-hy="all">з 2010 року</button></div>
        <div class="small muted">Завантажене раніше лишається в базі. За добу — до 15 000 замовлень (щоб не перевищити ліміт бази для решти сайту), більші періоди довантажаться наступними днями.
          ${h.started && !h.done ? '<br><b>Поточне завантаження зупиниться</b> — почнеться новий період.' : ''}</div></form>`,
      { footer: '<button class="btn" data-close>Скасувати</button><button class="btn primary" id="hsGo">Завантажити</button>' });
      const f = $('#hsF', md.el);
      $$('[data-hy]', md.el).forEach((x) => (x.onclick = () => { f.from.value = x.dataset.hy === 'all' ? '2010-01-01' : addDays(today, -Number(x.dataset.hy) * 365); f.to.value = today; }));
      $('#hsGo', md.el).onclick = async (e) => {
        const go = e.currentTarget;
        go.disabled = true;
        try {
          await api('POST', '/api/mp/history/start', { mp, account: s.id, from: f.from.value, to: f.to.value });
          md.close(); toast('Історію почато — вантажиться у фоні'); viewMarket(mp, account);
        } catch (er) { toast(er.message, true); go.disabled = false; }
      };
    }));
    $$('[data-hfast]').forEach((b) => (b.onclick = async () => {
      const my = ++pump;
      const id = Number(b.dataset.hfast);
      b.disabled = true;
      for (;;) {
        if (my !== pump || !document.contains(b)) return; // пішли зі сторінки або перемальовано
        let h;
        try { h = await api('POST', '/api/mp/history/step', { mp, account: id }); } catch (er) { toast(er.message, true); b.disabled = false; return; }
        b.textContent = `Вантажу… ${h.pct}% · до ${dDay(h.to)} · ${h.saved} замовлень`;
        if (h.done) { toast('Історію завантажено'); viewMarket(mp, account); return; }
        if (h.paused) { toast('Денну норму завантажено — історія продовжиться завтра'); viewMarket(mp, account); return; }
        if (h.error) { toast(h.error, true); b.disabled = false; return; }
      }
    }));
    await load();
  }
  return { viewMarket };
}
