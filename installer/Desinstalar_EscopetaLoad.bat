@echo off
chcp 65001 >nul
title EscopetaLoad - Desinstalar
set "SCRIPTS=%LOCALAPPDATA%\EscopetaLoad\app\scripts"
if not exist "%SCRIPTS%\uninstall.ps1" set "SCRIPTS=%~dp0scripts"
rem "(goto) 2>nul" encerra o contexto do .bat antes de a pasta ser apagada; o resto da linha ainda roda
cd /d "%TEMP%" & (goto) 2>nul & powershell -NoProfile -ExecutionPolicy Bypass -File "%SCRIPTS%\uninstall.ps1" & echo. & pause
