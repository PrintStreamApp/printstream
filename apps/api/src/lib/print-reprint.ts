/**
 * Re-print orchestration for finished history jobs.
 *
 * Owns the per-kind branch that turns a finished `PrintJob` row back into a
 * fresh dispatch: it asserts the caller's per-kind permission (via the
 * supplied callback, so request coupling stays in the route), validates the
 * stored job details, evaluates plugin print guards, reconstructs the print
 * options, and dispatches through `startCalibrationJob` / `enqueueLibraryPrint`.
 *
 * The function returns a discriminated result describing the dispatch so the
 * route handler can write the audit-log annotation and HTTP response without
 * needing the orchestration internals. Two rejections are deliberately distinct:
 * a genuinely external job cannot be restarted at all, while a library job whose
 * retained copy was reclaimed is refused as unavailable. They used to collapse
 * into the first, which blamed the wrong thing.
 *
 * Print-start options come from `print-job-options.ts`, which the jobs DTO also
 * reads, so this path and the print dialog restore the same job identically. The
 * consent flags (`allow*`) are the exception and are never restored: see the note
 * at the call site.
 */
import { printFromLibrarySchema, text } from '@printstream/shared'
import type { PrintDispatchJob, PrintFromLibrary } from '@printstream/shared'
import { badRequest, conflict, notFound } from './http-error.js'
import { readRecordedPrintStartOptions, readRecordedSkippedInstances } from './print-job-options.js'
import { prisma } from './prisma.js'
import { printerManager } from './printer-manager.js'
import { printGuards } from './print-guards.js'
import { startCalibrationJob } from './calibration-jobs.js'
import { enqueueLibraryPrint } from './library-printing.js'

export type ReprintJobKind = 'file' | 'calibration' | 'external'

/** The stored history row a re-print is reconstructed from. */
export interface ReprintJobRow {
  id: string
  printerId: string
  sourceType: string | null
  fileId: string | null
  /** Original live library entity, distinct from the retained print snapshot. */
  sourceLibraryFileId?: string | null
  /** The preserved project and slice settings behind the print; what "Slice again" works from. */
  sourceProjectFileId?: string | null
  sliceSettingsJson?: string | null
  calibrationOption: number | null
  useAms: boolean | null
  bedLevel: boolean | null
  plate: number | null
  amsMapping: string | null
  /** Serialized print-start selection; see {@link readRecordedPrintStartOptions}. */
  printOptionsJson?: string | null
  /** Serialized instance ids skipped at start; see {@link readRecordedSkippedInstances}. */
  skippedInstanceIdsJson?: string | null
}

/**
 * The optional re-print overrides parsed from the request body. Mirrors
 * `printFromLibrarySchema` without `fileId`/`printerId`, all partial, plus an
 * optional `printerId` string.
 */
export type ReprintJobInput = Partial<Omit<PrintFromLibrary, 'fileId' | 'printerId'>> & {
  printerId?: string
}

interface CalibrationReprintResult {
  kind: 'calibration'
  /** The newly started calibration job id. */
  jobId: string
  printerId: string
  printerName: string
}

interface FileReprintResult {
  kind: 'file'
  job: PrintDispatchJob
}

export type ReprintResult = CalibrationReprintResult | FileReprintResult

/**
 * Maps a stored job's source type to its re-print kind.
 *
 * PROVENANCE only. Whether the artifact is still on hand is a separate question, answered by
 * `fileId`, and the two must not be folded together: a library job with no `fileId` used to
 * resolve to 'external', which made history label a print we dispatched "Started outside
 * PrintStream" and made the re-print route refuse it for a reason that was not true. A row
 * arrives here without a `fileId` when its retained snapshot was reclaimed, so it is a file job
 * with a MISSING file, never a foreign one. Callers that need the artifact check `fileId`.
 */
export function toPrintJobKind(sourceType: string | null | undefined): ReprintJobKind {
  if (sourceType === 'calibration') return 'calibration'
  if (sourceType === 'external') return 'external'
  return 'file'
}

/** Parse the persisted JSON AMS mapping back into a tray-index array. */
export function parseAmsMapping(value: string | null): number[] | null {
  if (!value) return null
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) && parsed.every((entry) => Number.isInteger(entry)) ? parsed : null
  } catch {
    return null
  }
}

/**
 * Rebuild the dispatch options for a re-print of `row`.
 *
 * Each knob resolves in one order: request override -> what the row RECORDED -> the schema
 * default. The middle step is the point: before it existed, an override-less re-print
 * dropped to the defaults and silently changed the print (issue #97: an Auto bed-leveling
 * job came back as On, and other options came back as their defaults). A field the row
 * never recorded is absent rather than guessed, which is what lets `??` chain straight
 * through to the schema.
 *
 * The six `allow*` consent flags are deliberately NOT restored: each means "I accept this
 * risk right now", so replaying one would re-grant a safety bypass nobody was shown. They
 * are not recorded on the row at all, so this cannot later regress into reading them.
 *
 * Pure, and exported for its tests: the option reconstruction is the whole behavior worth
 * pinning, and `reprintJobFromRow` around it is I/O.
 */
export function buildReprintOptions(
  row: ReprintJobRow,
  overrides: ReprintJobInput
): Omit<PrintFromLibrary, 'fileId'> {
  const recorded = readRecordedPrintStartOptions(row) ?? {}
  const printerId = overrides.printerId ?? row.printerId
  const plate = overrides.plate ?? row.plate ?? 1
  return printFromLibrarySchema.omit({ fileId: true }).parse({
    printerId,
    useAms: overrides.useAms ?? row.useAms ?? true,
    bedLevel: overrides.bedLevel ?? recorded.bedLevel,
    vibrationCompensation: overrides.vibrationCompensation ?? recorded.vibrationCompensation,
    flowCalibration: overrides.flowCalibration ?? recorded.flowCalibration,
    firstLayerInspection: overrides.firstLayerInspection ?? recorded.firstLayerInspection,
    timelapse: overrides.timelapse ?? recorded.timelapse,
    timelapseStorage: overrides.timelapseStorage ?? recorded.timelapseStorage,
    externalFilamentChangeAssist:
      overrides.externalFilamentChangeAssist ?? recorded.externalFilamentChangeAssist,
    filamentDynamicsCalibration: overrides.filamentDynamicsCalibration ?? recorded.filamentDynamicsCalibration,
    nozzleOffsetCalibration: overrides.nozzleOffsetCalibration ?? recorded.nozzleOffsetCalibration,
    allowIncompatibleFilament: overrides.allowIncompatibleFilament,
    allowPlateTypeMismatch: overrides.allowPlateTypeMismatch,
    allowPrinterModelMismatch: overrides.allowPrinterModelMismatch,
    allowFilamentTrackSwitchMismatch: overrides.allowFilamentTrackSwitchMismatch,
    allowInsufficientFilament: overrides.allowInsufficientFilament,
    allowBlacklistedFilament: overrides.allowBlacklistedFilament,
    currentPlateType: overrides.currentPlateType,
    currentNozzleDiameters: overrides.currentNozzleDiameters,
    plate,
    // `?? undefined`, not the raw parse: `amsMapping` is optional on the wire but NOT
    // nullable, so handing it an explicit null makes the whole parse throw. The browser
    // always sends its own mapping and so never hit this; an override-less API re-print of
    // a job that recorded no mapping did, and failed before it could dispatch.
    amsMapping: overrides.amsMapping ?? recordedAmsMappingFor(row, printerId) ?? undefined,
    ...reprintSkipSelection(row, overrides, plate)
  })
}

/**
 * Which objects a re-print leaves out.
 *
 * A request that names a selection (either field, even an empty one meaning "print every
 * object") is passed straight through: the print dialog offers object deselection on a re-print
 * too, and dropping it printed every object the user had unticked. A request that names neither
 * a selection nor a plate (an API re-print with no body) repeats what the job recorded, so
 * re-printing a plate printed with one object left out does not print them all.
 *
 * A request that names a plate but no selection prints every object. That is what a dialog from
 * before skips were recorded sends when everything is ticked, and a tab still running that build
 * must not skip objects its screen shows as ticked. The current dialog always sends both fields.
 */
function reprintSkipSelection(
  row: ReprintJobRow,
  overrides: ReprintJobInput,
  plate: number
): Pick<PrintFromLibrary, 'skipObjects' | 'skipInstances'> {
  if (overrides.skipObjects !== undefined || overrides.skipInstances !== undefined) {
    return { skipObjects: overrides.skipObjects, skipInstances: overrides.skipInstances }
  }
  // The recorded ids belong to the job's own plate; another plate starts with every object.
  if (overrides.plate !== undefined || plate !== row.plate) return {}
  const recorded = readRecordedSkippedInstances(row)
  return recorded ? { skipInstances: recorded } : {}
}

/**
 * The row's recorded tray mapping, but only when the re-print targets the printer that
 * recorded it.
 *
 * A mapping is a list of THAT printer's global tray indices, so it means nothing on another
 * machine: tray 2 on printer 1 may be an empty slot, a different material, or a unit that does
 * not exist on printer 2. Re-printing one history job onto several printers sends one request
 * per printer, and a target whose request carried no mapping of its own (the dialog sends none
 * when that printer reports no selectable trays) used to inherit printer 1's trays here. With
 * no mapping the dispatch falls back to the printer's own default, exactly as a fresh library
 * print does.
 */
function recordedAmsMappingFor(row: ReprintJobRow, targetPrinterId: string): number[] | null {
  if (targetPrinterId !== row.printerId) return null
  return parseAmsMapping(row.amsMapping)
}

/**
 * Re-dispatch a finished history job.
 *
 * `assertPermission` is invoked with the resolved job kind at the same point
 * the route previously asserted permission, before any per-kind validation or
 * side effect, so the caller can enforce request-scoped authorization. It
 * should throw on failure.
 */
export async function reprintJobFromRow(input: {
  row: ReprintJobRow
  overrides: ReprintJobInput
  workspaceId: string
  assertPermission: (kind: ReprintJobKind) => void
}): Promise<ReprintResult> {
  const { row, overrides, workspaceId, assertPermission } = input
  const jobKind = toPrintJobKind(row.sourceType)

  if (jobKind === 'calibration') {
    assertPermission(jobKind)
    if (row.calibrationOption == null) throw badRequest(text('error.reprint.calibration-details-missing-job'))

    const targetPrinterId = overrides.printerId ?? row.printerId
    const printer = await prisma.printer.findFirst({ where: { id: targetPrinterId, workspaceId } })
    if (!printer) throw notFound(text('error.reprint.printer-not-found'))
    if (!printerManager.getPrinter(printer.id)) throw badRequest(text('error.reprint.printer-not-connected-command-was'))

    const blocked = printGuards.evaluate({ printerId: printer.id, source: 'calibration' })
    if (blocked) throw conflict(blocked.reason ?? text('error.reprint.calibration-blocked-by-plugin'))

    const started = await startCalibrationJob({
      printerId: printer.id,
      printerName: printer.name,
      option: row.calibrationOption
    })
    if (!started) throw badRequest(text('error.reprint.printer-not-connected-command-was'))

    return {
      kind: 'calibration',
      jobId: started,
      printerId: printer.id,
      printerName: printer.name
    }
  }

  if (jobKind === 'file') {
    assertPermission(jobKind)
    // Reached when the retained copy was reclaimed. Says what is actually wrong: this used to
    // fall through to the external rejection, which blamed the wrong thing entirely.
    if (!row.fileId) throw badRequest(text('error.reprint.stored-copy-print-no-longer'))

    const restartOptions = buildReprintOptions(row, overrides)

    const job = await enqueueLibraryPrint({
      fileId: row.fileId,
      ...restartOptions
    }, workspaceId, {
      sourceLibraryFileId: row.sourceLibraryFileId,
      sourceProjectFileId: row.sourceProjectFileId ?? null,
      sliceSettingsJson: row.sliceSettingsJson ?? null
    })

    return { kind: 'file', job }
  }

  throw badRequest(text('error.reprint.externally-started-jobs-cannot-restarted'))
}
