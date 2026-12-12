// Налаштування: загальні (LP-CRM, Checkbox, перенесення), накладних і рахунків.
import { esc } from '../invoice.js';
import { $, $$, main, MASK, api, setPending, toast, modal, confirmDanger, fmtDateTime, readImage, printHtml, todayKyiv } from '../core/ui.js';

export function createSettingsPages(ctx) {
  const { can, loadBoot, activeFops, fopById, tplById } = ctx;

// Binotel: ключ і секрет (зберігаються лише на сервері, сюди приходять замасковані), стан завантаження журналу дзвінків.
async function telCard(data = null) {
  const box = $('#sTel');
  if (!box) return;
  let t = data;
  if (!t) { try { t = await api('GET', '/api/tel/settings'); } catch (er) { box.innerHTML = `<h3>Binotel (телефонія)</h3><div class="alert warn small">${esc(er.message)}</div>`; return; } }
  const sy = t.sync;
  const status = !t.configured ? '<div class="small muted">Не підключено. Ключ і секрет — у кабінеті Binotel: Налаштування → API (або попросіть у підтримки Binotel).</div>'
    : `<div class="small">${sy.error ? `<div class="alert warn small">Остання спроба (${esc(fmtDateTime(sy.error_at))}): ${esc(sy.error)}</div>` : ''}
      ${sy.done ? `✅ Журнал дзвінків оновлюється сам кожні ~5 хв` : `⏳ Завантажую журнал за останні 90 днів: ${sy.pct}%${sy.to ? ` (до ${esc(sy.to.slice(0, 10).split('-').reverse().join('.'))})` : ''}`}
      · дзвінків у базі: <b>${sy.calls}</b>${sy.at ? ` · останнє оновлення ${esc(fmtDateTime(sy.at))}` : ''}</div>`;
  box.innerHTML = `<h3>Binotel (телефонія)</h3>
    <div class="small muted">У замовленнях Розетки (Маркетплейси) з'явиться позначка, чи був дзвінок з номера покупця до замовлення, і дзвінки менеджерів після нього.</div>
    <form id="sTelF" class="form-stack">
      <label class="f"><span>Ключ (key)</span><input name="key" type="password" autocomplete="off" value="${esc(t.key)}" placeholder="Вставте ключ API Binotel"></label>
      <label class="f"><span>Секрет (secret)</span><input name="secret" type="password" autocomplete="off" value="${esc(t.secret)}" placeholder="Вставте секрет API Binotel"></label>
      <div class="btn-row"><button class="btn primary">${t.configured ? 'Зберегти' : 'Підключити'}</button>
        ${t.configured ? '<button type="button" class="btn" id="sTelSync">Оновити зараз</button><button type="button" class="btn" id="sTelOff">Відключити</button>' : ''}</div>
    </form>${status}`;
  const f = $('#sTelF');
  f.onsubmit = async (e) => {
    e.preventDefault();
    const b = f.querySelector('button.primary');
    b.disabled = true; b.innerHTML = '<span class="spinner"></span> Перевіряю доступ…';
    try { const r = await api('PUT', '/api/tel/settings', { key: f.key.value, secret: f.secret.value }); toast('Binotel підключено'); telCard(r); }
    catch (er) { toast(er.message, true); b.disabled = false; b.textContent = t.configured ? 'Зберегти' : 'Підключити'; }
  };
  if ($('#sTelSync')) $('#sTelSync').onclick = async (e) => {
    const b = e.currentTarget;
    b.disabled = true; b.innerHTML = '<span class="spinner"></span> Оновлюю…';
    try { const r = await api('POST', '/api/tel/sync'); toast(`Отримано дзвінків: ${r.saved ?? 0}`); telCard(r); }
    catch (er) { toast(er.message, true); telCard(); }
  };
  if ($('#sTelOff')) $('#sTelOff').onclick = async () => {
    if (!(await confirmDanger('Відключити Binotel?', 'Ключ і секрет буде видалено з сайту; завантажені дзвінки залишаться.', 'Відключити'))) return;
    try { telCard(await api('PUT', '/api/tel/settings', { clear: true })); toast('Binotel відключено'); } catch (er) { toast(er.message, true); }
  };
}

// Доступ для Claude (MCP): особисті ключі, з якими ШІ-асистент читає дані сайту без браузера (і, якщо дозволено, змінює).
async function mcpCard() {
  const box = $('#sMcp');
  if (!box) return;
  let keys;
  try { keys = await api('GET', '/api/mcp/keys'); } catch (er) { box.innerHTML = `<h3>Доступ для Claude (MCP)</h3><div class="alert warn small">${esc(er.message)}</div>`; return; }
  const active = keys.filter((k) => !k.revoked_at);
  const many = new Set(keys.map((k) => k.user_id)).size > 1;
  box.innerHTML = `<h3>Доступ для Claude (MCP)</h3>
    <div class="small muted">Ключ дає ШІ-асистенту Claude доступ до сайту від вашого імені (з вашими правами), без браузера.
      Ключ <b>«лише читання»</b> — Claude бачить дані, але нічого не змінює. Ключ <b>«читання і зміни»</b> — Claude може змінювати дані
      (ставки й бюджети реклами, замовлення, рахунки…) після вашої згоди в чаті; входи, користувачі, ключі, налаштування й паролі сервісів — лише на сайті.
      Кожна зміна через Claude записується в журнал змін. Кожен ключ можна відкликати будь-коли.</div>
    ${active.length ? `<div style="overflow-x:auto"><table class="list small"><thead><tr><th>Назва</th>${many ? '<th>Користувач</th>' : ''}<th>Ключ</th><th>Доступ</th><th>Створено</th><th>Останнє використання</th><th></th></tr></thead><tbody>
      ${active.map((k) => `<tr><td>${esc(k.name)}</td>${many ? `<td>${esc(k.user_name)}</td>` : ''}<td><code>${esc(k.prefix)}…</code></td>
        <td>${k.write ? '<span class="badge warn">читання і зміни</span>' : 'лише читання'}</td><td>${esc(fmtDateTime(k.created_at))}</td>
        <td>${k.last_used_at ? esc(fmtDateTime(k.last_used_at)) : '<span class="muted">ще не було</span>'}</td>
        <td><button type="button" class="btn sm" data-revoke="${k.id}">Відкликати</button></td></tr>`).join('')}</tbody></table></div>`
    : '<div class="small muted">Активних ключів немає.</div>'}
    <div class="btn-row"><button type="button" class="btn" id="sMcpNew">Створити ключ (лише читання)</button>
      <button type="button" class="btn" id="sMcpNewW">Створити ключ з правом змін</button></div>`;
  $('#sMcpNew').onclick = async (e) => {
    e.currentTarget.disabled = true;
    try { showMcpKey(await api('POST', '/api/mcp/keys', { name: 'Claude' })); } catch (er) { toast(er.message, true); }
    mcpCard();
  };
  $('#sMcpNewW').onclick = async (e) => {
    const btn = e.currentTarget; // після await подія вже не знає кнопки (currentTarget = null)
    if (!(await confirmDanger('Ключ з правом змін?', 'Claude зможе змінювати дані сайту від вашого імені — зокрема в Розетці, LP-CRM і Telegram — після вашої згоди в чаті. '
      + 'Входи, користувачі, ключі, налаштування й паролі сервісів Claude не змінює. Кожна зміна — у журналі змін. Ключ можна відкликати будь-коли.', 'Створити'))) return;
    btn.disabled = true;
    try { showMcpKey(await api('POST', '/api/mcp/keys', { name: 'Claude (зміни)', write: true })); } catch (er) { toast(er.message, true); }
    mcpCard();
  };
  $$('#sMcp [data-revoke]').forEach((b) => { b.onclick = async () => {
    if (!(await confirmDanger('Відкликати ключ?', 'Claude більше не матиме доступу до сайту з цим ключем.', 'Відкликати'))) return;
    try { await api('DELETE', `/api/mcp/keys/${b.dataset.revoke}`); toast('Ключ відкликано'); } catch (er) { toast(er.message, true); }
    mcpCard();
  }; });
}
// Новий ключ показується один раз: скопіювати й зберегти на своєму комп'ютері.
function showMcpKey(k) {
  const cmd = `[Environment]::SetEnvironmentVariable('ECOVENT_MCP_KEY', '${k.key}', 'User')`;
  modal(k.write ? 'Ключ для Claude (з правом змін) створено' : 'Ключ для Claude створено', `<div class="form-stack">
    <div class="alert warn small">Ключ показується <b>лише зараз</b>. Не надсилайте його в чат і нікому не передавайте.</div>
    ${k.write ? '<div class="small">Цей ключ замінить попередній на комп\'ютері (та сама змінна). Старий ключ «лише читання» після цього можна відкликати.</div>' : ''}
    <label class="f"><span>Ключ</span><div style="display:flex;gap:6px"><input readonly value="${esc(k.key)}" style="flex:1;min-width:0;font-family:monospace"><button type="button" class="btn" data-copy="${esc(k.key)}">Копіювати</button></div></label>
    <div class="small"><b>Як підключити в Claude (застосунок на Windows):</b>
      <ol style="margin:6px 0;padding-left:20px">
        <li>Відкрийте PowerShell і виконайте команду (вона зберігає ключ лише на цьому комп'ютері):</li>
      </ol></div>
    <div style="display:flex;gap:6px"><input readonly value="${esc(cmd)}" style="flex:1;min-width:0;font-family:monospace;font-size:12px"><button type="button" class="btn" data-copy="${esc(cmd)}">Копіювати</button></div>
    <div class="small"><ol start="2" style="margin:0;padding-left:20px">
      <li>Повністю закрийте й знову відкрийте застосунок Claude.</li>
      <li>Відкрийте проєкт «сервіс накладних» — підключення <b>ecovent</b> уже описане у файлі <code>.mcp.json</code>; підтвердьте його, коли Claude запитає.</li>
    </ol></div>
    <div class="small muted">Для інших програм: адреса <code>${esc(location.origin)}/api/mcp</code>, заголовок <code>Authorization: Bearer &lt;ключ&gt;</code>.</div>
  </div>`, { footer: '<button class="btn primary" data-close>Готово</button>' });
  $$('.modal [data-copy]').forEach((b) => { b.onclick = async () => {
    try { await navigator.clipboard.writeText(b.dataset.copy); toast('Скопійовано'); } catch { toast('Не вдалося скопіювати — виділіть текст у полі й скопіюйте вручну', true); }
  }; });
}

async function viewSettings() {
  await loadBoot();
  const s = ctx.boot.settings;
  const apiOk = can('api');
  main.innerHTML = `
    <h2>Загальні налаштування</h2>
    <div class="form-page">
      <div class="form-stack">
        ${!apiOk ? '<div class="card muted small">Налаштування LP-CRM і Checkbox доступні власнику та адміністраторам. Налаштування накладних і рахунків — у відповідних розділах.</div>' : ''}
        ${apiOk ? `<form class="card form-stack" id="sApi">
          <h3>LP-CRM і Checkbox (API)</h3>
          <label class="f"><span>Піддомен</span><div style="display:flex;align-items:center;gap:6px"><input name="lpcrm_subdomain" value="${esc(s.lpcrm_subdomain || '')}" style="max-width:200px"><span class="muted">.lp-crm.biz</span></div></label>
          <label class="f"><span>API-ключ</span><input name="lpcrm_key" type="password" value="${esc(s.lpcrm_key || '')}" placeholder="Вставте ключ з розділу API в LP-CRM"></label>
          <label class="f" style="max-width:300px"><span>Шукати замовлення «Прийнято» за ID серед останніх (днів)</span><input name="lpcrm_search_days" type="number" min="1" max="365" value="${esc(s.lpcrm_search_days || '30')}"></label>
          <label class="check"><input type="checkbox" name="checkbox_enabled" ${s.checkbox_enabled === '1' ? 'checked' : ''}> Автоматично шукати чек у Checkbox</label>
          <label class="f" style="max-width:260px"><span>Шукати чеки протягом (днів від дати замовлення)</span><input name="checkbox_search_days" type="number" min="1" max="60" value="${esc(s.checkbox_search_days || '7')}"></label>
          <fieldset class="form-stack" style="border:1px solid var(--line);border-radius:10px;padding:10px 12px">
            <legend class="small"><b>Проксі для LP-CRM (власна IP-адреса)</b></legend>
            <div class="small muted">LP-CRM блокує спільні IP-адреси Cloudflare. Запити до LP-CRM ідуть через файл <b>lp-proxy.php</b> на вашому хостингу
              (adm.tools: піддомен, напр. <code>lp.ecovent-expert.com.ua</code>, з SSL). Поля порожні — запити йдуть напряму, як раніше.
              <a href="/files/lp-proxy.php" download="lp-proxy.php">Завантажити lp-proxy.php</a> (інструкція всередині файлу).</div>
            <label class="f"><span>Адреса проксі</span><input name="lpcrm_proxy_url" value="${esc(s.lpcrm_proxy_url || '')}" placeholder="https://lp.ecovent-expert.com.ua/lp-proxy.php"></label>
            <label class="f"><span>Ключ проксі (такий самий, як у файлі lp-proxy.php)</span><div style="display:flex;gap:6px;flex-wrap:wrap"><input name="lpcrm_proxy_key" type="password" value="${esc(s.lpcrm_proxy_key || '')}" style="flex:1;min-width:220px" autocomplete="off"><button type="button" class="btn" id="sPxGen">Згенерувати</button><button type="button" class="btn" id="sPxTest">Перевірити зв'язок</button></div></label>
            <div class="small" id="sPxOut" hidden></div>
          </fieldset>
          <div class="btn-row"><button class="btn primary">Зберегти</button></div>
          <hr style="border:0;border-top:1px solid var(--line);width:100%">
          <label class="f"><span>Перевірка: номер замовлення</span><div style="display:flex;gap:6px;flex-wrap:wrap"><input id="sTestId" placeholder="Напр. 106897" style="max-width:180px"><button type="button" class="btn" id="sTest">Перевірити</button><button type="button" class="btn" id="sDiag">Діагностика API</button></div></label>
          <div class="small muted">«Діагностика» робить кілька запитів на читання (~15 с) і показує, що саме віддає LP-CRM.</div>
          <pre class="raw" id="sTestOut" hidden></pre>
        </form>` : ''}
        ${apiOk ? '<div class="card form-stack" id="sTel"><h3>Binotel (телефонія)</h3><div class="muted small"><span class="spinner"></span> Завантажую…</div></div>' : ''}
      </div>
      <div class="form-stack">
        <form class="card form-stack" id="sGen">
          <h3>Зберігання</h3>
          <label class="f" style="max-width:260px"><span>Скільки днів зберігати історію накладних і рахунки</span><input name="retention_days" type="number" min="1" max="3650" value="${esc(s.retention_days || '7')}"></label>
          <div class="muted small">Старші версії накладних і рахунки видаляються автоматично.</div>
          <div class="btn-row"><button class="btn primary">Зберегти</button></div>
        </form>
        ${can('users') ? '<div class="card form-stack" id="sMcp"><h3>Доступ для Claude (MCP)</h3><div class="muted small"><span class="spinner"></span> Завантажую…</div></div>' : ''}
        ${can('users') ? `<div class="card form-stack">
          <h3>Перенесення налаштувань</h3>
          <div class="muted small">ФОПи накладних і рахунків (з підписами й печатками), відділи, поле 1, шаблони і загальні налаштування — одним файлом.
            Ключ LP-CRM, доступи Checkbox, користувачі й історія не переносяться. Імпорт <b>замінює</b> поточні довідники.</div>
          <div class="btn-row"><button type="button" class="btn" id="sExport">Завантажити файл налаштувань</button>
            <label class="btn">Імпортувати файл<input type="file" accept=".json,application/json" id="sImport" hidden></label></div>
        </div>` : ''}
      </div>
    </div>`;
  if (can('users')) {
    mcpCard();
    $('#sExport').onclick = async () => {
      const data = await api('GET', '/api/admin/export');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
      a.download = `nakladni-nalashtuvannya-${todayKyiv()}.json`;
      document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    };
    $('#sImport').onchange = async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      try {
        const r = await api('POST', '/api/admin/import', JSON.parse(await file.text()));
        toast(`Імпортовано: ФОПів ${r.counts.fops ?? 0}, ФОПів рахунків ${r.counts.inv_fops ?? 0}, відділів ${r.counts.offices ?? 0}`);
        await viewSettings();
      } catch (er) { toast('Імпорт: ' + er.message, true); }
    };
  }
  const save = async (form, extra = {}) => {
    const d = { ...Object.fromEntries(new FormData(form)), ...extra };
    try { await api('PUT', '/api/settings', d); toast('Збережено'); await viewSettings(); } catch (err) { toast(err.message, true); }
  };
  $('#sGen').onsubmit = (e) => { e.preventDefault(); save(e.target); };
  if (!apiOk) return;
  telCard();
  $('#sApi').onsubmit = (e) => { e.preventDefault(); save(e.target, { checkbox_enabled: e.target.checkbox_enabled.checked ? '1' : '0' }); };
  $('#sTest').onclick = async () => {
    const id = $('#sTestId').value.trim();
    if (!id) return;
    const out = $('#sTestOut');
    out.hidden = false;
    out.textContent = 'Запит до LP-CRM…';
    try { out.textContent = JSON.stringify(await api('GET', `/api/lpcrm/raw/${encodeURIComponent(id)}`), null, 2); }
    catch (err) { out.textContent = err.message; }
  };
  // Проксі LP-CRM: згенерувати ключ (показуємо, щоб скопіювати в lp-proxy.php) і перевірити зв'язок
  if ($('#sPxGen')) $('#sPxGen').onclick = async () => {
    const b = new Uint8Array(24);
    crypto.getRandomValues(b);
    const key = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
    const inp = $('#sApi').lpcrm_proxy_key;
    inp.value = key;
    inp.type = 'text';
    try { await navigator.clipboard.writeText(key); toast('Ключ згенеровано й скопійовано — вставте його у файл lp-proxy.php замість ВСТАВТЕ_КЛЮЧ, потім натисніть «Зберегти»'); }
    catch { toast('Ключ згенеровано — скопіюйте його з поля у файл lp-proxy.php, потім натисніть «Зберегти»'); }
  };
  if ($('#sPxTest')) $('#sPxTest').onclick = async (e) => {
    const out = $('#sPxOut');
    out.hidden = false;
    out.innerHTML = '<span class="spinner"></span> Перевіряю (спершу натисніть «Зберегти», якщо змінювали поля)…';
    e.target.disabled = true;
    try {
      const r = await api('POST', '/api/lpcrm/proxy-test');
      out.innerHTML = `${r.proxy ? (r.ip ? `<div>✅ Проксі працює, IP хостингу: <b>${esc(r.ip)}</b></div>` : `<div class="alert bad small">${esc(r.ip_error || 'Проксі не відповідає')}</div>`) : '<div class="muted">Проксі не задано — запити йдуть напряму.</div>'}
        <div>${r.ok ? `✅ ${esc(r.lpcrm)}` : `❌ LP-CRM: ${esc(r.lpcrm)}${/403/.test(r.lpcrm) && r.ip ? '<br>LP-CRM блокує і цю IP-адресу — замовте «Виділений IP» для піддомену на хостингу й перевірте ще раз.' : ''}`}</div>${r.like_order ? (r.like_order === 'ok' ? '<div>✅ Запит із даними, як у замовленні, проходить через проксі</div>' : `<div>❌ Запит із даними, як у замовленні, не проходить: ${esc(r.like_order)}<br>Ймовірно, захист хостингу (WAF / mod_security) змінює такі запити до проксі — попросіть хостинг вимкнути його для файлу lp-proxy.php.</div>`) : ''}`;
    } catch (er) { out.textContent = er.message; }
    e.target.disabled = false;
  };
  $('#sDiag').onclick = async () => {
    const id = $('#sTestId').value.trim();
    if (!id) { toast('Вкажіть номер замовлення', true); return; }
    const out = $('#sTestOut');
    out.hidden = false;
    out.textContent = 'Діагностика… (близько 15 секунд)';
    try {
      const r = await api('GET', `/api/lpcrm/diagnose/${encodeURIComponent(id)}`);
      out.textContent = r.text;
      try { await navigator.clipboard.writeText(r.text); toast('Результат скопійовано в буфер обміну'); } catch { /* немає доступу */ }
    } catch (err) { out.textContent = err.message; }
  };
}

// Налаштування окремих розділів — та сама таблиця settings, інші поля.
async function sectionSettings(title, fields, note = '') {
  await loadBoot();
  main.innerHTML = `<h2>${esc(title)}</h2>
    <form class="card form-stack" id="secForm" style="max-width:640px">${fields(ctx.boot.settings)}
      ${note ? `<div class="muted small">${note}</div>` : ''}
      <div class="btn-row"><button class="btn primary">Зберегти</button></div></form>`;
  $('#secForm').onsubmit = async (e) => {
    e.preventDefault();
    try { await api('PUT', '/api/settings', Object.fromEntries(new FormData(e.target))); toast('Збережено'); await loadBoot(); } catch (err) { toast(err.message, true); }
  };
}

function viewNakladniSettings() {
  return sectionSettings('Налаштування накладних', (s) => `
    <label class="f"><span>ФОП, якщо не визначено ні чеком, ні полем 1, ні відділом</span><select name="default_fop_id"><option value="">— не підставляти —</option>
      ${activeFops().map((f) => `<option value="${f.id}" ${String(s.default_fop_id) === String(f.id) ? 'selected' : ''}>${esc(f.short_name)}</option>`).join('')}</select></label>
    <label class="f"><span>Дата накладної</span><select name="invoice_date_mode">
      <option value="today" ${s.invoice_date_mode !== 'order' ? 'selected' : ''}>День формування накладної</option>
      <option value="order" ${s.invoice_date_mode === 'order' ? 'selected' : ''}>Дата створення замовлення в CRM</option></select></label>`,
  'Порядок визначення ФОП: вибір вручну → чек Checkbox → поле 1 → відділ → ФОП за замовчуванням. Відповідності — у вкладці «Відділи, поле 1 → ФОП».');
}

async function viewRahunkySettings() {
  await sectionSettings('Налаштування рахунків', (s) => `
    <label class="f" style="max-width:260px"><span>Наступний номер ручного рахунку</span><input name="rahunok_next_number" inputmode="numeric" value="${esc(s.rahunok_next_number || '10516')}"></label>`,
  'Рахунок із замовлення CRM отримує номер замовлення. Ручні рахунки і посилання на оплату без замовлення нумеруються по порядку, спільно для всіх ФОПів. Реквізити, підпис і печатку — у вкладці «ФОПи рахунків».');
  if (can('api')) await ctx.PAY.settingsCard(main, ctx.boot.settings);
}


  return { viewSettings, viewNakladniSettings, viewRahunkySettings };
}
