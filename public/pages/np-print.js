// Друк документів Нової пошти: маркування 100×100 і експрес-накладна A4. Перед друком ТТН із забором кур'єром
// (адреса → …) — вікно «дата відправки й заявка на виклик кур'єра» (ТТН оновлюється в НП і додається до заявки).
// Використовують «Накладні», розділ «Нова пошта» і Рітейл Епіцентру.
import { esc } from '../invoice.js';
import { $, $$, api, toast, modal, confirmDanger } from '../core/ui.js';

// Вікно адресного забору: дата відправки (записується в ТТН) і заявка на виклик кур'єра (типово — найновіша).
// true — ТТН оновлено й додано до заявки, можна друкувати; false — скасовано.
const ddmm = (iso) => (/^\d{4}-\d{2}-\d{2}/.test(iso || '') ? iso.slice(0, 10).split('-').reverse().join('.') : iso || '');
const isoOfNp = (s) => { const m = /^(\d{2})\.(\d{2})\.(\d{4})/.exec(String(s || '')); return m ? `${m[3]}-${m[2]}-${m[1]}` : /^\d{4}-\d{2}-\d{2}/.test(String(s || '')) ? String(s).slice(0, 10) : ''; };
export function pickupDialog(pre0) {
  return new Promise((resolve) => {
    let pre = pre0;
    let done = false;
    const m = modal(`🚚 Адресний забір · ТТН ${pre.ttn}`, '<div id="pkBody"></div>', {
      wide: true,
      footer: '<button class="btn" data-close>Скасувати</button><button class="btn primary" id="pkGo">Зберегти й друкувати маркування</button>',
      onClose: () => { if (!done) resolve(false); },
    });
    const draw = () => {
      const calls = [...pre.calls].sort((x, y) => (isoOfNp(y.date) || '').localeCompare(isoOfNp(x.date) || '') || y.number.localeCompare(x.number));
      const def = pre.already?.call || calls[0]?.number || '';
      const callDay = (n) => isoOfNp(calls.find((x) => x.number === n)?.date);
      const startDay = [pre.already?.date, callDay(def), pre.date].find((d) => d && d >= pre.today) || pre.today;
      $('#pkBody', m.el).innerHTML = `<form id="pkF" class="form-stack">
        <div class="alert warn small">Посилку забере <b>кур’єр Нової пошти з адреси</b>${pre.accountName ? ` (кабінет ${esc(pre.accountName)})` : ''}. Оберіть дату відправки і заявку на виклик кур’єра — ТТН буде оновлено й додано до заявки, після цього надрукується маркування.</div>
        ${pre.already ? `<div class="small">Уже додано до заявки <b>${esc(pre.already.call)}</b>${pre.already.date ? ` · відправка ${esc(ddmm(pre.already.date))}` : ''}.</div>` : ''}
        <label class="f" style="max-width:260px"><span>Дата відправки${pre.date ? ` (зараз у ТТН: ${esc(ddmm(pre.date))})` : ''}</span><input type="date" name="date" value="${esc(startDay)}" min="${esc(pre.today)}" required></label>
        <fieldset class="form-stack" style="border:1px solid var(--line);border-radius:10px;padding:10px 12px;margin:0">
          <legend class="small"><b>Виклик кур’єра</b></legend>
          ${pre.calls_error ? `<div class="alert bad small">Список заявок не отримано: ${esc(pre.calls_error)}</div>` : ''}
          ${calls.length ? calls.map((x) => `<label style="display:flex;gap:8px;align-items:flex-start"><input type="radio" name="call" value="${esc(x.number)}" ${x.number === def ? 'checked' : ''}>
            <span><b>${esc(x.number)}</b> · ${esc(x.date)}${x.interval ? ` ${esc(x.interval)}` : ''}${x.status ? ` · ${esc(x.status)}` : ''}${x.address ? `<br><span class="small muted">${esc(x.address)}</span>` : ''}</span></label>`).join('')
            : '<div class="alert warn small">Активних заявок на виклик кур’єра немає (виконані не показуємо). Створіть заявку в кабінеті НП і натисніть «Оновити список» — або впишіть її номер.</div>'}
          <label style="display:flex;gap:8px;align-items:center"><input type="radio" name="call" value="__own" ${calls.length ? '' : 'checked'}> Інша заявка, номер: <input name="own" placeholder="102-92353804" style="max-width:170px" inputmode="numeric"></label>
          <div class="btn-row"><a class="btn small" href="https://new.novaposhta.ua/" target="_blank" rel="noopener">＋ Створити заявку в кабінеті НП ↗</a><button type="button" class="btn small" id="pkReload">↻ Оновити список</button></div>
        </fieldset></form>`;
      const f = $('#pkF', m.el);
      $$('[name=call]', f).forEach((r) => (r.onchange = () => { const d = callDay(r.value); if (d && d >= pre.today) f.date.value = d; }));
      f.own.oninput = () => { f.querySelector('[value=__own]').checked = true; };
      $('#pkReload', m.el).onclick = async (e) => {
        e.currentTarget.disabled = true;
        try { pre = await api('POST', '/api/np/pickup/prepare', { ttn: pre.ttn, account: pre.accountId }); draw(); }
        catch (er) { toast(er.message, true); draw(); }
      };
    };
    draw();
    $('#pkGo', m.el).onclick = async (e) => {
      const btn = e.currentTarget;
      const f = $('#pkF', m.el);
      const v = f.querySelector('[name=call]:checked')?.value;
      const call = v === '__own' ? f.own.value.trim() : v;
      if (!call) { toast('Оберіть заявку на виклик кур’єра або впишіть її номер', true); return; }
      if (!f.date.value) { toast('Оберіть дату відправки', true); return; }
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner"></span> Оновлюю ТТН…';
      try {
        const r = await api('POST', '/api/np/pickup/apply', { ttn: pre.ttn, account: pre.accountId, date: f.date.value, call });
        toast(`ТТН ${pre.ttn} додано до заявки ${r.call}${r.dateChanged ? `, дата відправки ${ddmm(f.date.value)}` : ''}`);
        done = true; m.close(); resolve(true);
      } catch (er) { toast(er.message, true); btn.disabled = false; btn.textContent = 'Зберегти й друкувати маркування'; }
    };
  });
}


// Кілька PDF одним файлом — щоб складу друкувати все одразу. Бібліотеку вантажимо лише тут (вона велика).
async function mergePdf(list) {
  const { PDFDocument } = await import('../vendor/pdf-lib.js');
  const out = await PDFDocument.create();
  for (const data of list) {
    const src = await PDFDocument.load(data, { ignoreEncryption: true });
    (await out.copyPages(src, src.getPageIndices())).forEach((p) => out.addPage(p));
  }
  return new Blob([await out.save()], { type: 'application/pdf' });
}
const getPdf = async (url) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Файл не отримано.');
  return res.arrayBuffer();
};
// Відкрити для друку збережені PDF (одним файлом). true — відкрито.
export async function printFiles(urls, title = 'Документ') {
  const win = window.open('', '_blank');
  try {
    const list = await Promise.all(urls.map(getPdf));
    const url = URL.createObjectURL(list.length === 1 ? new Blob([list[0]], { type: 'application/pdf' }) : await mergePdf(list));
    if (win) win.location.href = url; else window.open(url, '_blank');
    toast(title);
    return true;
  } catch (e) { win?.close(); toast(e.message, true); return false; }
}

// Надрукувати документ ТТН. kind: 'mark' — маркування 100×100, 'doc' — експрес-накладна A4.
// before — адреси PDF, які йдуть перед документом НП (рахунок, накладна) — усе одним файлом.
// order — № замовлення для «Історії обробки». Повертає true, якщо PDF відкрито.
export async function printNp(ttn, { kind = 'mark', account = '', order = '', pickup = true, before = [] } = {}) {
  const win = window.open('', '_blank'); // одразу, у відповідь на натискання — інакше браузер заблокує вкладку
  if (win) win.document.write('<p style="font:16px sans-serif;padding:24px">Готую документ Нової пошти…</p>');
  try {
    let acc = account;
    if (pickup) {
      const pre = await api('POST', '/api/np/pickup/prepare', { ttn, account: account || undefined }).catch((e) => ({ error: e.message }));
      if (pre.error && !(await confirmDanger('Не вдалося перевірити ТТН',
        `Не вдалося перевірити, чи ТТН ${esc(ttn)} із забором кур’єром: ${esc(pre.error)}<br><br>Спробуйте ще раз за хвилину. Якщо друкуєте зараз — дату відправки й заявку кур’єра перевірте в кабінеті НП вручну.`,
        'Друкувати без перевірки'))) { win?.close(); return false; }
      if (pre.door) {
        if (win) win.document.body.innerHTML = '<p style="font:16px sans-serif;padding:24px">Оберіть дату відправки й виклик кур’єра у вікні порталу…</p>';
        if (!(await pickupDialog(pre))) { win?.close(); return false; }
      }
      acc = pre.accountId || account;
    }
    const q = new URLSearchParams({ ...(order ? { order } : {}), ...(acc ? { account: acc } : {}) }).toString();
    const res = await fetch(`/api/np/${kind === 'doc' ? 'document' : 'marking'}/${encodeURIComponent(ttn)}${q ? `?${q}` : ''}`);
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Документ Нової пошти не отримано.');
    let blob = await res.blob();
    if (before.length) {
      const own = await Promise.all(before.map(getPdf));
      try { blob = await mergePdf([...own, await blob.arrayBuffer()]); } catch { throw new Error('Не вдалося з’єднати документи в один файл — надрукуйте кожен окремою кнопкою.'); }
    }
    const url = URL.createObjectURL(blob);
    if (win) win.location.href = url; else window.open(url, '_blank');
    toast(`${kind === 'doc' ? 'Експрес-накладна' : 'Маркування'} · ТТН ${ttn}`);
    return true;
  } catch (e) {
    win?.close();
    toast(e.message, true);
    return false;
  }
}
