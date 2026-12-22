// Рітейл → Розетка: «Відгуки й питання» — коментарі до товарів з кабінету постачальника (файл Excel, бо API Розетка для них не дає).
// Відповідь готуємо тут (сам менеджер або чернетка ШІ), надсилає менеджер у кабінеті Розетки. Після наступного файлу — «Відповіли».
import { esc } from '../invoice.js';
import { $, $$, main, api, toast, modal, fmtDateTime, setTabBadge } from '../core/ui.js';
import { readXlsx } from '../core/xlsx.js';
import { copyText } from './retail.js';

const CABINET = 'https://cabinet-supplier.rozetka.com.ua/comment/comment';
const FILTERS = [['wait', 'Без відповіді'], ['low', 'Оцінка 1–3'], ['done', 'Відповіли'], ['skip', 'Не потрібна'], ['all', 'Усі']];
const inF = (r, k) => (k === 'all' ? true : k === 'low' ? r.mark > 0 && r.mark <= 3 : r.state === k);
const dt = (s) => (s ? `${s.slice(8, 10)}.${s.slice(5, 7)}.${s.slice(0, 4)}, ${s.slice(11, 16)}` : '');
const stars = (n) => (n ? `<span class="rzc-stars" role="img" aria-label="Оцінка ${n} з 5">${'★'.repeat(n)}<span>${'★'.repeat(5 - n)}</span></span>` : '');
const kindB = (r) => `<span class="badge ${r.kind === 'question' ? 'info' : ''}">${r.kind === 'question' ? 'Питання' : 'Відгук'}</span>`;
// Час у файлі — київський; «зараз» беремо теж за Києвом.
const waitText = (s) => {
  if (!s) return '';
  const now = new Date().toLocaleString('sv-SE', { timeZone: 'Europe/Kyiv' });
  const h = Math.max(0, Math.floor((Date.parse(`${now.replace(' ', 'T')}Z`) - Date.parse(`${s.replace(' ', 'T')}Z`)) / 36e5));
  return h < 24 ? `чекає ${h || 1} год` : `чекає ${Math.floor(h / 24)} дн.`;
};

export function createRzCommentsPage(ctx) {
  const can = (p) => (ctx.can ? ctx.can(p) : true);
  let f = 'wait', kind = '', cur = '', open = false, data = null, timer = 0;
  const here = () => String(location.hash).startsWith('#/rzcomments');

  async function view() {
    data = await api('GET', '/api/rzs/comments');
    if (!here()) return;
    draw();
  }
  function draw() {
    const all = data.rows || [], edit = can('retail.edit');
    const n = (k) => all.filter((r) => inF(r, k)).length;
    const list = all.filter((r) => inF(r, f) && (!kind || r.kind === kind));
    if (!list.some((r) => r.id === cur)) { cur = list[0]?.id || ''; open = false; }
    const r = list.find((x) => x.id === cur);
    setTabBadge('rzcomments', n('wait'));
    const s = data.stats || {};
    main.innerHTML = `
      <div class="head-row"><h2>Розетка: відгуки й питання</h2><div class="btn-row"><span class="small muted">${data.file ? `Файл від ${esc(fmtDateTime(data.file.at))}${data.file.by ? `, ${esc(data.file.by)}` : ''}` : 'Файл ще не завантажували'}</span>${edit ? '<button class="btn primary" id="rcImp">Завантажити файл</button>' : ''}</div></div>
      ${all.length ? `<div class="rzc-stats"><span><b>${n('wait')}</b> без відповіді</span>${s.mark ? `<span><b>${String(s.mark).replace('.', ',')}</b> середня оцінка за 30 днів</span>` : ''}${s.hours != null ? `<span>Зазвичай відповідаємо за <b>${s.hours || 1} год</b></span>` : ''}</div>
      <div class="rzn-bar"><div class="rzn-chips">${FILTERS.filter(([k]) => k !== 'skip' || n(k)).map(([k, t]) => `<button class="chip${f === k ? ' on' : ''}" data-rf="${k}" aria-pressed="${f === k}">${t} · ${n(k)}</button>`).join('')}</div>
        <div class="rzn-chips"><select id="rcKind" aria-label="Тип звернення"><option value="">Відгуки й питання</option><option value="review"${kind === 'review' ? ' selected' : ''}>Лише відгуки</option><option value="question"${kind === 'question' ? ' selected' : ''}>Лише питання</option></select></div></div>
      <div class="card rzc${open ? ' open' : ''}"><div class="rzc-list">${list.map((x) => `<button type="button" class="rzc-row${x.id === cur ? ' on' : ''}" data-r="${esc(x.id)}"><span class="rzc-r1">${kindB(x)}${stars(x.mark)}<span class="small ${x.state === 'wait' ? 'rzn-bad' : 'muted'}">${x.state === 'wait' ? esc(waitText(x.buyer_at)) : x.state === 'skip' ? 'не потрібна' : 'відповіли'}</span></span>
            <span class="rzc-clip">${esc(x.text || x.pros || x.cons || '(без тексту)')}</span><span class="small muted">${esc([x.author, x.product].filter(Boolean).join(' · '))}</span>${x.state === 'wait' && (x.ai_ask || x.ai_text) ? `<span class="badge">${x.ai_ask ? 'чекаємо чернетку ШІ' : 'Чернетка ШІ готова'}</span>` : x.state === 'wait' && x.copied_at ? '<span class="badge">скопійовано, чекаємо файл</span>' : ''}</button>`).join('') || `<div class="empty">${f === 'wait' ? 'Усі звернення опрацьовано.' : 'За цим фільтром нічого немає.'}</div>`}</div>
        <div class="rzc-det">${r ? detail(r, edit) : '<div class="empty">Оберіть звернення зі списку</div>'}</div></div>`
        : `<div class="card empty"><div class="big">Коментарів ще немає</div>Розетка не передає відгуки автоматично, тому їх завантажують файлом з кабінету постачальника.${edit ? ' Натисніть «Завантажити файл» — там коротка інструкція.' : ''}</div>`}`;
    $('#rcImp') && ($('#rcImp').onclick = importDialog);
    $$('[data-rf]').forEach((b) => (b.onclick = () => { f = b.dataset.rf; open = false; draw(); }));
    $('#rcKind') && ($('#rcKind').onchange = (e) => { kind = e.target.value; open = false; draw(); });
    $$('[data-r]').forEach((b) => (b.onclick = () => { const y = $('.rzc-list').scrollTop; cur = b.dataset.r; open = true; draw(); $('.rzc-list').scrollTop = y; if (matchMedia('(max-width: 860px)').matches) scrollTo(0, 0); }));
    $('#rcBack') && ($('#rcBack').onclick = () => { open = false; draw(); });
    if (r) wire(r);
    clearTimeout(timer);
    // ШІ готує чернетку — підглядаємо, чи вже є; поки менеджер пише, сторінку не чіпаємо.
    if (all.some((x) => x.ai_ask)) timer = setTimeout(async () => {
      if (!here()) return;
      if (document.activeElement?.id === 'rcText' || document.querySelector('.modal-bg')) { timer = setTimeout(() => here() && document.activeElement?.id !== 'rcText' && view().catch(() => 0), 30000); return; }
      view().catch(() => 0);
    }, 30000);
  }
  function detail(r, edit) {
    const msgs = r.msgs.filter((m) => !m.root);
    const note = r.ai_note || {};
    return `<button class="btn rzc-back" id="rcBack">← До списку</button>
      <div><div class="rzc-r1">${kindB(r)}${stars(r.mark)}${r.bought ? '<span class="badge ok">купив товар</span>' : ''}</div><h3>${esc(r.product)}</h3><a href="${esc(r.url)}" target="_blank" rel="noopener">Відкрити на сайті Розетки</a></div>
      <div class="rzc-msg"><b>${esc(r.author || 'Покупець')}</b> <span class="small muted">${dt(r.at)}</span>${r.text ? `<p>${esc(r.text)}</p>` : ''}${r.pros ? `<p><b>Переваги:</b> ${esc(r.pros)}</p>` : ''}${r.cons ? `<p><b>Недоліки:</b> ${esc(r.cons)}</p>` : ''}${r.files ? `<p class="small muted">Покупець додав файлів: ${r.files} — дивіться на сайті.</p>` : ''}</div>
      ${msgs.map((m) => `<div class="rzc-msg${m.who === 'shop' ? ' me' : ''}"><b>${esc(m.name || (m.who === 'shop' ? 'Ми' : 'Покупець'))}</b> <span class="small muted">${dt(m.at)}</span><p>${esc(m.text)}</p></div>`).join('')}
      ${r.state === 'done' ? '' : r.state === 'skip' ? `<div class="rzn-note">Позначено «відповідь не потрібна».</div>${edit ? '<div class="btn-row"><button class="btn" id="rcUnskip">Повернути в «Без відповіді»</button></div>' : ''}` : `
      ${r.ai_ask ? `<div class="rzc-ai">Запит передано ШІ. Чернетка з’явиться тут, щойно буде готова.${edit ? ' <button class="btn sm" id="rcAskNo">Скасувати</button>' : ''}</div>`
    : r.ai_text || note.human ? `<div class="rzc-ai"><b>Чернетка ШІ</b>${r.ai_text ? `<p>${esc(r.ai_text)}</p>` : ''}${note.human ? '<div class="rzn-note">ШІ радить відповісти самостійно: тема потребує рішення людини.</div>' : ''}${note.check ? `<div class="rzn-note"><b>Перевірте перед відправкою:</b> ${esc(note.check)}</div>` : ''}${edit && r.ai_text ? '<button class="btn" id="rcUse">Взяти в роботу</button>' : ''}</div>` : ''}
      ${edit ? `<label for="rcText"><b>Відповідь</b></label><textarea id="rcText" rows="6" maxlength="4000" placeholder="Напишіть відповідь або попросіть чернетку в ШІ">${esc(r.draft || '')}</textarea>
      <div class="btn-row"><button class="btn primary" id="rcCopy">Скопіювати й відкрити кабінет</button>${r.ai_ask ? '' : `<button class="btn" id="rcAsk">${r.ai_text ? 'Інший варіант від ШІ' : 'Чернетка від ШІ'}</button>`}<button class="btn" id="rcSkip">Відповідь не потрібна</button></div>
      <div class="small muted">${r.copied_at ? `Скопійовано ${esc(fmtDateTime(r.copied_at))}. ` : ''}Надсилаєте відповідь ви самі в кабінеті Розетки. Після наступного файлу звернення перейде у «Відповіли».</div>` : ''}`}`;
  }
  function wire(r) {
    const act = (sel, fn) => $(sel) && ($(sel).onclick = async (e) => { const b = e.currentTarget; b.disabled = true; try { await fn(); } catch (er) { toast(er.message, true); b.disabled = false; } });
    const ta = $('#rcText');
    const save = (copied) => { r.draft = ta.value; return api('POST', '/api/rzs/comments/text', { id: r.id, text: ta.value, ...(copied ? { copied: true } : {}) }); };
    if (ta) { ta.oninput = () => { r.draft = ta.value; }; ta.onchange = () => save().catch((e) => toast(e.message, true)); }
    act('#rcUse', async () => { ta.value = r.ai_text; await save(); $('#rcUse').disabled = false; ta.focus(); });
    act('#rcCopy', async () => {
      if (!ta.value.trim()) { $('#rcCopy').disabled = false; toast('Спершу напишіть відповідь', true); return; }
      await save(true); // сервер перевіряє, чи немає в тексті контактів
      const ok = await copyText(ta.value.trim());
      if (!ok) { $('#rcCopy').disabled = false; ta.focus(); ta.select(); toast('Не вдалося скопіювати — текст виділено, натисніть Ctrl+C', true); return; }
      r.copied_at = new Date().toISOString();
      draw();
      const w = window.open(CABINET, '_blank', 'noopener');
      toast(w === null ? 'Відповідь скопійовано. Вставте її в кабінеті Розетки' : 'Відповідь скопійовано');
    });
    act('#rcAsk', async () => { if (ta.value !== (r.draft || '')) await save(); await api('POST', '/api/rzs/comments/ask', { id: r.id, ask: r.ai_text ? 'інший варіант' : '' }); await view(); });
    act('#rcAskNo', async () => { await api('POST', '/api/rzs/comments/ask', { id: r.id, cancel: true }); await view(); });
    act('#rcSkip', async () => { await api('POST', '/api/rzs/comments/skip', { id: r.id }); toast('Прибрано з черги'); await view(); });
    act('#rcUnskip', async () => { await api('POST', '/api/rzs/comments/skip', { id: r.id, skip: false }); await view(); });
  }
  function importDialog() {
    const m = modal('Завантажити коментарі з Розетки', `<div class="form-stack"><ol class="rzc-how"><li>Відкрийте <a href="${CABINET}" target="_blank" rel="noopener">кабінет постачальника → «Коментарі до товарів»</a>.</li><li>Вивантажте файл Excel.</li><li>Виберіть його тут. Повтори не створяться, нові відповіді додадуться самі.</li></ol>
      <input type="file" id="rcFile" accept=".xlsx" aria-label="Файл Excel з коментарями"><div id="rcRes" class="small" role="status"></div></div>`, { footer: '<button class="btn" data-close>Закрити</button>' });
    $('#rcFile', m.el).onchange = async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const res = $('#rcRes', m.el);
      res.innerHTML = '<span class="spinner"></span> Читаю файл…';
      try {
        const rows = await readXlsx(await file.arrayBuffer());
        const r = await api('POST', '/api/rzs/comments/import', { rows });
        res.innerHTML = `<div class="alert info">Звернень у файлі: <b>${r.threads}</b>. Нових: <b>${r.added}</b>. З’явилась відповідь: <b>${r.answered}</b>. Без відповіді зараз: <b>${r.waiting}</b>.${r.skipped ? ` Пропущено незрозумілих рядків: ${r.skipped}.` : ''}</div>`;
        f = r.waiting ? 'wait' : 'all'; open = false;
        await view();
      } catch (er) { res.innerHTML = `<div class="alert bad">${esc(er.message)}</div>`; }
      e.target.value = '';
    };
  }
  return { view };
}
