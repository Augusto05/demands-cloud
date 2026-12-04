# Demands — Worker de Automação HxH (Siscom)

Serviço local (100% gratuito) responsável por manter a sessão WhatsApp Web conectada via **Baileys**, coletar dados de **Transferências** (Sinergytech) e **Abandonadas** (Lemitvox), perguntar o número de **Contas Abertas** na conversa pessoal do WhatsApp conectado, atualizar o **Supabase** (Demands) e enviar o card mobile PNG `OPERAÇÃO HORA A HORA` no grupo configurado.

## Como rodar

1. Instale as dependências (apenas na primeira vez):
   ```bash
   cd automation-worker
   npm install
   npx playwright install chromium
   ```
2. Copie `.env.example` para `.env` e preencha as credenciais (use aspas simples na senha se contiver `#`):
   ```bash
   cp .env.example .env
   ```
3. Inicie o worker:
   ```bash
   npm start
   ```
4. No **Demands** → **Dashboard Siscom** → botão **Automação HxH**:
   - Verifique o selo verde **Worker Online**.
   - Clique em **Gerar QR Code WhatsApp** e escaneie pelo celular.
   - Escolha o **Grupo WhatsApp de Destino**, salve e ative **Automação ATIVA**.
   - Use **Testar só no meu WhatsApp** para validar o fluxo completo antes do envio real no grupo.

## Scripts úteis
- `npm run test:scrapers` — Testa os dois coletores (Sinergytech + Lemitvox) ao vivo e imprime a tabela por hora.
- `npm run test:image` — Gera um PNG de exemplo em `debug/sample-hourly-card.png`.
- `npm run build` — Compila TypeScript para `dist/`.
