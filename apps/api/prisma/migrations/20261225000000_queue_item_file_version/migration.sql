-- Record which version of its library file a queued print was added with, so a later slice, upload or
-- restore under the same name does not change what a waiting job prints.
--
-- The stored path names the bytes. A version number would not: deleting the current version gives its
-- number to the next upload.
--
-- Re-runnable (apps/api/the development notes): the column is guarded and only empty rows are filled. Rollback-safe:
-- an older build never reads it, and it is nullable, so its inserts stay valid. A row without it prints
-- the current file, as before. Jobs already waiting keep the file they would print today.
ALTER TABLE "QueueItem" ADD COLUMN IF NOT EXISTS "libraryFileStoredPath" TEXT;

UPDATE "QueueItem" AS item
SET "libraryFileStoredPath" = file."storedPath"
FROM "LibraryFile" AS file
WHERE file."id" = item."libraryFileId" AND item."libraryFileStoredPath" IS NULL;
