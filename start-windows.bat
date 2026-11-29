@echo off
setlocal
cd /d "%~dp0"

if exist "%LOCALAPPDATA%\Programs\Ollama" (
  set "PATH=%LOCALAPPDATA%\Programs\Ollama;%PATH%"
)

where node >nul 2>nul
if errorlevel 1 (
  echo [Error] Node.js not found. Please install Node.js 20 LTS from https://nodejs.org
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo [1/4] Installing dependencies...
  call npm install --legacy-peer-deps
  if errorlevel 1 (
    echo [Error] npm install failed.
    pause
    exit /b 1
  )
)

echo [2/4] Running auto-setup...
node scripts\auto-setup.mjs %*

if not exist "dist\index.html" (
  echo [3/4] Building frontend...
  call npm run build
  if errorlevel 1 (
    echo [Error] Frontend build failed.
    pause
    exit /b 1
  )
)

netstat -ano | findstr ":3000 " | findstr "LISTENING" >nul 2>nul
if not errorlevel 1 (
  echo [Tailog] Server already running at http://localhost:3000, opening browser...
  start "" "http://localhost:3000"
  exit /b 0
)

echo [4/4] Starting Tailog at http://localhost:3000 ...
echo       Browser will open automatically when ready. Close this window to stop.
start "" /b powershell -NoProfile -WindowStyle Hidden -Command "for($i=0;$i -lt 50;$i++){try{$c=New-Object Net.Sockets.TcpClient;$ar=$c.BeginConnect('127.0.0.1',3000,$null,$null);if($ar.AsyncWaitHandle.WaitOne(250,$false) -and $c.Connected){$c.Close();Start-Process 'http://localhost:3000';exit};$c.Close()}catch{};Start-Sleep -Milliseconds 500};Start-Process 'http://localhost:3000'"
set NODE_ENV=production
node --import tsx server.ts
pause
