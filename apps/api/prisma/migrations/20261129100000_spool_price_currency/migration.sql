-- Spool prices are recorded in the workspace currency, which reads as USD until someone chooses
-- one. Every price entered before the setting existed was shown with "$", so a price with no
-- currency is USD. Data only and safe to run again: each statement matches nothing once applied.
UPDATE "FilamentSpool" SET "currency" = 'USD' WHERE "costCents" IS NOT NULL AND "currency" IS NULL;

-- Codes are stored uppercase (ISO 4217); normalize any older client's spelling.
UPDATE "FilamentSpool" SET "currency" = UPPER(TRIM("currency")) WHERE "currency" IS NOT NULL AND "currency" <> UPPER(TRIM("currency"));

-- A cleared price must not keep a currency.
UPDATE "FilamentSpool" SET "currency" = NULL WHERE "costCents" IS NULL AND "currency" IS NOT NULL;
