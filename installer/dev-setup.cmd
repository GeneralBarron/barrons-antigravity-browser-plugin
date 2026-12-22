@echo off
rem Developer machine setup (Andrew's PC) - NOT part of the user installer.
rem Installs Git, GitHub CLI, Node.js LTS, Python 3 (winget) and Claude Code, skipping what is already there.
setlocal
where winget >nul 2>nul || (echo winget is missing - install "App Installer" from the Microsoft Store. & pause & exit /b 1)
for %%P in (Git.Git GitHub.cli OpenJS.NodeJS.LTS Python.Python.3.13) do (
  echo.
  echo ==^> %%P
  winget list --id %%P -e >nul 2>nul && (echo already installed) || winget install --id %%P -e --accept-source-agreements --accept-package-agreements
)
echo.
echo ==^> Claude Code
where claude >nul 2>nul && (echo already installed) || powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://claude.ai/install.ps1 | iex"
echo.
echo Done. Open a new terminal, then: gh auth login
pause
