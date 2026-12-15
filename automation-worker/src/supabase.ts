import { createClient } from '@supabase/supabase-js';
import { env, formatHourLabel, loadBoundUserKey } from './config.js';

export const supabase = createClient(env.supabaseUrl, env.supabaseKey, {
  auth: { persistSession: false },
});

function resolveUserKey(override?: string): string {
  return (override || loadBoundUserKey() || env.demandsUserKey || 'admin').trim().toLowerCase();
}

export interface AutomationConfig {
  id: string;
  user_key: string;
  enabled: boolean;
  whatsapp_status: 'disconnected' | 'connecting' | 'qr_pending' | 'connected';
  whatsapp_qr_code: string | null;
  whatsapp_phone: string | null;
  whatsapp_name: string | null;
  notify_phone?: string | null;
  target_group_jid: string | null;
  target_group_name: string | null;
  available_groups: Array<{ jid: string; name: string; participantsCount?: number }>;
  schedule_start_hour: number;
  schedule_end_hour: number;
  minute_offset: number;
  reminder_minutes: number;
  worker_last_heartbeat: string | null;
  pending_command: string | null;
  pending_command_at: string | null;
  sinergytech_url?: string | null;
  sinergytech_user?: string | null;
  sinergytech_pass?: string | null;
  sinergytech_office?: string | null;
  lemitvox_url?: string | null;
  lemitvox_user?: string | null;
  lemitvox_pass?: string | null;
  lemitvox_campaign?: string | null;
  download_win_url?: string | null;
  download_mac_url?: string | null;
  updated_at: string;
}

export interface AutomationRun {
  id: string;
  user_key: string;
  record_date: string;
  hour_index: number;
  hour_label: string;
  status: 'scraping' | 'awaiting_accounts' | 'sending' | 'sent' | 'skipped_zero' | 'error';
  transferencias: number;
  abandonos: number;
  tempo_medio_pausa?: number | null;
  contas_abertas: number | null;
  is_dry_run: boolean;
  error_message: string | null;
  prompted_at: string | null;
  reminded_at: string | null;
  answered_at: string | null;
  sent_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface SiscomHourlyItem {
  hourIndex: number;
  hourLabel: string;
  transferencias?: number;
  leadsIndicados?: number;
  contasAbertas: number;
  abandonos?: number;
  tempoMedioPausa?: number; // segundos
}

export interface SiscomDailyRecord {
  date: string;
  horasRodadas: number;
  totalTransferencias: number;
  leadsIndicados: number;
  contasAbertas: number;
  produtividadeMailing: number;
  improdutivos?: number;
  atritados: number;
  hourlyData?: SiscomHourlyItem[];
  updatedAt: string;
}

export interface SiscomStore {
  records: Record<string, SiscomDailyRecord>;
}

export async function findUnclaimedConnectRequest(): Promise<AutomationConfig | null> {
  const twoMinAgo = new Date(Date.now() - 120_000).toISOString();
  const { data, error } = await supabase
    .from('siscom_automation_config')
    .select('*')
    .eq('pending_command', 'connect')
    .gte('pending_command_at', twoMinAgo)
    .order('pending_command_at', { ascending: false })
    .limit(5);

  if (error || !data || data.length === 0) return null;
  // Prefer a row whose worker is not currently online elsewhere
  const now = Date.now();
  const unclaimed = (data as AutomationConfig[]).find(
    (row) => !row.worker_last_heartbeat || now - new Date(row.worker_last_heartbeat).getTime() > 90_000
  );
  return unclaimed || (data[0] as AutomationConfig);
}

export async function getAutomationConfig(userKeyOverride?: string): Promise<AutomationConfig> {
  const userKey = resolveUserKey(userKeyOverride);
  const { data, error } = await supabase
    .from('siscom_automation_config')
    .select('*')
    .eq('id', userKey)
    .maybeSingle();

  if (error || !data) {
    const { data: created, error: insertErr } = await supabase
      .from('siscom_automation_config')
      .upsert({ id: userKey, user_key: userKey })
      .select('*')
      .single();
    if (insertErr || !created) {
      throw new Error(`Erro ao carregar/criar siscom_automation_config (${userKey}): ${insertErr?.message}`);
    }
    return created as AutomationConfig;
  }

  return data as AutomationConfig;
}

export async function updateAutomationConfig(
  patch: Partial<Omit<AutomationConfig, 'id'>>,
  userKeyOverride?: string
): Promise<void> {
  const userKey = resolveUserKey(userKeyOverride);
  const { error } = await supabase
    .from('siscom_automation_config')
    .update({
      ...patch,
      updated_at: new Date().toISOString(),
    })
    .eq('id', userKey);

  if (error) {
    console.error(`[supabase] Erro ao atualizar siscom_automation_config (${userKey}):`, error.message);
  }
}

export async function upsertAutomationRun(
  run: Partial<AutomationRun> & { record_date: string; hour_index: number },
  userKeyOverride?: string
): Promise<AutomationRun> {
  const userKey = resolveUserKey(userKeyOverride);
  const payload = {
    user_key: userKey,
    hour_label: formatHourLabel(run.hour_index),
    ...run,
    updated_at: new Date().toISOString(),
  };

  const { data, error } = await supabase
    .from('siscom_automation_runs')
    .upsert(payload, { onConflict: 'user_key,record_date,hour_index' })
    .select('*')
    .single();

  if (error || !data) {
    throw new Error(`Erro ao salvar siscom_automation_runs: ${error?.message}`);
  }
  return data as AutomationRun;
}

export async function getPendingAwaitingRun(
  recordDate?: string,
  userKeyOverride?: string
): Promise<AutomationRun | null> {
  const userKey = resolveUserKey(userKeyOverride);
  let query = supabase
    .from('siscom_automation_runs')
    .select('*')
    .eq('user_key', userKey)
    .eq('status', 'awaiting_accounts')
    .order('prompted_at', { ascending: false })
    .limit(1);

  if (recordDate) {
    query = query.eq('record_date', recordDate);
  }

  const { data, error } = await query.maybeSingle();
  if (error) {
    console.error('[supabase] Erro ao buscar run pendente:', error.message);
    return null;
  }
  return (data as AutomationRun) || null;
}

export async function getRunByDateAndHour(
  recordDate: string,
  hourIndex: number,
  userKeyOverride?: string
): Promise<AutomationRun | null> {
  const userKey = resolveUserKey(userKeyOverride);
  const { data } = await supabase
    .from('siscom_automation_runs')
    .select('*')
    .eq('user_key', userKey)
    .eq('record_date', recordDate)
    .eq('hour_index', hourIndex)
    .maybeSingle();
  return (data as AutomationRun) || null;
}

/**
 * Merges a single hourly entry into both `app_cloud_collections` (`siscom_dashboard:<userKey>`)
 * and `siscom_daily_records`, returning the full updated `hourlyData` array for the day.
 */
export async function syncHourlyToSiscomDashboard(params: {
  userKey: string;
  recordDate: string;
  hourIndex: number;
  transferencias: number;
  abandonos: number;
  contasAbertas: number;
  tempoMedioPausa?: number;
}): Promise<SiscomHourlyItem[]> {
  const cleanUser = (params.userKey || env.demandsUserKey).trim().toLowerCase();
  const cloudKey = `siscom_dashboard:${cleanUser}`;

  // 1. Fetch existing store from app_cloud_collections
  const { data: collectionRow } = await supabase
    .from('app_cloud_collections')
    .select('data_json')
    .eq('key', cloudKey)
    .maybeSingle();

  let store: SiscomStore = { records: {} };
  if (collectionRow?.data_json) {
    const parsed =
      typeof collectionRow.data_json === 'string'
        ? JSON.parse(collectionRow.data_json)
        : collectionRow.data_json;
    if (parsed && typeof parsed.records === 'object' && parsed.records !== null) {
      store = parsed as SiscomStore;
    }
  }

  // Fallback to relational table if day not in collection
  let existingRecord: SiscomDailyRecord | undefined = store.records[params.recordDate];
  if (!existingRecord) {
    const { data: relRow } = await supabase
      .from('siscom_daily_records')
      .select('*')
      .eq('user_key', cleanUser)
      .eq('record_date', params.recordDate)
      .maybeSingle();

    if (relRow) {
      existingRecord = {
        date: params.recordDate,
        horasRodadas: Number(relRow.horas_rodadas || 0),
        totalTransferencias: Number(relRow.total_transferencias || 0),
        leadsIndicados: Number(relRow.leads_indicados || 0),
        contasAbertas: Number(relRow.contas_abertas || 0),
        produtividadeMailing: Number(relRow.produtividade_mailing || 0),
        improdutivos: Number(relRow.improdutivos || 0),
        atritados: Number(relRow.atritados || 0),
        hourlyData: Array.isArray(relRow.hourly_data) ? relRow.hourly_data : [],
        updatedAt: relRow.updated_at || new Date().toISOString(),
      };
    }
  }

  const currentHourly: SiscomHourlyItem[] = Array.isArray(existingRecord?.hourlyData)
    ? [...existingRecord.hourlyData]
    : [];

  // Normalize hourIndex matching Demands convention:
  // Demands displays 8h, 9h, 10h...; check if existing items use 8-based or 0-based hourIndex
  const hourLabel = formatHourLabel(params.hourIndex);
  const existingIdx = currentHourly.findIndex(
    (item) =>
      item.hourLabel === hourLabel ||
      item.hourLabel.startsWith(`${String(params.hourIndex).padStart(2, '0')}h`) ||
      item.hourLabel.startsWith(`${params.hourIndex}h`) ||
      item.hourIndex === params.hourIndex
  );

  const newItem: SiscomHourlyItem = {
    hourIndex: params.hourIndex,
    hourLabel,
    transferencias: params.transferencias,
    leadsIndicados: params.transferencias,
    contasAbertas: params.contasAbertas,
    abandonos: params.abandonos,
    ...(params.tempoMedioPausa !== undefined ? { tempoMedioPausa: params.tempoMedioPausa } : {}),
  };

  if (existingIdx >= 0) {
    currentHourly[existingIdx] = {
      ...currentHourly[existingIdx],
      ...newItem,
    };
  } else {
    currentHourly.push(newItem);
  }

  // Sort chronologically by extracted hour number
  const extractHour = (it: SiscomHourlyItem): number => {
    const m = it.hourLabel.match(/(\d{1,2})/);
    return m ? Number(m[1]) : it.hourIndex;
  };
  currentHourly.sort((a, b) => extractHour(a) - extractHour(b));

  // Recompute daily totals from hourlyData
  const sumTransf = currentHourly.reduce(
    (acc, it) => acc + (it.transferencias ?? it.leadsIndicados ?? 0),
    0
  );
  const sumContas = currentHourly.reduce((acc, it) => acc + (it.contasAbertas || 0), 0);
  const activeHours = currentHourly.filter(
    (it) => (it.transferencias ?? it.leadsIndicados ?? 0) > 0 || it.contasAbertas > 0 || (it.abandonos || 0) > 0
  ).length;

  const updatedRecord: SiscomDailyRecord = {
    date: params.recordDate,
    horasRodadas: Math.max(existingRecord?.horasRodadas || 0, activeHours),
    totalTransferencias: sumTransf,
    leadsIndicados: Math.max(existingRecord?.leadsIndicados || 0, sumTransf),
    contasAbertas: sumContas,
    produtividadeMailing: existingRecord?.produtividadeMailing || 0,
    improdutivos: existingRecord?.improdutivos || 0,
    atritados: existingRecord?.atritados || 0,
    hourlyData: currentHourly,
    updatedAt: new Date().toISOString(),
  };

  const updatedStore: SiscomStore = {
    records: {
      ...store.records,
      [params.recordDate]: updatedRecord,
    },
  };

  // 2. Persist to app_cloud_collections (real-time Demands UI sync)
  const { error: colErr } = await supabase.from('app_cloud_collections').upsert({
    key: cloudKey,
    data_json: updatedStore,
    updated_at: new Date().toISOString(),
  });
  if (colErr) {
    throw new Error(`Erro ao sincronizar app_cloud_collections: ${colErr.message}`);
  }

  // 3. Persist to relational table siscom_daily_records
  const { error: relErr } = await supabase.from('siscom_daily_records').upsert(
    {
      user_key: cleanUser,
      record_date: params.recordDate,
      horas_rodadas: updatedRecord.horasRodadas,
      total_transferencias: updatedRecord.totalTransferencias,
      leads_indicados: updatedRecord.leadsIndicados,
      contas_abertas: updatedRecord.contasAbertas,
      produtividade_mailing: updatedRecord.produtividadeMailing,
      improdutivos: updatedRecord.improdutivos || 0,
      atritados: updatedRecord.atritados,
      hourly_data: updatedRecord.hourlyData,
      updated_at: updatedRecord.updatedAt,
    },
    { onConflict: 'user_key,record_date' }
  );
  if (relErr) {
    console.warn('[supabase] Aviso ao sincronizar siscom_daily_records:', relErr.message);
  }

  return currentHourly;
}
