/**
 * Data-access helpers for filament spools and their consumption ledger.
 *
 * Every function takes an explicit `db` (the workspace-scoped request client or
 * `rootPrisma` for event/startup code) and `workspaceId`, and filters by workspace on
 * every operation, so the same path is correct in and out of a request context.
 * Single-row writes use `updateMany`/`deleteMany` with `{ id, workspaceId }` rather
 * than `update({ where: { id } })` so the workspace filter is enforced atomically.
 */
import type { Prisma } from '@prisma/client'
import type { AnyPrismaClient } from '../../lib/prisma.js'
import {
  buildFilamentUsageSlices,
  normalizeFilamentVendorLabel,
  type SpoolCreateInput,
  type SpoolUpdateInput,
  type SpoolAssignInput,
  type FilamentUsageSource,
  type FilamentUsageStats
} from '@printstream/shared'
import { serializeColors, type SpoolRowWithPrinter } from './dto.js'

const loadedPrinterInclude = { loadedPrinter: { select: { name: true, model: true } } }

export type ListSpoolsOptions = {
  includeArchived?: boolean
  includeDeleted?: boolean
}

export async function listSpoolRows(
  db: AnyPrismaClient,
  workspaceId: string,
  options: ListSpoolsOptions = {}
): Promise<SpoolRowWithPrinter[]> {
  const where: Prisma.FilamentSpoolWhereInput = { workspaceId }
  if (!options.includeDeleted) where.deletedAt = null
  if (!options.includeArchived) where.archivedAt = null
  return db.filamentSpool.findMany({
    where,
    include: loadedPrinterInclude,
    orderBy: [{ updatedAt: 'desc' }]
  }) as Promise<SpoolRowWithPrinter[]>
}

export async function getSpoolRow(
  db: AnyPrismaClient,
  workspaceId: string,
  id: string
): Promise<SpoolRowWithPrinter | null> {
  return db.filamentSpool.findFirst({
    where: { id, workspaceId },
    include: loadedPrinterInclude
  }) as Promise<SpoolRowWithPrinter | null>
}

/** Translate the shared writable shape into Prisma create/update data. */
function writableData(input: Partial<SpoolCreateInput>): Prisma.FilamentSpoolUncheckedUpdateInput {
  const data: Prisma.FilamentSpoolUncheckedUpdateInput = {}
  const assign = <K extends keyof typeof data>(key: K, value: (typeof data)[K] | undefined) => {
    if (value !== undefined) data[key] = value
  }
  // Canonical vendor spelling on the way in. A spool typed "Bambu Lab" and one auto-ingested from a
  // tray (where `resolveFilamentIdentity` yields "Bambu") are the same manufacturer, but a stored
  // spool's own brand OVERRIDES the derived one, so the two spellings coexisted in one inventory,
  // splitting the brand filter and labelling the same filament two ways across surfaces.
  assign('brand', input.brand ? normalizeFilamentVendorLabel(input.brand) || input.brand : input.brand ?? undefined)
  assign('filamentType', input.filamentType)
  assign('materialSubtype', input.materialSubtype ?? undefined)
  assign('colorName', input.colorName ?? undefined)
  assign('colorHex', input.colorHex ?? undefined)
  if (input.colors !== undefined) data.colorsJson = serializeColors(input.colors)
  assign('trayInfoIdx', input.trayInfoIdx ?? undefined)
  assign('bambuUuid', input.bambuUuid ?? undefined)
  // Explicit null must CLEAR the preset (revert to auto-match), so no `?? undefined` collapse.
  if (input.slicingPresetName !== undefined) data.slicingPresetName = input.slicingPresetName
  assign('serial', input.serial ?? undefined)
  // Explicit null clears provenance when a scanned product code is removed in the spool form.
  if (input.productCode !== undefined) data.productCode = input.productCode
  assign('nozzleTempMin', input.nozzleTempMin ?? undefined)
  assign('nozzleTempMax', input.nozzleTempMax ?? undefined)
  assign('diameterMm', input.diameterMm)
  assign('netWeightGrams', input.netWeightGrams)
  assign('spoolCoreGrams', input.spoolCoreGrams ?? undefined)
  assign('remainingGrams', input.remainingGrams)
  assign('remainSource', input.remainSource)
  if (input.purchasedAt !== undefined) data.purchasedAt = input.purchasedAt ? new Date(input.purchasedAt) : null
  assign('vendor', input.vendor ?? undefined)
  assign('notes', input.notes ?? undefined)
  return data
}

/**
 * The price columns a write should set. A price is always recorded in the workspace currency,
 * whatever currency a client sends (an older tab still sends 'USD'), so every priced spool in a
 * workspace carries its currency and a currency change can relabel them together. An explicit
 * null clears the price and its currency; an absent `costCents` leaves both untouched.
 */
export function spoolPriceData(
  costCents: number | null | undefined,
  workspaceCurrency: string
): Pick<Prisma.FilamentSpoolUncheckedUpdateInput, 'costCents' | 'currency'> {
  if (costCents === undefined) return {}
  if (costCents === null) return { costCents: null, currency: null }
  return { costCents, currency: workspaceCurrency }
}

/**
 * Create a spool. `workspaceCurrency` is the workspace's currency setting, stamped on the price
 * (see `spoolPriceData`).
 */
export async function createSpoolRow(
  db: AnyPrismaClient,
  workspaceId: string,
  input: SpoolCreateInput,
  workspaceCurrency: string
): Promise<SpoolRowWithPrinter> {
  const netWeightGrams = input.netWeightGrams ?? 1000
  const created = await db.filamentSpool.create({
    data: {
      ...(writableData(input) as Prisma.FilamentSpoolUncheckedCreateInput),
      ...(spoolPriceData(input.costCents, workspaceCurrency) as Pick<Prisma.FilamentSpoolUncheckedCreateInput, 'costCents' | 'currency'>),
      workspaceId,
      filamentType: input.filamentType,
      netWeightGrams,
      remainingGrams: input.remainingGrams ?? netWeightGrams,
      remainSource: input.remainSource ?? 'manual'
    },
    include: loadedPrinterInclude
  })
  return created as SpoolRowWithPrinter
}

/**
 * Update a spool, or return null when it is not in the workspace. `workspaceCurrency` is stamped
 * on a new price; a null price clears it (see `spoolPriceData`).
 */
export async function updateSpoolRow(
  db: AnyPrismaClient,
  workspaceId: string,
  id: string,
  input: SpoolUpdateInput,
  workspaceCurrency: string
): Promise<SpoolRowWithPrinter | null> {
  const data = { ...writableData(input), ...spoolPriceData(input.costCents, workspaceCurrency) }
  if (input.archived !== undefined) data.archivedAt = input.archived ? new Date() : null
  const result = await db.filamentSpool.updateMany({ where: { id, workspaceId }, data })
  if (result.count === 0) return null
  return getSpoolRow(db, workspaceId, id)
}

/**
 * Apply a manual quantity correction and append a `manual` ledger row. Returns
 * null when the spool is missing. `deltaGrams` is signed; `remainingGrams` sets
 * an absolute value (a weigh-in / refill).
 */
export async function adjustSpoolRow(
  db: AnyPrismaClient,
  workspaceId: string,
  id: string,
  input: { remainingGrams?: number; deltaGrams?: number; note?: string }
): Promise<SpoolRowWithPrinter | null> {
  const current = await getSpoolRow(db, workspaceId, id)
  if (!current) return null
  const next = input.remainingGrams != null
    ? input.remainingGrams
    : Math.max(0, current.remainingGrams + (input.deltaGrams ?? 0))
  const delta = next - current.remainingGrams
  await db.filamentSpool.updateMany({ where: { id, workspaceId }, data: { remainingGrams: next } })
  await recordUsage(db, workspaceId, id, { grams: -delta, source: 'manual', note: input.note ?? null })
  return getSpoolRow(db, workspaceId, id)
}

export async function assignSpoolRow(
  db: AnyPrismaClient,
  workspaceId: string,
  id: string,
  input: SpoolAssignInput
): Promise<SpoolRowWithPrinter | null> {
  const now = new Date()
  const result = await db.filamentSpool.updateMany({
    where: { id, workspaceId },
    data: {
      loadedPrinterId: input.printerId,
      loadedAmsId: input.amsId,
      loadedSlotId: input.slotId ?? null,
      loadedAt: now,
      lastSeenAt: now,
      archivedAt: null
    }
  })
  if (result.count === 0) return null
  return getSpoolRow(db, workspaceId, id)
}

export async function unassignSpoolRow(
  db: AnyPrismaClient,
  workspaceId: string,
  id: string
): Promise<SpoolRowWithPrinter | null> {
  const result = await db.filamentSpool.updateMany({
    where: { id, workspaceId },
    data: { loadedPrinterId: null, loadedAmsId: null, loadedSlotId: null, loadedAt: null }
  })
  if (result.count === 0) return null
  return getSpoolRow(db, workspaceId, id)
}

export async function recycleSpoolRow(db: AnyPrismaClient, workspaceId: string, id: string): Promise<boolean> {
  const result = await db.filamentSpool.updateMany({
    where: { id, workspaceId, deletedAt: null },
    data: { deletedAt: new Date(), loadedPrinterId: null, loadedAmsId: null, loadedSlotId: null, loadedAt: null }
  })
  return result.count > 0
}

export async function restoreSpoolRow(db: AnyPrismaClient, workspaceId: string, id: string): Promise<SpoolRowWithPrinter | null> {
  const result = await db.filamentSpool.updateMany({ where: { id, workspaceId }, data: { deletedAt: null } })
  if (result.count === 0) return null
  return getSpoolRow(db, workspaceId, id)
}

export async function deleteSpoolRow(db: AnyPrismaClient, workspaceId: string, id: string): Promise<boolean> {
  const result = await db.filamentSpool.deleteMany({ where: { id, workspaceId } })
  return result.count > 0
}

export async function listUsageRows(db: AnyPrismaClient, workspaceId: string, spoolId: string, limit = 200) {
  return db.filamentSpoolUsage.findMany({
    where: { workspaceId, spoolId },
    orderBy: { recordedAt: 'desc' },
    take: limit
  })
}

/** Fallback label for spools that have no brand recorded. */
const UNBRANDED_LABEL = 'Unbranded'

/** One filament-usage groupBy row: the grouped key field plus summed weights. */
type UsageGroupRow = {
  filamentType?: string
  brand?: string | null
  _sum: { netWeightGrams: number | null; remainingGrams: number | null }
}

/**
 * `groupBy` is not callable on the `AnyPrismaClient` union (its conditional
 * overloads don't unify), so bind it to a concrete signature for the two
 * filament-usage groupings: same workaround as `print-outcome-breakdown.ts`.
 */
type UsageGroupBy = (args: {
  by: ['filamentType'] | ['brand']
  where: Prisma.FilamentSpoolWhereInput
  _sum: { netWeightGrams: true; remainingGrams: true }
}) => Promise<UsageGroupRow[]>

/**
 * Aggregate filament *used* (net weight minus remaining, per spool) across the
 * workspace's inventory, grouped by filament type and by brand. Reads the
 * inventory delta rather than the consumption ledger so it counts both
 * printer-tracked (Bambu remain%) and per-job-tracked spools: the ledger has
 * no rows for the Bambu half. Recycled (soft-deleted) spools are excluded;
 * archived/used-up spools are kept so their past usage still counts. Slice
 * shaping is shared with the platform-wide aggregation via `buildFilamentUsageSlices`.
 */
export async function readFilamentUsageStats(
  db: AnyPrismaClient,
  workspaceId: string
): Promise<FilamentUsageStats> {
  const where: Prisma.FilamentSpoolWhereInput = { workspaceId, deletedAt: null }
  const groupBy = db.filamentSpool.groupBy as unknown as UsageGroupBy
  const [byTypeRows, byBrandRows] = await Promise.all([
    groupBy({ by: ['filamentType'], where, _sum: { netWeightGrams: true, remainingGrams: true } }),
    groupBy({ by: ['brand'], where, _sum: { netWeightGrams: true, remainingGrams: true } })
  ])

  const byType = buildFilamentUsageSlices(
    byTypeRows.map((row) => ({ label: row.filamentType, netWeightGrams: row._sum.netWeightGrams, remainingGrams: row._sum.remainingGrams })),
    'Unknown'
  )
  const byBrand = buildFilamentUsageSlices(
    byBrandRows.map((row) => ({ label: row.brand, netWeightGrams: row._sum.netWeightGrams, remainingGrams: row._sum.remainingGrams })),
    UNBRANDED_LABEL
  )
  const totalGramsUsed = byType.reduce((total, slice) => total + slice.gramsUsed, 0)
  return { totalGramsUsed, byType, byBrand }
}

/**
 * Identity of the spool currently loaded in a specific AMS slot, or `null` when
 * no tracked spool maps to it. Backs the shared slot-filament resolver so other
 * plugins (e.g. calibration) can tie work to the loaded spool without importing
 * this one. Most-recently-loaded row wins if more than one somehow claims a slot.
 */
export async function findLoadedSpoolIdentity(
  db: AnyPrismaClient,
  workspaceId: string,
  printerId: string,
  amsId: number,
  slotId: number | null
): Promise<{
  spoolId: string
  brand: string | null
  filamentType: string
  materialSubtype: string | null
  colorName: string | null
  remainingGrams: number | null
} | null> {
  const spool = await db.filamentSpool.findFirst({
    where: { workspaceId, loadedPrinterId: printerId, loadedAmsId: amsId, loadedSlotId: slotId, deletedAt: null },
    select: { id: true, brand: true, filamentType: true, materialSubtype: true, colorName: true, remainingGrams: true },
    orderBy: { loadedAt: 'desc' }
  })
  if (!spool) return null
  return {
    spoolId: spool.id,
    brand: spool.brand,
    filamentType: spool.filamentType,
    materialSubtype: spool.materialSubtype,
    colorName: spool.colorName,
    // The number the browser grades low-filament warnings with. See
    // `SlotFilamentIdentity.remainingGrams` for why a server-side guard needs it.
    remainingGrams: spool.remainingGrams
  }
}

/** Append a consumption-ledger row. Positive `grams` = filament consumed. */
export async function recordUsage(
  db: AnyPrismaClient,
  workspaceId: string,
  spoolId: string,
  entry: { grams: number; source: FilamentUsageSource; jobId?: string | null; note?: string | null }
): Promise<void> {
  await db.filamentSpoolUsage.create({
    data: {
      workspaceId,
      spoolId,
      grams: entry.grams,
      source: entry.source,
      jobId: entry.jobId ?? null,
      note: entry.note ?? null
    }
  })
}

/** Where a spool carries a price, the rows a currency change concerns. */
function pricedSpoolsWhere(workspaceId: string): Prisma.FilamentSpoolWhereInput {
  return { workspaceId, costCents: { not: null } }
}

/**
 * Bring every workspace's spool prices to its current currency, and return how many changed.
 * The settings write relabels prices through the priced-record registry, but only while this
 * plugin is active; a currency changed while it was off everywhere (or a price saved in the
 * instant a change committed) is repaired here when the plugin next starts. `readCurrency` is the
 * workspace currency by id (`getWorkspaceCurrency`).
 */
export async function reconcileSpoolPriceCurrencies(
  db: Pick<AnyPrismaClient, 'filamentSpool'>,
  readCurrency: (workspaceId: string) => Promise<string>
): Promise<number> {
  const workspaces = await db.filamentSpool.findMany({
    where: { costCents: { not: null } },
    distinct: ['workspaceId'],
    select: { workspaceId: true }
  })
  let changed = 0
  const failures: unknown[] = []
  for (const { workspaceId } of workspaces) {
    // One workspace's failure must not skip the rest; it is retried on the next start.
    try {
      changed += await relabelSpoolPrices(db, workspaceId, await readCurrency(workspaceId))
    } catch (error) {
      failures.push(error)
    }
  }
  if (failures.length > 0) throw new AggregateError(failures, `could not reconcile ${failures.length} workspace(s)`)
  return changed
}

/**
 * Spools with a price, recycled ones included, for the currency change confirmation. Counts the
 * same rows `relabelSpoolPrices` touches, so no relabel ever happens without the question.
 */
export async function countPricedSpools(db: Pick<AnyPrismaClient, 'filamentSpool'>, workspaceId: string): Promise<number> {
  return db.filamentSpool.count({ where: pricedSpoolsWhere(workspaceId) })
}

/**
 * Relabel every priced spool in the workspace, recycled ones included, as `currency`, amounts
 * unchanged. Only rows not already in that currency are touched (a null currency counts as
 * different, since Prisma's `not` skips nulls), so the returned count is what really changed.
 */
export async function relabelSpoolPrices(
  db: Pick<AnyPrismaClient, 'filamentSpool'>,
  workspaceId: string,
  currency: string
): Promise<number> {
  const result = await db.filamentSpool.updateMany({
    where: { ...pricedSpoolsWhere(workspaceId), OR: [{ currency: null }, { currency: { not: currency } }] },
    data: { currency }
  })
  return result.count
}
