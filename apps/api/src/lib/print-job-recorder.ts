/**
 * Owns the `PrintJob` history table: creating, updating, and finalizing rows as
 * prints move through their lifecycle. This is the ONLY module that writes
 * `PrintJob`; the `/api/jobs` routes only read and prune.
 *
 * Two origins converge on the same rows:
 * - PrintStream-initiated prints reserve a row up front via
 *   `reserveTrackedPrintJobStart` / `startTrackedPrintJob` (called by the
 *   dispatcher and the printers/library/calibration routes), carrying rich
 *   metadata (library file, plate, AMS mapping) for display + reprint.
 * - Externally started prints are discovered by the printer manager: the
 *   `status`/`job.started` event handlers here create a `sourceType:'external'`
 *   row with whatever the printer reports.
 *
 * Correlation is by task id. The printer's `taskId` is the durable key that
 * ties a reserved row to the job the printer actually reports running; the
 * `activeJobs`/`activeJobTaskIds` maps and `resolvePrintJobIdByTaskId` reconcile
 * a live status update back to its row. A reserved row starts `result:'unknown'`
 * until a finish event resolves it to success/failed/cancelled.
 *
 * A reserved row the printer never confirmed has no task id yet. Two rules keep it from
 * being confused with another print: a print first seen after the start grace is recorded
 * on it only when the printer reports that start's exact archive, soon after
 * (`adoptLateTrackedStart`); and a terminal status matched to no row by task id gives it a
 * result only with the same evidence (`terminalStatusDescribesRow`), else `unknown`.
 *
 * All persistence uses `rootPrisma`: recording runs from event-bus handlers
 * outside any workspace request context, and the workspace is resolved from the
 * printer row. Metadata-column writes tolerate a DB still missing the newest
 * columns (logged, then retried without them) so recording never blocks a print.
 */
import { linkPrintJobFaults } from './printer-fault-recorder.js'
import { capturePrintJobTags } from './print-job-tag-capture.js'
import { withOptionalPrintSource } from './print-job-source-link.js'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import type { PendingPrintJobSource } from './pending-print-job-source.js'
import { buildPlateGcodeFileHint, fallbackPlateNumber, inferObservedPrintPlateIndex, type PrinterStatus } from '@printstream/shared'
import { persistHistoryThumbnailFromLibrary } from './job-history-thumbnail-source.js'
import { printerEvents } from './printer-events.js'
import { printerManager } from './printer-manager.js'
import { rootPrisma } from './prisma.js'
import { isMissingColumnError } from './prisma-errors.js'
import { serializeRecordedPrintStartOptions, serializeRecordedSkippedInstances } from './print-job-options.js'
import { ensurePrintJobSnapshot } from './print-job-snapshots.js'
import { readLibraryThreeMfPlateDetails } from './library-three-mf.js'
import { resolvePrinterCoverPath } from './printer-cover-source.js'
import { recordFinishedPrinterStats } from './printer-stats.js'
import { readPrinterStorageThreeMfIndex } from './printer-storage-3mf.js'
import { broadcastJobsChanged } from './ws-resource-events.js'
import { normalizeActivePrintTaskId } from './active-print-task.js'
import { isMetadataPlateGcodePath, normalizeExactPrinterFilePath } from './printer-file-path.js'
import {
  assignPendingDispatchedPrintSourceTask,
  clearDispatchedPrintSource,
  clearPendingDispatchedPrintSource,
  reassignDispatchedPrintSourceTask
} from './dispatched-print-source-cache.js'
import { clearPendingPrintJobSource, peekPendingPrintJobSource, registerPendingPrintJobSource } from './pending-print-job-source.js'
import { visibleLibraryFilesWhere } from './library-visibility.js'

let printJobSnapshotEnsurer: typeof ensurePrintJobSnapshot = ensurePrintJobSnapshot

const activeJobs = new Map<string, string>()
const activeJobTaskIds = new Map<string, string | null>()
const activeJobPrinterFilePaths = new Map<string, string | null>()
const supersededActiveJobs = new Map<string, {
  jobId: string
  taskId: string | null
  printerFilePath: string | null
}>()
const externalJobActivations = new Map<string, Promise<string | null>>()
const pendingTrackedJobActivations = new Map<string, Promise<string | null>>()
const trackedStartGraceUntil = new Map<string, number>()
const delayedThumbnailPersists = new Set<ReturnType<typeof setTimeout>>()
const PRINT_JOB_THUMBNAIL_PERSIST_DELAY_MS = 10_000
const TRACKED_START_GRACE_MS = 60_000
/**
 * How long after a PrintStream start was reserved the printer may still pick it up and have
 * the print recorded on that start's own row (see {@link readAdoptableTrackedStart}). Order
 * prints stop waiting for such a pickup once it has passed. Equal to how long the dispatcher
 * keeps a post-start object skip armed (`POST_START_SKIP_TIMEOUT_MS`), so a start adopted in
 * the same server process still has its deselected objects skipped; after a restart that
 * in-memory hook is gone and the pickup prints every object.
 */
export const LATE_START_ADOPTION_WINDOW_MS = 30 * 60_000
let started = false

interface PrintJobStartRecord {
  id: string
  jobName: string
}

interface UnfinishedPrintJobRow {
  id: string
  printerId: string
  taskId: string | null
  jobName: string
  printerFilePath: string | null
  sourceType: string
  fileId: string | null
  thumbnailPath: string | null
  startedAt: Date
}

interface ObservedLibraryFileMatch {
  id: string
  name: string
  storedPath: string
  sizeBytes: number
  kind: string
}

function emitRecordedJobStarted(event: { jobId: string; printerId: string; jobName: string }): void {
  const printer = printerManager.getPrinter(event.printerId)
  if (!printer) return
  printerEvents.emit('print-job.started', {
    jobId: event.jobId,
    printer,
    jobName: event.jobName
  })
}

function emitRecordedJobFinished(event: {
  jobId: string
  printerId: string
  jobName: string
  result: 'success' | 'failed' | 'cancelled'
  snapshotPath: string | null
}): void {
  const printer = printerManager.getPrinter(event.printerId)
  if (!printer) return
  printerEvents.emit('print-job.finished', {
    jobId: event.jobId,
    printer,
    jobName: event.jobName,
    result: event.result,
    snapshotPath: event.snapshotPath
  })
}

async function readPrinterWorkspaceId(printerId: string): Promise<string | null> {
  if (!printerId) return null
  const row = await rootPrisma.printer.findUnique({
    where: { id: printerId },
    select: { workspaceId: true }
  })
  return row?.workspaceId ?? null
}

export function setPrintJobSnapshotEnsurerForTests(
  ensurer: typeof ensurePrintJobSnapshot | null
): void {
  printJobSnapshotEnsurer = ensurer ?? ensurePrintJobSnapshot
}

const recorderTasks = new Set<Promise<void>>()

/** EventEmitter does not await async listeners; retain their work for shutdown and test teardown. */
function trackRecorderTask(task: Promise<void>): void {
  const observed = task.catch((error) => console.error('[print-job-recorder] event persistence failed', error))
  recorderTasks.add(observed)
  void observed.finally(() => recorderTasks.delete(observed))
}

function onStatusEvent(status: PrinterStatus): void { trackRecorderTask(onStatus(status)) }
function onJobStartedEvent(event: Parameters<typeof onJobStarted>[0]): void { trackRecorderTask(onJobStarted(event)) }
function onJobFinishedEvent(event: Parameters<typeof onJobFinished>[0]): void { trackRecorderTask(onJobFinished(event)) }

/** Flush accepted job events before stopping the fault recorder or restoring test persistence. */
export async function waitForPrintJobRecorderIdle(): Promise<void> {
  while (recorderTasks.size) await Promise.all(recorderTasks)
}

export function startPrintJobRecorder(): void {
  if (started) return
  started = true
  printerEvents.on('print.job.starting', onTrackedJobStarting)
  printerEvents.on('status', onStatusEvent)
  printerEvents.on('job.started', onJobStartedEvent)
  printerEvents.on('job.finished', onJobFinishedEvent)
}

export function stopPrintJobRecorder(): void {
  if (!started) return
  started = false
  printerEvents.off('print.job.starting', onTrackedJobStarting)
  printerEvents.off('status', onStatusEvent)
  printerEvents.off('job.started', onJobStartedEvent)
  printerEvents.off('job.finished', onJobFinishedEvent)
  clearDelayedThumbnailPersists()
  activeJobs.clear()
  activeJobTaskIds.clear()
  activeJobPrinterFilePaths.clear()
  supersededActiveJobs.clear()
  externalJobActivations.clear()
  pendingTrackedJobActivations.clear()
  trackedStartGraceUntil.clear()
}

/**
 * Reserve a history row for a PrintStream-initiated print BEFORE the start
 * command is sent, so the print is tracked even if it never reaches the
 * printer. Registers the pending source (for status correlation), upserts the
 * row (`result:'unknown'`), emits `print.job.starting`, and returns the jobId
 * (minted if not supplied). The caller must later resolve the row by publishing
 * the start (see {@link startTrackedPrintJob}) or failing it.
 */
export async function reserveTrackedPrintJobStart(input: {
  jobId?: string
  printerId: string
  jobName: string
  fileName: string
  metadata: PendingPrintJobSource
}): Promise<string> {
  const jobId = input.jobId ?? input.metadata.jobId ?? randomUUID()
  const metadata = {
    ...input.metadata,
    jobId
  }

  registerPendingPrintJobSource(input.printerId, metadata)
  await upsertTrackedPrintJobRecord({
    jobId,
    printerId: input.printerId,
    jobName: input.jobName,
    metadata
  })
  printerEvents.emit('print.job.starting', {
    printerId: input.printerId,
    jobId,
    taskId: normalizeActivePrintTaskId(metadata.taskId),
    fileName: input.fileName
  })
  return jobId
}

/**
 * Reserve a tracked row, then run `publish()` (the actual start-command send).
 * On success returns the jobId; if `publish()` returns false the reserved row
 * is immediately failed and `null` is returned, so a start that never left the
 * building leaves a `failed` row rather than a phantom `unknown` one.
 */
export async function startTrackedPrintJob(input: {
  jobId?: string
  printerId: string
  jobName: string
  fileName: string
  metadata: PendingPrintJobSource
  publish: () => boolean
}): Promise<string | null> {
  const jobId = await reserveTrackedPrintJobStart(input)
  if (input.publish()) return jobId

  await failTrackedPrintJobStart({
    printerId: input.printerId,
    jobId
  })
  return null
}

/**
 * Close a reserved row whose start never landed and drop its pending source. Returns false
 * when the row was already finished or has since been seen running, so nothing was closed.
 *
 * `result` defaults to `failed` (the start command could not be sent at all). An unclaimed
 * start passes `unknown`: a `failed` row is counted as a failed print in printer stats with
 * the plate's whole filament weight as waste, which is wrong for a print that never ran.
 */
export async function failTrackedPrintJobStart(input: {
  printerId: string
  jobId: string
  result?: 'failed' | 'unknown'
}): Promise<boolean> {
  const pending = peekPendingPrintJobSource(input.printerId)
  if (pending?.jobId === input.jobId) {
    clearPendingPrintJobSource(input.printerId)
  }
  await clearPendingDispatchedPrintSource(input.printerId, input.jobId)
  // Only a start the printer has not picked up meanwhile: a late pickup adopted while this
  // close was on its way gave the row a task id, and that print is running.
  const closed = await finishTrackedPrintJobRecord({
    jobId: input.jobId,
    result: input.result ?? 'failed',
    onlyIfNeverRan: true
  })

  const superseded = supersededActiveJobs.get(input.printerId)
  if (superseded) {
    activeJobs.set(input.printerId, superseded.jobId)
    activeJobTaskIds.set(input.printerId, superseded.taskId)
    activeJobPrinterFilePaths.set(input.printerId, superseded.printerFilePath)
    supersededActiveJobs.delete(input.printerId)
  }
  return closed
}

export async function resolveRelevantPrintJobId(printerId: string): Promise<string | null> {
  const activeJobId = activeJobs.get(printerId)
  if (activeJobId) return activeJobId

  const pendingJobId = peekPendingPrintJobSource(printerId)?.jobId ?? null
  return pendingJobId
}

/**
 * Find the unfinished history row for a printer's current task id (the durable
 * correlation key the printer reports), preferring the most relevant row when
 * several are open. Returns null for a blank/unnormalizable task id or when no
 * unfinished row matches.
 */
export async function resolvePrintJobIdByTaskId(printerId: string, taskId: string | null): Promise<string | null> {
  const normalizedTaskId = normalizeActivePrintTaskId(taskId)
  if (!normalizedTaskId) return null

  const row = await readPreferredUnfinishedPrintJob(printerId, normalizedTaskId)

  return row?.id ?? null
}

function onTrackedJobStarting(event: { printerId: string; jobId: string }): void {
  // A newly reserved tracked start supersedes any in-memory association left by the
  // preceding print. The event and MQTT publish are synchronous with no await between
  // them, so the next status can safely bind the pending row instead of rewriting the
  // previous row with the new task id and its stale thumbnail.
  if (activeJobs.get(event.printerId) !== event.jobId) {
    const activeJobId = activeJobs.get(event.printerId)
    if (activeJobId) {
      supersededActiveJobs.set(event.printerId, {
        jobId: activeJobId,
        taskId: activeJobTaskIds.get(event.printerId) ?? null,
        printerFilePath: activeJobPrinterFilePaths.get(event.printerId) ?? null
      })
    }
    activeJobs.delete(event.printerId)
    activeJobTaskIds.delete(event.printerId)
    activeJobPrinterFilePaths.delete(event.printerId)
  }
  trackedStartGraceUntil.set(event.printerId, Date.now() + TRACKED_START_GRACE_MS)
}

async function onJobStarted(event: { printer: { id: string; name: string }; jobName: string }): Promise<void> {
  const existingJobId = activeJobs.get(event.printer.id)
  if (existingJobId) return

  const status = printerManager.getStatus(event.printer.id)
  const taskId = normalizeActivePrintTaskId(status?.taskId)
  try {
    const trackedJobId = await activatePendingTrackedPrintJob({
      printerId: event.printer.id,
      observedJobName: event.jobName,
      observedTaskId: taskId,
      observedPrinterFilePath: status?.gcodeFile ?? null
    })
    if (trackedJobId) return

    if (taskId) {
      await activateExternalPrintJob({
        observedAt: status?.observedAt,
        printerId: event.printer.id,
        observedJobName: event.jobName,
        taskId,
        observedPrinterFilePath: status?.gcodeFile ?? null
      })
    }
  } catch (error) {
    console.error('Failed to record print job start', error)
  }
}

export async function createPrintJobStartRecord(input: {
  jobId?: string
  printerId: string
  jobName: string
  metadata: PendingPrintJobSource | null
  startedAt?: Date
}): Promise<PrintJobStartRecord> {
  const printer = await rootPrisma.printer.findUnique({
    where: { id: input.printerId },
    select: { workspaceId: true, model: true }
  })
  if (!printer) {
    throw new Error(`Printer not found for print job record: ${input.printerId}`)
  }

  const data = {
    ...(input.jobId ? { id: input.jobId } : {}),
    workspaceId: printer.workspaceId,
    printerId: input.printerId,
    taskId: normalizeActivePrintTaskId(input.metadata?.taskId),
    printerFilePath: normalizeExactPrinterFilePath(input.metadata?.printerFilePath),
    jobName: input.jobName,
    fileId: input.metadata?.fileId ?? null,
    fileName: input.metadata?.fileName ?? null,
    fileSizeBytes: input.metadata?.fileSizeBytes ?? null,
    sourceLibraryFileId: input.metadata?.sourceLibraryFileId ?? null,
    tagSnapshotJson: JSON.stringify(input.metadata?.tagSnapshot ?? await capturePrintJobTags(rootPrisma, printer.workspaceId, {
      printerId: input.printerId,
      fileIds: [input.metadata?.sourceLibraryFileId, input.metadata?.fileId].filter((id): id is string => Boolean(id)),
      amsMapping: input.metadata?.amsMapping,
      useAms: input.metadata?.useAms,
      observedStatus: input.metadata?.jobKind === 'calibration' ? null : printerManager.getStatus(input.printerId)
    })),
    sourceProjectFileId: input.metadata?.sourceProjectFileId ?? null,
    sliceSettingsJson: input.metadata?.sliceSettingsJson ?? null,
    plate: input.metadata?.plate ?? null,
    useAms: input.metadata?.useAms ?? null,
    bedLevel: input.metadata?.bedLevel ?? null,
    amsMapping: input.metadata?.amsMapping ? JSON.stringify(input.metadata.amsMapping) : null,
    printOptionsJson: serializeRecordedPrintStartOptions(input.metadata?.printOptions),
    skippedInstanceIdsJson: serializeRecordedSkippedInstances(input.metadata?.skippedInstanceIds),
    startedAt: input.startedAt ?? new Date(),
    sourceType: mapStoredJobKind(input.metadata?.jobKind ?? 'external'),
    calibrationOption: input.metadata?.calibrationOption ?? null,
    result: 'unknown' as const
  }

  let created: PrintJobStartRecord
  try {
    created = await withOptionalPrintSource(data.sourceLibraryFileId, (sourceLibraryFileId) =>
      rootPrisma.printJob.create({ data: { ...data, sourceLibraryFileId } }))
  } catch (error) {
    if (!isMissingColumnError(error)) throw error
    console.warn('Recording print history without calibration columns; PrintJob migration is missing')
    created = await rootPrisma.printJob.create({
      data: {
        ...(input.jobId ? { id: input.jobId } : {}),
        workspaceId: data.workspaceId,
        printerId: data.printerId,
        jobName: data.jobName,
        fileId: data.fileId,
        fileName: data.fileName,
        fileSizeBytes: data.fileSizeBytes,
        plate: data.plate,
        useAms: data.useAms,
        bedLevel: data.bedLevel,
        amsMapping: data.amsMapping,
        startedAt: data.startedAt,
        result: data.result
      }
    })
  }
  await linkPrintJobFaults(printer.workspaceId, input.printerId, created.id)
  // Each created job that targets a library file is one print of that file: roll it
  // into the file's denormalized print-history counters for the library sorts.
  await bumpLibraryFilePrintStats(data.fileId, data.startedAt)
  await recordStartedPrintJobSetup({
    jobId: created.id,
    workspaceId: printer.workspaceId,
    sourceType: data.sourceType,
    fileId: data.fileId,
    plate: data.plate,
    printerModel: printer.model,
    sliceSettingsJson: data.sliceSettingsJson
  })
  return created
}

/**
 * Roll a recorded print into a library file's denormalized print-history counters
 * (`printCount` / `lastPrintedAt`), which power the "most printed" / "last printed"
 * library sorts. Best-effort: a deleted file (no row) or a DB still missing the
 * columns is ignored rather than failing the print recording.
 */
async function bumpLibraryFilePrintStats(fileId: string | null | undefined, printedAt: Date): Promise<void> {
  if (!fileId) return
  try {
    await rootPrisma.libraryFile.update({
      where: { id: fileId },
      data: { printCount: { increment: 1 }, lastPrintedAt: printedAt }
    })
  } catch (error) {
    if (isMissingColumnError(error)) return
    // P2025 = record to update not found (file recycled/hard-deleted since dispatch).
    if ((error as { code?: string }).code === 'P2025') return
    console.warn('[print-job-recorder] failed to update library file print stats', (error as Error).message)
  }
}

/**
 * Create the tracked row, or reset an existing one for a fresh start. When the
 * row already exists (e.g. a reprint reusing the same jobId, or a re-reserve)
 * this REWINDS it to a running state: `startedAt` is set to now and
 * `finishedAt`/`progressPercent`/`durationSeconds`/`result` are cleared back to
 * `unknown`, so a re-run does not inherit the prior run's completion. Broadcasts
 * a jobs-changed hint to the printer's workspace.
 */
export async function upsertTrackedPrintJobRecord(input: {
  jobId: string
  printerId: string
  jobName: string
  metadata: PendingPrintJobSource
}): Promise<void> {
  const existing = await rootPrisma.printJob.findUnique({
    where: { id: input.jobId },
    select: { id: true }
  })

  if (existing) {
    await withOptionalPrintSource(input.metadata.sourceLibraryFileId ?? null, (sourceLibraryFileId) => rootPrisma.printJob.update({
      where: { id: input.jobId },
      data: {
        printerId: input.printerId,
        taskId: normalizeActivePrintTaskId(input.metadata.taskId),
        printerFilePath: normalizeExactPrinterFilePath(input.metadata.printerFilePath),
        jobName: input.jobName,
        fileId: input.metadata.fileId,
        fileName: input.metadata.fileName,
        fileSizeBytes: input.metadata.fileSizeBytes,
        sourceLibraryFileId,
        sourceProjectFileId: input.metadata.sourceProjectFileId ?? null,
        sliceSettingsJson: input.metadata.sliceSettingsJson ?? null,
        plate: input.metadata.plate,
        useAms: input.metadata.useAms,
        bedLevel: input.metadata.bedLevel,
        amsMapping: input.metadata.amsMapping ? JSON.stringify(input.metadata.amsMapping) : null,
        printOptionsJson: serializeRecordedPrintStartOptions(input.metadata.printOptions),
        skippedInstanceIdsJson: serializeRecordedSkippedInstances(input.metadata.skippedInstanceIds),
        startedAt: new Date(),
        finishedAt: null,
        progressPercent: null,
        durationSeconds: null,
        result: 'unknown',
        sourceType: mapStoredJobKind(input.metadata.jobKind),
        calibrationOption: input.metadata.calibrationOption
      }
    }))
    const printer = await rootPrisma.printer.findUnique({
      where: { id: input.printerId },
      select: { workspaceId: true, model: true }
    })
    if (printer) {
      await recordStartedPrintJobSetup({
        jobId: input.jobId,
        workspaceId: printer.workspaceId,
        sourceType: mapStoredJobKind(input.metadata.jobKind),
        fileId: input.metadata.fileId,
        plate: input.metadata.plate,
        printerModel: printer.model,
        sliceSettingsJson: input.metadata.sliceSettingsJson ?? null,
        resetExisting: true
      })
    }
  } else {
    await createPrintJobStartRecord({
      jobId: input.jobId,
      printerId: input.printerId,
      jobName: input.jobName,
      metadata: input.metadata,
      startedAt: new Date()
    })
  }

  const workspaceId = await readPrinterWorkspaceId(input.printerId)
  if (workspaceId) await linkPrintJobFaults(workspaceId, input.printerId, input.jobId)
  broadcastJobsChanged(workspaceId)
}

async function resolvePrintJobPlateDetails(input: {
  workspaceId: string
  sourceType: string
  fileId: string | null
  plate: number | null
  printerModel: string | null
  sliceSettingsJson: string | null
}): Promise<{
  usedGrams: number | null
  usedMeters: number | null
  setup: import('@printstream/shared').PrintJobSetup
} | null> {
  if (input.sourceType !== 'library' || !input.fileId || input.plate == null) {
    return null
  }

  const file = await rootPrisma.libraryFile.findUnique({
    where: { id: input.fileId },
    select: {
      workspaceId: true,
      kind: true,
      ownerBridgeId: true,
      storedPath: true
    }
  })
  if (!file || file.workspaceId !== input.workspaceId || (file.kind !== '3mf' && file.kind !== 'gcode')) return null

  try {
    return await readLibraryThreeMfPlateDetails(file, input.plate, {
      printerModel: input.printerModel,
      sliceSettingsJson: input.sliceSettingsJson
    })
  } catch (error) {
    console.warn(`[print-job-recorder] plate details lookup failed for file ${input.fileId} (plate ${input.plate})`, (error as Error).message)
    return null
  }
}

/** Freeze print setup at start so source-file cleanup cannot erase job history. */
async function recordStartedPrintJobSetup(input: {
  jobId: string
  workspaceId: string
  sourceType: string
  fileId: string | null
  plate: number | null
  printerModel: string | null
  sliceSettingsJson: string | null
  resetExisting?: boolean
}): Promise<void> {
  const hasInspectableSource = input.sourceType === 'library' && input.fileId && input.plate != null
  if (!hasInspectableSource && !input.resetExisting) return

  try {
    const details = hasInspectableSource ? await resolvePrintJobPlateDetails(input) : null
    if (!details && !input.resetExisting) return
    await rootPrisma.printJob.update({
      where: { id: input.jobId },
      data: {
        slicedPlateType: details?.setup.slicedPlateType ?? null,
        materialTypesJson: details?.setup.materialTypes.length ? JSON.stringify(details.setup.materialTypes) : null,
        printSetupJson: details ? JSON.stringify(details.setup) : null
      }
    })
  } catch (error) {
    if (isMissingColumnError(error)) return
    console.warn(`[print-job-recorder] setup snapshot failed for job ${input.jobId}`, (error as Error).message)
  }
}

/**
 * Persist the terminal result without changing the setup frozen when printing started.
 *
 * `onlyIfNeverRan` writes only while the row is still open with no task id, for closing a
 * start the printer never confirmed without racing a late pickup that reopened it. Returns
 * whether the row was written.
 */
async function updateFinishedPrintJob(jobId: string, data: {
  finishedAt: Date
  progressPercent: number | null
  durationSeconds: number | null
  filamentUsedGrams: number | null
  filamentUsedMeters: number | null
  result: 'success' | 'failed' | 'cancelled' | 'unknown'
  taskId?: string
}, options: { onlyIfNeverRan?: boolean } = {}): Promise<boolean> {
  if (options.onlyIfNeverRan) {
    const written = await rootPrisma.printJob.updateMany({ where: { id: jobId, finishedAt: null, taskId: null }, data })
    return written.count > 0
  }
  const job = await rootPrisma.printJob.update({ where: { id: jobId }, data })
  if (job?.workspaceId && job?.printerId) await linkPrintJobFaults(job.workspaceId, job.printerId, jobId)
  return true
}

function mapStoredJobKind(jobKind: PendingPrintJobSource['jobKind']): 'library' | 'calibration' | 'external' {
  switch (jobKind) {
    case 'calibration':
      return 'calibration'
    case 'external':
      return 'external'
    case 'file':
    default:
      return 'library'
  }
}

async function readUnfinishedPrintJobRows(printerId: string, taskId: string, observedNoLaterThan?: Date): Promise<UnfinishedPrintJobRow[]> {
  return await rootPrisma.printJob.findMany({
    where: {
      printerId,
      finishedAt: null,
      taskId,
      ...(observedNoLaterThan ? { startedAt: { lte: observedNoLaterThan } } : {})
    },
    orderBy: { startedAt: 'desc' },
    select: {
      id: true,
      printerId: true,
      taskId: true,
      jobName: true,
      printerFilePath: true,
      sourceType: true,
      fileId: true,
      thumbnailPath: true,
      startedAt: true
    }
  })
}

async function readAllUnfinishedPrintJobRows(printerId: string, observedNoLaterThan: Date): Promise<UnfinishedPrintJobRow[]> {
  return await rootPrisma.printJob.findMany({
    where: {
      printerId,
      finishedAt: null,
      startedAt: { lte: observedNoLaterThan }
    },
    orderBy: { startedAt: 'desc' },
    select: {
      id: true,
      printerId: true,
      taskId: true,
      jobName: true,
      printerFilePath: true,
      sourceType: true,
      fileId: true,
      thumbnailPath: true,
      startedAt: true
    }
  })
}

function pickPreferredUnfinishedPrintJob(rows: UnfinishedPrintJobRow[]): UnfinishedPrintJobRow | null {
  if (rows.length === 0) return null

  return rows.reduce((best, current) => {
    const currentScore = scoreUnfinishedPrintJob(current)
    const bestScore = scoreUnfinishedPrintJob(best)
    if (currentScore !== bestScore) return currentScore > bestScore ? current : best

    return current.startedAt.getTime() > best.startedAt.getTime() ? current : best
  })
}

function scoreUnfinishedPrintJob(row: UnfinishedPrintJobRow): number {
  let score = 0
  if (row.sourceType === 'library') score += 100
  if (row.fileId) score += 50
  if (row.thumbnailPath) score += 10
  if (row.printerFilePath) score += 5
  return score
}

async function readPreferredUnfinishedPrintJob(printerId: string, taskId: string, observedNoLaterThan?: Date): Promise<UnfinishedPrintJobRow | null> {
  const rows = await readUnfinishedPrintJobRows(printerId, taskId, observedNoLaterThan)
  return pickPreferredUnfinishedPrintJob(rows)
}

/** Batch-close paths must also finalize fault coverage before notifying Jobs readers. */
async function broadcastClosedJobs(printerId: string, jobIds: string[]): Promise<void> {
  const workspaceId = await readPrinterWorkspaceId(printerId)
  if (workspaceId) {
    for (const jobId of jobIds) await linkPrintJobFaults(workspaceId, printerId, jobId)
  }
  broadcastJobsChanged(workspaceId)
}

async function closeDuplicateUnfinishedPrintJobs(input: {
  printerId: string
  taskId: string
  preferredJobId: string
  finishedAt?: Date
  progressPercent?: number | null
  result?: 'success' | 'failed' | 'cancelled' | 'unknown'
}): Promise<void> {
  const rows = await readUnfinishedPrintJobRows(input.printerId, input.taskId, input.finishedAt)
  const duplicateIds = rows
    .filter((row) => row.id !== input.preferredJobId)
    .map((row) => row.id)
  if (duplicateIds.length === 0) return

  await rootPrisma.printJob.updateMany({
    where: {
      id: { in: duplicateIds },
      ...(input.finishedAt ? { startedAt: { lte: input.finishedAt } } : {})
    },
    data: {
      finishedAt: input.finishedAt ?? new Date(),
      progressPercent: input.progressPercent ?? null,
      result: input.result ?? 'unknown'
    }
  })

  console.warn(
    `[print-job-recorder] closed ${duplicateIds.length} duplicate unfinished print job${duplicateIds.length === 1 ? '' : 's'} for ${input.printerId}:${input.taskId}`
  )
  await broadcastClosedJobs(input.printerId, duplicateIds)
}

async function closeStaleUnfinishedPrintJobsForPrinter(input: {
  printerId: string
  preferredJobId: string
  finishedAt: Date
}): Promise<void> {
  const rows = await readAllUnfinishedPrintJobRows(input.printerId, input.finishedAt)
  const staleJobIds = rows
    .filter((row) => row.id !== input.preferredJobId)
    .map((row) => row.id)
  if (staleJobIds.length === 0) return

  await rootPrisma.printJob.updateMany({
    where: {
      id: { in: staleJobIds },
      startedAt: { lte: input.finishedAt }
    },
    data: {
      finishedAt: input.finishedAt,
      progressPercent: null,
      result: 'unknown'
    }
  })

  console.warn(
    `[print-job-recorder] closed ${staleJobIds.length} stale unfinished print job${staleJobIds.length === 1 ? '' : 's'} for ${input.printerId}`
  )
  await broadcastClosedJobs(input.printerId, staleJobIds)
}

function mapTerminalStatusResult(stage: PrinterStatus['stage']): 'success' | 'failed' | 'unknown' {
  if (stage === 'failed') return 'failed'
  if (stage === 'finished') return 'success'
  return 'unknown'
}

/**
 * Close the open rows a terminal status could not be matched to by task id, typically after
 * a server restart.
 *
 * Recovery may select only rows that existed at the captured terminal observation. The
 * printer's stage is recorded as the preferred row's result only when the status can be tied
 * to that row ({@link terminalStatusDescribesRow}); otherwise every row closes as `unknown`.
 * Without that check a start that never ran took the result of whatever print the printer
 * last reported, so an order could show a part awaiting confirmation that was never printed.
 */
async function reconcileTerminalStatusWithoutMatchingTask(status: PrinterStatus, finishedAt: Date): Promise<void> {
  const rows = await readAllUnfinishedPrintJobRows(status.printerId, finishedAt)
  const preferred = pickPreferredUnfinishedPrintJob(rows)
  if (!preferred) return

  const describesRow = await terminalStatusDescribesRow(status, preferred)
  await finishTrackedPrintJobRecord({
    jobId: preferred.id,
    observedFinishedAt: finishedAt.toISOString(),
    result: describesRow ? mapTerminalStatusResult(status.stage) : 'unknown',
    progressPercent: normalizeProgressPercent(status.progressPercent),
    captureSnapshot: true,
    // Recorded with the result, so the owner check below refuses this task to a later
    // start of the same file.
    taskId: describesRow ? normalizeActivePrintTaskId(status.taskId) : null
  })
  await closeStaleUnfinishedPrintJobsForPrinter({
    printerId: status.printerId,
    preferredJobId: preferred.id,
    finishedAt
  })
}

/**
 * Whether a terminal status that matched no open row by task id still reports how `row`'s
 * print ended.
 *
 * - Both sides name a task: only the same task.
 * - The printer names a different archive than the row printed: never.
 * - The row was seen running (it holds a task id) and nothing contradicts it: yes. This is
 *   the restored printer that finished, or dropped its task id, while the server was away.
 * - The row was never seen running (a start that was not confirmed): only when the printer
 *   reports that row's exact archive under a task no other row has already recorded. A
 *   printer still showing the previous print's stage says nothing about a start that never
 *   ran, and without a task id it cannot be told apart from an earlier print of the same file
 *   (a re-dispatch reuses the remote file name).
 *
 * Only the printer's own report counts: a path inferred from the job name could be an
 * earlier copy of the same upload.
 */
async function terminalStatusDescribesRow(status: PrinterStatus, row: UnfinishedPrintJobRow): Promise<boolean> {
  const statusTaskId = normalizeActivePrintTaskId(status.taskId)
  const rowTaskId = normalizeActivePrintTaskId(row.taskId)
  if (statusTaskId && rowTaskId) return statusTaskId === rowTaskId

  const statusPath = normalizeExactPrinterFilePath(status.gcodeFile)
  const rowPath = normalizeExactPrinterFilePath(row.printerFilePath)
  if (statusPath && rowPath && statusPath !== rowPath) return false
  if (rowTaskId) return true

  if (!statusPath || statusPath !== rowPath || !statusTaskId) return false
  const owner = await rootPrisma.printJob.findFirst({
    where: { printerId: status.printerId, taskId: statusTaskId },
    select: { id: true }
  })
  return owner == null
}

/**
 * Finish a history row with `result`, then record stats, the final camera frame and the
 * finish event as the result calls for.
 *
 * @param onlyIfNeverRan Close only a row that is still open and was never seen running (see
 *   `updateFinishedPrintJob`).
 * @param taskId The printer task the result was observed under, stored on a row that had
 *   none, so a later start of the same file cannot be given that task's result again.
 * @returns Whether the row was finished by this call.
 */
export async function finishTrackedPrintJobRecord(input: {
  jobId: string
  result: 'success' | 'failed' | 'cancelled' | 'unknown'
  progressPercent?: number | null
  captureSnapshot?: boolean
  observedFinishedAt?: string
  onlyIfNeverRan?: boolean
  taskId?: string | null
}): Promise<boolean> {
  const existing = await rootPrisma.printJob.findUnique({
    where: { id: input.jobId },
    select: {
      startedAt: true,
      finishedAt: true,
      printerId: true,
      jobName: true,
      taskId: true,
      workspaceId: true,
      sourceType: true,
      fileId: true,
      plate: true,
      sliceSettingsJson: true,
      printer: { select: { model: true } }
    }
  })
  if (!existing) return false

  const finishedAt = existing.finishedAt ?? new Date(input.observedFinishedAt ?? new Date().toISOString())
  // An observed terminal event cannot finish a later reservation of the same row.
  if (existing.startedAt > finishedAt) return false
  const plateDetails = input.result === 'unknown'
    ? null
    : await resolvePrintJobPlateDetails({
      workspaceId: existing.workspaceId,
      sourceType: existing.sourceType,
      fileId: existing.fileId,
      plate: existing.plate,
      printerModel: existing.printer?.model ?? null,
      sliceSettingsJson: existing.sliceSettingsJson ?? null
    })

  const storedTaskId = !existing.taskId && input.taskId ? input.taskId : null
  const written = await updateFinishedPrintJob(input.jobId, {
      finishedAt,
      progressPercent: input.progressPercent ?? null,
      durationSeconds: existing.startedAt
        ? Math.max(0, Math.round((finishedAt.getTime() - existing.startedAt.getTime()) / 1000))
        : null,
      filamentUsedGrams: plateDetails?.usedGrams ?? null,
      filamentUsedMeters: plateDetails?.usedMeters ?? null,
      result: input.result,
      ...(storedTaskId ? { taskId: storedTaskId } : {})
  }, { onlyIfNeverRan: input.onlyIfNeverRan })
  if (!written) return false

  if (existing.taskId) {
    await closeDuplicateUnfinishedPrintJobs({
      printerId: existing.printerId,
      taskId: existing.taskId,
      preferredJobId: input.jobId,
      finishedAt,
      progressPercent: input.progressPercent,
      result: input.result
    })
  }

  if (input.result !== 'unknown') {
    try {
      await recordFinishedPrinterStats(input.jobId)
    } catch (error) {
      console.error('Failed to record printer stats for finished job', error)
    }
  }

  let snapshotPath: string | null = null
  if (input.captureSnapshot) {
    const printer = printerManager.getPrinter(existing.printerId)
    if (printer) {
      try {
        snapshotPath = await printJobSnapshotEnsurer(printer, input.jobId)
      } catch (error) {
        console.error('Failed to persist print job snapshot', error)
      }
    }
  }

  if (input.result !== 'unknown') {
    emitRecordedJobFinished({
      jobId: input.jobId,
      printerId: existing.printerId,
      jobName: existing.jobName,
      result: input.result,
      snapshotPath
    })
  }

  broadcastJobsChanged(await readPrinterWorkspaceId(existing.printerId))
  return true
}

export async function cancelTrackedPrintJobRecord(input: {
  printerId: string
  jobId: string
  jobName?: string
  metadata?: PendingPrintJobSource | null
  startedAt?: Date
}): Promise<void> {
  const pending = peekPendingPrintJobSource(input.printerId)
  if (pending?.jobId === input.jobId) {
    clearPendingPrintJobSource(input.printerId)
  }
  await clearPendingDispatchedPrintSource(input.printerId, input.jobId)

  const existing = await rootPrisma.printJob.findUnique({
    where: { id: input.jobId },
    select: { id: true }
  })

  if (!existing && input.metadata && input.jobName) {
    await createPrintJobStartRecord({
      jobId: input.jobId,
      printerId: input.printerId,
      jobName: input.jobName,
      metadata: input.metadata,
      startedAt: input.startedAt ?? new Date()
    })
  }

  await finishTrackedPrintJobRecord({
    jobId: input.jobId,
    result: 'cancelled'
  })
}

async function onJobFinished(event: { printer: { id: string }; jobName: string; result: 'success' | 'failed' | 'cancelled' }): Promise<void> {
  const terminalStatus = printerManager.getStatus(event.printer.id)
  const finishedAt = new Date(terminalStatus?.observedAt ?? new Date().toISOString())
  const taskIdAtFinish = normalizeActivePrintTaskId(terminalStatus?.taskId)
  const activeIdAtFinish = activeJobs.get(event.printer.id)
  const activeTaskAtFinish = activeJobTaskIds.get(event.printer.id)
  const trackedTaskId = taskIdAtFinish ?? activeTaskAtFinish ?? null
  const pendingExternal = taskIdAtFinish ? externalJobActivations.get(`${event.printer.id}:${taskIdAtFinish}`) : undefined
  const pendingMetadata = peekPendingPrintJobSource(event.printer.id)
  const pendingTracked = pendingMetadata && (!taskIdAtFinish || pendingMetadata.taskId === taskIdAtFinish)
    ? pendingTrackedJobActivations.get(event.printer.id) : undefined
  trackedStartGraceUntil.delete(event.printer.id)

  // Bind the terminal observation before awaiting activation: another print may
  // replace the active map while the old job's storage lookup is still running.
  let jobId = activeIdAtFinish && (!trackedTaskId || !activeTaskAtFinish || trackedTaskId === activeTaskAtFinish)
    ? activeIdAtFinish : undefined
  try {
    if (!jobId && pendingExternal) jobId = (await pendingExternal) ?? undefined
    if (!jobId && pendingTracked) jobId = (await pendingTracked) ?? undefined
    if (!jobId && taskIdAtFinish) jobId = (await readPreferredUnfinishedPrintJob(event.printer.id, taskIdAtFinish, finishedAt))?.id
  } catch (error) {
    console.error('Failed to resolve print job for terminal observation', error)
    return
  }
  if (!jobId) return
  if (activeJobs.get(event.printer.id) === jobId) {
    activeJobs.delete(event.printer.id)
    activeJobTaskIds.delete(event.printer.id)
    activeJobPrinterFilePaths.delete(event.printer.id)
  }
  const progressPercent = normalizeProgressPercent(terminalStatus?.progressPercent)
  try {
    const existing = await rootPrisma.printJob.findUnique({
      where: { id: jobId },
      select: {
        startedAt: true,
        workspaceId: true,
        sourceType: true,
        fileId: true,
        plate: true,
        sliceSettingsJson: true,
        printer: { select: { model: true } }
      }
    })
    if (existing && existing.startedAt > finishedAt) return
    const plateDetails = await resolvePrintJobPlateDetails({
      workspaceId: existing?.workspaceId ?? '',
      sourceType: existing?.sourceType ?? 'external',
      fileId: existing?.fileId ?? null,
      plate: existing?.plate ?? null,
      printerModel: existing?.printer?.model ?? null,
      sliceSettingsJson: existing?.sliceSettingsJson ?? null
    })
    await updateFinishedPrintJob(jobId, {
        finishedAt,
        progressPercent,
        durationSeconds: existing
          ? Math.max(0, Math.round((finishedAt.getTime() - existing.startedAt.getTime()) / 1000))
          : null,
        filamentUsedGrams: plateDetails?.usedGrams ?? null,
        filamentUsedMeters: plateDetails?.usedMeters ?? null,
        result: event.result
    })
    if (trackedTaskId) {
      await closeDuplicateUnfinishedPrintJobs({
        printerId: event.printer.id,
        taskId: trackedTaskId,
        preferredJobId: jobId,
        finishedAt,
        progressPercent,
        result: event.result
      })
    }
    try {
      await recordFinishedPrinterStats(jobId)
    } catch (error) {
      console.error('Failed to record printer stats for finished job', error)
    }
    const printer = printerManager.getPrinter(event.printer.id)
    let snapshotPath: string | null = null
    if (printer) {
      try {
        snapshotPath = await printJobSnapshotEnsurer(printer, jobId)
      } catch (error) {
        console.error('Failed to persist print job snapshot', error)
      }
    }
    emitRecordedJobFinished({
      jobId,
      printerId: event.printer.id,
      jobName: event.jobName,
      result: event.result,
      snapshotPath
    })
    broadcastJobsChanged(await readPrinterWorkspaceId(event.printer.id))
  } catch (error) {
    console.error('Failed to record print job finish', error)
  } finally {
    if (trackedTaskId) {
      void clearDispatchedPrintSource(event.printer.id, trackedTaskId)
    } else {
      void clearPendingDispatchedPrintSource(event.printer.id, jobId)
    }
  }
}

async function onStatus(status: PrinterStatus): Promise<void> {
  const terminal = isTerminalPrintJobStage(status.stage)
  const taskId = normalizeActivePrintTaskId(status.taskId)
  const finishedAt = new Date(status.observedAt ?? new Date().toISOString())
  const pendingMetadata = peekPendingPrintJobSource(status.printerId)
  const pendingExternal = taskId ? externalJobActivations.get(`${status.printerId}:${taskId}`) : undefined
  const pendingTracked = pendingMetadata && (!taskId || pendingMetadata.taskId === taskId)
    ? pendingTrackedJobActivations.get(status.printerId) : undefined
  const activeJobId = activeJobs.get(status.printerId)
  const activeTaskId = activeJobTaskIds.get(status.printerId)
  if (activeJobId && (!terminal || !taskId || !activeTaskId || activeTaskId === taskId)) {
    await syncActiveJobIdentity(status.printerId, activeJobId, status.taskId, status.gcodeFile)
    return
  }

  const withinTrackedStartGrace = (trackedStartGraceUntil.get(status.printerId) ?? 0) > Date.now()
  if (withinTrackedStartGrace) {
    if (status.online && !terminal) {
      const trackedJobId = await activatePendingTrackedPrintJob({
        printerId: status.printerId,
        observedJobName: null,
        observedTaskId: status.taskId,
        observedPrinterFilePath: status.gcodeFile
      })
      if (trackedJobId) return
    }
    return
  }

  if (!status.online) return

  if (await failUnclaimedTrackedStart(status)) return

  if (!terminal) {
    if (!taskId) return
    await activateExternalPrintJob({
      observedAt: status.observedAt,
      printerId: status.printerId,
      observedJobName: status.jobName ?? deriveObservedJobName(status.gcodeFile, status.taskId),
      taskId,
      observedPrinterFilePath: status.gcodeFile
    })
    return
  }

  // PrinterManager emits status before job.finished. That finish handler owns
  // this live activation and captures its exact promise before awaiting it.
  // Falling back to an arbitrary row here could instead finish the next print.
  if (pendingExternal || pendingTracked) return

  if (!taskId) {
    try {
      await reconcileTerminalStatusWithoutMatchingTask(status, finishedAt)
    } catch (error) {
      console.error('Failed to reconcile stale print jobs from terminal printer status without task id', error)
    }
    return
  }

  const existing = await readPreferredUnfinishedPrintJob(status.printerId, taskId, finishedAt)
  if (!existing) {
    try {
      await reconcileTerminalStatusWithoutMatchingTask(status, finishedAt)
    } catch (error) {
      console.error('Failed to reconcile stale print jobs from terminal printer status without a matching task id', error)
    }
    return
  }

  try {
    await finishTrackedPrintJobRecord({
      jobId: existing.id,
      observedFinishedAt: finishedAt.toISOString(),
      result: mapTerminalStatusResult(status.stage),
      progressPercent: normalizeProgressPercent(status.progressPercent),
      captureSnapshot: true
    })
    await closeStaleUnfinishedPrintJobsForPrinter({
      printerId: status.printerId,
      preferredJobId: existing.id,
      finishedAt
    })
  } catch (error) {
    console.error('Failed to reconcile print job from restored printer status', error)
  }
}

/**
 * Close a PrintStream-sent start that the printer visibly never acted on, and say so.
 *
 * Called for an ONLINE status once the start grace has run out (the caller has already
 * returned for anything inside it). If the reserved start is still unclaimed (its pending
 * source was never activated) and the printer is still reporting a terminal stage, the
 * start command did not take: handing it to the bridge proved nothing, and P1-series
 * firmware is reported to acknowledge `project_file` and still not start (see
 * `print-start-confirmation.ts`, the dispatcher-side counterpart). The row is closed as
 * `unknown` through the same path as a start that never left the API, never reconciled from
 * the printer's stage: that reconcile reads the PREVIOUS print's stage, so a printer still
 * showing `finished` would record a print that never ran as a success. Not `failed`: that
 * would count a print that never ran in the printer's failed-print and wasted-filament stats.
 * The visible failure belongs to the dispatch (failed, with Retry), which the event drives.
 *
 * Positive evidence only: an offline printer never reaches here, and a non-terminal stage
 * (the printer is busy, perhaps with a late start) is left to the existing paths. If the
 * printer picks the start up after all, `adoptLateTrackedStart` reopens the row. File prints
 * only (dispatcher, SD-card reprint, printer-storage print); calibrations are left alone.
 *
 * Returns true when it handled the status. Emits `print-job.start-unconfirmed` so the
 * dispatcher can turn the send into a visible failure.
 */
async function failUnclaimedTrackedStart(status: PrinterStatus): Promise<boolean> {
  const graceUntil = trackedStartGraceUntil.get(status.printerId)
  if (graceUntil == null) return false
  if (!isTerminalPrintJobStage(status.stage)) return false

  // Deleted before any await so concurrent status events cannot both claim this start.
  trackedStartGraceUntil.delete(status.printerId)
  const pending = peekPendingPrintJobSource(status.printerId)
  if (!pending?.jobId) return false
  // File prints only. A calibration's stage reporting has not been checked against this rule,
  // so it keeps the plain reconcile rather than risk a false "print failed" alarm.
  if (pending.jobKind !== 'file') return false

  // The printer is idle or finished, so whatever print the reservation displaced is not
  // running either. Restoring it as the active job would write a late pickup of this start
  // onto that earlier row; dropping it leaves the pickup to `adoptLateTrackedStart`.
  supersededActiveJobs.delete(status.printerId)
  const waitedSeconds = Math.round((Date.now() - graceUntil + TRACKED_START_GRACE_MS) / 1000)
  console.warn(
    `[print-job] printer ${status.printerId} still ${status.stage} ${waitedSeconds}s after the start command for job ${pending.jobId}; the print never started`
  )
  try {
    const closed = await failTrackedPrintJobStart({ printerId: status.printerId, jobId: pending.jobId, result: 'unknown' })
    // Nothing closed: the printer picked the start up while this ran, so it did start.
    if (!closed) return true
  } catch (error) {
    console.error('Failed to close an unclaimed print start', error)
  }
  // Emitted even if closing the row failed: the dispatch's failure must not depend on a DB write.
  printerEvents.emit('print-job.start-unconfirmed', { printerId: status.printerId, jobId: pending.jobId })
  return true
}

async function syncActiveJobIdentity(
  printerId: string,
  jobId: string,
  nextTaskIdValue: string | null | undefined,
  nextPrinterFilePathValue: string | null | undefined
): Promise<void> {
  const nextTaskId = normalizeActivePrintTaskId(nextTaskIdValue)
  const nextPrinterFilePath = normalizeExactPrinterFilePath(nextPrinterFilePathValue)
  const currentTaskId = activeJobTaskIds.get(printerId) ?? null
  const currentPrinterFilePath = activeJobPrinterFilePaths.get(printerId) ?? null
  const needsTaskUpdate = !!nextTaskId && currentTaskId !== nextTaskId
  const needsPrinterFilePathUpdate = !!nextPrinterFilePath && currentPrinterFilePath !== nextPrinterFilePath
  if (!needsTaskUpdate && !needsPrinterFilePathUpdate) return

  const data: { taskId?: string; printerFilePath?: string } = {}
  if (needsTaskUpdate && nextTaskId) data.taskId = nextTaskId
  if (needsPrinterFilePathUpdate && nextPrinterFilePath) data.printerFilePath = nextPrinterFilePath

  await rootPrisma.printJob.update({
    where: { id: jobId },
    data
  })

  if (needsTaskUpdate && nextTaskId) {
    if (currentTaskId) {
      await reassignDispatchedPrintSourceTask(printerId, currentTaskId, nextTaskId)
    } else {
      await assignPendingDispatchedPrintSourceTask(printerId, jobId, nextTaskId)
    }
    activeJobTaskIds.set(printerId, nextTaskId)
  }
  if (needsPrinterFilePathUpdate) {
    activeJobPrinterFilePaths.set(printerId, nextPrinterFilePath)
  }

  const workspaceId = await readPrinterWorkspaceId(printerId)
  if (workspaceId) await linkPrintJobFaults(workspaceId, printerId, jobId)

  const effectiveTaskId = nextTaskId ?? currentTaskId
  if (effectiveTaskId) {
    await closeDuplicateUnfinishedPrintJobs({
      printerId,
      taskId: effectiveTaskId,
      preferredJobId: jobId
    })
  }
}

async function activatePendingTrackedPrintJob(input: {
  printerId: string
  observedJobName: string | null
  observedTaskId: string | null
  observedPrinterFilePath: string | null
}): Promise<string | null> {
  const pendingActivation = pendingTrackedJobActivations.get(input.printerId)
  if (pendingActivation) return await pendingActivation

  const activation = (async (): Promise<string | null> => {
    const metadata = peekPendingPrintJobSource(input.printerId)
    if (!metadata?.jobId) {
      trackedStartGraceUntil.delete(input.printerId)
      return null
    }

    const dispatched = await rootPrisma.printJob.findUnique({
      where: { id: metadata.jobId },
      select: { id: true, jobName: true, taskId: true, printerFilePath: true }
    })
    if (!dispatched) return null

    clearPendingPrintJobSource(input.printerId)
    trackedStartGraceUntil.delete(input.printerId)

    activeJobs.set(input.printerId, dispatched.id)
    activeJobTaskIds.set(input.printerId, normalizeActivePrintTaskId(dispatched.taskId))
    activeJobPrinterFilePaths.set(input.printerId, normalizeExactPrinterFilePath(dispatched.printerFilePath))

    const nextJobName = input.observedJobName || dispatched.jobName || metadata.fileName || metadata.jobId
    await syncActiveJobIdentity(input.printerId, dispatched.id, input.observedTaskId, input.observedPrinterFilePath)
    const superseded = supersededActiveJobs.get(input.printerId)
    if (superseded && superseded.jobId !== dispatched.id) {
      // The printer has now confirmed the replacement start, so the displaced row
      // cannot still be active. Close that exact row without sweeping unrelated
      // recovery records that may need terminal reconciliation.
      await rootPrisma.printJob.updateMany({
        where: { id: superseded.jobId, finishedAt: null },
        data: { finishedAt: new Date(), progressPercent: null, result: 'unknown' }
      })
      await broadcastClosedJobs(input.printerId, [superseded.jobId])
      supersededActiveJobs.delete(input.printerId)
    }

    if (nextJobName && nextJobName !== dispatched.jobName) {
      await rootPrisma.printJob.update({
        where: { id: dispatched.id },
        data: { jobName: nextJobName }
      })
    }

    if (metadata.fileId) {
      scheduleDelayedThumbnailPersist({
        jobId: dispatched.id,
        printerId: input.printerId,
        jobName: nextJobName,
        gcodeFile: printerManager.getStatus(input.printerId)?.gcodeFile ?? null,
        fileId: metadata.fileId ?? null,
        plate: metadata.plate ?? null
      })
    }

    emitRecordedJobStarted({
      jobId: dispatched.id,
      printerId: input.printerId,
      jobName: nextJobName
    })
    return dispatched.id
  })()

  pendingTrackedJobActivations.set(input.printerId, activation)
  try {
    return await activation
  } finally {
    if (pendingTrackedJobActivations.get(input.printerId) === activation) {
      pendingTrackedJobActivations.delete(input.printerId)
    }
  }
}

/** A delayed old activation must not replace a newer observed task's association. */
function assignObservedActiveJob(printerId: string, taskId: string, jobId: string, printerFilePath: string | null): boolean {
  const currentTask = normalizeActivePrintTaskId(printerManager.getStatus(printerId)?.taskId)
  if (currentTask && currentTask !== taskId) return false
  activeJobs.set(printerId, jobId)
  activeJobTaskIds.set(printerId, taskId)
  activeJobPrinterFilePaths.set(printerId, printerFilePath)
  return true
}

async function activateExternalPrintJob(input: {
  observedAt?: string
  printerId: string
  observedJobName: string | null
  taskId: string
  observedPrinterFilePath: string | null
}): Promise<string | null> {
  const firstObservedAt = new Date(input.observedAt ?? new Date().toISOString())
  const activationKey = `${input.printerId}:${input.taskId}`
  const pendingActivation = externalJobActivations.get(activationKey)
  if (pendingActivation) return await pendingActivation

  const activation = (async (): Promise<string | null> => {
    const inferredPlate = inferObservedPrintPlateIndex({
      jobName: input.observedJobName,
      gcodeFile: input.observedPrinterFilePath
    })
    const resolvedIdentity = await resolveExternalPrintIdentity({
      printerId: input.printerId,
      observedJobName: input.observedJobName,
      observedPrinterFilePath: input.observedPrinterFilePath,
      plate: inferredPlate
    })
    const nextObservedJobName = resolvedIdentity.jobName ?? input.observedJobName
    const nextPrinterFilePath = normalizeExactPrinterFilePath(resolvedIdentity.printerFilePath)
    const matchedLibraryFile = await resolveObservedLibraryFile({
      printerId: input.printerId,
      observedJobName: nextObservedJobName,
      observedPrinterFilePath: nextPrinterFilePath
    })
    const existing = await rootPrisma.printJob.findFirst({
      where: {
        printerId: input.printerId,
        finishedAt: null,
        taskId: input.taskId
      },
      orderBy: { startedAt: 'desc' },
      select: { id: true, jobName: true, printerFilePath: true, plate: true, fileId: true, thumbnailPath: true }
    })

    if (existing) {
      const currentPrinterFilePath = normalizeExactPrinterFilePath(existing.printerFilePath)
      assignObservedActiveJob(input.printerId, input.taskId, existing.id, currentPrinterFilePath)
      if (
        (nextObservedJobName && nextObservedJobName !== existing.jobName)
        || (nextPrinterFilePath && nextPrinterFilePath !== currentPrinterFilePath)
        || (inferredPlate != null && inferredPlate !== existing.plate)
      ) {
        await rootPrisma.printJob.update({
          where: { id: existing.id },
          data: {
            ...(nextObservedJobName && nextObservedJobName !== existing.jobName ? { jobName: nextObservedJobName } : {}),
            ...(nextPrinterFilePath && nextPrinterFilePath !== currentPrinterFilePath
              ? { printerFilePath: nextPrinterFilePath }
              : {}),
            ...(inferredPlate != null && inferredPlate !== existing.plate ? { plate: inferredPlate } : {}),
            ...(matchedLibraryFile && matchedLibraryFile.id !== existing.fileId
              ? {
                  fileId: matchedLibraryFile.id,
                  fileName: matchedLibraryFile.name,
                  fileSizeBytes: matchedLibraryFile.sizeBytes,
                  sourceType: 'library'
                }
              : {})
          }
        })
        if (nextPrinterFilePath && activeJobs.get(input.printerId) === existing.id) {
          activeJobPrinterFilePaths.set(input.printerId, nextPrinterFilePath)
        }
      }
      if (matchedLibraryFile && matchedLibraryFile.id !== existing.fileId) {
        // An external print (started off PrintStream) was just attributed to a library
        // file for the first time: count it toward that file's print history.
        await bumpLibraryFilePrintStats(matchedLibraryFile.id, new Date())
      }
      if (matchedLibraryFile && (!existing.thumbnailPath || matchedLibraryFile.id !== existing.fileId)) {
        scheduleDelayedThumbnailPersist({
          jobId: existing.id,
          printerId: input.printerId,
          jobName: nextObservedJobName || input.taskId,
          gcodeFile: nextPrinterFilePath,
          fileId: matchedLibraryFile.id,
          plate: inferredPlate
        })
      }
      await closeDuplicateUnfinishedPrintJobs({
        printerId: input.printerId,
        taskId: input.taskId,
        preferredJobId: existing.id
      })
      const workspaceId = await readPrinterWorkspaceId(input.printerId)
      if (workspaceId) await linkPrintJobFaults(workspaceId, input.printerId, existing.id)
      return existing.id
    }

    const adopted = await adoptLateTrackedStart({
      printerId: input.printerId,
      taskId: input.taskId,
      // The printer's own report only, never the path inferred from the job name: that
      // lookup can name an earlier copy of this upload for a print another app started.
      printerFilePath: normalizeExactPrinterFilePath(input.observedPrinterFilePath),
      observedAt: firstObservedAt
    })
    if (adopted) return adopted

    const created = await createPrintJobStartRecord({
      startedAt: firstObservedAt,
      printerId: input.printerId,
      jobName: nextObservedJobName || input.taskId,
      metadata: {
        jobKind: matchedLibraryFile ? 'file' : 'external',
        jobId: null,
        taskId: input.taskId,
        printerFilePath: nextPrinterFilePath,
        fileId: matchedLibraryFile?.id ?? null,
        fileName: matchedLibraryFile?.name ?? null,
        fileSizeBytes: matchedLibraryFile?.sizeBytes ?? null,
        sourceKind: toPendingSourceKind(matchedLibraryFile?.kind),
        plate: inferredPlate,
        useAms: null,
        bedLevel: null,
        amsMapping: null,
        calibrationOption: null
      }
    })

    assignObservedActiveJob(input.printerId, input.taskId, created.id, nextPrinterFilePath)
    if (matchedLibraryFile) {
      scheduleDelayedThumbnailPersist({
        jobId: created.id,
        printerId: input.printerId,
        jobName: nextObservedJobName || input.taskId,
        gcodeFile: nextPrinterFilePath,
        fileId: matchedLibraryFile.id,
        plate: inferredPlate
      })
    }
    await closeDuplicateUnfinishedPrintJobs({
      printerId: input.printerId,
      taskId: input.taskId,
      preferredJobId: created.id
    })
    emitRecordedJobStarted({
      jobId: created.id,
      printerId: input.printerId,
      jobName: nextObservedJobName || input.taskId
    })
    return created.id
  })()

  externalJobActivations.set(activationKey, activation)
  try {
    return await activation
  } finally {
    if (externalJobActivations.get(activationKey) === activation) {
      externalJobActivations.delete(activationKey)
    }
  }
}

/**
 * Find the PrintStream start that a print the recorder has just seen is a late pickup of.
 *
 * A start the printer did not confirm inside the start grace is closed as `unknown` (see
 * {@link failUnclaimedTrackedStart}), and one reserved just before a server restart is left
 * open with no task id. Either way, if the printer then starts that very upload, the print
 * belongs on the start's own row: that row carries the dispatch id an order part, queue item
 * or calibration is bound to, and its metadata (file, plate, skipped objects) for re-print.
 *
 * Evidence required, all of it:
 * - the row is the newest one on the printer, so no other print was recorded since;
 * - it never ran (no task id) and is still open or closed as `unknown`;
 * - it was a PrintStream start of a printer archive, reserved within
 *   {@link LATE_START_ADOPTION_WINDOW_MS} of this observation;
 * - the printer itself reports that exact archive path. A printer that reports no exact path
 *   (or only `Metadata/plate_N.gcode`) proves nothing, and adopting then could hand a print
 *   started at the printer's screen to an order.
 *
 * Returns the row, or null when the observed print is not such a pickup.
 */
async function readAdoptableTrackedStart(input: {
  printerId: string
  printerFilePath: string | null
  observedAt: Date
}): Promise<{ id: string; jobName: string; fileId: string | null; plate: number | null } | null> {
  if (!input.printerFilePath) return null

  const latest = await rootPrisma.printJob.findFirst({
    where: { printerId: input.printerId, startedAt: { lte: input.observedAt } },
    orderBy: { startedAt: 'desc' },
    select: {
      id: true,
      taskId: true,
      sourceType: true,
      printerFilePath: true,
      startedAt: true,
      finishedAt: true,
      result: true,
      jobName: true,
      fileId: true,
      plate: true
    }
  })
  if (!latest) return null

  const neverRan = normalizeActivePrintTaskId(latest.taskId) == null
  const stillAdoptable = latest.finishedAt == null || latest.result === 'unknown'
  const sameArchive = normalizeExactPrinterFilePath(latest.printerFilePath) === input.printerFilePath
  const recent = input.observedAt.getTime() - latest.startedAt.getTime() <= LATE_START_ADOPTION_WINDOW_MS
  if (latest.sourceType === 'external' || !neverRan || !stillAdoptable || !sameArchive || !recent) return null

  return { id: latest.id, jobName: latest.jobName, fileId: latest.fileId, plate: latest.plate }
}

/**
 * Record a newly observed print on the PrintStream start it is a late pickup of, if it is one
 * (see {@link readAdoptableTrackedStart}): reopen that row under the printer's task id, make it
 * the active job, and announce it started under its own id, so the dispatcher, order parts,
 * the print queue and the post-start object skip all see their print begin.
 *
 * Returns the adopted row id, or null when the caller should record a new external print.
 */
async function adoptLateTrackedStart(input: {
  printerId: string
  taskId: string
  printerFilePath: string | null
  observedAt: Date
}): Promise<string | null> {
  const row = await readAdoptableTrackedStart(input)
  if (!row) return null

  // A closed `unknown` row recorded no stats, filament or finish event, so reopening it has
  // nothing to undo; the guard keeps a concurrent finish from being overwritten.
  // `taskId: null` also keeps a pending activation that claimed the row first from being
  // announced twice. The start time moves to when the printer began, so the duration is the
  // print's own.
  const reopened = await rootPrisma.printJob.updateMany({
    where: { id: row.id, taskId: null, OR: [{ finishedAt: null }, { result: 'unknown' }] },
    data: {
      taskId: input.taskId,
      startedAt: input.observedAt,
      finishedAt: null,
      result: 'unknown',
      progressPercent: null,
      durationSeconds: null
    }
  })
  if (reopened.count === 0) return null

  console.warn(`[print-job-recorder] printer ${input.printerId} started tracked job ${row.id} late; recording it on that job`)
  // A start still registered as pending (its grace ran out while the printer was busy, not
  // idle) is claimed now, so a later status cannot try to activate it a second time.
  if (peekPendingPrintJobSource(input.printerId)?.jobId === row.id) clearPendingPrintJobSource(input.printerId)
  trackedStartGraceUntil.delete(input.printerId)
  // As when a pending start is confirmed: the row this start displaced is no longer running.
  const superseded = supersededActiveJobs.get(input.printerId)
  supersededActiveJobs.delete(input.printerId)
  if (superseded && superseded.jobId !== row.id) {
    await rootPrisma.printJob.updateMany({
      where: { id: superseded.jobId, finishedAt: null },
      data: { finishedAt: new Date(), progressPercent: null, result: 'unknown' }
    })
    await broadcastClosedJobs(input.printerId, [superseded.jobId])
  }
  await assignPendingDispatchedPrintSourceTask(input.printerId, row.id, input.taskId)
  assignObservedActiveJob(input.printerId, input.taskId, row.id, input.printerFilePath)
  await closeDuplicateUnfinishedPrintJobs({
    printerId: input.printerId,
    taskId: input.taskId,
    preferredJobId: row.id
  })
  const workspaceId = await readPrinterWorkspaceId(input.printerId)
  if (workspaceId) await linkPrintJobFaults(workspaceId, input.printerId, row.id)
  if (row.fileId) {
    scheduleDelayedThumbnailPersist({
      jobId: row.id,
      printerId: input.printerId,
      jobName: row.jobName,
      gcodeFile: input.printerFilePath,
      fileId: row.fileId,
      plate: row.plate
    })
  }
  emitRecordedJobStarted({ jobId: row.id, printerId: input.printerId, jobName: row.jobName })
  broadcastJobsChanged(workspaceId)
  return row.id
}

async function persistJobThumbnail(input: {
  jobId: string
  printerId: string
  jobName: string
  gcodeFile: string | null
  fileId: string | null
  plate: number | null
}): Promise<void> {
  try {
    const thumbnailPath = await persistHistoryThumbnailFromLibrary({
      jobId: input.jobId,
      preferredFileIds: [input.fileId],
      plate: input.plate ?? 1
    })
    if (!thumbnailPath) return
    await rootPrisma.printJob.update({
      where: { id: input.jobId },
      data: { thumbnailPath }
    })
  } catch (error) {
    console.error('Failed to persist print job thumbnail', error)
  }
}

async function resolveObservedLibraryFile(input: {
  printerId: string
  observedJobName: string | null
  observedPrinterFilePath: string | null
}): Promise<ObservedLibraryFileMatch | null> {
  const workspaceId = await readPrinterWorkspaceId(input.printerId).catch((error) => {
    console.warn(`[print-job-recorder] workspace lookup failed for printer ${input.printerId} during library match`, (error as Error).message)
    return null
  })
  if (!workspaceId) return null

  const files = await rootPrisma.libraryFile.findMany({
    where: visibleLibraryFilesWhere({ workspaceId }),
    select: { id: true, name: true, storedPath: true, sizeBytes: true, kind: true }
  }).catch((error) => {
    console.warn(`[print-job-recorder] library file lookup failed for printer ${input.printerId}`, (error as Error).message)
    return []
  })
  if (files.length === 0) return null

  const candidates = new Set<string>()
  for (const value of [
    input.observedJobName,
    deriveObservedJobName(input.observedPrinterFilePath, null),
    input.observedPrinterFilePath ? path.basename(input.observedPrinterFilePath) : null
  ]) {
    const normalized = normalizeObservedLibraryReference(value)
    if (normalized) candidates.add(normalized)
  }
  if (candidates.size === 0) return null

  return files.find((file) => {
    const fileCandidates = [
      normalizeObservedLibraryReference(file.name),
      normalizeObservedLibraryReference(file.storedPath),
      normalizeObservedLibraryReference(path.basename(file.storedPath))
    ]
    return fileCandidates.some((candidate) => candidate != null && candidates.has(candidate))
  }) ?? null
}

function normalizeObservedLibraryReference(value: string | null | undefined): string | null {
  const normalizedValue = value?.trim()
  if (!normalizedValue) return null

  return path.basename(normalizedValue)
    .replace(/\.(gcode(?:\.3mf)?|3mf)$/i, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase() || null
}

function toPendingSourceKind(value: string | null | undefined): '3mf' | 'gcode' | null {
  return value === '3mf' || value === 'gcode' ? value : null
}

function normalizeProgressPercent(value: number | null | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  return Math.max(0, Math.min(100, Math.round(value)))
}

function deriveObservedJobName(gcodeFile: string | null | undefined, fallbackTaskId: string | null | undefined): string | null {
  if (typeof gcodeFile === 'string' && gcodeFile.trim().length > 0) {
    const fileName = path.basename(gcodeFile)
    return fileName.replace(/\.(gcode(?:\.3mf)?|3mf)$/i, '')
  }
  return normalizeActivePrintTaskId(fallbackTaskId)
}

async function resolveExternalPrintIdentity(input: {
  printerId: string
  observedJobName: string | null
  observedPrinterFilePath: string | null
  plate: number | null
}): Promise<{ jobName: string | null; printerFilePath: string | null }> {
  const printer = printerManager.getPrinter(input.printerId)
  const observedJobName = input.observedJobName?.trim() || null
  const normalizedObservedPrinterFilePath = normalizeExactPrinterFilePath(input.observedPrinterFilePath)
  if (!printer) {
    return {
      jobName: observedJobName,
      printerFilePath: normalizedObservedPrinterFilePath
    }
  }

  const resolvedPrinterFilePath = normalizedObservedPrinterFilePath && !isMetadataPlateGcodePath(normalizedObservedPrinterFilePath)
    ? normalizedObservedPrinterFilePath
    : await resolvePrinterCoverPath(
      printer,
      observedJobName ?? '',
      normalizedObservedPrinterFilePath ?? buildPlateGcodeFileHint(input.plate),
      { allowLatestFallback: false }
    ).catch(() => null)

  const resolvedPlateName = resolvedPrinterFilePath && input.plate != null
    ? await readPrinterStorageThreeMfIndex(printer, resolvedPrinterFilePath)
      .then((index) => index?.plates.find((entry) => entry.index === input.plate)?.name?.trim() || null)
      .catch(() => null)
    : null

  return {
    jobName: buildResolvedExternalPrintJobName(observedJobName, resolvedPrinterFilePath, resolvedPlateName),
    printerFilePath: resolvedPrinterFilePath ?? normalizedObservedPrinterFilePath
  }
}

export function buildResolvedExternalPrintJobName(
  jobName: string | null | undefined,
  printerFilePath: string | null | undefined,
  plateName: string | null | undefined
): string | null {
  const normalizedPlateName = plateName?.trim()
  const normalizedJobName = jobName?.trim() || null
  const archiveJobName = deriveObservedJobName(printerFilePath ?? null, null)
  if (!normalizedPlateName) return normalizedJobName ?? archiveJobName

  for (const candidate of [normalizedJobName, archiveJobName]) {
    const split = splitGenericObservedPlateJobName(candidate)
    if (!split) continue
    return `${split.title} - ${normalizedPlateName}`
  }

  return normalizedJobName ?? archiveJobName
}

function splitGenericObservedPlateJobName(value: string | null | undefined): { title: string; plateLabel: string } | null {
  const normalizedValue = value?.trim()
  if (!normalizedValue) return null

  const splitIndex = normalizedValue.lastIndexOf(' - ')
  if (splitIndex <= 0) return null

  const title = normalizedValue.slice(0, splitIndex).trim()
  const plateLabel = normalizedValue.slice(splitIndex + 3).trim()
  if (!title || !plateLabel || fallbackPlateNumber(plateLabel) == null) return null

  return { title, plateLabel }
}

function isTerminalPrintJobStage(stage: PrinterStatus['stage']): boolean {
  return stage === 'idle' || stage === 'finished' || stage === 'failed'
}

function scheduleDelayedThumbnailPersist(input: {
  jobId: string
  printerId: string
  jobName: string
  gcodeFile: string | null
  fileId: string | null
  plate: number | null
}): void {
  const timer = setTimeout(() => {
    delayedThumbnailPersists.delete(timer)
    void persistJobThumbnail(input)
  }, PRINT_JOB_THUMBNAIL_PERSIST_DELAY_MS)
  // Best-effort, deferred persist: it must not keep the event loop alive on its own. In the server
  // the HTTP/MQTT handles hold the process open so this still fires; under tests (and at shutdown) an
  // unfired persist is simply dropped instead of pinning the process for the full delay.
  timer.unref()
  delayedThumbnailPersists.add(timer)
}

function clearDelayedThumbnailPersists(): void {
  for (const timer of delayedThumbnailPersists.values()) {
    clearTimeout(timer)
  }
  delayedThumbnailPersists.clear()
}
