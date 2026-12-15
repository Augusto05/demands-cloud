import { formatBrDate, formatHourLabel, getNowInTimezone } from './config.js';
import { generateHourlyCardPng } from './imageGenerator.js';
import { fetchLemitvoxAbandoned } from './scrapers/lemitvoxScraper.js';
import { fetchSinergytechTransfers } from './scrapers/sinergytechScraper.js';
import {
  getAutomationConfig,
  getPendingAwaitingRun,
  getRunByDateAndHour,
  syncHourlyToSiscomDashboard,
  upsertAutomationRun,
} from './supabase.js';
import type { WhatsAppManager } from './whatsapp.js';

async function withRetry<T>(label: string, fn: () => Promise<T>, maxAttempts = 3): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      console.warn(`[orchestrator] ${label} falhou (tentativa ${attempt}/${maxAttempts}):`, err);
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 15000));
      }
    }
  }
  throw lastError;
}

/**
 * Extracts a non-negative integer from a human WhatsApp reply like "2", "0", "2 contas", "nenhuma".
 */
export function parseAccountsReply(raw: string): number | null {
  const text = raw.trim().toLowerCase();
  if (/^(nenhuma|zero|nada|nao|não|sem contas?)$/.test(text)) {
    return 0;
  }
  const match = text.match(/^\s*(\d{1,4})\b/);
  if (match) {
    return Number(match[1]);
  }
  const anyNum = text.match(/\b(\d{1,4})\s*(conta|contas)?\b/);
  if (anyNum && text.length <= 35) {
    return Number(anyNum[1]);
  }
  return null;
}

export class SiscomHxHOrchestrator {
  private isCollecting = false;

  constructor(private readonly wa: WhatsAppManager) {}

  /**
   * Executes scraping for `targetHour` (e.g., 8 for 08h-09h, ..., 17 for 17h-18h),
   * persists to `siscom_automation_runs`, and asks the user for opened accounts in self-chat.
   */
  public async runHourlyCollection(
    targetHour: number,
    options: { dryRun?: boolean; force?: boolean; isEndOfDayCheck?: boolean } = {}
  ): Promise<void> {
    if (this.isCollecting) {
      console.log('[orchestrator] Coleta já em andamento, ignorando disparo simultâneo.');
      return;
    }

    const { dateStr } = getNowInTimezone();

    // Idempotency check (unless forced manually)
    if (!options.force) {
      const existing = await getRunByDateAndHour(dateStr, targetHour);
      if (existing && (existing.status === 'sent' || existing.status === 'awaiting_accounts' || existing.status === 'skipped_zero')) {
        console.log(`[orchestrator] Hora ${targetHour}h de ${dateStr} já processada (status=${existing.status}).`);
        return;
      }
    }

    if (!this.wa.isConnected()) {
      console.warn('[orchestrator] WhatsApp desconectado. Impossível iniciar fluxo HxH.');
      await upsertAutomationRun({
        record_date: dateStr,
        hour_index: targetHour,
        status: 'error',
        is_dry_run: Boolean(options.dryRun),
        error_message: 'WhatsApp desconectado no momento do disparo.',
      });
      return;
    }

    this.isCollecting = true;
    try {
      console.log(`[orchestrator] Iniciando coleta HxH para ${dateStr} (${targetHour}h)...`);
      await upsertAutomationRun({
        record_date: dateStr,
        hour_index: targetHour,
        hour_label: formatHourLabel(targetHour),
        status: 'scraping',
        is_dry_run: Boolean(options.dryRun),
        error_message: null,
      });

      const config = await getAutomationConfig();
      const [sinergy, lemitvox] = await Promise.all([
        withRetry(
          'Sinergytech',
          () =>
            fetchSinergytechTransfers({
              url: config.sinergytech_url || undefined,
              user: config.sinergytech_user || undefined,
              pass: config.sinergytech_pass || undefined,
              office: config.sinergytech_office || undefined,
            }),
          3
        ),
        withRetry(
          'Lemitvox',
          () =>
            fetchLemitvoxAbandoned(
              {
                url: config.lemitvox_url || undefined,
                user: config.lemitvox_user || undefined,
                pass: config.lemitvox_pass || undefined,
                campaign: config.lemitvox_campaign || undefined,
              },
              { targetHours: [targetHour] }
            ),
          3
        ),
      ]);

      // For 8h (first business hour), include any pre-8h transfers (e.g. 7h) if present
      let transferencias = sinergy.byHour[targetHour] ?? 0;
      if (targetHour === 8 && (sinergy.byHour[7] ?? 0) > 0) {
        transferencias += sinergy.byHour[7];
      }
      const abandonos = lemitvox.byHour[targetHour] ?? 0;
      const tempoMedioPausa = lemitvox.pauseAvgSecByHour[targetHour] ?? 0;

      const pausaFmt = `${String(Math.floor(tempoMedioPausa / 60)).padStart(2, '0')}m${String(tempoMedioPausa % 60).padStart(2, '0')}s`;
      console.log(
        `[orchestrator] Coletado ${targetHour}h -> Transferências=${transferencias}, Abandonadas=${abandonos}, Pausa/Op=${pausaFmt}`
      );

      // End-of-day cutoff rule: at 18:15 checking 17h, if zero transfers, skip silently
      if (options.isEndOfDayCheck && transferencias === 0) {
        console.log(`[orchestrator] Zero transferências às ${targetHour}h no fechamento do expediente. Encerrando.`);
        await upsertAutomationRun({
          record_date: dateStr,
          hour_index: targetHour,
          status: 'skipped_zero',
          transferencias: 0,
          abandonos,
          tempo_medio_pausa: tempoMedioPausa,
          is_dry_run: Boolean(options.dryRun),
        });
        return;
      }

      // Persist awaiting_accounts state BEFORE sending prompt
      await upsertAutomationRun({
        record_date: dateStr,
        hour_index: targetHour,
        status: 'awaiting_accounts',
        transferencias,
        abandonos,
        tempo_medio_pausa: tempoMedioPausa,
        contas_abertas: null,
        is_dry_run: Boolean(options.dryRun),
        prompted_at: new Date().toISOString(),
        reminded_at: null,
        error_message: null,
      });

      const dryTag = options.dryRun ? '[TESTE] ' : '';
      const promptMsg =
        `${dryTag}Quantas contas a siscom abriu na última hora (${targetHour}h)? ` +
        `Me informe para eu enviar o hora a hora.\n` +
        `_(Coletado: ${transferencias} transf. | ${abandonos} aband. | ${pausaFmt} pausa/op)_`;

      await this.wa.sendControlMessage(promptMsg, config.notify_phone);
      console.log(`[orchestrator] Pergunta enviada (${config.notify_phone || 'self-chat'}) para ${targetHour}h.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[orchestrator] Erro na coleta das ${targetHour}h:`, msg);
      await upsertAutomationRun({
        record_date: dateStr,
        hour_index: targetHour,
        status: 'error',
        is_dry_run: Boolean(options.dryRun),
        error_message: msg,
      });
      if (this.wa.isConnected()) {
        const cfg = await getAutomationConfig().catch(() => null);
        await this.wa
          .sendControlMessage(`⚠️ Erro ao coletar dados HxH Siscom (${targetHour}h): ${msg}`, cfg?.notify_phone)
          .catch(() => {});
      }
    } finally {
      this.isCollecting = false;
    }
  }

  /**
   * Handles incoming messages in the configured control contact (or self-chat)
   * when a run is awaiting accounts count.
   */
  public async handleControlReply(text: string): Promise<void> {
    const { dateStr } = getNowInTimezone();
    const pending = await getPendingAwaitingRun(dateStr);
    if (!pending) return;

    const config = await getAutomationConfig();
    const contasAbertas = parseAccountsReply(text);
    if (contasAbertas === null) {
      await this.wa.sendControlMessage(
        `Não identifiquei o número de contas abertas para as ${pending.hour_index}h. ` +
          `Por favor, responda apenas com o número (ex: 0, 1, 2).`,
        config.notify_phone
      );
      return;
    }

    if (!pending.is_dry_run && !config.target_group_jid) {
      await this.wa.sendControlMessage(
        `⚠️ Nenhum grupo de destino está selecionado no Demands (Automação HxH). Selecione o grupo e responda o número novamente.`,
        config.notify_phone
      );
      return;
    }

    try {
      await upsertAutomationRun({
        record_date: pending.record_date,
        hour_index: pending.hour_index,
        status: 'sending',
        contas_abertas: contasAbertas,
        answered_at: new Date().toISOString(),
      });

      // 1. Sync into Demands Siscom Dashboard (both app_cloud_collections & siscom_daily_records)
      const updatedHourlyData = await syncHourlyToSiscomDashboard({
        userKey: config.user_key,
        recordDate: pending.record_date,
        hourIndex: pending.hour_index,
        transferencias: pending.transferencias,
        abandonos: pending.abandonos,
        contasAbertas,
        tempoMedioPausa: pending.tempo_medio_pausa ?? 0,
      });

      // 2. Render crisp mobile PNG card matching Demands (with dimensions + thumbnail)
      const img = await generateHourlyCardPng(updatedHourlyData);
      const caption = `SISCOM - ${pending.hour_index}h (${formatBrDate(pending.record_date)})`;

      // 3. Send PNG to target group (or configured notify contact / self-chat if dry-run)
      if (pending.is_dry_run) {
        const controlJid = await this.wa.resolveControlJid(config.notify_phone);
        await this.wa.sendImage(controlJid, img.buffer, `[TESTE] ${caption}`, img);
      } else {
        await this.wa.sendImage(config.target_group_jid!, img.buffer, caption, img);
      }

      // 4. Confirm in configured notify contact / self-chat
      const dryPrefix = pending.is_dry_run ? '[TESTE] ' : '';
      await this.wa.sendControlMessage(
        `${dryPrefix}Hora a hora Siscom enviado (${pending.hour_index}h)`,
        config.notify_phone
      );

      await upsertAutomationRun({
        record_date: pending.record_date,
        hour_index: pending.hour_index,
        status: 'sent',
        contas_abertas: contasAbertas,
        sent_at: new Date().toISOString(),
        error_message: null,
      });

      console.log(`[orchestrator] HxH ${pending.hour_index}h enviado com sucesso!`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('[orchestrator] Erro ao finalizar envio HxH:', msg);
      await upsertAutomationRun({
        record_date: pending.record_date,
        hour_index: pending.hour_index,
        status: 'error',
        error_message: msg,
      });
      await this.wa
        .sendControlMessage(`⚠️ Erro ao enviar HxH Siscom (${pending.hour_index}h): ${msg}`, config.notify_phone)
        .catch(() => {});
    }
  }

  /**
   * Allows completing a specific awaiting_accounts hour directly from the Demands web UI
   * (e.g., command `reply_accounts:13:2`), bypassing WhatsApp reply delivery issues.
   */
  public async submitManualAccounts(hourIndex: number, contasAbertas: number): Promise<void> {
    const { dateStr } = getNowInTimezone();
    const run = await getRunByDateAndHour(dateStr, hourIndex);
    if (!run) {
      console.warn(`[orchestrator] Nenhuma execução encontrada para ${dateStr} (${hourIndex}h).`);
      return;
    }
    const config = await getAutomationConfig();
    if (!run.is_dry_run && !config.target_group_jid) {
      throw new Error('Nenhum grupo de destino selecionado no Demands.');
    }

    await upsertAutomationRun({
      record_date: run.record_date,
      hour_index: run.hour_index,
      status: 'sending',
      contas_abertas: contasAbertas,
      answered_at: new Date().toISOString(),
    });

    const updatedHourlyData = await syncHourlyToSiscomDashboard({
      userKey: config.user_key,
      recordDate: run.record_date,
      hourIndex: run.hour_index,
      transferencias: run.transferencias,
      abandonos: run.abandonos,
      contasAbertas,
      tempoMedioPausa: run.tempo_medio_pausa ?? 0,
    });

    const img = await generateHourlyCardPng(updatedHourlyData);
    const caption = `SISCOM - ${run.hour_index}h (${formatBrDate(run.record_date)})`;

    if (run.is_dry_run) {
      const controlJid = await this.wa.resolveControlJid(config.notify_phone);
      await this.wa.sendImage(controlJid, img.buffer, `[TESTE] ${caption}`, img);
    } else {
      await this.wa.sendImage(config.target_group_jid!, img.buffer, caption, img);
    }

    const dryPrefix = run.is_dry_run ? '[TESTE] ' : '';
    await this.wa
      .sendControlMessage(`${dryPrefix}Hora a hora Siscom enviado (${run.hour_index}h)`, config.notify_phone)
      .catch(() => {});

    await upsertAutomationRun({
      record_date: run.record_date,
      hour_index: run.hour_index,
      status: 'sent',
      contas_abertas: contasAbertas,
      sent_at: new Date().toISOString(),
      error_message: null,
    });
    console.log(`[orchestrator] HxH ${run.hour_index}h enviado via painel Demands (contas=${contasAbertas})!`);
  }

  /**
   * Sends a gentle reminder if an awaiting run has not been answered after reminder_minutes.
   */
  public async checkPendingReminder(): Promise<void> {
    if (!this.wa.isConnected()) return;
    const config = await getAutomationConfig();
    const { dateStr } = getNowInTimezone();
    const pending = await getPendingAwaitingRun(dateStr);
    if (!pending || !pending.prompted_at || pending.reminded_at) return;

    const elapsedMinutes = (Date.now() - new Date(pending.prompted_at).getTime()) / 60000;
    const threshold = Math.max(5, config.reminder_minutes || 15);
    if (elapsedMinutes >= threshold) {
      await upsertAutomationRun({
        record_date: pending.record_date,
        hour_index: pending.hour_index,
        reminded_at: new Date().toISOString(),
      });
      await this.wa.sendControlMessage(
        `⏰ Lembrete: ainda aguardando o número de contas abertas da Siscom (${pending.hour_index}h) para enviar o hora a hora.`,
        config.notify_phone
      );
    }
  }
}
