#PS-START##
# Setup - install, update or uninstall (no admin needed). Name and version are filled in by build.py from product.json.
$ErrorActionPreference = 'Stop'
$Version  = '{{VERSION}}'
$AppName  = '{{NAME}}'
$Folder   = '{{FOLDER}}'
$Author   = '{{AUTHOR}}'
$Dest     = Join-Path $env:LOCALAPPDATA $Folder
$McpName  = 'auto-browser'
$AgyPlugin = Join-Path $env:USERPROFILE ".gemini\config\plugins\$Folder"   # Antigravity app plugin (rule: use my browser)
$Self     = $env:GB_SELF
$Mode     = "$env:GB_ARG".Trim().ToLower()
$StartupL = Join-Path ([Environment]::GetFolderPath('Startup')) "$AppName.lnk"
$Programs = [Environment]::GetFolderPath('Programs')
$MenuDir  = Join-Path $Programs $AppName

function Say($t, $c = 'Gray') { Write-Host $t -ForegroundColor $c }
function Step($t) { Write-Host ''; Write-Host "==> $t" -ForegroundColor Cyan }
# GB_AUTO=y|n answers every question without asking and opens no browser pages (for automated test runs).
$Auto = "$env:GB_AUTO".Trim().ToLower()
function Ask($q) { if ($Auto) { Write-Host "$q [auto: $Auto]"; return $Auto -ne 'n' }; (Read-Host "$q [Y/n]").Trim().ToLower() -ne 'n' }
function RefreshPath { $env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User') }
function AddUserPath($dir) {
    $p = [Environment]::GetEnvironmentVariable('Path','User')
    if (-not $p) { $p = '' }
    if (($p -split ';') -notcontains $dir) { [Environment]::SetEnvironmentVariable('Path', ($p.TrimEnd(';') + ";$dir").TrimStart(';'), 'User') }
    RefreshPath
}
function StopHelper {
    Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -like "*$Folder*" } |
        ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force } catch {} }
    Start-Sleep -Milliseconds 500
}
function FindAgy {
    $p = Join-Path $env:LOCALAPPDATA 'agy\bin\agy.exe'
    if (Test-Path $p) { return $p }
    $c = Get-Command agy -ErrorAction SilentlyContinue
    if ($c) { return $c.Source }
    return $null
}
function FindBrave {
    foreach ($p in @("$env:ProgramFiles\BraveSoftware\Brave-Browser\Application\brave.exe",
                     "${env:ProgramFiles(x86)}\BraveSoftware\Brave-Browser\Application\brave.exe",
                     "$env:LOCALAPPDATA\BraveSoftware\Brave-Browser\Application\brave.exe")) {
        if ($p -and (Test-Path $p)) { return $p }
    }
    return $null
}
function FindChrome {
    foreach ($p in @("$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
                     "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
                     "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe")) {
        if ($p -and (Test-Path $p)) { return $p }
    }
    return $null
}
function Download($url, $out) {
    $ProgressPreference = 'SilentlyContinue'
    Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $out
}
# Node.js LTS into the install folder (no admin). Checks the SHA256 against nodejs.org's SHASUMS256.txt.
function InstallNode {
    $arch = if ("$env:PROCESSOR_ARCHITEW6432$env:PROCESSOR_ARCHITECTURE" -match 'ARM64') { 'arm64' } else { 'x64' }
    $lts = (Invoke-RestMethod -UseBasicParsing 'https://nodejs.org/dist/index.json') | Where-Object { $_.lts } | Select-Object -First 1
    $ver = $lts.version
    $name = "node-$ver-win-$arch"
    Say "Downloading Node.js $ver ($($lts.lts) LTS)..."
    $tmp = Join-Path $env:TEMP ("gbn-" + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Force -Path $tmp | Out-Null
    try {
        $zip = Join-Path $tmp "$name.zip"
        Download "https://nodejs.org/dist/$ver/$name.zip" $zip
        $sums = (Invoke-WebRequest -UseBasicParsing "https://nodejs.org/dist/$ver/SHASUMS256.txt").Content
        $line = ($sums -split "`n") | Where-Object { $_ -match "\s$([regex]::Escape("$name.zip"))\s*$" } | Select-Object -First 1
        if (-not $line) { throw "No checksum for $name.zip on nodejs.org" }
        $want = ($line.Trim() -split '\s+')[0].ToLower()
        $got = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLower()
        if ($want -ne $got) { throw 'Node.js download failed the checksum check - not installed.' }
        Expand-Archive -Path $zip -DestinationPath $tmp -Force
        $nodeDir = Join-Path $Dest 'node'
        if (Test-Path $nodeDir) { Remove-Item $nodeDir -Recurse -Force }
        New-Item -ItemType Directory -Force -Path $Dest | Out-Null
        Move-Item (Join-Path $tmp $name) $nodeDir
        return (Join-Path $nodeDir 'node.exe')
    } finally { Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue }
}
# Antigravity desktop app = the chat app (optional; the sidebar only needs the CLI). Not the Antigravity IDE.
function FindAgyApp {
    Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
                     'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
                     'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue |
        Where-Object { $_.PSObject.Properties['DisplayName'] -and $_.PSObject.Properties['Publisher'] -and
                       $_.DisplayName -match '^Antigravity\b' -and $_.DisplayName -notmatch 'IDE|CLI' -and $_.Publisher -match 'Google' } |
        Select-Object -First 1
}
# Runs hidden in its own PowerShell: finds the current Windows installer on Google's download page, checks it is
# signed by Google LLC, installs it for this user only (no admin). Writes 'ok' or the error to the status file.
$AppInstallScript = @'
param($status)
$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'
try {
    try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}
    $arm = "$env:PROCESSOR_ARCHITEW6432$env:PROCESSOR_ARCHITECTURE" -match 'ARM64'
    $file = if ($arm) { 'Antigravity-arm64.exe' } else { 'Antigravity-x64.exe' }
    $page = (Invoke-WebRequest -UseBasicParsing 'https://antigravity.google/download').Content
    $m = [regex]::Match($page, 'https://storage\.googleapis\.com/antigravity-public/antigravity-hub/[^"''\s<>]+/' + [regex]::Escape($file))
    if (-not $m.Success) { throw 'no Windows download link on antigravity.google/download' }
    $exe = Join-Path $env:TEMP ("gb-" + [guid]::NewGuid().ToString('N') + "-$file")
    Invoke-WebRequest -UseBasicParsing $m.Value -OutFile $exe
    $sig = Get-AuthenticodeSignature $exe
    if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch '^CN=Google LLC,') { Remove-Item $exe -Force; throw 'download is not signed by Google - not installed' }
    $p = Start-Process $exe -ArgumentList '/S', '/currentuser' -PassThru -Wait
    Remove-Item $exe -Force -ErrorAction SilentlyContinue
    if ($p.ExitCode -ne 0) { throw "installer exit code $($p.ExitCode)" }
    Set-Content $status 'ok'
} catch { Set-Content $status "$($_.Exception.Message)" }
'@
function PortOpen {
    try { $c = New-Object Net.Sockets.TcpClient; $c.Connect('127.0.0.1', 17890); $c.Close(); return $true } catch { return $false }
}

Clear-Host
Say "$AppName $Version" 'White'
Say '-----------------------------------------'

# ---------------- uninstall ----------------
if ($Mode -eq 'uninstall') {
    if (-not (Ask "Uninstall ${AppName}?")) { return }
    Step 'Stopping the helper'
    StopHelper
    $agy = FindAgy
    if ($agy) { Step 'Removing it from Antigravity'; try { & $agy mcp remove $McpName 2>$null | Out-Null } catch {} }
    Step 'Removing shortcuts and files'
    Remove-Item $StartupL -Force -ErrorAction SilentlyContinue
    Remove-Item $MenuDir -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Item $AgyPlugin -Recurse -Force -ErrorAction SilentlyContinue
    Get-ChildItem $Dest -Exclude 'Setup.cmd' -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
    # Setup.cmd may be the file running right now - delete the folder a few seconds after we exit
    Start-Process cmd.exe -WindowStyle Hidden -ArgumentList "/c timeout /t 3 /nobreak >nul & rmdir /s /q `"$Dest`""
    Say ''
    Say "Uninstalled. Last step: in brave://extensions (and chrome://extensions if you used Chrome) click Remove on $AppName." 'Green'
    return
}

# ---------------- install / update ----------------
$old = if (Test-Path "$Dest\version.txt") { (Get-Content "$Dest\version.txt" -Raw).Trim() } else { '' }
if ($old) { Say "Updating from version $old to $Version" } else { Say 'New install' }

if (-not (FindBrave) -and -not (FindChrome)) {
    Say ''
    Say 'You need Brave (recommended) or Google Chrome. Install one, then run this setup again:' 'Red'
    Say '  Brave:  https://brave.com/download/' 'Red'
    Say '  Chrome: https://www.google.com/chrome/' 'Red'
    Start-Process 'https://brave.com/download/'
    return
}

try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}

Step 'Checking Node.js'
RefreshPath
$nodeExe = $null
foreach ($p in @("$Dest\node\node.exe", "$env:ProgramFiles\nodejs\node.exe", "$env:LOCALAPPDATA\node\node.exe")) {
    if (Test-Path $p) { $nodeExe = $p; break }
}
if (-not $nodeExe) { $c = Get-Command node -ErrorAction SilentlyContinue; if ($c) { $nodeExe = $c.Source } }
if ($nodeExe) {
    $major = 0; try { $major = [int](((& $nodeExe --version) -replace '^v', '') -split '\.')[0] } catch {}
    if ($major -lt 18) { Say "Node $major at $nodeExe is too old - getting a private copy." 'Yellow'; $nodeExe = $null }
}
if (-not $nodeExe) {
    try { $nodeExe = InstallNode } catch {
        Say "Couldn't download Node.js: $($_.Exception.Message)" 'Red'
        Say 'Install the LTS version from nodejs.org, then run this setup again.' 'Red'
        Start-Process 'https://nodejs.org/en/download'
        return
    }
}
Say "Found Node $(& $nodeExe --version) at $nodeExe" 'Green'

Step 'Checking Antigravity CLI'
$agy = FindAgy
$agyNew = $false
if (-not $agy) {
    if (Ask 'Antigravity CLI (agy) is not installed. Install it now?') {
        # Put agy's folder on PATH first, so Google's script doesn't warn that it's missing.
        AddUserPath (Join-Path $env:LOCALAPPDATA 'agy\bin')
        # Own scope: Google's script turns on strict mode, which must not leak into this setup.
        try { & ([scriptblock]::Create((Invoke-RestMethod -UseBasicParsing https://antigravity.google/cli/install.ps1))) }
        catch { Say "Antigravity install failed: $($_.Exception.Message)" 'Red' }
        RefreshPath
        $agy = FindAgy
        $agyNew = [bool]$agy
    }
    if (-not $agy) { Say 'Antigravity CLI is required. Install it and run this setup again.' 'Red'; return }
}
AddUserPath (Split-Path $agy)
Say "Found $agy" 'Green'

# First sign-in: agy needs a Google sign-in before the sidebar can use it.
$signedIn = $false
if (-not $agyNew) {
    try {
        $pr = Start-Process $agy -ArgumentList 'usage' -NoNewWindow -PassThru -RedirectStandardOutput "$env:TEMP\gb-agy-usage.txt" -RedirectStandardError "$env:TEMP\gb-agy-usage-err.txt"
        $null = $pr.Handle  # without this, PowerShell loses the exit code
        if ($pr.WaitForExit(20000)) { $signedIn = ($pr.ExitCode -eq 0) } else { try { $pr.Kill() } catch {} }
    } catch {}
    Remove-Item "$env:TEMP\gb-agy-usage*.txt" -Force -ErrorAction SilentlyContinue
}
if ($signedIn) { Say 'Antigravity is signed in' 'Green' }
elseif ($agyNew -or (Ask 'Antigravity may not be signed in yet. Open a window to sign in now?')) {
    Say 'Opening Antigravity in a new window. In that window:' 'Yellow'
    Say '  1. Follow the prompts to sign in with Google (a browser page opens).' 'Yellow'
    Say '  2. Work plan? Choose the Business account option and sign in with your work Google account.' 'Yellow'
    Say '  3. When it says you are signed in, close that window (or type /exit).' 'Yellow'
    Start-Process $agy -WorkingDirectory $env:USERPROFILE
    if (-not $Auto) { Read-Host 'Press Enter here once you have signed in' | Out-Null }
}

Step 'Checking the Antigravity app (optional)'
# Downloads in the background (about 190 MB) while setup carries on; checked at the end.
$app = FindAgyApp
$appProc = $null; $appWanted = $false
$appStatus = Join-Path $env:TEMP 'gb-agy-app-status.txt'
if ($app) { Say "Found $($app.DisplayName)" 'Green' }
elseif (Ask 'Also install the Antigravity app, to chat with Gemini on your desktop? (optional - the sidebar works without it)') {
    $appWanted = $true
    Remove-Item $appStatus -Force -ErrorAction SilentlyContinue
    try {
        $enc = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes("& { $AppInstallScript } '$appStatus'"))
        $appProc = Start-Process powershell.exe -WindowStyle Hidden -PassThru -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', $enc
        Say 'Installing it in the background - setup carries on meanwhile.' 'Green'
    } catch { $appProc = $null }
}

Step 'Stopping the old helper (if running)'
StopHelper

Step "Copying files to $Dest"
$raw = [IO.File]::ReadAllText($Self)
$marker = '#PAY' + 'LOAD#'
$at = $raw.LastIndexOf($marker)
if ($at -lt 0) { throw 'Setup file is damaged (no payload). Download it again.' }
$b64 = ($raw.Substring($at + $marker.Length) -replace '[^A-Za-z0-9+/=]', '')
$tmp = Join-Path $env:TEMP ("gbb-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $tmp | Out-Null
$zip = Join-Path $tmp 'payload.zip'
[IO.File]::WriteAllBytes($zip, [Convert]::FromBase64String($b64))
Expand-Archive -Path $zip -DestinationPath $tmp -Force
New-Item -ItemType Directory -Force -Path $Dest | Out-Null
foreach ($d in 'extension','server') {
    if (Test-Path "$Dest\$d") { Remove-Item "$Dest\$d" -Recurse -Force }
    Copy-Item -Recurse -Force "$tmp\app\$d" "$Dest\$d"
}
# Instructions page for the last step (opened in the browser at the end)
Add-Type -AssemblyName System.Web
$enc = { param($t) [System.Web.HttpUtility]::HtmlEncode($t) }
$help = [IO.File]::ReadAllText("$tmp\app\setup-help.html").Replace('[[NAME]]', (& $enc $AppName)).Replace('[[VERSION]]', (& $enc $Version)).Replace('[[PATH]]', (& $enc "$Dest\extension")).Replace('[[AUTHOR]]', (& $enc $Author))
[IO.File]::WriteAllText("$Dest\setup-help.html", $help, (New-Object Text.UTF8Encoding $false))
# Antigravity app plugin: tells Gemini in the app to use this browser for website tasks
try {
    if (Test-Path $AgyPlugin) { Remove-Item $AgyPlugin -Recurse -Force }
    New-Item -ItemType Directory -Force -Path (Split-Path $AgyPlugin) | Out-Null   # first plugin on this computer
    Copy-Item -Recurse -Force "$tmp\app\agy-plugin" $AgyPlugin
    $js = { param($t) $t.Replace('\', '\\').Replace('"', '\"') }
    $pj = Join-Path $AgyPlugin 'plugin.json'
    $kebab = ($AppName.ToLower() -replace "'", '' -replace '[^a-z0-9]+', '-').Trim('-')
    $txt = [IO.File]::ReadAllText($pj).Replace('[[PLUGIN]]', $kebab).Replace('[[NAME]]', (& $js $AppName)).Replace('[[VERSION]]', $Version).Replace('[[AUTHOR]]', (& $js $Author))
    [IO.File]::WriteAllText($pj, $txt, (New-Object Text.UTF8Encoding $false))
} catch { Say "Couldn't add the Antigravity app plugin: $($_.Exception.Message)" 'Yellow' }
if ((Resolve-Path $Self).Path -ne (Join-Path $Dest 'Setup.cmd')) { Copy-Item -Force $Self "$Dest\Setup.cmd" }
Set-Content -Path "$Dest\version.txt" -Value $Version -Encoding ASCII
Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
Say 'Files copied' 'Green'

Step 'Creating shortcuts (start at sign-in + Start menu)'
$hostJs = "$Dest\server\host.js"
$vbs = "$Dest\start-host.vbs"
@"
Set sh = CreateObject("WScript.Shell")
sh.Run """$nodeExe"" ""$hostJs""", 0, False
"@ | Set-Content -Path $vbs -Encoding ASCII
$ws = New-Object -ComObject WScript.Shell
function MakeLink($path, $target, $arguments, $desc) {
    $l = $ws.CreateShortcut($path); $l.TargetPath = $target; $l.Arguments = $arguments; $l.Description = $desc; $l.Save()
}
New-Item -ItemType Directory -Force -Path $MenuDir | Out-Null
$wscript = "$env:WINDIR\System32\wscript.exe"
MakeLink $StartupL $wscript "`"$vbs`"" "Starts the $AppName helper"
MakeLink "$MenuDir\Start $AppName.lnk" $wscript "`"$vbs`"" "Starts the $AppName helper"
MakeLink "$MenuDir\Update or repair $AppName.lnk" "$Dest\Setup.cmd" '' "Reinstall $AppName"
MakeLink "$MenuDir\Uninstall $AppName.lnk" "$Dest\Setup.cmd" 'uninstall' "Uninstall $AppName"
Say 'Shortcuts created' 'Green'

Step 'Connecting Antigravity to the helper'
& $agy mcp add $McpName '--' $nodeExe "$Dest\server\server.js"
if ($LASTEXITCODE -ne 0) { Say 'Could not register with Antigravity automatically. In agy, use /mcp to add it.' 'Yellow' }

Step 'Starting the helper'
Start-Process $wscript -ArgumentList "`"$vbs`""
$ok = $false
for ($i = 0; $i -lt 20 -and -not $ok; $i++) { Start-Sleep -Milliseconds 500; $ok = PortOpen }
if ($ok) { Say 'Helper is running' 'Green' } else { Say "Helper didn't start - check $Dest\host.log" 'Red' }

# ---------------- browser extension (Brave and/or Chrome) ----------------
Step 'Browser extension'
$extPath = "$Dest\extension"
$clip = $false   # only a new install needs it, and another program may be using the clipboard at that moment
if (-not $old) { try { Set-Clipboard -Value $extPath -ErrorAction Stop; $clip = $true } catch {} }
$brave = FindBrave
$chrome = FindChrome
$found = @(); if ($brave) { $found += 'Brave' }; if ($chrome) { $found += 'Chrome' }
Say ("Found: " + ($(if ($found) { $found -join ' and ' } else { 'no Brave or Chrome' })))
# Browsers won't open brave:// or chrome:// pages from the command line (security rule),
# so open a local page with the steps and copy buttons instead.
$helpUrl = ([Uri]"$Dest\setup-help.html").AbsoluteUri + '?mode=' + $(if ($old) { 'update' } else { 'new' })
function OpenHelp($exe, $b) { if ($Auto) { Say "  (auto: would open $helpUrl&b=$b)" 'DarkGray'; return }; try { Start-Process $exe "`"$helpUrl&b=$b`"" } catch { Say "Couldn't open $b - open $Dest\setup-help.html yourself." 'Yellow' } }
if ($old) {
    # The extension reloads itself when it sees the new helper; host.log says when each browser is back.
    Say 'Waiting for the extension to update itself in your open browsers...'
    $want = @(); if ($brave) { $want += 'brave' }; if ($chrome) { $want += 'chrome' }
    $done = @{}
    for ($i = 0; $i -lt 30 -and $done.Count -lt $want.Count; $i++) {
        Start-Sleep 1
        $logText = ((Get-Content "$Dest\host.log" -Tail 200 -ErrorAction SilentlyContinue | Out-String) -split 'host v\S+ listening')[-1]   # since this start
        foreach ($b in $want) { if (-not $done[$b] -and $logText -match "browser connected: $b \(extension $([regex]::Escape($Version))\)") { $done[$b] = $true } }
    }
    $missing = @()
    foreach ($b in $want) {
        $n = (Get-Culture).TextInfo.ToTitleCase($b)
        if ($done[$b]) { Say "  ${n}: updated to $Version" 'Green' } else { $missing += $b }
    }
    if ($missing) {
        Say "  Not seen yet: $((($missing | ForEach-Object { (Get-Culture).TextInfo.ToTitleCase($_) }) -join ', ')). If that browser is open, reload the extension (steps opened); if it's closed, it updates itself next time it starts." 'Yellow'
        foreach ($b in $missing) {
            $exe = if ($b -eq 'brave') { $brave } else { $chrome }
            $running = Get-Process -Name $b -ErrorAction SilentlyContinue
            if ($running) { OpenHelp $exe $b }
        }
    }
    Say 'Open sidebars close when the extension updates - click the icon to open them again.' 'DarkGray'
} else {
    Say 'Last step: add the extension in your browser. The steps (with copy buttons) are open in your browser.' 'Yellow'
    Say "  The extension folder$(if ($clip) { ' is also on your clipboard' }): $extPath" 'DarkGray'
    if ($brave) { OpenHelp $brave 'brave' }
    if ($chrome) {
        if (-not $brave -or (Ask 'Also open the steps in Chrome?')) { OpenHelp $chrome 'chrome' }
    }
}
if ($appWanted) {
    Step 'Antigravity app'
    if ($appProc) {
        Write-Host 'Still installing in the background (you can follow the browser steps meanwhile)' -NoNewline
        $t = 0
        while (-not $appProc.HasExited -and $t -lt 1200) { Start-Sleep 5; $t += 5; if ($t % 15 -eq 0) { Write-Host '.' -NoNewline } }
        Write-Host ''
    }
    $app = FindAgyApp
    if ($app) {
        Say "Installed $($app.DisplayName)" 'Green'
        # Open the app so the user can sign in and try it (setup-help.html has the steps)
        $exe = ("$($app.DisplayIcon)" -replace ',\d+$', '').Trim('"')
        if (-not $env:GB_AUTO -and $exe -and (Test-Path $exe) -and -not (Get-Process -Name 'Antigravity' -ErrorAction SilentlyContinue)) {
            Say 'Opening the Antigravity app...'
            Start-Process $exe
        }
    }
    elseif ($appProc -and -not $appProc.HasExited) { Say 'Still installing after 20 minutes - it will finish on its own. Check the Start menu later.' 'Yellow' }
    else {
        $why = (Get-Content $appStatus -Raw -ErrorAction SilentlyContinue); if ($why) { Say "  ($($why.Trim()))" 'DarkGray' }
        Say "Couldn't install the Antigravity app automatically. Opening its download page - install it from there (no admin needed)." 'Yellow'
        Start-Process 'https://antigravity.google/download'
    }
}
Say ''
Say 'Done.' 'Green'
