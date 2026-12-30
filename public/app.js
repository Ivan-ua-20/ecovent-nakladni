// Оболонка інтерфейсу: вхід, меню розділів, роутер. Сторінки — у pages/, спільні функції — у core/ui.js.
import { tableLabels } from './core/tablelabels.js';
import { esc } from './invoice.js';
import { iconize } from './core/icons.js';
import { createAnalyticsUI } from './an.js';
import { createPayUI } from './pay.js';
import { createPayStatsUI } from './anpay.js';
import { $, $$, main, api, setPending, setUnauthorized, toast, modal, fmtDateTime, confirmDanger, tabBadges, setTabBadge } from './core/ui.js';
import { createNakladnaPages } from './pages/nakladna.js';
import { createHistoryPages } from './pages/history.js';
import { createRefsPages } from './pages/refs.js';
import { createSettingsPages } from './pages/settings.js';
import { createNpPages } from './pages/np.js';
import { createCronPages } from './pages/cron.js';
import { createMarketPages } from './pages/market.js';
import { createMpSettingsPage } from './pages/mpcrm.js';
import { createMpAdsPage } from './pages/mpads.js';
import { createMpInboxPage } from './pages/mpinbox.js';
import { createMpReviews } from './pages/mpreviews.js';
import { createMpEpcAdsPage } from './pages/mpepcads.js';
import { createAnAiPages } from './pages/anai.js';
import { createRahunkyPages } from './pages/rahunky.js';
import { createUsersPages } from './pages/users.js';
import { createErrorsPages } from './pages/errors.js';
import { createB2bPages } from './pages/b2b.js';
import { createPartnerPages } from './pages/partner.js';
import { createHomePages } from './pages/home.js';
import { createB2bStats } from './pages/b2b-stats.js';
import { createPriceLogPages } from './pages/b2b-pricelog.js';
import { createClaimPages } from './pages/b2b-claims.js';
import { createB2bNewsPages } from './pages/b2b-news.js';
import { renderPublicNews } from './pages/news-public.js';
import { viewMarginRules } from './pages/b2b-margins.js';
import { createRetailPages } from './pages/retail.js';
import { createRzCommentsPage } from './pages/rzcomments.js';
import { createNpTtnPages } from './pages/npttn.js';
import { createEprPages } from './pages/epr.js';
import { createRetailAnalyticsPages } from './pages/retail-an.js';
import { createReturnsPages } from './pages/returns.js';
import { createEdoPages } from './pages/edo.js';
import { createChecksPages } from './pages/checks.js';

// ---------- стан ----------
let boot = { fops: [], templates: [], offices: [], channels: [], invFops: [], settings: {}, user: null };
const can = (perm) => Boolean(boot.user?.perms?.includes(perm));

// Розділи (вкладки зверху) і підвкладки кожного розділу.
const SECTIONS = [
  // Черга «Потребує дій» — перша сторінка для команди (партнер її не бачить).
  { id: 'home', label: 'Головна', perm: 'docs.view', home: 'home', tabs: [{ id: 'home', label: 'Потребує дій' }] },
  { id: 'nakladni', label: 'Накладні ФОП', perm: 'docs.view', home: 'invoice', tabs: [
    { id: 'invoice', label: 'Формування' },
    { id: 'history', label: 'Історія' },
  ] },
  { id: 'rahunky', label: 'Рахунки Word', perm: 'docs.view', home: 'rahunky', tabs: [
    { id: 'rahunky', label: 'Формування', perm: 'docs.edit' },
    { id: 'rlist', label: 'Сформовані рахунки' },
    { id: 'paylinks', label: 'Посилання на оплату', perm: 'docs.edit' },
    { id: 'payments', label: 'Платежі', perm: 'docs.edit' },
  ] },
  { id: 'an', label: 'Аналітика', perm: 'an.view', home: 'an', tabs: [
    { id: 'an', label: 'Дашборд' },
    { id: 'anai', label: 'Питання до ШІ' },
    { id: 'anpay', label: 'Оплати', perm: 'analytics' },
    { id: 'ansettings', label: 'Налаштування аналітики', perm: 'analytics' },
  ] },
  // edit — право на зміни; без нього розділ відкривається в режимі перегляду (див. route).
  { id: 'b2b', label: 'B2B партнери', perm: 'b2b.view', edit: 'b2b.admin', home: 'b2borders', tabs: [
    { id: 'b2borders', label: 'Закупівлі' },
    { id: 'b2bclients', label: 'Замовлення клієнтів' },
    { id: 'b2bclaims', label: 'Обміни' },
    { id: 'b2bpartners', label: 'Партнери' },
    { id: 'b2bcatalog', label: 'Каталог і ціни' },
    { id: 'b2bmargins', label: 'Акції й маржа', perm: 'b2b.admin' },
    { id: 'b2bnews', label: 'Новини' },
    { id: 'b2bprices', label: 'Журнал цін' },
    { id: 'b2bstats', label: 'Аналітика' },
    { id: 'b2bstatement', label: 'Акти звірки' },
    { id: 'b2btrash', label: 'Кошик' },
  ] },
  // Кабінет партнера — єдиний розділ, який бачить партнер.
  { id: 'partner', label: 'Кабінет партнера', perm: 'b2b.partner', home: 'phome', tabs: [
    { id: 'phome', label: 'Головна' },
    { id: 'pnews', label: 'Новини' },
    { id: 'pcatalog', label: 'Каталог' },
    { id: 'pprices', label: 'Зміни цін' },
    { id: 'porders', label: 'Закупівлі' },
    { id: 'pstatement', label: 'Акти звірки' },
    { id: 'pclients', label: 'Замовлення клієнтів' },
    { id: 'pclaims', label: 'Обміни' },
    { id: 'pentities', label: 'Мої юрособи' },
    { id: 'pcouriers', label: 'Кур’єри' },
    { id: 'pstats', label: 'Аналітика' },
    { id: 'psettings', label: 'Налаштування' },
    { id: 'ptrash', label: 'Кошик' },
    { id: 'phelp', label: 'Інструкція' },
  ] },
  { id: 'market', label: 'Маркетплейси', perm: 'market.view', home: 'mprz', tabs: [
    { id: 'mprz', label: 'Розетка' },
    { id: 'mpprom', label: 'Prom' },
    { id: 'mpepc', label: 'Епіцентр' },
    { id: 'mpsite', label: 'Сайт iHunt' },
    { id: 'mpinbox', label: 'Покупці' },
    { id: 'mpreviews', label: 'Відгуки' },
    { id: 'mpads', label: 'Реклама' },
    { id: 'mpepcads', label: 'Реклама Епіцентру' },
    { id: 'mpset', label: 'Налаштування' },
  ] },
  { id: 'retail', label: 'Рітейл', perm: 'retail.view', home: 'rzorders', tabs: [
    { id: 'rzorders', label: 'Розетка' },
    { id: 'rzcomments', label: 'Відгуки й питання' },
    { id: 'eprorders', label: 'Епіцентр' },
    { id: 'rzctl', label: 'Контроль LP-CRM' },
    { id: 'rzan', label: 'Аналітика' },
    { id: 'rzproducts', label: 'Розетка: товари й ціни', perm: 'refs.edit' },
    { id: 'rzpricelog', label: 'Журнал змін цін', perm: 'refs.edit' },
    { id: 'eprset', label: 'Епіцентр: налаштування', perm: 'api' },
  ] },
  // Створення ТТН Нової пошти менеджерами (право «Нова пошта — створювати ТТН» у «Користувачах»).
  { id: 'npttn', label: 'Нова пошта', perm: 'np.ttn.create', home: 'npttn', tabs: [
    { id: 'npttn', label: 'Нова ТТН' },
    { id: 'npttns', label: 'Створені ТТН' },
  ] },
  { id: 'returns', label: 'Повернення', perm: 'returns.view', home: 'returns', tabs: [{ id: 'returns', label: 'Повернення' }] },
  // Звірка оплат, наложки й чеків відправлених замовлень LP-CRM (власник і адміністратори).
  { id: 'checks', label: 'Перевірка', perm: 'users', home: 'checks', tabs: [
    { id: 'checks', label: 'Замовлення' }, { id: 'chkreceipts', label: 'Чеки за день' }, { id: 'chkpay', label: 'Налаштування' },
  ] },
  // Документи й підпис КЕП — поки пробний, лише власник.
  { id: 'edo', label: 'Документообіг', perm: 'edo', home: 'edo', tabs: [{ id: 'edo', label: 'Документи' }, { id: 'edocheck', label: 'Перевірити підпис' }] },
  // Усі налаштування — в одному розділі: щоденна робота — в інших, рідкісні налаштування — тут.
  { id: 'settings', label: 'Налаштування', perm: 'refs.edit', home: 'settings', tabs: [
    { id: 'settings', label: 'Загальні налаштування' },
    { id: 'fops', label: 'ФОПи накладних' },
    { id: 'offices', label: 'Відділи, поле 1 → ФОП' },
    { id: 'templates', label: 'Шаблони' },
    { id: 'nsettings', label: 'Налаштування накладних' },
    { id: 'invfops', label: 'ФОПи рахунків' },
    { id: 'rsettings', label: 'Налаштування рахунків' },
    { id: 'np', label: 'Доставка: НП, Розетка, Prom, Епіцентр, сайт', perm: 'api' },
    { id: 'rzsettings', label: 'Налаштування Розетки', perm: 'api' },
    { id: 'users', label: 'Користувачі', perm: 'people' },
    { id: 'errors', label: 'Журнал помилок', perm: 'users' },
    { id: 'cron', label: 'Фонові задачі', perm: 'users' },
  ] },
];
const visibleTabs = (sec) => sec.tabs.filter((t) => !t.perm || can(t.perm));
// Вкладки, що світяться червоним, коли лічильник не нуль.
const ALERT_TABS = ['rzctl', 'mpinbox', 'rzcomments'];
const sectionOf = (routeId) => SECTIONS.find((sec) => sec.tabs.some((t) => t.id === routeId)) || SECTIONS[0];
// Перша доступна вкладка (партнер — «Каталог», решта — «Формування»).
const homeRoute = () => {
  const sec = SECTIONS.find((s) => (!s.perm || can(s.perm)) && visibleTabs(s).length);
  if (!sec) return 'invoice';
  return visibleTabs(sec).some((t) => t.id === sec.home) ? sec.home : visibleTabs(sec)[0].id;
};

function renderNav(active = 'invoice') {
  const u = boot.user;
  const s = boot.settings;
  const cur = sectionOf(active);
  const secs = SECTIONS.filter((sec) => (!sec.perm || can(sec.perm)) && visibleTabs(sec).length);
  const homeOf = (sec) => (visibleTabs(sec).some((t) => t.id === sec.home) ? sec.home : visibleTabs(sec)[0].id);
  $('.topbar').innerHTML = `
    <div class="brand"><span class="brand-mark"></span>${u?.role === 'partner' ? 'Ековент B2B' : 'Накладні'}</div>
    <nav class="main-tabs" aria-label="Розділи">
      ${secs.map((sec) => `<a href="#/${homeOf(sec)}" data-sec="${sec.id}" class="${sec.id === cur.id ? 'active' : ''}">${esc(sec.label)}${sec.id === 'retail' && tabBadges.rzctl ? ` <b class="tab-dot" title="Контроль LP-CRM: потребують дій">${tabBadges.rzctl}</b>` : ''}</a>`).join('')}
    </nav>
    ${u?.role !== 'partner' ? `<div class="gsearch" role="search">
      <label class="sr-only" for="gQ">Пошук по сайту</label>
      <input id="gQ" type="search" autocomplete="off" placeholder="Пошук: №, ТТН, телефон, клієнт  ( / )">
      <div id="gRes" class="gsearch-res" hidden></div>
    </div>` : ''}
    <div class="top-user">
      ${can('api') && !s.lpcrm_key ? '<a href="#/settings" class="top-warn">LP-CRM не підключено</a>' : ''}
      <span><b>${esc(u?.name || '')}</b> · ${esc(u?.partner_role_name ? `Партнер · ${u.partner_role_name}` : (u?.role_name || ''))}</span>
      <a href="#" id="navTg">Telegram</a>${can('market.view') && !can('b2b.partner') ? '<a href="#" id="navRz">Розетка</a>' : ''}<a href="#" id="navPwd">Пароль</a><a href="#" id="navOut">Вийти</a>
    </div>`;
  const tabs = visibleTabs(cur);
  $('.subnav').innerHTML = tabs.length > 1
    ? tabs.map((t) => `<a href="#/${t.id}" class="${t.id === active ? 'active' : ''} ${ALERT_TABS.includes(t.id) && tabBadges[t.id] ? 'tab-alert' : ''}">${esc(t.label)}${tabBadges[t.id] ? ` <b class="tab-dot">${tabBadges[t.id]}</b>` : ''}</a>`).join('')
    : '';
  $('.subnav').hidden = tabs.length <= 1;
  // непрочитані новини — лічильник біля вкладки «Новини» (один раз після входу; далі оновлює сторінка новин)
  // «Контроль LP-CRM» у Рітейлі: червоний лічильник замовлень без LP-CRM / без ТТН у LP-CRM (один раз при вході в розділ; далі оновлює список)
  if (can('retail.view') && !can('b2b.partner') && !('rzctl' in tabBadges)) { tabBadges.rzctl = 0; api('GET', '/api/rzs/control-count').then((r) => setTabBadge('rzctl', r.n)).catch(() => {}); }
  if (can('retail.view') && !can('b2b.partner') && !('rzcomments' in tabBadges)) { tabBadges.rzcomments = 0; api('GET', '/api/rzs/comments/count').then((r) => setTabBadge('rzcomments', r.n)).catch(() => {}); }
  if (can('market.view') && !can('b2b.partner') && !('mpinbox' in tabBadges)) { tabBadges.mpinbox = 0; MPINBOX.loadCounts().catch(() => {}); }
  if (can('b2b.partner') && !('pnews' in tabBadges)) { tabBadges.pnews = 0; api('GET', '/api/b2b/p/news/unread').then((r) => setTabBadge('pnews', r.n)).catch(() => {}); }
  $('#navOut').onclick = async (e) => {
    e.preventDefault();
    await api('POST', '/api/auth/logout');
    showAuth();
  };
  $('#navPwd').onclick = (e) => { e.preventDefault(); changeOwnPassword(); };
  $('#navTg').onclick = (e) => { e.preventDefault(); tgDialog(); };
  if ($('#navRz')) $('#navRz').onclick = async (e) => { e.preventDefault(); (await import('./pages/rzme.js')).rzLoginsDialog(); };
  wireSearch();
}

// Пошук по всьому сайту: накладні, рахунки, B2B, Розетка (що видно за правами). «/» — перейти в поле пошуку.
function wireSearch() {
  const inp = $('#gQ');
  const box = $('#gRes');
  if (!inp) return;
  let timer = 0;
  let seq = 0;
  const close = () => { box.hidden = true; };
  const run = async () => {
    const q = inp.value.trim();
    if (q.length < 2) { close(); return; }
    const my = ++seq;
    let items = [];
    try { ({ items } = await api('GET', `/api/search?q=${encodeURIComponent(q)}`)); } catch (e) { items = []; }
    if (my !== seq) return;
    const groups = [...new Set(items.map((x) => x.group))];
    box.innerHTML = items.length
      ? groups.map((g) => `<div class="gs-group">${esc(g)}</div>${items.filter((x) => x.group === g).map((x) => `<a class="gs-item" href="${esc(x.link)}"><b>${esc(x.title)}</b><span>${esc(x.sub || '')}</span></a>`).join('')}`).join('')
      : `<div class="gs-empty">Нічого не знайдено за «${esc(q)}»${/^\d{4,}$/.test(q) ? ` · <a href="#/invoice/${encodeURIComponent(q)}">сформувати накладну за замовленням ${esc(q)}</a>` : ''}</div>`;
    box.hidden = false;
  };
  inp.oninput = () => { clearTimeout(timer); timer = setTimeout(run, 250); };
  inp.onfocus = () => { if (inp.value.trim().length >= 2 && box.innerHTML) box.hidden = false; };
  inp.onkeydown = (e) => {
    if (e.key === 'Escape') { close(); inp.blur(); }
    if (e.key === 'Enter') { const first = box.querySelector('a'); if (first) { location.hash = first.getAttribute('href'); close(); } }
  };
  box.onclick = (e) => { if (e.target.closest('a')) { close(); inp.value = ''; } };
}
// Клік поза пошуком закриває результати (один обробник на всю сторінку — шапка перемальовується на кожному переході).
document.addEventListener('click', (e) => { const box = $('#gRes'); if (box && !e.target.closest?.('.gsearch')) box.hidden = true; });
document.addEventListener('keydown', (e) => {
  if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.target.closest?.('input, textarea, select, [contenteditable="true"]')) return;
  const inp = $('#gQ');
  if (inp) { e.preventDefault(); inp.focus(); }
});

// Мій Telegram: підключення одним натисканням (бот сам отримує ID), для адмінів — що надсилати.
async function tgDialog() {
  let me;
  try { me = await api('GET', '/api/tg/me'); } catch (e) { toast(e.message, true); return; }
  const admin = can('users');
  const body = () => `
    ${!me.bot ? `<div class="alert">Telegram-бота ще не підключено. ${can('api') ? 'Вставте токен бота в <a href="#/rsettings" data-close>«Налаштування → Налаштування рахунків»</a>.' : 'Зверніться до власника або адміністратора.'}</div>`
      : me.connected ? `<div class="alert info">✅ Telegram підключено до бота <b>@${esc(me.bot)}</b>. Сюди надходитимуть сповіщення про оплату рахунків, які ви створили.</div>`
        : `<p>Натисніть кнопку — відкриється бот <b>@${esc(me.bot)}</b>. Натисніть у ньому <b>«Start»</b> (або «Почати»), і ваш Telegram прив’яжеться до цього акаунта автоматично.</p>
          <div class="btn-row"><button class="btn primary" id="tgGo">Підключити Telegram</button></div><div class="small muted" id="tgWait"></div>`}
    ${me.bot && admin ? `<div class="form-stack" style="margin-top:14px"><h4 style="margin:0">Що ще надсилати мені (для адміністраторів)</h4>
      <label class="check"><input type="checkbox" id="tgAllLinks" ${me.allLinks ? 'checked' : ''}> Оплати за посиланнями всіх менеджерів</label>
      <label class="check"><input type="checkbox" id="tgAllTx" ${me.allTx ? 'checked' : ''}> Усі надходження на рахунки Opendatabot</label></div>` : ''}`;
  const m = modal('Сповіщення в Telegram', body(), { footer: `${me.connected ? '<button class="btn danger" id="tgOff" style="margin-right:auto">Відключити</button>' : ''}<button class="btn primary" data-close>Готово</button>` });
  const wire = () => {
    const go = $('#tgGo', m.el);
    if (go) go.onclick = async () => {
      try {
        const r = await api('POST', '/api/tg/link');
        window.open(r.url, '_blank', 'noopener');
        $('#tgWait', m.el).innerHTML = '<span class="spinner"></span> Чекаю, поки ви натиснете «Start» у боті…';
        for (let i = 0; i < 60 && document.body.contains(m.el); i++) {
          await new Promise((ok) => setTimeout(ok, 3000));
          me = await api('GET', '/api/tg/me');
          if (me.connected) { $('.modal-body', m.el).innerHTML = body(); wire(); toast('Telegram підключено'); return; }
        }
      } catch (er) { toast(er.message, true); }
    };
    const save = async () => {
      try { await api('PUT', '/api/tg/me', { allLinks: $('#tgAllLinks', m.el).checked, allTx: $('#tgAllTx', m.el).checked }); toast('Збережено'); } catch (er) { toast(er.message, true); }
    };
    $('#tgAllLinks', m.el) && ($('#tgAllLinks', m.el).onchange = save);
    $('#tgAllTx', m.el) && ($('#tgAllTx', m.el).onchange = save);
  };
  wire();
  const off = $('#tgOff', m.el);
  if (off) off.onclick = async () => { try { await api('DELETE', '/api/tg/me'); m.close(); toast('Telegram відключено'); } catch (er) { toast(er.message, true); } };
}

let activeRoute = 'invoice';
async function loadBoot() {
  boot = await api('GET', '/api/bootstrap');
  renderNav(activeRoute);
}
const activeFops = () => boot.fops.filter((f) => f.active);
const fopById = (id) => boot.fops.find((f) => String(f.id) === String(id));
const tplById = (id) => boot.templates.find((t) => String(t.id) === String(id));

// ---------- вхід ----------
// Без входу спершу — публічні новини (якщо є або відкрито посилання на новину); «Увійти» — форма входу (login = true).
let authLogin = false;
async function showAuth(login = authLogin) {
  authLogin = login;
  document.body.classList.add('auth-mode');
  const st = await fetch('/api/auth/state').then((r) => r.json()).catch(() => ({}));
  if (st.user) { document.body.classList.remove('auth-mode', 'pub-mode'); return start(); }
  const setup = st.needsSetup;
  let box = $('#auth');
  if (!box) { box = document.createElement('div'); box.id = 'auth'; document.body.appendChild(box); }
  if (!setup && !login && await renderPublicNews(box, { onLogin: () => showAuth(true) })) return;
  document.body.classList.remove('pub-mode');
  const hasNews = !setup && await fetch('/api/public/news').then((r) => r.json()).then((j) => j.rows?.length > 0).catch(() => false);
  box.innerHTML = `<form class="auth-card" id="authForm">
      ${hasNews ? '<a href="#/news" class="small" id="authNews">← Новини Ековент</a>' : ''}
      <div class="brand dark"><span class="brand-mark"></span>Накладні</div>
      <h2>${setup ? 'Створення акаунта власника' : 'Вхід'}</h2>
      ${setup ? '<p class="muted small">Перший запуск. Власник має повний доступ і створює акаунти для інших. Власник лише один.</p>' : ''}
      ${setup ? '<label class="f"><span>Ім’я (показується в історії)</span><input name="name" autocomplete="name"></label>' : ''}
      <label class="f"><span>Логін</span><input name="login" autocomplete="username" required autofocus></label>
      <label class="f"><span>Пароль${setup ? ' (від 6 символів)' : ''}</span><input name="password" type="password" autocomplete="${setup ? 'new-password' : 'current-password'}" required></label>
      ${setup ? '<label class="f"><span>Пароль ще раз</span><input name="password2" type="password" autocomplete="new-password" required></label>' : ''}
      <div class="alert bad" id="authErr" hidden></div>
      <button class="btn primary">${setup ? 'Створити і увійти' : 'Увійти'}</button>
      ${setup ? '' : '<p class="muted small">Забули пароль? Зверніться до адміністратора. Пароль власника скидається на комп’ютері з програмою (див. README).</p>'}
    </form>`;
  if ($('#authNews')) $('#authNews').onclick = (e) => { e.preventDefault(); history.replaceState(null, '', '#/news'); showAuth(false); };
  $('#authForm').onsubmit = async (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(e.target));
    const err = $('#authErr');
    err.hidden = true;
    if (setup && d.password !== d.password2) { err.textContent = 'Паролі не збігаються.'; err.hidden = false; return; }
    try {
      await api('POST', setup ? '/api/auth/setup' : '/api/auth/login', d);
      box.remove();
      authLogin = false;
      document.body.classList.remove('auth-mode', 'pub-mode');
      document.title = 'Накладні';
      start();
    } catch (ex) { err.textContent = ex.message; err.hidden = false; }
  };
}

function changeOwnPassword() {
  const m = modal('Змінити пароль', `<form id="pwF" class="form-stack">
      <label class="f"><span>Поточний пароль</span><input name="old" type="password" required></label>
      <label class="f"><span>Новий пароль (від 6 символів)</span><input name="password" type="password" required></label>
    </form>`, { footer: '<button class="btn" data-close>Скасувати</button><button class="btn primary" id="pwSave">Зберегти</button>' });
  $('#pwSave', m.el).onclick = async () => {
    try { await api('PUT', '/api/me/password', Object.fromEntries(new FormData($('#pwF', m.el)))); m.close(); toast('Пароль змінено'); }
    catch (e) { toast(e.message, true); }
  };
}

// ---------- роутер ----------
// Сторінки отримують спільний стан через ctx (boot оновлюється після кожного loadBoot()).
const ctx = { get boot() { return boot; }, get PAY() { return PAY; }, can, loadBoot, activeFops, fopById, tplById };
const { viewInvoice, openVersion } = createNakladnaPages(ctx);
ctx.openVersion = openVersion; // збережена накладна — з «Історії»
const { viewHistory } = createHistoryPages(ctx);
const { viewFops, viewOffices, viewTemplates, viewInvFops } = createRefsPages(ctx);
const { viewSettings, viewNakladniSettings, viewRahunkySettings } = createSettingsPages(ctx);
const { viewNp } = createNpPages();
const { viewCron } = createCronPages();
const REVIEWS = createMpReviews({ can, userName: () => boot.user?.name || boot.user?.login || '', isAdmin: () => ['owner', 'admin'].includes(boot.user?.role), isOwner: () => boot.user?.role === 'owner' });
const { viewMarket } = createMarketPages({ can, reviews: REVIEWS });
const { viewMpSettings } = createMpSettingsPage({ can });
const MPINBOX = createMpInboxPage({ can });
const { viewMpAds } = createMpAdsPage({ can });
const { viewMpEpcAds } = createMpEpcAdsPage({ can });
const { viewAsk } = createAnAiPages({ can });
const { viewRahunky, viewRahunkyList } = createRahunkyPages(ctx);
const { viewUsers } = createUsersPages(ctx);
const { viewErrors } = createErrorsPages(ctx);
const B2BSTATS = createB2bStats();
const PRICELOG = createPriceLogPages();
const CLAIMS = createClaimPages(ctx);
const NEWS = createB2bNewsPages(ctx);
ctx.newsBlock = () => NEWS.partnerHomeBlock(); // «Нове від Ековент» на головній кабінету партнера
ctx.openClaimForm = CLAIMS.openClaimForm;
const RETAIL = createRetailPages(ctx);
const RZCOMMENTS = createRzCommentsPage(ctx);
const NPTTN = createNpTtnPages(ctx);
const EPR = createEprPages(ctx);
const RETAIL_AN = createRetailAnalyticsPages();
const RETURNS = createReturnsPages(ctx);
const EDO = createEdoPages();
const CHECKS = createChecksPages(ctx);
const { viewPartners, viewCatalog, viewOrders: viewB2bOrders, viewClients: viewB2bClients, viewTrash: viewB2bTrash } = createB2bPages(ctx);
const HOME = createHomePages(ctx);
const { viewCouriers, viewPartnerCatalog, viewPartnerHelp, viewEntities, viewOrders: viewPartnerOrders, viewClients: viewPartnerClients, viewTeam: viewPartnerTeam, viewSettings: viewPartnerSettings, viewTrash: viewPartnerTrash } = createPartnerPages(ctx);
setUnauthorized(() => showAuth(true)); // сесія закінчилася під час роботи — одразу форма входу

const routes = {
  invoice: viewInvoice,
  history: viewHistory,
  fops: viewFops,
  offices: viewOffices,
  templates: viewTemplates,
  nsettings: viewNakladniSettings,
  rahunky: viewRahunky,
  rlist: viewRahunkyList,
  paylinks: () => PAY.viewLinks(),
  anpay: () => PAYSTATS.view(),
  payments: () => PAY.viewPayments(),
  invfops: viewInvFops,
  rsettings: viewRahunkySettings,
  an: (...a) => AN.viewDashboard(...a),
  ansettings: (...a) => AN.viewSettings(...a),
  anai: () => viewAsk(),
  settings: viewSettings,
  np: viewNp,
  cron: viewCron,
  users: viewUsers,
  errors: viewErrors,
  b2bpartners: viewPartners,
  b2borders: viewB2bOrders,
  porders: viewPartnerOrders,
  pclients: viewPartnerClients,
  pteam: () => { location.hash = '#/psettings'; },
  psettings: viewPartnerSettings,
  pstats: () => B2BSTATS.view({ url: '/api/b2b/p/stats', title: 'Аналітика продажів' }),
  b2bstats: (pid) => B2BSTATS.view({ url: '/api/b2b/stats', admin: true, title: 'Аналітика B2B', partner: pid }),
  b2bclients: viewB2bClients,
  b2btrash: viewB2bTrash,
  b2bprices: () => PRICELOG.viewAdmin(),
  b2bclaims: CLAIMS.viewAdminClaims,
  b2bnews: (id) => NEWS.viewNewsAdmin(id),
  b2bmargins: () => viewMarginRules(),
  pnews: (id) => NEWS.viewPartnerNews(id),
  pclaims: CLAIMS.viewPartnerClaims,
  pprices: () => PRICELOG.viewPartner(),
  ptrash: viewPartnerTrash,
  pentities: viewEntities,
  pcouriers: viewCouriers,
  b2bcatalog: viewCatalog,
  pcatalog: viewPartnerCatalog,
  home: () => HOME.viewHome(),
  phome: () => HOME.viewPartnerHome(),
  pstatement: () => HOME.viewStatement(),
  b2bstatement: (pid) => HOME.viewStatement(pid),
  phelp: viewPartnerHelp,
  mprz: (id) => viewMarket('rozetka', id),
  mpprom: (id) => viewMarket('prom', id),
  mpepc: (id) => viewMarket('epc', id),
  mpsite: (id) => viewMarket('site', id),
  mpset: (tab) => viewMpSettings(tab),
  mpads: (id) => viewMpAds(id),
  mpinbox: (kind) => MPINBOX.viewInbox(kind),
  mpreviews: (tab) => REVIEWS.view(tab),
  mpepcads: (id) => viewMpEpcAds(id),
  rzorders: (id) => RETAIL.viewOrders(id),
  rzcomments: () => RZCOMMENTS.view(),
  rzctl: () => RETAIL.viewControl(),
  rzproducts: () => RETAIL.viewProducts(),
  rzsettings: () => RETAIL.viewSettings(),
  rzpricelog: () => RETAIL.viewPriceLog(),
  eprorders: (...a) => EPR.viewOrders(...a),
  eprset: () => EPR.viewSettings(),
  npttn: (...a) => NPTTN.viewForm(...a),
  npttns: () => NPTTN.viewList(),
  rzan: () => RETAIL_AN.viewAnalytics(),
  returns: () => RETURNS.viewReturns(),
  edo: (id) => EDO.view(id),
  edocheck: () => EDO.viewCheck(),
  checks: () => CHECKS.viewChecks(),
  chkreceipts: () => CHECKS.viewReceipts(),
  chkpay: () => CHECKS.viewPay(),
};

async function route() {
  if (!boot.user) return;
  if (reloadIfNew()) return; // вийшла нова версія сайту — відкриваємо розділ уже в ній
  // Після «?» — параметри сторінки (напр. період виписки); у маршрут не входять.
  let [, name = homeRoute(), ...args] = location.hash.replace(/^#/, '').split('?')[0].split('/');
  // #/news/12 — посилання на новину (Telegram, публічна сторінка): після входу — новина в кабінеті партнера або в адмінці.
  if (name === 'news') {
    const nid = /^\d+$/.test(args[0] || '') ? args[0] : '';
    location.replace(can('b2b.partner') ? `#/pnews/${nid}` : can('b2b.view') ? `#/b2bnews/${nid}` : `#/${homeRoute()}`);
    return;
  }
  if (!routes[name]) name = homeRoute();
  let sec = sectionOf(name);
  // Посилання з нашого розділу B2B відкрив партнер (закладка, переслане, інший акаунт у цьому браузері) —
  // та сама сторінка в кабінеті партнера; інший недоступний розділ — на головну, без «Немає доступу».
  if (sec.perm && !can(sec.perm)) {
    const P = { b2borders: 'porders', b2bclients: 'pclients', b2bstatement: 'pstatement', b2bstats: 'pstats', b2bprices: 'pprices', b2btrash: 'ptrash', b2bcatalog: 'pcatalog', b2bclaims: 'pclaims' };
    const to = can('b2b.partner') && P[name] ? [P[name], ...(['b2borders', 'b2bclients', 'b2bclaims'].includes(name) ? args.filter((x) => /^\d+$/.test(x)).slice(0, 1) : [])].join('/') : homeRoute();
    if (to !== name) { location.replace(`#/${to}`); return; }
  }
  sec = sectionOf(name);
  const tab = sec.tabs.find((t) => t.id === name);
  // Розділ «Рахунки» для перегляду відкриває список, а не формування
  if (name === 'rahunky' && !can('docs.edit')) { location.hash = '#/rlist'; return; }
  activeRoute = name;
  document.body.classList.toggle('an-mode', sec.id === 'an');
  // Лише перегляд (напр., B2B для менеджера): кнопки змін сховані, сервер зміни й так не прийме.
  main.classList.toggle('ro', Boolean(sec.edit && can(sec.perm) && !can(sec.edit)));
  main.classList.toggle('mp-wide', ['mprz', 'mpprom', 'mpepc', 'mpsite', 'mpads', 'mpepcads', 'mpinbox'].includes(name)); // маркетплейси — на всю ширину, як кабінет Розетки
  renderNav(name);
  // На телефоні меню гортається вбік — активний пункт має бути видно
  for (const a of $$('.main-tabs a.active, .subnav a.active')) a.scrollIntoView({ block: 'nearest', inline: 'center' });
  try {
    if ((sec.perm && !can(sec.perm)) || (tab?.perm && !can(tab.perm))) throw new Error('Немає доступу до цього розділу.');
    await routes[name](...args.map((x) => decodeURIComponent(x)));
  } catch (e) {
    main.innerHTML = `<div class="alert bad">${esc(e.message)}</div>`;
  }
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', route);
// Без входу: перехід між стрічкою й статтею публічних новин.
window.addEventListener('hashchange', () => { if (document.body.classList.contains('pub-mode')) showAuth(false); });

// Таблиці на телефоні показуються картками (app.css): кожна клітинка отримує підпис зі свого заголовка.
function labelTables() {
  for (const t of main.querySelectorAll('table.list:not(.an-table):not(.no-cards)')) {
    const heads = tableLabels(t);
    if (!heads.length) continue;
    for (const tr of t.querySelectorAll(':scope > tbody > tr')) {
      let i = 0;
      for (const td of tr.children) {
        if (!td.dataset.label && heads[i]) td.dataset.label = heads[i];
        i += td.colSpan || 1;
      }
    }
  }
  // Довгі таблиці (платежі, каталог, Розетка…) — спершу PAGE рядків і кнопка «Показати ще».
  for (const t of main.querySelectorAll('table.list:not(.no-paging)')) {
    if (t.dataset.paged) continue;
    const rows = [...t.querySelectorAll(':scope > tbody > tr')];
    if (rows.length <= PAGE + 20) continue;
    t.dataset.paged = '1';
    let shown = PAGE;
    rows.slice(shown).forEach((r) => r.classList.add('pg-hidden'));
    const more = document.createElement('div');
    more.className = 'pg-more';
    const wrap = t.closest('.table-wrap') || t;
    wrap.after(more);
    const draw = () => {
      const left = rows.length - shown;
      more.innerHTML = left > 0
        ? `<span class="muted small">Показано ${shown} з ${rows.length}</span><button class="btn" type="button" data-more>Показати ще ${Math.min(PAGE, left)}</button><button class="btn" type="button" data-all>Показати всі</button>`
        : '';
    };
    more.onclick = (e) => {
      const all = e.target.closest('[data-all]');
      if (!all && !e.target.closest('[data-more]')) return;
      shown = all ? rows.length : shown + PAGE;
      rows.slice(0, shown).forEach((r) => r.classList.remove('pg-hidden'));
      draw();
    };
    draw();
  }
}
const PAGE = 50;

// Інструкції (.alert.help) згортаються в рядок «Як це працює»; закрита інструкція лишається закритою на цій сторінці.
function foldHelp() {
  for (const box of main.querySelectorAll('.alert.help:not([data-folded])')) {
    box.dataset.folded = '1';
    const key = `help:${activeRoute}`;
    let closed = false;
    try { closed = localStorage.getItem(key) === '0'; } catch { /* приватний режим */ }
    const d = document.createElement('details');
    d.className = 'help-box';
    d.open = !closed;
    d.innerHTML = '<summary>Як це працює</summary>';
    box.replaceWith(d);
    box.style.margin = '';
    d.append(box);
    d.ontoggle = () => { try { localStorage.setItem(key, d.open ? '1' : '0'); } catch { /* */ } };
  }
}
let labelQueued = false;
new MutationObserver(() => {
  if (labelQueued) return;
  labelQueued = true;
  setTimeout(() => { labelQueued = false; labelTables(); foldHelp(); iconize(document.body); }, 0);
// Уся сторінка (шапка, вікна, підказки) — щоб емодзі ставали іконками й поза основним вмістом.
}).observe(document.body, { childList: true, subtree: true, characterData: true });

// =====================================================================
// НАКЛАДНА
// =====================================================================
const PAY = createPayUI({ api, $, $$, esc, toast, modal, can, get main() { return main; }, reloadBoot: () => loadBoot() });
const PAYSTATS = createPayStatsUI({ api, $, $$, esc, toast, modal, get main() { return main; } });
const AN = createAnalyticsUI({ api, $, $$, esc, toast, modal, confirmDanger, can, get boot() { return boot; }, get main() { return main; }, fmtDateTime, setPending });

// ---------- старт ----------
// ---------- нова версія сайту ----------
// Сторінка відкрита днями без перезавантаження — після викладки в ній лишається старий код (напр., без нового кроку
// перед друком). Тому раз на 5 хв і при поверненні на вкладку питаємо версію; змінилась — показуємо смужку
// «Оновити», а при переході в інший розділ (поза відкритим вікном) перезавантажуємо сторінку самі.
let siteVer = '';
let siteVerNew = false;
async function checkVersion() {
  if (siteVerNew) return;
  try {
    const { v } = await fetch('/api/public/version', { cache: 'no-store' }).then((r) => r.json());
    if (!v || v === 'dev') return;
    if (!siteVer) { siteVer = v; return; }
    if (v === siteVer) return;
    siteVerNew = true;
    const bar = document.createElement('div');
    bar.className = 'alert info site-update';
    bar.setAttribute('role', 'status');
    bar.innerHTML = 'Сайт оновлено. <button type="button" class="btn sm primary">Оновити сторінку</button> <span class="small muted">або сторінка оновиться сама при переході в інший розділ</span>';
    bar.querySelector('button').onclick = () => location.reload();
    document.body.prepend(bar);
  } catch { /* немає мережі — перевіримо наступного разу */ }
}
const reloadIfNew = () => {
  if (!siteVerNew || document.querySelector('.modal-bg')) return false;
  location.reload();
  return true;
};
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkVersion(); });
setInterval(checkVersion, 5 * 60 * 1000)?.unref?.(); // unref — лише в Node (тест ui-smoke): таймер не тримає процес
// Лічильник «Контроль LP-CRM» оновлюється кожні 5 хв, поки сайт відкрито (фонова перевірка в LP-CRM — раз на 10 хв).
setInterval(() => { if (boot?.user && can('retail.view') && !can('b2b.partner') && document.visibilityState !== 'hidden') api('GET', '/api/rzs/control-count').then((r) => setTabBadge('rzctl', r.n)).catch(() => {}); }, 5 * 60 * 1000)?.unref?.();
checkVersion();

async function start() {
  try { await loadBoot(); } catch (e) { if (!/увійти/i.test(e.message)) main.innerHTML = `<div class="alert bad">Сервер недоступний: ${esc(e.message)}</div>`; return; }
  if (!location.hash || location.hash === '#/') location.hash = `#/${homeRoute()}`;
  else route();
}
showAuth();

