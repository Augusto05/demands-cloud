-- ========================================================
-- DEMANDS - ADD PORTAL CREDENTIALS TO SISCOM AUTOMATION
-- Allows zero-.env standalone .exe / Mac app execution
-- ========================================================

ALTER TABLE public.siscom_automation_config
  ADD COLUMN IF NOT EXISTS sinergytech_url TEXT NOT NULL DEFAULT 'https://lemit.sinergytech.com.br/',
  ADD COLUMN IF NOT EXISTS sinergytech_user TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS sinergytech_pass TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS sinergytech_office TEXT NOT NULL DEFAULT 'siscom',
  ADD COLUMN IF NOT EXISTS lemitvox_url TEXT NOT NULL DEFAULT 'https://dial1.lemitvox.com.br/suite/dashboard_empresa.php',
  ADD COLUMN IF NOT EXISTS lemitvox_user TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS lemitvox_pass TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS lemitvox_campaign TEXT NOT NULL DEFAULT 'AGV',
  ADD COLUMN IF NOT EXISTS download_win_url TEXT,
  ADD COLUMN IF NOT EXISTS download_mac_url TEXT;
