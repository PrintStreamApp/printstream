-- Mark an order template's default variant with a flag instead of recognizing it by its English
-- name, so the name a new template's first variant gets can be in the workspace's language.
--
-- Re-runnable (apps/api/the development notes): the columns are guarded, and each backfill only sets rows that
-- still match and are not yet set, so a second run over the same data changes nothing.
-- Rollback-safe: an older build can read and write while the columns exist, because it never reads
-- them and their defaults keep its inserts valid.
--
-- Two limits, both only affecting whether an order's variant line shows: rows an older build
-- writes during a rollback are not repaired on the way forward, because the history row survives
-- and this backfill does not run again; and a rollback-and-forward that loses the history row runs
-- the backfill again, which can mark a later lone "Default" selection or a re-created first
-- "Default" variant that the newer build deliberately left unflagged.

ALTER TABLE "OrderTemplateVariant" ADD COLUMN IF NOT EXISTS "isDefault" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "OrderVariantSelection" ADD COLUMN IF NOT EXISTS "templateVariantIsDefault" BOOLEAN NOT NULL DEFAULT false;

-- A template's default variant is the one it was created with: its first variant, still named
-- exactly "Default". A first variant the workspace renamed is left alone, as is a later variant
-- someone named "Default", and a template that already has a default gets no second one.
UPDATE "OrderTemplateVariant" AS variant
SET "isDefault" = true
WHERE variant."name" = 'Default'
  AND variant."isDefault" = false
  AND variant."id" = (
    SELECT first."id"
    FROM "OrderTemplateVariant" AS first
    WHERE first."templateId" = variant."templateId"
    ORDER BY first."position" ASC, first."createdAt" ASC, first."id" ASC
    LIMIT 1
  )
  AND NOT EXISTS (
    SELECT 1
    FROM "OrderTemplateVariant" AS marked
    WHERE marked."templateId" = variant."templateId"
      AND marked."isDefault" = true
  );

-- Placed orders: the app hid the variant line when an order's only selection was named exactly
-- "Default" (and its quantity was 1, which the app still checks). Marking exactly those selections
-- keeps every existing order looking the way it did.
UPDATE "OrderVariantSelection" AS selection
SET "templateVariantIsDefault" = true
WHERE selection."templateVariantName" = 'Default'
  AND selection."templateVariantIsDefault" = false
  AND (
    SELECT count(*)
    FROM "OrderVariantSelection" AS sibling
    WHERE sibling."orderId" = selection."orderId"
  ) = 1;
