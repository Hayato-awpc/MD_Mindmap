@echo off
setlocal EnableDelayedExpansion

:: ==========================================
:: 設定項目
:: ==========================================
:: "LTS" または "CURRENT"
set "RELEASE_CHANNEL=LTS"
:: 展開先ベースフォルダ（install_node_zip.bat と合わせる）
set "INSTALL_ROOT=%USERPROFILE%\tools\nodejs"
:: 作業用一時フォルダ
set "WORK_DIR=%TEMP%\node_zip_update"
:: 1 にすると同一バージョンでも再展開する
set "FORCE_UPDATE=0"
:: 1 にすると更新後に旧バージョンフォルダを削除する（0 で保持）
set "CLEANUP_OLD=0"

:: CPUアーキテクチャ判定
if /I "%PROCESSOR_ARCHITECTURE%"=="ARM64" (
    set "ARCH=win-arm64"
) else if /I "%PROCESSOR_ARCHITEW6432%"=="ARM64" (
    set "ARCH=win-arm64"
) else (
    set "ARCH=win-x64"
)

set "CURRENT_LINK=%INSTALL_ROOT%\current"

if not exist "%WORK_DIR%" mkdir "%WORK_DIR%"
if not exist "%INSTALL_ROOT%" mkdir "%INSTALL_ROOT%"

:: 現在のバージョンを取得（current リンク優先、なければ PATH 上の node）
set "CURRENT_VER="
if exist "%CURRENT_LINK%\node.exe" (
    for /f "tokens=*" %%V in ('"%CURRENT_LINK%\node.exe" -v 2^>nul') do set "CURRENT_VER=%%V"
) else (
    for /f "tokens=*" %%V in ('where node 2^>nul ^&^& node -v 2^>nul') do (
        echo %%V | findstr /b /c:"v" >nul && set "CURRENT_VER=%%V"
    )
)

echo [INFO] 現在のバージョン : %CURRENT_VER%
echo [INFO] 最新情報を確認中 (%RELEASE_CHANNEL% / %ARCH%)...

set "PS_SCRIPT=%WORK_DIR%\check_node_update.ps1"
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
echo "LATEST_VER=$ver"
echo "ZIP_NAME=$zipName"
echo "URL=$url"
) > "%PS_SCRIPT%"

set "LATEST_VER="
set "ZIP_NAME="
set "URL="

for /f "usebackq tokens=1,* delims==" %%A in (`powershell -NoProfile -ExecutionPolicy Bypass -File "%PS_SCRIPT%"`) do (
    if "%%A"=="LATEST_VER" set "LATEST_VER=%%B"
    if "%%A"=="ZIP_NAME" set "ZIP_NAME=%%B"
    if "%%A"=="URL" set "URL=%%B"
)

if not defined URL (
    echo [ERROR] 最新バージョン情報の取得に失敗しました。
    goto :error
)

echo [INFO] 最新のバージョン : %LATEST_VER%

if /I "%CURRENT_VER%"=="%LATEST_VER%" (
    if not "%FORCE_UPDATE%"=="1" (
        echo [INFO] すでに最新バージョンです。更新は不要です。
        pause
        exit /b 0
    )
    echo [INFO] FORCE_UPDATE=1 のため再展開します。
)

:: 実行中プロセスの簡易チェック
tasklist /FI "IMAGENAME eq node.exe" 2>nul | find /I "node.exe" >nul
if not errorlevel 1 (
    echo [WARN] node.exe が実行中です。ファイルロックで失敗する場合は終了してから再実行してください。
)

set "ZIP_PATH=%WORK_DIR%\%ZIP_NAME%"
set "EXTRACT_DIR=%INSTALL_ROOT%\node-%LATEST_VER%-%ARCH%"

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

echo [INFO] 展開中: %INSTALL_ROOT%
powershell -NoProfile -ExecutionPolicy Bypass -Command "Expand-Archive -LiteralPath '%ZIP_PATH%' -DestinationPath '%INSTALL_ROOT%' -Force"
if errorlevel 1 (
    echo [ERROR] ZIPの展開に失敗しました。
    goto :error
)

if not exist "%EXTRACT_DIR%\node.exe" (
    echo [ERROR] 展開後のフォルダ構造が想定と異なります: %EXTRACT_DIR%
    goto :error
)

:: current ジャンクションを新バージョンへ切り替え
if exist "%CURRENT_LINK%" rmdir "%CURRENT_LINK%" >nul 2>&1
mklink /J "%CURRENT_LINK%" "%EXTRACT_DIR%" >nul
if errorlevel 1 (
    echo [ERROR] current ジャンクションの更新に失敗しました。
    goto :error
)

:: 旧バージョンフォルダの整理（任意）
if "%CLEANUP_OLD%"=="1" (
    echo [INFO] 旧バージョンフォルダを削除中...
    for /d %%D in ("%INSTALL_ROOT%\node-v*-%ARCH%") do (
        if /I not "%%~fD"=="%EXTRACT_DIR%" (
            echo   削除: %%~fD
            rmdir /s /q "%%~fD"
        )
    )
)

echo.
echo [SUCCESS] 更新が完了しました。
echo   更新前 : %CURRENT_VER%
echo   更新後 : %LATEST_VER%
echo   リンク : %CURRENT_LINK%
echo.
"%CURRENT_LINK%\node.exe" -v
pause
exit /b 0

:error
echo.
echo [FAILED] 更新処理が中断されました。
pause
exit /b 1