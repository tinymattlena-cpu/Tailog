@echo off
chcp 65001 >nul 2>nul
setlocal
cd /d "%~dp0"

if exist "%LOCALAPPDATA%\Programs\Ollama" (
  set "PATH=%LOCALAPPDATA%\Programs\Ollama;%PATH%"
)

where node >nul 2>nul
if errorlevel 1 (
  echo [错误] 未检测到 Node.js，请先前往 https://nodejs.org 安装 Node.js 20 LTS 后再双击本脚本。
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo [1/4] 首次运行，正在自动安装应用依赖...
  call npm install --legacy-peer-deps
  if errorlevel 1 (
    echo [错误] npm install 失败，请检查网络连接后重试。
    pause
    exit /b 1
  )
)

echo [2/4] 正在检查环境、配置 .env 与全球民航本地机队库...
node scripts\auto-setup.mjs %*

if not exist "dist\index.html" (
  echo [3/4] 首次启动，正在构建前端页面...
  call npm run build
  if errorlevel 1 (
    echo [错误] 前端构建失败。
    pause
    exit /b 1
  )
)

netstat -ano | findstr ":3000 " | findstr "LISTENING" >nul 2>nul
if not errorlevel 1 (
  echo [Tailog] 检测到服务已在 http://localhost:3000 运行，正在打开浏览器...
  start http://localhost:3000
  exit /b 0
)

echo [4/4] 正在独立启动 Tailog 服务 (http://localhost:3000) ...
echo       服务就绪后将自动打开浏览器；关闭此窗口即停止服务。
start "" /b powershell -NoProfile -WindowStyle Hidden -Command "for($i=0;$i -lt 40;$i++){try{$r=Invoke-WebRequest -UseBasicParsing -TimeoutSec 1 http://127.0.0.1:3000/api/config;if($r.StatusCode -eq 200){Start-Process 'http://localhost:3000';exit}}catch{};Start-Sleep -Milliseconds 500};Start-Process 'http://localhost:3000'"
set NODE_ENV=production
call npx --no-install tsx server.ts
pause
