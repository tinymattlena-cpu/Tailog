@echo off
chcp 65001 >nul 2>nul
echo 正在停止 Tailog 本地服务 (端口 3000)...
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":3000 " ^| findstr "LISTENING"') do (
  taskkill /PID %%a /F >nul 2>nul
)
echo 已停止 Tailog 本地服务。
timeout /t 2 /nobreak >nul
