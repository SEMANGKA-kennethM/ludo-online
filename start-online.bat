@echo off
cd /d "%~dp0"
where cloudflared >nul 2>nul
if errorlevel 1 (
  echo cloudflared is not installed. Install it once with:
  echo     winget install --id Cloudflare.cloudflared
  echo then close this window and run start-online.bat again.
  pause
  exit /b 1
)
start "Ludo server" cmd /k node server.js
timeout /t 2 >nul
echo.
echo  Look below for a line like  https://something.trycloudflare.com
echo  Open that link on your iPhone and send it to your friend.
echo.
cloudflared tunnel --url http://localhost:3000
pause
