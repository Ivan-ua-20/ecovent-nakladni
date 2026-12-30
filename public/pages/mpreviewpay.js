// «Відгуки» → «Для зарплати» (лише власник): активні відгуки за місяць по людях, негативні з текстом і причиною, зарахування.
import { esc } from '../invoice.js';
import { $, $$, main, api, toast, modal, confirmDanger } from '../core/ui.js';
import { downloadXlsx } from '../core/xlsx.js';

const MONTHS = ['Січень', 'Лютий', 'Березень', 'Квітень', 'Травень', 'Червень', 'Липень', 'Серпень', 'Вересень', 'Жовтень', 'Листопад', 'Грудень'];
const monthName = (m) => `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
const dDay = (s) => String(s || '').slice(0, 10).split('-').reverse().join('.');
const TAG = { goods: 'Товар', sale: 'Продаж' };
export const plural = (n, one, few, many) => { const d = n % 10; const h = n % 100; return d === 1 && h !== 11 ? one : d > 1 && d < 5 && (h < 12 || h > 14) ? few : many; };
const reviewsN = (n) => `${n} ${plural(n, 'відгук', 'відгуки', 'відгуків')}`;
const stars = (m) => (m ? `<span class="rvz-s ${m < 3 ? 'lo' : ''}" role="img" aria-label="${m} з 5">${'★'.repeat(m)}<i>${'★'.repeat(5 - m)}</i></span>` : '<span class="muted">без зірок</span>');
export const countOf = (rows, who = null) => {
  const x = who == null ? rows : rows.filter((r) => r.who === who);
  return { n: x.length, hi: x.filter((r) => r.mark > 2).length, lo: x.filter((r) => r.mark === 1 || r.mark === 2).length, no: x.filter((r) => !r.mark).length, ask: x.filter((r) => r.by_ask).length };
};
// Люди — у порядку правил; хто лишився тільки в зарахованому (правило змінили) — у кінці.
export const peopleOf = (d) => [...new Set([...d.rules.map((r) => r.who), ...d.rows.map((r) => r.who)])];
export function payText(d) {
  const parts = peopleOf(d).map((w) => {
    const c = countOf(d.rows, w);
    const bad = d.rows.filter((r) => r.who === w && (r.mark === 1 || r.mark === 2));
    return [`${w}: ${c.n}`, `3–5 зірок: ${c.hi}`, `1–2 зірки: ${c.lo}`, ...(c.no ? [`Без зірок: ${c.no}`] : []),
      ...bad.map((r) => `• ${r.goods.split(',')[0]}, ${r.mark}★${TAG[r.tag] ? ` (${TAG[r.tag].toLowerCase()})` : ''}: ${r.text.replace(/\s+/g, ' ').trim() || 'без тексту'}`)].join('\n');
  });
  return [`Відгуки Розетки, ${monthName(d.month).toLowerCase()}`, ...parts].join('\n\n');
}

export function createMpReviewPay({ tabsHtml, copyText }) {
  let month = '';
  let who = '';
  let star = '';
  let limit = 15;
  let seq = 0;

  async function view() {
    const my = ++seq;
    main.innerHTML = `${tabsHtml('pay')}<div id="rzOut"><div class="card"><span class="spinner"></span> Рахую…</div></div>`;
    let d;
    try { d = await api('GET', `/api/mp/review/pay${month ? `?month=${month}` : ''}`); }
    catch (er) { if (my === seq && $('#rzOut')) $('#rzOut').innerHTML = `<div class="alert bad">${esc(er.message)}</div>`; month = ''; return; }
    if (my !== seq || !$('#rzOut')) return;
    month = d.month;
    draw(d);
  }

  function draw(d) {
    const shop = (id) => d.shops.find((s) => s.id === id)?.name || 'Магазин видалено';
    const people = peopleOf(d);
    if (who && !people.includes(who)) who = '';
    const a = countOf(d.rows);
    const desc = (w) => d.rules.filter((r) => r.who === w).map((r) => `${shop(r.account_id)}: ${r.words || (d.rules.some((x) => x.account_id === r.account_id && x.words) ? 'решта товарів' : 'усі товари')}`).join('. ') || 'Лише за нагадуваннями';
    const neg = d.rows.filter((r) => r.mark < 3);
    const early = !d.batch && d.month >= d.today.slice(0, 7);
    $('#rzOut').innerHTML = `
      <div class="card rvz-bar"><label class="f"><span>Місяць</span><select id="rzM">${d.months.map((m) => `<option value="${m}" ${m === d.month ? 'selected' : ''}>${monthName(m)}</option>`).join('')}</select></label>
        <div class="rvz-st">${d.batch ? `<span class="badge ok">Зараховано ${esc(dDay(d.batch.at))}</span><span class="small muted">${reviewsN(d.batch.n)}. Удруге вони не рахуються</span>`
    : `<span class="badge warn">Ще не зараховано</span><span class="small muted">${early ? 'Місяць ще триває. ' : ''}${d.synced_at ? `Статуси оновлено ${esc(new Date(d.synced_at).toLocaleString('uk-UA', { timeZone: 'Europe/Kyiv', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }))}` : ''}</span>`}</div>
        <div class="btn-row">${a.n ? '<button class="btn" id="rzCopy">Скопіювати текст</button><button class="btn" id="rzXls">Excel</button>' : ''}${d.batch ? '<button class="btn danger" id="rzUndo">Скасувати зарахування</button>' : `<button class="btn primary" id="rzGo" ${a.n ? '' : 'disabled'}>Зарахувати${a.n ? ` ${a.n}` : ''}</button>`}</div></div>
      ${d.rules.length ? '' : '<div class="alert warn rvz-gap">Вкажіть, кому які відгуки рахувати: кнопка «Кому що рахуємо».</div>'}
      ${d.newer ? `<div class="alert rvz-gap">Після зарахування з'явилося ще ${reviewsN(d.newer)}. Вони підуть у наступний місяць.</div>` : ''}
      <div class="rvz-p">${people.map((w) => { const c = countOf(d.rows, w); return `<section class="card"><h3>${esc(w)}</h3><p class="small muted">${esc(desc(w))}</p><div class="rvz-n">${c.n}</div><dl><div><dt>3–5 зірок</dt><dd>${c.hi}</dd></div><div class="${c.lo ? 'lo' : ''}"><dt>1–2 зірки</dt><dd>${c.lo}</dd></div>${c.no ? `<div><dt>Без зірок</dt><dd>${c.no}</dd></div>` : ''}${c.ask ? `<div class="rvz-a"><dt>З них після нагадування</dt><dd>${c.ask}</dd></div>` : ''}</dl></section>`; }).join('')}</div>
      <p class="small muted rvz-sum">Разом ${a.n}: ${a.hi} на 3–5 зірок, ${a.lo} на 1–2 зірки${a.no ? `, ${a.no} без зірок` : ''}. <button class="btn sm" id="rzRules">Кому що рахуємо</button></p>
      ${d.late.length ? `<div class="card rvz-gap"><h3>Заблоковані після зарахування</h3><p class="small muted">Розетка заблокувала їх пізніше. Сам портал нічого не віднімає.</p>${table(d.late, shop, { why: true })}</div>` : ''}
      ${a.n ? `<div class="card rvz-gap"><h3>Негативні відгуки</h3>${neg.length ? `<p class="small muted">Причину позначаєте ви: через сам товар чи через продаж.</p>${people.map((w) => { const x = neg.filter((r) => r.who === w); return x.length ? `<h4>${esc(w)}</h4>${x.map(negHtml).join('')}` : ''; }).join('')}` : '<p class="muted">Негативних немає.</p>'}</div>
      <div class="card rvz-gap"><h3>${d.batch ? 'Зараховані відгуки' : 'Усі пораховані відгуки'}</h3><div class="rvz-f">
        <div class="f-chips" role="group" aria-label="Кому">${[['', 'Усі'], ...people.map((w) => [w, w])].map(([k, t]) => `<button class="chip" data-w="${esc(k)}">${esc(t)}</button>`).join('')}</div>
        <div class="f-chips" role="group" aria-label="Зірки">${[['', 'Усі оцінки'], ['hi', '3–5 зірок'], ['lo', '1–2 зірки'], ['no', 'Без зірок']].map(([k, t]) => `<button class="chip" data-m="${k}">${t}</button>`).join('')}</div></div><div id="rzList"></div></div>`
    : `<div class="card rvz-gap"><h3>Нових відгуків ще немає</h3><p class="muted">Зараховані раніше відгуки сюди не потрапляють.</p></div>`}
      ${d.off.length || d.skipped.length ? `<div class="card rvz-gap"><h3>Не враховані</h3>${d.off.length ? `<div class="table-wrap"><table class="list"><thead><tr><th>Магазин</th><th>Відгуків</th><th>Чому</th></tr></thead><tbody>${d.off.map((o) => `<tr><td data-label="Магазин">${esc(shop(o.account_id))}</td><td data-label="Відгуків">${o.n}</td><td data-label="Чому">${esc(o.why)}</td></tr>`).join('')}</tbody></table></div>` : ''}
        ${d.skipped.length ? `<h4>Ви вирішили не рахувати</h4>${table(d.skipped, shop, { back: !d.batch })}` : ''}</div>` : ''}`;

    const list = () => {
      const x = d.rows.filter((r) => (!who || r.who === who) && (!star || (star === 'hi' ? r.mark > 2 : star === 'lo' ? r.mark === 1 || r.mark === 2 : !r.mark)));
      $('#rzList').innerHTML = x.length ? `${table(x.slice(0, limit), shop, { who: true, skip: !d.batch })}<div class="rvz-more"><span class="small muted">Показано ${Math.min(limit, x.length)} з ${x.length}</span>${x.length > limit ? '<button class="btn sm" id="rzMore">Показати ще</button>' : ''}</div>` : '<p class="muted">Таких відгуків немає.</p>';
      if ($('#rzMore')) $('#rzMore').onclick = () => { limit += 50; list(); };
      $$('[data-w]').forEach((b) => { b.classList.toggle('on', b.dataset.w === who); b.setAttribute('aria-pressed', b.dataset.w === who); });
      $$('[data-m]').forEach((b) => { b.classList.toggle('on', b.dataset.m === star); b.setAttribute('aria-pressed', b.dataset.m === star); });
      $$('#rzList [data-skip]').forEach((b) => (b.onclick = () => skip(b, true)));
    };
    const skip = async (b, on) => {
      b.disabled = true;
      try { await api('POST', '/api/mp/review/pay/note', { id: b.dataset.skip, skip: on }); toast(on ? 'Відгук не рахуємо' : 'Відгук знову рахуємо'); await view(); }
      catch (er) { b.disabled = false; toast(er.message, true); }
    };
    if ($('#rzList')) list();
    $$('[data-back]').forEach((b) => { b.dataset.skip = b.dataset.back; b.onclick = () => skip(b, false); });
    $$('[data-w]').forEach((b) => (b.onclick = () => { who = b.dataset.w; limit = 15; list(); }));
    $$('[data-m]').forEach((b) => (b.onclick = () => { star = b.dataset.m; limit = 15; list(); }));
    $('#rzM').onchange = (e) => { month = e.target.value; limit = 15; view(); };
    $$('[data-tag]').forEach((b) => (b.onclick = async () => {
      const r = d.rows.find((x) => x.id === b.dataset.id);
      const tag = r.tag === b.dataset.tag ? '' : b.dataset.tag;
      try { await api('POST', '/api/mp/review/pay/note', { id: r.id, tag }); } catch (er) { toast(er.message, true); return; }
      r.tag = tag;
      $$(`[data-id="${r.id}"]`).forEach((x) => { x.classList.toggle('on', x.dataset.tag === tag); x.setAttribute('aria-pressed', x.dataset.tag === tag); });
    }));
    $('#rzRules').onclick = () => rulesModal(d);
    if ($('#rzCopy')) $('#rzCopy').onclick = () => {
      const m = modal('Текст для повідомлення', `<textarea rows="16" readonly aria-label="Текст для повідомлення">${esc(payText(d))}</textarea>`, { footer: '<button class="btn" data-close>Закрити</button><button class="btn primary" id="rzCp">Скопіювати</button>' });
      $('#rzCp', m.el).onclick = async () => { const ok = await copyText(payText(d)); toast(ok ? 'Скопійовано' : 'Не вдалося скопіювати. Виділіть текст і скопіюйте вручну.', !ok); };
    };
    if ($('#rzXls')) $('#rzXls').onclick = () => downloadXlsx(`Відгуки для зарплати ${d.month}.xlsx`, [
      { name: 'Зведення', cols: [{ title: 'Кому', width: 16 }, { title: 'Усього', width: 10, fmt: 'int' }, { title: '3–5 зірок', width: 12, fmt: 'int' }, { title: '1–2 зірки', width: 12, fmt: 'int' }, { title: 'Без зірок', width: 12, fmt: 'int' }],
        rows: people.map((w) => { const c = countOf(d.rows, w); return [w, c.n, c.hi, c.lo, c.no]; }) },
      { name: 'Відгуки', cols: [{ title: 'Кому', width: 16 }, { title: 'Чому', width: 16 }, { title: 'Магазин', width: 22 }, { title: 'Номер відгуку', width: 16 }, { title: 'Дата', width: 12 }, { title: 'Зірки', width: 8, fmt: 'int' }, { title: 'Замовлення', width: 14 }, { title: 'Товар', width: 80 }, { title: 'Причина', width: 12 }, { title: 'Текст негативного відгуку', width: 80 }],
        rows: d.rows.map((r) => [r.who, r.by_ask ? 'нагадування' : 'за магазином', shop(r.account_id), r.id, dDay(r.at), r.mark, r.order_id, r.goods, TAG[r.tag] || '', r.text || '']) }]);
    if ($('#rzGo')) $('#rzGo').onclick = () => {
      const m = modal(`Зарахувати ${reviewsN(a.n)}?`, `<p style="margin-top:0">${people.map((w) => `${esc(w)}: <b>${countOf(d.rows, w).n}</b>`).join('<br>')}</p>${early ? `<div class="alert warn">Місяць ще триває. Відгуки, які з'являться пізніше, підуть у наступний місяць.</div>` : ''}<p class="muted" style="margin-bottom:0">Ці відгуки не потраплять у наступні місяці. Зарахування можна скасувати.</p>`,
        { footer: '<button class="btn" data-close>Закрити</button><button class="btn primary" id="rzYes">Зарахувати</button>', focus: '#rzYes' });
      $('#rzYes', m.el).onclick = async (e) => {
        e.target.disabled = true;
        try { const r = await api('POST', '/api/mp/review/pay/credit', { month: d.month, ids: d.rows.map((x) => x.id) }); m.close(); toast(`Зараховано ${reviewsN(r.n)}`); await view(); }
        catch (er) { e.target.disabled = false; toast(er.message, true); }
      };
    };
    if ($('#rzUndo')) $('#rzUndo').onclick = async () => {
      if (!await confirmDanger(`Скасувати зарахування: ${monthName(d.month).toLowerCase()}?`, `${reviewsN(d.batch.n)} знову стануть незарахованими, і їх можна буде порахувати ще раз.`, 'Скасувати зарахування')) return;
      try { await api('POST', '/api/mp/review/pay/undo', { month: d.month }); toast('Зарахування скасовано'); await view(); } catch (er) { toast(er.message, true); }
    };
  }

  const negHtml = (r) => `<article class="rvz-r"><div class="rvz-rh">${stars(r.mark)}<b>${esc(r.goods)}</b><span class="small muted">${esc(dDay(r.at))}${r.order_id ? ` · замовлення ${esc(r.order_id)}` : ''}</span></div>
    <p>${r.text ? esc(r.text) : '<span class="muted">Без тексту</span>'}</p><div class="rvz-tg" role="group" aria-label="Причина">${Object.entries(TAG).map(([k, t]) => `<button class="chip ${r.tag === k ? 'on' : ''}" aria-pressed="${r.tag === k}" data-id="${esc(r.id)}" data-tag="${k}">${t}</button>`).join('')}</div></article>`;
  const table = (rows, shop, { who: w = false, why = false, skip = false, back = false } = {}) => `<div class="table-wrap"><table class="list"><thead><tr><th>Дата</th>${w || why ? '<th>Кому</th>' : ''}<th>Товар</th><th>Оцінка</th><th>Замовлення</th>${why ? '<th>Що сталося</th>' : ''}${skip || back ? '<th></th>' : ''}</tr></thead><tbody>${rows.map((r) => `<tr>
    <td data-label="Дата">${esc(dDay(r.at))}</td>${w || why ? `<td data-label="Кому"><span><b>${esc(r.who)}</b>${r.by_ask ? '<br><span class="small muted">нагадав(ла)</span>' : ''}</span></td>` : ''}<td data-label="Товар">${esc(r.goods)}</td><td data-label="Оцінка">${stars(r.mark)}</td>
    <td data-label="Замовлення"><span>${r.order_id ? esc(r.order_id) : 'без номера'}<br><span class="small muted">${esc(shop(r.account_id))}</span></span></td>${why ? `<td data-label="Що сталося">${esc(r.why)}</td>` : ''}
    ${skip ? `<td class="r"><button class="btn sm" data-skip="${esc(r.id)}">Не рахувати</button></td>` : ''}${back ? `<td class="r"><button class="btn sm" data-back="${esc(r.id)}">Рахувати</button></td>` : ''}</tr>`).join('')}</tbody></table></div>`;

  function rulesModal(d) {
    let rules = d.rules.length ? d.rules.map((r) => ({ ...r })) : [{ who: '', account_id: d.shops[0]?.id || 0, words: '' }];
    const m = modal('Кому що рахуємо', '<div id="rzRs"></div>', { wide: true, footer: '<button class="btn" data-close>Закрити</button><button class="btn primary" id="rzSave">Зберегти</button>' });
    const box = $('#rzRs', m.el);
    const read = () => $$('[data-r]', box).map((x) => ({ who: $('[name=who]', x).value, account_id: Number($('[name=acc]', x).value), words: $('[name=words]', x).value, user_id: Number($('[name=user]', x).value) }));
    const render = () => {
      box.innerHTML = `${rules.map((r, i) => `<div class="rvz-ru" data-r="${i}"><label class="f"><span>Кому</span><input name="who" maxlength="60" value="${esc(r.who)}"></label>
        <label class="f"><span>Магазин</span><select name="acc">${d.shops.map((s) => `<option value="${s.id}" ${s.id === r.account_id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label>
        <label class="f"><span>Товари</span><input name="words" maxlength="500" value="${esc(r.words)}" placeholder="усі або решта товарів"></label>
        <label class="f"><span>Користувач порталу</span><select name="user"><option value="0">не вибрано</option>${d.users.map((u) => `<option value="${u.id}" ${u.id === r.user_id ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select></label><button class="btn sm danger" data-del="${i}" aria-label="Прибрати рядок ${i + 1}">Прибрати</button></div>`).join('')}
        <button class="btn sm" id="rzAdd">Додати рядок</button>
        <p class="small muted">Якщо покупцю нагадали про відгук через портал, відгук іде тому, хто нагадав останнім. Щоб портал упізнав людину, виберіть її в полі «Користувач порталу». Рядки вище діють, коли не нагадував ніхто.</p>
        <p class="small muted">У полі «Товари» пишіть слова з назви товару, кілька товарів розділяйте крапкою з комою. Порожнє поле означає всі інші товари магазину. Зміни не чіпають уже зарахованих відгуків.</p>`;
      $('#rzAdd', box).onclick = () => { rules = [...read(), { who: '', account_id: d.shops[0]?.id || 0, words: '' }]; render(); $$('[name=who]', box).at(-1).focus(); };
      $$('[data-del]', box).forEach((b) => (b.onclick = () => { rules = read().filter((_, i) => i !== Number(b.dataset.del)); render(); }));
    };
    render();
    $('#rzSave', m.el).onclick = async (e) => {
      e.target.disabled = true;
      try { await api('PUT', '/api/mp/review/pay/rules', { rules: read() }); m.close(); toast('Збережено'); await view(); }
      catch (er) { e.target.disabled = false; toast(er.message, true); }
    };
  }

  return { view };
}
