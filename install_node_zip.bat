@echo off
setlocal EnableDelayedExpansion

:: ==========================================
:: 設定項目
:: ==========================================
:: "LTS" (推奨) または "CURRENT" を指定
set "RELEASE_CHANNEL=LTS"
:: 展開先ベースフォルダ
set "INSTALL_ROOT=%USERPROFILE%\tools\nodejs"
:: 作業用一時フォルダ
set "WORK_DIR=%TEMP%\node_zip_setup"

:: CPUアーキテクチャ判定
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

set "PS_SCRIPT=%WORK_DIR%\get_node_info.ps1"
(
echo $ErrorActionPreference = 'Stop'
echo $channel = '%RELEASE_CHANNEL%'
echo $arch = '%ARCH%'
echo $index = Invoke-RestMethod -Uri 'https://nodejs.org/dist/index.json'
echo if ($channel -eq 'LTS'^) {
echo     $release = $index ^| Where-Object { $_.lts -ne $false } ^| Select-Object -First 1
echo } else {
echo     $release = $index ^| Select-Object -First 1
echo }
echo if (-not $release^) { throw '対象のリリースが見つかりませんでした。' }
echo $ver = $release.version
echo $zipName = "node-$ver-$arch.zip"
echo $url = "https://nodejs.org/dist/$ver/$zipName"
echo "VERSION=$ver"
echo "ZIP_NAME=$zipName"
echo "URL=$url"
) > "%PS_SCRIPT%"

set "VERSION="
set "ZIP_NAME="
set "URL="

for /f "usebackq tokens=1,* delims==" %%A in (`powershell -NoProfile -ExecutionPolicy Bypass -File "%PS_SCRIPT%"`) do (
    if "%%A"=="VERSION" set "VERSION=%%B"
    if "%%A"=="ZIP_NAME" set "ZIP_NAME=%%B"
    if "%%A"=="URL" set "URL=%%B"
)

if not defined URL (
    echo [ERROR] 最新バージョン情報の取得に失敗しました。
    goto :error
)

set "ZIP_PATH=%WORK_DIR%\%ZIP_NAME%"
set "EXTRACT_DIR=%INSTALL_ROOT%\node-%VERSION%-%ARCH%"

echo [INFO] ダウンロード中: %URL%
curl.exe -fL --progress-bar "%URL%" -o "%ZIP_PATH%"
if errorlevel 1 (
    echo [ERROR] ダウンロードに失敗しました。
    goto :error
)

if exist "%EXTRACT_DIR%" (
    echo [INFO] 既存の展開先を削除中: %EXTRACT_DIR%
    rmdir /s /q "%EXTRACT_DIR%"
)

echo [INFO] 展開中: %EXTRACT_DIR%
powershell -NoProfile -ExecutionPolicy Bypass -Command "Expand-Archive -LiteralPath '%ZIP_PATH%' -DestinationPath '%INSTALL_ROOT%' -Force"
if errorlevel 1 (
    echo [ERROR] ZIPの展開に失敗しました。
    goto :error
)

:: 常に最新を指す current ジャンクション（シンボリックリンク）を更新
set "CURRENT_LINK=%INSTALL_ROOT%\current"
if exist "%CURRENT_LINK%" rmdir "%CURRENT_LINK%" >nul 2>&1
mklink /J "%CURRENT_LINK%" "%EXTRACT_DIR%" >nul

echo.
echo [SUCCESS] 完了しました。
echo   バージョン : %VERSION%
echo   展開先     : %EXTRACT_DIR%
echo   固定リンク : %CURRENT_LINK%
echo.
echo 使うには以下をPATHに追加してください:
echo   %CURRENT_LINK%
echo.
pause
exit /b 0

:error
echo.
echo [FAILED] 処理が中断されました。
pause
exit /b 1