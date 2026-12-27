/**
 * Persistence + DTO mapping for the print-queue plugin.
 *
 * Owns the `QueueItem` Prisma shape: the include used everywhere, the row -> DTO
 * mapper, the JSON-column parsers, and the add-time 3MF inspection that snapshots a
 * plate's required filaments so eligibility never re-inspects the file per listing.
 */
import {
  isDirectPrintableFileName,
  queuePrintOptionsSchema,
  queueRequiredFilamentFromPlate,
  queueRequiredFilamentSchema,
  type QueueItem as QueueItemDto,
  type QueueItemPlacement,
  type QueuePrintOptions,
  type QueueRequiredFilament,
  type QueueTargetKind,
  text
} from '@printstream/shared'
import type { LibraryFile, Prisma } from '@prisma/client'
import { z } from 'zod'
import { inspectBridgeLibraryThreeMf, resolveLibraryFileToLocalPath } from '../../lib/bridge-library-files.js'
import { badRequest, notFound } from '../../lib/http-error.js'
import { unhideSlicedOutput } from '../../lib/library-files.js'
import { getPrintSourceKind } from '../../lib/print-dispatcher.js'
import type { AnyPrismaClient } from '../../lib/prisma.js'
import { readPlateIndex } from '../../lib/three-mf.js'
import type { PluginLogger } from '../../plugin/types.js'

/**
 * Resolve the library file to queue from its id.
 *
 * Accepts a hidden slice-to-queue output and "keeps" it (un-hide) so it survives the
 * 24h unreferenced-slice cleanup and becomes a real queued artifact. Keeping may fold
 * the output into an existing same-name file, yielding a new surviving row id, so the
 * survivor is re-read. Looks up by explicit id (a hidden output is unreachable through
 * the visible-files scope) but rejects recycled (soft-deleted) files, non-slice hidden
 * transients, and anything that isn't a directly printable file.
 *
 * `deps.unhide` is injectable for tests; production uses the real keep path.
 */
export async function resolveQueueableLibraryFile(
  prisma: AnyPrismaClient,
  fileId: string,
  deps: { unhide: typeof unhideSlicedOutput } = { unhide: unhideSlicedOutput }
): Promise<LibraryFile> {
  let file = await prisma.libraryFile.findFirst({ where: { id: fileId, deletedAt: null } })
  if (!file) throw notFound(text('error.print-queue.library-file-not-found'))
  if (file.hidden) {
    if (file.origin !== 'slice') throw notFound(text('error.print-queue.library-file-not-found'))
    const kept = await deps.unhide(file.id)
    const survivor = await prisma.libraryFile.findUnique({ where: { id: kept.id } })
    if (!survivor) throw notFound(text('error.print-queue.library-file-not-found'))
    file = survivor
  }
  if (!isDirectPrintableFileName(file.name)) {
    throw badRequest(text('error.print-queue.only-gcode-gcode-3mf'))
  }
  return file
}

export const queueItemInclude = {
  libraryFile: { select: { id: true, name: true, ownerBridgeId: true, storedPath: true, versions: { select: { id: true, name: true, ownerBridgeId: true, storedPath: true } } } },
  targetPrinter: { select: { id: true, name: true } },
  lastPrinter: { select: { id: true, name: true } }
} satisfies Prisma.QueueItemInclude

export type QueueItemRow = Prisma.QueueItemGetPayload<{ include: typeof queueItemInclude }>

/** The file a queued item prints: its bytes, and the archived version holding them, if any. */
export interface QueuedFileSource {
  name: string
  ownerBridgeId: string | null
  storedPath: string
  /** Null while the library file still holds these bytes. */
  versionId: string | null
}

/**
 * The bytes an item was queued with. The library file may have been sliced, uploaded or restored over
 * since, which archives them as a version. Null when the file or that version is gone.
 */
export function resolveQueuedFileSource(row: Pick<QueueItemRow, 'libraryFile' | 'libraryFileStoredPath'>): QueuedFileSource | null {
  const file = row.libraryFile
  if (!file) return null
  if (!row.libraryFileStoredPath || row.libraryFileStoredPath === file.storedPath) {
    return { name: file.name, ownerBridgeId: file.ownerBridgeId, storedPath: file.storedPath, versionId: null }
  }
  const version = file.versions.find((entry) => entry.storedPath === row.libraryFileStoredPath)
  if (!version) return null
  return { name: version.name, ownerBridgeId: version.ownerBridgeId, storedPath: version.storedPath, versionId: version.id }
}

const requiredFilamentsArraySchema = z.array(queueRequiredFilamentSchema)

/** A 3MF index from either the bridge RPC or the local parser (structurally identical here). */
interface InspectedThreeMfIndex {
  plates: Array<{
    index: number
    name: string | null
    plateType: string | null
    nozzleSizes: string[]
    filaments: Array<{ id: number; filamentType: string | null; filamentName: string | null; color: string | null; usedGrams: number | null; nozzleId: number | null }>
  }>
  compatiblePrinterModels: string[]
  /** Extruders in the project's printer preset; absent or null from an older bridge's parser. */
  projectExtruderCount?: number | null
}

export interface InspectedQueuePlate {
  /** False only when a 3MF was readable but the requested plate index is absent. */
  plateExists: boolean
  plateName: string | null
  requiredFilaments: QueueRequiredFilament[]
  /** Printer models the file is compatible with (empty = no constraint / plain gcode). */
  compatibleModels: string[]
  /** Bed/plate type the plate was sliced for (e.g. "Textured PEI Plate"); null when unknown. */
  plateType: string | null
  /** Nozzle diameters the plate was sliced for (e.g. ["0.4"]); empty when unknown. */
  nozzleDiameters: string[]
  /**
   * Extruders in the file's printer preset, which tells the matcher a single-nozzle file apart
   * even when it names no known model (see `fileNozzleLayout`); null when unknown.
   */
  projectExtruderCount: number | null
}

/**
 * Backfill each filament's `usedGrams` and `nozzleId` from `source` (matched by filament id) when it
 * doesn't already carry them, and the nozzle size and flow it was sliced for where the source states
 * them. All are authoritative slice data tied to the filament SLOT, they
 * don't change when the user overrides a material's type/color/brand, so an explicit material
 * override (which omits them) gets them filled in from the inspected plate (or the prior stored row).
 */
export function withPlateSliceDataFrom(
  filaments: QueueRequiredFilament[],
  source: QueueRequiredFilament[]
): QueueRequiredFilament[] {
  const sourceById = new Map(source.map((filament) => [filament.id, filament]))
  return filaments.map((filament) => {
    const sliced = sourceById.get(filament.id)
    const nozzleDiameter = filament.nozzleDiameter ?? sliced?.nozzleDiameter
    const nozzleFlow = filament.nozzleFlow ?? sliced?.nozzleFlow
    return {
      ...filament,
      usedGrams: filament.usedGrams ?? sliced?.usedGrams ?? null,
      nozzleId: filament.nozzleId ?? sliced?.nozzleId ?? null,
      ...(nozzleDiameter ? { nozzleDiameter } : {}),
      ...(nozzleFlow ? { nozzleFlow } : {})
    }
  })
}

export function parseRequiredFilaments(json: string | null): QueueRequiredFilament[] {
  if (!json) return []
  try {
    const parsed = requiredFilamentsArraySchema.safeParse(JSON.parse(json))
    return parsed.success ? parsed.data : []
  } catch {
    return []
  }
}

export function parsePrintOptions(json: string | null): QueuePrintOptions {
  let raw: unknown = {}
  if (json) {
    try {
      raw = JSON.parse(json)
    } catch {
      raw = {}
    }
  }
  const parsed = queuePrintOptionsSchema.safeParse(raw)
  return parsed.success ? parsed.data : queuePrintOptionsSchema.parse({})
}

export function parseCompatibleModels(json: string | null): string[] {
  if (!json) return []
  try {
    const parsed = z.array(z.string()).safeParse(JSON.parse(json))
    return parsed.success ? parsed.data : []
  } catch {
    return []
  }
}

export function parseNozzleDiameters(json: string | null): string[] {
  if (!json) return []
  try {
    const parsed = z.array(z.string()).safeParse(JSON.parse(json))
    return parsed.success ? parsed.data : []
  } catch {
    return []
  }
}

export function parseAmsMapping(json: string | null): number[] | null {
  if (!json) return null
  try {
    const parsed = z.array(z.number().int()).safeParse(JSON.parse(json))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

// `mergeAmsMapping` (explicit slots win, `-1` falls back to the computed match) moved to
// `@printstream/shared` so the web dialogs layer user picks over auto-matches with the
// same precedence the dispatch uses. Re-exported for this plugin's existing importers.
export { mergeAmsMapping } from '@printstream/shared'

function normalizeStatus(value: string): QueueItemDto['status'] {
  switch (value) {
    case 'queued':
    case 'held':
    case 'dispatching':
    case 'printing':
    case 'done':
    case 'failed':
      return value
    default:
      return 'queued'
  }
}

function normalizeResult(value: string | null): QueueItemDto['lastResult'] {
  return value === 'success' || value === 'failed' || value === 'cancelled' ? value : null
}

export function toQueueItemDto(row: QueueItemRow): QueueItemDto {
  const source = resolveQueuedFileSource(row)
  return {
    id: row.id,
    libraryFileId: row.libraryFileId,
    libraryFileVersionId: source?.versionId ?? null,
    fileAvailable: source !== null,
    fileName: row.fileName,
    kind: row.kind === '3mf' ? '3mf' : 'gcode',
    plateIndex: row.plateIndex,
    plateName: row.plateName,
    quantity: row.quantity,
    completedCount: row.completedCount,
    pinned: row.pinned,
    remaining: Math.max(0, row.quantity - row.completedCount),
    sortKey: row.sortKey,
    target: {
      kind: row.targetKind as QueueTargetKind,
      printerId: row.targetPrinterId,
      model: row.targetModel
    },
    targetPrinterName: row.targetPrinter?.name ?? null,
    requiredFilaments: parseRequiredFilaments(row.requiredFilamentsJson),
    compatibleModels: parseCompatibleModels(row.compatibleModelsJson),
    projectExtruderCount: row.projectExtruderCount ?? null,
    plateType: row.plateType ?? null,
    nozzleDiameters: parseNozzleDiameters(row.nozzleDiametersJson),
    amsMapping: parseAmsMapping(row.amsMappingJson),
    options: parsePrintOptions(row.printOptionsJson),
    status: normalizeStatus(row.status),
    label: row.label,
    orderId: row.orderId,
    orderPrintId: row.orderPrintId,
    lastPrinterId: row.lastPrinterId,
    lastPrinterName: row.lastPrinter?.name ?? null,
    lastResult: normalizeResult(row.lastResult),
    lastDispatchedAt: row.lastDispatchedAt?.toISOString() ?? null,
    lastFinishedAt: row.lastFinishedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  }
}

/** Reduce a row to just what the shared matcher needs to place it on a printer. */
export function toQueueItemPlacement(row: Pick<QueueItemRow, 'targetKind' | 'targetPrinterId' | 'targetModel' | 'requiredFilamentsJson' | 'compatibleModelsJson' | 'projectExtruderCount' | 'nozzleDiametersJson'>): QueueItemPlacement {
  return {
    targetKind: row.targetKind as QueueTargetKind,
    targetPrinterId: row.targetPrinterId,
    targetModel: row.targetModel,
    requiredFilaments: parseRequiredFilaments(row.requiredFilamentsJson),
    compatibleModels: parseCompatibleModels(row.compatibleModelsJson),
    projectExtruderCount: row.projectExtruderCount,
    nozzleDiameters: parseNozzleDiameters(row.nozzleDiametersJson)
  }
}

/**
 * Inspect a plate at add time for its name and required filaments. Library files are
 * bridge-owned by default, so this goes through the same inspection path the UI uses
 * (bridge `library.inspect3mf`, with a local-copy fallback) rather than parsing on the
 * API filesystem. A plain `.gcode` (single plate, unknown materials) is always plate 1
 * with no constraint. A failed 3MF inspection is treated as readable-but-unconstrained
 * (plate assumed present) rather than blocking the add.
 */
export async function inspectQueuePlate(
  file: { name: string; ownerBridgeId: string | null; storedPath: string },
  plate: number,
  logger: PluginLogger
): Promise<InspectedQueuePlate> {
  if (getPrintSourceKind(file.name) !== '3mf') {
    return { plateExists: plate === 1, plateName: null, requiredFilaments: [], compatibleModels: [], plateType: null, nozzleDiameters: [], projectExtruderCount: null }
  }
  try {
    const index: InspectedThreeMfIndex = file.ownerBridgeId
      ? await inspectBridgeLibraryThreeMf(file)
      : await readPlateIndex(await resolveLibraryFileToLocalPath(file))
    const compatibleModels = index.compatiblePrinterModels ?? []
    const projectExtruderCount = index.projectExtruderCount ?? null
    const plateEntry = index.plates.find((entry) => entry.index === plate)
    if (!plateEntry) return { plateExists: false, plateName: null, requiredFilaments: [], compatibleModels, plateType: null, nozzleDiameters: [], projectExtruderCount }
    return {
      plateExists: true,
      plateName: plateEntry.name?.trim() || null,
      requiredFilaments: plateEntry.filaments.map(queueRequiredFilamentFromPlate),
      compatibleModels,
      plateType: plateEntry.plateType?.trim() || null,
      nozzleDiameters: plateEntry.nozzleSizes ?? [],
      projectExtruderCount
    }
  } catch (error) {
    logger.warn('Could not inspect 3MF for queued plate; treating as unconstrained', {
      libraryFileName: file.name,
      plate,
      error
    })
    return { plateExists: true, plateName: null, requiredFilaments: [], compatibleModels: [], plateType: null, nozzleDiameters: [], projectExtruderCount: null }
  }
}
