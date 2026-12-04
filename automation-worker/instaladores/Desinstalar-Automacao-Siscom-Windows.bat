@echo off
chcp 65001 >nul
title Desinstalador - Automacao Hora a Hora Siscom (Windows)

echo ==========================================================
echo    DESINSTALADOR - AUTOMACAO HORA A HORA SISCOM (WINDOWS)
echo ==========================================================
echo.

set "STARTUP_DIR=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
set "VBS_PATH=%STARTUP_DIR%\Demands-Siscom-HxH.vbs"

if exist "%VBS_PATH%" (
  del /f /q "%VBS_PATH%"
  echo Atalho de inicializacao automatica removido.
) else (
  echo A automacao nao estava na inicializacao automatica.
)

:: Encerrar processos node que estejam executando dist\index.js do worker
powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*automation-worker*dist*index.js*' -or $_.CommandLine -like '*_run-worker-windows.cmd*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"

echo Automacao encerrada com sucesso.
echo.
pause
