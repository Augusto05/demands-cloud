#!/bin/bash
clear
echo "=========================================================="
echo "   DESINSTALADOR - AUTOMACAO HORA A HORA SISCOM (MAC)"
echo "=========================================================="
echo ""

PLIST_PATH="$HOME/Library/LaunchAgents/com.demands.siscom-hxh.plist"

if [ -f "$PLIST_PATH" ]; then
  launchctl unload -w "$PLIST_PATH" 2>/dev/null || true
  rm -f "$PLIST_PATH"
  echo "Automacao parada e removida da inicializacao do Mac com sucesso."
else
  echo "A automacao nao estava instalada na inicializacao do Mac."
fi

echo ""
read -p "Pressione ENTER para fechar..."
