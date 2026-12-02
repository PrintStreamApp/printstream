/**
 * The migration that seeds a workspace's currency from its spool prices
 * (`20261130110000_spool_price_currency_seed`), run against a real PostgreSQL database after the
 * shipped `20261129100000_spool_price_currency` it follows.
 *
 * A workspace whose prices were all recorded in one non-USD code through the API must keep that
 * currency, so the filament manager's start-up relabel has nothing to change. Every other
 * workspace, and any workspace that already chose a currency, must be left as it was, and a
 * second run must change nothing.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import type { Client } from 'pg'
import { getWorkspaceCurrency } from '../../lib/general-settings.js'
import { withThrowawayDatabase } from '../../test-utils/migration-test-database.js'

/** One checked-in migration's SQL, by its folder name. */
function migrationSql(name: string): string {
  return readFileSync(fileURLToPath(new URL(`../../../prisma/migrations/${name}/migration.sql`, import.meta.url)), 'utf8')
}

const LABEL_SQL = migrationSql('20261129100000_spool_price_currency')
const SEED_SQL = migrationSql('20261130110000_spool_price_currency_seed')

test('a workspace priced in one non-USD code keeps it; every other workspace is left alone', async (t) => {
  await withThrowawayDatabase(t, 'printstream_currency_seed', async (target) => {
    // The two tables as they were before either migration, with only the columns they read.
    await target.query('CREATE TABLE "Setting" ("key" TEXT PRIMARY KEY, "value" TEXT NOT NULL)')
    await target.query(`CREATE TABLE "FilamentSpool" (
      "id" TEXT PRIMARY KEY, "workspaceId" TEXT NOT NULL, "costCents" INTEGER, "currency" TEXT)`)

    await target.query(`INSERT INTO "FilamentSpool" ("id", "workspaceId", "costCents", "currency") VALUES
      ('euro-1', 'euro', 2599, 'EUR'),
      ('euro-2', 'euro', 1999, ' eur '),
      ('euro-unpriced', 'euro', NULL, NULL),
      ('mixed-1', 'mixed', 2599, 'EUR'),
      ('mixed-2', 'mixed', 1999, 'GBP'),
      ('web-1', 'web', 2599, NULL),
      ('web-2', 'web', 1999, 'EUR'),
      ('dollars', 'dollars', 2599, 'USD'),
      ('chosen-1', 'chosen', 2599, 'EUR')`)
    // A workspace that already chose its currency (after a rollback-and-forward, say).
    await target.query(`INSERT INTO "Setting" ("key", "value") VALUES ('workspace:chosen:app:general:currency', 'CAD')`)

    await target.query(LABEL_SQL)
    await target.query(SEED_SQL)
    const afterFirstRun = await currencies(target)

    assert.deepEqual(afterFirstRun, {
      // All its prices in EUR (once spelling is normalized): the workspace is EUR.
      euro: 'EUR',
      // Two codes: no single currency is right, so it stays on the default.
      mixed: 'USD',
      // A price with no code was entered in the web, which only ever recorded USD.
      web: 'USD',
      dollars: 'USD',
      // A chosen currency is never overwritten.
      chosen: 'CAD'
    })

    await target.query(SEED_SQL)
    assert.deepEqual(await currencies(target), afterFirstRun)
    const settingRows = await target.query<{ count: string }>('SELECT COUNT(*) AS count FROM "Setting"')
    assert.equal(Number(settingRows.rows[0]!.count), 2, 'only the EUR workspace gained a setting')
  })
})

/** Each workspace's currency as the app reads it, through the app's own key and parser. */
async function currencies(client: Client): Promise<Record<string, string>> {
  const store = {
    findUnique: async ({ where }: { where: { key: string } }) => {
      const result = await client.query<{ value: string }>('SELECT "value" FROM "Setting" WHERE "key" = $1', [where.key])
      return result.rows[0] ?? null
    }
  }
  const workspaceIds = ['euro', 'mixed', 'web', 'dollars', 'chosen']
  const entries = await Promise.all(workspaceIds.map(async (workspaceId) => [workspaceId, await getWorkspaceCurrency(workspaceId, store)] as const))
  return Object.fromEntries(entries)
}
