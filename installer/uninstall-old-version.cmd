@echo off
setlocal
title Uninstall Barron's Gemini Auto Browser (old name)
set "GB_SELF=%~f0"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$s=[IO.File]::ReadAllText($env:GB_SELF); $i=$s.IndexOf('#PS-START'+'##'); try { iex $s.Substring($i) } catch { Write-Host ('Uninstall failed: ' + $_) -ForegroundColor Red }"
echo.
pause
exit /b
#PS-START##
# Removes the old "Barron's Gemini Auto Browser" (and the even older "Gemini Brave Bridge"), so the renamed
# plugin can be installed clean. Deletes the old helper, shortcuts, Antigravity registration and data
# (memory, skills, settings, logs). Chat history lives in the browser and goes when you remove the extension.
$ErrorActionPreference = 'Continue'
function Say($t, $c = 'Gray') { Write-Host $t -ForegroundColor $c }
$names   = @("Barron's Gemini Auto Browser", 'Gemini Brave Bridge')
$folders = @('BarronsGeminiAutoBrowser', 'GeminiBraveBridge')
Say 'This removes the old Barron''s Gemini Auto Browser / Gemini Brave Bridge from this computer:' 'White'
Say '  helper, shortcuts, Antigravity connection, and its memory, skills and settings.'
if ((Read-Host 'Continue? [Y/n]').Trim().ToLower() -eq 'n') { return }

Say "`n==> Stopping the old helper" 'Cyan'
Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $cl = $_.CommandLine; $folders | Where-Object { $cl -like "*$_*" } } |
    ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force; Say "  stopped process $($_.ProcessId)" } catch {} }
Start-Sleep -Milliseconds 500

Say "`n==> Removing it from Antigravity" 'Cyan'
$agy = Join-Path $env:LOCALAPPDATA 'agy\bin\agy.exe'
if (-not (Test-Path $agy)) { $c = Get-Command agy -ErrorAction SilentlyContinue; $agy = if ($c) { $c.Source } else { $null } }
if ($agy) { foreach ($n in @('auto-browser', 'brave-browser')) { try { & $agy mcp remove $n 2>$null | Out-Null } catch {} }; Say '  done' }
else { Say '  Antigravity CLI not found - skipped' }

Say "`n==> Removing shortcuts" 'Cyan'
$startup  = [Environment]::GetFolderPath('Startup')
$programs = [Environment]::GetFolderPath('Programs')
foreach ($n in $names) {
    foreach ($p in @((Join-Path $startup "$n.lnk"), (Join-Path $programs $n), (Join-Path $programs "$n.lnk"))) {
        if (Test-Path $p) { Remove-Item $p -Recurse -Force -ErrorAction SilentlyContinue; Say "  removed $p" }
    }
}

Say "`n==> Removing files" 'Cyan'
foreach ($f in $folders) {
    $p = Join-Path $env:LOCALAPPDATA $f
    if (Test-Path $p) { Remove-Item $p -Recurse -Force -ErrorAction SilentlyContinue; Say "  removed $p" }
}

Say ''
Say 'Done. Last step, in each browser you used:' 'Green'
Say '  brave://extensions (and chrome://extensions) -> click Remove on Barron''s Gemini Auto Browser.' 'Yellow'
Say 'Then run the new Setup.' 'Green'
