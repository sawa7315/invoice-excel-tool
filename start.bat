@echo off
cd /d "%~dp0"
chcp 65001 >nul

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js が見つかりません。
  echo https://nodejs.org/ からインストールしてから、再度このファイルをダブルクリックしてください。
  pause
  exit /b 1
)

if not exist "node_modules\express" (
  echo 初回起動のため、必要なファイルを準備しています。しばらくお待ちください...
  call npm install
  if errorlevel 1 (
    echo 準備に失敗しました。インターネット接続を確認してください。
    pause
    exit /b 1
  )
)

echo サーバーを起動しています...
start "" http://localhost:3000/
node server.js
