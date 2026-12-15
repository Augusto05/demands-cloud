import { supabase, isSupabaseConfigured } from './supabaseClient';
import { getCurrentUsername } from './syncService';

export const DEFAULT_DOWNLOAD_WIN_URL =
  'https://github.com/Augusto05/demands-cloud/releases/download/automation-latest/Demands-Siscom-HxH-Windows.exe';
export const DEFAULT_DOWNLOAD_MAC_URL =
  'https://github.com/Augusto05/demands-cloud/releases/download/automation-latest/Demands-Siscom-HxH-Mac.zip';

export interface SiscomAutomationGroup {
  jid: string;
  name: string;
  participantsCount?: number;
}

export interface SiscomAutomationConfig {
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
  available_groups: SiscomAutomationGroup[];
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

export interface SiscomAutomationRun {
  id: string;
  user_key: string;
  record_date: string;
  hour_index: number;
  hour_label: string;
  status: 'scraping' | 'awaiting_accounts' | 'sending' | 'sent' | 'skipped_zero' | 'error';
  transferencias: number;
  abandonos: number;
  contas_abertas: number | null;
  tempo_medio_pausa?: number | null;
  is_dry_run: boolean;
  error_message: string | null;
  prompted_at: string | null;
  reminded_at: string | null;
  answered_at: string | null;
  sent_at: string | null;
  created_at: string;
  updated_at: string;
}

export function getAutomationUserKey(): string {
  return getCurrentUsername().trim().toLowerCase() || 'admin';
}

export function isWorkerOnline(heartbeatIso: string | null | undefined): boolean {
  if (!heartbeatIso) return false;
  const diffMs = Date.now() - new Date(heartbeatIso).getTime();
  return diffMs < 90_000; // Online if heartbeat received in last 90s
}

export async function fetchAutomationConfig(): Promise<SiscomAutomationConfig | null> {
  if (!supabase || !isSupabaseConfigured) return null;
  const userKey = getAutomationUserKey();

  const { data, error } = await supabase
    .from('siscom_automation_config')
    .select('*')
    .eq('id', userKey)
    .maybeSingle();

  if (error) {
    console.error('[siscomAutomationService] Erro ao buscar config:', error.message);
    return null;
  }

  if (!data) {
    // Create a clean, isolated configuration row for this user
    const { data: created, error: createErr } = await supabase
      .from('siscom_automation_config')
      .upsert({
        id: userKey,
        user_key: userKey,
        enabled: false,
        whatsapp_status: 'disconnected',
      })
      .select('*')
      .single();

    if (createErr) {
      console.error('[siscomAutomationService] Erro ao criar config do usuário:', createErr.message);
      return null;
    }
    return (created as SiscomAutomationConfig) || null;
  }

  return data as SiscomAutomationConfig;
}

export async function updateAutomationSettings(
  patch: Partial<
    Pick<
      SiscomAutomationConfig,
      | 'enabled'
      | 'notify_phone'
      | 'target_group_jid'
      | 'target_group_name'
      | 'schedule_start_hour'
      | 'schedule_end_hour'
      | 'minute_offset'
      | 'reminder_minutes'
      | 'sinergytech_url'
      | 'sinergytech_user'
      | 'sinergytech_pass'
      | 'sinergytech_office'
      | 'lemitvox_url'
      | 'lemitvox_user'
      | 'lemitvox_pass'
      | 'lemitvox_campaign'
    >
  >
): Promise<boolean> {
  if (!supabase || !isSupabaseConfigured) return false;
  const userKey = getAutomationUserKey();

  const { error } = await supabase
    .from('siscom_automation_config')
    .update({
      ...patch,
      updated_at: new Date().toISOString(),
    })
    .eq('id', userKey);

  if (error) {
    console.error('[siscomAutomationService] Erro ao salvar configurações:', error.message);
    return false;
  }
  return true;
}

export async function sendWorkerCommand(command: string): Promise<boolean> {
  if (!supabase || !isSupabaseConfigured) return false;
  const userKey = getAutomationUserKey();

  const { error } = await supabase
    .from('siscom_automation_config')
    .update({
      pending_command: command,
      pending_command_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq('id', userKey);

  if (error) {
    console.error('[siscomAutomationService] Erro ao enviar comando:', error.message);
    return false;
  }
  return true;
}

export async function fetchAutomationRuns(recordDate: string): Promise<SiscomAutomationRun[]> {
  if (!supabase || !isSupabaseConfigured) return [];
  const userKey = getAutomationUserKey();

  const { data, error } = await supabase
    .from('siscom_automation_runs')
    .select('*')
    .eq('user_key', userKey)
    .eq('record_date', recordDate)
    .order('hour_index', { ascending: true });

  if (error) {
    console.error('[siscomAutomationService] Erro ao buscar execuções:', error.message);
    return [];
  }
  return (data as SiscomAutomationRun[]) || [];
}

export function subscribeAutomationRealtime(callbacks: {
  onConfigChange: (config: SiscomAutomationConfig) => void;
  onRunsChange: () => void;
}): () => void {
  if (!supabase || !isSupabaseConfigured) return () => {};
  const userKey = getAutomationUserKey();

  const channel = supabase
    .channel(`demands_siscom_automation_ui_${userKey}`)
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'siscom_automation_config', filter: `id=eq.${userKey}` },
      (payload) => {
        if (payload.new && typeof payload.new === 'object') {
          callbacks.onConfigChange(payload.new as SiscomAutomationConfig);
        }
      }
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'siscom_automation_runs', filter: `user_key=eq.${userKey}` },
      () => {
        callbacks.onRunsChange();
      }
    )
    .subscribe();

  return () => {
    supabase?.removeChannel(channel);
  };
}
