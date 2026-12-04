#!/bin/bash
set -e

clear
echo "=========================================================="
echo "   INSTALADOR - AUTOMACAO HORA A HORA SISCOM (DEMANDS)"
echo "=========================================================="
echo ""

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
WORKER_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
PLIST_PATH="$HOME/Library/LaunchAgents/com.demands.siscom-hxh.plist"
LOG_DIR="$WORKER_DIR/logs"

cd "$WORKER_DIR"

# 1. Verificar Node.js
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.nvm/versions/node/$(ls "$HOME/.nvm/versions/node" 2>/dev/null | tail -n 1)/bin:$PATH"
NODE_BIN="$(command -v node || true)"
NPM_BIN="$(command -v npm || true)"

if [ -z "$NODE_BIN" ] || [ -z "$NPM_BIN" ]; then
  echo "ATENCAO: O Node.js nao esta instalado neste Mac."
  echo ""
  echo "Vou abrir o site oficial do Node.js para voce."
  echo "1. Baixe e instale a versao LTS (botao verde)."
  echo "2. Depois de instalar, clique duas vezes neste instalador novamente."
  echo ""
  open "https://nodejs.org/"
  read -p "Pressione ENTER para fechar..."
  exit 1
fi

echo "[1/4] Node.js encontrado ($($NODE_BIN -v)). Verificando configuracao..."

if [ ! -f "$WORKER_DIR/.env" ]; then
  if [ -f "$WORKER_DIR/.env.example" ]; then
    cp "$WORKER_DIR/.env.example" "$WORKER_DIR/.env"
  fi
  echo ""
  echo "ATENCAO: O arquivo de senhas (.env) ainda nao foi preenchido."
  echo "Peca ao administrador para copiar o arquivo .env para dentro da pasta:"
  echo "  $WORKER_DIR"
  echo ""
  echo "Depois disso, clique duas vezes neste instalador novamente."
  open "$WORKER_DIR"
  read -p "Pressione ENTER para fechar..."
  exit 1
fi

echo "[2/4] Instalando componentes da automacao (pode levar 1-2 minutos)..."
"$NPM_BIN" install --no-audit --no-fund

echo "[3/4] Preparando navegador interno e compilando..."
"$WORKER_DIR/node_modules/.bin/playwright" install chromium
"$NPM_BIN" run build

echo "[4/4] Configurando inicio automatico invisivel ao ligar o Mac..."
mkdir -p "$HOME/Library/LaunchAgents" "$LOG_DIR"

# Parar versao anterior se existir
launchctl unload "$PLIST_PATH" 2>/dev/null || true

cat > "$PLIST_PATH" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.demands.siscom-hxh</string>
  <key>WorkingDirectory</key>
  <string>$WORKER_DIR</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE_BIN</string>
    <string>$WORKER_DIR/dist/index.js</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>$LOG_DIR/worker.log</string>
  <key>StandardErrorPath</key>
  <string>$LOG_DIR/worker-error.log</string>
</dict>
</plist>
EOF

launchctl load -w "$PLIST_PATH"

echo ""
echo "=========================================================="
echo "   PRONTO! AUTOMACAO INSTALADA E RODANDO EM SEGUNDO PLANO"
echo "=========================================================="
echo ""
echo "Voce ja pode fechar esta janela."
echo "Agora abra o Demands no navegador -> Dashboard Siscom -> Automacao HxH"
echo "e escaneie o QR Code do WhatsApp."
echo ""
echo "Sempre que voce ligar o Mac, a automacao ligara sozinha!"
echo ""
read -p "Pressione ENTER para fechar..."
