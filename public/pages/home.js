// Головні сторінки: «Потребує дій» (команда), головна кабінету партнера, виписка взаєморозрахунків.
import { esc } from '../invoice.js';
import { $, $$, main, api, toast, fmtDateTime } from '../core/ui.js';
import { downloadXlsx } from '../core/xlsx.js';
import { uah, fmtDay, fpLayout, wireFp, fpGroup, fpBtn } from './b2b-shared.js';

const LEVEL = { bad: 'bad', warn: 'warn', info: 'info' };
const kyivToday = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Kyiv' });
const monthStart = () => `${kyivToday().slice(0, 8)}01`;
// Швидкі періоди виписки: [з, по].
const shiftDay = (d, n) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const QUICK = {
  month: ['Цей місяць', () => [monthStart(), kyivToday()]],
  last: ['Минулий місяць', () => { const end = shiftDay(monthStart(), -1); return [`${end.slice(0, 8)}01`, end]; }],
  quarter: ['Цей квартал', () => { const t = kyivToday(); const m = Math.floor((Number(t.slice(5, 7)) - 1) / 3) * 3 + 1; return [`${t.slice(0, 4)}-${String(m).padStart(2, '0')}-01`, t]; }],
  year: ['Цей рік', () => [`${kyivToday().slice(0, 4)}-01-01`, kyivToday()]],
};
const uah0 = (v) => `${Math.round(Number(v) || 0).toLocaleString('uk-UA')} грн`;
const ICON = { supply: 'З', client: 'К', claim: 'О', price: '₴' };
const FEED_KINDS = { '': 'Усе', supply: 'Закупівлі', client: 'Клієнти', claim: 'Обміни', price: 'Ціни' };

export function createHomePages(ctx = {}) {
  // ---------- команда: що чекає дій ----------
  async function viewHome() {
    main.innerHTML = '<div class="head-row"><h2>Потребує дій</h2></div><div class="card muted">Завантаження…</div>';
    const { items } = await api('GET', '/api/home');
    const name = ctx.boot?.user?.name || '';
    main.innerHTML = `
      <div class="head-row"><h2>Потребує дій</h2><button class="btn" id="hmRefresh">Оновити</button></div>
      ${items.length ? `<div class="todo-list">${items.map((x) => `
        <a class="todo ${LEVEL[x.level] || ''}" href="${esc(x.link)}">
          <b class="todo-n">${x.count}</b><span>${esc(x.label)}</span><span class="todo-go" aria-hidden="true">→</span>
        </a>`).join('')}</div>`
    : `<div class="card empty-ok"><b>Усе зроблено${name ? `, ${esc(name.split(' ')[0])}` : ''}</b><span class="muted">Нових замовлень, рахунків до виставлення, платежів на перевірку і збоїв немає.</span></div>`}
      <p class="muted small" style="margin-top:14px">Список оновлюється при кожному відкритті сторінки. Тут — те, що видно з вашими правами.</p>`;
    $('#hmRefresh').onclick = () => viewHome();
  }

  // ---------- партнер: головна кабінету ----------
  async function viewPartnerHome() {
    main.innerHTML = '<div class="card muted">Завантаження…</div>';
    const from14 = shiftDay(kyivToday(), -14);
    const [d, lim, feed, prices, news] = await Promise.all([
      api('GET', '/api/b2b/p/home'),
      api('GET', '/api/b2b/p/limits').catch(() => null),
      api('GET', '/api/b2b/p/feed?limit=40').catch(() => ({})),
      api('GET', `/api/b2b/p/price-log?from=${from14}`).catch(() => ({})),
      ctx.newsBlock ? ctx.newsBlock().catch(() => '') : '',
    ]);
    const canEdit = !ctx.can || ctx.can('b2b.order');
    const paused = d.partner.paused;
    // Стрічка: історія закупівель / замовлень / обмінів + зміни цін за 14 днів.
    const priceRows = (prices.rows || []).slice(0, 30).map((r) => (r.kind === 'margin'
      ? { kind: 'price', at: r.at, text: `Ваша знижка на ${r.brand}: ${r.old_margin == null ? (r.wh ? 'як для відправки клієнтам' : '—') : `${r.old_margin}%`} → ${r.new_margin == null ? (r.wh ? 'як для відправки клієнтам' : 'закрито') : `${r.new_margin}%`}`, link: '#/pprices', number: '', who: '' }
      : { kind: 'price', at: r.at, text: `${r.new_rrp > r.old_rrp ? 'Подорожчав' : 'Подешевшав'} ${r.name}: РРЦ ${uah(r.old_rrp)} → ${uah(r.new_rrp)}${r.new_price != null ? ` · ваша ціна ${uah(r.new_price)}` : ''}`, link: '#/pprices', number: '', who: '' }));
    const all = [...(feed.rows || []), ...priceRows].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
    const st = viewPartnerHome.st || '';
    const bar = (v, max) => `<div class="limit-bar"><i class="${v >= max - 0.01 ? 'bad' : ''}" style="width:${max ? Math.min(100, Math.round((v / max) * 100)) : 0}%"></i></div>`;
    const drawFeed = () => {
      const list = all.filter((r) => !viewPartnerHome.st || r.kind === viewPartnerHome.st).slice(0, 25);
      $('#hfList').innerHTML = list.length ? list.map((r) => `<a class="feed-row" href="${esc(r.link)}">
          <span class="feed-ic ${r.kind}" aria-hidden="true">${ICON[r.kind] || '•'}</span>
          <span class="feed-b"><span class="feed-t">${r.number ? `<b>${esc(r.number)}</b>${r.client_name ? ` · ${esc(r.client_name)}` : ''} — ` : ''}${esc(r.text)}</span>
            <span class="small muted">${esc(fmtDateTime(r.at))}${r.who ? ` · ${esc(r.who)}` : ''}</span></span>
          <span class="todo-go" aria-hidden="true">→</span></a>`).join('')
        : '<p class="muted" style="margin:0">Подій поки немає.</p>';
      $$('[data-hf]').forEach((b) => b.classList.toggle('on', b.dataset.hf === (viewPartnerHome.st || '')));
    };
    main.innerHTML = `
      <div class="head-row"><h2>${esc(d.partner.name)}</h2></div>
      ${paused ? '<div class="alert bad" style="margin-bottom:14px">Нові закупівлі й замовлення тимчасово призупинено. Зверніться до менеджера.</div>' : ''}
      <div class="home2">
        <aside class="home2-side">
          ${news || ''}
          <div class="card home2-act">
            <span class="an7-h">Швидкі дії</span>
            ${canEdit && !paused ? '<a class="btn primary" href="#/porders/new">+ Нова закупівля</a><a class="btn" href="#/pclients/new">+ Замовлення клієнта</a>' : ''}
            <a class="btn" href="#/pcatalog">Каталог і прайс</a>
            <a class="btn" href="#/pstatement">Взаєморозрахунки</a>
            <a class="btn" href="#/pclaims">Обміни й брак</a>
            <a class="btn" href="#/pstats">Аналітика продажів</a>
          </div>
          ${d.manager ? `<div class="card form-stack"><span class="an7-h">Ваш менеджер</span><b>${esc(d.manager.name)}</b><span class="small muted">Пишіть у вашу Telegram-групу з Ековент — менеджер там.</span></div>` : ''}
          ${lim && (lim.open?.limit || lim.unpaid?.limit) ? `<div class="card form-stack"><span class="an7-h">Ліміти</span>
            ${lim.open?.limit ? `<div class="lim-row small"><span><span>Відкрита закупівля</span><b>${uah0(lim.open.total || 0)}</b></span>${bar(lim.open.total || 0, lim.open.limit)}<span class="muted">з ліміту ${uah0(lim.open.limit)}</span></div>` : ''}
            ${lim.unpaid?.limit ? `<div class="lim-row small"><span><span>Неоплачені закупівлі</span><b>${uah0(lim.unpaid.total)}</b></span>${bar(lim.unpaid.total, lim.unpaid.limit)}<span class="muted">з ліміту ${uah0(lim.unpaid.limit)}</span></div>` : ''}
          </div>` : ''}
        </aside>
        <div class="home2-main">
          <div class="kpis" style="margin:0">
            <div class="kpi ${d.debt.overdue ? 'kpi-bad' : ''}"><span class="kpi-l">Борг</span><span class="kpi-v">${uah(d.debt.total)}</span>
              ${d.debt.overdue ? `<span class="badge bad">прострочено ${uah(d.debt.overdue)}</span>` : '<span class="muted small">прострочень немає</span>'}</div>
            <div class="kpi"><span class="kpi-l">Найближча оплата</span>${d.debt.next
    ? `<span class="kpi-v">${fmtDay(d.debt.next.due_date)}</span><a class="small" href="#/porders/${d.debt.next.id}">${esc(d.debt.next.number)} · ${uah(d.debt.next.due)}</a>`
    : '<span class="kpi-v">—</span><span class="muted small">рахунків зі строком немає</span>'}</div>
            ${d.postpay.days ? `<div class="kpi"><span class="kpi-l">Відстрочка ${d.postpay.days} дн.</span><span class="kpi-v">${uah(d.postpay.used)}</span>
              <span class="muted small">${d.postpay.limit ? `з ${uah(d.postpay.limit)}` : 'використано'}</span></div>` : ''}
          </div>
          <div class="card">
            <h3>Чекає ваших дій</h3>
            ${d.todo.length ? `<div class="todo-list">${d.todo.map((t) => `<a class="todo ${t.bad ? 'bad' : 'warn'}" href="${esc(t.link)}"><span>${esc(t.text)}</span><span class="todo-go" aria-hidden="true">→</span></a>`).join('')}</div>`
    : '<p class="muted" style="margin:0">Нічого не чекає — усе підтверджено.</p>'}
          </div>
          <div class="card">
            <div class="head-row" style="margin-bottom:6px"><h3 style="margin:0">Що відбувається</h3>
              <div class="btn-row" style="flex-wrap:wrap">${Object.entries(FEED_KINDS).map(([k, v]) => `<button type="button" class="chip ${st === k ? 'on' : ''}" data-hf="${k}">${v}</button>`).join('')}</div></div>
            <div id="hfList"></div>
          </div>
        </div>
      </div>`;
    $$('[data-hf]').forEach((b) => (b.onclick = () => { viewPartnerHome.st = b.dataset.hf; drawFeed(); }));
    drawFeed();
  }

  // ---------- акт звірки взаєморозрахунків (партнер — свій; адмін — будь-якого партнера) ----------
  // Фільтри: партнер, юрособа партнера, наша юрособа (постачальник із PDF), період. Вивантаження: Word (як в 1С), Excel,
  // .zip з PDF рахунків і накладних періоду; адмін — ще й надіслати акт партнеру в Telegram.
  const KIND = { waybill: ['Накладна', ''], invoice: ['Рахунок', 'warn'], pay: ['Оплата', 'ok'], manual: ['Оплата', 'ok'] };
  const safe = (s) => String(s).replace(/[\\/:*?"<>|]+/g, '_');
  const saveBlob = (blob, name) => { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); };
  async function viewStatement(partnerId = '') {
    const admin = !ctx.can?.('b2b.partner');
    const partners = admin ? await api('GET', '/api/b2b/partners') : [];
    if (admin && !partnerId && partners.length) partnerId = String(partners[0].id);
    const q = new URLSearchParams(location.hash.split('?')[1] || '');
    const from = q.get('from') || monthStart();
    const to = q.get('to') || kyivToday();
    const entity = q.get('entity') || '';
    const seller = q.get('seller') || '';
    const url = admin ? `/api/b2b/partners/${partnerId}/statement` : '/api/b2b/p/statement';
    const quickOn = Object.keys(QUICK).find((k) => { const [x, y] = QUICK[k][1](); return x === from && y === to; }) || '';
    main.innerHTML = '<div class="head-row"><h2>Акт звірки взаєморозрахунків</h2></div><div class="card muted">Завантаження…</div>';
    if (admin && !partnerId) { main.innerHTML = '<div class="head-row"><h2>Акт звірки взаєморозрахунків</h2></div><div class="card muted">Партнерів ще немає.</div>'; return; }
    let d = null; let err = '';
    try { d = await api('GET', `${url}?${new URLSearchParams({ from, to, entity, seller })}`); } catch (e) { err = e.message; }
    const ents = d?.entities || [];
    const sellers = d?.sellers || [];
    const aside = `${admin ? fpGroup('Партнер', `<select id="stP" aria-label="Партнер">${partners.map((p) => `<option value="${p.id}" ${String(p.id) === String(partnerId) ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>`) : ''}
        ${fpGroup(admin ? 'Юрособа партнера' : 'Ваша юрособа', `<select id="stE" aria-label="Юрособа партнера"><option value="">Усі юрособи</option>${ents.map((e) => `<option value="${e.id}" ${String(e.id) === entity ? 'selected' : ''}>${esc(e.name)}${e.code ? ` (${esc(e.code)})` : ''}${e.active ? '' : ' — прихована'}</option>`).join('')}</select>`)}
        ${fpGroup('Юрособа Ековент', `<select id="stS" aria-label="Юрособа Ековент"><option value="">Усі</option>${sellers.map((x) => `<option value="${esc(x.key)}" ${x.key === seller ? 'selected' : ''}>${esc(x.name)}${x.code ? ` (${esc(x.code)})` : ''}</option>`).join('')}</select>`)}
        ${fpGroup('Період', Object.entries(QUICK).map(([k, [label]]) => fpBtn(`<span>${label}</span>`, quickOn === k, `data-sq="${k}"`)).join(''))}
        ${fpGroup('Свій період', `<div class="an7-dates ${quickOn ? '' : 'on'}"><label class="small muted" for="stFrom">З</label><input type="date" id="stFrom" value="${from}"><label class="small muted" for="stTo">По</label><input type="date" id="stTo" value="${to}"></div>`)}
        <button type="button" class="btn primary" id="stGo">Показати</button>`;
    main.innerHTML = `
      <div class="head-row"><h2>Акт звірки взаєморозрахунків</h2></div>
      ${fpLayout(aside, '<div id="stBody"></div>', { summary: `${fmtDay(from)} – ${fmtDay(to)}` })}`;
    wireFp();
    const go = (over = {}) => {
      const base = admin ? `#/b2bstatement/${over.p ?? $('#stP').value}` : '#/pstatement';
      const ps = new URLSearchParams({ from: $('#stFrom').value, to: $('#stTo').value });
      const e = over.p ? '' : $('#stE').value; const sv = over.p ? '' : $('#stS').value;
      if (e) ps.set('entity', e); if (sv) ps.set('seller', sv);
      location.hash = `${base}?${ps}`;
    };
    $('#stGo').onclick = () => go();
    if (admin) $('#stP').onchange = () => go({ p: $('#stP').value });
    $('#stE').onchange = () => go();
    $('#stS').onchange = () => go();
    $$('[data-sq]').forEach((b) => (b.onclick = () => { const [x, z] = QUICK[b.dataset.sq][1](); $('#stFrom').value = x; $('#stTo').value = z; go(); }));
    if (err) { $('#stBody').innerHTML = `<div class="alert bad">${esc(err)}</div>`; return; }
    const ent = d.entity;
    const their = ent ? { name: ent.name, code: ent.code } : { name: d.partner, code: '' };
    const our = d.seller ? { name: d.seller.name, code: d.seller.code } : { name: 'Ековент', code: '' };
    const noSeller = d.rows.some((r) => (r.kind === 'waybill' || r.kind === 'invoice') && !r.seller);
    const files = d.files || [];
    $('#stBody').innerHTML = `
      <div class="kpis">
        <div class="kpi"><span class="kpi-l">Сальдо на ${fmtDay(d.from)}</span><span class="kpi-v">${uah(d.opening)}</span></div>
        <div class="kpi"><span class="kpi-l">Дебет (відвантажено)</span><span class="kpi-v">${uah(d.debit)}</span></div>
        <div class="kpi"><span class="kpi-l">Кредит (оплачено)</span><span class="kpi-v">${uah(d.credit)}</span></div>
        <div class="kpi ${d.closing > 0.004 ? 'kpi-bad' : ''}"><span class="kpi-l">Сальдо на ${fmtDay(d.to)}</span><span class="kpi-v">${uah(d.closing)}</span>
          <span class="muted small">${d.closing > 0.004 ? 'борг партнера' : d.closing < -0.004 ? 'переплата партнера' : 'розрахунки закрито'}</span></div>
      </div>
      <div class="card act-card">
        <div class="act-title"><b>Акт звірки взаємних розрахунків</b><div class="small muted">за період ${fmtDay(d.from)} – ${fmtDay(d.to)} між ${esc(our.name)}${our.code ? ` (${esc(our.code)})` : ''} та ${esc(their.name)}${their.code ? ` (${esc(their.code)})` : ''}</div></div>
        ${!d.seller && sellers.length > 1 ? '<div class="alert warn small">В акті документи кількох юросіб Ековент. Для підпису оберіть одну в «Юрособа Ековент».</div>' : ''}
        ${!ent && ents.length > 1 ? `<div class="alert warn small">В акті всі юрособи ${admin ? 'партнера' : 'вашої компанії'}. Для підпису оберіть одну.</div>` : ''}
        ${noSeller ? '<div class="alert info small">У частини документів не вказано юрособу Ековент: вона заповнюється з PDF рахунку чи накладної, або вручну в закупівлі («Рахунок і накладна»).</div>' : ''}
        <div class="btn-row" style="margin:8px 0">
          <button class="btn primary" id="stDocx">Акт .docx (як в 1С)</button>
          <button class="btn" id="stXlsx">Excel</button>
          <button class="btn" id="stZip" ${files.length ? '' : 'disabled'}>Рахунки й накладні (.zip) · ${files.length} PDF</button>
          ${admin ? '<button class="btn" id="stTg">Надіслати партнеру в Telegram</button>' : ''}
        </div>
        <div class="table-wrap"><table class="list act-table"><thead><tr><th>Дата</th><th>Документ</th><th class="r">Дебет</th><th class="r">Кредит</th><th class="r">Сальдо</th></tr></thead><tbody>
          <tr class="act-sum"><td colspan="2">Сальдо на ${fmtDay(d.from)}</td><td class="r">${d.opening > 0 ? uah(d.opening) : ''}</td><td class="r">${d.opening < 0 ? uah(-d.opening) : ''}</td><td class="r">${uah(d.opening)}</td></tr>
          ${d.rows.map((r) => `<tr><td class="nowrap">${fmtDay(r.date)}</td><td><span class="badge ${KIND[r.kind]?.[1] || ''}">${KIND[r.kind]?.[0] || r.kind}</span> ${esc(r.doc)}
              ${r.kind === 'waybill' || r.kind === 'invoice' ? ` · <a href="#/${admin ? 'b2borders' : 'porders'}/${r.order_id}">${esc(r.number)}</a>${r.seller ? ` <span class="small muted">· ${esc(r.seller)}</span>` : ''}` : ''}
              ${r.payer && r.kind !== 'waybill' && r.kind !== 'invoice' ? `<div class="small muted">${esc(r.payer)}</div>` : ''}</td>
            <td class="r nowrap">${r.debit ? uah(r.debit) : ''}</td><td class="r nowrap">${r.credit ? uah(r.credit) : ''}</td><td class="r nowrap"><b>${uah(r.balance)}</b></td></tr>`).join('')}
          <tr class="act-sum"><td colspan="2">Обороти за період</td><td class="r">${uah(d.debit)}</td><td class="r">${uah(d.credit)}</td><td></td></tr>
          <tr class="act-sum"><td colspan="2">Сальдо на ${fmtDay(d.to)}</td><td class="r">${d.closing > 0 ? uah(d.closing) : ''}</td><td class="r">${d.closing < 0 ? uah(-d.closing) : ''}</td><td class="r">${uah(d.closing)}</td></tr>
        </tbody></table></div>
      </div>
      <p class="muted small" style="margin-top:12px">Дебет — видаткові накладні за їхньою датою (поки накладної немає — рахунок); кредит — платежі, зараховані в ці документи, і оплати, позначені вручну.
        PDF рахунків і накладних, видалені до 30.11.2026 (тоді їх зберігали 30 днів), у .zip не потраплять — в акті вони є з номерами й сумами.</p>`;
    const base = `Акт звірки ${their.name} ${d.from}—${d.to}`;
    $('#stXlsx').onclick = () => {
      const kindTxt = (r) => KIND[r.kind]?.[0] || r.kind;
      downloadXlsx(safe(`${base}.xlsx`), [{
        name: 'Акт звірки',
        cols: [{ title: 'Дата', width: 12 }, { title: 'Операція', width: 12 }, { title: 'Документ', width: 46 }, { title: 'Закупівля', width: 11 }, { title: 'Постачальник', width: 30 },
          { title: 'Дебет, грн', width: 15, fmt: 'money' }, { title: 'Кредит, грн', width: 15, fmt: 'money' }, { title: 'Сальдо, грн', width: 15, fmt: 'money' }],
        rows: [['', 'Сальдо на початок', fmtDay(d.from), '', '', '', '', d.opening],
          ...d.rows.map((r) => [fmtDay(r.date), kindTxt(r), r.doc, r.number, r.seller || '', r.debit || '', r.credit || '', r.balance]),
          ['', 'Обороти', '', '', '', d.debit, d.credit, ''], ['', 'Сальдо на кінець', fmtDay(d.to), '', '', '', '', d.closing]],
      }]);
      toast('Excel завантажено');
    };
    const docx = async () => {
      if (!window.docx) throw new Error('Бібліотека Word ще завантажується — спробуйте за секунду.');
      const { exportActDocx } = await import('../act-docx.js');
      return exportActDocx(d, our, their);
    };
    $('#stDocx').onclick = async (e) => {
      const btn = e.currentTarget; // після await e.currentTarget уже null
      btn.disabled = true;
      try { saveBlob(await docx(), safe(`${base}.docx`)); toast('Акт завантажено'); } catch (er) { toast(er.message, true); }
      btn.disabled = false;
    };
    $('#stZip').onclick = async (e) => {
      const btn = e.currentTarget; btn.disabled = true;
      const { makeZip } = await import('../core/zip.js');
      const out = []; const miss = [];
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        btn.textContent = `Завантажую ${i + 1} з ${files.length}…`;
        try {
          const r = await fetch(`/api/b2b/${admin ? '' : 'p/'}files/${f.id}`, { credentials: 'same-origin' });
          if (!r.ok) throw new Error(String(r.status));
          out.push({ name: `${f.number} ${f.kind === 'invoice' ? 'рахунок' : 'накладна'} — ${f.name}`, bytes: new Uint8Array(await r.arrayBuffer()) });
        } catch { miss.push(f.name); }
      }
      if (out.length) saveBlob(makeZip(out), safe(`${base} — документи.zip`));
      toast(miss.length ? `Архів: ${out.length} файлів; не вдалося завантажити ${miss.length}` : `Архів: ${out.length} файлів`, Boolean(miss.length) && !out.length);
      btn.textContent = `Рахунки й накладні (.zip) · ${files.length} PDF`; btn.disabled = false;
    };
    if ($('#stTg')) $('#stTg').onclick = async (e) => {
      const btn = e.currentTarget; btn.disabled = true;
      try {
        const blob = await docx();
        const name = safe(`${base}.docx`);
        const r = await fetch(`/api/b2b/partners/${partnerId}/act-send`, { method: 'POST', credentials: 'same-origin', body: blob,
          headers: { 'Content-Type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name), 'x-caption': encodeURIComponent(`Акт звірки ${fmtDay(d.from)} – ${fmtDay(d.to)}: ${our.name} — ${their.name}`) } });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || `Помилка ${r.status}`);
        toast(`Акт надіслано в Telegram${j.group ? ' (і в групу партнера)' : ''}`);
      } catch (er) { toast(er.message, true); }
      btn.disabled = false;
    };
  }

  return { viewHome, viewPartnerHome, viewStatement };
}
