@echo off
setlocal
cd /d "%~dp0"
set "SPARK_PORTABLE_FIXER="
set "SPARK_PORTABLE_ROOT="
set "SPARK_BUILD_DIR=.next-consolidation"
set "ELECTRON_RUN_AS_NODE=1"
"%~dp0.release\relay-acceptance-correction-preview-v51\node_modules\electron\dist\electron.exe" "%~dp0.release\relay-acceptance-correction-preview-v51\scripts\start-local-fix.mjs" %*
if errorlevel 1 pause
endlocal
