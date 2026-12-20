# Ековент: папка «Реклама Епіцентру» → портал. У папці — підпапка для кожного магазину Епіцентру (програма створює їх сама
# за списком магазинів з порталу). Кожен новий файл .csv зі статистикою Epicentr Ads з підпапки магазину надсилає на портал
# (ecovent-nakladni.pages.dev) ключем epa_… саме в цей магазин і переносить у «Завантажено» (або в «Помилки», якщо портал
# файл не прийняв). Файл, покладений у саму папку, не надсилається — переїжджає в «Помилки» з підказкою (магазин не вгадуємо).
# «Станом на» — дата файлу. Журнал — журнал.txt у папці.
# Запускається у фоні без вікна при вході в Windows; якщо зупинилася — завдання запускає її знову за 5 хвилин (завдання «Ековент — реклама Епіцентру», ставить install.ps1).
param(
  [string]$Folder = 'C:\Ековент\Реклама Епіцентру',
  [string]$Site = 'https://ecovent-nakladni.pages.dev',
  [int]$EverySec = 20
)
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$mutex = New-Object System.Threading.Mutex($false, 'Global\EcoventEpcAdsFolder')
if (-not $mutex.WaitOne(0)) { exit } # уже працює

$app = Join-Path $Folder '.app'
$done = Join-Path $Folder 'Завантажено'
$bad = Join-Path $Folder 'Помилки'
$log = Join-Path $Folder 'журнал.txt'
foreach ($d in @($done, $bad)) { if (-not (Test-Path $d)) { New-Item -ItemType Directory -Path $d | Out-Null } }

function Write-Log([string]$t) {
  $line = '{0}  {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $t
  Add-Content -Path $log -Value $line -Encoding UTF8
}
function Show-Note([string]$title, [string]$text, [bool]$isError = $false) {
  try {
    Add-Type -AssemblyName System.Windows.Forms, System.Drawing
    $n = New-Object System.Windows.Forms.NotifyIcon
    $n.Icon = [System.Drawing.SystemIcons]::Information
    $n.Visible = $true
    $n.ShowBalloonTip(8000, $title, $text, $(if ($isError) { 'Error' } else { 'Info' }))
    Start-Sleep -Seconds 9
    $n.Dispose()
  } catch { }
}
function Get-Key {
  $f = Join-Path $app 'key.txt'
  if (-not (Test-Path $f)) { return $null }
  $sec = Get-Content $f | ConvertTo-SecureString # зашифровано Windows (DPAPI) — прочитати може лише цей користувач на цьому ПК
  $b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
  try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }
}
# Текст файлу: UTF-8, а якщо ні — Windows-1251 (Excel інколи зберігає так).
function Read-Text([string]$path) {
  $bytes = [IO.File]::ReadAllBytes($path)
  try { return (New-Object Text.UTF8Encoding($false, $true)).GetString($bytes).TrimStart([char]0xFEFF) }
  catch { return [Text.Encoding]::GetEncoding(1251).GetString($bytes) }
}
# Відповідь порталу — як UTF-8 (PowerShell 5 інакше псує українські літери).
function Read-Json($w) { return [Text.Encoding]::UTF8.GetString($w.RawContentStream.ToArray()) | ConvertFrom-Json }
# Магазини Епіцентру з порталу; для кожного — підпапка (створюється, якщо її ще немає).
function Get-Shops([string]$key) {
  $w = Invoke-WebRequest -UseBasicParsing -Uri "$Site/api/epc-ads-drop" -Headers @{ Authorization = "Bearer $key" } -TimeoutSec 60
  $list = @((Read-Json $w).shops)
  foreach ($s in $list) {
    $d = Join-Path $Folder $s.folder
    if (-not (Test-Path -LiteralPath $d)) { New-Item -ItemType Directory -Path $d | Out-Null; Write-Log "Створено папку магазину «$($s.name)»: $d" }
  }
  return $list
}
function Move-To([IO.FileInfo]$f, [string]$dir, [string]$shop = '') {
  $name = '{0} {1}{2}' -f (Get-Date -Format 'yyyy-MM-dd HH-mm-ss'), $(if ($shop) { "$shop " } else { '' }), $f.Name
  Move-Item -LiteralPath $f.FullName -Destination (Join-Path $dir $name) -Force
}

Write-Log "Запущено: стежу за папкою $Folder (підпапка — для кожного магазину)"
$keyWarned = $false
$shops = $null
$shopsAt = [datetime]::MinValue
$ready = { param($dir) Get-ChildItem -LiteralPath $dir -File -Filter '*.csv' -ErrorAction SilentlyContinue | Where-Object { $_.LastWriteTime -lt (Get-Date).AddSeconds(-5) } }
while ($true) {
  try {
    $key = Get-Key
    if (-not $key) {
      if (-not $keyWarned) { Write-Log 'Немає ключа — запустіть install.ps1 ще раз і вставте ключ з порталу.'; $keyWarned = $true }
    } else {
      # список магазинів — при запуску і раз на 10 хв (новий магазин — нова підпапка)
      if (-not $shops -or ((Get-Date) - $shopsAt).TotalMinutes -ge 10) {
        try { $shops = Get-Shops $key; $shopsAt = Get-Date }
        catch { if (-not $shops) { Write-Log "Немає зв'язку з порталом (список магазинів): $($_.Exception.Message) — спробую ще раз" } }
      }
      if (-not $shops) { Start-Sleep -Seconds $EverySec; continue }
      # файл у самій папці — магазин невідомий: не надсилаємо
      foreach ($f in (& $ready $Folder)) {
        $names = ($shops | ForEach-Object { "«$($_.folder)»" }) -join ', '
        try { Move-To $f $bad } catch { continue }
        $text = "Файл не надіслано: покладіть його в папку свого магазину — $names."
        Write-Log "Не прийнято: $($f.Name) — $text (файл перенесено в «Помилки»)"
        Show-Note 'Реклама Епіцентру: оберіть магазин' "$($f.Name): $text" $true
      }
      $files = foreach ($s in $shops) { foreach ($f in (& $ready (Join-Path $Folder $s.folder))) { [pscustomobject]@{ File = $f; Shop = $s } } }
      foreach ($x in $files) {
        $f = $x.File
        try { $s = [IO.File]::Open($f.FullName, 'Open', 'Read', 'None'); $s.Close() } catch { continue } # файл ще копіюється
        $body = @{ text = (Read-Text $f.FullName); to = $f.LastWriteTime.ToString('yyyy-MM-dd'); account = $x.Shop.id } | ConvertTo-Json -Compress
        try {
          $w = Invoke-WebRequest -UseBasicParsing -Uri "$Site/api/epc-ads-drop" -Method Post -Headers @{ Authorization = "Bearer $key" } `
            -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($body)) -TimeoutSec 60
          $r = Read-Json $w
          if ($r.pending) { continue } # портал просить повторити — наступного разу
          Move-To $f $done $x.Shop.folder
          $msg = "Завантажено: $($f.Name) → $(if ($r.shop) { "магазин «$($r.shop)», " })кампанія $($r.campaign), станом на $($r.to)"
          if ($r.need_start) { $msg += '. Нова кампанія — вкажіть дату старту реклами на порталі (Маркетплейси → Реклама Епіцентру).' }
          Write-Log $msg
          Show-Note 'Реклама Епіцентру' $msg
        } catch {
          $code = 0
          try { $code = [int]$_.Exception.Response.StatusCode } catch { }
          $text = $_.ErrorDetails.Message
          try { $text = ($text | ConvertFrom-Json).error } catch { }
          if (-not $text) { $text = $_.Exception.Message }
          if ($code -eq 400) {
            Move-To $f $bad $x.Shop.folder
            $shopsAt = [datetime]::MinValue # можливо, змінився список магазинів
            Write-Log "Не прийнято: $($f.Name) — $text (файл перенесено в «Помилки»)"
            Show-Note 'Реклама Епіцентру: файл не прийнято' "$($f.Name): $text" $true
          } elseif ($code -eq 401 -or $code -eq 403 -or $code -eq 404) {
            Write-Log "Ключ не підходить: $text"
            Show-Note 'Реклама Епіцентру: ключ не підходить' $text $true
            Start-Sleep -Seconds 600
          } else {
            Write-Log "Немає зв'язку з порталом ($($f.Name)): $text — спробую ще раз"
          }
        }
      }
    }
  } catch { Write-Log "Помилка: $($_.Exception.Message)" }
  Start-Sleep -Seconds $EverySec
}
