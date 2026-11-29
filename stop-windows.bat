@echo off
echo Stopping Tailog server on port 3000...
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":3000 " ^| findstr "LISTENING"') do (
  taskkill /PID %%a /F >nul 2>nul
)
echo Tailog server stopped.
timeout /t 2 /nobreak >nul
