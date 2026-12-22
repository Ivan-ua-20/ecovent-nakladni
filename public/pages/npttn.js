// Розділ «Нова пошта»: створення ТТН менеджерами (форма з усіма полями) і список створених ТТН.
// Форму (renderTtnForm) також відкриває Рітейл Епіцентру — заповнену за шаблоном договору.
// Населені пункти, відділення, поштомати й вулиці — з довідників НП через наш сервер (/api/npttn/np/…), ключ НП бачить лише сервер.
import { esc, money } from '../invoice.js';
import { $, $$, main, api, toast, modal, confirmDanger, fmtDateTime, todayKyiv } from '../core/ui.js';
import { printNp } from './np-print.js';

const TO = { warehouse: ['У відділення', 'видача у відділенні НП'], postomat: ['У поштомат', '1 місце, обмеження розміру й ваги'], doors: ['Кур’єром на адресу', 'до дверей отримувача'] };
const CARGO = { Parcel: 'Посилка', Cargo: 'Вантаж (понад 30 кг)', Documents: 'Документи' };
const PAYERS = { Sender: 'Відправник', Recipient: 'Отримувач', ThirdPerson: 'Третя особа' };
const SERVICE = { WarehouseWarehouse: 'Відділення → Відділення', WarehouseDoors: 'Відділення → Адреса', DoorsWarehouse: 'Адреса → Відділення', DoorsDoors: 'Адреса → Адреса' };
const nm = (v) => Number(String(v ?? '').replace(/\s/g, '').replace(',', '.')) || 0;
const phoneOk = (p) => /^(\+?38)?0\d{9}$/.test(String(p || '').replace(/[\s()-]/g, ''));
const nameOk = (v) => /^[А-ЩЬЮЯҐЄІЇа-щьюяґєії'’ʼ-]{2,40}$/u.test(String(v || '').replace(/\s+/g, ''));
const volW = (x) => Math.round(((nm(x.length) * nm(x.width) * nm(x.height)) / 4000) * 10) / 10;
const fits = (x, l) => {
  const a = [nm(x.length), nm(x.width), nm(x.height)].sort((p, q) => q - p);
  const b = [l.length, l.width, l.height].sort((p, q) => q - p);
  return b.every((v) => v > 0) ? a.every((v, i) => v <= b[i]) : true;
};
const ddmm = (iso) => (/^\d{4}-\d{2}-\d{2}/.test(iso || '') ? iso.slice(0, 10).split('-').reverse().join('.') : iso || '');
const addDays = (day, n) => { const d = new Date(`${day}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const nonceOf = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

// Автодоповнення з довідника НП. url(q) → адреса або '' (не шукати); pick(x) — вибір.
function autocomplete(inp, res, { url, render, pick, minLen = 2, onFocus = false }) {
  let t = 0;
  let seq = 0;
  const load = async () => {
    const q = inp.value.trim();
    const u = url(q);
    if (!u || q.length < minLen) { res.innerHTML = ''; return; }
    const my = ++seq;
    res.innerHTML = '<div class="small muted np-hint" style="padding:7px 10px"><span class="spinner"></span> Шукаю…</div>';
    try {
      const r = await api('GET', u);
      if (my !== seq) return;
      const rows = r.rows || r.products || [];
      res.innerHTML = rows.length ? rows.slice(0, 30).map((x, i) => `<button type="button" data-i="${i}">${render(x)}</button>`).join('') : '<div class="small muted" style="padding:7px 10px">Нічого не знайдено</div>';
      $$('[data-i]', res).forEach((b) => (b.onmousedown = (e) => { e.preventDefault(); pick(rows[Number(b.dataset.i)]); res.innerHTML = ''; }));
    } catch (er) { if (my === seq) res.innerHTML = `<div class="small" style="padding:7px 10px;color:var(--bad)">${esc(er.message)}</div>`; }
  };
  inp.oninput = () => { clearTimeout(t); t = setTimeout(load, 350); };
  if (onFocus) inp.onfocus = () => { if (!inp.value.trim()) load(); };
  inp.onblur = () => setTimeout(() => { res.innerHTML = ''; }, 150);
  return { load };
}

// Форма ТТН у el. v — початкові дані (як тіло запиту); submit(body) → відповідь сервера; onDone(r) — після створення.
// banner — HTML над формою (напр. «Шаблон Епіцентру»); onBanner(el, st, { setTo }) — обробники банера, може повернути функцію,
// яку форма викликає з тілом запиту після кожної зміни. v.lockOrg — отримувач-юрособа незмінна (Епіцентр).
export async function renderTtnForm(el, { v = {}, submit, onDone, banner = '', onBanner = null, title = 'Нова ТТН', back = '' } = {}) {
  el.innerHTML = '<div class="card empty"><span class="spinner"></span> Завантажую кабінети Нової пошти…</div>';
  let boot;
  try { boot = await api('GET', '/api/npttn/accounts'); } catch (e) { el.innerHTML = `<div class="alert bad">${esc(e.message)}</div>`; return; }
  const last = boot.last || {};
  const sv = v.sender || {};
  const st = {
    account: Number(v.account) || Number(last.account) || boot.accounts[0]?.id,
    snd: null, // { sender, addresses, third } обраного кабінету
    contact: sv.contact || last.sender?.contact || '',
    from: sv.from || last.sender?.from || 'warehouse',
    sCity: sv.city || last.sender?.city || null, sWh: sv.warehouse || last.sender?.warehouse || null, sAddr: sv.address || last.sender?.address || null,
    rec: v.recipient?.kind === 'org' ? 'org' : 'person',
    to: v.to?.type || 'warehouse', city: v.to?.city || null, wh: v.to?.warehouse || null, street: v.to?.street || null,
    cargo: v.cargo?.type || 'Parcel',
    seats: (v.cargo?.seats?.length ? v.cargo.seats : [{ weight: '', length: '', width: '', height: '' }]).map((x) => ({ ...x })),
    payer: v.pay?.payer || last.payer || 'Recipient', method: v.pay?.method || last.method || 'Cash', third: v.pay?.third || null,
    money: v.money?.kind || 'none', codPayer: v.money?.payer || 'Recipient',
    price: null, nonce: nonceOf(), busy: false,
  };
  const rv = v.recipient || {};
  const today = todayKyiv();
  el.innerHTML = `
  ${banner}
  <div class="head-row"><div><h2>${esc(title)}</h2><div class="small muted">Поля з * обов’язкові. Населені пункти, відділення, поштомати й вулиці — з довідників Нової пошти.</div></div>
    ${back ? `<a class="btn" href="${esc(back)}">← назад</a>` : ''}</div>
  <div class="tt-layout">
  <form id="ttF" class="tt-main" autocomplete="off">
    <section class="card tt-sec"><h3><span class="tt-num">1</span> Відправник</h3>
      <div class="grid2">
        <label class="f"><span>Кабінет Нової пошти *</span><select name="account">${boot.accounts.map((a) => `<option value="${a.id}" ${a.id === st.account ? 'selected' : ''}>${esc(a.name)}${a.code ? ` · ${esc(a.code)}` : ''}</option>`).join('')}</select></label>
        <label class="f"><span>Контактна особа відправника *</span><select name="contact"><option value="">Завантаження…</option></select></label>
      </div>
      <div class="small muted" style="margin:2px 0 6px">Звідки відправляємо</div>
      <div class="tt-seg" data-seg="from"><button type="button" data-v="warehouse">Здаємо у відділенні</button><button type="button" data-v="doors">Кур’єр забере з адреси</button></div>
      <div class="grid2" data-box="fromWh">
        <div class="f np-ac"><span>Місто відправки *</span><input data-ac="sCity" value="${esc(st.sCity?.name || '')}" placeholder="Почніть вводити: Київ…"><div class="np-res" data-res="sCity"></div></div>
        <div class="f np-ac"><span>Відділення відправки *</span><input data-ac="sWh" value="${esc(st.sWh?.name || '')}" placeholder="Номер або адреса"><div class="np-res" data-res="sWh"></div></div>
      </div>
      <div data-box="fromDoor">
        <label class="f"><span>Адреса, звідки забирає кур’єр *</span><select name="sAddr"><option value="">Завантаження…</option></select></label>
        <div class="small muted">Після створення ТТН перед друком портал запропонує дату відправки й заявку на виклик кур’єра.</div>
      </div>
      <div class="grid2" style="margin-top:10px">
        <label class="f"><span>Дата відправки *</span><input type="date" name="date" value="${esc(v.date && v.date >= today ? v.date : today)}" min="${today}" max="${addDays(today, 30)}"></label>
        <label class="f"><span>Телефон відправника *</span><input name="sPhone" inputmode="tel" placeholder="0XXXXXXXXX"></label>
      </div>
    </section>

    <section class="card tt-sec"><h3><span class="tt-num">2</span> Отримувач</h3>
      <div class="tt-seg" data-seg="rec" ${v.lockOrg ? 'hidden' : ''}><button type="button" data-v="person">Фізична особа</button><button type="button" data-v="org">Юридична особа / ФОП</button></div>
      <div data-box="org" class="grid2">
        <label class="f"><span>ЄДРПОУ / ІПН *</span><input name="edrpou" inputmode="numeric" value="${esc(rv.edrpou || '')}" placeholder="8 цифр (ФОП — 10)" ${v.lockOrg ? 'readonly' : ''}></label>
        <label class="f"><span>${v.lockOrg ? 'Отримувач' : 'Назва (для себе; Нова пошта підставить свою)'}</span><input name="orgName" value="${esc(rv.orgName || '')}" ${v.lockOrg ? 'readonly' : ''}></label>
      </div>
      <div class="small muted" data-box="orgHint" style="margin:-2px 0 6px">Контактна особа отримувача — хто забере посилку</div>
      <div class="grid3">
        <label class="f"><span>Прізвище *</span><input name="last" value="${esc(rv.last || '')}" placeholder="Шевченко"></label>
        <label class="f"><span>Ім’я *</span><input name="first" value="${esc(rv.first || '')}" placeholder="Тарас"></label>
        <label class="f"><span>По батькові</span><input name="middle" value="${esc(rv.middle || '')}"></label>
      </div>
      <label class="f" style="max-width:300px"><span>Телефон отримувача *</span><input name="phone" inputmode="tel" value="${esc(rv.phone || '')}" placeholder="0XXXXXXXXX"></label>
    </section>

    <section class="card tt-sec"><h3><span class="tt-num">3</span> Куди доставити</h3>
      <div class="tt-chips" data-seg="to">${Object.entries(TO).map(([k, [a, b]]) => `<button type="button" class="tt-chip" data-v="${k}"><b>${a}</b><span class="small muted">${b}</span></button>`).join('')}</div>
      <div class="f np-ac"><span>Населений пункт *</span><input data-ac="city" value="${esc(st.city?.name || '')}" placeholder="Почніть вводити: Львів, Бровари…"><div class="np-res" data-res="city"></div></div>
      <div data-box="toWh">
        <div class="f np-ac"><span data-whl>Відділення *</span><input data-ac="wh" value="${esc(st.wh?.name || '')}" placeholder="Номер або адреса"><div class="np-res" data-res="wh"></div></div>
        <div class="tt-limits" id="ttLimits"></div>
      </div>
      <div data-box="toDoor">
        <div class="f np-ac"><span>Вулиця *</span><input data-ac="street" value="${esc(st.street?.name || '')}" placeholder="Почніть вводити назву вулиці"><div class="np-res" data-res="street"></div></div>
        <div class="grid2"><label class="f"><span>Будинок *</span><input name="house" value="${esc(v.to?.house || '')}"></label><label class="f"><span>Квартира / офіс</span><input name="flat" value="${esc(v.to?.flat || '')}"></label></div>
      </div>
      <div class="small muted">Тип доставки для Нової пошти: <b id="ttSvc"></b></div>
    </section>

    <section class="card tt-sec"><h3><span class="tt-num">4</span> Що відправляємо</h3>
      <div class="grid3">
        <label class="f"><span>Вид відправлення *</span><select name="cargo">${Object.entries(CARGO).map(([k, t]) => `<option value="${k}" ${k === st.cargo ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
        <label class="f" style="grid-column:span 2"><span>Опис вмісту *</span><input name="description" maxlength="100" value="${esc(v.cargo?.description || last.description || '')}" placeholder="Напр.: Кондиціонер"></label>
      </div>
      <label class="f" style="max-width:260px"><span>Оголошена вартість, грн *</span><input name="declared" inputmode="decimal" value="${esc(v.cargo?.declared || '')}"></label>
      <div class="head-row" style="margin:6px 0"><b>Місця</b><span class="small muted">Кожне місце — окрема коробка зі своєю вагою й розмірами</span></div>
      <table class="list tt-seats"><thead><tr><th>№</th><th>Вага, кг *</th><th>Довжина, см</th><th>Ширина, см</th><th>Висота, см</th><th>Об’ємна вага</th><th></th></tr></thead><tbody id="ttSeats"></tbody></table>
      <div class="btn-row" style="margin-top:8px"><button type="button" class="btn sm" id="ttAddSeat">+ Додати місце</button><button type="button" class="btn sm" id="ttCopySeat">+ Ще таке саме, як останнє</button><span class="small muted" id="ttSeatTotal" style="align-self:center"></span></div>
    </section>

    <section class="card tt-sec"><h3><span class="tt-num">5</span> Оплата</h3>
      <div class="grid2">
        <div><div class="small muted" style="margin-bottom:4px">Хто платить за доставку *</div>
          <div class="tt-seg" data-seg="payer">${Object.entries(PAYERS).map(([k, t]) => `<button type="button" data-v="${k}">${t}</button>`).join('')}</div>
          <label class="f" data-box="third"><span>Третя особа (з кабінету НП) *</span><select name="third"></select></label></div>
        <div><div class="small muted" style="margin-bottom:4px">Спосіб оплати доставки *</div>
          <div class="tt-seg" data-seg="method"><button type="button" data-v="Cash">Готівка / картка при отриманні</button><button type="button" data-v="NonCash">Безготівка (рахунок)</button></div>
          <div class="small muted" data-box="noncash">Безготівка — для юрособи з договором Нової пошти.</div></div>
      </div>
      <div class="small muted" style="margin:6px 0 4px">Гроші за товар при отриманні</div>
      <div class="tt-chips" data-seg="money">
        <button type="button" class="tt-chip" data-v="none"><b>Не беремо</b><span class="small muted">товар уже оплачено</span></button>
        <button type="button" class="tt-chip" data-v="cod"><b>Накладений платіж</b><span class="small muted">грошовий переказ НП</span></button>
        <button type="button" class="tt-chip" data-v="ctrl"><b>Контроль оплати</b><span class="small muted">гроші на рахунок, потрібен договір</span></button></div>
      <div class="grid2" data-box="money">
        <label class="f"><span data-moneyl>Сума, грн *</span><input name="sum" inputmode="decimal" value="${esc(v.money?.sum || '')}"></label>
        <label class="f" data-box="codPayer"><span>Комісію за переказ платить</span><select name="codPayer"><option value="Recipient">Отримувач</option><option value="Sender" ${st.codPayer === 'Sender' ? 'selected' : ''}>Відправник</option></select></label>
      </div>
    </section>

    <section class="card tt-sec"><h3><span class="tt-num">6</span> Додатково</h3>
      <div class="grid2">
        <label class="f"><span>Номер замовлення (LP-CRM / маркетплейс)</span><input name="order_ref" maxlength="40" value="${esc(v.order_ref || '')}" placeholder="Щоб ТТН потрапила в «Історію обробки»" ${v.lockRef ? 'readonly' : ''}></label>
        <label class="f"><span>Примітка для Нової пошти</span><input name="note" maxlength="100" value="${esc(v.note || '')}"></label>
      </div>
      <label class="check" ${v.lockRef ? 'hidden' : ''}><input type="checkbox" name="remember" ${v.lockRef ? '' : 'checked'}> Запам’ятати відправника й опис — для наступної ТТН</label>
    </section>
  </form>
  <aside class="tt-side"><div class="card">
    <h3>Підсумок</h3>
    <dl class="kv" id="ttSum"></dl>
    <ul class="tt-checks" id="ttChecks"></ul>
    <div class="tt-price" id="ttPrice"><div class="small muted">Вартість доставки за тарифом НП</div><div class="small">натисніть «Розрахувати»</div></div>
    <div class="btn-row" style="flex-direction:column">
      <button type="button" class="btn" id="ttCalc">Розрахувати вартість</button>
      <button type="button" class="btn primary" id="ttGo">Створити ТТН</button>
    </div>
    <div class="small muted" style="margin-top:8px">ТТН створюється в кабінеті НП одразу. До відправки її можна видалити.</div>
  </div></aside>
  </div>`;

  const f = $('#ttF', el);
  f.onsubmit = (e) => e.preventDefault(); // Enter у полі не перезавантажує сторінку
  const box = (k) => $(`[data-box="${k}"]`, el);
  const seg = (k, val) => $$(`[data-seg="${k}"] [data-v]`, el).forEach((b) => b.classList.toggle('on', b.dataset.v === val));
  const qa = () => `&account=${st.account}`;

  // ---------- відправник кабінету ----------
  async function loadSender() {
    f.contact.innerHTML = '<option value="">Завантаження…</option>';
    f.sAddr.innerHTML = '<option value="">Завантаження…</option>';
    try {
      st.snd = await api('GET', `/api/npttn/sender?account=${st.account}`);
    } catch (e) { st.snd = null; toast(e.message, true); f.contact.innerHTML = '<option value="">—</option>'; f.sAddr.innerHTML = '<option value="">—</option>'; draw(); return; }
    const cs = st.snd.sender.contacts;
    if (!cs.some((x) => x.ref === st.contact)) st.contact = cs[0]?.ref || '';
    f.contact.innerHTML = cs.map((x) => `<option value="${esc(x.ref)}" ${x.ref === st.contact ? 'selected' : ''}>${esc(x.name)}${x.phone ? ` · ${esc(x.phone)}` : ''}</option>`).join('') || '<option value="">У кабінеті немає контактних осіб</option>';
    if (!f.sPhone.value) f.sPhone.value = cs.find((x) => x.ref === st.contact)?.phone || '';
    const ad = st.snd.addresses;
    if (st.sAddr && !ad.some((x) => x.ref === st.sAddr.ref)) ad.unshift({ ...st.sAddr });
    if (!st.sAddr && ad[0]) st.sAddr = ad[0];
    f.sAddr.innerHTML = ad.length ? ad.map((x) => `<option value="${esc(x.ref)}" ${x.ref === st.sAddr?.ref ? 'selected' : ''}>${esc([x.city, x.name].filter(Boolean).join(', '))}</option>`).join('') : '<option value="">У кабінеті немає адрес — додайте адресу в кабінеті НП</option>';
    f.third.innerHTML = st.snd.third.length ? st.snd.third.map((x) => `<option value="${esc(x.ref)}" ${x.ref === st.third?.ref ? 'selected' : ''}>${esc(x.name)}${x.code ? ` · ${esc(x.code)}` : ''}</option>`).join('') : '<option value="">У кабінеті немає третіх осіб</option>';
    draw();
  }
  f.account.onchange = () => { st.account = Number(f.account.value); st.contact = ''; st.sAddr = null; f.sPhone.value = ''; loadSender(); };
  f.contact.onchange = () => { st.contact = f.contact.value; f.sPhone.value = st.snd?.sender.contacts.find((x) => x.ref === st.contact)?.phone || f.sPhone.value; draw(); };
  f.sAddr.onchange = () => { st.sAddr = st.snd?.addresses.find((x) => x.ref === f.sAddr.value) || null; draw(); };

  // ---------- довідники ----------
  const inp = (k) => $(`[data-ac="${k}"]`, el);
  const res = (k) => $(`[data-res="${k}"]`, el);
  autocomplete(inp('sCity'), res('sCity'), { url: (q) => `/api/npttn/np/cities?q=${encodeURIComponent(q)}${qa()}`, render: (x) => `<b>${esc(x.name)}</b>`, pick: (x) => { st.sCity = { ref: x.ref, name: x.name }; inp('sCity').value = x.name; st.sWh = null; inp('sWh').value = ''; draw(); } });
  autocomplete(inp('sWh'), res('sWh'), { url: (q) => (st.sCity ? `/api/npttn/np/warehouses?city=${encodeURIComponent(st.sCity.ref)}&kind=warehouse&q=${encodeURIComponent(q)}${qa()}` : ''), render: (x) => esc(x.name), pick: (x) => { st.sWh = { ref: x.ref, name: x.name }; inp('sWh').value = x.name; draw(); }, minLen: 0, onFocus: true });
  autocomplete(inp('city'), res('city'), { url: (q) => `/api/npttn/np/cities?q=${encodeURIComponent(q)}${qa()}`, render: (x) => `<b>${esc(x.name)}</b>${x.warehouses ? ` <span class="muted small">${x.warehouses} відд.</span>` : ''}`, pick: (x) => { st.city = { ref: x.ref, name: x.name }; inp('city').value = x.name; st.wh = null; st.street = null; inp('wh').value = ''; inp('street').value = ''; draw(); } });
  autocomplete(inp('wh'), res('wh'), {
    url: (q) => (st.city ? `/api/npttn/np/warehouses?city=${encodeURIComponent(st.city.ref)}&kind=${st.to === 'postomat' ? 'postomat' : 'warehouse'}&q=${encodeURIComponent(q)}${qa()}` : ''),
    render: (x) => `${esc(x.name)}${x.limits?.weight ? ` <span class="muted small">до ${x.limits.weight} кг</span>` : ''}`,
    pick: (x) => { st.wh = { ref: x.ref, name: x.name, number: x.number, category: x.category, limits: x.limits }; inp('wh').value = x.name; draw(); }, minLen: 0, onFocus: true,
  });
  autocomplete(inp('street'), res('street'), { url: (q) => (st.city ? `/api/npttn/np/streets?city=${encodeURIComponent(st.city.ref)}&q=${encodeURIComponent(q)}${qa()}` : ''), render: (x) => esc(x.name), pick: (x) => { st.street = { ref: x.ref, name: x.name }; inp('street').value = x.name; draw(); } });
  // Ручна зміна тексту без вибору зі списку скидає вибране.
  [['sCity', 'sCity'], ['sWh', 'sWh'], ['city', 'city'], ['wh', 'wh'], ['street', 'street']].forEach(([k, sk]) => inp(k).addEventListener('input', () => { if (st[sk] && inp(k).value !== st[sk].name) { st[sk] = null; draw(); } }));

  // ---------- перемикачі ----------
  const wireSeg = (k, after) => $$(`[data-seg="${k}"] [data-v]`, el).forEach((b) => (b.onclick = () => { st[k] = b.dataset.v; after?.(); draw(); }));
  wireSeg('from');
  wireSeg('rec');
  wireSeg('to', () => { if (st.wh && (st.to === 'postomat') !== (st.wh.category === 'Postomat')) { st.wh = null; inp('wh').value = ''; } });
  wireSeg('payer', () => { if (st.payer === 'ThirdPerson') st.method = 'NonCash'; });
  wireSeg('method');
  wireSeg('money');
  f.cargo.onchange = () => { st.cargo = f.cargo.value; draw(); };
  f.third.onchange = () => { st.third = st.snd?.third.find((x) => x.ref === f.third.value) || null; };
  f.codPayer.onchange = () => { st.codPayer = f.codPayer.value; };
  f.addEventListener('input', (e) => { if (!e.target.closest('[data-ac]') && !e.target.closest('#ttSeats')) { st.price = null; drawSide(); } });

  // ---------- місця ----------
  const drawSeats = () => {
    $('#ttSeats', el).innerHTML = st.seats.map((x, i) => `<tr><td>${i + 1}</td>${['weight', 'length', 'width', 'height'].map((k) => `<td><input data-si="${i}" data-sk="${k}" value="${esc(x[k] ?? '')}" inputmode="decimal" style="max-width:110px"></td>`).join('')}
      <td class="small muted" data-vol="${i}">${volW(x) ? `${volW(x)} кг` : '—'}</td><td>${st.seats.length > 1 ? `<button type="button" class="btn sm" data-sdel="${i}">Прибрати</button>` : ''}</td></tr>`).join('');
    $$('[data-si]', el).forEach((n) => (n.oninput = () => { st.seats[n.dataset.si][n.dataset.sk] = n.value; const c = $(`[data-vol="${n.dataset.si}"]`, el); const vv = volW(st.seats[n.dataset.si]); c.textContent = vv ? `${vv} кг` : '—'; st.price = null; drawSide(); }));
    $$('[data-sdel]', el).forEach((b) => (b.onclick = () => { st.seats.splice(Number(b.dataset.sdel), 1); drawSeats(); drawSide(); }));
  };
  $('#ttAddSeat', el).onclick = () => { st.seats.push({ weight: '', length: '', width: '', height: '' }); drawSeats(); drawSide(); };
  $('#ttCopySeat', el).onclick = () => { st.seats.push({ ...st.seats[st.seats.length - 1] }); drawSeats(); drawSide(); };

  // ---------- тіло запиту ----------
  const body = () => ({
    account: st.account, date: f.date.value, nonce: st.nonce,
    sender: { ref: st.snd?.sender.ref || '', name: st.snd?.sender.name || '', contact: st.contact, contactName: st.snd?.sender.contacts.find((x) => x.ref === st.contact)?.name || '', phone: f.sPhone.value.trim(),
      from: st.from, city: st.from === 'doors' ? (st.sAddr?.cityRef ? { ref: st.sAddr.cityRef, name: st.sAddr.city } : st.sCity) : st.sCity, warehouse: st.sWh, address: st.sAddr },
    recipient: { kind: st.rec, last: f.last.value.trim(), first: f.first.value.trim(), middle: f.middle.value.trim(), phone: f.phone.value.trim(), edrpou: f.edrpou.value.trim(), orgName: f.orgName.value.trim() },
    to: { type: st.to, city: st.city, warehouse: st.to === 'doors' ? null : st.wh, street: st.to === 'doors' ? st.street : null, house: f.house.value.trim(), flat: f.flat.value.trim() },
    cargo: { type: st.cargo, description: f.description.value.trim(), declared: f.declared.value.trim(), seats: st.seats.map((x) => ({ weight: x.weight, length: x.length, width: x.width, height: x.height })) },
    pay: { payer: st.payer, method: st.payer === 'ThirdPerson' ? 'NonCash' : st.method, third: st.payer === 'ThirdPerson' ? st.third || st.snd?.third.find((x) => x.ref === f.third.value) || null : null },
    money: { kind: st.money, sum: f.sum.value.trim(), payer: st.codPayer },
    order_ref: f.order_ref.value.trim(), note: f.note.value.trim(), remember: f.remember.checked,
  });
  // Перевірки до відправки (сервер перевіряє те саме).
  const checks = () => {
    const b = body();
    const out = [];
    const bad = (t) => out.push(['bad', t]);
    const ok = (t) => out.push(['ok', t]);
    if (!st.contact) bad('Оберіть контактну особу відправника');
    if (!phoneOk(b.sender.phone)) bad('Телефон відправника: 0XXXXXXXXX');
    if (st.from === 'warehouse' && !(st.sCity && st.sWh)) bad('Оберіть місто й відділення відправки');
    if (st.from === 'doors' && !st.sAddr) bad('Оберіть адресу, звідки забирає кур’єр');
    if (!nameOk(b.recipient.last) || !nameOk(b.recipient.first)) bad('Прізвище й ім’я отримувача — українськими літерами');
    if (!phoneOk(b.recipient.phone)) bad('Телефон отримувача: 0XXXXXXXXX');
    if (st.rec === 'org' && !/^(\d{8}|\d{10})$/.test(b.recipient.edrpou)) bad('ЄДРПОУ — 8 цифр (ФОП — 10)');
    if (!st.city) bad('Оберіть населений пункт отримувача');
    else if (st.to === 'doors' && !(st.street && b.to.house)) bad('Оберіть вулицю й укажіть будинок');
    else if (st.to !== 'doors' && !st.wh) bad(st.to === 'postomat' ? 'Оберіть поштомат' : 'Оберіть відділення');
    if (b.cargo.description.length < 3) bad('Вкажіть опис вмісту');
    if (!(nm(b.cargo.declared) >= 1)) bad('Вкажіть оголошену вартість');
    const needDims = st.cargo !== 'Documents';
    const seatsOk = st.seats.every((x) => nm(x.weight) > 0 && (!needDims || (nm(x.length) > 0 && nm(x.width) > 0 && nm(x.height) > 0)));
    if (seatsOk) ok(`Вага${needDims ? ' й розміри' : ''} всіх місць указані`); else bad(`Вкажіть вагу${needDims ? ' й розміри' : ''} кожного місця`);
    if (st.to === 'postomat') {
      const l = st.wh?.limits || {};
      const maxW = l.weight || 20;
      if (st.seats.length === 1) ok('Поштомат: одне місце'); else bad(`Поштомат приймає лише 1 місце — зараз ${st.seats.length}`);
      const s0 = st.seats[0];
      if (nm(s0.weight) > maxW) bad(`Місце важить ${nm(s0.weight)} кг — у поштомат до ${maxW} кг`); else if (nm(s0.weight)) ok(`Вага до ${maxW} кг`);
      if (l.length && !fits(s0, l)) bad(`Місце не вміщується в поштомат (до ${l.length}×${l.width}×${l.height} см)`); else if (l.length && nm(s0.length)) ok('Розміри вміщуються в поштомат');
    } else if (st.cargo === 'Parcel') {
      const heavy = st.seats.findIndex((x) => nm(x.weight) > 30);
      if (heavy >= 0) out.push(['warn', `Місце ${heavy + 1} важче за 30 кг — краще вид «Вантаж» і вантажне відділення`]);
    }
    if (st.payer === 'Recipient' && st.rec === 'person' && st.method === 'NonCash') bad('Фізособа не може платити безготівкою');
    if (st.payer === 'ThirdPerson' && !b.pay.third) bad('Оберіть третю особу');
    if (st.money !== 'none') {
      if (!(nm(b.money.sum) > 0)) bad(st.money === 'cod' ? 'Вкажіть суму накладеного платежу' : 'Вкажіть суму контролю оплати');
      else if (nm(b.money.sum) > nm(b.cargo.declared)) bad('Оголошена вартість має бути не меншою за суму при отриманні');
      else ok('Оголошена вартість не менша за суму при отриманні');
    }
    if (!(f.date.value >= today)) bad('Дата відправки — сьогодні або пізніше');
    return out;
  };
  const svc = () => `${st.from === 'doors' ? 'Doors' : 'Warehouse'}${st.to === 'doors' ? 'Doors' : 'Warehouse'}`;
  let onChange = null;
  function drawSide() {
    const b = body();
    onChange?.(b);
    const tw = Math.round(st.seats.reduce((a, x) => a + nm(x.weight), 0) * 100) / 100;
    const tv = Math.round(st.seats.reduce((a, x) => a + volW(x), 0) * 10) / 10;
    $('#ttSeatTotal', el).textContent = `Разом: ${st.seats.length} місц${st.seats.length === 1 ? 'е' : st.seats.length < 5 ? 'я' : 'ь'}, вага ${tw} кг${tv ? `, об’ємна ${tv} кг` : ''}`;
    const who = st.rec === 'org' ? `${b.recipient.orgName || `ЄДРПОУ ${b.recipient.edrpou || '—'}`}, ${b.recipient.last} ${b.recipient.first}` : `${b.recipient.last} ${b.recipient.first}`;
    const where = !st.city ? '—' : `${st.city.name}, ${st.to === 'doors' ? `кур’єром: ${st.street?.name || '…'} ${b.to.house}` : st.wh?.name || '…'}`;
    $('#ttSum', el).innerHTML = `<dt>Від</dt><dd>${esc(st.snd?.sender.name || '—')}${st.from === 'doors' ? ' · забір кур’єром' : ''}</dd>
      <dt>Кому</dt><dd>${esc(who.trim() || '—')}</dd><dt>Куди</dt><dd>${esc(where)}</dd>
      <dt>Місць / вага</dt><dd>${st.seats.length} · ${tw} кг</dd>
      <dt>Доставку платить</dt><dd>${esc(PAYERS[st.payer])}, ${st.payer === 'ThirdPerson' || st.method === 'NonCash' ? 'безготівка' : 'готівка'}</dd>
      <dt>При отриманні</dt><dd>${st.money === 'none' ? '—' : `${st.money === 'cod' ? 'Накладений платіж' : 'Контроль оплати'} ${money(nm(b.money.sum))} грн`}</dd>`;
    const ch = checks();
    $('#ttChecks', el).innerHTML = ch.map(([c, t]) => `<li class="${c}">${esc(t)}</li>`).join('');
    $('#ttGo', el).disabled = st.busy || ch.some((x) => x[0] === 'bad');
    $('#ttCalc', el).disabled = st.busy || ch.some((x) => x[0] === 'bad');
    $('#ttPrice', el).innerHTML = st.price
      ? `<div class="small muted">Вартість доставки за тарифом НП</div><div class="tt-big">≈ ${money(st.price.cost)} грн</div>${st.price.redelivery ? `<div class="small muted">переказ грошей: ${money(st.price.redelivery)} грн</div>` : ''}${st.price.estimated ? `<div class="small muted">Орієнтовна доставка: <b>${esc(ddmm(st.price.estimated))}</b></div>` : ''}`
      : '<div class="small muted">Вартість доставки за тарифом НП</div><div class="small">натисніть «Розрахувати вартість»</div>';
  }
  function draw() {
    seg('from', st.from); seg('rec', st.rec); seg('to', st.to); seg('payer', st.payer); seg('method', st.payer === 'ThirdPerson' ? 'NonCash' : st.method); seg('money', st.money);
    box('fromWh').hidden = st.from !== 'warehouse'; box('fromDoor').hidden = st.from !== 'doors';
    box('org').hidden = st.rec !== 'org'; box('orgHint').hidden = st.rec !== 'org';
    box('toWh').hidden = st.to === 'doors'; box('toDoor').hidden = st.to !== 'doors';
    $('[data-whl]', el).textContent = st.to === 'postomat' ? 'Поштомат *' : 'Відділення *';
    const l = st.wh?.limits || {};
    $('#ttLimits', el).innerHTML = st.to === 'postomat'
      ? `<span class="badge info">поштомат: 1 місце</span> <span class="badge info">до ${l.weight || 20} кг</span>${l.length ? ` <span class="badge info">до ${l.length}×${l.width}×${l.height} см</span>` : ''}`
      : l.weight ? `<span class="badge">до ${l.weight} кг на місце</span>` : '';
    $('#ttSvc', el).textContent = SERVICE[svc()] + (st.to === 'postomat' ? ' (поштомат)' : '');
    box('third').hidden = st.payer !== 'ThirdPerson'; box('noncash').hidden = !(st.method === 'NonCash' || st.payer === 'ThirdPerson');
    box('money').hidden = st.money === 'none'; box('codPayer').hidden = st.money !== 'cod';
    $('[data-moneyl]', el).textContent = st.money === 'ctrl' ? 'Сума контролю оплати, грн *' : 'Сума накладеного платежу, грн *';
    st.price = null;
    drawSide();
  }
  drawSeats();
  draw();
  // Підставити отримувача й адресу (точка Епіцентру), не чіпаючи вагу, вартість та інші вже заповнені поля.
  const setTo = (rcp, to) => {
    for (const k of ['last', 'first', 'middle', 'phone']) f[k].value = rcp[k] || '';
    st.to = to.type || 'doors'; st.city = to.city || null; st.street = to.street || null; st.wh = to.warehouse || null;
    inp('city').value = st.city?.name || ''; inp('street').value = st.street?.name || ''; inp('wh').value = st.wh?.name || '';
    f.house.value = to.house || ''; f.flat.value = to.flat || '';
    st.price = null;
    draw();
  };
  if (onBanner) { onChange = onBanner(el, st, { setTo }) || null; drawSide(); }
  loadSender();

  $('#ttCalc', el).onclick = async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Рахую…';
    try { st.price = await api('POST', '/api/npttn/price', body()); } catch (er) { toast(er.message, true); }
    btn.textContent = 'Розрахувати вартість';
    drawSide();
  };
  $('#ttGo', el).onclick = async (e) => {
    const btn = e.currentTarget;
    st.busy = true; drawSide();
    btn.innerHTML = '<span class="spinner"></span> Створюю ТТН…';
    try {
      const r = await submit(body());
      st.nonce = nonceOf();
      onDone?.(r, body());
    } catch (er) {
      toast(er.message, true);
      if (!/уже створюють/.test(er.message)) st.nonce = nonceOf();
      st.busy = false; btn.textContent = 'Створити ТТН'; drawSide();
    }
  };
}

// Блок «ТТН створено»: номер, друк маркування / експрес-накладної (з перевіркою забору кур'єром), копіювати.
export function ttnDoneHtml(r, { extra = '', title = 'ТТН створено' } = {}) {
  const pretty = String(r.ttn).replace(/(\d{4})(?=\d)/g, '$1 ');
  return `<div class="card tt-done">
    <div class="badge ok">${esc(title)}</div>
    <div class="tt-ttn">${esc(pretty)}</div>
    ${r.service ? `<div class="small muted">${esc(SERVICE[r.service] || r.service)}${r.cost ? ` · доставка ${money(r.cost)} грн` : ''}${r.estimated ? ` · орієнтовно ${esc(r.estimated)}` : ''}</div>` : ''}
    <div class="btn-row" style="justify-content:center;margin-top:14px">
      <button class="btn primary" data-print="mark">🖨 Маркування 100×100</button>
      <button class="btn" data-print="doc">🖨 Експрес-накладна (A4)</button>
      <button class="btn" data-copyttn="${esc(r.ttn)}">Копіювати номер</button>
    </div>${extra}</div>`;
}
export function wireTtnDone(root, r, { order = '', onPrinted = null } = {}) {
  $$('[data-print]', root).forEach((b) => (b.onclick = async () => {
    b.disabled = true;
    const ok = await printNp(r.ttn, { kind: b.dataset.print, account: r.account || '', order });
    b.disabled = false;
    if (ok) onPrinted?.(b.dataset.print);
  }));
  $$('[data-copyttn]', root).forEach((b) => (b.onclick = async () => { try { await navigator.clipboard.writeText(b.dataset.copyttn); toast(`Скопійовано ${b.dataset.copyttn}`); } catch { toast(b.dataset.copyttn); } }));
}

export function createNpTtnPages(ctx) {
  // #/npttn — нова ТТН; #/npttn/copy/<id> — повторити створену (ті самі дані, нова дата).
  async function viewForm(mode, id) {
    main.innerHTML = '<div id="ttWrap"></div>';
    let v = {};
    if (mode === 'copy' && /^\d+$/.test(id || '')) {
      try { const r = await api('GET', `/api/npttn/${id}`); v = { ...(r.payload || {}), date: '' }; } catch (e) { toast(e.message, true); }
    }
    const wrap = $('#ttWrap');
    await renderTtnForm(wrap, {
      v, title: mode === 'copy' ? 'Нова ТТН (на основі попередньої)' : 'Нова ТТН',
      submit: (b) => api('POST', '/api/npttn/create', b),
      onDone: (r) => {
        wrap.innerHTML = `<div style="max-width:760px;margin:0 auto">${ttnDoneHtml(r, { extra: `<div class="btn-row" style="justify-content:center;margin-top:14px"><a class="btn" href="#/npttn/copy/${r.id}">Створити ще одну (ті самі дані)</a><a class="btn" href="#/npttns">До списку ТТН</a></div>` })}</div>`;
        wireTtnDone(wrap, r, { order: '' });
        toast(`ТТН ${r.ttn} створено`);
      },
    });
  }

  async function viewList() {
    const q = { q: '', mine: '' };
    main.innerHTML = `<div class="head-row"><div><h2>Створені ТТН</h2><div class="small muted">ТТН, створені через портал (розділ «Нова пошта» і Рітейл Епіцентру).</div></div>
      <div class="btn-row"><input id="tlQ" placeholder="ТТН, телефон, ПІБ, № замовлення" style="width:260px"><select id="tlMine"><option value="">Усі менеджери</option><option value="1">Мої</option></select>
      <button class="btn" id="tlTrack">Оновити статуси</button><a class="btn primary" href="#/npttn">+ Нова ТТН</a></div></div><div id="tlBody"><div class="card empty"><span class="spinner"></span></div></div>`;
    const me = ctx.boot?.user;
    const load = async () => {
      let rows;
      try { rows = (await api('GET', `/api/npttn/list?q=${encodeURIComponent(q.q)}&mine=${q.mine}`)).rows; } catch (e) { $('#tlBody').innerHTML = `<div class="alert bad">${esc(e.message)}</div>`; return; }
      $('#tlBody').innerHTML = rows.length ? `<table class="list"><thead><tr><th>ТТН</th><th>Створено</th><th>Отримувач</th><th>Куди</th><th>Місць / вага</th><th>При отриманні</th><th>Статус</th><th></th></tr></thead><tbody>
        ${rows.map((r) => `<tr><td><b>${esc(r.ttn)}</b><div class="small muted">${esc(r.account)}${r.source === 'epr' ? ' · Епіцентр' : ''}${r.order_ref ? ` · № ${esc(r.order_ref)}` : ''}</div></td>
          <td class="small">${esc(fmtDateTime(r.created_at))}<div class="muted">${esc(r.user)}</div></td>
          <td>${esc(r.recipient)}${r.contact && r.contact !== r.recipient ? `<div class="small muted">${esc(r.contact)}</div>` : ''}<div class="small muted">${esc(r.phone)}</div></td>
          <td class="small">${esc(r.place)}<div class="muted">${esc(SERVICE[r.service] || '')}</div></td><td>${r.seats} · ${r.weight} кг</td>
          <td class="small">${r.cod ? `НП ${money(r.cod)}` : r.ctrl ? `Контроль ${money(r.ctrl)}` : '—'}</td>
          <td class="small">${r.status ? esc(r.status) : '<span class="badge">створено</span>'}</td>
          <td style="white-space:nowrap"><button class="btn sm" data-mk="${r.id}">Маркування</button> <button class="btn sm" data-dc="${r.id}">A4</button> <a class="btn sm" href="#/npttn/copy/${r.id}" title="Нова ТТН з тими самими даними">Повторити</a>
            ${r.source !== 'epr' && (r.user_id === me?.id || ctx.can('users')) ? ` <button class="btn sm danger" data-del="${r.id}">Видалити</button>` : ''}</td></tr>`).join('')}</tbody></table>`
        : '<div class="card empty"><div class="big">ТТН ще немає</div>Створіть першу — «+ Нова ТТН».</div>';
      const byId = (id) => rows.find((r) => String(r.id) === String(id));
      $$('[data-mk]').forEach((b) => (b.onclick = () => { const r = byId(b.dataset.mk); printNp(r.ttn, { kind: 'mark', account: r.account_id, order: /^\d+$/.test(r.order_ref) ? r.order_ref : '' }); }));
      $$('[data-dc]').forEach((b) => (b.onclick = () => { const r = byId(b.dataset.dc); printNp(r.ttn, { kind: 'doc', account: r.account_id, order: /^\d+$/.test(r.order_ref) ? r.order_ref : '' }); }));
      $$('[data-del]').forEach((b) => (b.onclick = async () => {
        const r = byId(b.dataset.del);
        if (!(await confirmDanger(`Видалити ТТН ${r.ttn}?`, 'ТТН буде видалено в кабінеті Нової пошти. Якщо посилку вже здали — Нова пошта не дозволить видалити.', 'Видалити ТТН'))) return;
        try { await api('DELETE', `/api/npttn/${r.id}`); toast(`ТТН ${r.ttn} видалено`); load(); } catch (e) { toast(e.message, true); }
      }));
    };
    let t = 0;
    $('#tlQ').oninput = (e) => { clearTimeout(t); t = setTimeout(() => { q.q = e.target.value.trim(); load(); }, 300); };
    $('#tlMine').onchange = (e) => { q.mine = e.target.value; load(); };
    $('#tlTrack').onclick = async (e) => { e.currentTarget.disabled = true; try { const r = await api('POST', '/api/npttn/track'); toast(`Оновлено статусів: ${r.updated}`); load(); } catch (er) { toast(er.message, true); } e.currentTarget.disabled = false; };
    load();
  }
  return { viewForm, viewList };
}
