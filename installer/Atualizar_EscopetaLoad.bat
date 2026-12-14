@echo off
chcp 65001 >nul
title EscopetaLoad - Atualizar
set "SCRIPTS=%LOCALAPPDATA%\EscopetaLoad\app\scripts"
if not exist "%SCRIPTS%\update_ytdlp.ps1" set "SCRIPTS=%~dp0scripts"
powershell -NoProfile -ExecutionPolicy Bypass -File "%SCRIPTS%\update_ytdlp.ps1"
echo.
pause
