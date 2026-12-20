# Ековент: встановлення «папки на ПК» для статистики реклами Епіцентру.
# Створює папку, зберігає ключ epa_… (зашифровано Windows, лише для цього користувача) і ставить завдання, що запускає
# watch.ps1 у фоні (без вікна) при кожному вході в Windows і кожні 5 хв, якщо вона зупинилася. Запуск ще раз — оновлює програму й ключ.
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
# conhost --headless — зовсім без вікна: у Windows 11 «-WindowStyle Hidden» лишає вікно термінала, і, закривши його, програму зупиняли
$con = Join-Path $env:SystemRoot 'System32\conhost.exe'
# команда — закодована (EncodedCommand): conhost прибирає лапки, і шлях з пробілом розпався б
$q = { param($v) "'" + $v.Replace("'", "''") + "'" }
$enc = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes(('& {0} -Folder {1} -Site {2}' -f (& $q $watch), (& $q $Folder), (& $q $Site))))
$action = New-ScheduledTaskAction -Execute $con -Argument ('--headless {0} -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -EncodedCommand {1}' -f $ps, $enc)
$trigger = @(
  (New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"),
  # раз на 5 хв: працює — нічого не відбувається (IgnoreNew), зупинилася — запуститься знову
  (New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 5))
)
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 5)
Register-ScheduledTask -TaskName $task -Action $action -Trigger $trigger -Settings $settings -Description 'Надсилає файли статистики Epicentr Ads з папки на портал Ековент' -Force | Out-Null
Stop-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
# стара версія могла лишитися працювати (зупинка завдання саму програму не закриває) — закриваємо лише її, за командою запуску
Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -and ($_.CommandLine.Contains($enc) -or $_.CommandLine.Contains(('-File "{0}"' -f $watch))) } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep -Seconds 2
Start-ScheduledTask -TaskName $task

Write-Host ''
Write-Host "Готово. Кладіть файли статистики Epicentr Ads (.csv) у папку свого магазину всередині:" -ForegroundColor Green
Write-Host "  $Folder"
Write-Host 'Підпапки магазинів (напр. «Ековент», «Амстердам») програма створить сама за кілька секунд.'
Write-Host 'Файл з''явиться на порталі в магазині цієї підпапки за ~20 секунд (Маркетплейси → Реклама Епіцентру), а сам переїде в «Завантажено».'
Write-Host "Журнал роботи — $(Join-Path $Folder 'журнал.txt'). Вимкнути: Unregister-ScheduledTask -TaskName '$task' і перезавантажити ПК"
Start-Process explorer.exe $Folder
