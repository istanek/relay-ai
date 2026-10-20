@echo off
setlocal
cd /d "%~dp0"
set "SPARK_PORTABLE_FIXER="
set "SPARK_PORTABLE_ROOT="
set "SPARK_BUILD_DIR=.release/chrome-browser-build/.next-release"
if exist "%~dp0.release\chrome-browser-build\dist\win-arm64-unpacked\Relay AI.exe" set "SPARK_PORTABLE_EXPORT_RUNTIME=%~dp0.release\chrome-browser-build\dist\win-arm64-unpacked"
node scripts\start-local-fix.mjs %*
if errorlevel 1 pause
endlocal
