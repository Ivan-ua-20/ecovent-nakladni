# Ековент: встановлення «папки на ПК» для статистики реклами Епіцентру.
# Створює папку, зберігає ключ epa_… (зашифровано Windows, лише для цього користувача) і ставить завдання, що запускає
# watch.ps1 у фоні при кожному вході в Windows. Запуск ще раз — оновлює програму й ключ.
param(
  [string]$Folder = 'C:\Ековент\Реклама Епіцентру',
  [string]$Site = 'https://ecovent-nakladni.pages.dev'
)
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$task = 'Ековент — реклама Епіцентру'
$app = Join-Path $Folder '.app'
foreach ($d in @($Folder, $app, (Join-Path $Folder 'Завантажено'), (Join-Path $Folder 'Помилки'))) {
  if (-not (Test-Path $d)) { New-Item -ItemType Directory -Path $d | Out-Null }
}
$ai = Get-Item $app -Force; $ai.Attributes = $ai.Attributes -bor [IO.FileAttributes]::Hidden

# програма: з порталу (або поруч із цим файлом, якщо він уже на диску)
$watch = Join-Path $app 'watch.ps1'
$here = if ($PSScriptRoot) { Join-Path $PSScriptRoot 'watch.ps1' } else { '' }
if ($here -and (Test-Path $here) -and ($here -ne $watch)) { Copy-Item $here $watch -Force }
elseif (-not ($here -eq $watch)) { Invoke-WebRequest -Uri "$Site/tools/epc-folder/watch.ps1" -OutFile $watch -UseBasicParsing }

# ключ: створіть на порталі (Маркетплейси → Реклама Епіцентру → «Папка на ПК») і вставте сюди
$keyFile = Join-Path $app 'key.txt'
$ask = $true
if (Test-Path $keyFile) { $ask = (Read-Host 'Ключ уже збережено. Замінити? (т/н)') -match '^[тtyY]' }
if ($ask) {
  $sec = Read-Host 'Вставте ключ з порталу (epa_…), він не показується на екрані' -AsSecureString
  $b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
  $plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b); [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b)
  if ($plain.Trim() -notmatch '^epa_[0-9a-f]{48}$') { throw 'Це не схоже на ключ папки (має починатися з epa_). Створіть ключ на порталі й запустіть ще раз.' }
  $sec | ConvertFrom-SecureString | Set-Content -Path $keyFile -Encoding ASCII
  Remove-Variable plain
}

# завдання: запуск у фоні при вході в Windows (і зараз)
$ps = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$action = New-ScheduledTaskAction -Execute $ps -Argument ('-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}" -Folder "{1}" -Site "{2}"' -f $watch, $Folder, $Site)
$trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 5)
Register-ScheduledTask -TaskName $task -Action $action -Trigger $trigger -Settings $settings -Description 'Надсилає файли статистики Epicentr Ads з папки на портал Ековент' -Force | Out-Null
Stop-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
Start-ScheduledTask -TaskName $task

Write-Host ''
Write-Host "Готово. Кладіть файли статистики Epicentr Ads (.csv) у папку:" -ForegroundColor Green
Write-Host "  $Folder"
Write-Host 'Вони з''являться на порталі за ~20 секунд (Маркетплейси → Реклама Епіцентру), а файл переїде в «Завантажено».'
Write-Host "Журнал роботи — $(Join-Path $Folder 'журнал.txt'). Вимкнути: Unregister-ScheduledTask -TaskName '$task'"
Start-Process explorer.exe $Folder
