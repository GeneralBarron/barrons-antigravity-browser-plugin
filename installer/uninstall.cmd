@echo off
setlocal
title Uninstall {{NAME}}
set "GB_SELF=%~f0"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$s=[IO.File]::ReadAllText($env:GB_SELF); $i=$s.IndexOf('#PS-START'+'##'); try { iex $s.Substring($i) } catch { Write-Host ('Uninstall failed: ' + $_) -ForegroundColor Red }"
echo.
pause
exit /b
#PS-START##
# Standalone uninstaller (built by installer/build.py; name and folder come from product.json).
# Removes the helper, shortcuts, files, browser-extension files, and what Setup added to Antigravity
# (the auto-browser MCP server and the app plugin). Also cleans up the older names of this product.
# Optional, default NO: the Antigravity CLI itself, and its sign-in/settings.
$ErrorActionPreference = 'Continue'
$AppName = '{{NAME}}'
$Folder  = '{{FOLDER}}'
$names   = @($AppName, "Barron's Gemini Auto Browser", 'Gemini Brave Bridge')        # current + older names
$folders = @($Folder, 'BarronsGeminiAutoBrowser', 'GeminiBraveBridge')
function Say($t, $c = 'Gray') { Write-Host $t -ForegroundColor $c }
function Step($t) { Write-Host ''; Write-Host "==> $t" -ForegroundColor Cyan }
function AskYes($q) { (Read-Host "$q [Y/n]").Trim().ToLower() -ne 'n' }
function AskNo($q)  { (Read-Host "$q [y/N]").Trim().ToLower() -in @('y', 'yes') }
function FindAgy {
    $p = Join-Path $env:LOCALAPPDATA 'agy\bin\agy.exe'
    if (Test-Path $p) { return $p }
    $c = Get-Command agy -ErrorAction SilentlyContinue
    if ($c) { return $c.Source }
    return $null
}
function FindBrowser($rel) {
    foreach ($b in @($env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:LOCALAPPDATA)) {
        if ($b -and (Test-Path (Join-Path $b $rel))) { return (Join-Path $b $rel) }
    }
    return $null
}

Clear-Host
Say "Uninstall $AppName" 'White'
Say '-----------------------------------------'
Say 'This removes the helper, its shortcuts and files (memory, skills, settings, logs),'
Say 'the browser extension files, and its connection to Antigravity.'
if (-not (AskYes 'Continue?')) { return }
$removeAgy   = AskNo 'Also uninstall the Antigravity CLI (agy) itself?'
$removeAgyData = $false
if ($removeAgy) { $removeAgyData = AskNo '...and delete its sign-in, settings and chat history (%USERPROFILE%\.gemini\antigravity-cli)?' }
$removeSaved = AskNo "Also delete the memory, skills, company workflows and company sites it saved in Antigravity (shared with the Antigravity app)?"
$removeChats = $false
if (-not $removeAgyData) { $removeChats = AskNo "Delete the Antigravity chat records and screenshots from $AppName's sidebar chats?" }

Step 'Stopping the helper'
Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $cl = "$($_.CommandLine)"; @($folders | Where-Object { $cl -like "*$_*" }).Count -gt 0 } |
    ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force; Say "  stopped process $($_.ProcessId)" } catch {} }
Start-Sleep -Milliseconds 500

Step 'Removing it from Antigravity'
$agy = FindAgy
if ($agy) {
    foreach ($n in @('auto-browser', 'brave-browser')) { try { & $agy mcp remove $n 2>$null | Out-Null } catch {} }
    Say '  removed the auto-browser connection'
} else { Say '  Antigravity CLI not found - skipped' }
$plugins = Join-Path $env:USERPROFILE '.gemini\config\plugins'
foreach ($f in $folders) {
    $p = Join-Path $plugins $f
    if (Test-Path $p) { Remove-Item $p -Recurse -Force -ErrorAction SilentlyContinue; Say "  removed the Antigravity app plugin ($p)" }
}

# Sidebar chats' Antigravity conversations (ids are listed in the helper's config.json) - read before the files go
$convIds = @()
foreach ($f in $folders) {
    $cfg = Join-Path (Join-Path $env:LOCALAPPDATA $f) 'config.json'
    if (Test-Path $cfg) { try { $c = Get-Content $cfg -Raw | ConvertFrom-Json; if ($c.conversations) { $convIds += $c.conversations.PSObject.Properties.Name } } catch {} }
}
if ($removeChats) {
    Step 'Deleting the sidebar chats from Antigravity'
    $base = Join-Path $env:USERPROFILE '.gemini\antigravity-cli'
    $n = 0
    foreach ($id in ($convIds | Where-Object { $_ -match '^[\w-]+$' } | Select-Object -Unique)) {
        foreach ($p in @((Join-Path $base "brain\$id"), (Join-Path $base "conversations\$id"), (Join-Path $base "conversations\$id.pb"),
                         (Join-Path $base "conversations\$id.db"), (Join-Path $base "conversations\$id.db-wal"), (Join-Path $base "conversations\$id.db-shm"))) {
            if (Test-Path $p) { Remove-Item $p -Recurse -Force -ErrorAction SilentlyContinue; $n++ }
        }
    }
    Say "  removed $n item(s); other Antigravity chats were not touched"
}

if ($removeSaved) {
    Step 'Deleting saved memory, skills and company workflows'
    $cfgDir = Join-Path $env:USERPROFILE '.gemini\config'
    $n = 0
    foreach ($p in @(Get-ChildItem (Join-Path $cfgDir 'rules') -Filter 'abp-*.md' -ErrorAction SilentlyContinue) + @(Get-ChildItem (Join-Path $cfgDir 'skills') -Directory -Filter 'abp-*' -ErrorAction SilentlyContinue)) {
        if ($p) { Remove-Item $p.FullName -Recurse -Force -ErrorAction SilentlyContinue; $n++ }
    }
    Say "  removed $n item(s); your other Antigravity rules and skills were not touched"
} else { Say "`nKept the memory, skills and company workflows in Antigravity (%USERPROFILE%\.gemini\config, names starting with abp-)." }

Step 'Removing shortcuts'
$startup  = [Environment]::GetFolderPath('Startup')
$programs = [Environment]::GetFolderPath('Programs')
foreach ($n in $names) {
    foreach ($p in @((Join-Path $startup "$n.lnk"), (Join-Path $programs $n), (Join-Path $programs "$n.lnk"))) {
        if (Test-Path $p) { Remove-Item $p -Recurse -Force -ErrorAction SilentlyContinue; Say "  removed $p" }
    }
}

Step 'Removing files'
$here = Split-Path -Parent $env:GB_SELF
foreach ($f in $folders) {
    $p = Join-Path $env:LOCALAPPDATA $f
    if (-not (Test-Path $p)) { continue }
    if ($here -like "$p*") {
        # this uninstaller is inside the folder - delete it a few seconds after we exit
        Get-ChildItem $p -ErrorAction SilentlyContinue | Where-Object { $_.FullName -ne $env:GB_SELF } | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
        Start-Process cmd.exe -WindowStyle Hidden -ArgumentList "/c timeout /t 3 /nobreak >nul & rmdir /s /q `"$p`""
    } else { Remove-Item $p -Recurse -Force -ErrorAction SilentlyContinue }
    if (Test-Path "$p\extension") { Say "  couldn't remove everything in $p - close the browsers and run this again" 'Yellow' } else { Say "  removed $p" }
}

if ($removeAgy) {
    Step 'Uninstalling the Antigravity CLI'
    Get-Process agy -ErrorAction SilentlyContinue | ForEach-Object { try { Stop-Process -Id $_.Id -Force } catch {} }
    Start-Sleep -Milliseconds 500
    $viaWinget = $false
    if (Get-Command winget -ErrorAction SilentlyContinue) {
        $list = (& winget list --id Google.AntigravityCLI -e --accept-source-agreements 2>$null) -join "`n"
        if ($list -match 'Google\.AntigravityCLI') { & winget uninstall --id Google.AntigravityCLI -e --silent; $viaWinget = $true }
    }
    $agyDir = Join-Path $env:LOCALAPPDATA 'agy'
    if (Test-Path $agyDir) { Remove-Item $agyDir -Recurse -Force -ErrorAction SilentlyContinue }
    $bin = Join-Path $agyDir 'bin'
    $p = [Environment]::GetEnvironmentVariable('Path', 'User')
    if ($p) { [Environment]::SetEnvironmentVariable('Path', (($p -split ';') | Where-Object { $_ -and $_.TrimEnd('\') -ne $bin }) -join ';', 'User') }
    if (FindAgy) { Say "  agy is still at $(FindAgy) (installed another way) - remove it from Settings > Apps" 'Yellow' }
    else { Say ('  removed' + $(if ($viaWinget) { ' (winget)' } else { '' })) }
    if ($removeAgyData) {
        $d = Join-Path $env:USERPROFILE '.gemini\antigravity-cli'
        if (Test-Path $d) { Remove-Item $d -Recurse -Force -ErrorAction SilentlyContinue; Say "  removed $d" }
        Say '  (the rest of %USERPROFILE%\.gemini is shared with the Antigravity app and was left alone)' 'DarkGray'
    }
} else { Say "`nThe Antigravity CLI was left installed." }

Say ''
Say 'Last step - browsers do not let a script remove an extension.' 'Green'
Say "In each browser, on the extensions page that opens, click Remove on $AppName" 'Yellow'
Say '(and on any older Barron''s Gemini Auto Browser / Gemini Brave Bridge entry).' 'Yellow'
Say 'Removing it there also deletes its chat history and settings in that browser.' 'DarkGray'
$brave  = FindBrowser 'BraveSoftware\Brave-Browser\Application\brave.exe'
$chrome = FindBrowser 'Google\Chrome\Application\chrome.exe'
if ($brave)  { try { Start-Process $brave  'brave://extensions'  } catch {} }
if ($chrome) { try { Start-Process $chrome 'chrome://extensions' } catch {} }
if (-not ($brave -or $chrome)) { Say 'Open brave://extensions or chrome://extensions yourself.' }
Say ''
Say 'Done.' 'Green'
