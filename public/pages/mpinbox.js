// Маркетплейси → «Покупці»: переписка й відгуки з кабінету Розетки (як у кабінеті: переписка з клієнтами по замовленнях і по товарах,
// відгуки й питання про товари, відгуки про магазин, переписка з ROZETKA) — з порадою ШІ. Відповідь надсилає менеджер.
import { esc } from '../invoice.js';
import { $, $$, main, api, toast, modal, fmtDateTime, setTabBadge } from '../core/ui.js';
import { rzWho, wireRzWho } from './rzme.js';

const KINDS = [
  { k: 'order', sec: 'Переписка з клієнтами', t: 'По замовленнях', ico: '💬', title: 'Переписка по замовленнях', hint: 'чати покупців щодо їхніх замовлень' },
  { k: 'item', t: 'По товарах', ico: '🛒', title: 'Переписка по товарах', hint: 'приватно — бачить лише покупець' },
  { k: 'review', sec: 'Відгуки', t: 'Відгуки про товари', ico: '⭐', title: 'Відгуки про товари', hint: 'відповідь публічна', pub: true },
  { k: 'question', t: 'Питання про товари', ico: '❓', title: 'Питання про товари', hint: 'публічні, на сторінці товару', pub: true },
  { k: 'shop', t: 'Відгуки про магазин', ico: '🏪', title: 'Відгуки про магазин', hint: 'відповідь публічна', pub: true },
  { k: 'support', sec: 'Розетка', t: 'Переписка з ROZETKA', ico: '🛟', title: 'Переписка з ROZETKA', hint: 'звернення до підтримки Розетки' },
];
const KIND = Object.fromEntries(KINDS.map((x) => [x.k, x]));
const FILTERS = [['wait', 'Без відповіді'], ['asked', 'Запит до ШІ'], ['ai', 'Є чернетка ШІ'], ['human', 'Потрібна людина'], ['done', 'Відповіли'], ['all', 'Усі']];
const FLAG_UA = { contacts: 'є контакти чи стороннє посилання — Розетка не пропустить', discount: 'знижка', return: 'повернення', damage: 'пошкодження', complaint: 'скарга', unknown: 'немає даних у картці' };
// статуси відгуків / питань Розетки — людською мовою (опубліковані не показуємо)
const RZ_ST = { active: '', auto_activated: '', unapproved: 'на модерації Розетки', postponed: 'відкладено Розеткою', locked: 'заблоковано Розеткою', locked_by_word: 'заблоковано Розеткою',
  locked_by_complaint: 'заблоковано за скаргою', locked_by_complaint_auto: 'заблоковано за скаргою', locked_by_ip: 'заблоковано Розеткою', new: 'новий', waits_for_approve: 'на модерації Розетки', locked_by_badwords: 'заблоковано Розеткою' };
const rzSt = (s) => (s in RZ_ST ? RZ_ST[s] : s);
const dt = (s) => String(s || '').slice(0, 16).replace(/^(\d{4})-(\d{2})-(\d{2})/, '$3.$2.$1');
const stars = (n) => (n ? `<span class="ib-stars">${'★'.repeat(n)}<span>${'★'.repeat(5 - n)}</span></span>` : '');
const kyivMs = () => Date.parse(`${new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(new Date()).replace(' ', 'T')}Z`);
const waitTxt = (at) => {
  const min = Math.round((kyivMs() - Date.parse(`${String(at).slice(0, 19).replace(' ', 'T')}Z`)) / 60e3);
  if (!Number.isFinite(min) || min < 0) return '';
  return min < 60 ? `${min} хв` : min < 1440 ? `${Math.floor(min / 60)} год ${min % 60} хв` : `${Math.floor(min / 1440)} дн`;
};
// Розетка не пропускає контакти й сторонні посилання (номер ТТН і посилання на товари Розетки — можна) — та сама перевірка, що на сервері.
const FORBIDDEN = /(https?:\/\/|www\.|t\.me\/|viber:|[\w.+-]+@[\w-]+\.[a-z]{2,}|@[a-z0-9_]{3,}|\b[a-z0-9-]+\.(com|ua|net|org|me|shop|store|info)\b|(?<!\d)(\+?38[\s-]?)?\(?0\d{2}\)?[\s-]?\d{3}[\s-]?\d{2}[\s-]?\d{2}(?!\d))/i;
const RZ_LINK = /(?<![\w@./-])(?:https?:\/\/)?(?:[a-z0-9-]+\.)*rozetka\.com\.ua(?![\w-]|\.\w)(?:[/?#]\S*)?/gi;
const forbidden = (text) => FORBIDDEN.test(String(text || '').replace(RZ_LINK, ' '));

export function createMpInboxPage({ can }) {
  const state = { kind: 'question', f: 'wait', q: '', account: '', sel: '' };
  let counts = null;

  const badge = (c) => Object.values(c?.kinds || {}).reduce((a, x) => a + (x.wait || 0), 0);
  async function loadCounts() {
    counts = await api('GET', '/api/mp/inbox/counts');
    setTabBadge('mpinbox', badge(counts));
    return counts;
  }

  async function viewInbox(kind = '') {
    if (KIND[kind]) state.kind = kind;
    await loadCounts();
    const shops = counts.shops || [];
    if (!shops.length) {
      main.innerHTML = '<div class="card empty"><div class="big">Магазинів Розетки ще не підключено</div>Додайте магазин у «Налаштування → Доставка».</div>';
      return;
    }
    const firstRun = shops.some((s) => s.active && !s.synced);
    main.innerHTML = `
      <div class="mp-top">
        <nav class="f-chips" aria-label="Магазини">
          <button class="chip ${state.account ? '' : 'on'}" data-acc="">Усі магазини</button>
          ${shops.map((s) => `<button class="chip ${String(state.account) === String(s.id) ? 'on' : ''}" data-acc="${s.id}">${esc(s.name)}${s.error ? ' ⚠️' : ''}</button>`).join('')}
        </nav>
        <span class="small muted" id="ibAiInfo"></span>
        ${can('market.edit') ? '<button class="btn sm" id="ibSync">Оновити зараз</button>' : ''}
        <button class="btn sm" id="ibAiSet">✦ ШІ-помічник</button>
      </div>
      ${shops.filter((s) => s.error).map((s) => `<div class="alert warn small" style="margin-bottom:8px">«${esc(s.name)}»: не вдалося оновити — ${esc(s.error)}. Перевірте, що в користувача API в кабінеті Розетки є права на переписку й відгуки.</div>`).join('')}
      ${firstRun ? '<div class="small muted" style="margin-bottom:8px">⏳ Перше завантаження з Розетки — звернення за 30 днів з\'являться за кілька хвилин.</div>' : ''}
      <div class="ib-shell">
        <nav class="ib-nav" id="ibNav" aria-label="Розділи"></nav>
        <section class="ib-col" aria-label="Звернення">
          <div class="ib-head">
            <h2 id="ibTitle"></h2>
            <div class="f-chips" id="ibF"></div>
            <input type="search" id="ibQ" placeholder="Пошук: покупець, товар, текст, № замовлення" value="${esc(state.q)}">
          </div>
          <div class="ib-list" id="ibList"><div class="mp-empty"><span class="spinner"></span> Завантажую…</div></div>
        </section>
        <section class="ib-det" id="ibDet" aria-label="Звернення"><div class="ib-empty muted">Оберіть звернення зліва</div></section>
      </div>`;
    renderNav();
    aiInfo();
    $$('[data-acc]').forEach((b) => (b.onclick = () => { state.account = b.dataset.acc; state.sel = ''; viewInbox(); }));
    if ($('#ibSync')) $('#ibSync').onclick = async (e) => {
      e.target.disabled = true;
      try { await api('POST', '/api/mp/inbox/sync'); toast('Оновлено'); await loadCounts(); renderNav(); load(); } catch (err) { toast(err.message, true); } finally { e.target.disabled = false; }
    };
    $('#ibAiSet').onclick = aiSettings;
    let t = 0;
    $('#ibQ').oninput = (e) => { clearTimeout(t); t = setTimeout(() => { state.q = e.target.value.trim(); load(); }, 300); };
    load();
  }

  function aiInfo() {
    const el = $('#ibAiInfo');
    if (!el || !counts) return;
    el.textContent = !counts.ai_on ? 'Чернетки ШІ вимкнено' : `✦ Чернетки ШІ — за запитом (кнопка у зверненні), готові за ~${counts.ai_every} хв у робочий час${counts.ai_seen ? ` · ШІ перевіряв ${dt(counts.ai_seen)}` : ''}`;
  }

  function renderNav() {
    const k = counts.kinds;
    const aiN = Object.values(k).reduce((a, x) => a + x.ai, 0);
    $('#ibNav').innerHTML = KINDS.map((x) => `${x.sec ? `<div class="ib-sec">${esc(x.sec)}</div>` : ''}
      <button type="button" class="ib-it ${state.kind === x.k ? 'on' : ''}" data-kind="${x.k}"><span>${x.ico} ${esc(x.t)}</span>${k[x.k]?.wait ? `<span class="ib-pill">${k[x.k].wait}</span>` : ''}</button>`).join('')
      + `<div class="ib-ainote">Готових чернеток ШІ: <b>${aiN}</b></div>`;
    $$('[data-kind]', $('#ibNav')).forEach((b) => (b.onclick = () => { state.kind = b.dataset.kind; state.sel = ''; state.f = 'wait'; location.hash = `#/mpinbox/${state.kind}`; }));
  }

  async function load() {
    const K = KIND[state.kind];
    $('#ibTitle').innerHTML = `${esc(K.title)} <span class="small muted">${esc(K.hint)}</span>`;
    const qs = new URLSearchParams({ kind: state.kind, f: state.f, ...(state.account ? { account: state.account } : {}), ...(state.q ? { q: state.q } : {}) });
    let d;
    try { d = await api('GET', `/api/mp/inbox?${qs}`); } catch (e) { $('#ibList').innerHTML = `<div class="alert warn">${esc(e.message)}</div>`; return; }
    $('#ibF').innerHTML = FILTERS.map(([k, t]) => `<button class="chip ${state.f === k ? 'on' : ''}" data-f="${k}">${t}${d.counts[k] ? ` <b>${d.counts[k]}</b>` : ''}</button>`).join('');
    $$('[data-f]').forEach((b) => (b.onclick = () => { state.f = b.dataset.f; load(); }));
    // запит до ШІ для кількох одразу: звернення «без відповіді» у списку, де ще немає пропозиції чи запиту
    const askable = d.rows.filter((r) => r.state === 'wait' && !r.ai && !r.ai_ask).slice(0, 30);
    if (can('market.edit') && counts?.ai_on && askable.length > 1) {
      $('#ibF').insertAdjacentHTML('beforeend', `<button class="btn sm" id="ibAskAll" title="ШІ напише чернетки відповідей для звернень у списку без чернетки (до 30)">✦ Чернетки ШІ для ${askable.length}</button>`);
      $('#ibAskAll').onclick = async (e) => {
        e.target.disabled = true;
        try {
          const r = await api('POST', '/api/mp/inbox/ai-ask-many', { items: askable.map((x) => ({ account: x.account, kind: x.kind, id: x.id })) });
          toast(`Запит надіслано: ${r.n}. Чернетки з'являться в зверненнях за ~${counts.ai_every} хв`);
          load();
        } catch (err) { toast(err.message, true); e.target.disabled = false; }
      };
    }
    if (!d.rows.length) {
      $('#ibList').innerHTML = `<div class="mp-empty muted">${state.f === 'wait' ? 'Усі звернення опрацьовано 🎉' : 'Нічого немає'}</div>`;
      $('#ibDet').innerHTML = '<div class="ib-empty muted">Оберіть звернення зліва</div>';
      return;
    }
    const key = (r) => `${r.account}:${r.kind}:${r.id}`;
    $('#ibList').innerHTML = d.rows.map((r) => {
      const tags = [];
      if (r.state === 'wait') {
        if (r.ai?.human) tags.push('<span class="ib-tag bad">⚑ Потрібна людина</span>');
        else if (r.ai_ask) tags.push('<span class="ib-tag ai">✦ ШІ готує чернетку</span>');
        else if (r.ai) tags.push('<span class="ib-tag ai">✦ Чернетка ШІ готова</span>');
        const w = waitTxt(r.buyer_at);
        if (w) tags.push(`<span class="ib-tag wait">чекає ${w}</span>`);
      } else if (r.state === 'skip') tags.push(`<span class="ib-tag grey">без відповіді${r.skip?.by ? ` · ${esc(r.skip.by)}` : ''}</span>`);
      else tags.push(`<span class="ib-tag ok">✓ Відповіли${r.sent?.by ? ` · ${esc(r.sent.by)}` : ''}</span>`);
      if (r.rz_status && ['question', 'review', 'shop', 'support'].includes(r.kind) && rzSt(r.rz_status)) tags.push(`<span class="ib-tag grey">${esc(rzSt(r.rz_status))}</span>`);
      const head = r.kind === 'support' ? (r.subject || 'Звернення') : r.item_name || (r.order_id ? `Замовлення №${r.order_id}` : r.subject || '—');
      const who = r.kind === 'support' ? `Тікет №${r.id}` : `${r.author || 'Покупець'}${r.order_id && r.kind !== 'order' ? ` · №${r.order_id}` : ''}${r.kind === 'order' ? ` · №${r.order_id}` : ''}`;
      return `<button type="button" class="ib-row ${state.sel === key(r) ? 'on' : ''}" data-row="${esc(key(r))}">
        <div class="r1"><span>${esc(who)} ${stars(r.mark)}</span><span>${esc(dt(r.buyer_at || r.created_at))}</span></div>
        <div class="r2">${esc(head)}</div>
        <div class="r3">${esc(r.last_text)}</div>
        <div class="ib-tags">${tags.join('')}</div></button>`;
    }).join('');
    $$('[data-row]').forEach((b) => (b.onclick = () => { state.sel = b.dataset.row; $$('[data-row]').forEach((x) => x.classList.toggle('on', x === b)); openOne(); }));
    if (!state.sel || !d.rows.some((r) => key(r) === state.sel)) state.sel = key(d.rows[0]);
    $$('[data-row]').forEach((x) => x.classList.toggle('on', x.dataset.row === state.sel));
    openOne();
  }

  async function openOne() {
    const [account, kind, ...rest] = state.sel.split(':');
    const id = rest.join(':');
    const det = $('#ibDet');
    det.innerHTML = '<div class="ib-empty"><span class="spinner"></span></div>';
    let r;
    try { r = await api('GET', `/api/mp/inbox/one?${new URLSearchParams({ account, kind, id })}`); } catch (e) { det.innerHTML = `<div class="alert warn">${esc(e.message)}</div>`; return; }
    const K = KIND[r.kind];
    const o = r.order;
    const it = r.item;
    const meta = [];
    if (r.shop) meta.push(esc(r.shop));
    if (o) meta.push(`Замовлення №${esc(o.id)} · ${esc(o.status_name || '')}`, o.ttn ? `ТТН ${esc(o.ttn)}` : '', o.total ? `${Number(o.total).toLocaleString('uk-UA')} ₴` : '');
    else if (r.order_id) meta.push(`Замовлення №${esc(r.order_id)}`);
    if (it?.article) meta.push(`Артикул ${esc(it.article)}`);
    if (it?.url) meta.push(`<a href="${esc(it.url)}" target="_blank" rel="noopener">Товар на Розетці ↗</a>`);
    if (o) meta.push(`<a href="#/mprz/${esc(r.account)}">Замовлення магазину</a>`);
    if (r.rz_status && r.kind !== 'order' && r.kind !== 'item' && rzSt(r.rz_status)) meta.push(`Статус: ${esc(rzSt(r.rz_status))}`);
    const title = r.kind === 'support' ? `Тікет №${r.id}${r.subject ? ` · ${r.subject}` : ''}` : r.item_name || (o?.items?.[0]?.name) || (r.order_id ? `Замовлення №${r.order_id}` : r.subject || 'Звернення');
    const ex = r.extra || {};
    const ph = it?.photo || ex.photo;
    const photo = ph ? `<img src="${esc(ph)}" alt="" class="ib-ph">` : `<div class="ib-ph">${K.ico}</div>`;
    if (!it?.article && ex.article) meta.push(`Артикул ${esc(ex.article)}`);
    if (ex.stock !== null && ex.stock !== undefined) meta.push(ex.stock > 0 ? `На Розетці в наявності: ${ex.stock}` : '<b>Немає в наявності на Розетці</b>');
    if (!it?.url && ex.url) meta.push(`<a href="${esc(ex.url)}" target="_blank" rel="noopener">Товар на Розетці ↗</a>`);
    const reviewHead = (r.kind === 'review' || r.kind === 'shop') ? `<div class="ib-review"><b>${esc(r.author || 'Покупець')}</b> ${stars(r.mark)} · ${esc(dt(r.created_at))}${ex.buyer ? ' · <span class="ib-tag info">купив на Розетці</span>' : ''}
      ${ex.areas?.length ? `<div class="ib-areas">${ex.areas.map((a) => `<span class="${a.bad ? 'bad' : ''}">${esc(a.t)}: ${esc(a.v || '—')}</span>`).join('')}</div>` : ''}</div>` : '';
    const msgs = (r.msgs || []).map((m, i) => {
      if (i === 0 && (r.kind === 'review' || r.kind === 'shop')) return `<div class="ib-msg">${esc(m.text).replace(/\n/g, '<br>')}</div>`;
      const who = m.who === 'shop' ? `Ековент${m.by ? ` · ${m.by}` : ''}` : m.who === 'rz' ? 'ROZETKA · підтримка' : r.author || 'Покупець';
      return `<div class="ib-msg ${m.who === 'shop' ? 'me' : m.who === 'rz' ? 'rz' : ''}"><div class="who">${esc(who)} · ${esc(dt(m.at))}</div>${esc(m.text).replace(/\n/g, '<br>')}</div>`;
    }).join('');
    const canEdit = can('market.edit');
    const ai = r.ai;
    const note = ai?.note || {};
    const flags = (ai?.flags || []).map((f) => `<span class="ib-tag bad">⚑ ${esc(FLAG_UA[f] || f)}</span>`).join('');
    const pubNote = K.pub ? ' · <b>публічна відповідь — її побачать усі покупці</b>' : '';
    // Блок «Чернетка ШІ» — завжди під полем відповіді (поки звернення чекає відповіді):
    // порожній → кнопка «Написати чернетку»; запит → «ШІ пише…»; готово → текст і «Підтвердити й надіслати» / «Змінити» / «Інший варіант»
    const draftHead = (extra = '') => `<div class="ib-aih"><b>✦ Чернетка ШІ</b>${extra}${pubNote}${note.confidence && ai ? `<span class="sp">впевненість: ${esc(note.confidence)}</span>` : ''}</div>`;
    let aiBox = '';
    if (r.state === 'wait' && !counts?.ai_on && !ai) aiBox = `<div class="ib-ai" id="ibDraft">${draftHead()}<div class="ib-draft muted">Чернетки ШІ вимкнено в «✦ ШІ-помічник».</div></div>`;
    else if (r.state === 'wait' && r.ai_ask) aiBox = `<div class="ib-ai" id="ibDraft">${draftHead()}
      <div class="ib-draft ib-writing">✦ ШІ пише чернетку… (${esc(r.ai_ask)}). З'явиться тут приблизно за ${counts?.ai_every || 10} хв у робочий час — сторінку можна не оновлювати.</div>
      ${canEdit ? '<div class="ib-act ib-dact"><button class="btn ghost" id="ibAskCancel">Скасувати запит</button></div>' : ''}</div>`;
    else if (r.state === 'wait' && ai) aiBox = `
      <div class="ib-ai" id="ibDraft">
        ${draftHead(` · ${esc(dt(ai.at))}`)}
        ${ai.human ? `<div class="ib-human"><b>⚑ Потрібна людина.</b> ${esc(note.todo || 'ШІ радить відповісти особисто.')}</div>` : ''}
        ${ai.text ? `<div class="ib-draft">${esc(ai.text).replace(/\n/g, '<br>')}</div>` : '<div class="ib-draft muted">ШІ не пропонує тексту — відповідь краще написати самостійно.</div>'}
        ${note.summary || (note.todo && !ai.human) ? `<div class="ib-why">${note.summary ? `<div><b>Суть:</b> ${esc(note.summary)}</div>` : ''}${note.todo && !ai.human ? `<div><b>Що зробити:</b> ${esc(note.todo)}</div>` : ''}</div>` : ''}
        ${note.sources?.length ? `<div class="ib-why"><b>На чому ґрунтується:</b>${note.sources.map((s) => `<div>📄 ${esc(s)}</div>`).join('')}</div>` : ''}
        ${flags ? `<div class="ib-flags">${flags}</div>` : ''}
        ${canEdit ? `<div class="ib-act ib-dact">
          ${ai.text ? `<button class="btn primary" id="ibOk">✓ Підтвердити й ${K.pub ? 'опублікувати' : 'надіслати'}</button>
          <button class="btn" id="ibUse">✎ Змінити</button>` : ''}
          ${counts?.ai_on ? '<button class="btn ghost" id="ibAsk">↻ Інший варіант</button>' : ''}
          <span class="small" id="ibOkChk"></span>
        </div>` : ''}
      </div>`;
    else if (r.state === 'wait') aiBox = `<div class="ib-ai ib-ai-empty" id="ibDraft">${draftHead()}
      <div class="ib-draft muted">${r.ai_old ? 'Попередня чернетка була до нового повідомлення покупця. ' : ''}ШІ напише тут чернетку відповіді — ви її підтвердите й надішлете або зміните.</div>
      ${canEdit ? '<div class="ib-act ib-dact"><button class="btn ib-askbtn" id="ibAsk">✦ Написати чернетку</button></div>' : ''}</div>`;
    const editor = r.state === 'wait' && canEdit ? `
      <div class="ib-edit">
        <textarea id="ibText" rows="5" placeholder="${r.kind === 'support' ? 'Відповідь Розетці' : K.pub ? 'Публічна відповідь (бачать усі покупці)' : 'Відповідь покупцю'}${ai?.text ? ' — або підтвердьте чернетку ШІ нижче' : ''}"></textarea>
        <div class="ib-chk small" id="ibChk"></div>
        <div class="ib-act">
          <button class="btn primary" id="ibSend">${K.pub ? 'Опублікувати відповідь' : 'Надіслати в Розетку'}</button>
          <button class="btn ghost" id="ibSkip">Не потрібна відповідь</button>
          <span class="small muted" id="ibWho"></span>
        </div>
      </div>` : r.state === 'skip' && canEdit ? `<div class="ib-act"><span class="muted small">Позначено «без відповіді»${r.skip?.by ? ` · ${esc(r.skip.by)}` : ''}</span><button class="btn sm" id="ibUnskip">Повернути в «Без відповіді»</button></div>`
      : r.sent ? `<div class="small muted">Відповів ${esc(r.sent.by)} · ${esc(dt(r.sent.at))}${r.sent.ai === 1 ? ' · чернетка ШІ без змін' : r.sent.ai === 2 ? ' · чернетка ШІ зі змінами' : ''}</div>` : '';
    det.innerHTML = `
      <div class="ib-dhead">${photo}<div><h3>${esc(title)}</h3><div class="ib-meta">${meta.filter(Boolean).join('<span>·</span>')}</div></div></div>
      <div class="ib-dbody">${reviewHead}${msgs}${editor}${aiBox}</div>`;
    if (!$('#ibText')) { if ($('#ibUnskip')) $('#ibUnskip').onclick = () => act('/api/mp/inbox/skip', { undo: 1 }); return; }
    rzWho(r.account).then((h) => { if ($('#ibWho')) { $('#ibWho').innerHTML = h; wireRzWho(det); } }).catch(() => {});
    const check = () => {
      const v = $('#ibText').value;
      const bad = r.kind !== 'support' && forbidden(v);
      $('#ibChk').innerHTML = bad ? '<span class="ib-tag bad">⚑ Приберіть телефони, e-mail чи сторонні посилання — Розетка таку відповідь не пропустить (посилання на товари Розетки — можна)</span>'
        : v.trim() ? `<span class="muted">${v.length} символів${K.pub ? ' · Розетка перевіряє відповідь на модерації' : ''}</span>` : '';
      $('#ibSend').disabled = bad || !v.trim();
    };
    $('#ibText').oninput = check;
    check();
    const body = { account: r.account, kind: r.kind, id: r.id };
    async function act(url, extra, msg) {
      try { await api('POST', url, { ...body, ...extra }); if (msg) toast(msg); await loadCounts(); renderNav(); load(); } catch (e) { toast(e.message, true); }
    }
    async function send(btn, text) {
      btn.disabled = true;
      try {
        await api('POST', '/api/mp/inbox/send', { ...body, text });
        toast(K.pub ? 'Відповідь надіслано — Розетка опублікує її після модерації' : 'Надіслано в Розетку');
        await loadCounts(); renderNav(); load();
      } catch (err) { toast(err.message, true); btn.disabled = false; }
    }
    $('#ibSend').onclick = (e) => send(e.target, $('#ibText').value.trim());
    if ($('#ibOk')) {
      const bad = r.kind !== 'support' && forbidden(ai.text);
      if (bad) { $('#ibOk').disabled = true; $('#ibOkChk').innerHTML = '<span class="ib-tag bad">⚑ У чернетці є телефон, e-mail чи стороннє посилання — натисніть «Змінити» і приберіть</span>'; }
      $('#ibOk').onclick = (e) => send(e.target, ai.text.trim());
      $('#ibUse').onclick = () => {
        const t = $('#ibText');
        if (t.value.trim() && t.value.trim() !== ai.text.trim() && !confirm('Замінити ваш текст у полі відповіді чернеткою ШІ?')) return;
        t.value = ai.text;
        check();
        t.focus();
        t.scrollIntoView({ block: 'center', behavior: 'smooth' });
      };
    }
    $('#ibSkip').onclick = () => act('/api/mp/inbox/skip', {}, 'Позначено: відповідь не потрібна');
    if ($('#ibAskCancel')) $('#ibAskCancel').onclick = () => act('/api/mp/inbox/ai-ask', { cancel: 1 }, 'Запит скасовано');
    // запит висить — раз на 30 с тихо перевіряємо, чи готова чернетка (поки відкрите це звернення і поле не правили)
    if (r.ai_ask) {
      const sel = state.sel;
      const typed = $('#ibText').value;
      const same = () => state.sel === sel && $('#ibText') && $('#ibText').value === typed;
      setTimeout(async function poll() {
        if (!same()) return;
        const n = await api('GET', `/api/mp/inbox/one?${new URLSearchParams({ account: r.account, kind: r.kind, id: r.id })}`).catch(() => null);
        if (!same()) return;
        if (n && !n.ai_ask) { await loadCounts(); renderNav(); load(); return; }
        setTimeout(poll, 30e3);
      }, 30e3);
    }
    if ($('#ibAsk')) $('#ibAsk').onclick = () => {
      const m = modal(ai ? 'Інший варіант від ШІ' : 'Чернетка від ШІ', `<p class="small muted" style="margin-top:0">ШІ підготує ${ai ? 'новий варіант' : 'чернетку відповіді'} приблизно за ${counts.ai_every} хв у робочий час — вона з'явиться в блоці «Чернетка ШІ» під полем відповіді.</p>
        <label class="small">${ai ? 'Що змінити' : 'Побажання'} (необов'язково)<input id="ibAskT" placeholder="коротше, офіційніше, додати про гарантію…" style="width:100%"></label>`,
      { footer: '<button class="btn" data-close>Скасувати</button><button class="btn primary" id="ibAskGo">Попросити</button>', focus: '#ibAskT' });
      $('#ibAskGo', m.el).onclick = async () => { await act('/api/mp/inbox/ai-ask', { ask: $('#ibAskT', m.el).value.trim() || (ai ? 'інший варіант' : '') }, 'Запит до ШІ надіслано'); m.close(); };
    };
  }

  async function aiSettings() {
    const d = await api('GET', '/api/mp/inbox/ai-settings');
    const s = d.settings;
    const st = d.stats;
    const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '—');
    const admin = can('api');
    const dis = admin ? '' : 'disabled';
    const m = modal('✦ ШІ-помічник', `
      <div class="ib-kpi"><div><b>${st.sent}</b>відповідей за 30 днів</div><div><b>${pct(st.with_ai, st.sent)}</b>з порадою ШІ</div><div><b>${pct(st.as_is, st.with_ai)}</b>порад без змін</div>
        <div><b>${st.avg_min === null ? '—' : st.avg_min < 60 ? `${st.avg_min} хв` : `${Math.round(st.avg_min / 60)} год`}</b>сер. час відповіді</div><div><b>${st.late}</b>чекають понад 2 год</div></div>
      <p class="small muted">ШІ (Claude через конектор порталу) у робочий час бере звернення без поради, дивиться картку товару, замовлення, ТТН і попередні відповіді й записує чернетку. Надсилає завжди менеджер. ${d.seen ? `Остання перевірка: ${esc(dt(d.seen))}.` : 'ШІ ще не перевіряв.'}</p>
      <div class="ib-set">
        <label>Поради ШІ</label><select id="aiOn" ${dis}><option value="1" ${s.on ? 'selected' : ''}>Увімкнено</option><option value="0" ${s.on ? '' : 'selected'}>Вимкнено</option></select>
        <label>Звертання й тон</label><textarea id="aiTone" rows="2" ${dis}>${esc(s.tone)}</textarea>
        <label>Підпис</label><input id="aiSign" value="${esc(s.sign)}" placeholder="напр. «Команда Ековент»" ${dis}>
        <label>Правила магазину для ШІ</label><textarea id="aiRules" rows="5" placeholder="Гарантія, строки відправки, повернення, оплата, що є в комплекті…" ${dis}>${esc(s.rules)}</textarea>
        <label>Що завжди віддавати людині</label><textarea id="aiHuman" rows="2" ${dis}>${esc(s.human)}</textarea>
      </div>
      ${admin ? '' : '<p class="small muted">Змінювати налаштування може адміністратор.</p>'}`, {
      wide: true,
      footer: admin ? '<button class="btn" data-close>Скасувати</button><button class="btn primary" id="aiSave">Зберегти</button>' : '<button class="btn" data-close>Закрити</button>',
    });
    if (!admin) return;
    $('#aiSave', m.el).onclick = async () => {
      try {
        await api('PUT', '/api/mp/inbox/ai-settings', { on: $('#aiOn', m.el).value === '1', tone: $('#aiTone', m.el).value,
          sign: $('#aiSign', m.el).value, rules: $('#aiRules', m.el).value, human: $('#aiHuman', m.el).value });
        toast('Збережено'); m.close(); await loadCounts(); aiInfo();
      } catch (e) { toast(e.message, true); }
    };
  }

  return { viewInbox, loadCounts };
}
