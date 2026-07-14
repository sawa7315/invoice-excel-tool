@echo off
cd /d "%~dp0"
echo 請求書 -> Excel変換ツール（AI読取版）を起動します...
start "" http://localhost:3210/
node server.js
pause
