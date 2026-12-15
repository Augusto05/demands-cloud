-- ========================================================
-- DEMANDS - ADD TEMPO_MEDIO_PAUSA (SECONDS) TO HxH RUNS
-- Stores average operator pause time per hour (including lunch)
-- for operators actively answering in the configured campaign.
-- ========================================================

ALTER TABLE public.siscom_automation_runs
  ADD COLUMN IF NOT EXISTS tempo_medio_pausa INT DEFAULT 0;
