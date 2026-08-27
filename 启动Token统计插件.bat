@echo off
chcp 65001 >nul
set "ComSpec=%SystemRoot%\System32\cmd.exe"
cd /d "%~dp0"
if not exist node_modules (
  echo 正在安装依赖...
  call npm install
  if errorlevel 1 goto :error
)
start "" "http://127.0.0.1:8787/dashboard"
echo 正在启动每日 Token 统计插件...
node src\server.js
goto :eof

:error
echo 启动失败，请检查 Node.js 和网络环境。
pause
