-- ========================================================
-- DEMANDS - PER-USER ISOLATION FOR SISCOM HxH AUTOMATION
-- Separates WhatsApp session, group, schedule, credentials,
-- and hourly execution history for each Demands username.
-- ========================================================

-- 1. Migrate legacy 'default' config row to its user_key (typically 'admin')
INSERT INTO public.siscom_automation_config (
  id, user_key, enabled, whatsapp_status, whatsapp_qr_code, whatsapp_phone, whatsapp_name,
  notify_phone, target_group_jid, target_group_name, available_groups,
  schedule_start_hour, schedule_end_hour, minute_offset, reminder_minutes,
  worker_last_heartbeat, pending_command, pending_command_at,
  sinergytech_url, sinergytech_user, sinergytech_pass, sinergytech_office,
  lemitvox_url, lemitvox_user, lemitvox_pass, lemitvox_campaign,
  download_win_url, download_mac_url, updated_at
)
SELECT
  LOWER(TRIM(user_key)), LOWER(TRIM(user_key)), enabled, whatsapp_status, whatsapp_qr_code, whatsapp_phone, whatsapp_name,
  notify_phone, target_group_jid, target_group_name, available_groups,
  schedule_start_hour, schedule_end_hour, minute_offset, reminder_minutes,
  worker_last_heartbeat, pending_command, pending_command_at,
  sinergytech_url, sinergytech_user, sinergytech_pass, sinergytech_office,
  lemitvox_url, lemitvox_user, lemitvox_pass, lemitvox_campaign,
  download_win_url, download_mac_url, updated_at
FROM public.siscom_automation_config
WHERE id = 'default'
ON CONFLICT (id) DO NOTHING;

DELETE FROM public.siscom_automation_config WHERE id = 'default';

-- 2. Add user_key to siscom_automation_runs and scope unique constraint per user
ALTER TABLE public.siscom_automation_runs
  ADD COLUMN IF NOT EXISTS user_key TEXT NOT NULL DEFAULT 'admin';

ALTER TABLE public.siscom_automation_runs
  DROP CONSTRAINT IF EXISTS siscom_automation_runs_record_date_hour_index_key;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'siscom_automation_runs_user_date_hour_key'
  ) THEN
    ALTER TABLE public.siscom_automation_runs
      ADD CONSTRAINT siscom_automation_runs_user_date_hour_key
      UNIQUE (user_key, record_date, hour_index);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_siscom_automation_runs_user_date
  ON public.siscom_automation_runs (user_key, record_date DESC, hour_index ASC);
