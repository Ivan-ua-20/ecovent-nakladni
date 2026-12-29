// Маркетплейси → «Відгуки»: статистика нагадувань по менеджерах і редактор шаблонів; вікно «Нагадати про відгук»
// (його відкриває список замовлень Розетки) і завантаження успішних замовлень з файлу Excel кабінету Розетки.
import { esc } from '../invoice.js';
import { $, $$, main, api, toast, modal, confirmDanger, todayKyiv } from '../core/ui.js';
import { readXlsx } from '../core/xlsx.js';
import { rzWho, wireRzWho } from './rzme.js';
import { createMpReviewPay } from './mpreviewpay.js';

const uah = (n) => `${Number(n || 0).toLocaleString('uk-UA', { minimumFractionDigits: 0, maximumFractionDigits: 2 })} ₴`;
const dDay = (s) => String(s || '').slice(0, 10).split('-').reverse().join('.');
const dTime = (s) => `${dDay(s)} ${String(s || '').slice(11, 16)}`;
const addDays = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
export const VIA = { viber: 'Viber', telegram: 'Telegram', phone: 'дзвінок', copy: 'текст', chat: 'чат Розетки', manual: 'іншим способом' };
export const intlPhone = (p) => {
  const d = String(p || '').replace(/\D/g, '');
  if (!d) return '';
  if (d.length === 10 && d.startsWith('0')) return `+38${d}`;
  if (d.length === 9) return `+380${d}`;
  return `+${d}`;
};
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

// ---------- вставки шаблону ----------
// «Прізвище Ім'я По батькові», як у замовленнях Розетки; одне слово вважаємо ім'ям.
const nameParts = (full) => { const w = String(full || '').trim().split(/\s+/).filter(Boolean); return w.length > 1 ? { last: w[0], first: w[1], mid: w.slice(2).join(' ') } : { last: '', first: w[0] || '', mid: '' }; };
// Вставка → [що це, значення з x = { o, person, goods, shop, user }]
const VARS = {
  "{ім'я}": (x) => nameParts(x.person).first,
  '{прізвище}': (x) => nameParts(x.person).last,
  '{по батькові}': (x) => nameParts(x.person).mid,
  '{ПІБ}': (x) => x.person,
  '{товар}': (x) => String(x.goods || x.o.items?.[0]?.name || 'товар').slice(0, 120),
  '{усі товари}': (x) => (x.o.items || []).map((i) => i.name).filter(Boolean).join(', '),
  '{кількість}': (x) => `${(x.o.items || []).reduce((s, i) => s + (Number(i.qty) || 1), 0)} шт`,
  '{номер замовлення}': (x) => x.o.number,
  '{дата замовлення}': (x) => dDay(x.o.created_at),
  '{сума}': (x) => uah(x.o.total),
  '{оплата}': (x) => x.o.pay_type,
  '{доставка}': (x) => x.o.delivery,
  '{адреса}': (x) => x.o.address,
  '{ТТН}': (x) => x.o.ttn,
  '{телефон}': (x) => intlPhone(x.o.phone),
  '{магазин}': (x) => x.shop,
  '{менеджер}': (x) => x.user,
  // сторінка відгуків товару на Розетці (для Viber / Telegram; у чат Розетки посилання не пропускаються)
  '{посилання на відгук}': (x) => x.reviewUrl || '',
};
const ALIAS = { '{замовлення}': '{номер замовлення}' }; // вставка зі старого «Тексту нагадування»
const normVar = (v) => { const k = v.replace(/[’ʼ`‘]/g, "'").replace(/\s+/g, ' ').toLowerCase(); const found = [...Object.keys(VARS), ...Object.keys(ALIAS)].find((x) => x.toLowerCase() === k); return ALIAS[found] || found || ''; };
export const unknownVars = (tpl) => [...new Set((String(tpl || '').match(/\{[^{}\n]*\}/g) || []).filter((v) => !normVar(v)))];
export const fillTemplate = (tpl, x) => String(tpl || '').replace(/\{[^{}\n]*\}/g, (v) => { const k = normVar(v); return k ? String(VARS[k](x) ?? '') : v; })
  .replace(/[ \t]{2,}/g, ' ').replace(/ +([,.!?;:])/g, '$1').trim(); // порожня вставка (немає по батькові) не лишає подвійних пробілів

// ---------- файл Excel кабінету Розетки → замовлення ----------
const COLS = { id: 'Номер замовлення', at: 'Дата додавання товару в замовлення', ship: 'Спосіб доставки + адреса', pay: 'Спосіб оплати', note: 'Коментар покупця', name: 'ПІБ покупця', phone: 'Телефон покупця',
  shopNote: 'Коментар продавця', status: 'Статус замовлення', goods: 'Назва товару', article: 'Артикул', code: 'Код товару', qty: 'Кількість', price: 'Ціна од.товару, грн.', sum: 'Фінальна сума, грн.',
  city: 'Населений пункт/Місто', region: 'Область', ttn: 'Номер ТТН', offer: 'ID товару в прайсі' };
export function ordersFromSheet(sheet) {
  const headAt = sheet.findIndex((r) => r.some((x) => String(x).trim() === COLS.id));
  if (headAt < 0) throw new Error('У файлі немає колонки «Номер замовлення». Потрібен файл замовлень з кабінету Розетки.');
  const head = sheet[headAt].map((x) => String(x).trim());
  const ix = Object.fromEntries(Object.entries(COLS).map(([k, t]) => [k, head.indexOf(t)]));
  const miss = ['at', 'status', 'goods', 'name', 'phone', 'sum'].filter((k) => ix[k] < 0).map((k) => `«${COLS[k]}»`);
  if (miss.length) throw new Error(`У файлі бракує колонок: ${miss.join(', ')}.`);
  // Excel зберігає номери як числа: 324903289.0 або 3.8E11
  const code = (v) => { const s = String(v ?? '').trim(); return /^\d+(\.\d+)?(e\+?\d+)?$/i.test(s) && Number.isSafeInteger(Number(s)) && !/^0\d/.test(s) ? String(Number(s)) : s; };
  const orders = new Map();
  for (const row of sheet.slice(headAt + 1)) {
    const g = (k) => (ix[k] < 0 ? '' : String(row[ix[k]] ?? '').trim());
    const id = code(g('id'));
    if (!id) continue;
    let o = orders.get(id);
    if (!o) {
      const ship = g('ship').match(/^(нова пошта|rozetka delivery|meest пошта|meest|укрпошта|justin)\s*(\((?:відділення|поштомати?|партнерські відділення|кур'?єр[^)]*)\))?\s*/i);
      const rest = ship ? g('ship').slice(ship[0].length) : g('ship');
      o = { id, created_at: g('at').slice(0, 19), status_name: g('status'), customer: g('name'), phone: code(g('phone')), pay_type: g('pay'), delivery: ship ? ship[0].trim() : '', ttn: code(g('ttn')), total: 0,
        address: [g('city'), g('region') ? `${g('region')} обл.` : '', rest].filter(Boolean).join(', '), items: [],
        comment: [g('note'), g('shopNote') ? `Коментар магазину: ${g('shopNote')}` : ''].filter(Boolean).join('\n') };
      orders.set(id, o);
    }
    const qty = Number(g('qty')) || 1;
    const sum = Number(g('sum')) || 0;
    o.items.push({ id: code(g('code')), name: g('goods'), article: code(g('article')), offer: code(g('offer')), qty, price: Number(g('price')) || 0, paid: Math.round((sum / qty) * 100) / 100 });
    o.total = Math.round((o.total + sum) * 100) / 100;
  }
  return [...orders.values()].sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
}
const IMPORT_BATCH = 100;

export function createMpReviews({ can, userName = () => '', isAdmin = () => false, isOwner = () => false }) {
  // ---------- вікно «Нагадати про відгук» ----------
  let lastTpl = 0; // останній вибраний шаблон — лишається вибраним для наступного замовлення
  async function askModal(o, { ri, shop = '', shopError = '', reload = () => {} }) {
    if (!o) return;
    let tpls;
    try { tpls = await api('GET', '/api/mp/review/templates'); } catch (er) { toast(er.message, true); return; }
    // замовник і (якщо інша людина) отримувач — кожному свої кнопки
    const people = [{ role: 'Замовник', name: o.customer, phone: o.phone, key: '' }, ...(o.recipient ? [{ role: 'Отримувач', name: o.recipient, phone: o.recipient_phone, key: 'recipient' }] : [])];
    const gItem = ri.items.find((_, i) => !ri.done[i]) || o.items[0];
    const goods = gItem?.name || '';
    // посилання на відгук — для того самого товару, на який відгуку ще немає
    let reviewUrl = '';
    if (gItem?.id && tpls.some((t) => /\{\s*посилання на відгук\s*\}/i.test(t.text))) {
      reviewUrl = (await api('GET', `/api/mp/review/links?goods=${encodeURIComponent(gItem.id)}`).catch(() => null))?.values?.[gItem.id] || '';
    }
    const cur = () => tpls.find((t) => t.id === lastTpl) || tpls[0];
    const fill = (i) => fillTemplate(cur().text, { o, person: people[i].name, goods, shop, user: userName(), reviewUrl });
    const personHtml = (p, i) => {
      const ph = intlPhone(p.phone);
      const d = ph.replace(/\D/g, '');
      return `<div class="rvm-p"><div><span class="small muted">${p.role}:</span> <b>${esc(p.name || '—')}</b>${ph ? ` · ${esc(ph)}` : ''}</div>
        <div class="btn-row">${ph ? `<a class="btn primary" data-via="viber" data-p="${i}" href="viber://chat?number=%2B${d}">Viber</a>
        <a class="btn primary" data-via="telegram" data-p="${i}" href="https://t.me/+${d}" target="_blank" rel="noopener">Telegram</a>
        <a class="btn" data-via="phone" data-p="${i}" href="tel:${esc(ph)}">Подзвонити</a>` : '<span class="small muted">телефону немає</span>'}</div></div>`;
    };
    const md = modal(`Нагадати про відгук · №${o.number}`, `
      <div class="small" style="margin-bottom:10px">
        <div class="muted">Замовлено ${esc(dDay(o.created_at))} · ${esc(o.status_name || '')} · ${uah(o.total)}</div>
        <div style="margin:4px 0">${ri.items.map((it, i) => `${ri.done[i] ? '✅' : '▫️'} ${esc(it.name)}`).join('<br>') || '—'}</div>
        ${ri.items.length > 1 ? '<div class="muted">✅ — на цей товар відгук уже є; відгук можна залишити на кожен товар.</div>' : ''}
        ${o.recipient ? '<div class="muted">👥 Замовник і отримувач — різні люди: відгук може залишити кожен.</div>' : ''}</div>
      <div id="rvLog"></div>
      <div class="form-stack">
        <label class="f"><span>Шаблон</span><select id="rvTpl">${tpls.map((t) => `<option value="${t.id}" ${t.id === cur().id ? 'selected' : ''}>${esc(t.name)}${t.main ? ' (основний)' : ''}</option>`).join('')}</select></label>
        <label class="f"><span>Повідомлення (можна змінити)</span><textarea id="rvText" rows="6">${esc(fill(0))}</textarea></label>
      </div>
      <h4 class="rvm-h">Куди написати</h4>
      ${people.map(personHtml).join('')}
      <div class="small muted" style="margin:8px 0">Текст скопіюється, відкриється чат — лишиться вставити й надіслати. Портал запише, хто, коли й куди писав.</div>
      <div class="btn-row"><button class="btn" id="rvCopy">Лише скопіювати текст</button><button class="btn" id="rvChat" ${shopError ? 'disabled' : ''}>Надіслати в чат Розетки</button></div>
      <div class="small muted" style="margin-top:6px">${shopError ? 'Чат Розетки недоступний: портал не може увійти в кабінет цього магазину.' : 'Чат Розетки бачить замовник; у ньому не можна посилань і телефонів.'}</div>
      <div id="rvWho" style="margin-top:6px"></div>`,
    { footer: `<a class="btn" href="#/mpreviews/tpl" data-close>Шаблони</a><button class="btn" id="rvManual">Нагадав іншим способом</button><button class="btn primary" data-close>Готово</button>` });
    if (!shopError) rzWho(o.account_id).then((h) => { if ($('#rvWho', md.el)) { $('#rvWho', md.el).innerHTML = h; wireRzWho(md.el); } }).catch(() => {});
    const area = $('#rvText', md.el);
    let clean = area.value; // текст, як його склав шаблон: поки не змінений, для отримувача складаємо окремо
    const textFor = (i) => {
      const t = area.value.trim();
      if (t === clean.trim()) return fill(i);
      const was = nameParts(people[0].name).first;
      const now = nameParts(people[i].name).first;
      return was && now && was !== now ? t.split(was).join(now) : t;
    };
    $('#rvTpl', md.el).onchange = async (e) => {
      const next = Number(e.target.value);
      if (area.value !== clean && !await confirmDanger('Замінити текст?', 'Ваші зміни в повідомленні зникнуть.', 'Замінити')) { e.target.value = cur().id; return; }
      lastTpl = next; clean = fill(0); area.value = clean;
    };
    const log = () => {
      const list = o.asks || [];
      $('#rvLog', md.el).innerHTML = list.length ? `<div class="rvm-log small"><b>Уже нагадували:</b>${list.map((a) => `<div>${esc(a.who || '—')} · ${esc(VIA[a.via] || a.via)}${a.person === 'recipient' ? ' (отримувачу)' : ''} · ${esc(dTime(a.at))}${a.got ? ' · <b class="ok-t">прийшов відгук</b>' : ''}
        ${a.who === userName() || isAdmin() ? `<button class="btn sm" data-undo="${a.id}" title="Прибрати це нагадування, якщо натиснули випадково">Зняти</button>` : ''}</div>`).join('')}</div>` : '';
      $$('[data-undo]', md.el).forEach((b) => (b.onclick = async () => {
        b.disabled = true;
        try {
          Object.assign(o, await api('POST', '/api/mp/review/ask', { account: o.account_id, id: o.id, undo: true, ask: Number(b.dataset.undo) }));
          o.asks = o.asks.filter((a) => a.id !== Number(b.dataset.undo));
          toast('Нагадування знято'); log(); reload();
        } catch (er) { toast(er.message, true); b.disabled = false; }
      }));
    };
    log();
    const mark = async (via, i = 0) => {
      const now = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv', dateStyle: 'short', timeStyle: 'medium' }).format(new Date());
      try {
        const { ask_id, repeat, ...v } = await api('POST', '/api/mp/review/ask', { account: o.account_id, id: o.id, via, tpl: cur().name, person: people[i].key });
        Object.assign(o, v);
        if (!repeat) o.asks = [...(o.asks || []), { id: ask_id, at: now, who: v.asked_by, via, tpl: cur().name, person: people[i].key }];
        toast(`Записано: ${v.asked_by || 'нагадано'} · ${VIA[via]}`); log(); reload();
      } catch (er) { toast(`Нагадування не записано: ${er.message}`, true); }
    };
    $$('[data-via]', md.el).forEach((b) => (b.onclick = () => {
      const i = Number(b.dataset.p) || 0;
      if (b.dataset.via !== 'phone') copyText(textFor(i)).then((ok) => { if (!ok) toast('Браузер не дав скопіювати текст — скопіюйте його вручну', true); });
      mark(b.dataset.via, i); // посилання відкривається саме (href)
    }));
    $('#rvCopy', md.el).onclick = async () => { const ok = await copyText(textFor(0)); toast(ok ? 'Текст скопійовано. Нагадування ще не записано.' : 'Не вдалося скопіювати — виділіть текст вручну', !ok); };
    $('#rvManual', md.el).onclick = async () => { await mark('manual'); md.close(); };
    $('#rvChat', md.el).onclick = async (e) => {
      const b = e.currentTarget;
      if (/https?:\/\/|www\.|rozetka\.com\.ua/i.test(area.value)) { toast('У чат Розетки посилання не пропускаються — приберіть посилання з тексту (його можна надіслати у Viber чи Telegram).', true); return; }
      b.disabled = true; b.innerHTML = '<span class="spinner"></span> Надсилаю…';
      try { await api('POST', '/api/mp/review/chat', { account: o.account_id, id: o.id, text: area.value.trim(), tpl: cur().name }); toast('Надіслано в чат Розетки'); md.close(); reload(); }
      catch (er) { toast(er.message, true); b.disabled = false; b.textContent = 'Надіслати в чат Розетки'; }
    };
  }

  // ---------- завантаження замовлень з Excel ----------
  function importModal(acc, onDone) {
    let busy = false;
    let stop = false;
    const md = modal(`Успішні замовлення з Excel · ${acc.name}`, `<div class="form-stack">
      <div class="small">Файл замовлень з кабінету Розетки, збережений як <b>.xlsx</b>. Додамо лише замовлення, яких немає на порталі; наявні не змінюються. Беремо тільки виконані.</div>
      <input type="file" id="rvFile" accept=".xlsx" aria-label="Файл Excel із замовленнями"><div id="rvImp" class="small" role="status"></div></div>`,
    { footer: '<button class="btn" data-close>Закрити</button>', onClose: () => { stop = true; if (busy) toast('Завантаження зупинено — оберіть той самий файл, щоб продовжити', true); } });
    const out = $('#rvImp', md.el);
    $('#rvFile', md.el).onchange = async (e) => {
      const file = e.target.files[0];
      if (!file || busy) return;
      busy = true; e.target.disabled = true;
      const sum = { added: 0, updated: 0, existed: 0, skipped: 0 };
      try {
        out.innerHTML = '<span class="spinner"></span> Читаю файл…';
        const list = ordersFromSheet(await readXlsx(await file.arrayBuffer()));
        for (let i = 0; i < list.length && !stop; i += IMPORT_BATCH) {
          const r = await api('POST', '/api/mp/orders/import', { account: acc.id, rows: list.slice(i, i + IMPORT_BATCH) });
          for (const k of Object.keys(sum)) sum[k] += r[k] || 0;
          out.innerHTML = `<span class="spinner"></span> ${Math.min(i + IMPORT_BATCH, list.length)} з ${list.length} · додано ${sum.added}. Не закривайте вікно.`;
        }
        if (stop) return;
        out.innerHTML = `<div class="alert info" id="rvImpDone">Готово. Замовлень у файлі: <b>${list.length}</b>. Додано: <b>${sum.added}</b>. Уже були: <b>${sum.existed}</b>.${sum.updated ? ` Оновлено статус: <b>${sum.updated}</b>.` : ''}${sum.skipped ? ` Пропущено (не виконані або без дати): <b>${sum.skipped}</b>.` : ''}</div>`;
        onDone();
      } catch (er) { out.innerHTML = `<div class="alert bad">${esc(er.message)}${sum.added ? ` Уже додано ${sum.added} — оберіть файл ще раз, щоб продовжити.` : ''}</div>`; }
      finally { busy = false; e.target.disabled = false; e.target.value = ''; }
    };
  }

  // ---------- сторінка «Відгуки»: статистика і шаблони ----------
  const st = { days: '30', from: '', to: '', account: '', who: '' };
  const tabsHtml = (tab) => `<div class="head-row"><h2>Відгуки Розетки</h2><a class="btn" href="#/mprz">До замовлень</a></div>
    <nav class="f-chips" style="margin-bottom:12px" aria-label="Відгуки"><a class="chip ${tab === 'stats' ? 'on' : ''}" href="#/mpreviews">Статистика</a><a class="chip ${tab === 'tpl' ? 'on' : ''}" href="#/mpreviews/tpl">Шаблони повідомлень</a>${isOwner() ? `<a class="chip ${tab === 'pay' ? 'on' : ''}" href="#/mpreviews/pay">Для зарплати</a>` : ''}</nav>`;
  const pay = createMpReviewPay({ tabsHtml, copyText });
  async function view(tab) { return tab === 'tpl' ? viewTemplates() : tab === 'pay' && isOwner() ? pay.view() : viewStats(); }

  async function viewStats() {
    if (!st.from) { st.to = todayKyiv(); st.from = addDays(st.to, -29); }
    const shops = (await api('GET', '/api/mp/shops')).find((m) => m.key === 'rozetka')?.shops || [];
    const name = new Map(shops.map((s) => [s.id, s.name]));
    main.innerHTML = `${tabsHtml('stats')}
      <div class="card rvs-f">
        <div class="f-chips" role="group" aria-label="Період">${[['7', '7 днів'], ['30', '30 днів'], ['90', '90 днів'], ['365', 'Рік']].map(([k, t]) => `<button class="chip ${st.days === k ? 'on' : ''}" data-d="${k}">${t}</button>`).join('')}</div>
        <label class="small muted">з <input type="date" id="rsFrom" value="${esc(st.from)}"></label><label class="small muted">по <input type="date" id="rsTo" value="${esc(st.to)}"></label>
        <select id="rsAcc" aria-label="Магазин"><option value="">Усі магазини</option>${shops.map((s) => `<option value="${s.id}" ${String(s.id) === st.account ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select>
        <select id="rsWho" aria-label="Менеджер"><option value="">Усі менеджери</option></select>
      </div><div id="rsOut" aria-live="polite"><div class="card"><span class="spinner"></span> Рахую…</div></div>`;
    let seq = 0;
    const load = async () => {
      const my = ++seq;
      let d;
      try { d = await api('GET', `/api/mp/review/stats?${new URLSearchParams({ from: st.from, to: st.to, ...(st.account ? { account: st.account } : {}), ...(st.who ? { who: st.who } : {}) })}`); }
      catch (er) { if (my === seq && $('#rsOut')) $('#rsOut').innerHTML = `<div class="alert bad">${esc(er.message)}</div>`; return; }
      if (my !== seq || !$('#rsOut')) return;
      const names = [...new Set([...d.names, ...(st.who ? [st.who] : [])])];
      $('#rsWho').innerHTML = `<option value="">Усі менеджери</option>${names.map((n) => `<option ${n === st.who ? 'selected' : ''}>${esc(n)}</option>`).join('')}`;
      const t = d.total;
      const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '—');
      const kpi = (l, v, s) => `<div class="kpi"><span class="kpi-l">${l}</span><span class="kpi-v">${v}</span><span class="kpi-s muted">${s}</span></div>`;
      const viaCols = ['viber', 'telegram', 'phone', 'chat', 'manual'];
      $('#rsOut').innerHTML = `<div class="rvs-k">${kpi('Нагадали', t.clients, 'замовлень за період')}${kpi('Прийшло відгуків', t.reviews, 'за датою відгуку')}${kpi('Після нагадування', t.after, st.who ? 'зараховано менеджеру' : `${pct(t.after, t.reviews)} від усіх`)}${st.who ? '' : kpi('Без нагадування', t.self, 'покупці написали самі')}</div>
        <div class="card" style="margin-top:12px"><h3>Менеджери</h3>${d.managers.length ? `<div class="table-wrap"><table class="list"><thead><tr><th>Менеджер</th><th class="r">Нагадав</th>${viaCols.map((k) => `<th class="r">${esc(VIA[k])}</th>`).join('')}<th class="r">З них дали відгук</th><th class="r">Прийшло відгуків</th><th class="r">Середня оцінка</th></tr></thead>
          <tbody>${d.managers.map((m) => `<tr><td data-label="Менеджер"><b>${esc(m.who || 'без імені')}</b></td><td class="r" data-label="Нагадав">${m.clients}</td>${viaCols.map((k) => `<td class="r" data-label="${esc(VIA[k])}">${m.via[k] || 0}</td>`).join('')}<td class="r" data-label="З них дали відгук">${m.answered} · ${pct(m.answered, m.clients)}</td><td class="r" data-label="Прийшло відгуків"><b>${m.reviews}</b></td><td class="r" data-label="Середня оцінка">${m.avg == null ? '—' : `★ ${String(m.avg).replace('.', ',')}`}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">За цей період ще ніхто не нагадував.</p>'}
          <p class="small muted" style="margin:10px 0 0">Відгук зараховано тому, хто нагадав останнім перед його появою. «Прийшло відгуків» — за датою відгуку, навіть якщо нагадали раніше за цей період.</p></div>
        <div class="card" style="margin-top:12px"><h3>Відгуки за період</h3>${d.rows.length ? `<div class="table-wrap"><table class="list"><thead><tr><th>Дата</th><th>Замовлення</th><th>Покупець</th><th>Товар</th><th>Оцінка</th><th>Хто опрацював</th></tr></thead>
          <tbody>${d.rows.map((r) => `<tr><td data-label="Дата">${esc(dTime(r.at))}</td><td data-label="Замовлення"><span>${esc(r.order_id)}<br><span class="small muted">${esc(name.get(r.account_id) || '')}${r.known ? '' : ' · замовлення немає на порталі'}</span></span></td><td data-label="Покупець">${esc(r.customer || '—')}</td><td data-label="Товар">${esc(r.goods)}</td><td data-label="Оцінка">${r.mark ? `★ ${r.mark}` : '—'}</td>
            <td data-label="Хто опрацював">${r.ask ? `<span><b>${esc(r.ask.who || '—')}</b><br><span class="small muted">${esc(VIA[r.ask.via] || r.ask.via)} · ${esc(dTime(r.ask.at))}${r.ask.tpl ? ` · «${esc(r.ask.tpl)}»` : ''}</span></span>` : '<span class="muted">без нагадування</span>'}</td></tr>`).join('')}</tbody></table></div>${t.reviews > d.rows.length ? `<p class="small muted">Показано ${d.rows.length} з ${t.reviews}. Скоротіть період, щоб побачити решту.</p>` : ''}` : '<p class="muted">Відгуків за цей період немає.</p>'}</div>`;
    };
    $$('[data-d]').forEach((b) => (b.onclick = () => { st.days = b.dataset.d; st.to = todayKyiv(); st.from = addDays(st.to, 1 - Number(st.days)); $('#rsFrom').value = st.from; $('#rsTo').value = st.to; $$('[data-d]').forEach((x) => x.classList.toggle('on', x === b)); load(); }));
    const custom = () => { if (!$('#rsFrom').value || !$('#rsTo').value) return; st.days = ''; st.from = $('#rsFrom').value; st.to = $('#rsTo').value; $$('[data-d]').forEach((x) => x.classList.remove('on')); load(); };
    $('#rsFrom').onchange = custom; $('#rsTo').onchange = custom;
    $('#rsAcc').onchange = (e) => { st.account = e.target.value; load(); };
    $('#rsWho').onchange = (e) => { st.who = e.target.value; load(); };
    await load();
  }

  // Приклад для перегляду — вигадане замовлення.
  const SAMPLE = { o: { number: '900000101', created_at: '2026-09-18 12:30:00', total: 6900, pay_type: 'Готівкова', delivery: 'Нова Пошта', address: 'Київ, відділення № 1', ttn: '20450000000000', phone: '380500000000', items: [{ name: 'Осушувач повітря evoair ComfoDry 12', qty: 1 }] }, person: 'Прикладна Анна Іванівна', goods: '', shop: 'Ековент', reviewUrl: 'https://rozetka.com.ua/ua/evoair-comfodry-12/p000000000/comments/' };
  async function viewTemplates(sel = 0) {
    const [list, set] = await Promise.all([api('GET', '/api/mp/review/templates'), api('GET', '/api/mp/review/settings')]);
    const edit = can('market.edit');
    let t = list.find((x) => x.id === sel) || (sel < 0 ? { id: 0, name: '', text: "Добрий день, {ім'я}! ", main: 0 } : list[0]);
    main.innerHTML = `${tabsHtml('tpl')}<div class="rvt">
      <div class="card"><div class="head-row" style="margin-bottom:8px"><h3 style="margin:0">Шаблони</h3>${edit ? '<button class="btn sm" id="rtNew">+ Новий</button>' : ''}</div>
        ${list.map((x) => `<button class="rvt-i ${x.id === t.id ? 'on' : ''}" data-t="${x.id}"><b>${esc(x.name)}</b>${x.main ? ' <span class="badge ok">основний</span>' : ''}<span class="small muted">${esc(x.text.slice(0, 80))}${x.text.length > 80 ? '…' : ''}</span></button>`).join('')}
        ${can('api') ? `<label class="f small" style="margin-top:14px"><span>Пропонувати нагадати через, днів після отримання</span><input type="number" min="0" max="60" id="rtDays" value="${esc(set.days)}"></label>` : ''}</div>
      <div class="card"><div class="form-stack">
        <label class="f"><span>Назва шаблону</span><input id="rtName" maxlength="60" value="${esc(t.name)}" placeholder="Напр. Давнє замовлення" ${edit ? '' : 'readonly'}></label>
        <label class="f"><span>Текст повідомлення</span><textarea id="rtText" rows="8" maxlength="1000" ${edit ? '' : 'readonly'}>${esc(t.text)}</textarea></label>
        ${edit ? `<div><div class="small muted" style="margin-bottom:6px">Поставте курсор у текст і натисніть, що вставити із замовлення:</div><div class="rvt-v">${Object.keys(VARS).map((k) => `<button type="button" class="chip" data-v="${esc(k)}">${esc(k.slice(1, -1))}</button>`).join('')}</div></div>` : ''}
        <div><div class="small muted" style="margin-bottom:6px">Як побачить покупець (приклад):</div><div class="rvt-p" id="rtPrev"></div><div id="rtBad" role="alert"></div></div>
        ${edit ? `<div class="btn-row"><button class="btn primary" id="rtSave">Зберегти</button>${t.main ? '' : '<button class="btn" id="rtMain">Зберегти як основний</button>'}${t.id && list.length > 1 ? '<button class="btn danger" id="rtDel">Видалити</button>' : ''}</div>` : ''}
        ${t.updated_by ? `<div class="small muted">Останні зміни: ${esc(t.updated_by)}, ${esc(dDay(t.updated_at))}</div>` : ''}
        <div class="small muted">Просимо саме чесний відгук, без подарунків і знижок за нього: за накручені відгуки Розетка накладає санкції.</div></div></div></div>`;
    const text = $('#rtText');
    const dirty = () => edit && (text.value !== t.text || $('#rtName').value !== t.name);
    const leave = async () => !dirty() || confirmDanger('Не зберігати зміни?', `Зміни в шаблоні «${esc($('#rtName').value || 'без назви')}» зникнуть.`, 'Не зберігати');
    const prev = () => {
      $('#rtPrev').textContent = fillTemplate(text.value, { ...SAMPLE, user: userName() });
      const bad = unknownVars(text.value);
      $('#rtBad').innerHTML = bad.length ? `<div class="alert warn small" style="margin-top:6px">Невідома вставка: ${bad.map(esc).join(', ')}. Покупець побачить її як є — виберіть вставку з кнопок.</div>` : '';
    };
    prev();
    $$('[data-t]').forEach((b) => (b.onclick = async () => { if (await leave()) viewTemplates(Number(b.dataset.t)); }));
    if ($('#rtDays')) $('#rtDays').onchange = async (e) => { try { await api('PUT', '/api/mp/review/settings', { days: Number(e.target.value) }); toast('Збережено'); } catch (er) { toast(er.message, true); } };
    if (!edit) return;
    text.oninput = prev;
    $$('[data-v]').forEach((b) => (b.onclick = () => { text.setRangeText(b.dataset.v, text.selectionStart, text.selectionEnd, 'end'); text.focus(); prev(); }));
    $('#rtNew').onclick = async () => { if (await leave()) { await viewTemplates(-1); $('#rtName').focus(); } };
    const save = async (main_) => {
      try {
        const body = { name: $('#rtName').value, text: text.value, ...(main_ ? { main: true } : {}) };
        const r = t.id ? await api('PUT', `/api/mp/review/templates/${t.id}`, body) : await api('POST', '/api/mp/review/templates', body);
        toast('Шаблон збережено'); await viewTemplates(r.id);
      } catch (er) { toast(er.message, true); }
    };
    $('#rtSave').onclick = () => save(false);
    if ($('#rtMain')) $('#rtMain').onclick = () => save(true);
    if ($('#rtDel')) $('#rtDel').onclick = async () => {
      if (!await confirmDanger('Видалити шаблон?', `«${esc(t.name)}» зникне для всіх менеджерів.`, 'Видалити')) return;
      try { await api('DELETE', `/api/mp/review/templates/${t.id}`); toast('Видалено'); await viewTemplates(); } catch (er) { toast(er.message, true); }
    };
  }
  return { askModal, importModal, view };
}
