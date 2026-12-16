/**
 * Test-only helpers for running SQL migrations against a real, throwaway PostgreSQL database.
 *
 * The migration tests create a database on the same server the validation gate provisions, run
 * the checked-in SQL against it, and drop it afterwards. The one policy worth sharing is what
 * happens when no server is reachable: a targeted run skips, while full validation (which sets
 * `PRINTSTREAM_REQUIRE_TEST_DATABASE`) fails, so losing PostgreSQL can never turn a required
 * integration assertion into a green skip.
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { TestContext } from 'node:test'
import { Client } from 'pg'

/** A URL with its database name swapped for `dbName`. */
export function withDatabaseName(databaseUrl: string, dbName: string): string {
  const url = new URL(databaseUrl)
  url.pathname = `/${dbName}`
  return url.toString()
}

/** Swap whatever database a URL points at for the `postgres` maintenance DB. */
function toMaintenanceUrl(databaseUrl: string | undefined): string | undefined {
  if (!databaseUrl) return undefined
  return withDatabaseName(databaseUrl, 'postgres')
}

/** Whether a server answers at this URL within a short timeout. */
async function canConnect(databaseUrl: string): Promise<boolean> {
  const client = new Client({ connectionString: databaseUrl, connectionTimeoutMillis: 1500 })
  try {
    await client.connect()
    await client.query('SELECT 1')
    return true
  } catch {
    return false
  } finally {
    await client.end().catch(() => undefined)
  }
}

/**
 * A reachable administrator URL for creating throwaway databases, or undefined after skipping
 * the test. Fails instead of skipping under full validation (see the module header).
 *
 * @param options Overrides for testing this policy itself: the URL to try, whether a database is
 *   required, and how reachability is checked.
 */
export async function migrationTestAdminUrl(
  t: TestContext,
  options: {
    adminUrl?: string
    required?: boolean
    connect?: (databaseUrl: string) => Promise<boolean>
  } = {}
): Promise<string | undefined> {
  const adminUrl = options.adminUrl
    ?? process.env.TEST_ADMIN_DATABASE_URL
    ?? toMaintenanceUrl(process.env.DATABASE_URL)
  const connect = options.connect ?? canConnect
  if (adminUrl && await connect(adminUrl)) return adminUrl

  const reason = 'no reachable Postgres (set TEST_ADMIN_DATABASE_URL)'
  const required = options.required ?? process.env.PRINTSTREAM_REQUIRE_TEST_DATABASE === '1'
  if (required) {
    assert.fail(`Full validation requires the migration test database: ${reason}`)
  }

  t.skip(reason)
  return undefined
}

/**
 * Runs `body` against a new, empty PostgreSQL database, dropped afterwards whether `body`
 * passed or threw. Skips (or fails under full validation) when no server is reachable.
 *
 * `body` also gets the database's URL, for a test that opens a client of its own.
 *
 * @param namePrefix Start of the throwaway database's name, so a leftover is traceable to its test.
 */
export async function withThrowawayDatabase(
  t: TestContext,
  namePrefix: string,
  body: (target: Client, databaseUrl: string) => Promise<void>
): Promise<void> {
  const adminUrl = await migrationTestAdminUrl(t)
  if (!adminUrl) return
  const dbName = `${namePrefix}_${randomUUID().replace(/-/g, '')}`
  const admin = new Client({ connectionString: adminUrl })
  await admin.connect()
  await admin.query(`CREATE DATABASE "${dbName}"`)
  const databaseUrl = withDatabaseName(adminUrl, dbName)
  const target = new Client({ connectionString: databaseUrl })
  try {
    await target.connect()
    await body(target, databaseUrl)
  } finally {
    await target.end()
    await admin.query(`DROP DATABASE IF EXISTS "${dbName}"`)
    await admin.end()
  }
}
