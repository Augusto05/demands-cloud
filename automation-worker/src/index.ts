import fs from 'node:fs';
import path from 'node:path';
import cron from 'node-cron';
import { acquireSingleInstanceLock, ensureAutoStartRegistered } from './autoStart.js';
import {
  assertEnv,
  clearBoundUserKey,
  env,
  getAuthDirForUser,
  getNowInTimezone,
  loadBoundUserKey,
  saveBoundUserKey,
} from './config.js';
import { SiscomHxHOrchestrator } from './orchestrator.js';
import {
  findUnclaimedConnectRequest,
  getAutomationConfig,
  supabase,
  updateAutomationConfig,
} from './supabase.js';
import { WhatsAppManager } from './whatsapp.js';

assertEnv();

const { shouldExitCurrentProcess } = ensureAutoStartRegistered();
if (shouldExitCurrentProcess) {
  process.exit(0);
}

if (!acquireSingleInstanceLock()) {
  process.exit(0);
}

const wa = new WhatsAppManager();
const orchestrator = new SiscomHxHOrchestrator(wa);

wa.onControlMessage(async (text) => {
  await orchestrator.handleControlReply(text);
});

let lastProcessedCommandAt: string | null = null;
let realtimeChannel: ReturnType<typeof supabase.channel> | null = null;

async function sendHeartbeat(): Promise<void> {
  const userKey = loadBoundUserKey();
  if (!userKey) return;
  await updateAutomationConfig({
    worker_last_heartbeat: new Date().toISOString(),
  });
}

function subscribeUserChannel(userKey: string): void {
  if (realtimeChannel) {
    supabase.removeChannel(realtimeChannel);
    realtimeChannel = null;
  }

  realtimeChannel = supabase
    .channel(`siscom_automation_commands_${userKey}`)
    .on(
      'postgres_changes',
      { event: 'UPDATE', schema: 'public', table: 'siscom_automation_config', filter: `id=eq.${userKey}` },
      () => {
        processPendingCommand().catch((e) => console.error('[worker] Erro comando realtime:', e));
      }
    )
    .subscribe((status) => {
      console.log(`[worker] Supabase Realtime (${userKey}) status: ${status}`);
    });
}

async function bindToUser(userKey: string): Promise<void> {
  const clean = saveBoundUserKey(userKey);
  console.log(`[worker] Vinculado à conta Demands: "${clean}"`);
  await sendHeartbeat();
  const cfg = await getAutomationConfig(clean);
  await wa.syncNotifyPhone(cfg.notify_phone);
  subscribeUserChannel(clean);
}

async function processPendingCommand(): Promise<void> {
  let userKey = loadBoundUserKey();

  // If this PC isn't bound to any Demands account yet, auto-bind when a user clicks "Conectar WhatsApp"
  if (!userKey) {
    const unclaimed = await findUnclaimedConnectRequest();
    if (!unclaimed) return;
    await bindToUser(unclaimed.id);
    userKey = unclaimed.id;
  }

  const config = await getAutomationConfig(userKey);
  await wa.syncNotifyPhone(config.notify_phone);
  if (!config.pending_command) return;
  if (config.pending_command_at && config.pending_command_at === lastProcessedCommandAt) return;

  const cmd = config.pending_command.trim();
  lastProcessedCommandAt = config.pending_command_at;

  // Clear command immediately so it won't re-run
  await updateAutomationConfig({ pending_command: null, pending_command_at: null }, userKey);
  console.log(`[worker] Executando comando remoto (${userKey}): "${cmd}"`);

  if (cmd === 'connect') {
    await wa.connect();
  } else if (cmd === 'disconnect') {
    await wa.disconnect(true);
    await updateAutomationConfig({ worker_last_heartbeat: null }, userKey);
    clearBoundUserKey();
    if (realtimeChannel) {
      supabase.removeChannel(realtimeChannel);
      realtimeChannel = null;
    }
    console.log('[worker] Desvinculado da conta. Pronto para vincular a qualquer login no Demands.');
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
  } else if (cmd.startsWith('reply_accounts:')) {
    const [, hourStr, contasStr] = cmd.split(':');
    const hour = Number(hourStr);
    const contas = Number(contasStr);
    if (!Number.isNaN(hour) && !Number.isNaN(contas) && contas >= 0) {
      await orchestrator.submitManualAccounts(hour, contas);
    }
  } else if (cmd === 'trigger_now') {
    const now = getNowInTimezone();
    const prevHour = Math.max(8, Math.min(17, now.hour - 1));
    await orchestrator.runHourlyCollection(prevHour, { force: true, dryRun: false });
  }
}

async function bootstrap(): Promise<void> {
  console.log('=======================================================');
  console.log(' Demands - Worker Automação Hora a Hora (Siscom)');
  console.log(` Fuso horário: ${env.timezone}`);
  console.log('=======================================================');

  const boundUser = loadBoundUserKey();
  if (boundUser) {
    await bindToUser(boundUser);

    const authDir = getAuthDirForUser(boundUser);
    const hasSavedCreds = fs.existsSync(path.join(authDir, 'creds.json'));
    if (hasSavedCreds) {
      console.log(`[worker] Sessão WhatsApp de "${boundUser}" encontrada. Reconectando automaticamente...`);
      await wa.connect();
    } else {
      await updateAutomationConfig(
        { whatsapp_status: 'disconnected', whatsapp_qr_code: null },
        boundUser
      );
      console.log(`[worker] Aguardando clique em "Conectar WhatsApp" na conta "${boundUser}"...`);
    }
  } else {
    console.log('[worker] Aguardando vínculo automático: clique em "Conectar WhatsApp" no Demands...');
  }

  // Poll for commands / auto-bind (every 4s) + heartbeat (every 30s)
  setInterval(() => {
    processPendingCommand().catch((e) => console.error('[worker] Erro poll comando:', e));
  }, 4000);

  setInterval(() => {
    sendHeartbeat().catch(() => {});
  }, 30000);

  // Minute-level scheduler (Mon-Fri) honoring live DB schedule settings
  cron.schedule(
    '* * * * 1-5',
    async () => {
      try {
        const userKey = loadBoundUserKey();
        if (!userKey) return;

        const config = await getAutomationConfig(userKey);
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
            `[cron] Disparo agendado (${userKey}) ${String(now.hour).padStart(2, '0')}:${String(now.minute).padStart(2, '0')} -> coletando faixa ${targetHour}h`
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
