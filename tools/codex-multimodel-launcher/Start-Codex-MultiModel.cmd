@echo off
setlocal
chcp 65001 >nul
set "PICKER_NODE=%~dp0runtime\node.exe"
if not exist "%PICKER_NODE%" set "PICKER_NODE=node.exe"
"%PICKER_NODE%" "%~dp0codex-windows.mjs"
set "PICKER_EXIT=%ERRORLEVEL%"
if not "%PICKER_EXIT%"=="0" pause
exit /b %PICKER_EXIT%
