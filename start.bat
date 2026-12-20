@echo off
rem Starts Skills Hub (if it isn't running yet) and opens it in your browser. Windows.
rem
rem   start.bat               start in a minimized window and open the page
rem   start.bat --foreground  run in this window (Ctrl-C to stop)
rem
rem Close the minimized "Skills Hub" window to stop it.
setlocal EnableExtensions EnableDelayedExpansion
cd /d "%~dp0"

if "%SKILLS_HUB_PORT%"=="" set "SKILLS_HUB_PORT=4177"
set "URL=http://localhost:%SKILLS_HUB_PORT%"
set "PATH=%USERPROFILE%\.local\bin;%PATH%"

call :running
if !errorlevel!==0 (
  echo Skills Hub is already running at %URL%
  start "" "%URL%"
  exit /b 0
)

where node >nul 2>&1
if errorlevel 1 (
  echo Skills Hub needs Node.js 18 or newer. Install it from https://nodejs.org, then run this again.
  exit /b 1
)
for /f %%v in ('node -p "process.versions.node.split('.')[0]"') do set "NODE_MAJOR=%%v"
if !NODE_MAJOR! LSS 18 (
  echo Skills Hub needs Node.js 18 or newer.
  exit /b 1
)
where claude >nul 2>&1
if errorlevel 1 echo Warning: the claude command wasn't found, so installs won't work. Install Claude Code first.

if not exist data mkdir data

rem Optional: the Anthropic SDKs that power "Write it with AI". Everything else works without them.
if not exist "node_modules\@anthropic-ai\sdk" (
  where npm >nul 2>&1
  if not errorlevel 1 (
    echo Installing the optional AI packages ^(one time^)...
    call npm install --no-audit --no-fund --silent || echo Couldn't install them; Skills Hub will run without AI.
  )
)

if /i "%~1"=="--foreground" (
  echo Skills Hub is starting at %URL% ^(Ctrl-C to stop^)
  node server.mjs --port %SKILLS_HUB_PORT%
  exit /b !errorlevel!
)

start "Skills Hub" /min cmd /c "node server.mjs --port %SKILLS_HUB_PORT% >> data\server.log 2>&1"

for /l %%i in (1,1,30) do (
  call :running
  if !errorlevel!==0 goto :ready
  timeout /t 1 /nobreak >nul
)
echo Skills Hub didn't start. See data\server.log
exit /b 1

:ready
echo Skills Hub is running at %URL%
echo Logs: %~dp0data\server.log
echo Close the minimized "Skills Hub" window to stop it.
start "" "%URL%"
exit /b 0

:running
powershell -NoProfile -Command "try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 '%URL%/api/status' | Out-Null; exit 0 } catch { exit 1 }" >nul 2>&1
exit /b %errorlevel%
