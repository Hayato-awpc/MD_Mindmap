@echo off
rem ポータブルNodeがPATHに無い場合は、下の行のフォルダをnode.exeのある場所に書き換えてください
set NODE_DIR=D:\node-v24.16.0-win-x64
if exist "%NODE_DIR%\node.exe" set PATH=%NODE_DIR%;%PATH%
cd /d "%~dp0"
node --test
pause
