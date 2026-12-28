// B2B «Наявність із сайту»: фід ecovent-expert (адреса, ключ, оновлення), товари без пари й вибір товару на сайті.
import { esc } from '../invoice.js';
import { $, $$, main, api, toast, modal, fmtDateTime } from '../core/ui.js';
import { siteBadge } from './b2b-shared.js';

// Вибрати, якому товару на сайті відповідає товар LP-CRM. p: { product_id, name, site_id }.
export function sitePairModal(p, done) {
  const m = modal('Товар на сайті', `<div class="form-stack">
      <div><b>${esc(p.name)}</b><div class="small muted">ID ${p.product_id} у LP-CRM</div></div>
      <label class="f"><span>Знайти на сайті</span><input id="spQ" type="text" placeholder="Назва, модель або ID товару на сайті" autocomplete="off"></label>
      <div id="spList" class="site-pick"></div></div>`,
  { footer: `<button class="btn" id="spAuto">Шукати автоматично</button><button class="btn" id="spNone">На сайті немає</button><button class="btn" data-close>Скасувати</button>` });
  const save = async (site_id, text) => {
    try { await api('PUT', `/api/b2b/site-stock/pair/${p.product_id}`, { site_id }); m.close(); toast(text); done?.(); } catch (e) { toast(e.message, true); }
  };
  let n = 0;
  const load = async () => {
    const my = ++n;
    try {
      const { rows } = await api('GET', `/api/b2b/site-stock/products?q=${encodeURIComponent($('#spQ', m.el).value.trim())}`);
      if (my !== n || !$('#spList', m.el)) return;
      $('#spList', m.el).innerHTML = rows.length ? rows.map((r) => `<button type="button" class="site-pick-i ${r.id === p.site_id ? 'on' : ''}" data-sp="${r.id}"><span>${esc(r.name || r.model || `Товар ${r.id}`)}
          <span class="small muted">ID ${r.id} · ${esc(r.model)}</span></span>${r.enabled ? siteBadge(r.in_stock) : '<span class="badge">вимкнений</span>'}</button>`).join('')
        : '<div class="small muted">Нічого не знайдено. Спробуйте коротшу назву або модель.</div>';
      $$('[data-sp]', m.el).forEach((b) => (b.onclick = () => save(Number(b.dataset.sp), 'Товар на сайті збережено')));
    } catch (e) { toast(e.message, true); }
  };
  let t;
  $('#spQ', m.el).oninput = () => { clearTimeout(t); t = setTimeout(load, 300); };
  $('#spNone', m.el).onclick = () => save(0, 'Позначено: на сайті немає');
  $('#spAuto', m.el).onclick = () => save(null, 'Пару буде знайдено під час наступного оновлення');
  load();
}

export async function viewSiteStock() {
  const d = await api('GET', '/api/b2b/site-stock');
  const state = !d.key ? '<div class="alert info">Впишіть ключ фіду з адмінки сайту (UniXML → фід portal → «Ключ захисту від запуску») і натисніть «Зберегти».</div>'
    : d.error ? `<div class="alert warn"><b>Останнє оновлення не вдалося:</b> ${esc(d.error)}${d.ok_at && !d.stale ? ' Поки що показуємо попередні дані.' : ' Позначки наявності приховано.'}</div>`
      : d.stale ? '<div class="alert info">Даних із сайту ще немає або вони застаріли — натисніть «Оновити зараз».</div>' : '';
  main.innerHTML = `
    <div class="head-row"><h2>Наявність із сайту</h2><div class="btn-row"><a class="btn" href="#/b2bcatalog">← До каталогу</a>${d.key ? '<button class="btn primary" id="ssNow">Оновити зараз</button>' : ''}</div></div>
    ${state}
    <div class="site-stat">
      <div class="card"><span class="small muted">Останнє оновлення</span><b>${d.ok_at ? esc(fmtDateTime(d.ok_at)) : '—'}</b><span class="small">раз на годину</span></div>
      <div class="card"><span class="small muted">Зіставлено з сайтом</span><b>${d.paired}</b><span class="small">товарів каталогу</span></div>
      <div class="card"><span class="small muted">Немає в наявності</span><b>${d.out_open}</b><span class="small">з відкритих партнерам</span></div>
      <div class="card"><span class="small muted">Без товару на сайті</span><b>${d.unpaired.length}</b><span class="small">з відкритих партнерам</span></div>
    </div>
    <form class="card form-stack" id="ssF">
      <label class="f"><span>Адреса фіду сайту</span><input name="url" value="${esc(d.url)}" autocomplete="off"></label>
      <label class="f"><span>Ключ фіду</span><input name="key" type="password" value="${esc(d.key)}" placeholder="такий самий, як у налаштуваннях фіду на сайті" autocomplete="new-password"></label>
      <label class="check"><input type="checkbox" name="show" ${d.show ? 'checked' : ''}> Показувати наявність партнерам</label>
      <div class="small muted">Якщо сайт не відповідає понад ${d.stale_h} годин, позначки сховаються, а вам прийде повідомлення в Telegram.</div>
      <div><button class="btn primary">Зберегти</button></div>
    </form>
    ${d.unpaired.length ? `<div class="card form-stack" style="margin-top:12px"><h3>Товари без пари на сайті</h3>
      <div class="small muted">Партнер бачить їх без посилання й без позначки наявності.</div>
      ${d.unpaired.map((p, i) => `<div class="site-un"><div><b>${esc(p.name)}</b><div class="small muted">ID ${p.product_id}${p.article ? ` · ${esc(p.article)}` : ''}${p.site_id ? ` · на сайті вимкнено або видалено${p.site_name ? `: ${esc(p.site_name)}` : ''}` : ''}</div></div>
        <div class="btn-row"><button class="btn sm" data-sel="${i}">Вибрати товар на сайті</button><button class="btn sm" data-none="${p.product_id}">На сайті немає</button></div></div>`).join('')}</div>` : ''}`;
  $('#ssF').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    try { await api('PUT', '/api/b2b/site-stock/settings', { url: f.url.value.trim(), key: f.key.value.trim(), show: f.show.checked }); toast('Збережено'); viewSiteStock(); } catch (er) { toast(er.message, true); }
  };
  $('#ssNow') && ($('#ssNow').onclick = async (e) => {
    e.currentTarget.disabled = true;
    e.currentTarget.innerHTML = '<span class="spinner"></span> Оновлюю…';
    try { const r = await api('POST', '/api/b2b/site-stock/sync'); toast(`Оновлено: ${r.count} товарів сайту, змін: ${r.changed + r.gone}`); } catch (er) { toast(er.message, true); }
    viewSiteStock();
  });
  $$('[data-sel]').forEach((b) => (b.onclick = () => sitePairModal(d.unpaired[Number(b.dataset.sel)], viewSiteStock)));
  $$('[data-none]').forEach((b) => (b.onclick = async () => {
    try { await api('PUT', `/api/b2b/site-stock/pair/${b.dataset.none}`, { site_id: 0 }); toast('Позначено: на сайті немає'); viewSiteStock(); } catch (e) { toast(e.message, true); }
  }));
}
