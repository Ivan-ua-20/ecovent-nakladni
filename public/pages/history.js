// «Історія обробки»: усі замовлення, з якими працювали на порталі (накладні ФОП, B2B, рітейл, маркетплейси), —
// хто, коли й що зробив. Рядок — замовлення; натискання відкриває всі його дії по порядку.
import { esc, money } from '../invoice.js';
import { $, $$, main, api, toast, modal, fmtDateTime, todayKyiv } from '../core/ui.js';

export function createHistoryPages(ctx) {
  const { openVersion } = ctx;
  const AREA = { nakl: 'Накладні', np: 'Нова пошта', rah: 'Рахунки', rzs: 'Рітейл', b2b: 'B2B', mp: 'Маркетплейси', chk: 'Перевірка' };
  const TYPES = { fop: ['Накладна ФОП', ''], b2b: ['B2B', 'info'], rzs: ['Рітейл', 'ok'], epr: ['Рітейл (Епіцентр)', 'ok'], mp: ['Маркетплейс', 'warn'] };
  const ACTS = { print: 'Друк', open: 'Відкрито', edit: 'Зміни', create: 'Створено', confirm: 'Підтверджено', ttn: 'ТТН', crm: 'LP-CRM', status: 'Статус', cancel: 'Скасовано', pay: 'Оплата', file: 'Файли',
    pickup: 'Адресний забір', invoice: 'Рахунок', return: 'Повернення', call: 'Дзвінок', review: 'Відгук', msg: 'Повідомлення', check: 'Перевірка' };
  const ACT_CLS = { print: 'ok', confirm: 'ok', ttn: 'info', crm: 'info', cancel: 'bad', return: 'warn' };
  const PRINT = { mark: 'Маркування', inv: 'Накладна', doc: 'Документи' };
  const st = { q: '', type: '', user: '', act: '', print: '', fop: '', period: '30', page: 0 };
  const typeBadge = (t) => `<span class="badge ${TYPES[t]?.[1] || ''}">${esc(TYPES[t]?.[0] || t)}</span>`;
  const shiftDay = (n) => new Date(Date.parse(`${todayKyiv()}T12:00:00Z`) - n * 86400000).toISOString().slice(0, 10);
  const range = () => (st.period === '0' ? { from: todayKyiv() } : st.period === '1' ? { from: shiftDay(1), to: shiftDay(1) } : { from: shiftDay(Number(st.period)) });
  // «Склад: друк» — що вже надруковано (коли й ким) і чого ще бракує. Накладна ФОП — для звичайних замовлень і маркетплейсів,
  // документи — для рітейлу Розетки й закупівель B2B.
  function printCell(r) {
    const need = r.type === 'rzs' || r.type === 'epr' ? ['mark', 'doc'] : r.type === 'b2b' ? (r.ttn ? ['mark'] : ['doc']) : ['mark', 'inv'];
    return Object.keys(PRINT).map((k) => {
      const list = r.printed.filter((x) => x.kind === k);
      if (!list.length && !need.includes(k)) return '';
      if (!list.length) {
        const no = k === 'inv' || r.prints_known;
        return `<div class="hs-pr no"><span class="hs-pr-k">${PRINT[k]}</span><span${no ? '' : ' title="Друк маркування й документів записується з 18.12.2026 — раніше портал цього не зберігав"'}>${no ? 'ще не друкували' : 'немає запису'}</span></div>`;
      }
      return `<div class="hs-pr"><span class="hs-pr-k">✅ ${PRINT[k]}</span><span>${list.map((x) => `<span class="hs-at">${esc(fmtDateTime(x.at))}</span> · <b>${esc(x.user || 'хто — не збережено')}</b>${x.n > 1 ? ` ×${x.n}` : ''}`).join('<br>')}</span></div>`;
    }).join('');
  }
  const title = (r) => (r.crm_id ? `№${r.crm_id}` : r.ref || r.okey);

  async function viewHistory() {
    const opt = (list, cur) => list.map(([v, t]) => `<option value="${esc(v)}" ${String(v) === String(cur) ? 'selected' : ''}>${esc(t)}</option>`).join('');
    main.innerHTML = `
      <div class="head-row"><h2>Історія обробки замовлень</h2></div>
      <div class="small muted hs-note">«Склад: друк» — хто й коли надрукував маркування, накладну й документи. Далі — усе інше, що робили на порталі: підтвердження, ТТН, передача в LP-CRM, зміни. Натисніть рядок — усі дії по порядку.</div>
      <div class="hs-filters">
        <input id="hQ" type="text" placeholder="Номер, ТТН або ПІБ" aria-label="Пошук: номер, ТТН або ПІБ" value="${esc(st.q)}">
        <select id="hPeriod" aria-label="Період">${opt([['0', 'Сьогодні'], ['1', 'Вчора'], ['7', '7 днів'], ['30', '30 днів'], ['90', '90 днів']], st.period)}</select>
        <select id="hUser" aria-label="Менеджер"><option value="">Усі менеджери</option></select>
        <select id="hAct" aria-label="Дія"><option value="">Усі дії</option>${opt(Object.entries(ACTS), st.act)}</select>
        <select id="hPrint" aria-label="Друк на складі">${opt([['', 'Друк: усі'], ['any', 'Щось надруковано'], ['mark', 'Маркування надруковано'], ['inv', 'Накладну надруковано'], ['doc', 'Документи надруковано'], ['none', 'Нічого не друкували']], st.print)}</select>
        <select id="hFop" aria-label="ФОП"><option value="">Усі ФОПи</option>${opt(ctx.boot.fops.map((f) => [f.short_name, f.short_name]), st.fop)}</select>
      </div>
      <div class="hs-types" id="hTypes">${[['', 'Усі замовлення'], ...Object.entries(TYPES).map(([k, v]) => [k, v[0]])].map(([k, t]) => `<button class="chip ${k === st.type ? 'on' : ''}" data-type="${k}">${esc(t)}</button>`).join('')}</div>
      <div id="hList"><div class="muted">Завантажую…</div></div>`;
    let seq = 0;
    const load = async () => {
      const my = ++seq;
      const qs = new URLSearchParams(Object.entries({ q: st.q, type: st.type, user: st.user, act: st.act, print: st.print, fop: st.fop, page: st.page, ...range() }).filter(([, v]) => v));
      const d = await api('GET', `/api/activity?${qs}`).catch((e) => ({ error: e.message }));
      const box = $('#hList');
      if (my !== seq || !box) return;
      if (d.error) { box.innerHTML = `<div class="alert bad">${esc(d.error)}</div>`; return; }
      const rows = d.rows || [];
      const filtered = st.q || st.type || st.user || st.act || st.print || st.fop;
      if (!rows.length) {
        box.innerHTML = `<div class="card empty"><div class="big">${filtered ? 'Нічого не знайдено' : 'За цей період дій ще немає'}</div>${filtered ? 'Змініть фільтри або період.<div class="btn-row" style="justify-content:center;margin-top:12px"><button class="btn" id="hClear">Скинути фільтри</button></div>' : 'Тут з’являться всі замовлення, з якими працювали на порталі.'}</div>`;
        if ($('#hClear')) $('#hClear').onclick = () => { Object.assign(st, { q: '', type: '', user: '', act: '', print: '', fop: '', page: 0 }); viewHistory(); };
        return;
      }
      const pages = Math.ceil(d.total / d.size);
      box.innerHTML = `<div class="small muted" style="margin-bottom:8px">Замовлень: <b>${d.total}</b></div>
        <div class="hs-wrap"><table class="list hs-list"><thead><tr><th>Замовлення</th><th>Клієнт</th><th>Склад: друк</th><th>Що робили</th><th>Хто обробляв</th><th>Остання дія</th></tr></thead><tbody>
        ${rows.map((r) => `<tr class="click" tabindex="0" data-o="${esc(r.okey)}">
          <td><b>${esc(title(r))}</b> ${typeBadge(r.type)}${r.crm_id && r.ref ? `<div class="small muted">${esc(r.ref)}</div>` : ''}${r.ttn ? `<div class="small muted">ТТН ${esc(r.ttn)}</div>` : ''}</td>
          <td>${esc(r.party || '—')}${r.total ? `<div class="small muted">${money(r.total)} грн${r.fop ? ` · ${esc(r.fop)}` : ''}</div>` : ''}</td>
          <td class="small">${printCell(r)}</td>
          <td><div class="hs-acts">${r.acts.filter((a) => a !== 'print').map((a) => `<span class="badge ${ACT_CLS[a] || ''}">${esc(ACTS[a] || a)}</span>`).join('')}</div></td>
          <td>${r.users.length ? esc(r.users.join(', ')) : '<span class="muted">портал (автоматично)</span>'}</td>
          <td><div class="hs-at">${esc(fmtDateTime(r.last_at))}</div><div class="small muted">${esc(r.last_by || 'портал')}: ${esc(r.last_text.length > 90 ? `${r.last_text.slice(0, 90)}…` : r.last_text)}</div></td></tr>`).join('')}
        </tbody></table></div>
        ${pages > 1 ? `<div class="btn-row hs-pages"><button class="btn" id="hPrev" ${st.page ? '' : 'disabled'}>← Новіші</button><span class="small muted">Сторінка ${st.page + 1} з ${pages}</span><button class="btn" id="hNext" ${st.page + 1 < pages ? '' : 'disabled'}>Давніші →</button></div>` : ''}`;
      $$('[data-o]', box).forEach((tr) => {
        tr.onclick = () => openOrder(tr.dataset.o);
        tr.onkeydown = (e) => { if (e.key === 'Enter') openOrder(tr.dataset.o); };
      });
      const go = (n) => { st.page += n; load(); window.scrollTo?.(0, 0); };
      if ($('#hPrev')) $('#hPrev').onclick = () => go(-1);
      if ($('#hNext')) $('#hNext').onclick = () => go(1);
    };
    const loadUsers = async () => {
      const us = await api('GET', `/api/activity/users?${new URLSearchParams(range())}`).catch(() => []);
      const sel = $('#hUser');
      if (!sel || !Array.isArray(us)) return;
      if (st.user && !us.some((u) => u.name === st.user)) us.push({ name: st.user, orders: 0 });
      sel.innerHTML = `<option value="">Усі менеджери</option>${us.map((u) => `<option value="${esc(u.name)}" ${u.name === st.user ? 'selected' : ''}>${esc(u.name)} · ${u.orders}</option>`).join('')}`;
    };
    let t;
    $('#hQ').oninput = (e) => { clearTimeout(t); const v = e.target.value; t = setTimeout(() => { st.q = v.trim(); st.page = 0; load(); }, 300); };
    for (const [id, k] of [['hPeriod', 'period'], ['hUser', 'user'], ['hAct', 'act'], ['hPrint', 'print'], ['hFop', 'fop']]) {
      $(`#${id}`).onchange = (e) => { st[k] = e.target.value; st.page = 0; load(); if (k === 'period') loadUsers(); };
    }
    $$('[data-type]', $('#hTypes')).forEach((b) => (b.onclick = () => {
      st.type = b.dataset.type; st.page = 0;
      $$('[data-type]', $('#hTypes')).forEach((x) => x.classList.toggle('on', x === b));
      load();
    }));
    await load();
    await loadUsers();
  }

  // Усі дії замовлення, найновіші згори, за днями.
  async function openOrder(key) {
    const d = await api('GET', `/api/activity/order?key=${encodeURIComponent(key)}`).catch((e) => { toast(e.message, true); return null; });
    if (!d?.rows?.length) return;
    const pick = (k) => d.rows.find((r) => r[k])?.[k] || '';
    const crm = pick('crm_id');
    const types = [...new Set(d.rows.map((r) => r.otype))];
    const type = ['b2b', 'rzs', 'epr', 'mp'].find((x) => types.includes(x)) || 'fop';
    const saved = d.rows.find((r) => r.version_id);
    const fop = pick('fop');
    let day = '';
    const items = d.rows.map((r) => {
      const at = fmtDateTime(r.at);
      const [dd, tt] = at.split(/,?\s+/);
      const head = dd !== day ? `<li class="hs-day">${esc(dd)}</li>` : '';
      day = dd;
      return `${head}<li class="hs-ev"><span class="hs-time">${esc(tt || '')}</span><span class="badge ${ACT_CLS[r.act] || ''}">${esc(ACTS[r.act] || r.act)}</span>
        <div><div>${esc(r.text)}</div><div class="small muted">${r.auto ? 'портал автоматично' : r.user_name ? esc(r.user_name) : 'хто — не збережено'} · ${esc(AREA[r.area] || r.area)}${r.version_id ? ` · <a href="#" data-ver="${r.version_id}">показати накладну</a>` : ''}</div></div></li>`;
    }).join('');
    const m = modal(`${crm ? `Замовлення №${crm}` : pick('ref') || key}`, `
      <div class="hs-head">${typeBadge(type)} ${[crm && pick('ref'), pick('party'), pick('total') && `${money(pick('total'))} грн`, fop, pick('ttn') && `ТТН ${pick('ttn')}`].filter(Boolean).map(esc).join(' · ')}</div>
      <ul class="hs-line">${items}</ul>`,
    { wide: true, footer: `${crm ? '<button class="btn" id="hsOpen" style="margin-right:auto">Відкрити за номером</button>' : ''}${saved ? '<button class="btn" id="hsSaved">Збережена накладна</button>' : ''}<button class="btn primary" data-close>Закрити</button>` });
    const show = (id) => openVersion(id, { orderId: crm || key, all: d.rows.filter((r) => r.version_id).map((r) => ({ id: r.version_id, created_at: r.at, reason: r.text })) });
    $$('[data-ver]', m.el).forEach((a) => (a.onclick = (e) => { e.preventDefault(); m.close(); show(a.dataset.ver); }));
    if ($('#hsSaved', m.el)) $('#hsSaved', m.el).onclick = () => { m.close(); show(saved.version_id); };
    if ($('#hsOpen', m.el)) $('#hsOpen', m.el).onclick = () => { m.close(); location.hash = `#/invoice/${encodeURIComponent(crm)}`; };
  }

  return { viewHistory };
}
