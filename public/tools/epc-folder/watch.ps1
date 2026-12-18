# Ековент: папка «Реклама Епіцентру» → портал. Стежить лише за однією папкою (без підпапок): кожен новий файл .csv
# зі статистикою Epicentr Ads надсилає на портал (ecovent-nakladni.pages.dev) ключем epa_… і переносить у «Завантажено»
# (або в «Помилки», якщо портал файл не прийняв). «Станом на» — дата файлу. Журнал — журнал.txt у папці.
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
function Move-To([IO.FileInfo]$f, [string]$dir) {
  $name = '{0} {1}' -f (Get-Date -Format 'yyyy-MM-dd HH-mm-ss'), $f.Name
  Move-Item -LiteralPath $f.FullName -Destination (Join-Path $dir $name) -Force
}

Write-Log "Запущено: стежу за папкою $Folder"
$keyWarned = $false
while ($true) {
  try {
    $key = Get-Key
    if (-not $key) {
      if (-not $keyWarned) { Write-Log 'Немає ключа — запустіть install.ps1 ще раз і вставте ключ з порталу.'; $keyWarned = $true }
    } else {
      $files = Get-ChildItem -LiteralPath $Folder -File -Filter '*.csv' | Where-Object { $_.LastWriteTime -lt (Get-Date).AddSeconds(-5) }
      foreach ($f in $files) {
        try { $s = [IO.File]::Open($f.FullName, 'Open', 'Read', 'None'); $s.Close() } catch { continue } # файл ще копіюється
        $body = @{ text = (Read-Text $f.FullName); to = $f.LastWriteTime.ToString('yyyy-MM-dd') } | ConvertTo-Json -Compress
        try {
          # відповідь читаємо як UTF-8 самі: PowerShell 5 інакше псує українські літери (назву магазину)
          $w = Invoke-WebRequest -UseBasicParsing -Uri "$Site/api/epc-ads-drop" -Method Post -Headers @{ Authorization = "Bearer $key" } `
            -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($body)) -TimeoutSec 60
          $r = [Text.Encoding]::UTF8.GetString($w.RawContentStream.ToArray()) | ConvertFrom-Json
          if ($r.pending) { continue } # портал просить повторити — наступного разу
          Move-To $f $done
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
            Move-To $f $bad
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
