/**
 * The migration that marks each order template's default variant with a flag
 * (`20261127000000_order_default_variant`), run against a real PostgreSQL database.
 *
 * The app used to recognize the default variant by its English name "Default". The backfill must
 * mark exactly what that rule meant, leave a variant a workspace already renamed alone, keep every
 * placed order looking the way it did, and change nothing when it runs a second time (a rollback
 * can leave the columns in place without the migration's history row).
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import type { Client } from 'pg'
import { withThrowawayDatabase } from '../../test-utils/migration-test-database.js'

const MIGRATION_SQL = readFileSync(
  fileURLToPath(new URL('../../../prisma/migrations/20261127000000_order_default_variant/migration.sql', import.meta.url)),
  'utf8'
)

/** Start of each throwaway database's name, so a leftover is traceable to this file. */
const DATABASE_PREFIX = 'printstream_order_default'

test('the default-variant backfill marks only what the old name rule meant, and a second run changes nothing', async (t) => {
  await withThrowawayDatabase(t, DATABASE_PREFIX, async (target) => {
    // The two tables as they were before the migration, with only the columns it reads.
    await target.query(`CREATE TABLE "OrderTemplateVariant" (
      "id" TEXT PRIMARY KEY, "templateId" TEXT NOT NULL, "name" TEXT NOT NULL,
      "position" INTEGER NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP)`)
    await target.query(`CREATE TABLE "OrderVariantSelection" (
      "id" TEXT PRIMARY KEY, "orderId" TEXT NOT NULL, "templateVariantName" TEXT NOT NULL,
      "quantity" INTEGER NOT NULL, "position" INTEGER NOT NULL)`)

    await target.query(`INSERT INTO "OrderTemplateVariant" ("id", "templateId", "name", "position") VALUES
      ('fresh-default', 'fresh', 'Default', 0),
      ('fresh-large', 'fresh', 'Large', 1),
      ('renamed-first', 'renamed', 'Standard', 0),
      ('late-small', 'late', 'Small', 0),
      ('late-default', 'late', 'Default', 1)`)
    await target.query(`INSERT INTO "OrderVariantSelection" ("id", "orderId", "templateVariantName", "quantity", "position") VALUES
      ('lone-default', 'order-lone', 'Default', 1, 0),
      ('lone-renamed', 'order-renamed', 'Standard', 1, 0),
      ('pair-default', 'order-pair', 'Default', 1, 0),
      ('pair-large', 'order-pair', 'Large', 1, 1)`)

    await target.query(MIGRATION_SQL)
    const variantsAfterFirstRun = await flaggedVariants(target)
    const selectionsAfterFirstRun = await flaggedSelections(target)

    // The first variant still named "Default" is the default; a renamed first variant and a later
    // variant someone named "Default" are not.
    assert.deepEqual(variantsAfterFirstRun, {
      'fresh-default': true,
      'fresh-large': false,
      'renamed-first': false,
      'late-small': false,
      'late-default': false
    })
    // Only an order whose single selection was named "Default" hid its variant line before.
    assert.deepEqual(selectionsAfterFirstRun, {
      'lone-default': true,
      'lone-renamed': false,
      'pair-default': false,
      'pair-large': false
    })

    await target.query(MIGRATION_SQL)
    assert.deepEqual(await flaggedVariants(target), variantsAfterFirstRun)
    assert.deepEqual(await flaggedSelections(target), selectionsAfterFirstRun)
  })
})

test('a template that already has a default does not get a second one from a first variant named "Default"', async (t) => {
  await withThrowawayDatabase(t, DATABASE_PREFIX, async (target) => {
    // The columns already exist (a rollback-and-forward), and this template's second variant is
    // its flagged default while its first variant happens to be named "Default".
    await createTablesWithFlags(target)
    await target.query(`INSERT INTO "OrderTemplateVariant" ("id", "templateId", "name", "position", "isDefault") VALUES
      ('guarded-first', 'guarded', 'Default', 0, false),
      ('guarded-second', 'guarded', 'Large', 1, true)`)

    await target.query(MIGRATION_SQL)

    assert.deepEqual(await flaggedVariants(target), {
      'guarded-first': false,
      'guarded-second': true
    })
  })
})

test('known re-run behavior: rows written between two runs that still match the old name rule are marked by the second run', async (t) => {
  await withThrowawayDatabase(t, DATABASE_PREFIX, async (target) => {
    await createTablesWithoutFlags(target)
    await target.query(MIGRATION_SQL)

    // Written by the newer build after the first run, deliberately unflagged: a lone selection of
    // a non-default variant named "Default", and a template whose first variant is named "Default"
    // but was not created as its default.
    await target.query(`INSERT INTO "OrderTemplateVariant" ("id", "templateId", "name", "position", "isDefault") VALUES
      ('later-first', 'later', 'Default', 0, false),
      ('later-second', 'later', 'Large', 1, false)`)
    await target.query(`INSERT INTO "OrderVariantSelection" ("id", "orderId", "templateVariantName", "quantity", "position", "templateVariantIsDefault") VALUES
      ('later-lone', 'order-later', 'Default', 1, 0, false)`)

    // A rollback-and-forward that lost the history row runs the backfill again. It cannot tell
    // "deliberately false" from "not yet backfilled", so it marks both, as the migration header
    // says. Only whether the variant line shows is affected.
    await target.query(MIGRATION_SQL)

    assert.deepEqual(await flaggedVariants(target), {
      'later-first': true,
      'later-second': false
    })
    assert.deepEqual(await flaggedSelections(target), { 'later-lone': true })
  })
})

/** The two tables as they were before the migration, with only the columns it reads. */
async function createTablesWithoutFlags(client: Client): Promise<void> {
  await client.query(`CREATE TABLE "OrderTemplateVariant" (
    "id" TEXT PRIMARY KEY, "templateId" TEXT NOT NULL, "name" TEXT NOT NULL,
    "position" INTEGER NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP)`)
  await client.query(`CREATE TABLE "OrderVariantSelection" (
    "id" TEXT PRIMARY KEY, "orderId" TEXT NOT NULL, "templateVariantName" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL, "position" INTEGER NOT NULL)`)
}

/** The two tables with the migration's columns already present, as after a rollback. */
async function createTablesWithFlags(client: Client): Promise<void> {
  await createTablesWithoutFlags(client)
  await client.query('ALTER TABLE "OrderTemplateVariant" ADD COLUMN "isDefault" BOOLEAN NOT NULL DEFAULT false')
  await client.query('ALTER TABLE "OrderVariantSelection" ADD COLUMN "templateVariantIsDefault" BOOLEAN NOT NULL DEFAULT false')
}

/** Each template variant's `isDefault`, by id. */
async function flaggedVariants(client: Client): Promise<Record<string, boolean>> {
  const result = await client.query<{ id: string; isDefault: boolean }>('SELECT "id", "isDefault" FROM "OrderTemplateVariant" ORDER BY "id"')
  return Object.fromEntries(result.rows.map((row) => [row.id, row.isDefault]))
}

/** Each order selection's `templateVariantIsDefault`, by id. */
async function flaggedSelections(client: Client): Promise<Record<string, boolean>> {
  const result = await client.query<{ id: string; templateVariantIsDefault: boolean }>(
    'SELECT "id", "templateVariantIsDefault" FROM "OrderVariantSelection" ORDER BY "id"'
  )
  return Object.fromEntries(result.rows.map((row) => [row.id, row.templateVariantIsDefault]))
}
