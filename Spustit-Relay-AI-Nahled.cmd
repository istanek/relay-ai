@echo off
setlocal
cd /d "%~dp0"
set "SPARK_PORTABLE_FIXER="
set "SPARK_PORTABLE_ROOT="
set "SPARK_BUILD_DIR=.next-evidence"
set "ELECTRON_RUN_AS_NODE=1"
"%~dp0.release\relay-team-repair-preview-v3\node_modules\electron\dist\electron.exe" "%~dp0.release\relay-team-repair-preview-v3\scripts\start-local-fix.mjs" %*
if errorlevel 1 pause
endlocal
