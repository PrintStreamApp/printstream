-- Keep a workspace's spool prices in the currency they were entered in.
--
-- Spool prices follow the workspace currency, and on start the filament manager relabels every
-- priced spool to it. Before the currency setting existed, a client using the API could record a
-- price in any code, so a workspace whose prices were all entered in, say, EUR would see them
-- relabelled as USD (the default) at its first start, amounts unchanged. Seeding the setting from
-- those prices first makes that start a no-op instead.
--
-- Only a workspace with no currency setting yet, whose priced spools (recycled ones included, as
-- the relabel counts them) all carry one code other than USD. A workspace with mixed codes is
-- left alone: no single currency is right for it, and the relabel brings it to USD as before.
-- A well-formed code the runtime does not know is stored but reads as USD, so those prices are
-- relabelled as before.
--
-- Data only and re-runnable (apps/api/the development notes): a workspace that already has the setting is
-- skipped, so a second run, or a database that already relabelled its prices, changes nothing.
-- Runs after `20261129100000_spool_price_currency`, which labels an unlabelled price USD.
INSERT INTO "Setting" ("key", "value")
SELECT 'workspace:' || spool."workspaceId" || ':app:general:currency', MIN(spool."currency")
FROM "FilamentSpool" AS spool
WHERE spool."costCents" IS NOT NULL
GROUP BY spool."workspaceId"
HAVING COUNT(*) = COUNT(spool."currency")
  AND COUNT(DISTINCT spool."currency") = 1
  AND MIN(spool."currency") <> 'USD'
  AND MIN(spool."currency") ~ '^[A-Z]{3}$'
ON CONFLICT ("key") DO NOTHING;
