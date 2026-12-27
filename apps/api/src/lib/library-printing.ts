/**
 * Shared library-print entrypoint.
 *
 * Core routes and plugins both need the same validation pipeline before
 * a library file is handed to the dispatcher: resolve the file on disk,
 * verify the target printer is connected, enforce plugin print guards,
 * and run plate/filament compatibility checks. Centralizing that logic
 * keeps new print entrypoints aligned with the existing library route.
 */
import type { LibraryFileVersion } from '@prisma/client'
import type { PrintDispatchJob, PrintFromLibrary } from '@printstream/shared'
import { printerModelSchema, text } from '@printstream/shared'
import { getPrintSourceKind, printDispatcher } from './print-dispatcher.js'
import { badRequest, conflict, HttpError, notFound } from './http-error.js'
import { isDirectPrintableFileName } from '@printstream/shared'
import { bridgeSessionManager } from './bridge-session-manager.js'
import { prisma } from './prisma.js'
import { printerManager } from './printer-manager.js'
import { readLibraryThreeMfIndex } from './library-three-mf.js'
import { printGuards } from './print-guards.js'
import { assertLibraryPrintCompatibilityForIndex, assertPrintTraysUsable } from './print-filament-compatibility.js'
import { printStartNeeds } from './print-start-checks.js'
import { ensureLibrarySnapshotRecord, type SnapshotLibraryFile } from './print-file-snapshots.js'
import { captureJobTags, readJobTagSnapshot } from './job-tag-snapshots.js'
import { visibleLibraryFilesWhere } from './library-visibility.js'

export interface LibraryPrintSource extends SnapshotLibraryFile {
  sourceTagSnapshotJson?: string | null
  fileId: string
  /** Explicit lineage for history reprints; undefined uses the dispatched library source. */
  sourceLibraryFileId?: string | null
  /**
   * Re-slice provenance carried onto the history row (see `DispatchJobState`). Read
   * from the file that is actually dispatched, which is not always the one asked for:
   * `resolveConnectedLibrarySource` can substitute a duplicate on a connected bridge,
   * and that copy has its own project link.
   */
  sourceProjectFileId: string | null
  sliceSettingsJson: string | null
}

interface LibraryFilePrintRow extends SnapshotLibraryFile {
  sourceTagSnapshotJson?: string | null
  fileId?: string
  workspaceId: string
  folderId: string | null
  hidden: boolean
  sourceProjectFileId?: string | null
  sliceSettingsJson?: string | null
}

/**
 * Where a history job's file came from. The job is the only record of it: what a re-print dispatches
 * is the job's print snapshot, which is shared by every print of the same bytes and so names no
 * library file, project or slice settings of its own.
 */
export type HistoryPrintLineage = Pick<
  LibraryPrintSource,
  'sourceLibraryFileId' | 'sourceProjectFileId' | 'sliceSettingsJson'
>

/** Dispatch a library file. A re-print passes the history job's `lineage` for the new job to keep. */
export async function enqueueLibraryPrint(
  input: PrintFromLibrary,
  workspaceId: string,
  lineage?: HistoryPrintLineage
): Promise<PrintDispatchJob> {
  const source = await resolveLibraryPrintSource(input.fileId, workspaceId)
  return enqueueLibraryPrintSource(input, lineage ? { ...source, ...lineage } : source)
}

/**
 * Resolve a library file id to a connected print source (preferring a connected duplicate when the
 * owning bridge is offline), or throw 'File not found'. Shared by real dispatch and dry-run validation.
 *
 * @param storedPath The bytes to print, when a caller recorded them earlier (the print queue). Once the
 *   file has been replaced they live on as an archived version, which is printed instead; when that
 *   version is gone too, this throws 'Version not found' rather than printing something else.
 */
export async function resolveLibraryPrintSource(
  fileId: string,
  workspaceId: string,
  storedPath?: string | null
): Promise<LibraryPrintSource> {
  const file = await prisma.libraryFile.findFirst({ where: { id: fileId, workspaceId } })
  if (!file) throw notFound(text('error.library.file-not-found'))
  if (!storedPath || storedPath === file.storedPath) return toLibraryPrintSource(await resolveConnectedLibrarySource(file))

  const version = await prisma.libraryFileVersion.findFirst({ where: { libraryFileId: fileId, workspaceId, storedPath } })
  if (!version) throw notFound(text('error.library.version-not-found'))
  return toLibraryVersionPrintSource(version)
}

/** An archived version as a print source. */
export function toLibraryVersionPrintSource(version: LibraryFileVersion): LibraryPrintSource {
  return {
    fileId: version.libraryFileId,
    id: version.id,
    workspaceId: version.workspaceId,
    name: version.name,
    ownerBridgeId: version.ownerBridgeId,
    storedPath: version.storedPath,
    sizeBytes: version.sizeBytes,
    kind: version.kind,
    snapshotKey: null,
    // An archived version has no preserved project of its own: the re-slice link is
    // recorded per sliced output, and this dispatches historical bytes instead.
    sourceTagSnapshotJson: version.sourceTagSnapshotJson ?? null,
    sourceProjectFileId: null,
    sliceSettingsJson: null
  }
}

/**
 * Run every pre-flight check a real Start runs, file resolved, source readable on the bridge, printable,
 * printer connected, print guards, and 3MF plate/filament compatibility, WITHOUT uploading or starting.
 * Throws the same HttpErrors `enqueueLibraryPrint` would (e.g. 'File missing on bridge'), so a "dry run"
 * surfaces exactly what a real Start would hit. Used by the print-queue dry-run/"Check" action.
 *
 * @param storedPath The bytes the print is pinned to; see {@link resolveLibraryPrintSource}.
 */
export async function validateLibraryPrint(
  input: PrintFromLibrary,
  workspaceId: string,
  storedPath?: string | null
): Promise<void> {
  await assertLibraryPrintSourceReady(input, await resolveLibraryPrintSource(input.fileId, workspaceId, storedPath))
}

async function resolveConnectedLibrarySource(file: LibraryFilePrintRow): Promise<LibraryFilePrintRow> {
  if (!file.ownerBridgeId || bridgeSessionManager.isConnected(file.ownerBridgeId)) return file

  const candidates = await prisma.libraryFile.findMany({
    where: visibleLibraryFilesWhere({
      workspaceId: file.workspaceId,
      folderId: file.folderId,
      name: file.name,
      kind: file.kind,
      ownerBridgeId: { not: null }
    }),
    orderBy: { uploadedAt: 'desc' }
  }) as LibraryFilePrintRow[]
  const connectedCandidates = candidates.filter((candidate) => {
    return candidate.id !== file.id
      && candidate.ownerBridgeId != null
      && bridgeSessionManager.isConnected(candidate.ownerBridgeId)
  })

  const connectedCandidate = connectedCandidates[0]
  if (connectedCandidates.length === 1 && connectedCandidate) return connectedCandidate

  const sameSizeCandidates = connectedCandidates.filter((candidate) => candidate.sizeBytes === file.sizeBytes)
  const sameSizeCandidate = sameSizeCandidates[0]
  if (sameSizeCandidates.length === 1 && sameSizeCandidate) return sameSizeCandidate

  return file
}

function toLibraryPrintSource(file: LibraryFilePrintRow): LibraryPrintSource {
  return {
    sourceTagSnapshotJson: file.sourceTagSnapshotJson ?? null,
    fileId: file.fileId ?? file.id,
    workspaceId: file.workspaceId,
    name: file.name,
    ownerBridgeId: file.ownerBridgeId,
    storedPath: file.storedPath,
    sizeBytes: file.sizeBytes,
    kind: file.kind,
    snapshotKey: file.snapshotKey,
    id: file.id,
    sourceProjectFileId: file.sourceProjectFileId ?? null,
    sliceSettingsJson: file.sliceSettingsJson ?? null
  }
}

/** A shared snapshot has no unique source; history reprints carry their recorded lineage explicitly. */
function resolveSourceLibraryFileId(source: LibraryPrintSource): string | null {
  if (source.sourceLibraryFileId !== undefined) return source.sourceLibraryFileId
  return source.snapshotKey ? null : source.fileId
}

export async function enqueueLibraryPrintSource(
  input: PrintFromLibrary,
  source: LibraryPrintSource
): Promise<PrintDispatchJob> {
  // Log pre-flight rejections: they abort BEFORE a dispatch job exists, so
  // nothing appears in the Jobs list and, if the client mishandles the 4xx,
  // the user sees a print that "silently never starts". This line is the only
  // server-side trace of why (self-hosted operators read it via docker logs).
  const { printer, index } = await assertLibraryPrintSourceReady(input, source).catch((error: unknown) => {
    console.warn(
      `[dispatch] pre-flight rejected for printer ${input.printerId} (${source.name}): ${(error as Error).message}`
    )
    throw error
  })

  try {
    const sourceLibraryFileId = resolveSourceLibraryFileId(source)
    const currentTags = await captureJobTags(prisma, source.workspaceId, {
      printerId: input.printerId,
      fileIds: sourceLibraryFileId ? [sourceLibraryFileId] : []
    })
    // Keep slice provenance even when the source project or slicing-history row is gone.
    const sourceTags = readJobTagSnapshot(source.sourceTagSnapshotJson).tags.filter((tag) => tag.entityKind === 'file')
    const tagSnapshot = [...sourceTags, ...currentTags.filter((tag) => !sourceTags.some((saved) => saved.id === tag.id))]
    const plateName = resolveRequestedPlateName(source.name, index, input.plate)
    const snapshot = await ensureLibrarySnapshotRecord({
      id: source.id,
      workspaceId: source.workspaceId,
      name: source.name,
      ownerBridgeId: source.ownerBridgeId,
      storedPath: source.storedPath,
      sizeBytes: source.sizeBytes,
      kind: source.kind,
      snapshotKey: source.snapshotKey
    })
    return await printDispatcher.enqueueSnapshotPrint({
      ...input,
      fileName: source.name,
      snapshot,
      // From the source, not the snapshot: the snapshot is content-deduped and may be
      // shared with an unrelated print of identical bytes, so it carries no project link.
      sourceLibraryFileId,
      tagSnapshot,
      sourceProjectFileId: source.sourceProjectFileId,
      sliceSettingsJson: source.sliceSettingsJson,
      plateName,
      isMultiPlate: index ? index.plates.length > 1 : true,
      startNeeds: printStartNeeds({
        printerModel: printer.model,
        index,
        plate: input.plate,
        amsMapping: input.amsMapping,
        isProject: index !== null,
        savedNozzleDiameters: input.currentNozzleDiameters
      })
    }, printer)
  } catch (error) {
    console.warn(
      `[dispatch] enqueue rejected for printer ${input.printerId} (${source.name}): ${(error as Error).message}`
    )
    if (error instanceof HttpError) throw error
    throw badRequest((error as Error).message || text('error.library.failed-enqueue-print'))
  }
}

/**
 * Every pre-flight check a print must pass before dispatch (everything except the snapshot record +
 * FTPS upload + MQTT start): printable name, printer connected, print guards, and, for a 3MF, that the
 * file is readable on the bridge plus plate/filament/nozzle compatibility. Throws on the first failure;
 * returns the printer row + parsed index for the caller to reuse.
 */
async function assertLibraryPrintSourceReady(input: PrintFromLibrary, source: LibraryPrintSource) {
  if (!isDirectPrintableFileName(source.name)) {
    throw badRequest(text('error.library.only-gcode-gcode-3mf-files'))
  }

  const printer = await prisma.printer.findFirst({ where: { id: input.printerId, workspaceId: source.workspaceId } })
  if (!printer) throw notFound(text('error.library.printer-not-found'))
  if (!printerManager.getPrinter(printer.id)) throw notFound(text('error.library.printer-not-found-not-connected'))

  const blocked = printGuards.evaluate({ printerId: printer.id, source: 'dispatch' })
  if (blocked) throw conflict(blocked.reason ?? text('error.library.print-blocked-by-plugin'))

  let index: Awaited<ReturnType<typeof readLibraryThreeMfIndex>> | null = null
  if (getPrintSourceKind(source.name) === '3mf') {
    try {
      index = await readLibraryThreeMfIndex(source)
    } catch {
      throw notFound(text('error.library.file-missing-on-bridge'))
    }

    const printerModel = printerModelSchema.safeParse(printer.model)
    await assertLibraryPrintCompatibilityForIndex(index, {
      workspaceId: source.workspaceId,
      printerId: printer.id,
      plate: input.plate,
      printerModel: printerModel.success ? printerModel.data : 'unknown',
      printerStatus: printerManager.getStatus(printer.id),
      amsMapping: input.amsMapping,
      allowIncompatibleFilament: input.allowIncompatibleFilament,
      allowPlateTypeMismatch: input.allowPlateTypeMismatch,
      allowPrinterModelMismatch: input.allowPrinterModelMismatch,
      allowFilamentTrackSwitchMismatch: input.allowFilamentTrackSwitchMismatch,
      allowInsufficientFilament: input.allowInsufficientFilament,
      allowBlacklistedFilament: input.allowBlacklistedFilament,
      currentPlateType: input.currentPlateType,
      currentNozzleDiameters: input.currentNozzleDiameters
    })
  } else {
    assertPrintTraysUsable(null, {
      plate: input.plate,
      printerModel: printerModelSchema.safeParse(printer.model).data ?? 'unknown',
      printerStatus: printerManager.getStatus(printer.id),
      amsMapping: input.amsMapping,
      isProject: false
    })
  }

  return { printer, index }
}

function resolveRequestedPlateName(
  fileName: string,
  index: Awaited<ReturnType<typeof readLibraryThreeMfIndex>> | null,
  plate: number
): string | null {
  if (getPrintSourceKind(fileName) !== '3mf') return null
  return index?.plates.find((entry) => entry.index === plate)?.name?.trim() || null
}
