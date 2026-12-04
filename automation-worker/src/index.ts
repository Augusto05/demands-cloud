import fs from 'node:fs';
import path from 'node:path';
import cron from 'node-cron';
import { acquireSingleInstanceLock, ensureAutoStartRegistered } from './autoStart.js';
import { assertEnv, DATA_DIR, env, getNowInTimezone } from './config.js';
import { SiscomHxHOrchestrator } from './orchestrator.js';
import { getAutomationConfig, supabase, updateAutomationConfig } from './supabase.js';
import { WhatsAppManager } from './whatsapp.js';

assertEnv();

const { shouldExitCurrentProcess } = ensureAutoStartRegistered();
if (shouldExitCurrentProcess) {
  process.exit(0);
}

if (!acquireSingleInstanceLock()) {
  process.exit(0);
}

const AUTH_DIR = path.join(DATA_DIR, 'auth_info_baileys');
const wa = new WhatsAppManager();
const orchestrator = new SiscomHxHOrchestrator(wa);

wa.onControlMessage(async (text) => {
  await orchestrator.handleControlReply(text);
});

let lastProcessedCommandAt: string | null = null;

async function processPendingCommand(): Promise<void> {
  const config = await getAutomationConfig();
  await wa.syncNotifyPhone(config.notify_phone);
  if (!config.pending_command) return;
  if (config.pending_command_at && config.pending_command_at === lastProcessedCommandAt) return;

  const cmd = config.pending_command.trim();
  lastProcessedCommandAt = config.pending_command_at;

  // Clear command immediately so it won't re-run
  await updateAutomationConfig({ pending_command: null, pending_command_at: null });
  console.log(`[worker] Executando comando remoto do Demands: "${cmd}"`);

  if (cmd === 'connect') {
    await wa.connect();
  } else if (cmd === 'disconnect') {
    await wa.disconnect(true);
  } else if (cmd === 'refresh_groups') {
    await wa.refreshGroups();
  } else if (cmd.startsWith('trigger_hour:')) {
    const hour = Number(cmd.split(':')[1]);
    if (!Number.isNaN(hour)) {
      await orchestrator.runHourlyCollection(hour, { force: true, dryRun: false });
    }
  } else if (cmd.startsWith('dry_run:')) {
    const hour = Number(cmd.split(':')[1]);
    if (!Number.isNaN(hour)) {
      await orchestrator.runHourlyCollection(hour, { force: true, dryRun: true });
    }
  } else if (cmd === 'trigger_now') {
    const now = getNowInTimezone();
    const prevHour = Math.max(8, Math.min(17, now.hour - 1));
    await orchestrator.runHourlyCollection(prevHour, { force: true, dryRun: false });
  }
}

async function sendHeartbeat(): Promise<void> {
  await updateAutomationConfig({
    worker_last_heartbeat: new Date().toISOString(),
  });
}

async function bootstrap(): Promise<void> {
  console.log('=======================================================');
  console.log(' Demands - Worker Automação Hora a Hora (Siscom)');
  console.log(` Fuso horário: ${env.timezone}`);
  console.log('=======================================================');

  await sendHeartbeat();
  const initialConfig = await getAutomationConfig();
  await wa.syncNotifyPhone(initialConfig.notify_phone);

  // Auto-connect WhatsApp if saved session credentials already exist
  const hasSavedCreds = fs.existsSync(path.join(AUTH_DIR, 'creds.json'));
  if (hasSavedCreds) {
    console.log('[worker] Sessão WhatsApp anterior encontrada. Reconectando automaticamente...');
    await wa.connect();
  } else {
    await updateAutomationConfig({
      whatsapp_status: 'disconnected',
      whatsapp_qr_code: null,
    });
    console.log('[worker] Aguardando clique em "Conectar WhatsApp" dentro do Demands...');
  }

  // Subscribe to remote commands via Supabase Realtime
  supabase
    .channel('siscom_automation_commands')
    .on(
      'postgres_changes',
      { event: 'UPDATE', schema: 'public', table: 'siscom_automation_config', filter: 'id=eq.default' },
      () => {
        processPendingCommand().catch((e) => console.error('[worker] Erro comando realtime:', e));
      }
    )
    .subscribe((status) => {
      console.log(`[worker] Supabase Realtime status: ${status}`);
    });

  // Fallback polling for commands (every 5s) + heartbeat (every 30s)
  setInterval(() => {
    processPendingCommand().catch((e) => console.error('[worker] Erro poll comando:', e));
  }, 5000);

  setInterval(() => {
    sendHeartbeat().catch(() => {});
  }, 30000);

  // Minute-level scheduler (Mon-Fri) honoring live DB schedule settings
  cron.schedule(
    '* * * * 1-5',
    async () => {
      try {
        const config = await getAutomationConfig();
        await orchestrator.checkPendingReminder();

        if (!config.enabled) return;

        const now = getNowInTimezone();
        const startHour = config.schedule_start_hour ?? 9; // 09:15 -> collects 8h
        const endHour = config.schedule_end_hour ?? 18; // 18:15 -> collects 17h
        const offsetMin = config.minute_offset ?? 15;

        if (now.minute === offsetMin && now.hour >= startHour && now.hour <= endHour) {
          const targetHour = now.hour - 1;
          const isEndOfDayCheck = now.hour === endHour;
          console.log(
            `[cron] Disparo agendado ${String(now.hour).padStart(2, '0')}:${String(now.minute).padStart(2, '0')} -> coletando faixa ${targetHour}h`
          );
          await orchestrator.runHourlyCollection(targetHour, {
            dryRun: false,
            force: false,
            isEndOfDayCheck,
          });
        }
      } catch (err) {
        console.error('[cron] Erro no ciclo do agendador:', err);
      }
    },
    { timezone: env.timezone }
  );

  console.log('[worker] Pronto e operando em segundo plano!');
}

bootstrap().catch((err) => {
  console.error('[worker] Falha fatal na inicialização:', err);
  process.exit(1);
});
