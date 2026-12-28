@echo off
rem ポータブルNodeがPATHに無い場合は、下の行のフォルダをnode.exeのある場所に書き換えてください
set NODE_DIR=D:\node-v24.16.0-win-x64
if exist "%NODE_DIR%\node.exe" set PATH=%NODE_DIR%;%PATH%
cd /d "%~dp0"
start "" http://127.0.0.1:5173/
node server\server.js %*
pause
