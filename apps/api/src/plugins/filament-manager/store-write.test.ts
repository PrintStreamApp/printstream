/** Regression coverage for nullable spool fields that must remain clearable on update, and for spool prices. */
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { SPOOL_PRICE_MAX_CENTS } from '@printstream/shared'
import type { AnyPrismaClient } from '../../lib/prisma.js'
import { countPricedSpools, reconcileSpoolPriceCurrencies, relabelSpoolPrices, spoolPriceData, updateSpoolRow } from './store.js'

test('updateSpoolRow preserves an explicit null product code', async () => {
  let writtenData: Record<string, unknown> | null = null
  const db = {
    filamentSpool: {
      updateMany: async ({ data }: { data: Record<string, unknown> }) => {
        writtenData = data
        return { count: 1 }
      },
      findFirst: async () => null
    }
  } as unknown as AnyPrismaClient

  await updateSpoolRow(db, 'workspace-1', 'spool-1', { productCode: null }, 'USD')

  assert.deepEqual(writtenData, { productCode: null })
})

/** A fake client that records the data of the last spool update. */
function recordingDb(): { db: AnyPrismaClient; written: () => Record<string, unknown> | null } {
  let writtenData: Record<string, unknown> | null = null
  const db = {
    filamentSpool: {
      updateMany: async ({ data }: { data: Record<string, unknown> }) => {
        writtenData = data
        return { count: 1 }
      },
      findFirst: async () => null
    }
  } as unknown as AnyPrismaClient
  return { db, written: () => writtenData }
}

test('clearing a spool price clears the price and its currency', async () => {
  const { db, written } = recordingDb()
  await updateSpoolRow(db, 'workspace-1', 'spool-1', { costCents: null }, 'CAD')
  assert.deepEqual(written(), { costCents: null, currency: null })
})

test('a spool price is recorded in the workspace currency, whatever the client sends', async () => {
  const { db, written } = recordingDb()
  // An older tab still sends USD; the workspace is CAD.
  await updateSpoolRow(db, 'workspace-1', 'spool-1', { costCents: 2599, currency: 'USD' }, 'CAD')
  assert.deepEqual(written(), { costCents: 2599, currency: 'CAD' })
})

test('an update without a price leaves the price and currency alone', async () => {
  const { db, written } = recordingDb()
  await updateSpoolRow(db, 'workspace-1', 'spool-1', { notes: 'Dry first', currency: 'USD' }, 'CAD')
  assert.deepEqual(written(), { notes: 'Dry first' })
  assert.deepEqual(spoolPriceData(undefined, 'CAD'), {})
})

test('relabelling touches only priced spools in the workspace not already in the currency', async () => {
  let where: unknown = null
  let data: unknown = null
  const db = {
    filamentSpool: {
      updateMany: async (args: { where: unknown; data: unknown }) => {
        where = args.where
        data = args.data
        return { count: 3 }
      }
    }
  } as unknown as AnyPrismaClient

  assert.equal(await relabelSpoolPrices(db, 'workspace-1', 'CAD'), 3)
  assert.deepEqual(where, {
    workspaceId: 'workspace-1',
    costCents: { not: null },
    OR: [{ currency: null }, { currency: { not: 'CAD' } }]
  })
  assert.deepEqual(data, { currency: 'CAD' })
})

test('the priced-spool count covers the same spools a relabel does, recycled ones included', async () => {
  let where: unknown = null
  const db = {
    filamentSpool: {
      count: async (args: { where: unknown }) => {
        where = args.where
        return 2
      }
    }
  } as unknown as AnyPrismaClient

  assert.equal(await countPricedSpools(db, 'workspace-1'), 2)
  assert.deepEqual(where, { workspaceId: 'workspace-1', costCents: { not: null } })
})

test('on start, every workspace with priced spools is brought to its own currency', async () => {
  const relabels: Array<{ workspaceId: unknown; currency: unknown }> = []
  const db = {
    filamentSpool: {
      findMany: async () => [{ workspaceId: 'workspace-1' }, { workspaceId: 'workspace-2' }],
      updateMany: async (args: { where: { workspaceId: unknown }; data: { currency: unknown } }) => {
        relabels.push({ workspaceId: args.where.workspaceId, currency: args.data.currency })
        return { count: args.where.workspaceId === 'workspace-1' ? 2 : 0 }
      }
    }
  } as unknown as AnyPrismaClient
  const currencies: Record<string, string> = { 'workspace-1': 'CAD', 'workspace-2': 'USD' }

  assert.equal(await reconcileSpoolPriceCurrencies(db, async (workspaceId) => currencies[workspaceId]!), 2)
  assert.deepEqual(relabels, [
    { workspaceId: 'workspace-1', currency: 'CAD' },
    { workspaceId: 'workspace-2', currency: 'USD' }
  ])
})

test('the largest accepted spool price fits the price column', () => {
  // The cap is the column's own limit: a 32-bit integer. Widening the cap past it without
  // widening the column would turn a validated save into a database error.
  const schema = readFileSync(fileURLToPath(new URL('../../../prisma/schema.prisma', import.meta.url)), 'utf8')
  const spoolModel = /model FilamentSpool \{[\s\S]*?\n\}/.exec(schema)?.[0] ?? ''
  assert.match(spoolModel, /\n\s*costCents\s+Int\?/)
  assert.equal(SPOOL_PRICE_MAX_CENTS, 2 ** 31 - 1)
})
