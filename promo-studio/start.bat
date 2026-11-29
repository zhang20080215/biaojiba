@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 正在启动 标记吧 · 本地推广内容生产平台 (http://127.0.0.1:3888) ...
start "" "http://127.0.0.1:3888"
node server.cjs
pause
