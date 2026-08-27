@echo off
chcp 65001 >nul
cd /d "%~dp0"
start "" explorer.exe "%~dp0browser-extension"
start "" msedge.exe "edge://extensions/"
echo.
echo Edge 扩展管理页和 browser-extension 文件夹已打开。
echo 1. 打开右侧/左侧的“开发人员模式”。
echo 2. 点击“加载解压缩的扩展”。
echo 3. 选择：%~dp0browser-extension
echo 4. 回到 ChatGPT 页面并刷新一次。
echo.
pause
