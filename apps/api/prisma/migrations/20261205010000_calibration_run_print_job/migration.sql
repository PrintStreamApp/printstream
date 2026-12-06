-- Record the print a calibration run dispatched, so a print finishing advances only the run it
-- belongs to rather than every printing run on that printer.
--
-- Re-runnable (apps/api/the development notes): the column is guarded. Rollback-safe: an older build never
-- reads it, and it is nullable, so its inserts stay valid. Runs printed before this stay null and
-- keep the old any-print-on-this-printer rule.
ALTER TABLE "CalibrationRun" ADD COLUMN IF NOT EXISTS "printJobId" TEXT;
