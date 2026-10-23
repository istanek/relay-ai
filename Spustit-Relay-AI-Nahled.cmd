@echo off
setlocal
cd /d "%~dp0"
set "SPARK_PORTABLE_FIXER="
set "SPARK_PORTABLE_ROOT="
set "SPARK_BUILD_DIR=.next-check"
set "ELECTRON_RUN_AS_NODE=1"
"%~dp0.release\jev-preview-2026-10-23e\node_modules\electron\dist\electron.exe" "%~dp0.release\jev-preview-2026-10-23e\scripts\start-local-fix.mjs" %*
if errorlevel 1 pause
endlocal
