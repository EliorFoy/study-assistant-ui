@echo off
setlocal EnableExtensions

chcp 65001 >nul
cd /d "%~dp0"

set "APP_URL=http://127.0.0.1:8096"
set "NO_BROWSER=0"
if /I "%~1"=="--no-browser" set "NO_BROWSER=1"

title Study Assistant UI

echo.
echo ========================================
echo   Study Assistant UI - One-click Start
echo ========================================
echo.

if not exist "package.json" (
  echo [ERROR] package.json was not found.
  goto :failed
)

where node.exe >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js was not found in PATH.
  echo Install Node.js 20 or newer, then run this script again.
  goto :failed
)

where npm.cmd >nul 2>nul
if errorlevel 1 (
  echo [ERROR] npm was not found in PATH.
  goto :failed
)

if not exist "node_modules\next\dist\bin\next" (
  echo [INFO] Dependencies are missing. Running npm install...
  call npm.cmd install
  if errorlevel 1 goto :failed
  echo.
)

powershell.exe -NoLogo -NoProfile -Command ^
  "try { $r = Invoke-WebRequest -UseBasicParsing -Uri '%APP_URL%' -TimeoutSec 2; if ($r.StatusCode -eq 200) { exit 0 } } catch {}; exit 1"

if not errorlevel 1 (
  echo [INFO] The app is already running at %APP_URL%
  if "%NO_BROWSER%"=="0" start "" "%APP_URL%"
  exit /b 0
)

if "%NO_BROWSER%"=="0" (
  start "Study Assistant Browser Waiter" /min powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -Command ^
    "$url = '%APP_URL%'; for ($i = 0; $i -lt 120; $i++) { try { $r = Invoke-WebRequest -UseBasicParsing -Uri $url -TimeoutSec 1; if ($r.StatusCode -eq 200) { Start-Process $url; exit 0 } } catch {}; Start-Sleep -Milliseconds 500 }; exit 1"
)

echo [INFO] Starting the app at %APP_URL%
echo [INFO] Press Ctrl+C to stop it.
echo.

call npm.cmd run dev:8096
if errorlevel 1 goto :failed

exit /b 0

:failed
echo.
echo [ERROR] Startup failed. Review the message above.
pause
exit /b 1
