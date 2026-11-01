@echo off
setlocal
cd /d "%~dp0"
set "SPARK_PORTABLE_FIXER="
set "SPARK_PORTABLE_ROOT="
set "SPARK_BUILD_DIR=.next-memory"
set "ELECTRON_RUN_AS_NODE=1"
"%~dp0.release\memory-project-preview-2026-11-02-v2\node_modules\electron\dist\electron.exe" "%~dp0.release\memory-project-preview-2026-11-02-v2\scripts\start-local-fix.mjs" %*
if errorlevel 1 pause
endlocal
