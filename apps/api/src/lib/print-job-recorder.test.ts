process.env.NODE_ENV = 'test'

import assert from 'node:assert/strict'
import { createWriteStream } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, mock, test } from 'node:test'
import type { Printer, PrinterStatus } from '@printstream/shared'
import yazl from 'yazl'
import { readRecordedPrintStartOptions } from './print-job-options.js'
import { rootPrisma } from './prisma.js'
import { clearAllPendingPrintJobSources, peekPendingPrintJobSource, registerPendingPrintJobSource } from './pending-print-job-source.js'
import { printerEvents } from './printer-events.js'
import { printerManager } from './printer-manager.js'
import {
  buildResolvedExternalPrintJobName,
  cancelTrackedPrintJobRecord,
  createPrintJobStartRecord,
  failTrackedPrintJobStart,
  finishTrackedPrintJobRecord,
  reserveTrackedPrintJobStart,
  resolveRelevantPrintJobId,
  resolvePrintJobIdByTaskId,
  setPrintJobSnapshotEnsurerForTests,
  startPrintJobRecorder,
  waitForPrintJobRecorderIdle,
  stopPrintJobRecorder,
  upsertTrackedPrintJobRecord
} from './print-job-recorder.js'
import { usePrismaStubs, restorePrismaMethodsAfterEach } from '../test-utils/prisma-stubs.js'

const printer: Printer = {
  id: 'printer-1',
  name: 'Printer 1',
  host: '127.0.0.1',
  serial: 'SERIAL-1',
  accessCode: 'secret',
  model: 'P1S',
  currentPlateType: null,
  currentNozzleDiameters: [],
  position: 0,
  createdAt: new Date(0).toISOString(),
  updatedAt: new Date(0).toISOString()
}

const usePrismaStubsForRace = usePrismaStubs()

const tempDirs = new Set<string>()
beforeEach(() => {
  Object.defineProperty(rootPrisma.printer, 'findUnique', { value: async () => null, configurable: true })
  Object.defineProperty(rootPrisma.workspaceTag, 'findMany', { value: async () => [], configurable: true })
  Object.defineProperty(rootPrisma.filamentSpool, 'findMany', { value: async () => [], configurable: true })
})

afterEach(async () => { await waitForPrintJobRecorderIdle() })

// Snapshot + auto-restore every rootPrisma method the suite overrides, so the tests can keep using
// raw Object.defineProperty at their setup sites without hand-tracking originals or a restore block.
restorePrismaMethodsAfterEach([
  [rootPrisma.workspaceTag, 'findMany'],
  [rootPrisma.filamentSpool, 'findMany'],
  [rootPrisma.printJob, 'findMany'],
  [rootPrisma.printJob, 'findFirst'],
  [rootPrisma.printJob, 'findUnique'],
  [rootPrisma.printJob, 'create'],
  [rootPrisma.printJob, 'update'],
  [rootPrisma.printJob, 'updateMany'],
  [rootPrisma.printer, 'findUnique'],
  [rootPrisma.libraryFile, 'findUnique'],
  [rootPrisma.libraryFile, 'updateMany'],
  [rootPrisma.libraryFile, 'findMany'],
  [rootPrisma.printerStats, 'upsert'],
  [rootPrisma, '$transaction']
])

afterEach(() => {
  stopPrintJobRecorder()
  clearAllPendingPrintJobSources()
  mock.restoreAll()
  setPrintJobSnapshotEnsurerForTests(null)
  return Promise.all(Array.from(tempDirs, async (dir) => rm(dir, { recursive: true, force: true }))).then(() => {
    tempDirs.clear()
  })
})

function installRootTransactionMock(): void {
  Object.defineProperty(rootPrisma, '$transaction', {
    value: async (callback: (tx: typeof rootPrisma) => Promise<unknown>) => callback(rootPrisma),
    configurable: true
  })
}

async function createFilamentUsageArchive(fileName = 'fixture.gcode.3mf'): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'bambu-print-job-usage-'))
  tempDirs.add(dir)
  const filePath = path.join(dir, fileName)
  const zip = new yazl.ZipFile()

  zip.addBuffer(Buffer.from([
    '<config>',
    '  <plate>',
    '    <metadata key="index" value="1"/>',
    '    <metadata key="gcode_file" value="Metadata/plate_1.gcode"/>',
    '    <filament id="1" type="PLA Basic" color="#112233" used_g="12.5" used_m="4.2" group_id="0" nozzle_diameter="0.4"/>',
    '  </plate>',
    '</config>'
  ].join('\n'), 'utf8'), 'Metadata/slice_info.config')

  await new Promise<void>((resolve, reject) => {
    zip.outputStream
      .pipe(createWriteStream(filePath))
      .on('close', resolve)
      .on('error', reject)
    zip.end()
  })

  return filePath
}

// Deadline-based (not iteration-count-based): polls on setImmediate so it resolves the moment the
// async work settles, but a saturated CPU that needs more event-loop turns no longer trips it early.
async function waitForAssertion(assertion: () => void | Promise<void>, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  let lastError: unknown = null
  for (;;) {
    try {
      await assertion()
      return
    } catch (error) {
      lastError = error
    }
    if (Date.now() >= deadline) break
    await new Promise((resolve) => setImmediate(resolve))
  }

  throw lastError
}

test('createPrintJobStartRecord falls back when calibration history columns are missing', async () => {
  let attempts = 0

  Object.defineProperty(rootPrisma.printer, 'findUnique', {
    value: async () => ({ workspaceId: 'workspace-1' }),
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'create', {
    value: async ({ data }: { data: Record<string, unknown> }) => {
      attempts += 1
      if (attempts === 1) {
        assert.equal(data.sourceType, 'calibration')
        assert.equal(data.calibrationOption, 6)
        throw { code: 'P2022' }
      }
      assert.equal('sourceType' in data, false)
      assert.equal('calibrationOption' in data, false)
      return {
        id: 'job-1',
        jobName: String(data.jobName ?? '')
      }
    },
    configurable: true
  })

  const created = await createPrintJobStartRecord({
    printerId: 'printer-1',
    jobName: 'Calibration',
    metadata: {
      jobKind: 'calibration',
      jobId: 'calibration:1',
      fileId: null,
      fileName: null,
      fileSizeBytes: null,
      sourceKind: null,
      plate: null,
      useAms: null,
      bedLevel: null,
      amsMapping: null,
      calibrationOption: 6
    }
  })

  assert.deepEqual(created, {
    id: 'job-1',
    jobName: 'Calibration'
  })
  assert.equal(attempts, 2)
})

// The write half of issue #97: the recorder is the only module that writes `PrintJob`, so if
// the selection does not survive this hop nothing downstream can restore it.
test('createPrintJobStartRecord stores the print-start selection for re-print', async () => {
  let stored: Record<string, unknown> | null = null

  Object.defineProperty(rootPrisma.printer, 'findUnique', {
    value: async () => ({ workspaceId: 'workspace-1' }),
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'create', {
    value: async ({ data }: { data: Record<string, unknown> }) => {
      stored = data
      return { id: 'job-1', jobName: String(data.jobName ?? '') }
    },
    configurable: true
  })

  const tags = [{ id: 'file-tag', entityKind: 'file', name: 'Conch', group: 'Nozzle', color: '#123456' }]
  Object.defineProperty(rootPrisma.workspaceTag, 'findMany', { value: async () => tags, configurable: true })

  // Every option away from its schema default, so a dropped field cannot pass by coincidence.
  const printOptions = {
    bedLevel: 'auto',
    vibrationCompensation: true,
    flowCalibration: 'auto',
    firstLayerInspection: false,
    timelapse: true,
    timelapseStorage: 'internal',
    externalFilamentChangeAssist: true,
    filamentDynamicsCalibration: true,
    nozzleOffsetCalibration: 'off'
  } as const

  await createPrintJobStartRecord({
    printerId: 'printer-1',
    jobName: 'Widget',
    metadata: {
      jobKind: 'file',
      jobId: 'job-1',
      fileId: 'file-1',
      sourceLibraryFileId: 'live-widget',
      fileName: 'widget.3mf',
      fileSizeBytes: 1024,
      sourceKind: '3mf',
      plate: 1,
      useAms: true,
      bedLevel: true,
      amsMapping: null,
      printOptions,
      skippedInstanceIds: [41, 42],
      calibrationOption: null
    }
  })

  // The dialog's object deselection is recorded too, so a re-print leaves the same objects out.
  assert.equal((stored as unknown as { skippedInstanceIdsJson: string | null }).skippedInstanceIdsJson, '[41,42]')
  assert.deepEqual(
    readRecordedPrintStartOptions({
      printOptionsJson: (stored as unknown as { printOptionsJson: string | null }).printOptionsJson,
      bedLevel: (stored as unknown as { bedLevel: boolean | null }).bedLevel
    }),
    printOptions
  )
  assert.equal((stored as unknown as { sourceLibraryFileId: string }).sourceLibraryFileId, 'live-widget')
  tags[0]!.name = 'Renamed later'
  assert.equal(JSON.parse((stored as unknown as { tagSnapshotJson: string }).tagSnapshotJson).tags[0].name, 'Conch')
  // The lossy legacy column still records what it always did, for older readers.
  assert.equal((stored as unknown as { bedLevel: boolean | null }).bedLevel, true)
})

test('reserveTrackedPrintJobStart precreates a durable job id and pending source', async () => {
  const creates: Array<Record<string, unknown>> = []
  const dispatchEvents: Array<{ printerId: string; jobId: string; fileName: string }> = []
  const onDispatchStarting = (event: { printerId: string; jobId: string; fileName: string }) => {
    dispatchEvents.push(event)
  }

  Object.defineProperty(rootPrisma.printer, 'findUnique', {
    value: async () => ({ workspaceId: 'workspace-1' }),
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'findUnique', {
    value: async () => null,
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'create', {
    value: async ({ data }: { data: Record<string, unknown> }) => {
      creates.push(data)
      return {
        id: String(data.id ?? 'job-1'),
        jobName: String(data.jobName ?? '')
      }
    },
    configurable: true
  })

  printerEvents.on('print.job.starting', onDispatchStarting)

  try {
    const jobId = await reserveTrackedPrintJobStart({
      printerId: 'printer-1',
      jobName: 'Cube',
      fileName: 'Cube.3mf',
      metadata: {
        jobKind: 'file',
        jobId: null,
        fileId: 'file-1',
        fileName: 'Cube.3mf',
        fileSizeBytes: 123,
        sourceKind: '3mf',
        plate: 1,
        useAms: true,
        bedLevel: true,
        amsMapping: [0],
        calibrationOption: null
      }
    })

    assert.equal(creates.length, 1)
    assert.equal(creates[0]?.id, jobId)
    assert.equal(creates[0]?.jobName, 'Cube')
    assert.deepEqual(peekPendingPrintJobSource('printer-1'), {
      jobKind: 'file',
      jobId,
      fileId: 'file-1',
      fileName: 'Cube.3mf',
      fileSizeBytes: 123,
      sourceKind: '3mf',
      plate: 1,
      useAms: true,
      bedLevel: true,
      amsMapping: [0],
      calibrationOption: null
    })
    assert.deepEqual(dispatchEvents, [{ printerId: 'printer-1', jobId, taskId: null, fileName: 'Cube.3mf' }])
  } finally {
    printerEvents.off('print.job.starting', onDispatchStarting)
  }
})

test('resolveRelevantPrintJobId only returns active or pending tracked jobs', async () => {
  registerPendingPrintJobSource('printer-1', {
    jobKind: 'file',
    jobId: 'job-pending-1',
    taskId: 'task-pending-1',
    fileId: null,
    fileName: null,
    fileSizeBytes: null,
    sourceKind: 'gcode',
    plate: null,
    useAms: null,
    bedLevel: null,
    amsMapping: null,
    calibrationOption: null
  })

  assert.equal(await resolveRelevantPrintJobId('printer-1'), 'job-pending-1')

  clearAllPendingPrintJobSources()
  assert.equal(await resolveRelevantPrintJobId('printer-1'), null)
})

test('failTrackedPrintJobStart clears the matching pending source and finishes the job', async () => {
  const finished: Array<{ jobId: string; result: string }> = []

  registerPendingPrintJobSource('printer-1', {
    jobKind: 'file',
    jobId: 'job-1',
    fileId: null,
    fileName: null,
    fileSizeBytes: null,
    sourceKind: 'gcode',
    plate: null,
    useAms: null,
    bedLevel: null,
    amsMapping: null,
    calibrationOption: null
  })
  Object.defineProperty(rootPrisma.printJob, 'findUnique', {
    value: async () => ({
      startedAt: new Date('2026-05-03T10:00:00.000Z'),
      finishedAt: null,
      printerId: 'printer-1',
      jobName: 'Cube'
    }),
    configurable: true
  })
  // A start that never ran is closed only while it is still open with no task id.
  Object.defineProperty(rootPrisma.printJob, 'updateMany', {
    value: async (input: { where: { id: string; finishedAt?: null; taskId?: null }; data: Record<string, unknown> }) => {
      assert.equal(input.where.finishedAt, null)
      assert.equal(input.where.taskId, null)
      finished.push({ jobId: input.where.id, result: String(input.data.result ?? '') })
      return { count: 1 }
    },
    configurable: true
  })
  Object.defineProperty(rootPrisma.printerStats, 'upsert', { value: async () => ({}), configurable: true })

  assert.equal(await failTrackedPrintJobStart({ printerId: 'printer-1', jobId: 'job-1' }), true)

  assert.equal(peekPendingPrintJobSource('printer-1'), null)
  assert.deepEqual(finished, [{ jobId: 'job-1', result: 'failed' }])
})

test('job.finished does not synthesize a history row when the start event was missed', async () => {
  const creates: Array<Record<string, unknown>> = []
  const updates: Array<{ where: { id: string }; data: Record<string, unknown> }> = []
  const statsUpserts: Array<Record<string, unknown>> = []
  const finishedEvents: Array<{ jobId: string; result: 'success' | 'failed' | 'cancelled'; snapshotPath: string | null }> = []

  registerPendingPrintJobSource('printer-1', {
    jobKind: 'file',
    jobId: 'dispatch-1',
    taskId: 'task-1',
    fileId: 'file-1',
    fileName: 'Cube.3mf',
    fileSizeBytes: 123,
    sourceKind: '3mf',
    plate: 1,
    useAms: true,
    bedLevel: true,
    amsMapping: [0],
    calibrationOption: null
  })

  Object.defineProperty(rootPrisma.printer, 'findUnique', {
    value: async () => ({ workspaceId: 'workspace-1', serial: 'SERIAL-1' }),
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'findFirst', {
    value: async () => null,
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'create', {
    value: async ({ data }: { data: Record<string, unknown> }) => {
      creates.push(data)
      return {
        id: 'job-1',
        jobName: String(data.jobName ?? '')
      }
    },
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'findUnique', {
    value: async (input: { select?: Record<string, unknown> }) => (
      input.select && 'result' in input.select
        ? {
            id: 'job-1',
            startedAt: new Date('2026-05-03T10:00:00.000Z'),
            printerId: 'printer-1',
            result: 'success',
            durationSeconds: 0,
            filamentUsedGrams: null,
            filamentUsedMeters: null,
            printerStatsRecordedAt: null
          }
        : {
            startedAt: new Date('2026-05-03T10:00:00.000Z')
          }
    ),
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'update', {
    value: async (input: { where: { id: string }; data: Record<string, unknown> }) => {
      updates.push(input)
      return { id: input.where.id }
    },
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'updateMany', {
    value: async () => ({ count: 1 }),
    configurable: true
  })
  Object.defineProperty(rootPrisma.printerStats, 'upsert', {
    value: async (input: Record<string, unknown>) => {
      statsUpserts.push(input)
      return input
    },
    configurable: true
  })
  installRootTransactionMock()
  mock.method(printerManager, 'getStatus', () => ({ progressPercent: 100, taskId: 'task-1' }) as never)
  mock.method(printerManager, 'getPrinter', () => printer)
  setPrintJobSnapshotEnsurerForTests(async () => null)

  startPrintJobRecorder()
  printerEvents.on('print-job.finished', (event) => {
    finishedEvents.push({ jobId: event.jobId, result: event.result, snapshotPath: event.snapshotPath })
  })
  printerEvents.emit('job.finished', { printer, jobName: 'Cube.3mf', result: 'success' })
  await new Promise((resolve) => setImmediate(resolve))

  assert.equal(creates.length, 0)
  assert.equal(updates.length, 0)
  assert.equal(statsUpserts.length, 0)
  assert.deepEqual(finishedEvents, [])
})

test('finishTrackedPrintJobRecord resolves filament usage when the job ends', async () => {
  const updates: Array<{ where: { id: string }; data: Record<string, unknown> }> = []
  let filamentLookupCount = 0

  const jobState: {
    startedAt: Date
    finishedAt: Date | null
    workspaceId: string
    printerId: string
    jobName: string
    sourceType: 'library'
    fileId: string | null
    plate: number | null
    result: string
    durationSeconds: number | null
    filamentUsedGrams: number | null
    filamentUsedMeters: number | null
    printerStatsRecordedAt: Date | null
  } = {
    startedAt: new Date('2026-05-03T10:00:00.000Z'),
    finishedAt: null,
    workspaceId: 'workspace-1',
    printerId: 'printer-1',
    jobName: 'Cube.3mf',
    sourceType: 'library' as const,
    fileId: 'file-1',
    plate: 1,
    result: 'success',
    durationSeconds: 600,
    filamentUsedGrams: 42,
    filamentUsedMeters: 11,
    printerStatsRecordedAt: null
  }

  Object.defineProperty(rootPrisma.printJob, 'findUnique', {
    value: async (input: { select?: Record<string, unknown> }) => {
      if (input.select && 'result' in input.select) {
        return jobState
      }
      return {
        startedAt: jobState.startedAt,
        finishedAt: jobState.finishedAt,
        workspaceId: jobState.workspaceId,
        printerId: jobState.printerId,
        jobName: jobState.jobName,
        sourceType: jobState.sourceType,
        fileId: jobState.fileId,
        plate: jobState.plate
      }
    },
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'update', {
    value: async (input: { where: { id: string }; data: Record<string, unknown> }) => {
      updates.push(input)
      jobState.finishedAt = (input.data.finishedAt as Date | null | undefined) ?? jobState.finishedAt
      jobState.durationSeconds = (input.data.durationSeconds as number | null | undefined) ?? jobState.durationSeconds
      jobState.result = String(input.data.result ?? jobState.result)
      jobState.filamentUsedGrams = (input.data.filamentUsedGrams as number | null | undefined) ?? jobState.filamentUsedGrams
      jobState.filamentUsedMeters = (input.data.filamentUsedMeters as number | null | undefined) ?? jobState.filamentUsedMeters
      return { id: input.where.id }
    },
    configurable: true
  })
  Object.defineProperty(rootPrisma.libraryFile, 'findUnique', {
    value: async () => {
      filamentLookupCount += 1
      return {
        workspaceId: 'workspace-2',
        kind: '3mf',
        ownerBridgeId: null,
        storedPath: 'other-workspace.3mf'
      }
    },
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'updateMany', {
    value: async () => ({ count: 1 }),
    configurable: true
  })
  Object.defineProperty(rootPrisma.printer, 'findUnique', {
    value: async () => ({ workspaceId: 'workspace-1', serial: 'SERIAL-1' }),
    configurable: true
  })
  Object.defineProperty(rootPrisma.printerStats, 'upsert', {
    value: async () => ({ ok: true }),
    configurable: true
  })
  installRootTransactionMock()

  await finishTrackedPrintJobRecord({
    jobId: 'job-1',
    result: 'success'
  })

  assert.equal(filamentLookupCount, 1)
  assert.equal(updates.length, 1)
  assert.equal(updates[0]?.data.filamentUsedGrams, null)
  assert.equal(updates[0]?.data.filamentUsedMeters, null)
})

test('finishTrackedPrintJobRecord records filament usage for sliced .gcode.3mf library jobs', async () => {
  const archivePath = await createFilamentUsageArchive()
  const updates: Array<{ where: { id: string }; data: Record<string, unknown> }> = []
  const statsUpserts: Array<Record<string, unknown>> = []

  const jobState: {
    startedAt: Date
    finishedAt: Date | null
    workspaceId: string
    printerId: string
    jobName: string
    sourceType: 'library'
    fileId: string | null
    plate: number | null
    result: string
    durationSeconds: number | null
    filamentUsedGrams: number | null
    filamentUsedMeters: number | null
    printerStatsRecordedAt: Date | null
  } = {
    startedAt: new Date('2026-05-03T10:00:00.000Z'),
    finishedAt: null,
    workspaceId: 'workspace-1',
    printerId: 'printer-1',
    jobName: 'Cube.gcode.3mf',
    sourceType: 'library',
    fileId: 'file-1',
    plate: 1,
    result: 'success',
    durationSeconds: 600,
    filamentUsedGrams: null,
    filamentUsedMeters: null,
    printerStatsRecordedAt: null
  }

  Object.defineProperty(rootPrisma.printJob, 'findUnique', {
    value: async (input: { select?: Record<string, unknown> }) => {
      if (input.select && 'result' in input.select) {
        return jobState
      }
      return {
        startedAt: jobState.startedAt,
        finishedAt: jobState.finishedAt,
        workspaceId: jobState.workspaceId,
        printerId: jobState.printerId,
        jobName: jobState.jobName,
        sourceType: jobState.sourceType,
        fileId: jobState.fileId,
        plate: jobState.plate
      }
    },
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'update', {
    value: async (input: { where: { id: string }; data: Record<string, unknown> }) => {
      updates.push(input)
      jobState.finishedAt = (input.data.finishedAt as Date | null | undefined) ?? jobState.finishedAt
      jobState.durationSeconds = (input.data.durationSeconds as number | null | undefined) ?? jobState.durationSeconds
      jobState.result = String(input.data.result ?? jobState.result)
      jobState.filamentUsedGrams = (input.data.filamentUsedGrams as number | null | undefined) ?? jobState.filamentUsedGrams
      jobState.filamentUsedMeters = (input.data.filamentUsedMeters as number | null | undefined) ?? jobState.filamentUsedMeters
      return { id: input.where.id }
    },
    configurable: true
  })
  Object.defineProperty(rootPrisma.libraryFile, 'findUnique', {
    value: async () => ({
      workspaceId: 'workspace-1',
      kind: 'gcode',
      ownerBridgeId: null,
      storedPath: archivePath
    }),
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'updateMany', {
    value: async () => ({ count: 1 }),
    configurable: true
  })
  Object.defineProperty(rootPrisma.printer, 'findUnique', {
    value: async () => ({ workspaceId: 'workspace-1', serial: 'SERIAL-1' }),
    configurable: true
  })
  Object.defineProperty(rootPrisma.printerStats, 'upsert', {
    value: async (input: Record<string, unknown>) => {
      statsUpserts.push(input)
      return { ok: true }
    },
    configurable: true
  })
  installRootTransactionMock()

  await finishTrackedPrintJobRecord({
    jobId: 'job-1',
    result: 'success'
  })

  assert.equal(updates.length, 1)
  assert.equal(updates[0]?.data.filamentUsedGrams, 12.5)
  assert.equal(updates[0]?.data.filamentUsedMeters, 4.2)
  assert.equal(statsUpserts.length, 1)
  assert.deepEqual(statsUpserts[0]?.update, {
    totalPrints: { increment: 1 },
    successfulPrints: { increment: 1 },
    failedPrints: { increment: 0 },
    cancelledPrints: { increment: 0 },
    successfulPrintDurationSeconds: { increment: updates[0]?.data.durationSeconds },
    failedPrintDurationSeconds: { increment: 0 },
    cancelledPrintDurationSeconds: { increment: 0 },
    wastedPrintDurationSeconds: { increment: 0 },
    trackedFilamentPrints: { increment: 1 },
    filamentUsedGrams: { increment: 12.5 },
    successfulFilamentUsedGrams: { increment: 12.5 },
    failedFilamentUsedGrams: { increment: 0 },
    cancelledFilamentUsedGrams: { increment: 0 },
    wastedFilamentUsedGrams: { increment: 0 },
    filamentUsedMeters: { increment: 4.2 },
    successfulFilamentUsedMeters: { increment: 4.2 },
    failedFilamentUsedMeters: { increment: 0 },
    cancelledFilamentUsedMeters: { increment: 0 },
    wastedFilamentUsedMeters: { increment: 0 }
  })
})

test('status reconciliation closes an unfinished persisted job once a restored printer is idle again', async () => {
  const updates: Array<{ where: { id: string }; data: Record<string, unknown> }> = []

  Object.defineProperty(rootPrisma.printJob, 'findMany', {
    value: async () => ([{
      id: 'job-1',
      printerId: 'printer-1',
      taskId: 'task-idle',
      jobName: 'job-1',
      printerFilePath: null,
      sourceType: 'external',
      fileId: null,
      thumbnailPath: null,
      startedAt: new Date('2026-05-03T10:00:00.000Z')
    }]),
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'findUnique', {
    value: async () => ({ startedAt: new Date('2026-05-03T10:00:00.000Z'), finishedAt: null }),
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'update', {
    value: async (input: { where: { id: string }; data: Record<string, unknown> }) => {
      updates.push(input)
      return { id: input.where.id }
    },
    configurable: true
  })

  startPrintJobRecorder()
  printerEvents.emit('status', {
    printerId: 'printer-1',
    taskId: 'task-idle',
    online: true,
    stage: 'idle',
    progressPercent: 42
  } as never)
  await new Promise((resolve) => setImmediate(resolve))

  assert.equal(updates.length, 1)
  assert.equal(updates[0]?.where.id, 'job-1')
  assert.equal(updates[0]?.data.result, 'unknown')
  assert.equal(updates[0]?.data.progressPercent, 42)
  assert.ok(updates[0]?.data.finishedAt instanceof Date)
})

test('status reconciliation closes stale unfinished jobs when a terminal status no longer includes a task id', async () => {
  const updates: Array<{ where: { id: string }; data: Record<string, unknown> }> = []
  const updateManyCalls: Array<{ where: Record<string, unknown>; data: Record<string, unknown> }> = []
  const unfinishedJobIds = new Set(['job-new', 'job-old'])

  Object.defineProperty(rootPrisma.printer, 'findUnique', {
    value: async () => ({ workspaceId: 'workspace-1' }),
    configurable: true
  })

  Object.defineProperty(rootPrisma.printJob, 'findMany', {
    value: async ({ where }: { where: { printerId: string; finishedAt: null; taskId?: string } }) => {
      const rows = [{
        id: 'job-new',
        printerId: 'printer-1',
        taskId: 'task-old',
        jobName: 'Newest job',
        printerFilePath: null,
        sourceType: 'external',
        fileId: null,
        thumbnailPath: null,
        startedAt: new Date('2026-05-03T11:00:00.000Z')
      }, {
        id: 'job-old',
        printerId: 'printer-1',
        taskId: null,
        jobName: 'Older stale job',
        printerFilePath: null,
        sourceType: 'external',
        fileId: null,
        thumbnailPath: null,
        startedAt: new Date('2026-05-03T10:00:00.000Z')
      }].filter((row) => unfinishedJobIds.has(row.id))

      if (where.taskId) {
        return rows.filter((row) => row.taskId === where.taskId)
      }

      return rows
    },
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'findUnique', {
    value: async ({ where }: { where: { id: string } }) => {
      if (where.id !== 'job-new') return null
      return {
        startedAt: new Date('2026-05-03T11:00:00.000Z'),
        finishedAt: null,
        printerId: 'printer-1',
        jobName: 'Newest job',
        taskId: 'task-old',
        workspaceId: 'workspace-1',
        sourceType: 'external',
        fileId: null,
        plate: null
      }
    },
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'update', {
    value: async (input: { where: { id: string }; data: Record<string, unknown> }) => {
      updates.push(input)
      unfinishedJobIds.delete(input.where.id)
      return { id: input.where.id }
    },
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'updateMany', {
    value: async (input: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      updateManyCalls.push(input)
      const ids = ((input.where.id as { in?: string[] } | undefined)?.in) ?? []
      for (const id of ids) unfinishedJobIds.delete(id)
      return { count: 1 }
    },
    configurable: true
  })

  startPrintJobRecorder()
  printerEvents.emit('status', {
    printerId: 'printer-1',
    taskId: null,
    online: true,
    stage: 'idle',
    progressPercent: 42
  } as never)

  await waitForAssertion(() => {
    assert.equal(updates.length, 1)
    assert.equal(updateManyCalls.length, 1)
  })

  assert.equal(updates[0]?.where.id, 'job-new')
  assert.equal(updates[0]?.data.result, 'unknown')
  assert.equal(updates[0]?.data.progressPercent, 42)
  assert.deepEqual(updateManyCalls[0]?.where, { id: { in: ['job-old'] }, startedAt: { lte: updates[0]?.data.finishedAt } })
  assert.equal(updateManyCalls[0]?.data.result, 'unknown')
  assert.equal(updateManyCalls[0]?.data.progressPercent, null)
})

test('status reconciliation does not give a start that never ran the result of a task it was never seen running', async () => {
  const updates: Array<{ where: { id: string }; data: Record<string, unknown> }> = []
  const updateManyCalls: Array<{ where: Record<string, unknown>; data: Record<string, unknown> }> = []
  const unfinishedJobIds = new Set(['job-new', 'job-old'])

  Object.defineProperty(rootPrisma.printer, 'findUnique', {
    value: async () => ({ workspaceId: 'workspace-1' }),
    configurable: true
  })

  Object.defineProperty(rootPrisma.printJob, 'findMany', {
    value: async ({ where }: { where: { printerId: string; finishedAt: null; taskId?: string } }) => {
      const rows = [{
        id: 'job-new',
        printerId: 'printer-1',
        taskId: null,
        jobName: 'Newest job',
        printerFilePath: null,
        sourceType: 'external',
        fileId: null,
        thumbnailPath: null,
        startedAt: new Date('2026-05-03T11:00:00.000Z')
      }, {
        id: 'job-old',
        printerId: 'printer-1',
        taskId: null,
        jobName: 'Older stale job',
        printerFilePath: null,
        sourceType: 'external',
        fileId: null,
        thumbnailPath: null,
        startedAt: new Date('2026-05-03T10:00:00.000Z')
      }].filter((row) => unfinishedJobIds.has(row.id))

      if (where.taskId) return []
      return rows
    },
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'findUnique', {
    value: async ({ where }: { where: { id: string } }) => {
      if (where.id !== 'job-new') return null
      return {
        startedAt: new Date('2026-05-03T11:00:00.000Z'),
        finishedAt: null,
        printerId: 'printer-1',
        jobName: 'Newest job',
        taskId: null,
        workspaceId: 'workspace-1',
        sourceType: 'external',
        fileId: null,
        plate: null
      }
    },
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'update', {
    value: async (input: { where: { id: string }; data: Record<string, unknown> }) => {
      updates.push(input)
      unfinishedJobIds.delete(input.where.id)
      return { id: input.where.id }
    },
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'updateMany', {
    value: async (input: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      updateManyCalls.push(input)
      const ids = ((input.where.id as { in?: string[] } | undefined)?.in) ?? []
      for (const id of ids) unfinishedJobIds.delete(id)
      return { count: 1 }
    },
    configurable: true
  })

  startPrintJobRecorder()
  printerEvents.emit('status', {
    printerId: 'printer-1',
    taskId: 'task-finished',
    online: true,
    stage: 'finished',
    progressPercent: 100
  } as never)

  await waitForAssertion(() => {
    assert.equal(updates.length, 1)
    assert.equal(updateManyCalls.length, 1)
  })

  // The printer reports a task no open row was seen running and names no archive, so its
  // `finished` stage may be the previous print's: the open row closes as `unknown`.
  assert.equal(updates[0]?.where.id, 'job-new')
  assert.equal(updates[0]?.data.result, 'unknown')
  assert.equal(updates[0]?.data.progressPercent, 100)
  assert.deepEqual(updateManyCalls[0]?.where, { id: { in: ['job-old'] }, startedAt: { lte: updates[0]?.data.finishedAt } })
  assert.equal(updateManyCalls[0]?.data.result, 'unknown')
})

test('status reconciliation closes unrelated stale unfinished jobs after matching the terminal task', async () => {
  const updates: Array<{ where: { id: string }; data: Record<string, unknown> }> = []
  const updateManyCalls: Array<{ where: Record<string, unknown>; data: Record<string, unknown> }> = []
  const unfinishedJobIds = new Set(['job-current', 'job-old'])

  Object.defineProperty(rootPrisma.printer, 'findUnique', {
    value: async () => ({ workspaceId: 'workspace-1' }),
    configurable: true
  })

  Object.defineProperty(rootPrisma.printJob, 'findMany', {
    value: async ({ where }: { where: { printerId: string; finishedAt: null; taskId?: string } }) => {
      const rows = [{
        id: 'job-current',
        printerId: 'printer-1',
        taskId: 'task-finished',
        jobName: 'Current job',
        printerFilePath: null,
        sourceType: 'external',
        fileId: null,
        thumbnailPath: null,
        startedAt: new Date('2026-05-03T11:00:00.000Z')
      }, {
        id: 'job-old',
        printerId: 'printer-1',
        taskId: null,
        jobName: 'Older stale job',
        printerFilePath: null,
        sourceType: 'external',
        fileId: null,
        thumbnailPath: null,
        startedAt: new Date('2026-05-03T10:00:00.000Z')
      }].filter((row) => unfinishedJobIds.has(row.id))

      if (where.taskId) return rows.filter((row) => row.taskId === where.taskId)
      return rows
    },
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'findUnique', {
    value: async ({ where }: { where: { id: string } }) => {
      if (where.id !== 'job-current') return null
      return {
        startedAt: new Date('2026-05-03T11:00:00.000Z'),
        finishedAt: null,
        printerId: 'printer-1',
        jobName: 'Current job',
        taskId: 'task-finished',
        workspaceId: 'workspace-1',
        sourceType: 'external',
        fileId: null,
        plate: null
      }
    },
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'update', {
    value: async (input: { where: { id: string }; data: Record<string, unknown> }) => {
      updates.push(input)
      unfinishedJobIds.delete(input.where.id)
      return { id: input.where.id }
    },
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'updateMany', {
    value: async (input: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      updateManyCalls.push(input)
      const ids = ((input.where.id as { in?: string[] } | undefined)?.in) ?? []
      for (const id of ids) unfinishedJobIds.delete(id)
      return { count: 1 }
    },
    configurable: true
  })

  startPrintJobRecorder()
  printerEvents.emit('status', {
    printerId: 'printer-1',
    taskId: 'task-finished',
    online: true,
    stage: 'finished',
    progressPercent: 100
  } as never)

  await waitForAssertion(() => {
    assert.equal(updates.length, 1)
    assert.equal(updateManyCalls.length, 1)
  })

  assert.equal(updates[0]?.where.id, 'job-current')
  assert.equal(updates[0]?.data.result, 'success')
  assert.deepEqual(updateManyCalls[0]?.where, { id: { in: ['job-old'] }, startedAt: { lte: updates[0]?.data.finishedAt } })
  assert.equal(updateManyCalls[0]?.data.result, 'unknown')
})

test('status reconciliation stores a snapshot when a restored printer reports a failed print', async () => {
  const updates: Array<{ where: { id: string }; data: Record<string, unknown> }> = []
  const snapshotCalls: Array<{ printerId: string; jobId: string }> = []
  const jobId = 'job-failed-snapshot'

  Object.defineProperty(rootPrisma.printJob, 'findMany', {
    value: async () => ([{
      id: jobId,
      printerId: 'printer-1',
      taskId: 'task-failed',
      jobName: jobId,
      printerFilePath: null,
      sourceType: 'external',
      fileId: null,
      thumbnailPath: null,
      startedAt: new Date('2026-05-03T10:00:00.000Z')
    }]),
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'findUnique', {
    value: async () => ({ startedAt: new Date('2026-05-03T10:00:00.000Z'), finishedAt: null, printerId: 'printer-1' }),
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'update', {
    value: async (input: { where: { id: string }; data: Record<string, unknown> }) => {
      updates.push(input)
      return { id: input.where.id }
    },
    configurable: true
  })
  mock.method(printerManager, 'getPrinter', () => printer)
  setPrintJobSnapshotEnsurerForTests(async (snapshotPrinter, snapshotJobId) => {
    snapshotCalls.push({ printerId: snapshotPrinter.id, jobId: snapshotJobId })
    return `${snapshotJobId}.jpg`
  })

  startPrintJobRecorder()
  printerEvents.emit('status', {
    printerId: 'printer-1',
    taskId: 'task-failed',
    online: true,
    stage: 'failed',
    progressPercent: 57
  } as never)
  await new Promise((resolve) => setImmediate(resolve))

  assert.equal(updates.length, 1)
  assert.equal(updates[0]?.where.id, jobId)
  assert.equal(updates[0]?.data.result, 'failed')
  assert.deepEqual(snapshotCalls, [{ printerId: 'printer-1', jobId }])
})

test('status reconciliation stores a snapshot when a restored printer reports a finished print', async () => {
  const updates: Array<{ where: { id: string }; data: Record<string, unknown> }> = []
  const snapshotCalls: Array<{ printerId: string; jobId: string }> = []
  const jobId = 'job-finished-snapshot'

  Object.defineProperty(rootPrisma.printJob, 'findMany', {
    value: async () => ([{
      id: jobId,
      printerId: 'printer-1',
      taskId: 'task-finished',
      jobName: jobId,
      printerFilePath: null,
      sourceType: 'external',
      fileId: null,
      thumbnailPath: null,
      startedAt: new Date('2026-05-03T10:00:00.000Z')
    }]),
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'findUnique', {
    value: async () => ({ startedAt: new Date('2026-05-03T10:00:00.000Z'), finishedAt: null, printerId: 'printer-1' }),
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'update', {
    value: async (input: { where: { id: string }; data: Record<string, unknown> }) => {
      updates.push(input)
      return { id: input.where.id }
    },
    configurable: true
  })
  mock.method(printerManager, 'getPrinter', () => printer)
  setPrintJobSnapshotEnsurerForTests(async (snapshotPrinter, snapshotJobId) => {
    snapshotCalls.push({ printerId: snapshotPrinter.id, jobId: snapshotJobId })
    return `${snapshotJobId}.jpg`
  })

  startPrintJobRecorder()
  printerEvents.emit('status', {
    printerId: 'printer-1',
    taskId: 'task-finished',
    online: true,
    stage: 'finished',
    progressPercent: 100
  } as never)
  await new Promise((resolve) => setImmediate(resolve))

  assert.equal(updates.length, 1)
  assert.equal(updates[0]?.where.id, jobId)
  assert.equal(updates[0]?.data.result, 'success')
  assert.deepEqual(snapshotCalls, [{ printerId: 'printer-1', jobId }])
})

test('job.finished stores a snapshot for cancelled jobs before emitting the recorded finish event', async () => {
  const finishedEvents: Array<{ jobId: string; snapshotPath: string | null; result: 'success' | 'failed' | 'cancelled' }> = []
  const snapshotCalls: Array<{ printerId: string; jobId: string }> = []

  Object.defineProperty(rootPrisma.printJob, 'findMany', {
    value: async () => ([{
      id: 'job-1',
      printerId: 'printer-1',
      taskId: 'task-cancelled',
      jobName: 'Cube.3mf',
      printerFilePath: null,
      sourceType: 'external',
      fileId: null,
      thumbnailPath: null,
      startedAt: new Date('2026-05-03T10:00:00.000Z')
    }]),
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'findUnique', {
    value: async ({ where }: { where: { id: string } }) => {
      if (where.id === 'job-1') return { startedAt: new Date('2026-05-03T10:00:00.000Z') }
      return null
    },
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'update', {
    value: async (input: { where: { id: string }; data: Record<string, unknown> }) => ({
      id: input.where.id,
      ...input.data
    }),
    configurable: true
  })
  mock.method(printerManager, 'getStatus', () => ({ progressPercent: 55, taskId: 'task-cancelled' }) as never)
  mock.method(printerManager, 'getPrinter', () => printer)
  setPrintJobSnapshotEnsurerForTests(async (snapshotPrinter, snapshotJobId) => {
    snapshotCalls.push({ printerId: snapshotPrinter.id, jobId: snapshotJobId })
    return `${snapshotJobId}.jpg`
  })

  startPrintJobRecorder()
  printerEvents.on('print-job.finished', (event) => {
    finishedEvents.push({ jobId: event.jobId, snapshotPath: event.snapshotPath, result: event.result })
  })
  printerEvents.emit('job.finished', { printer, jobName: 'Cube.3mf', result: 'cancelled' })
  await new Promise((resolve) => setImmediate(resolve))

  assert.deepEqual(snapshotCalls, [{ printerId: 'printer-1', jobId: 'job-1' }])
  assert.deepEqual(finishedEvents, [{ jobId: 'job-1', snapshotPath: 'job-1.jpg', result: 'cancelled' }])
})

test('job.started reuses the dispatched unfinished row by id when the printer reports a different job name', async () => {
  const updates: Array<{ where: { id: string }; data: Record<string, unknown> }> = []
  let createCalls = 0

  registerPendingPrintJobSource('printer-1', {
    jobKind: 'file',
    jobId: 'dispatch-1',
    fileId: 'file-1',
    fileName: 'Cube.3mf',
    fileSizeBytes: 123,
    sourceKind: '3mf',
    plate: 1,
    useAms: true,
    bedLevel: true,
    amsMapping: [0],
    calibrationOption: null
  })

  Object.defineProperty(rootPrisma.printJob, 'findUnique', {
    value: async ({ where }: { where: { id: string } }) => {
      if (where.id !== 'dispatch-1') return null
      return { id: 'dispatch-1', jobName: 'Queued print', taskId: null }
    },
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'findFirst', {
    value: async () => {
      throw new Error('job.started should reuse the dispatched row before falling back to jobName matching')
    },
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'create', {
    value: async () => {
      createCalls += 1
      return { id: 'created-late', jobName: 'created-late' }
    },
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'update', {
    value: async (input: { where: { id: string }; data: Record<string, unknown> }) => {
      updates.push(input)
      return { id: input.where.id }
    },
    configurable: true
  })
  mock.method(printerManager, 'getStatus', () => ({ gcodeFile: 'Metadata/plate_1.gcode', taskId: null }) as never)

  startPrintJobRecorder()
  printerEvents.emit('job.started', { printer, jobName: 'Cube - Plate 1' })
  await new Promise((resolve) => setImmediate(resolve))

  assert.equal(createCalls, 0)
  assert.equal(updates.length, 1)
  assert.equal(updates[0]?.where.id, 'dispatch-1')
  assert.equal(updates[0]?.data.jobName, 'Cube - Plate 1')
})

test('job.started reuses the dispatched unfinished row by id when the printer reports a different live task id', async () => {
  const updates: Array<{ where: { id: string }; data: Record<string, unknown> }> = []

  registerPendingPrintJobSource('printer-1', {
    jobKind: 'file',
    jobId: 'dispatch-1',
    fileId: 'file-1',
    fileName: 'Cube.3mf',
    fileSizeBytes: 123,
    sourceKind: '3mf',
    plate: 1,
    useAms: true,
    bedLevel: true,
    amsMapping: [0],
    calibrationOption: null
  })

  Object.defineProperty(rootPrisma.printJob, 'findUnique', {
    value: async ({ where }: { where: { id: string } }) => {
      if (where.id !== 'dispatch-1') return null
      return { id: 'dispatch-1', jobName: 'Queued print', taskId: null }
    },
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'update', {
    value: async (input: { where: { id: string }; data: Record<string, unknown> }) => {
      updates.push(input)
      return { id: input.where.id }
    },
    configurable: true
  })
  mock.method(printerManager, 'getStatus', () => ({ gcodeFile: 'Metadata/plate_1.gcode', taskId: 'printer-task' }) as never)

  startPrintJobRecorder()
  printerEvents.emit('job.started', { printer, jobName: 'Queued print' })
  await waitForAssertion(() => {
    assert.equal(updates.length, 1)
  })

  assert.equal(updates.length, 1)
  assert.equal(updates[0]?.where.id, 'dispatch-1')
  assert.equal(updates[0]?.data.taskId, 'printer-task')
})

test('status syncs the tracked BH job to the printer task id when it appears after start', async () => {
  const updates: Array<{ where: { id: string }; data: Record<string, unknown> }> = []

  registerPendingPrintJobSource('printer-1', {
    jobKind: 'file',
    jobId: 'dispatch-1',
    fileId: 'file-1',
    fileName: 'Cube.3mf',
    fileSizeBytes: 123,
    sourceKind: '3mf',
    plate: 1,
    useAms: true,
    bedLevel: true,
    amsMapping: [0],
    calibrationOption: null
  })

  Object.defineProperty(rootPrisma.printJob, 'findUnique', {
    value: async ({ where }: { where: { id: string } }) => {
      if (where.id !== 'dispatch-1') return null
      return { id: 'dispatch-1', jobName: 'Queued print', taskId: null }
    },
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'update', {
    value: async (input: { where: { id: string }; data: Record<string, unknown> }) => {
      updates.push(input)
      return { id: input.where.id }
    },
    configurable: true
  })

  let currentTaskId: string | null = null
  mock.method(printerManager, 'getStatus', () => ({ gcodeFile: 'Metadata/plate_1.gcode', taskId: currentTaskId }) as never)

  startPrintJobRecorder()
  printerEvents.emit('job.started', { printer, jobName: 'Queued print' })
  await new Promise((resolve) => setImmediate(resolve))

  currentTaskId = 'printer-task'
  printerEvents.emit('status', {
    printerId: 'printer-1',
    online: true,
    stage: 'printing',
    taskId: 'printer-task'
  } as PrinterStatus)
  await waitForAssertion(() => {
    assert.equal(updates.length, 1)
  })

  assert.equal(updates.length, 1)
  assert.equal(updates[0]?.where.id, 'dispatch-1')
  assert.equal(updates[0]?.data.taskId, 'printer-task')
})

test('status sync stores an exact printer archive path when the printer exposes it after start', async () => {
  const updates: Array<{ where: { id: string }; data: Record<string, unknown> }> = []

  registerPendingPrintJobSource('printer-1', {
    jobKind: 'file',
    jobId: 'dispatch-1',
    fileId: 'file-1',
    fileName: 'Cube.3mf',
    fileSizeBytes: 123,
    sourceKind: '3mf',
    plate: 1,
    useAms: true,
    bedLevel: true,
    amsMapping: [0],
    calibrationOption: null
  })

  Object.defineProperty(rootPrisma.printJob, 'findUnique', {
    value: async ({ where }: { where: { id: string } }) => {
      if (where.id !== 'dispatch-1') return null
      return { id: 'dispatch-1', jobName: 'Queued print', taskId: null, printerFilePath: null }
    },
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'update', {
    value: async (input: { where: { id: string }; data: Record<string, unknown> }) => {
      updates.push(input)
      return { id: input.where.id }
    },
    configurable: true
  })

  let currentStatus: { gcodeFile: string | null; taskId: string | null } = {
    gcodeFile: 'Metadata/plate_1.gcode',
    taskId: null
  }
  mock.method(printerManager, 'getStatus', () => currentStatus as never)

  startPrintJobRecorder()
  printerEvents.emit('job.started', { printer, jobName: 'Queued print' })
  await new Promise((resolve) => setImmediate(resolve))

  currentStatus = {
    gcodeFile: '/cache/Current Print.gcode.3mf',
    taskId: 'printer-task'
  }
  printerEvents.emit('status', {
    printerId: 'printer-1',
    online: true,
    stage: 'printing',
    taskId: 'printer-task',
    gcodeFile: '/cache/Current Print.gcode.3mf'
  } as PrinterStatus)

  await waitForAssertion(() => {
    assert.equal(updates.length, 1)
  })

  assert.equal(updates[0]?.where.id, 'dispatch-1')
  assert.equal(updates[0]?.data.taskId, 'printer-task')
  assert.equal(updates[0]?.data.printerFilePath, '/cache/Current Print.gcode.3mf')
})

test('status within the tracked start grace binds the printer task id back to the pending BH job', async () => {
  const updates: Array<{ where: { id: string }; data: Record<string, unknown> }> = []

  registerPendingPrintJobSource('printer-1', {
    jobKind: 'file',
    jobId: 'dispatch-1',
    fileId: 'file-1',
    fileName: 'Cube.3mf',
    fileSizeBytes: 123,
    sourceKind: '3mf',
    plate: 1,
    useAms: true,
    bedLevel: true,
    amsMapping: [0],
    calibrationOption: null
  })

  Object.defineProperty(rootPrisma.printJob, 'findUnique', {
    value: async ({ where }: { where: { id: string } }) => {
      if (where.id !== 'dispatch-1') return null
      return { id: 'dispatch-1', jobName: 'Queued print', taskId: null }
    },
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'update', {
    value: async (input: { where: { id: string }; data: Record<string, unknown> }) => {
      updates.push(input)
      return { id: input.where.id }
    },
    configurable: true
  })

  startPrintJobRecorder()
  printerEvents.emit('print.job.starting', {
    printerId: 'printer-1',
    jobId: 'dispatch-1',
    taskId: null,
    fileName: 'Cube.3mf'
  })
  printerEvents.emit('status', {
    printerId: 'printer-1',
    online: true,
    stage: 'printing',
    taskId: 'printer-task',
    gcodeFile: 'Metadata/plate_1.gcode'
  } as PrinterStatus)

  await waitForAssertion(() => {
    assert.equal(updates.length, 1)
  })

  assert.equal(updates[0]?.where.id, 'dispatch-1')
  assert.equal(updates[0]?.data.taskId, 'printer-task')
})

test('a consecutive tracked start replaces the stale active row instead of assigning it the new task', async () => {
  const updates: Array<{ where: { id: string }; data: Record<string, unknown> }> = []
  const closedRows: Array<{ where: Record<string, unknown>; data: Record<string, unknown> }> = []

  Object.defineProperty(rootPrisma.printJob, 'findUnique', {
    value: async ({ where }: { where: { id: string } }) => ({
      id: where.id,
      jobName: where.id === 'dispatch-old' ? 'Old calibration' : 'New calibration',
      taskId: null,
      printerFilePath: null
    }),
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'findMany', {
    value: async () => [],
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'update', {
    value: async (input: { where: { id: string }; data: Record<string, unknown> }) => {
      updates.push(input)
      return { id: input.where.id }
    },
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'updateMany', {
    value: async (input: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      closedRows.push(input)
      return { count: 1 }
    },
    configurable: true
  })

  startPrintJobRecorder()

  for (const [jobId, taskId] of [
    ['dispatch-old', 'task-old'],
    ['dispatch-new', 'task-new']
  ] as const) {
    registerPendingPrintJobSource('printer-1', {
      jobKind: 'file',
      jobId,
      fileId: `${jobId}-file`,
      fileName: `${jobId}.gcode.3mf`,
      fileSizeBytes: 123,
      sourceKind: '3mf',
      plate: 1,
      useAms: true,
      bedLevel: true,
      amsMapping: [0],
      calibrationOption: null
    })
    printerEvents.emit('print.job.starting', {
      printerId: 'printer-1',
      jobId,
      taskId: null,
      fileName: `${jobId}.gcode.3mf`
    })
    printerEvents.emit('status', {
      printerId: 'printer-1',
      online: true,
      stage: 'printing',
      taskId,
      gcodeFile: 'Metadata/plate_1.gcode'
    } as PrinterStatus)

    await waitForAssertion(() => {
      assert.ok(updates.some((update) => update.where.id === jobId && update.data.taskId === taskId))
    })
    await new Promise((resolve) => setImmediate(resolve))
  }

  await waitForAssertion(() => {
    assert.equal(closedRows.length, 1)
  })

  assert.equal(
    updates.some((update) => update.where.id === 'dispatch-old' && update.data.taskId === 'task-new'),
    false
  )
  assert.deepEqual(closedRows[0]?.where, { id: 'dispatch-old', finishedAt: null })
})

test('concurrent tracked start activation does not fall back to an external row', async () => {
  const creates: Array<Record<string, unknown>> = []
  const updates: Array<{ where: { id: string }; data: Record<string, unknown> }> = []
  let findUniqueCalls = 0
  let releaseFindUnique!: () => void
  const findUniqueGate = new Promise<void>((resolve) => {
    releaseFindUnique = resolve
  })

  registerPendingPrintJobSource('printer-1', {
    jobKind: 'file',
    jobId: 'dispatch-1',
    fileId: 'file-1',
    fileName: 'Cube.3mf',
    fileSizeBytes: 123,
    sourceKind: '3mf',
    plate: 1,
    useAms: true,
    bedLevel: true,
    amsMapping: [0],
    calibrationOption: null
  })

  Object.defineProperty(rootPrisma.printJob, 'findUnique', {
    value: async ({ where }: { where: { id: string } }) => {
      if (where.id !== 'dispatch-1') return null
      findUniqueCalls += 1
      await findUniqueGate
      return { id: 'dispatch-1', jobName: 'Queued print', taskId: null, printerFilePath: null }
    },
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'update', {
    value: async (input: { where: { id: string }; data: Record<string, unknown> }) => {
      updates.push(input)
      return { id: input.where.id }
    },
    configurable: true
  })
  Object.defineProperty(rootPrisma.printer, 'findUnique', {
    value: async () => ({ workspaceId: 'workspace-1' }),
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'create', {
    value: async ({ data }: { data: Record<string, unknown> }) => {
      creates.push(data)
      return {
        id: `external-${creates.length}`,
        jobName: String(data.jobName ?? '')
      }
    },
    configurable: true
  })
  mock.method(printerManager, 'getStatus', () => ({ taskId: 'printer-task', gcodeFile: 'Metadata/plate_1.gcode' }) as never)

  startPrintJobRecorder()
  printerEvents.emit('print.job.starting', {
    printerId: 'printer-1',
    jobId: 'dispatch-1',
    taskId: null,
    fileName: 'Cube.3mf'
  })

  printerEvents.emit('status', {
    printerId: 'printer-1',
    online: true,
    stage: 'printing',
    taskId: 'printer-task',
    gcodeFile: 'Metadata/plate_1.gcode'
  } as PrinterStatus)
  printerEvents.emit('job.started', { printer, jobName: 'Queued print' })

  await waitForAssertion(() => {
    assert.equal(findUniqueCalls, 1)
  })

  releaseFindUnique()

  await waitForAssertion(() => {
    assert.equal(updates.length, 1)
  })

  assert.equal(creates.length, 0)
  assert.equal(updates[0]?.where.id, 'dispatch-1')
  assert.equal(updates[0]?.data.taskId, 'printer-task')
})

test('job.started creates an external print record keyed by the printer task id', async () => {
  const creates: Array<Record<string, unknown>> = []

  Object.defineProperty(rootPrisma.printer, 'findUnique', {
    value: async () => ({ workspaceId: 'workspace-1' }),
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'findFirst', {
    value: async () => null,
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'create', {
    value: async ({ data }: { data: Record<string, unknown> }) => {
      creates.push(data)
      return {
        id: 'external-1',
        jobName: String(data.jobName ?? '')
      }
    },
    configurable: true
  })
  Object.defineProperty(rootPrisma.libraryFile, 'findMany', {
    value: async () => [],
    configurable: true
  })
  mock.method(printerManager, 'getStatus', () => ({ taskId: 'external-task', gcodeFile: '/cache/External Cube.gcode.3mf' }) as never)

  startPrintJobRecorder()
  printerEvents.emit('job.started', { printer, jobName: 'External cube' })
  await waitForAssertion(() => {
    assert.equal(creates.length, 1)
  })

  assert.equal(creates[0]?.taskId, 'external-task')
  assert.equal(creates[0]?.printerFilePath, '/cache/External Cube.gcode.3mf')
  assert.equal(creates[0]?.sourceType, 'external')
  assert.equal(creates[0]?.jobName, 'External cube')
  assert.equal(creates[0]?.plate, null)
})

for (const fileId of ['printed-snapshot', null]) {
  test(`a restart keeps the file recorded at start (${fileId ?? 'since reclaimed'}) over a same-named library file`, async () => {
    const updates: Array<Record<string, unknown>> = []

    Object.defineProperty(rootPrisma.printer, 'findUnique', {
      value: async () => ({ workspaceId: 'workspace-1' }),
      configurable: true
    })
    Object.defineProperty(rootPrisma.printJob, 'findFirst', {
      value: async () => ({
        id: 'tracked-1',
        jobName: 'Slim Stand',
        printerFilePath: null,
        plate: 1,
        sourceType: 'library',
        fileId,
        thumbnailPath: 'thumb.png'
      }),
      configurable: true
    })
    Object.defineProperty(rootPrisma.printJob, 'findMany', { value: async () => [], configurable: true })
    Object.defineProperty(rootPrisma.printJob, 'update', {
      value: async ({ data }: { data: Record<string, unknown> }) => {
        updates.push(data)
        return { id: 'tracked-1' }
      },
      configurable: true
    })
    // The same project's earlier slice, still in the library under the same name.
    Object.defineProperty(rootPrisma.libraryFile, 'findMany', {
      value: async () => [{
        id: 'older-slice',
        name: 'Slim Stand.gcode.3mf',
        storedPath: 'older-slice.gcode.3mf',
        sizeBytes: 1,
        kind: 'gcode',
        ownerBridgeId: null
      }],
      configurable: true
    })
    Object.defineProperty(rootPrisma.libraryFile, 'updateMany', { value: async () => ({ count: 1 }), configurable: true })

    // A fresh recorder has no memory of the running print, as after a server restart.
    startPrintJobRecorder()
    printerEvents.emit('status', {
      printerId: 'printer-1',
      taskId: 'running-task',
      online: true,
      stage: 'printing',
      jobName: 'Slim Stand',
      gcodeFile: '/cache/Slim Stand.gcode.3mf'
    } as never)
    await waitForAssertion(() => assert.equal(updates.length, 1))
    await waitForPrintJobRecorderIdle()

    assert.equal(updates[0]?.printerFilePath, '/cache/Slim Stand.gcode.3mf')
    assert.equal('fileId' in updates[0]!, false)
    assert.equal('sourceType' in updates[0]!, false)
  })
}

test('job.started infers the external print plate from observed job data when the printer does not send Metadata plate hints', async () => {
  const creates: Array<Record<string, unknown>> = []

  Object.defineProperty(rootPrisma.printer, 'findUnique', {
    value: async () => ({ workspaceId: 'workspace-1' }),
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'findFirst', {
    value: async () => null,
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'create', {
    value: async ({ data }: { data: Record<string, unknown> }) => {
      creates.push(data)
      return {
        id: 'external-plate-1',
        jobName: String(data.jobName ?? '')
      }
    },
    configurable: true
  })
  Object.defineProperty(rootPrisma.libraryFile, 'findMany', {
    value: async () => [],
    configurable: true
  })
  mock.method(printerManager, 'getStatus', () => ({
    taskId: 'external-task',
    gcodeFile: '/CSM - Bambu - 2 - Mast_ Feeders_ Counter holder_ Mount feet.gcode.3mf'
  }) as never)

  startPrintJobRecorder()
  printerEvents.emit('job.started', { printer, jobName: 'CSM - Bambu - 2 - Mast, Feeders, Counter holder, Mount feet' })
  await waitForAssertion(() => {
    assert.equal(creates.length, 1)
  })

  assert.equal(creates[0]?.plate, 2)
})

test('buildResolvedExternalPrintJobName replaces fallback plate labels with a resolved plate name', () => {
  assert.equal(
    buildResolvedExternalPrintJobName('Best Shot Golf - plate_4', '/Best Shot Golf - plate_4.gcode.3mf', 'Front Nine'),
    'Best Shot Golf - Front Nine'
  )
  assert.equal(
    buildResolvedExternalPrintJobName('plate_4', '/Best Shot Golf - plate_4.gcode.3mf', 'Front Nine'),
    'Best Shot Golf - Front Nine'
  )
  // The English numbered label an older build or an English slice wrote is generic too.
  assert.equal(
    buildResolvedExternalPrintJobName('Best Shot Golf - Plate 4', null, 'Front Nine'),
    'Best Shot Golf - Front Nine'
  )
  // A plate the user named is kept.
  assert.equal(
    buildResolvedExternalPrintJobName('Best Shot Golf - Back Nine', null, 'Front Nine'),
    'Best Shot Golf - Back Nine'
  )
})

test('resolvePrintJobIdByTaskId prefers the library-backed unfinished row when duplicate task ids exist', async () => {
  const duplicatePrinter = {
    ...printer,
    id: 'printer-duplicate-existing',
    serial: 'SERIAL-DUPLICATE-EXISTING'
  }

  Object.defineProperty(rootPrisma.printJob, 'findMany', {
    value: async () => ([
      {
        id: 'library-1',
        printerId: duplicatePrinter.id,
        taskId: 'external-task-preferred',
        jobName: 'Queued print',
        printerFilePath: '/cache/Current Print.gcode.3mf',
        sourceType: 'library',
        fileId: 'file-1',
        thumbnailPath: 'thumb.jpg',
        startedAt: new Date('2026-05-13T19:03:36.329Z')
      },
      {
        id: 'external-1',
        printerId: duplicatePrinter.id,
        taskId: 'external-task-preferred',
        jobName: 'plate_4',
        printerFilePath: null,
        sourceType: 'external',
        fileId: null,
        thumbnailPath: null,
        startedAt: new Date('2026-05-13T19:04:20.829Z')
      }
    ]),
    configurable: true
  })
  const resolved = await resolvePrintJobIdByTaskId(duplicatePrinter.id, 'external-task-preferred')

  assert.equal(resolved, 'library-1')
})

test('overlapping status starts only create one external print record for the same task', async () => {
  const overlapPrinterId = 'printer-overlap-external'
  const overlapTaskId = 'external-task-overlap'
  const creates: Array<Record<string, unknown>> = []
  let releaseFindMany!: () => void
  let resolveFindMany!: () => void
  let resolveCreate!: () => void
  const findManyGate = new Promise<void>((resolve) => {
    releaseFindMany = resolve
  })
  const findManySeen = new Promise<void>((resolve) => {
    resolveFindMany = resolve
  })
  const createSeen = new Promise<void>((resolve) => {
    resolveCreate = resolve
  })

  Object.defineProperty(rootPrisma.printJob, 'findFirst', { value: async () => null, configurable: true })
  Object.defineProperty(rootPrisma.printer, 'findUnique', {
    value: async () => ({ workspaceId: 'workspace-1' }),
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'findMany', {
    value: async () => {
      resolveFindMany()
      await findManyGate
      return []
    },
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'create', {
    value: async ({ data }: { data: Record<string, unknown> }) => {
      creates.push(data)
      resolveCreate()
      return {
        id: `external-${creates.length}`,
        jobName: String(data.jobName ?? '')
      }
    },
    configurable: true
  })
  Object.defineProperty(rootPrisma.libraryFile, 'findMany', {
    value: async () => [],
    configurable: true
  })

  startPrintJobRecorder()
  const status = {
    printerId: overlapPrinterId,
    online: true,
    stage: 'printing',
    taskId: overlapTaskId,
    gcodeFile: '/cache/External Cube.gcode.3mf'
  } as PrinterStatus

  printerEvents.emit('status', status)
  printerEvents.emit('status', status)
  printerEvents.emit('status', status)

  await findManySeen

  releaseFindMany()
  await createSeen

  assert.equal(creates.length, 1)
  assert.equal(creates[0]?.taskId, overlapTaskId)
  assert.equal(creates[0]?.sourceType, 'external')
})

test('status reconciliation prefers the library-backed unfinished row and closes duplicate externals for the task', async () => {
  const updates: Array<{ where: { id: string }; data: Record<string, unknown> }> = []
  const updateManyCalls: Array<{ where: Record<string, unknown>; data: Record<string, unknown> }> = []
  const unfinishedJobIds = new Set(['library-1', 'external-1'])

  Object.defineProperty(rootPrisma.printer, 'findUnique', {
    value: async () => ({ workspaceId: 'workspace-1' }),
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'findMany', {
    value: async () => ([
      {
        id: 'library-1',
        printerId: 'printer-1',
        taskId: 'task-idle',
        jobName: 'Best Shot Golf - plate_4',
        printerFilePath: '/cache/Current Print.gcode.3mf',
        sourceType: 'library',
        fileId: 'file-1',
        thumbnailPath: 'thumb.jpg',
        startedAt: new Date('2026-05-13T19:03:36.329Z')
      },
      {
        id: 'external-1',
        printerId: 'printer-1',
        taskId: 'task-idle',
        jobName: 'plate_4',
        printerFilePath: null,
        sourceType: 'external',
        fileId: null,
        thumbnailPath: null,
        startedAt: new Date('2026-05-13T19:04:20.829Z')
      }
    ].filter((row) => unfinishedJobIds.has(row.id))),
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'findUnique', {
    value: async ({ where }: { where: { id: string } }) => {
      if (where.id !== 'library-1') return null
      return {
        startedAt: new Date('2026-05-13T19:03:36.329Z'),
        finishedAt: null,
        printerId: 'printer-1',
        jobName: 'Best Shot Golf - plate_4',
        taskId: 'task-idle',
        workspaceId: 'workspace-1',
        sourceType: 'library',
        fileId: 'file-1',
        plate: 1
      }
    },
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'update', {
    value: async (input: { where: { id: string }; data: Record<string, unknown> }) => {
      updates.push(input)
      unfinishedJobIds.delete(input.where.id)
      return { id: input.where.id }
    },
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'updateMany', {
    value: async (input: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      updateManyCalls.push(input)
      const ids = ((input.where.id as { in?: string[] } | undefined)?.in) ?? []
      for (const id of ids) unfinishedJobIds.delete(id)
      return { count: 1 }
    },
    configurable: true
  })
  mock.method(printerManager, 'getPrinter', () => null)

  startPrintJobRecorder()
  printerEvents.emit('status', {
    printerId: 'printer-1',
    taskId: 'task-idle',
    online: true,
    stage: 'idle',
    progressPercent: 42
  } as never)

  await waitForAssertion(() => {
    assert.equal(updateManyCalls.length, 1)
  })

  assert.equal(updates.length, 1)
  assert.equal(updates[0]?.where.id, 'library-1')
  assert.equal(updates[0]?.data.result, 'unknown')
  assert.deepEqual(updateManyCalls[0]?.where, { id: { in: ['external-1'] }, startedAt: { lte: updates[0]?.data.finishedAt } })
  assert.equal(updateManyCalls[0]?.data.result, 'unknown')
})

test('upsertTrackedPrintJobRecord creates a persistent unfinished row for a dispatch-started print', async () => {
  const creates: Array<Record<string, unknown>> = []

  Object.defineProperty(rootPrisma.printer, 'findUnique', {
    value: async () => ({ workspaceId: 'workspace-1' }),
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'findUnique', {
    value: async () => null,
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'create', {
    value: async ({ data }: { data: Record<string, unknown> }) => {
      creates.push(data)
      return {
        id: String(data.id ?? 'job-1'),
        jobName: String(data.jobName ?? '')
      }
    },
    configurable: true
  })

  await upsertTrackedPrintJobRecord({
    jobId: 'dispatch-1',
    printerId: 'printer-1',
    jobName: 'Queued print',
    metadata: {
      jobKind: 'file',
      jobId: 'dispatch-1',
      fileId: 'file-1',
      fileName: 'Queued print.3mf',
      fileSizeBytes: 1024,
      sourceKind: '3mf',
      plate: 1,
      useAms: true,
      bedLevel: true,
      amsMapping: [0],
      calibrationOption: null
    }
  })

  assert.equal(creates.length, 1)
  assert.equal(creates[0]?.id, 'dispatch-1')
  assert.equal(creates[0]?.jobName, 'Queued print')
  assert.equal(creates[0]?.result, 'unknown')
  assert.equal(creates[0]?.fileId, 'file-1')
})

test('reusing a history row clears setup from its previous print', async () => {
  const updates: Array<Record<string, unknown>> = []
  Object.defineProperty(rootPrisma.printer, 'findUnique', {
    value: async () => ({ workspaceId: 'workspace-1', model: 'P1S' }),
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'findUnique', {
    value: async () => ({ id: 'reused-job' }),
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'update', {
    value: async ({ data }: { data: Record<string, unknown> }) => {
      updates.push(data)
      return { id: 'reused-job' }
    },
    configurable: true
  })

  await upsertTrackedPrintJobRecord({
    jobId: 'reused-job',
    printerId: 'printer-1',
    jobName: 'External replacement',
    metadata: {
      jobKind: 'external',
      jobId: 'reused-job',
      fileId: null,
      fileName: null,
      fileSizeBytes: null,
      sourceKind: null,
      plate: null,
      useAms: false,
      bedLevel: false,
      amsMapping: null,
      calibrationOption: null
    }
  })

  assert.equal(updates.length, 2)
  assert.deepEqual(updates[1], {
    slicedPlateType: null,
    materialTypesJson: null,
    printSetupJson: null
  })
})

test('cancelTrackedPrintJobRecord clears matching pending dispatch metadata and closes the unfinished row', async () => {
  const updates: Array<{ where: { id: string }; data: Record<string, unknown> }> = []
  let findUniqueCalls = 0

  registerPendingPrintJobSource('printer-1', {
    jobKind: 'file',
    jobId: 'dispatch-1',
    fileId: 'file-1',
    fileName: 'Queued print.3mf',
    fileSizeBytes: 1024,
    sourceKind: '3mf',
    plate: 1,
    useAms: true,
    bedLevel: true,
    amsMapping: [0],
    calibrationOption: null
  })

  Object.defineProperty(rootPrisma.printJob, 'findUnique', {
    value: async () => {
      findUniqueCalls += 1
      if (findUniqueCalls === 1) return { id: 'dispatch-1' }
      return { startedAt: new Date('2026-05-03T10:00:00.000Z'), finishedAt: null }
    },
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'update', {
    value: async (input: { where: { id: string }; data: Record<string, unknown> }) => {
      updates.push(input)
      return { id: input.where.id }
    },
    configurable: true
  })

  await cancelTrackedPrintJobRecord({
    printerId: 'printer-1',
    jobId: 'dispatch-1'
  })

  assert.equal(peekPendingPrintJobSource('printer-1'), null)
  assert.equal(updates.length, 1)
  assert.equal(updates[0]?.where.id, 'dispatch-1')
  assert.equal(updates[0]?.data.result, 'cancelled')
  assert.ok(updates[0]?.data.finishedAt instanceof Date)
})

test('cancelTrackedPrintJobRecord creates and closes a cancelled history row when the dispatch never persisted an unfinished row', async () => {
  const creates: Array<Record<string, unknown>> = []
  const updates: Array<{ where: { id: string }; data: Record<string, unknown> }> = []
  let findUniqueCalls = 0

  Object.defineProperty(rootPrisma.printer, 'findUnique', {
    value: async () => ({ workspaceId: 'workspace-1' }),
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'findUnique', {
    value: async () => {
      findUniqueCalls += 1
      if (findUniqueCalls === 1) return null
      return { startedAt: new Date('2026-05-03T10:00:00.000Z'), finishedAt: null, printerId: 'printer-1', jobName: 'Queued print' }
    },
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'create', {
    value: async ({ data }: { data: Record<string, unknown> }) => {
      creates.push(data)
      return { id: String(data.id ?? 'dispatch-1'), jobName: String(data.jobName ?? '') }
    },
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'update', {
    value: async (input: { where: { id: string }; data: Record<string, unknown> }) => {
      updates.push(input)
      return { id: input.where.id }
    },
    configurable: true
  })

  await cancelTrackedPrintJobRecord({
    printerId: 'printer-1',
    jobId: 'dispatch-1',
    jobName: 'Queued print',
    startedAt: new Date('2026-05-03T10:00:00.000Z'),
    metadata: {
      jobKind: 'file',
      jobId: 'dispatch-1',
      fileId: 'file-1',
      fileName: 'Queued print.3mf',
      fileSizeBytes: 1024,
      sourceKind: '3mf',
      plate: 1,
      useAms: true,
      bedLevel: true,
      amsMapping: [0],
      calibrationOption: null
    }
  })

  assert.equal(creates.length, 1)
  assert.equal(creates[0]?.id, 'dispatch-1')
  assert.equal(creates[0]?.result, 'unknown')
  assert.equal(updates.length, 1)
  assert.equal(updates[0]?.where.id, 'dispatch-1')
  assert.equal(updates[0]?.data.result, 'cancelled')
})


test('recording after source deletion keeps the dispatch tag snapshot and cancellation cannot rewrite it', async () => {
  const snapshot = { tags: [{ id: 't', entityKind: 'spool' as const, name: 'Dry at dispatch', group: '', color: '#123456' }], spoolIds: ['rfid-spool'] }
  const creates: Array<Record<string, unknown>> = []
  Object.defineProperty(rootPrisma.printer, 'findUnique', { value: async () => ({ workspaceId: 'workspace-1' }), configurable: true })
  Object.defineProperty(rootPrisma.workspaceTag, 'findMany', { value: async () => { throw new Error('must not recapture live tags') }, configurable: true })
  Object.defineProperty(rootPrisma.libraryFile, 'findUnique', { value: async () => null, configurable: true })
  Object.defineProperty(rootPrisma.libraryFile, 'updateMany', { value: async () => ({ count: 1 }), configurable: true })
  Object.defineProperty(rootPrisma.printJob, 'create', {
    value: async ({ data }: { data: Record<string, unknown> }) => {
      creates.push(data)
      if (data.sourceLibraryFileId) throw Object.assign(new Error('source deleted'), { code: 'P2003' })
      return { id: 'job-frozen', jobName: 'Cube' }
    }, configurable: true
  })
  await createPrintJobStartRecord({
    jobId: 'job-frozen', printerId: 'printer-1', jobName: 'Cube',
    metadata: {
      jobKind: 'file', jobId: 'job-frozen', fileId: 'retained-bytes', sourceLibraryFileId: 'deleted-source',
      fileName: 'Cube.gcode', fileSizeBytes: 123, sourceKind: 'gcode', plate: 1, useAms: true,
      bedLevel: false, amsMapping: [0], calibrationOption: null, tagSnapshot: snapshot
    }
  })
  assert.equal(creates.length, 2)
  assert.equal(creates[1]?.sourceLibraryFileId, null)
  assert.equal(creates[1]?.fileId, 'retained-bytes')
  assert.deepEqual(JSON.parse(String(creates[1]?.tagSnapshotJson)), snapshot)

  // Finish paths only update outcome fields; no consumption event is needed for spool tags.
  let finishedWrites = 0
  Object.defineProperty(rootPrisma.printJob, 'findUnique', { value: async () => ({
    id: 'job-frozen', printerId: 'printer-1', workspaceId: 'workspace-1', jobName: 'Cube',
    sourceType: 'external', fileId: null, taskId: null, startedAt: new Date(), printerStatsRecordedAt: new Date()
  }), configurable: true })
  Object.defineProperty(rootPrisma.printJob, 'update', {
    value: async ({ data }: { data: Record<string, unknown> }) => {
      assert.equal('tagSnapshotJson' in data, false)
      assert.equal(data.result, 'cancelled')
      finishedWrites += 1
      return { id: 'job-frozen' }
    }, configurable: true
  })
  await finishTrackedPrintJobRecord({ jobId: 'job-frozen', result: 'cancelled' })
  assert.equal(finishedWrites, 1)
})

// A start command the printer never acted on (Bambu P1 firmware has been seen to accept the
// upload and the command and stay idle). After the start grace, the reserved row is closed as
// `unknown` and the start announced, never reconciled from the printer's stage: that reconcile
// reads the PREVIOUS print's stage, so a printer still showing `finished` would record a print
// that never ran as a success. Not `failed` either: that counts it in failed/wasted print stats.
async function emitUnclaimedStartAfterGrace(stage: PrinterStatus['stage'], online = true, jobKind: 'file' | 'calibration' = 'file', pickedUpMeanwhile = false) {
  const writes: Array<{ jobId: string; result: string }> = []
  const unconfirmed: Array<{ printerId: string; jobId: string }> = []
  const onUnconfirmed = (event: { printerId: string; jobId: string }) => unconfirmed.push(event)

  registerPendingPrintJobSource('printer-1', {
    jobKind,
    jobId: 'dispatch-1',
    fileId: null,
    fileName: 'Cube.gcode.3mf',
    fileSizeBytes: 123,
    sourceKind: '3mf',
    plate: 1,
    useAms: true,
    bedLevel: true,
    amsMapping: [0],
    calibrationOption: null
  })
  Object.defineProperty(rootPrisma.printJob, 'findUnique', {
    value: async () => ({
      id: 'dispatch-1',
      startedAt: new Date('2026-11-13T19:00:28.000Z'),
      finishedAt: null,
      printerId: 'printer-1',
      jobName: 'Cube',
      taskId: null,
      workspaceId: 'workspace-1',
      sourceType: 'library',
      fileId: null,
      plate: 1,
      sliceSettingsJson: null,
      printer: { model: 'P1S' }
    }),
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'update', {
    value: async (input: { where: { id: string }; data: Record<string, unknown> }) => {
      writes.push({ jobId: input.where.id, result: String(input.data.result ?? '') })
      return { id: input.where.id }
    },
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'findMany', { value: async () => [], configurable: true })
  // The close is guarded on the row still being open with no task id; `pickedUpMeanwhile`
  // stands for a late pickup that reopened it under a task first.
  Object.defineProperty(rootPrisma.printJob, 'updateMany', {
    value: async (input: { where: { id: string; taskId?: null }; data: Record<string, unknown> }) => {
      if (pickedUpMeanwhile) return { count: 0 }
      assert.equal(input.where.taskId, null)
      writes.push({ jobId: input.where.id, result: String(input.data.result ?? '') })
      return { count: 1 }
    },
    configurable: true
  })
  Object.defineProperty(rootPrisma.printerStats, 'upsert', { value: async () => ({}), configurable: true })

  startPrintJobRecorder()
  printerEvents.on('print-job.start-unconfirmed', onUnconfirmed)
  try {
    const startedAt = Date.now()
    printerEvents.emit('print.job.starting', {
      printerId: 'printer-1',
      jobId: 'dispatch-1',
      taskId: null,
      fileName: 'Cube.gcode.3mf'
    })
    mock.method(Date, 'now', () => startedAt + 61_000)
    printerEvents.emit('status', { printerId: 'printer-1', online, stage, taskId: null, gcodeFile: null } as unknown as PrinterStatus)
    // Let the async status handler run to completion.
    for (let turn = 0; turn < 20; turn += 1) await new Promise((resolve) => setImmediate(resolve))
  } finally {
    printerEvents.off('print-job.start-unconfirmed', onUnconfirmed)
  }
  return { writes, unconfirmed }
}

test('a start the printer never acted on is closed and announced once the grace runs out', async () => {
  const { writes, unconfirmed } = await emitUnclaimedStartAfterGrace('idle')

  assert.deepEqual(writes, [{ jobId: 'dispatch-1', result: 'unknown' }])
  assert.deepEqual(unconfirmed, [{ printerId: 'printer-1', jobId: 'dispatch-1' }])
  assert.equal(peekPendingPrintJobSource('printer-1'), null)
})

test('an unclaimed start on a printer still showing its previous finish is not recorded as a success', async () => {
  const { writes, unconfirmed } = await emitUnclaimedStartAfterGrace('finished')

  assert.deepEqual(writes, [{ jobId: 'dispatch-1', result: 'unknown' }])
  assert.equal(unconfirmed.length, 1)
})

test('an offline printer is not evidence that a start failed', async () => {
  const { writes, unconfirmed } = await emitUnclaimedStartAfterGrace('idle', false)

  assert.deepEqual(writes, [])
  assert.deepEqual(unconfirmed, [])
})

test('a start the printer picked up while it was being closed is neither closed nor announced as not started', async () => {
  const { writes, unconfirmed } = await emitUnclaimedStartAfterGrace('idle', true, 'file', true)

  assert.deepEqual(writes, [])
  assert.deepEqual(unconfirmed, [])
})

test('an unclaimed calibration start is not declared failed by this rule', async () => {
  const { unconfirmed } = await emitUnclaimedStartAfterGrace('idle', true, 'calibration')

  assert.deepEqual(unconfirmed, [])
})


test('terminal status then job.finished awaiting activation cannot finish or clear a newer active task', async () => {
  const stub = usePrismaStubsForRace
  let releaseA!: () => void
  let reachedA!: () => void
  const gate = new Promise<void>((resolve) => { releaseA = resolve })
  const seen = new Promise<void>((resolve) => { reachedA = resolve })
  const observedStart = '2026-10-25T16:00:00.000Z'
  const observedEnd = '2026-10-25T16:01:00.000Z'
  let live = { printerId: printer.id, online: true, stage: 'printing', taskId: 'task-a', observedAt: observedStart } as PrinterStatus
  const finished: Array<{ id: string; result: unknown; finishedAt: unknown }> = []
  const b = {
    id: 'job-b', jobName: 'B', taskId: 'task-b', printerId: printer.id, sourceType: 'external',
    printerFilePath: null, plate: null, fileId: null, thumbnailPath: null, startedAt: new Date('2026-10-25T16:02:00.000Z')
  }
  let markBDurable!: () => void
  const bDurable = new Promise<void>((resolve) => { markBDurable = resolve })
  stub(rootPrisma.printer, 'findUnique', async () => ({ workspaceId: 'workspace-1' }))
  stub(rootPrisma.libraryFile, 'findMany', async () => [])
  stub(rootPrisma.printJob, 'findMany', async ({ where }: { where: { taskId?: string; startedAt?: { lte: Date } } }) => {
    if (where.taskId) return []
    await bDurable
    return !where.startedAt || b.startedAt <= where.startedAt.lte ? [b] : []
  })
  stub(rootPrisma.printJob, 'findFirst', async (args: { where: { taskId: string } }) => {
    if (args.where.taskId === 'task-a') { reachedA(); await gate; return null }
    markBDurable()
    return b
  })
  stub(rootPrisma.printJob, 'create', async () => ({ id: 'job-a', jobName: 'A' }))
  stub(rootPrisma.printJob, 'findUnique', async () => ({
    id: 'job-a', startedAt: new Date(observedStart), workspaceId: 'workspace-1', sourceType: 'external', fileId: null,
    printerStatsRecordedAt: new Date(), printer: { model: 'P1S' }
  }))
  stub(rootPrisma.printJob, 'update', async (args: { where: { id: string }; data: Record<string, unknown> }) => {
    if (args.data.finishedAt) finished.push({ id: args.where.id, result: args.data.result, finishedAt: args.data.finishedAt })
    return { id: args.where.id }
  })
  mock.method(printerManager, 'getStatus', () => live)
  mock.method(printerManager, 'getPrinter', () => undefined)
  startPrintJobRecorder()
  printerEvents.emit('status', live)
  await seen
  live = { ...live, stage: 'finished', observedAt: observedEnd }
  printerEvents.emit('status', live)
  printerEvents.emit('job.finished', { printer, jobName: 'A', result: 'success' })
  live = { ...live, stage: 'printing', taskId: 'task-b', observedAt: '2026-10-25T16:02:00.000Z' }
  printerEvents.emit('status', live)
  try {
    await waitForAssertion(async () => { assert.equal(await resolveRelevantPrintJobId(printer.id), 'job-b') })
  } finally { releaseA() }
  await waitForPrintJobRecorderIdle()
  assert.equal(finished.length, 1)
  assert.equal(finished[0]?.id, 'job-a')
  assert.equal((finished[0]?.finishedAt as Date).toISOString(), observedEnd)
  assert.equal(await resolveRelevantPrintJobId(printer.id), 'job-b')
})

for (const reportedTask of [null, 'missing-task', 'task-a']) {
  test(`terminal recovery with ${reportedTask ?? 'no task'} excludes a job becoming durable during reconciliation`, async () => {
    const stub = usePrismaStubsForRace
    const observedEnd = new Date('2026-10-25T16:01:00.000Z')
    const a = {
      id: 'job-a', printerId: printer.id, taskId: 'task-a', jobName: 'A', printerFilePath: null,
      sourceType: 'external', fileId: null, thumbnailPath: null, startedAt: new Date('2026-10-25T16:00:00.000Z')
    }
    const b = { ...a, id: 'job-b', taskId: 'task-b', jobName: 'B', startedAt: new Date('2026-10-25T16:02:00.000Z') }
    const stale = { ...a, id: 'stale', taskId: null }
    const rows = [a, stale]
    const writes: Array<{ id: string; data: Record<string, unknown> }> = []
    let releaseRead!: () => void
    let reachedRead!: () => void
    const gate = new Promise<void>((resolve) => { releaseRead = resolve })
    const seen = new Promise<void>((resolve) => { reachedRead = resolve })
    let firstRead = true
    stub(rootPrisma.printer, 'findUnique', async () => ({ workspaceId: 'workspace-1' }))
    stub(rootPrisma.printJob, 'findMany', async ({ where }: { where: { taskId?: string; startedAt?: { lte: Date } } }) => {
      if (firstRead) {
        firstRead = false
        reachedRead()
        await gate
      }
      return rows.filter((row) => !writes.some((write) => write.id === row.id)
        && (!where.taskId || row.taskId === where.taskId)
        && (!where.startedAt || row.startedAt <= where.startedAt.lte))
    })
    stub(rootPrisma.printJob, 'findUnique', async ({ where }: { where: { id: string } }) => ({
      ...rows.find((row) => row.id === where.id), workspaceId: 'workspace-1', printerStatsRecordedAt: new Date(),
      finishedAt: null, printer: { model: 'P1S' }
    }))
    stub(rootPrisma.printJob, 'update', async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
      writes.push({ id: where.id, data })
      return { id: where.id }
    })
    stub(rootPrisma.printJob, 'updateMany', async ({ where, data }: { where: { id: { in: string[] }; startedAt?: { lte: Date } }; data: Record<string, unknown> }) => {
      assert.equal(where.startedAt?.lte.toISOString(), observedEnd.toISOString(), 'cleanup retains the original observation boundary')
      for (const row of rows) {
        if (where.id.in.includes(row.id) && (!where.startedAt || row.startedAt <= where.startedAt.lte)) writes.push({ id: row.id, data })
      }
      return { count: where.id.in.length }
    })
    mock.method(printerManager, 'getPrinter', () => undefined)
    startPrintJobRecorder()
    printerEvents.emit('status', {
      printerId: printer.id, online: true, taskId: reportedTask, stage: 'finished', observedAt: observedEnd.toISOString()
    } as PrinterStatus)
    await seen
    rows.push(b)
    releaseRead()
    await waitForPrintJobRecorderIdle()
    assert.deepEqual(writes.map((write) => write.id), ['job-a', 'stale'])
    assert.ok(writes.every((write) => (write.data.finishedAt as Date).toISOString() === observedEnd.toISOString()))
  })
}


// --- A start the printer never confirmed, after a restart or a late pickup --------------------

/**
 * Stub one open row that was reserved for a PrintStream start and never seen running, then emit
 * a terminal status from a restored printer. `ownerOfTask` is whichever row already recorded the
 * reported task, if any. Returns the result the open row was closed with.
 */
async function reconcileNeverRanRow(input: { gcodeFile: string | null; ownerOfTask: string | null; taskId?: string | null }): Promise<Record<string, unknown> | undefined> {
  const updates: Array<{ where: { id: string }; data: Record<string, unknown> }> = []
  const row = {
    id: 'dispatch-1',
    printerId: 'printer-1',
    taskId: null,
    jobName: 'Cube',
    printerFilePath: '/Cube.gcode.3mf',
    sourceType: 'library',
    fileId: null,
    thumbnailPath: null,
    startedAt: new Date('2026-12-05T10:00:00.000Z')
  }
  Object.defineProperty(rootPrisma.printJob, 'findMany', {
    value: async ({ where }: { where: { taskId?: string } }) => (where.taskId ? [] : [row]),
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'findFirst', {
    value: async () => (input.ownerOfTask ? { id: input.ownerOfTask } : null),
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'findUnique', {
    value: async () => ({ startedAt: row.startedAt, finishedAt: null, printerId: 'printer-1', jobName: 'Cube', taskId: null, workspaceId: 'workspace-1', sourceType: 'library', fileId: null, plate: null }),
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'update', {
    value: async (update: { where: { id: string }; data: Record<string, unknown> }) => {
      updates.push(update)
      return { id: update.where.id }
    },
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'updateMany', { value: async () => ({ count: 0 }), configurable: true })
  Object.defineProperty(rootPrisma.printerStats, 'upsert', { value: async () => ({}), configurable: true })

  startPrintJobRecorder()
  printerEvents.emit('status', {
    printerId: 'printer-1',
    taskId: input.taskId === undefined ? 'task-9' : input.taskId,
    online: true,
    stage: 'finished',
    progressPercent: 100,
    gcodeFile: input.gcodeFile
  } as never)
  await waitForAssertion(() => assert.equal(updates.length, 1))
  return updates[0]?.data
}

test('a restored printer still showing an earlier print of the same file does not finish a start that never ran', async () => {
  assert.equal((await reconcileNeverRanRow({ gcodeFile: '/Cube.gcode.3mf', ownerOfTask: 'earlier-print' }))?.result, 'unknown')
})

test('a restored printer reporting another archive does not finish a start that never ran', async () => {
  assert.equal((await reconcileNeverRanRow({ gcodeFile: '/Other.gcode.3mf', ownerOfTask: null }))?.result, 'unknown')
})

test('a start that ran entirely while the server was away still records its result, under its task', async () => {
  const written = await reconcileNeverRanRow({ gcodeFile: '/Cube.gcode.3mf', ownerOfTask: null })
  assert.equal(written?.result, 'success')
  // Stored so that a later start of the same file cannot be given this result again.
  assert.equal(written?.taskId, 'task-9')
})

// A re-dispatch reuses the remote file name, so the archive alone cannot tell this start from
// an earlier print of the same file that the printer still shows.
test('a restored printer naming the same archive but no task does not finish a start that never ran', async () => {
  assert.equal((await reconcileNeverRanRow({ gcodeFile: '/Cube.gcode.3mf', ownerOfTask: null, taskId: null }))?.result, 'unknown')
})

/**
 * Stub the newest row on the printer (`latest`) and report a printer that has just started
 * printing `gcodeFile` under a task id the recorder has never seen. Returns what the recorder
 * wrote and announced.
 */
async function observeLatePickup(input: {
  latest: Record<string, unknown> | null
  gcodeFile: string
}): Promise<{ creates: Array<Record<string, unknown>>; reopens: Array<{ where: Record<string, unknown>; data: Record<string, unknown> }>; started: string[] }> {
  const creates: Array<Record<string, unknown>> = []
  const reopens: Array<{ where: Record<string, unknown>; data: Record<string, unknown> }> = []
  const started: string[] = []
  const onStarted = (event: { jobId: string }) => started.push(event.jobId)

  Object.defineProperty(rootPrisma.printer, 'findUnique', { value: async () => ({ workspaceId: 'workspace-1' }), configurable: true })
  Object.defineProperty(rootPrisma.printJob, 'findFirst', {
    // The lookup by task id finds nothing; the newest-row lookup has no task filter.
    value: async ({ where }: { where: { taskId?: string } }) => (where.taskId ? null : input.latest),
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'findMany', { value: async () => [], configurable: true })
  Object.defineProperty(rootPrisma.printJob, 'updateMany', {
    value: async (update: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      reopens.push(update)
      return { count: 1 }
    },
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'create', {
    value: async ({ data }: { data: Record<string, unknown> }) => {
      creates.push(data)
      return { id: 'external-1', jobName: String(data.jobName ?? '') }
    },
    configurable: true
  })
  Object.defineProperty(rootPrisma.libraryFile, 'findMany', { value: async () => [], configurable: true })
  mock.method(printerManager, 'getPrinter', () => printer)
  mock.method(printerManager, 'getStatus', () => ({ taskId: 'task-late', gcodeFile: input.gcodeFile }) as never)

  startPrintJobRecorder()
  printerEvents.on('print-job.started', onStarted)
  try {
    printerEvents.emit('status', {
      printerId: 'printer-1',
      taskId: 'task-late',
      online: true,
      stage: 'printing',
      gcodeFile: input.gcodeFile,
      observedAt: '2026-12-05T10:04:00.000Z'
    } as never)
    await waitForAssertion(() => assert.equal(started.length, 1))
  } finally {
    printerEvents.off('print-job.started', onStarted)
  }
  return { creates, reopens, started }
}

const unconfirmedStart = {
  id: 'dispatch-1',
  taskId: null,
  sourceType: 'library',
  printerFilePath: '/Cube.gcode.3mf',
  startedAt: new Date('2026-12-05T10:00:00.000Z'),
  finishedAt: new Date('2026-12-05T10:01:00.000Z'),
  result: 'unknown',
  jobName: 'Cube',
  fileId: null,
  plate: 1
}

test('a printer that picks up an unconfirmed start late is recorded on that start, not as a new print', async () => {
  const { creates, reopens, started } = await observeLatePickup({ latest: unconfirmedStart, gcodeFile: '/Cube.gcode.3mf' })

  assert.equal(creates.length, 0)
  assert.equal(reopens[0]?.where.id, 'dispatch-1')
  // Guarded, so a row another path already claimed is not reopened or announced twice.
  assert.equal((reopens[0]?.where as { taskId?: unknown }).taskId, null)
  assert.equal(reopens[0]?.data.taskId, 'task-late')
  assert.equal(reopens[0]?.data.finishedAt, null)
  assert.deepEqual(started, ['dispatch-1'])
})

test('a start reserved before a restart and picked up after it is recorded on that start', async () => {
  const { creates, started } = await observeLatePickup({ latest: { ...unconfirmedStart, finishedAt: null }, gcodeFile: '/Cube.gcode.3mf' })

  assert.equal(creates.length, 0)
  assert.deepEqual(started, ['dispatch-1'])
})

// The one live case that looked like a late start was another app's upload of the same model,
// started 11 seconds after PrintStream's attempt was given up on.
test('a different archive started after an unconfirmed start is recorded as its own print', async () => {
  const { creates, started } = await observeLatePickup({ latest: unconfirmedStart, gcodeFile: '/Cube_plate_1.3mf' })

  assert.equal(creates.length, 1)
  assert.deepEqual(started, ['external-1'])
})

// A path inferred from the job name could be an earlier copy of this upload, so only the
// printer's own report counts.
test('a printer that reports only a plate G-code path does not have its print adopted', async () => {
  const { creates } = await observeLatePickup({ latest: unconfirmedStart, gcodeFile: 'Metadata/plate_1.gcode' })

  assert.equal(creates.length, 1)
})

test('a start the printer was already seen running, or an external print, is never adopted', async () => {
  for (const latest of [{ ...unconfirmedStart, taskId: 'task-earlier' }, { ...unconfirmedStart, sourceType: 'external' }]) {
    const { creates } = await observeLatePickup({ latest, gcodeFile: '/Cube.gcode.3mf' })
    assert.equal(creates.length, 1)
    await waitForPrintJobRecorderIdle()
    stopPrintJobRecorder()
    mock.restoreAll()
  }
})

test('a start given up on long ago is not adopted by a reprint of the same file', async () => {
  const stale = { ...unconfirmedStart, startedAt: new Date('2026-12-05T09:00:00.000Z'), finishedAt: new Date('2026-12-05T09:01:00.000Z') }
  const { creates } = await observeLatePickup({ latest: stale, gcodeFile: '/Cube.gcode.3mf' })

  assert.equal(creates.length, 1)
})

// The whole live sequence: a print is running, a new start is reserved over it, the printer
// still shows the old print's finish when the grace runs out, then starts the new upload.
test('a late pickup after the grace runs out reopens its own start and never touches the previous print', async () => {
  const updates: Array<{ where: { id: string }; data: Record<string, unknown> }> = []
  const updateManyCalls: Array<{ where: Record<string, unknown>; data: Record<string, unknown> }> = []
  const started: string[] = []
  const onStarted = (event: { jobId: string }) => started.push(event.jobId)
  const reservedAt = new Date(Date.now() - 1_000)
  let reportedTask = 'task-old'

  Object.defineProperty(rootPrisma.printer, 'findUnique', { value: async () => ({ workspaceId: 'workspace-1' }), configurable: true })
  Object.defineProperty(rootPrisma.printJob, 'findUnique', {
    value: async ({ where }: { where: { id: string } }) => ({
      id: where.id,
      jobName: where.id,
      taskId: null,
      printerFilePath: where.id === 'dispatch-new' ? '/New.gcode.3mf' : '/Old.gcode.3mf',
      startedAt: reservedAt,
      finishedAt: null,
      printerId: 'printer-1',
      workspaceId: null,
      sourceType: 'library',
      fileId: null,
      plate: 1,
      sliceSettingsJson: null,
      printer: { model: 'P1S' }
    }),
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'findFirst', {
    value: async ({ where }: { where: { taskId?: string } }) => (where.taskId ? null : {
      id: 'dispatch-new',
      taskId: null,
      sourceType: 'library',
      printerFilePath: '/New.gcode.3mf',
      startedAt: reservedAt,
      finishedAt: new Date(),
      result: 'unknown',
      jobName: 'dispatch-new',
      fileId: null,
      plate: 1
    }),
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'findMany', { value: async () => [], configurable: true })
  Object.defineProperty(rootPrisma.printJob, 'update', {
    value: async (input: { where: { id: string }; data: Record<string, unknown> }) => {
      updates.push(input)
      return { id: input.where.id }
    },
    configurable: true
  })
  Object.defineProperty(rootPrisma.printJob, 'updateMany', {
    value: async (input: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      updateManyCalls.push(input)
      return { count: 1 }
    },
    configurable: true
  })
  Object.defineProperty(rootPrisma.libraryFile, 'findMany', { value: async () => [], configurable: true })
  mock.method(printerManager, 'getPrinter', () => printer)
  mock.method(printerManager, 'getStatus', () => ({ taskId: reportedTask, gcodeFile: '/New.gcode.3mf' }) as never)

  const reserve = (jobId: string) => {
    registerPendingPrintJobSource('printer-1', {
      jobKind: 'file',
      jobId,
      fileId: null,
      fileName: `${jobId}.gcode.3mf`,
      fileSizeBytes: 123,
      sourceKind: '3mf',
      plate: 1,
      useAms: true,
      bedLevel: true,
      amsMapping: [0],
      calibrationOption: null
    })
    printerEvents.emit('print.job.starting', { printerId: 'printer-1', jobId, taskId: null, fileName: `${jobId}.gcode.3mf` })
  }

  startPrintJobRecorder()
  printerEvents.on('print-job.started', onStarted)
  try {
    // The previous print starts and is confirmed, so it becomes the active job.
    reserve('dispatch-old')
    printerEvents.emit('status', { printerId: 'printer-1', online: true, stage: 'printing', taskId: 'task-old', gcodeFile: '/Old.gcode.3mf' } as PrinterStatus)
    await waitForAssertion(() => assert.deepEqual(started, ['dispatch-old']))

    // A new start is reserved; the printer still shows the old print once the grace is over.
    reserve('dispatch-new')
    const now = Date.now()
    mock.method(Date, 'now', () => now + 61_000)
    printerEvents.emit('status', { printerId: 'printer-1', online: true, stage: 'finished', taskId: 'task-old', gcodeFile: '/Old.gcode.3mf' } as PrinterStatus)
    await waitForAssertion(() => assert.ok(updateManyCalls.some((call) => call.where.id === 'dispatch-new' && call.data.result === 'unknown')))

    // Then it starts the new upload.
    reportedTask = 'task-new'
    printerEvents.emit('status', { printerId: 'printer-1', online: true, stage: 'printing', taskId: 'task-new', gcodeFile: '/New.gcode.3mf' } as PrinterStatus)
    await waitForAssertion(() => assert.deepEqual(started, ['dispatch-old', 'dispatch-new']))
  } finally {
    printerEvents.off('print-job.started', onStarted)
  }

  const reopen = updateManyCalls.find((call) => call.where.id === 'dispatch-new' && call.data.taskId != null)
  assert.equal(reopen?.data.taskId, 'task-new')
  assert.equal(
    updates.some((update) => update.where.id === 'dispatch-old' && update.data.taskId === 'task-new'),
    false
  )
})
