-- Record the exact PrintJob an order print dispatched, so result sync follows that job instead of
-- adopting the newest job with the same printer, file and plate (which let one order claim
-- another order's print, or a later library print).
--
-- Re-runnable (apps/api/the development notes): the column is guarded. Rollback-safe: an older build never
-- reads it, and it is nullable, so its inserts stay valid. Prints started before this stay null
-- and keep the content match, now limited to jobs no other order print holds.
ALTER TABLE "OrderPrint" ADD COLUMN IF NOT EXISTS "lastDispatchJobId" TEXT;
