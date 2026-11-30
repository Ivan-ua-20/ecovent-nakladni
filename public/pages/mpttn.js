// Маркетплейси → «Створити ТТН» для замовлення Розетки (ROZETKA Delivery, Нова пошта, Meest). Сервер — src/modules/market/ttn.js.
// Дані одержувача й відправника приходять з кабінету Розетки. Тут: зміна служби / відділення / адреси (оновлює замовлення в Розетці),
// одержувач, платник доставки (типово — одержувач), накладений платіж і контроль оплати, оголошена вартість, місця з габаритами.
import { esc } from '../invoice.js';
import { $, $$, api, toast, modal } from '../core/ui.js';
import { rzWho, wireRzWho } from './rzme.js';

const uah = (n) => `${Number(n || 0).toLocaleString('uk-UA', { maximumFractionDigits: 2 })} ₴`;
const numv = (v) => Number(String(v ?? '').replace(',', '.')) || 0;
const kg = (n) => `${(Math.round(n * 10) / 10).toLocaleString('uk-UA')} кг`;
// дата 'YYYY-MM-DD' за Києвом через n днів
const dayIso = (n) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv' }).format(new Date(Date.now() + n * 86400e3));
const dayLabel = (n) => `${['Сьогодні', 'Завтра', 'Післязавтра'][n]}, ${dayIso(n).slice(8, 10)}.${dayIso(n).slice(5, 7)}`;

export async function createTtn(o, { done } = {}) {
  const q = (carrier = '') => `/api/mp/ttn/prep?${new URLSearchParams({ account: o.account_id, id: o.id, ...(carrier ? { carrier } : {}) })}`;
  const ord = { account: o.account_id, id: o.id };
  const md = modal(`ТТН для № ${o.number}`, '<div id="ttF" class="form-stack"><span class="small muted"><span class="spinner"></span> Беремо дані із замовлення в Розетці…</span></div>',
    { wide: true, footer: '<span class="small muted tt-foot" data-sum></span><button class="btn" data-close>Скасувати</button><button class="btn primary" id="ttGo" disabled>Створити ТТН</button>' });
  const f = $('#ttF', md.el);
  const go = $('#ttGo', md.el);
  let p = null;
  let seats = [];
  const load = async (carrier = '') => {
    go.disabled = true;
    f.innerHTML = '<span class="small muted"><span class="spinner"></span> Беремо дані із замовлення в Розетці…</span>';
    try { p = await api('GET', q(carrier)); } catch (er) { f.innerHTML = `<div class="alert bad">${esc(er.message)}</div>`; return; }
    if (p.parcel) seats = Array.from({ length: Math.max(1, p.parcel.places || 1) }, () => ({ weight: p.parcel.weight, length: p.parcel.length, width: p.parcel.width, height: p.parcel.height }));
    draw();
  };
  const seg = () => `<div class="seg" role="group" aria-label="Перевізник">${Object.entries(p.carriers).map(([k, v]) => `<button type="button" class="${p.carrier === k ? 'on' : ''}" data-car="${k}">${esc(v)}</button>`).join('')}</div>`;
  const radio = (name, list, cur, dis = false) => list.map(([v, t]) => `<label class="check small"><input type="radio" name="${name}" value="${v}" ${v === cur ? 'checked' : ''} ${dis ? 'disabled' : ''}> ${t}</label>`).join('');

  const draw = () => {
    if (!p.carrier) {
      f.innerHTML = `<div class="small">Доставка в замовленні: <b>${esc(p.delivery || '—')}</b>. Оберіть перевізника:</div>${seg()}`;
      $$('[data-car]', f).forEach((b) => (b.onclick = () => load(b.dataset.car)));
      return;
    }
    const np = p.carrier === 'np';
    const cod = p.paid || p.installment ? 0 : Math.round(p.amount);
    const recEdit = p.carrier !== 'rd';
    f.innerHTML = `<div class="btn-row" style="align-items:center;flex-wrap:wrap;margin:0"><span class="small muted">Перевізник</span>${seg()}<span class="small muted">У замовленні: ${esc(p.delivery || '—')}</span></div>
      <div class="grid2">
        <div class="mp-box form-stack"><div class="mp-cap">Одержувач (із замовлення)</div>
          <div class="grid2"><label class="f"><span>ПІБ</span><input name="rec_name" value="${esc(p.recipient.name || '')}" ${recEdit ? '' : 'disabled'}></label>
            <label class="f"><span>Телефон</span><input name="rec_phone" inputmode="tel" value="${esc(p.recipient.phone || '')}" ${recEdit ? '' : 'disabled'}></label></div>
          ${recEdit ? '' : '<div class="small muted">ROZETKA Delivery бере одержувача із замовлення.</div>'}
          <div class="small"><span class="muted">${esc(p.recipient.kind)}:</span> <b>${esc(p.recipient.place || '—')}</b>${p.place?.city ? ` <span class="muted">· ${esc(p.place.city)}</span>` : ''}</div>
          ${p.place ? '<div><button type="button" class="btn sm" data-chg>Змінити службу, відділення чи адресу</button></div><div data-chgbox></div>' : ''}
        </div>
        <div class="mp-box form-stack"><div class="mp-cap">Відправник (кабінет Розетки)</div>
          ${p.sender ? `<b>${esc(p.sender.name)}</b><div class="small muted">${esc(p.sender.place || '')}${p.sender.phone ? ` · ${esc(p.sender.phone)}` : ''}</div>` : `<div class="alert bad small">Відправника не налаштовано. ${esc(p.sender_hint)}</div>`}
          ${np ? `<label class="f"><span>Дата відправки</span><select name="date">${[0, 1, 2].map((n) => `<option value="${dayIso(n)}">${dayLabel(n)}</option>`).join('')}</select></label>` : ''}
          <div class="mp-cap" style="margin-top:6px">Хто платить за доставку</div>
          <div class="btn-row" style="flex-wrap:wrap">${radio('payer', [['recipient', 'Одержувач'], ['sender', 'Відправник (ми)']], p.payer_default || 'recipient')}</div>
          ${np ? `<div class="btn-row" style="flex-wrap:wrap" data-pm>${radio('pay_method', [['Cash', 'Готівкою'], ['NonCash', 'Безготівково (з рахунку НП)']], 'Cash', true)}</div><div class="small muted">Спосіб оплати доставки — лише коли платимо ми.</div>` : ''}
        </div>
      </div>
      <div class="mp-box form-stack"><div class="mp-cap">Оплата</div>
        <div>${p.paid ? `<span class="badge ok">✓ Оплачено${p.pay ? ` · ${esc(p.pay)}` : ''}</span> <span class="small muted">— накладеного платежу не буде</span>`
    : `<span class="badge warn">Не оплачено${p.pay ? ` · ${esc(p.pay)}` : ''}</span>${p.installment ? ' <span class="small muted">— оплата частинами: гроші надходять від банку, накладений платіж не потрібен</span>' : ''}`}</div>
        <div class="grid3" style="align-items:end">
          <label class="check"><input type="checkbox" name="cod_on" ${cod && p.cod_allowed ? 'checked' : ''} ${p.cod_allowed ? '' : 'disabled'}> <b>Накладений платіж</b></label>
          <label class="f"><span>Сума наложки, ₴</span><input name="cod" inputmode="decimal" value="${cod || Math.round(p.amount)}"></label>
          <label class="f"><span>Оголошена вартість, ₴</span><input name="declared" inputmode="decimal" value="${Math.round(p.amount)}"></label></div>
        ${np && p.payment_control ? `<div class="btn-row" style="flex-wrap:wrap" data-codmode>${radio('cod_mode', [['control', 'Контроль оплати — гроші на розрахунковий рахунок'], ['cod', 'Звичайна наложка — готівкою у відділенні']], p.payment_control_on ? 'control' : 'cod')}</div>` : ''}
        ${p.cod_allowed ? '' : '<div class="small muted">У відділенні одержувача накладений платіж недоступний.</div>'}
      </div>
      <div class="mp-box form-stack"><div class="btn-row" style="justify-content:space-between;align-items:center;flex-wrap:wrap;margin:0"><div class="mp-cap" style="margin:0">Посилка${p.carrier === 'rd' ? ' (до 30 кг, сторона до 120 см)' : ''}</div>
          ${np ? `<div class="btn-row" style="margin:0">${radio('cargo', [['Parcel', 'Посилка'], ['Documents', 'Документи']], 'Parcel')}</div>` : ''}</div>
        <div class="tt-seats-wrap"><table class="tt-seats"><thead><tr><th>Місце</th><th>Вага, кг</th><th>Довжина, см</th><th>Ширина, см</th><th>Висота, см</th><th>Об'ємна вага</th><th></th></tr></thead><tbody data-seats></tbody></table></div>
        <div class="btn-row" style="align-items:center;flex-wrap:wrap"><button type="button" class="btn sm" data-addseat>+ Додати місце</button><span class="small muted" data-tot></span></div>
        <label class="f"><span>Опис (до 100 символів)</span><input name="description" maxlength="100" value="${esc(p.parcel.description || '')}"></label>
        ${np ? '<label class="f"><span>Додаткова інформація для перевізника (необов\'язково)</span><input name="info" maxlength="100"></label>' : ''}
        <div data-warn></div></div>
      <div data-who></div>`;
    rzWho(o.account_id).then((h) => { const w = $('[data-who]', f); if (w) { w.innerHTML = h; wireRzWho(f); } });
    $$('[data-car]', f).forEach((b) => (b.onclick = () => load(b.dataset.car)));
    if ($('[data-chg]', f)) $('[data-chg]', f).onclick = (e) => { e.currentTarget.remove(); changeDelivery($('[data-chgbox]', f)); };
    $('[data-addseat]', f).onclick = () => { if (seats.length >= 20) return; const l = seats[seats.length - 1] || {}; seats.push({ ...l }); drawSeats(); warn(); };
    drawSeats();
    $$('input, select', f).forEach((i) => { i.addEventListener('input', warn); i.addEventListener('change', warn); });
    warn();
    go.disabled = !p.sender;
  };

  // ---------- місця ----------
  const drawSeats = () => {
    const tb = $('[data-seats]', f);
    tb.innerHTML = seats.map((s, i) => `<tr><td>${i + 1}</td>${['weight', 'length', 'width', 'height'].map((k) => `<td><input data-si="${i}" data-sk="${k}" inputmode="decimal" value="${esc(s[k] ?? '')}" aria-label="${{ weight: 'Вага', length: 'Довжина', width: 'Ширина', height: 'Висота' }[k]} місця ${i + 1}"></td>`).join('')}
      <td class="muted" data-vol="${i}"></td><td>${seats.length > 1 ? `<button type="button" class="btn sm ghost" data-rm="${i}" aria-label="Прибрати місце ${i + 1}">×</button>` : ''}</td></tr>`).join('');
    $$('[data-si]', tb).forEach((x) => (x.oninput = () => { seats[Number(x.dataset.si)][x.dataset.sk] = x.value; warn(); }));
    $$('[data-rm]', tb).forEach((b) => (b.onclick = () => { seats.splice(Number(b.dataset.rm), 1); drawSeats(); warn(); }));
  };

  const val = (n) => f.querySelector(`[name=${n}]`)?.value ?? '';
  const checked = (n) => f.querySelector(`[name=${n}]:checked`)?.value || '';
  const warn = () => {
    if (!p?.carrier || !$('[data-warn]', f)) return;
    const vol = (s) => (numv(s.length) * numv(s.width) * numv(s.height)) / 4000;
    seats.forEach((s, i) => { const c = $(`[data-vol="${i}"]`, f); if (c) c.textContent = kg(vol(s)); });
    const total = seats.reduce((a, s) => a + numv(s.weight), 0);
    $('[data-tot]', f).textContent = `Разом: ${seats.length} ${seats.length === 1 ? 'місце' : seats.length < 5 ? 'місця' : 'місць'} · ${kg(total)} · об'ємна ${kg(seats.reduce((a, s) => a + vol(s), 0))}`;
    const codOn = Boolean(f.querySelector('[name=cod_on]')?.checked);
    $('[name=cod]', f).disabled = !codOn;
    $$('[data-codmode] input', f).forEach((x) => (x.disabled = !codOn));
    const payer = checked('payer');
    $$('[data-pm] input', f).forEach((x) => { x.disabled = payer !== 'sender'; if (payer !== 'sender' && x.value === 'Cash') x.checked = true; });
    const docs = checked('cargo') === 'Documents';
    $$('[data-sk="length"], [data-sk="width"], [data-sk="height"]', f).forEach((x) => (x.disabled = docs));
    const cod = codOn ? numv(val('cod')) : 0;
    const w = [];
    if (p.limits?.weight && seats.some((s) => numv(s.weight) > p.limits.weight)) w.push(`Вага місця більша за ліміт відділення одержувача (${p.limits.weight} кг).`);
    if (p.limits?.cost && numv(val('declared')) > p.limits.cost) w.push(`Оголошена вартість більша за ліміт відділення (${uah(p.limits.cost)}).`);
    if (p.carrier === 'rd' && seats.some((s) => numv(s.weight) > 30 || Math.max(numv(s.length), numv(s.width), numv(s.height)) > 120)) w.push('ROZETKA Delivery: до 30 кг і до 120 см на сторону.');
    if (cod && numv(val('declared')) < cod) w.push('Оголошена вартість не може бути меншою за накладений платіж.');
    if (!p.paid && !p.installment && !cod) w.push('Замовлення не оплачене, а накладеного платежу немає — гроші з покупця не візьмуть.');
    if (p.installment && cod) w.push('Оплата частинами: гроші надходять від банку — з накладеним платежем покупець заплатить удруге.');
    if (p.paid && cod) w.push('Замовлення вже оплачене — накладений платіж візьме гроші вдруге.');
    $('[data-warn]', f).innerHTML = w.length ? `<div class="alert warn small">${w.map(esc).join('<br>')}</div>` : '';
    $('[data-sum]', md.el).textContent = `Доставку платить ${payer === 'sender' ? 'відправник (ми)' : 'одержувач'}${cod ? ` · наложка ${uah(cod)}` : ''}`;
  };

  // ---------- зміна служби / відділення / адреси в замовленні Розетки ----------
  async function changeDelivery(box) {
    const cur = p.place;
    const st = { service: cur.service_id, method: cur.method_id === 2 ? 2 : 1, city: cur.city_id, cityName: cur.city, place: 0, postomat: false, street: 0, streetName: '' };
    box.innerHTML = '<span class="small muted"><span class="spinner"></span> Служби доставки для цього замовлення…</span>';
    let sv = { pickups: [], couriers: [] };
    try { sv = await api('GET', `/api/mp/ttn/services?${new URLSearchParams(ord)}`); } catch (er) { toast(er.message, true); }
    const list = () => (st.method === 2 ? sv.couriers : sv.pickups);
    const opts = () => { const l = list().length ? list() : [{ id: cur.service_id, name: cur.service || 'Поточна служба' }]; return l.map((s) => `<option value="${s.id}" ${s.id === st.service ? 'selected' : ''}>${esc(s.name)}</option>`).join(''); };
    box.innerHTML = `<div class="tt-chg form-stack">
      <div class="btn-row" style="flex-wrap:wrap">${radio('chg_method', [['1', 'Відділення / поштомат'], ['2', "Адреса (кур'єр)"]], String(st.method))}</div>
      <label class="f"><span>Служба доставки</span><select data-c="service">${opts()}</select></label>
      <label class="f"><span>Місто</span><input data-c="city" value="${esc(st.cityName)}" placeholder="Почніть вводити назву" autocomplete="off"></label><div data-res="city" class="tt-res"></div>
      <div data-m1><label class="f"><span>Відділення або поштомат (номер чи вулиця)</span><input data-c="pickup" autocomplete="off" placeholder="напр. 13 або Дорогожицька"></label><div data-res="pickup" class="tt-res"></div></div>
      <div data-m2 hidden><label class="f"><span>Вулиця</span><input data-c="street" value="${esc(cur.street || '')}" autocomplete="off"></label><div data-res="street" class="tt-res"></div>
        <div class="grid2"><label class="f"><span>Будинок</span><input data-c="house" value="${esc(cur.house || '')}"></label><label class="f"><span>Квартира</span><input data-c="flat" value="${esc(cur.flat || '')}"></label></div></div>
      <div class="small muted">Збереження змінить доставку в замовленні Розетки (як «Змінити доставку» в кабінеті); потім дані для ТТН оновляться.</div>
      <div class="btn-row"><button type="button" class="btn sm" data-c="cancel">Скасувати</button><button type="button" class="btn sm primary" data-c="save">Зберегти в Розетці</button></div></div>`;
    const el = (k) => $(`[data-c="${k}"]`, box);
    const showM = () => { $('[data-m1]', box).hidden = st.method !== 1; $('[data-m2]', box).hidden = st.method !== 2; el('service').innerHTML = opts(); st.service = Number(el('service').value) || st.service; };
    $$('[name=chg_method]', box).forEach((r) => (r.onchange = () => { st.method = Number(r.value); showM(); }));
    el('service').onchange = () => { st.service = Number(el('service').value); st.place = 0; el('pickup').value = ''; };
    const search = (what, input, extra, pick) => {
      let t = 0;
      input.oninput = () => {
        clearTimeout(t);
        if (what === 'city') { st.city = 0; st.place = 0; } else if (what === 'pickup') st.place = 0; else st.street = 0;
        t = setTimeout(async () => {
          const res = $(`[data-res="${what}"]`, box);
          try {
            const r = await api('GET', `/api/mp/ttn/search?${new URLSearchParams({ ...ord, what, q: input.value.trim(), ...extra() })}`);
            res.innerHTML = r.items.length ? r.items.map((x, i) => `<button type="button" class="tt-opt" data-i="${i}">${esc(x.name)}${x.postomat ? ' <span class="muted small">поштомат</span>' : ''}</button>`).join('') : '<div class="small muted">Нічого не знайдено</div>';
            $$('[data-i]', res).forEach((b) => (b.onclick = () => { const x = r.items[Number(b.dataset.i)]; input.value = x.name; res.innerHTML = ''; pick(x); }));
          } catch (er) { res.innerHTML = `<div class="small mpc-bad">${esc(er.message)}</div>`; }
        }, 400);
      };
    };
    search('city', el('city'), () => ({}), (x) => { st.city = x.id; st.cityName = x.name; el('pickup').value = ''; el('street').value = ''; });
    search('pickup', el('pickup'), () => ({ city: st.city, service: st.service }), (x) => { st.place = x.id; st.postomat = x.postomat; });
    search('street', el('street'), () => ({ city: st.city }), (x) => { st.street = x.id; st.streetName = x.name; });
    el('cancel').onclick = () => draw();
    el('save').onclick = async (e) => {
      const b = e.currentTarget;
      b.disabled = true;
      try {
        const r = await api('POST', '/api/mp/ttn/delivery', { ...ord, service: st.service, method: st.method, city: st.city, place: st.place, postomat: st.postomat,
          street: st.street, street_name: st.streetName, house: el('house').value, flat: el('flat').value });
        toast(`Доставку змінено${r.delivery ? `: ${r.delivery}` : ''}`);
        o.delivery = r.delivery || o.delivery;
        load();
      } catch (er) { toast(er.message, true); b.disabled = false; }
    };
    showM();
  }

  go.onclick = async () => {
    go.disabled = true;
    try {
      const r = await api('POST', '/api/mp/ttn/create', {
        ...ord, carrier: p.carrier, seats: seats.map((s) => ({ weight: s.weight, length: s.length, width: s.width, height: s.height })),
        description: val('description'), info: val('info'), declared: val('declared'), cod_on: Boolean(f.querySelector('[name=cod_on]')?.checked), cod: val('cod'),
        cod_mode: checked('cod_mode') || 'control', payer: checked('payer') || 'recipient', pay_method: checked('pay_method') || 'Cash', cargo: checked('cargo') || 'Parcel',
        date: val('date'), rec_name: val('rec_name'), rec_phone: val('rec_phone'),
      });
      md.close();
      toast(`ТТН ${r.ttn} створено${r.price ? ` · доставка ${uah(r.price)}` : ''}`);
      done?.(r);
    } catch (er) { toast(er.message, true); go.disabled = false; }
  };
  load();
}
