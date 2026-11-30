-- Keep a failed calibration run's reason as catalog text (a key and its values) beside the English
-- `errorMessage`, so the calibration screens show it in the reader's language.
--
-- Additive and re-runnable (apps/api/the development notes): the nullable column is guarded, there is no
-- backfill, and rows written before it read as having no text, so the English is shown as before.
-- Rollback-safe: an older build never reads the column, and leaving it null is always valid.

ALTER TABLE "CalibrationRun" ADD COLUMN IF NOT EXISTS "errorText" JSONB;
