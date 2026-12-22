@echo off
setlocal
title Autotest {{NAME}}
set "GB_SELF=%~f0"
set "GB_FOLDER={{FOLDER}}"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$s=[IO.File]::ReadAllText($env:GB_SELF); $i=$s.IndexOf('#PS-START'+'##'); $j=$s.LastIndexOf('//JS-START'+'##'); try { iex $s.Substring($i,$j-$i) } catch { Write-Host ('Autotest failed: ' + $_) -ForegroundColor Red }"
echo.
pause
exit /b
#PS-START##
# Finds Node.js the way Setup does, then runs the checks below (installer/autotest.js). Changes nothing on the computer
# except a report on the desktop.
$ErrorActionPreference = 'Stop'
$dest = Join-Path $env:LOCALAPPDATA $env:GB_FOLDER
$node = $null
foreach ($p in @("$dest\node\node.exe", "$env:ProgramFiles\nodejs\node.exe", "$env:LOCALAPPDATA\node\node.exe")) { if (Test-Path $p) { $node = $p; break } }
if (-not $node) { $c = Get-Command node -ErrorAction SilentlyContinue; if ($c) { $node = $c.Source } }
if (-not (Test-Path "$dest\server\server.js") -or -not $node) { Write-Host 'The plugin is not installed on this computer. Run its Setup first, then this autotest again.' -ForegroundColor Yellow; return }
$env:GB_DESKTOP = [Environment]::GetFolderPath('Desktop')
$js = Join-Path $env:TEMP ('abp-autotest-' + [guid]::NewGuid().ToString('N') + '.js')
try { [IO.File]::WriteAllText($js, $s.Substring($j), (New-Object Text.UTF8Encoding $false)); & $node $js } finally { Remove-Item $js -Force -ErrorAction SilentlyContinue }
