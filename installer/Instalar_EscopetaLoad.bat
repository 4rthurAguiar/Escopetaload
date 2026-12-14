@echo off
chcp 65001 >nul
title EscopetaLoad - Instalador
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\install.ps1"
echo.
pause
