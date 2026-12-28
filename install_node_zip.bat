@echo off
chcp 65001 >nul
setlocal EnableDelayedExpansion

:: ==========================================
:: 設定項目
:: ==========================================
set "RELEASE_CHANNEL=LTS"
set "BASE_DIR=%~dp0"
set "INSTALL_ROOT=%BASE_DIR%nodejs"
set "WORK_DIR=%BASE_DIR%_tmp_node_zip"

if /I "%PROCESSOR_ARCHITECTURE%"=="ARM64" (
    set "ARCH=win-arm64"
) else if /I "%PROCESSOR_ARCHITEW6432%"=="ARM64" (
    set "ARCH=win-arm64"
) else (
    set "ARCH=win-x64"
)

if not exist "%WORK_DIR%" mkdir "%WORK_DIR%"
if not exist "%INSTALL_ROOT%" mkdir "%INSTALL_ROOT%"

echo [INFO] Node.js の最新バージョンを取得中 (%RELEASE_CHANNEL% / %ARCH%)...

set "PS_FILE=%WORK_DIR%\get_release.ps1"
set "OUT_FILE=%WORK_DIR%\release.txt"
if exist "%OUT_FILE%" del /q "%OUT_FILE%"

> "%PS_FILE%" echo $ErrorActionPreference = 'Stop'
>> "%PS_FILE%" echo $channel = '%RELEASE_CHANNEL%'
>> "%PS_FILE%" echo $arch = '%ARCH%'
>> "%PS_FILE%" echo $index = Invoke-RestMethod -Uri 'https://nodejs.org/dist/index.json'
>> "%PS_FILE%" echo if ($channel -eq 'LTS') { $rel = $index ^| Where-Object { $_.lts -ne $false } ^| Select-Object -First 1 } else { $rel = $index ^| Select-Object -First 1 }
>> "%PS_FILE%" echo if (-not $rel) { throw 'Release not found' }
>> "%PS_FILE%" echo $ver = $rel.version
>> "%PS_FILE%" echo $zip = "node-$ver-$arch.zip"
>> "%PS_FILE%" echo $url = "https://nodejs.org/dist/$ver/$zip"
>> "%PS_FILE%" echo @($ver, $zip, $url) ^| Set-Content -LiteralPath '%OUT_FILE%' -Encoding ASCII

where powershell >nul 2>&1
if errorlevel 1 (
    echo [ERROR] powershell.exe が見つかりません。
    goto :error
)

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%PS_FILE%"
if errorlevel 1 (
    echo [ERROR] PowerShell でのバージョン取得に失敗しました。
    goto :error
)

if not exist "%OUT_FILE%" (
    echo [ERROR] release.txt が作成されませんでした。
    goto :error
)

set "VERSION="
set "ZIP_NAME="
set "URL="
< "%OUT_FILE%" (
    set /p VERSION=
    set /p ZIP_NAME=
    set /p URL=
)

if not defined URL (
    echo [ERROR] URL の読み込みに失敗しました。
    goto :error
)

set "ZIP_PATH=%BASE_DIR%%ZIP_NAME%"
set "EXTRACT_DIR=%INSTALL_ROOT%\node-%VERSION%-%ARCH%"

echo [INFO] ダウンロード中: %URL%
echo [INFO] 保存先: %ZIP_PATH%
curl.exe -fL --progress-bar "%URL%" -o "%ZIP_PATH%"
if errorlevel 1 (
    echo [ERROR] ダウンロードに失敗しました。
    goto :error
)

if exist "%EXTRACT_DIR%" (
    echo [INFO] 既存の展開先を削除中: %EXTRACT_DIR%
    rmdir /s /q "%EXTRACT_DIR%"
)

echo [INFO] 展開中: %INSTALL_ROOT%
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Expand-Archive -LiteralPath '%ZIP_PATH%' -DestinationPath '%INSTALL_ROOT%' -Force"
if errorlevel 1 (
    echo [ERROR] ZIPの展開に失敗しました。
    goto :error
)

set "CURRENT_LINK=%INSTALL_ROOT%\current"
if exist "%CURRENT_LINK%" rmdir "%CURRENT_LINK%" >nul 2>&1
mklink /J "%CURRENT_LINK%" "%EXTRACT_DIR%" >nul

rmdir /s /q "%WORK_DIR%" >nul 2>&1

echo.
echo [SUCCESS] 完了しました。
echo   バージョン : %VERSION%
echo   ZIP保存先  : %ZIP_PATH%
echo   展開先     : %EXTRACT_DIR%
echo   固定リンク : %CURRENT_LINK%
pause
exit /b 0

:error
echo.
echo [FAILED] 処理が中断されました。
pause
exit /b 1