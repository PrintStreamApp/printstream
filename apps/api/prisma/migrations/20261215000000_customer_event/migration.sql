-- A permanent per-customer history of workspaces and licences, so the platform can say when each
-- was created, deleted or revoked after the workspace itself has been erased.
--
-- Re-runnable (apps/api/the development notes): every object is guarded, and the backfill skips any event that is
-- already there, whether an earlier run put it there or the app recorded it as it happened. Rollback-safe: an older build
-- never reads or writes the table.
CREATE TABLE IF NOT EXISTS "CustomerEvent" (
    "id" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "workspaceId" TEXT,
    "licenseId" TEXT,
    "subjectName" TEXT,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CustomerEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "CustomerEvent_customerId_occurredAt_idx" ON "CustomerEvent"("customerId", "occurredAt");
CREATE INDEX IF NOT EXISTS "CustomerEvent_workspaceId_idx" ON "CustomerEvent"("workspaceId");
CREATE INDEX IF NOT EXISTS "CustomerEvent_licenseId_idx" ON "CustomerEvent"("licenseId");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CustomerEvent_customerId_fkey') THEN
    ALTER TABLE "CustomerEvent" ADD CONSTRAINT "CustomerEvent_customerId_fkey"
      FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CustomerEvent_workspaceId_fkey') THEN
    ALTER TABLE "CustomerEvent" ADD CONSTRAINT "CustomerEvent_workspaceId_fkey"
      FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CustomerEvent_licenseId_fkey') THEN
    ALTER TABLE "CustomerEvent" ADD CONSTRAINT "CustomerEvent_licenseId_fkey"
      FOREIGN KEY ("licenseId") REFERENCES "License"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- Backfill: what the surviving records can still prove, and nothing guessed.
--
-- A thing can be deleted or revoked more than once, so for those "already there" means within a
-- minute of the same moment: the app stamps its event a moment away from the record's own date.

INSERT INTO "CustomerEvent" ("id", "customerId", "kind", "workspaceId", "subjectName", "occurredAt")
SELECT 'backfill-workspace-created-' || "id", "customerId", 'workspace-created', "id", "name", "createdAt"
FROM "Workspace" workspace WHERE "customerId" IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM "CustomerEvent" event
    WHERE event."kind" = 'workspace-created' AND event."workspaceId" = workspace."id"
  )
ON CONFLICT ("id") DO NOTHING;

INSERT INTO "CustomerEvent" ("id", "customerId", "kind", "workspaceId", "subjectName", "occurredAt")
SELECT 'backfill-workspace-deleted-' || "id", "customerId", 'workspace-deleted', "id", "name", "deletedAt"
FROM "Workspace" workspace WHERE "customerId" IS NOT NULL AND "deletedAt" IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM "CustomerEvent" event
    WHERE event."kind" = 'workspace-deleted' AND event."workspaceId" = workspace."id"
      AND event."occurredAt" BETWEEN workspace."deletedAt" - INTERVAL '1 minute' AND workspace."deletedAt" + INTERVAL '1 minute'
  )
ON CONFLICT ("id") DO NOTHING;

-- Workspaces erased already: the owner's delete request names both records in its audit path. Its
-- name is gone. A workspace that still exists is covered above, or was restored.
INSERT INTO "CustomerEvent" ("id", "customerId", "kind", "subjectName", "occurredAt")
SELECT 'backfill-audit-' || log."id", customer."id", 'workspace-deleted', NULL, log."createdAt"
FROM "AuditLog" log
JOIN "Customer" customer ON customer."id" = substring(log."requestPath" from '/customers/([^/?]+)/workspaces/')
WHERE log."action" = 'customer.workspace.delete'
  AND log."statusCode" < 400
  AND NOT EXISTS (
    SELECT 1 FROM "Workspace" workspace
    WHERE workspace."id" = substring(log."requestPath" from '/workspaces/([^/?]+)')
  )
  AND NOT EXISTS (
    SELECT 1 FROM "CustomerEvent" event
    WHERE event."kind" = 'workspace-deleted' AND event."customerId" = customer."id"
      AND event."occurredAt" BETWEEN log."createdAt" - INTERVAL '1 minute' AND log."createdAt" + INTERVAL '1 minute'
  )
ON CONFLICT ("id") DO NOTHING;

INSERT INTO "CustomerEvent" ("id", "customerId", "kind", "licenseId", "subjectName", "occurredAt")
SELECT 'backfill-license-issued-' || "id", "customerId", 'license-issued', "id", "name", "createdAt"
FROM "License" license WHERE "customerId" IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM "CustomerEvent" event
    WHERE event."kind" IN ('license-issued', 'license-claimed') AND event."licenseId" = license."id"
  )
ON CONFLICT ("id") DO NOTHING;

-- A revocation's date survives in one of two places: the operator's audit entry, or the end of the
-- subscription behind the key. A revoked key with neither gets no event rather than a made-up date.
INSERT INTO "CustomerEvent" ("id", "customerId", "kind", "licenseId", "subjectName", "occurredAt")
SELECT 'backfill-license-revoked-' || license."id", license."customerId", 'license-revoked', license."id", license."name",
  COALESCE(revocation."createdAt", subscription."canceledAt")
FROM "License" license
LEFT JOIN "SelfHostedSubscription" subscription ON subscription."licenseId" = license."id"
LEFT JOIN LATERAL (
  SELECT log."createdAt" FROM "AuditLog" log
  WHERE log."action" = 'platform.license.revoke' AND log."statusCode" < 400 AND log."resource" = 'license:' || license."id"
  ORDER BY log."createdAt" DESC LIMIT 1
) revocation ON TRUE
WHERE license."status" = 'revoked' AND license."customerId" IS NOT NULL
  AND COALESCE(revocation."createdAt", subscription."canceledAt") IS NOT NULL
  -- Any recorded revocation is better evidence than a date worked out here.
  AND NOT EXISTS (
    SELECT 1 FROM "CustomerEvent" event
    WHERE event."kind" = 'license-revoked' AND event."licenseId" = license."id"
  )
ON CONFLICT ("id") DO NOTHING;
