-- Record the nozzle flow type a saved calibration is for, so a value measured on a High Flow nozzle
-- is not offered for a Standard one of the same size.
--
-- Re-runnable (apps/api/the development notes): the column is guarded. Rollback-safe: an older build never
-- reads it, and it is nullable, so its inserts stay valid. Results saved before this stay null,
-- which means any flow type, so they are offered exactly as they were.
ALTER TABLE "CalibrationResult" ADD COLUMN IF NOT EXISTS "nozzleFlow" TEXT;
