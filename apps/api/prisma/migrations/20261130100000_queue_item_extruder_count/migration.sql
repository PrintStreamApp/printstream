-- Record the extruder count of a queued file's printer preset, so the queue matcher can apply the
-- right-nozzle rule to a single-nozzle file even when it names no known printer model.
--
-- Re-runnable (apps/api/the development notes): the column is guarded. Rollback-safe: an older build never
-- reads it, and it is nullable, so its inserts stay valid. Rows queued before this stay null and
-- fall back to their compatible-model list.
ALTER TABLE "QueueItem" ADD COLUMN IF NOT EXISTS "projectExtruderCount" INTEGER;
