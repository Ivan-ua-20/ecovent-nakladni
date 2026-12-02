<?php
// Проксі LP-CRM для порталу «Накладні» (ecovent-nakladni.pages.dev).
// Навіщо: LP-CRM блокує спільні IP-адреси Cloudflare, тому портал надсилає запити до LP-CRM сюди,
// а цей файл пересилає їх у LP-CRM з IP-адреси хостингу.
//
// Як встановити (adm.tools):
//   1. «Мої сайти» → біля ecovent-expert.com.ua «+ Додати піддомен» → lp. У налаштуваннях піддомену ввімкніть SSL (Let's Encrypt).
//   2. «Файл-менеджер» → папка піддомену lp → завантажте цей файл (lp-proxy.php).
//   3. У рядку $KEY нижче замініть ВСТАВТЕ_КЛЮЧ (лише там, лапки залиште) на ключ, який згенерує портал («Налаштування» → «Проксі для LP-CRM» → «Згенерувати»).
//      Ключ ніде не публікуйте й нікому не надсилайте.
//   4. На порталі: адреса https://lp.ecovent-expert.com.ua/lp-proxy.php, той самий ключ → «Зберегти» → «Перевірити зв'язок».
//
// Безпека: без правильного ключа файл нічого не робить; пересилає лише запити до API *.lp-crm.biz.

$KEY = 'ВСТАВТЕ_КЛЮЧ';

header('X-Robots-Tag: noindex, nofollow');
header('Cache-Control: no-store');

function fail_json($code, $msg) {
  http_response_code($code);
  header('Content-Type: application/json; charset=utf-8');
  echo json_encode(array('proxy_error' => $msg), JSON_UNESCAPED_UNICODE);
  exit;
}

if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') { http_response_code(404); exit; }
$got = $_SERVER['HTTP_X_PROXY_KEY'] ?? '';
// Ключ не вписано (заглушка коротша за 24 байти) або не збігається — відмова.
if (strlen($KEY) < 24 || !is_string($got) || !hash_equals($KEY, $got)) fail_json(403, 'bad key');
if (!function_exists('curl_init')) fail_json(500, 'PHP curl недоступний на хостингу');

$target = $_SERVER['HTTP_X_TARGET'] ?? '';

// Перевірка зв'язку: з якої IP-адреси хостинг ходить в інтернет.
if ($target === 'ip') {
  $ch = curl_init('https://api.ipify.org?format=json');
  curl_setopt_array($ch, array(CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 15));
  $body = curl_exec($ch);
  $err = curl_error($ch);
  curl_close($ch);
  if ($body === false) fail_json(502, 'Немає вихідного з\'єднання: ' . $err);
  header('Content-Type: application/json; charset=utf-8');
  echo $body;
  exit;
}

// Лише API LP-CRM: https://<піддомен>.lp-crm.biz/api/<метод>.html
if (!preg_match('~^https://[a-z0-9-]+\.lp-crm\.biz/api/[A-Za-z0-9_]+\.html$~', $target)) fail_json(400, 'bad target');

$ct = $_SERVER['CONTENT_TYPE'] ?? 'application/x-www-form-urlencoded';
$ch = curl_init($target);
curl_setopt_array($ch, array(
  CURLOPT_POST => true,
  CURLOPT_POSTFIELDS => file_get_contents('php://input'),
  CURLOPT_HTTPHEADER => array('Content-Type: ' . $ct),
  CURLOPT_RETURNTRANSFER => true,
  CURLOPT_CONNECTTIMEOUT => 10,
  CURLOPT_TIMEOUT => 25,
));
$body = curl_exec($ch);
$code = curl_getinfo($ch, CURLINFO_HTTP_CODE);
$rct = curl_getinfo($ch, CURLINFO_CONTENT_TYPE);
$err = curl_error($ch);
curl_close($ch);
if ($body === false) fail_json(502, 'LP-CRM не відповідає: ' . $err);

http_response_code($code ?: 502);
header('Content-Type: ' . ($rct ?: 'text/plain; charset=utf-8'));
echo $body;
