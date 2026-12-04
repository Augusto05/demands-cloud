-- ========================================================
-- DEMANDS - SISCOM HxH AUTOMATION TABLES
-- Stores WhatsApp Web connection state, schedule config,
-- worker commands, and hourly execution history.
-- ========================================================

CREATE TABLE IF NOT EXISTS public.siscom_automation_config (
  id TEXT PRIMARY KEY DEFAULT 'default',
  user_key TEXT NOT NULL DEFAULT 'admin',
  enabled BOOLEAN NOT NULL DEFAULT false,
  whatsapp_status TEXT NOT NULL DEFAULT 'disconnected', -- disconnected | connecting | qr_pending | connected
  whatsapp_qr_code TEXT,
  whatsapp_phone TEXT,
  whatsapp_name TEXT,
  target_group_jid TEXT,
  target_group_name TEXT,
  available_groups JSONB NOT NULL DEFAULT '[]'::jsonb,
  schedule_start_hour INT NOT NULL DEFAULT 9,
  schedule_end_hour INT NOT NULL DEFAULT 18,
  minute_offset INT NOT NULL DEFAULT 15,
  reminder_minutes INT NOT NULL DEFAULT 15,
  worker_last_heartbeat TIMESTAMPTZ,
  pending_command TEXT, -- e.g. 'connect' | 'disconnect' | 'refresh_groups' | 'trigger_now' | 'trigger_hour:12'
  pending_command_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.siscom_automation_runs (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  record_date DATE NOT NULL,
  hour_index INT NOT NULL, -- 8 = 08h, 9 = 09h, ..., 17 = 17h
  hour_label TEXT NOT NULL, -- e.g. '08h - 09h'
  status TEXT NOT NULL DEFAULT 'scraping', -- scraping | awaiting_accounts | sending | sent | skipped_zero | error
  transferencias INT NOT NULL DEFAULT 0,
  abandonos INT NOT NULL DEFAULT 0,
  contas_abertas INT,
  is_dry_run BOOLEAN NOT NULL DEFAULT false,
  error_message TEXT,
  prompted_at TIMESTAMPTZ,
  reminded_at TIMESTAMPTZ,
  answered_at TIMESTAMPTZ,
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(record_date, hour_index)
);

-- Indexes for fast UI queries
CREATE INDEX IF NOT EXISTS idx_siscom_automation_runs_date
  ON public.siscom_automation_runs (record_date DESC, hour_index ASC);

CREATE INDEX IF NOT EXISTS idx_siscom_automation_runs_status
  ON public.siscom_automation_runs (status)
  WHERE status = 'awaiting_accounts';

-- Seed default configuration row
INSERT INTO public.siscom_automation_config (id, user_key)
VALUES ('default', 'admin')
ON CONFLICT (id) DO NOTHING;

-- RLS policies (matching project convention)
ALTER TABLE public.siscom_automation_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.siscom_automation_runs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public full access to siscom_automation_config" ON public.siscom_automation_config;
CREATE POLICY "Public full access to siscom_automation_config"
  ON public.siscom_automation_config FOR ALL
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS "Public full access to siscom_automation_runs" ON public.siscom_automation_runs;
CREATE POLICY "Public full access to siscom_automation_runs"
  ON public.siscom_automation_runs FOR ALL
  USING (true)
  WITH CHECK (true);

-- Enable Supabase Realtime for live QR code & run status updates in Demands UI
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND tablename = 'siscom_automation_config'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.siscom_automation_config;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND tablename = 'siscom_automation_runs'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.siscom_automation_runs;
  END IF;
END $$;
