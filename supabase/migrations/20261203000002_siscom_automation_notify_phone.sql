-- ========================================================
-- DEMANDS - ADD CUSTOMIZABLE NOTIFY PHONE TO AUTOMATION
-- Allows sending account prompts, dry-run tests, and
-- confirmations to any chosen WhatsApp contact instead of
-- only self-chat. Empty/NULL falls back to self-chat.
-- ========================================================

ALTER TABLE public.siscom_automation_config
  ADD COLUMN IF NOT EXISTS notify_phone TEXT;
