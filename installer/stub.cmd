@echo off
setlocal
title {{NAME}} Setup
set "GB_SELF=%~f0"
set "GB_ARG=%~1"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$s=[IO.File]::ReadAllText($env:GB_SELF); $i=$s.IndexOf('#PS-START'+'##'); $j=$s.LastIndexOf('#PAY'+'LOAD#'); try { iex $s.Substring($i,$j-$i) } catch { Write-Host ('Setup failed: ' + $_) -ForegroundColor Red }"
echo.
pause
exit /b
