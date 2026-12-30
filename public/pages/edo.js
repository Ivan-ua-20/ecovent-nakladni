// «Документообіг» (пробний, лише власник): документи PDF, підпис файлом КЕП, перевірка підписів.
// Ключ і пароль обробляються лише в цьому браузері (core/kep-worker.js) і нікуди не надсилаються.
import { esc } from '../invoice.js';
import { $, $$, main, api, toast, modal, confirmDanger, fmtDateTime } from '../core/ui.js';
import { openKep, fromB64, toB64, sha256 } from '../core/kep.js';
import { signedCopy, signCode } from '../core/kep-copy.js';

const MB = 1024 * 1024;
const kb = (n) => (n >= MB ? `${(n / MB).toFixed(1).replace('.', ',')} МБ` : `${Math.max(1, Math.round(n / 1024))} КБ`);
const day = (t) => (t ? new Date(t).toLocaleDateString('uk-UA') : '');
const dt = (t) => (t ? fmtDateTime(new Date(t).toISOString()) : '');
const bytesOf = async (file) => new Uint8Array(await file.arrayBuffer());
const saveAs = (bytes, name, type = 'application/octet-stream') => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([bytes], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
};
const fileBytes = async (url) => {
  const r = await fetch(url);
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Файл не завантажився. Спробуйте ще раз.');
  return new Uint8Array(await r.arrayBuffer());
};
const isPdf = (b) => Boolean(b) && String.fromCharCode(...b.subarray(0, 5)) === '%PDF-';
// Перегляд документа прямо на сторінці (на телефоні — кнопкою в новій вкладці). Повертає адресу файлу.
let shown = '';
function showPdf(box, bytes, note) {
  if (shown) URL.revokeObjectURL(shown);
  shown = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
  box.innerHTML = `<div class="edo-view-h"><h3>Перегляд</h3><span class="small muted">${esc(note)}</span></div><iframe class="edo-view" title="Перегляд документа" src="${shown}#navpanes=0&view=FitH"></iframe>`;
  return shown;
}
const COPY_NOTE = 'Відмітки про підписи внизу кожної сторінки';
export function signHtml(s, ours = []) {
  const mine = ours.find((o) => o.code && [s.company, s.personal].includes(o.code));
  const st = s.ok ? (s.status === 'good' ? ['ok', 'Дійсний'] : ['ok', 'Підпис вірний']) : ['bad', 'Не пройшов перевірку'];
  const rows = [
    ['Код', [...new Set([s.company, s.personal])].filter(Boolean).map((x) => `${x.length === 8 ? 'ЄДРПОУ' : 'ІПН'} ${x}`).join(', ')],
    ['Посада', s.title],
    ['Організація', s.org],
    ['Надавач', s.issuer],
    ['Підписано', dt(s.stampedAt || s.signedAt)],
    ['Позначка часу', s.stampedAt ? 'є, від надавача' : s.ok ? 'немає: час узято з комп\'ютера' : ''],
    ['Сертифікат', s.to ? `діє до ${day(s.to)}` : ''],
    ['Стан', !s.ok ? '' : s.status === 'good' ? 'чинний, підтвердив надавач' : s.status === 'revoked' ? 'скасований уже після підписання' : 'надавач зараз не підтвердив'],
  ].filter((r) => r[1]);
  return `<section class="edo-sign"><div class="edo-sign-h"><b>${esc(s.name || 'Підписувач невідомий')}</b><span class="badge ${st[0]}">${st[1]}</span>${s.stamp ? '<span class="badge">Печатка</span>' : ''}${mine ? `<span class="badge info">Наш: ${esc(mine.name)}</span>` : ''}</div>
    ${s.problem ? `<div class="alert bad">${esc(s.problem)}</div>` : ''}
    <dl>${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl></section>`;
}

export function createEdoPages() {
  let seq = 0;

  // ---------- список ----------
  async function viewList() {
    const my = ++seq;
    main.innerHTML = `<div class="head-row"><h2>Документообіг</h2><div class="btn-row"><button class="btn" id="edB2b">Взяти із закупівлі B2B</button><button class="btn primary" id="edAdd">Додати PDF</button></div></div>
      <div class="alert info edo-gap">Пробний розділ. Його бачите лише ви, контрагентам нічого не надсилається.</div>
      <div class="card" id="edOut"><span class="spinner"></span> Завантажую…</div>`;
    $('#edAdd').onclick = () => addDialog(kinds);
    $('#edB2b').onclick = () => sourceDialog();
    let kinds = {};
    const d = await api('GET', '/api/edo/docs');
    if (my !== seq || !$('#edOut')) return;
    kinds = d.kinds;
    $('#edOut').innerHTML = d.rows.length ? `<div class="table-wrap"><table class="list"><thead><tr><th>Документ</th><th>Вид</th><th>Стан</th><th>Хто підписав</th><th>Додано</th></tr></thead><tbody>
      ${d.rows.map((r) => `<tr class="click" data-id="${r.id}"><td><b>${esc(r.title)}</b>${r.source ? `<div class="small muted">${esc(r.source)}</div>` : ''}</td><td>${esc(kinds[r.kind] || '')}</td>
        <td>${r.signs ? `<span class="badge ok">Підписано${r.signs > 1 ? `: ${r.signs}` : ''}</span>` : '<span class="badge warn">Чекає підпису</span>'}</td><td>${esc(r.signers || '—')}</td><td>${esc(fmtDateTime(r.created_at))}</td></tr>`).join('')}</tbody></table></div>`
      : '<div class="edo-empty"><h3>Документів ще немає</h3><p class="muted">Додайте рахунок у PDF або візьміть готовий із закупівлі B2B, а потім підпишіть його файлом КЕП.</p></div>';
    $$('#edOut [data-id]').forEach((tr) => (tr.onclick = () => { location.hash = `#/edo/${tr.dataset.id}`; }));
  }

  const upload = (bytes, name, q) => fetch(`/api/edo/docs?${new URLSearchParams(q)}`, { method: 'POST', headers: { 'Content-Type': 'application/pdf', 'X-File-Name': encodeURIComponent(name) }, body: bytes })
    .then(async (r) => { const j = await r.json().catch(() => ({})); if (!r.ok) throw Object.assign(new Error(j.error || 'Документ не додано. Спробуйте ще раз.'), { id: j.id }); return j; });

  function addDialog(kinds) {
    const m = modal('Додати документ', `<form id="edF" class="edo-form"><label class="f"><span>Файл PDF, до 5 МБ</span><input type="file" id="edFile" accept="application/pdf,.pdf" required></label>
      <label class="f"><span>Вид документа</span><select id="edKind">${Object.entries(kinds).map(([k, t]) => `<option value="${k}">${esc(t)}</option>`).join('')}</select></label>
      <label class="f"><span>Назва</span><input id="edTitle" maxlength="200" placeholder="Напр. Рахунок № 125 від 30.12.2026"></label><div id="edErr" role="alert"></div></form>`,
    { footer: '<button class="btn" data-close>Скасувати</button><button class="btn primary" form="edF" id="edGo">Додати</button>' });
    $('#edFile', m.el).onchange = (e) => { const f = e.target.files[0]; if (f && !$('#edTitle', m.el).value) $('#edTitle', m.el).value = f.name.replace(/\.pdf$/i, ''); };
    $('#edF', m.el).onsubmit = async (e) => {
      e.preventDefault();
      const f = $('#edFile', m.el).files[0];
      $('#edGo', m.el).disabled = true;
      try {
        if (f.size > 5 * MB) throw new Error('Файл завеликий (до 5 МБ).');
        const r = await upload(await bytesOf(f), f.name, { title: $('#edTitle', m.el).value, kind: $('#edKind', m.el).value });
        m.close();
        location.hash = `#/edo/${r.id}`;
      } catch (er) { showErr(m, er); $('#edGo', m.el).disabled = false; }
    };
  }
  const showErr = (m, er) => { $('#edErr', m.el).innerHTML = `<div class="alert bad">${esc(er.message)}${er.id ? ` <a href="#/edo/${er.id}" data-close>Відкрити його</a>` : ''}</div>`; };

  async function sourceDialog() {
    const m = modal('Документи із закупівель B2B', '<div id="edErr" role="alert"></div><div id="edS"><span class="spinner"></span> Завантажую…</div>', { wide: true });
    let rows;
    try { ({ rows } = await api('GET', '/api/edo/sources')); } catch (er) { $('#edS', m.el).innerHTML = ''; showErr(m, er); return; }
    const title = (r) => `${r.kind === 'invoice' ? 'Рахунок' : 'Видаткова накладна'}${(r.kind === 'invoice' ? r.invoice_no : r.waybill_no) ? ` № ${r.kind === 'invoice' ? r.invoice_no : r.waybill_no}` : ''}`;
    $('#edS', m.el).innerHTML = rows.length ? `<p class="small muted">Останні рахунки й накладні. Береться копія, закупівля не змінюється.</p><div class="edo-src">${rows.map((r, i) => `<button class="edo-src-i" data-i="${i}"><b>${esc(title(r))}</b><span>${esc(r.partner || '')}, B2B-${r.order_id}</span><span class="muted">${esc(day(r.created_at))}, ${kb(r.size)}</span></button>`).join('')}</div>` : '<p class="muted">У закупівлях ще немає рахунків чи накладних у PDF.</p>';
    $$('[data-i]', m.el).forEach((b) => (b.onclick = async () => {
      const r = rows[b.dataset.i];
      $$('[data-i]', m.el).forEach((x) => { x.disabled = true; });
      try {
        const x = await upload(await fileBytes(`/api/b2b/files/${r.id}`), r.name, { title: title(r), kind: r.kind, source: `B2B-${r.order_id}, ${r.partner || ''}`, ref: `b2b:${r.id}` });
        m.close();
        location.hash = `#/edo/${x.id}`;
      } catch (er) { showErr(m, er); $$('[data-i]', m.el).forEach((x) => { x.disabled = false; }); }
    }));
  }

  // ---------- документ ----------
  async function viewDoc(id) {
    const my = ++seq;
    main.innerHTML = '<div class="card"><span class="spinner"></span> Завантажую…</div>';
    const d = await api('GET', `/api/edo/docs/${id}`);
    if (my !== seq) return;
    const { doc, signs } = d;
    const url = `/api/edo/docs/${doc.id}/file`;
    main.innerHTML = `<p class="edo-back"><a href="#/edo">← Усі документи</a></p>
      <div class="head-row"><h2>${esc(doc.title)}</h2><span class="badge ${signs.length ? 'ok' : 'warn'}">${signs.length ? 'Підписано' : 'Чекає підпису'}</span></div>
      <div class="edo-grid"><div>
        <div class="card"><div class="edo-file"><div><b>${esc(doc.name)}</b><div class="small muted">${esc([doc.kind_name, kb(doc.size), doc.source].filter(Boolean).join(', '))}</div></div>
          <a class="btn" href="${url}" target="_blank" rel="noopener">${signs.length ? 'Відкрити без відміток' : 'Відкрити документ'}</a></div>
          ${signs.length ? '<div class="btn-row edo-gap" id="edCopy"><span class="small muted"><span class="spinner"></span> Готую документ з відмітками про підписи…</span></div>' : ''}
          <div class="btn-row edo-gap"><button class="btn ${signs.length ? '' : 'primary'}" id="edSign">${signs.length ? 'Додати ще підпис' : 'Підписати КЕП'}</button>${signs.length ? '<button class="btn" id="edP7s">Завантажити з підписом (.p7s)</button>' : ''}</div></div>
        <div class="card edo-gap"><h3>Підписи</h3><div id="edSigns">${signs.length ? '<span class="spinner"></span> Перевіряю підписи…' : '<p class="muted">Документ ще ніхто не підписав.</p>'}</div>
          ${signs.length ? '<p class="small muted">Незалежна перевірка: завантажте файл .p7s і відкрийте його на <a href="https://czo.gov.ua/verify" target="_blank" rel="noopener">czo.gov.ua/verify</a>, це сайт державного центру.</p>' : ''}</div>
        <div class="card edo-gap edo-wide" id="edView"><span class="spinner"></span> Відкриваю документ…</div></div>
      <div><div class="card"><h3>Історія</h3><ul class="edo-log">${d.events.map((e) => `<li><b>${esc(e.text)}</b><span class="small muted">${esc(fmtDateTime(e.at))}${e.who ? `, ${esc(e.who)}` : ''}</span></li>`).join('')}</ul>
        <button class="btn sm danger" id="edDel">Прибрати зі списку</button></div></div></div>`;
    $('#edDel').onclick = async () => {
      if (!(await confirmDanger(`Прибрати «${doc.title}»?`, 'Документ зникне зі списку. Файл і підписи лишаться в базі порталу.', 'Прибрати'))) return;
      try { await api('DELETE', `/api/edo/docs/${doc.id}`); location.hash = '#/edo'; } catch (er) { toast(er.message, true); }
    };
    let pdf = null;
    const getPdf = async () => {
      if (pdf) return pdf;
      const b = await fileBytes(url);
      if (await sha256(b) !== doc.sha256) throw new Error('Файл на порталі не збігається з доданим. Підписувати його не можна, додайте документ ще раз.');
      return (pdf = b);
    };
    $('#edSign').onclick = () => signDialog(doc, getPdf, d.ours, () => viewDoc(id));
    if (!signs.length) {
      try { const b = await getPdf(); if (my === seq && $('#edView')) showPdf($('#edView'), b, 'Ще без підписів'); }
      catch (er) { if (my === seq && $('#edView')) $('#edView').innerHTML = `<div class="alert bad">${esc(er.message)}</div>`; }
      return;
    }
    $('#edP7s').onclick = async (e) => {
      const kep = openKep();
      e.target.disabled = true;
      try { saveAs(await kep.pack({ data: await getPdf(), p7s: signs.map((s) => fromB64(s.p7s)) }), `${doc.name}.p7s`, 'application/pkcs7-signature'); }
      catch (er) { toast(er.message, true); }
      kep.close();
      e.target.disabled = false;
    };
    const kep = openKep();
    let html;
    let data = null;
    const all = [];
    try {
      data = await getPdf();
      for (const s of signs) all.push(...(await kep.verify({ data, p7s: fromB64(s.p7s) })).signs);
      html = all.map((s) => signHtml(s, d.ours)).join('');
    } catch (er) { html = `<div class="alert bad">${esc(er.message)}</div>`; }
    kep.close();
    if (my !== seq || !$('#edSigns')) return;
    $('#edSigns').innerHTML = html;
    if (!data) { $('#edCopy').innerHTML = ''; $('#edView').hidden = true; return; }
    await offerCopy({ data, signs: all, title: doc.title, name: doc.name, btns: $('#edCopy'), view: $('#edView'), alive: () => my === seq });
  }

  // Примірник з відмітками: перегляд, друк, збереження. Відмітки — лише коли всі підписи пройшли перевірку.
  async function offerCopy({ data, signs, title, name, btns, view, alive }) {
    let copy = null;
    let why = '';
    if (!signs.length || signs.some((s) => !s.ok)) why = 'Не всі підписи пройшли перевірку, тому показано документ без відміток.';
    else try { copy = await signedCopy(data, signs, title); } catch (er) { why = er.message; }
    if (!alive()) return;
    const href = showPdf(view, copy || data, copy ? COPY_NOTE : 'Без відміток');
    btns.innerHTML = copy ? `<a class="btn primary" href="${href}" target="_blank" rel="noopener">Переглянути й надрукувати</a><button class="btn" data-save>Завантажити PDF</button>` : `<div class="alert warn">${esc(why)}</div>`;
    const save = $('[data-save]', btns);
    if (save) save.onclick = () => saveAs(copy, `${name.replace(/\.pdf$/i, '')} (з відмітками).pdf`, 'application/pdf');
  }

  // Крок 1 — файл ключа й пароль; крок 2 — чий це ключ і кнопка «Підписати».
  function signDialog(doc, getPdf, ours, done) {
    const kep = openKep();
    const m = modal('Підписати КЕП', `<form id="edK" class="edo-form" autocomplete="off"><p class="edo-doc">${esc(doc.title)}</p>
      <label class="f"><span>Файл ключа</span><input type="file" id="edKey" accept=".dat,.jks,.pfx,.p12,.pk8,.zs2,.zs3" required></label>
      <label class="f"><span>Пароль ключа</span><input type="password" id="edPw" autocomplete="new-password" required></label>
      <details><summary>Додати сертифікат окремо</summary><label class="f"><span>Файл .cer, якщо портал не знайде його сам</span><input type="file" id="edCer" accept=".cer,.crt,.pem" multiple></label></details>
      <p class="small muted">Ключ і пароль обробляє лише ваш браузер. Портал їх не отримує й не зберігає.</p><div id="edErr" role="alert"></div></form><div id="edStep2" hidden></div>`,
    { footer: '<button class="btn" data-close>Скасувати</button><button class="btn primary" form="edK" id="edGo">Прочитати ключ</button>', onClose: () => kep.close() });
    const go = $('#edGo', m.el);
    const busy = (t) => { go.disabled = Boolean(t); go.innerHTML = t ? `<span class="spinner"></span> ${t}` : go.dataset.t; };
    go.dataset.t = 'Прочитати ключ';
    $('#edK', m.el).onsubmit = async (e) => {
      e.preventDefault();
      const pw = $('#edPw', m.el);
      $('#edErr', m.el).innerHTML = '';
      busy('Відкриваю ключ…');
      try {
        const key = await bytesOf($('#edKey', m.el).files[0]);
        const certs = await Promise.all([...$('#edCer', m.el).files].map(bytesOf));
        const { rows } = await api('GET', '/api/edo/cas');
        const list = await kep.open({ key, password: pw.value, certs, cmp: rows.map((r) => r.cmp).filter(Boolean) });
        pw.value = '';
        step2(list);
      } catch (er) {
        if (!document.contains(m.el)) return;
        busy('');
        showErr(m, er);
        if (er.code === 'nocert') $('details', m.el).open = true;
        if (er.code === 'password') { pw.value = ''; pw.focus(); }
      }
    };
    function step2(list) {
      const who = (s) => ours.find((o) => o.code && [s.company, s.personal].includes(o.code));
      $('#edK', m.el).hidden = true;
      const box = $('#edStep2', m.el);
      box.hidden = false;
      box.innerHTML = `<p class="edo-doc">${esc(doc.title)}</p><div class="alert ok">Пароль правильний, ключ відкрито.</div>
        <div class="edo-keys" role="radiogroup" aria-label="Чиїм ключем підписати">${list.map((s, i) => `<label class="edo-key"><input type="radio" name="edI" value="${i}" ${i ? '' : 'checked'} ${s.status === 'revoked' ? 'disabled' : ''}><span><b>${esc(s.name)}</b>${s.stamp ? ' <span class="badge">Печатка</span>' : ''}
          <small>${esc([signCode(s) && `Код ${signCode(s)}`, who(s) && `на порталі: ${who(s).name}`].filter(Boolean).join(', '))}</small><small>${esc(s.issuer)}, діє до ${day(s.to)}</small>
          ${s.status === 'revoked' ? '<small class="edo-bad">Сертифікат скасовано або заблоковано. Підписати ним не можна.</small>' : s.status === 'unknown' ? '<small>Надавач зараз не підтвердив стан сертифіката.</small>' : ''}</span></label>`).join('')}</div>
        ${list.some((s) => who(s)) ? '' : '<div class="alert warn">Код цього ключа не збігається з жодним ФОП чи ТОВ на порталі. Перевірте, чи це потрібний ключ.</div>'}<div id="edErr2" role="alert"></div>`;
      $('input[name=edI]:not(:disabled)', box)?.click();
      go.removeAttribute('form');
      go.type = 'button';
      go.dataset.t = 'Підписати';
      busy('');
      go.disabled = !$('input[name=edI]:not(:disabled)', box);
      if (!go.disabled) go.focus();
      go.onclick = async () => {
        const i = Number($('input[name=edI]:checked', box).value);
        busy('Підписую…');
        $('#edErr2', box).innerHTML = '';
        try {
          const data = await getPdf();
          const r = await kep.sign(i, data);
          await api('POST', `/api/edo/docs/${doc.id}/signs`, { p7s: toB64(r.p7s), sha256: await sha256(data), serial: r.info.serial, signer: r.info.name, code: signCode(r.info), issuer: r.info.issuer });
          m.close();
          toast(r.info.stampedAt ? 'Документ підписано' : 'Документ підписано без позначки часу: надавач не відповів');
          done();
        } catch (er) { if (!document.contains(m.el)) return; busy(''); $('#edErr2', box).innerHTML = `<div class="alert bad">${esc(er.message)}</div>`; }
      };
    }
  }

  // ---------- перевірка будь-якого файлу .p7s ----------
  async function viewCheck() {
    const my = ++seq;
    main.innerHTML = `<div class="head-row"><h2>Перевірити підпис</h2></div><div class="card edo-narrow"><form id="edC" class="edo-form"><p class="muted">Файл перевіряється у вашому браузері й на портал не завантажується.</p>
      <label class="f"><span>Файл підпису .p7s</span><input type="file" id="edS7" accept=".p7s,.p7m,.sig" required></label>
      <label class="f"><span>Сам документ, якщо підпис окремим файлом</span><input type="file" id="edSd"></label>
      <div><button class="btn primary" id="edCg">Перевірити</button></div></form></div><div id="edCr" class="edo-narrow edo-gap" aria-live="polite"></div>`;
    $('#edC').onsubmit = async (e) => {
      e.preventDefault();
      const out = $('#edCr');
      const f = $('#edS7').files[0];
      const doc = $('#edSd').files[0];
      $('#edCg').disabled = true;
      out.innerHTML = '<div class="card"><span class="spinner"></span> Перевіряю…</div>';
      const kep = openKep();
      try {
        const r = await kep.verify({ p7s: await bytesOf(f), data: doc ? await bytesOf(doc) : null });
        out.innerHTML = `<div class="card"><h3>Підписів: ${r.signs.length}</h3>${r.signs.map((s) => signHtml(s)).join('')}${r.inner ? '<button class="btn" id="edIn">Завантажити документ без підпису</button>' : ''}<div class="btn-row edo-gap" id="edCopy"></div></div><div class="card edo-gap edo-wide" id="edView" hidden></div>`;
        if (r.inner) $('#edIn').onclick = () => saveAs(r.inner, f.name.replace(/\.(p7s|p7m|sig)$/i, '') || 'document');
        const src = r.inner || (doc && await bytesOf(doc));
        if (isPdf(src)) {
          const name = r.inner ? f.name.replace(/\.(p7s|p7m|sig)$/i, '') : doc.name;
          $('#edView').hidden = false;
          $('#edView').innerHTML = '<span class="spinner"></span> Готую документ з відмітками…';
          await offerCopy({ data: src, signs: r.signs, title: name.replace(/\.pdf$/i, ''), name, btns: $('#edCopy'), view: $('#edView'), alive: () => my === seq && Boolean($('#edView')) });
        }
      } catch (er) { out.innerHTML = `<div class="alert bad">${esc(er.message)}</div>`; }
      kep.close();
      if ($('#edCg')) $('#edCg').disabled = false;
    };
  }

  return { view: (id) => (/^\d+$/.test(id || '') ? viewDoc(id) : viewList()), viewCheck };
}
