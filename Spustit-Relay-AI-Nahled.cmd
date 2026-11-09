@echo off
setlocal
cd /d "%~dp0"
set "SPARK_PORTABLE_FIXER="
set "SPARK_PORTABLE_ROOT="
set "SPARK_BUILD_DIR=.next-continuation-contract-20261109"
set "ELECTRON_RUN_AS_NODE=1"
"%~dp0.release\relay-continuation-contract-20261109\node_modules\electron\dist\electron.exe" "%~dp0.release\relay-continuation-contract-20261109\scripts\start-local-fix.mjs" %*
if errorlevel 1 pause
endlocal
