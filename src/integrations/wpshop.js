// Клієнт плагіна «Ековент: замовлення на портал» (wp-plugin/ecovent-orders) на сайті WordPress / WooCommerce.
// Плагін лише віддає замовлення за секретним ключем (заголовок X-Ecovent-Key); на сайті нічого не змінюється.
// Код підключення з налаштувань плагіна: «https://адреса-сайту|ключ» — одне поле, яке адміністратор вставляє на порталі.

const CODE_RE = /^(https:\/\/[^\s|?#]+?)\/*\|([A-Za-z0-9]{32,80})$/;

export function parseSiteCode(v) {
  const m = CODE_RE.exec(String(v || '').trim());
  return m ? { url: m[1], key: m[2] } : null;
}

const bad = (status, msg) => Object.assign(new Error(msg), { status });

// Сторінка замовлень, змінених після modifiedFrom (ISO, UTC), за зростанням номера: { orders, pages, shop }.
// last — останні N замовлень (для перевірки підключення).
export async function siteOrders(fetchFn, acc, { modifiedFrom = '', page = 1, limit = 50, last = 0 } = {}) {
  const q = new URLSearchParams({ rest_route: '/ecovent/v1/orders' });
  if (last) q.set('last', String(last));
  else {
    q.set('page', String(page));
    q.set('per_page', String(limit));
    if (modifiedFrom) q.set('modified_after', String(Math.floor(Date.parse(modifiedFrom) / 1000)));
  }
  let res;
  try {
    res = await fetchFn(`${acc.url}/?${q}`, { headers: { 'X-Ecovent-Key': acc.token, Accept: 'application/json', 'User-Agent': 'orders-portal/1.0' } });
  } catch (e) {
    if (e.pending) throw e;
    throw bad(502, 'Сайт не відповідає. Спробуйте ще раз за хвилину.');
  }
  const j = await res.json().catch(() => null);
  if (j?.code === 'rest_no_route') throw bad(400, 'На сайті не знайдено плагін «Ековент: замовлення на портал» — встановіть і ввімкніть його в адмінці сайту.');
  if (j?.code === 'ecovent_no_shop') throw bad(400, 'На сайті вимкнено WooCommerce — замовлень немає звідки взяти.');
  if (j?.code === 'ecovent_key') throw bad(400, 'Сайт не прийняв ключ. Скопіюйте код підключення з налаштувань плагіна ще раз.');
  if (res.status === 401 || res.status === 403) throw bad(400, 'Сайт або його хостинг закрив доступ порталу (захист від ботів). Попросіть хостинг дозволити звернення до адреси /?rest_route=/ecovent/v1/orders.');
  if (!res.ok || !Array.isArray(j?.orders)) throw bad(502, `Сайт відповів помилкою (${res.status}). Спробуйте за кілька хвилин.`);
  return { orders: j.orders, pages: Number(j.pages) || 1, shop: String(j.shop || '') };
}
