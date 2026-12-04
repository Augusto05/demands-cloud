@echo off
chcp 65001 >nul
title Instalador - Automacao Hora a Hora Siscom (Demands)
color 0A

echo ==========================================================
echo    INSTALADOR - AUTOMACAO HORA A HORA SISCOM (DEMANDS)
echo ==========================================================
echo.

set "SCRIPT_DIR=%~dp0"
for %%I in ("%SCRIPT_DIR%..") do set "WORKER_DIR=%%~fI"
set "STARTUP_DIR=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
set "VBS_PATH=%STARTUP_DIR%\Demands-Siscom-HxH.vbs"
set "RUNNER_CMD=%WORKER_DIR%\instaladores\_run-worker-windows.cmd"
set "LOG_DIR=%WORKER_DIR%\logs"

cd /d "%WORKER_DIR%"

:: 1. Verificar Node.js
where node >nul 2>&1
if %errorlevel% neq 0 (
  color 0E
  echo ATENCAO: O Node.js nao esta instalado neste computador.
  echo.
  echo Vou abrir o site oficial do Node.js para voce.
  echo 1. Clique no botao verde "LTS" para baixar e instale avancando tudo.
  echo 2. Depois de instalar, clique duas vezes neste instalador novamente.
  echo.
  start "" "https://nodejs.org/"
  pause
  exit /b 1
)

for /f "tokens=*" %%v in ('node -v') do set "NODE_VER=%%v"
echo [1/4] Node.js encontrado (%NODE_VER%). Verificando configuracao...

if not exist "%WORKER_DIR%\.env" (
  if exist "%WORKER_DIR%\.env.example" (
    copy "%WORKER_DIR%\.env.example" "%WORKER_DIR%\.env" >nul
  )
  color 0E
  echo.
  echo ATENCAO: O arquivo de senhas (.env) ainda nao foi preenchido.
  echo Peca ao administrador para copiar o arquivo .env para dentro da pasta:
  echo   %WORKER_DIR%
  echo.
  echo Depois disso, clique duas vezes neste instalador novamente.
  explorer "%WORKER_DIR%"
  pause
  exit /b 1
)

echo [2/4] Instalando componentes da automacao (pode levar 1-2 minutos)...
call npm install --no-audit --no-fund
if %errorlevel% neq 0 (
  color 0C
  echo Erro ao instalar dependencias. Verifique sua internet e tente novamente.
  pause
  exit /b 1
)

echo [3/4] Preparando navegador interno e compilando...
call npx playwright install chromium
call npm run build
if %errorlevel% neq 0 (
  color 0C
  echo Erro ao compilar a automacao.
  pause
  exit /b 1
)

echo [4/4] Configurando inicio automatico invisivel ao ligar o Windows...
if not exist "%LOG_DIR%" mkdir "%LOG_DIR%"

:: Criar script interno com auto-recuperacao
(
  echo @echo off
  echo cd /d "%WORKER_DIR%"
  echo :loop
  echo node "%WORKER_DIR%\dist\index.js" ^>^> "%LOG_DIR%\worker.log" 2^>^&1
  echo timeout /t 5 /nobreak ^>nul
  echo goto loop
) > "%RUNNER_CMD%"

:: Criar inicializador VBS invisivel na pasta Startup do Windows
(
  echo Set WshShell = CreateObject^("WScript.Shell"^)
  echo WshShell.Run """%RUNNER_CMD%""", 0, False
) > "%VBS_PATH%"

:: Encerrar instancia anterior se houver e iniciar agora em segundo plano
taskkill /FI "WINDOWTITLE eq Demands-Siscom-HxH" /F >nul 2>&1
wscript.exe "%VBS_PATH%"

echo.
echo ==========================================================
echo    PRONTO! AUTOMACAO INSTALADA E RODANDO EM SEGUNDO PLANO
echo ==========================================================
echo.
echo Voce ja pode fechar esta janela.
echo Agora abra o Demands no navegador ^> Dashboard Siscom ^> Automacao HxH
echo e escaneie o QR Code do WhatsApp.
echo.
echo Sempre que voce ligar o computador, a automacao ligara sozinha!
echo.
pause
