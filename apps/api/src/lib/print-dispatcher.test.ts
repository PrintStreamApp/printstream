import assert from 'node:assert/strict'
import test, { mock } from 'node:test'
import { env } from './env.js'
import { HttpError } from './http-error.js'
import { rootPrisma } from './prisma.js'
import { printDispatcher, getRemotePrintTarget, prunePlateAmsMapping, sanitizeRemoteName, buildProjectFilePrintCommand } from './print-dispatcher.js'
import { usePrismaStubs } from '../test-utils/prisma-stubs.js'
import type { Printer, PrinterStatus } from '@printstream/shared'
import { printerEvents } from './printer-events.js'
import { printerManager } from './printer-manager.js'
import { watchPrintStartConfirmation } from './print-start-confirmation.js'

// Pin cloud mode: `assertBridgeAllowsPrinting` skips its update block entirely
// when `isSelfHostedDeployment()` is true, which the public open-core build is by
// default (no `src/private`). The bridge-update-block cases below assert the cloud
// behavior; the self-hosted case overrides locally.
env.SELF_HOSTED = false

const stubPrisma = usePrismaStubs()

type DispatchJobStateFixture = {
  id: string
  workspaceId: string
  printerId: string
  printerName: string
  fileId: string
  fileName: string
  jobName: string
  plateName: string | null
  fileSizeBytes: number
  sourceKind: '3mf' | 'gcode'
  projectFilamentChips: Array<{ label: string; color: string | null }>
  localPath: string | null
  bridgeLibraryPath: string | null
  remoteName: string
  options: {
    useAms: boolean
    bedLevel: 'on' | 'off' | 'auto'
    vibrationCompensation: boolean
    flowCalibration: 'on' | 'off' | 'auto'
    firstLayerInspection: boolean
    timelapse: boolean
    filamentDynamicsCalibration: boolean
    nozzleOffsetCalibration: 'on' | 'off' | 'auto'
    allowIncompatibleFilament: boolean
    allowPlateTypeMismatch: boolean
    currentPlateType: string | null
    currentNozzleDiameters: number[]
    plate: number
    amsMapping: number[] | null
  }
  status: 'queued' | 'uploading' | 'starting' | 'sent' | 'cancelled' | 'failed'
  progressMessage: string
  uploadAttempt: number
  uploadMaxAttempts: number
  uploadBytesSent: number
  uploadTotalBytes: number | null
  uploadPercent: number | null
  error: string | null
  createdAt: Date
  updatedAt: Date
  startedAt: Date | null
  finishedAt: Date | null
  cancelRequested: boolean
}

function dispatchJobs() {
  return (printDispatcher as unknown as {
    jobs: Map<string, DispatchJobStateFixture>
  }).jobs
}

function buildDispatchFixture(overrides: Partial<DispatchJobStateFixture> = {}): DispatchJobStateFixture {
  return {
    id: 'dispatch-1',
    workspaceId: 'workspace-1',
    printerId: 'printer-1',
    printerName: 'Printer 1',
    fileId: 'file-1',
    fileName: 'cube.gcode.3mf',
    jobName: 'Cube',
    plateName: null,
    fileSizeBytes: 1024,
    sourceKind: '3mf',
    projectFilamentChips: [],
    localPath: null,
    bridgeLibraryPath: '/bridge/library/cube.gcode.3mf',
    remoteName: 'cube.gcode.3mf',
    options: {
      useAms: true,
      bedLevel: 'on',
      vibrationCompensation: false,
      flowCalibration: 'on',
      firstLayerInspection: true,
      timelapse: false,
      filamentDynamicsCalibration: false,
      nozzleOffsetCalibration: 'off',
      allowIncompatibleFilament: false,
      allowPlateTypeMismatch: false,
      currentPlateType: null,
      currentNozzleDiameters: [],
      plate: 1,
      amsMapping: null
    },
    status: 'queued',
    progressMessage: 'Waiting to send',
    uploadAttempt: 0,
    uploadMaxAttempts: 3,
    uploadBytesSent: 0,
    uploadTotalBytes: null,
    uploadPercent: null,
    error: null,
    createdAt: new Date('2026-05-10T10:00:00.000Z'),
    updatedAt: new Date('2026-05-10T10:00:00.000Z'),
    startedAt: null,
    finishedAt: null,
    cancelRequested: false,
    ...overrides
  }
}

test('active dispatch guard rejects another dispatch for the same printer', () => {
  const jobs = dispatchJobs()
  const existingJob = jobs.get('dispatch-active')

  jobs.set('dispatch-active', buildDispatchFixture({
    id: 'dispatch-active',
    printerId: 'printer-7',
    status: 'uploading',
    progressMessage: 'Uploading to printer storage',
    startedAt: new Date('2026-05-10T10:01:00.000Z')
  }))

  try {
    assert.equal(printDispatcher.hasActiveDispatchForPrinter('printer-7'), true)
    assert.throws(
      () => printDispatcher.assertNoActiveDispatchForPrinter('printer-7'),
      (error: unknown) => error instanceof HttpError && error.statusCode === 409 && error.message === 'A print is already being dispatched to this printer. Wait for it to finish or cancel it first.'
    )
  } finally {
    if (existingJob) jobs.set('dispatch-active', existingJob)
    else jobs.delete('dispatch-active')
  }
})

test('active dispatch guard ignores completed dispatch rows for the same printer', () => {
  const jobs = dispatchJobs()
  const existingJob = jobs.get('dispatch-sent')

  jobs.set('dispatch-sent', buildDispatchFixture({
    id: 'dispatch-sent',
    printerId: 'printer-8',
    status: 'sent',
    progressMessage: 'Start command sent',
    startedAt: new Date('2026-05-10T10:01:00.000Z'),
    finishedAt: new Date('2026-05-10T10:02:00.000Z')
  }))

  try {
    assert.equal(printDispatcher.hasActiveDispatchForPrinter('printer-8'), false)
    assert.doesNotThrow(() => printDispatcher.assertNoActiveDispatchForPrinter('printer-8'))
  } finally {
    if (existingJob) jobs.set('dispatch-sent', existingJob)
    else jobs.delete('dispatch-sent')
  }
})

test('active dispatch guard honors a synchronous printer reservation (TOCTOU window)', () => {
  // A dispatch reserves the printer synchronously before its prep awaits and before the
  // job lands in `this.jobs`; the guard must already report the printer as busy so a
  // concurrent dispatch can't slip through that window and double-print.
  const reserved = (printDispatcher as unknown as { reservedPrinterIds: Set<string> }).reservedPrinterIds
  reserved.add('printer-9')
  try {
    assert.equal(printDispatcher.hasActiveDispatchForPrinter('printer-9'), true)
    assert.throws(
      () => printDispatcher.assertNoActiveDispatchForPrinter('printer-9'),
      (error: unknown) => error instanceof HttpError && error.statusCode === 409
    )
  } finally {
    reserved.delete('printer-9')
  }
  // Releasing the reservation clears the guard.
  assert.equal(printDispatcher.hasActiveDispatchForPrinter('printer-9'), false)
})

test('cancel aborts an in-flight upload and flags the job without finishing it', async () => {
  const jobs = dispatchJobs()
  const controller = new AbortController()
  const fixture = buildDispatchFixture({ id: 'dispatch-uploading', printerId: 'printer-cancel', status: 'uploading' })
  ;(fixture as unknown as { abortController: AbortController }).abortController = controller
  jobs.set('dispatch-uploading', fixture)
  try {
    const result = await printDispatcher.cancel('workspace-1', 'dispatch-uploading')
    // The transfer's AbortSignal fires so the FTPS upload stops mid-stream...
    assert.equal(controller.signal.aborted, true)
    // ...and the job is flagged, but stays 'uploading' until runJob observes the abort
    // and performs the SD cleanup + cancelled finish.
    assert.equal(result?.cancelRequested, true)
    assert.equal(result?.status, 'uploading')
  } finally {
    jobs.delete('dispatch-uploading')
  }
})

test('cancel marks a failed dispatch as cancelled and closes its tracked history row', async () => {
  const jobs = dispatchJobs()

  const existingJob = jobs.get('dispatch-failed')
  const updates: Array<{ where: { id: string }; data: Record<string, unknown> }> = []

  stubPrisma(rootPrisma.printJob, 'findUnique', async () => ({
    startedAt: new Date('2026-05-10T10:00:00.000Z'),
    finishedAt: null,
    printerId: 'printer-1',
    jobName: 'Failed cube',
    workspaceId: 'workspace-1',
    sourceType: 'library',
    fileId: 'file-1',
    plate: 1
  }))
  stubPrisma(rootPrisma.printJob, 'update', async (input: { where: { id: string }; data: Record<string, unknown> }) => {
    updates.push(input)
    return { id: input.where.id }
  })
  // The history finalizer asks for optional library filament usage before updating the row.
  stubPrisma(rootPrisma.libraryFile, 'findUnique', async () => null)
  stubPrisma(rootPrisma.printer, 'findUnique', async () => ({ workspaceId: 'workspace-1' }))

  jobs.set('dispatch-failed', {
    id: 'dispatch-failed',
    workspaceId: 'workspace-1',
    printerId: 'printer-1',
    printerName: 'Printer 1',
    fileId: 'file-1',
    fileName: 'cube.gcode.3mf',
    jobName: 'Failed cube',
    plateName: null,
    fileSizeBytes: 1024,
    sourceKind: '3mf',
    projectFilamentChips: [],
    localPath: null,
    bridgeLibraryPath: '/bridge/library/cube.gcode.3mf',
    remoteName: 'cube.gcode.3mf',
    options: {
      useAms: true,
      bedLevel: 'on',
      vibrationCompensation: false,
      flowCalibration: 'on',
      firstLayerInspection: true,
      timelapse: false,
      filamentDynamicsCalibration: false,
      nozzleOffsetCalibration: 'off',
      allowIncompatibleFilament: false,
      allowPlateTypeMismatch: false,
      currentPlateType: null,
      currentNozzleDiameters: [],
      plate: 1,
      amsMapping: null
    },
    status: 'failed',
    progressMessage: 'Dispatch failed',
    uploadAttempt: 1,
    uploadMaxAttempts: 3,
    uploadBytesSent: 1024,
    uploadTotalBytes: 1024,
    uploadPercent: 100,
    error: 'Printer not connected',
    createdAt: new Date('2026-05-10T10:00:00.000Z'),
    updatedAt: new Date('2026-05-10T10:05:00.000Z'),
    startedAt: new Date('2026-05-10T10:01:00.000Z'),
    finishedAt: new Date('2026-05-10T10:05:00.000Z'),
    cancelRequested: false
  })

  try {
    const job = await printDispatcher.cancel('workspace-1', 'dispatch-failed')

    assert.ok(job)
    assert.equal(job?.status, 'cancelled')
    assert.equal(job?.progressMessage, 'Cancelled after failed dispatch')
    assert.equal(job?.cancelRequested, true)
    assert.equal(updates.length, 1)
    assert.equal(updates[0]?.where.id, 'dispatch-failed')
    assert.equal(updates[0]?.data.result, 'cancelled')
    assert.ok(updates[0]?.data.finishedAt instanceof Date)
  } finally {
    if (existingJob) jobs.set('dispatch-failed', existingJob)
    else jobs.delete('dispatch-failed')
  }
})

test('stop() cancels queued jobs, aborts in-flight uploads, and leaves sent prints running', async () => {
  const jobs = dispatchJobs()
  const saved = new Map(jobs)
  jobs.clear()

  stubPrisma(rootPrisma.printJob, 'findUnique', async () => ({
    startedAt: new Date('2026-05-10T10:00:00.000Z'),
    finishedAt: null,
    printerId: 'printer-1',
    jobName: 'Queued cube',
    workspaceId: 'workspace-1',
    sourceType: 'library',
    fileId: 'file-1',
    plate: 1
  }))
  stubPrisma(rootPrisma.printJob, 'update', async (input: { where: { id: string } }) => ({ id: input.where.id }))
  stubPrisma(rootPrisma.printer, 'findUnique', async () => ({ workspaceId: 'workspace-1' }))

  const controller = new AbortController()
  const uploading = buildDispatchFixture({ id: 'stop-uploading', printerId: 'printer-up', status: 'uploading' })
  ;(uploading as unknown as { abortController: AbortController }).abortController = controller

  jobs.set('stop-queued', buildDispatchFixture({ id: 'stop-queued', printerId: 'printer-q', status: 'queued' }))
  jobs.set('stop-uploading', uploading)
  jobs.set('stop-sent', buildDispatchFixture({ id: 'stop-sent', printerId: 'printer-s', status: 'sent' }))

  try {
    await printDispatcher.stop()

    // Queued job is cancelled outright.
    assert.equal(jobs.get('stop-queued')?.status, 'cancelled')
    // In-flight upload is aborted (runJob then performs the SD cleanup + cancelled finish).
    assert.equal(controller.signal.aborted, true)
    assert.equal(jobs.get('stop-uploading')?.cancelRequested, true)
    // A print already sent to the printer is the live print: left untouched.
    assert.equal(jobs.get('stop-sent')?.status, 'sent')
  } finally {
    jobs.clear()
    for (const [key, value] of saved) jobs.set(key, value)
  }
})

test('getRemotePrintTarget appends the plate label for multi-plate 3MFs', () => {
  const target = getRemotePrintTarget('Best_Shot_Golf.gcode.3mf', '3mf', 4, 'Plate 4', { isMultiPlate: true })
  assert.equal(target.subtaskName, 'Best_Shot_Golf - Plate 4')
  assert.equal(target.param, 'Metadata/plate_4.gcode')
  assert.equal(target.remoteName, 'Best_Shot_Golf - Plate 4.gcode.3mf')
})

test('getRemotePrintTarget does not duplicate the plate for a single-plate sliced 3MF', () => {
  const target = getRemotePrintTarget('Best Shot Golf - Plate 4.gcode.3mf', '3mf', 4, 'Plate 4', { isMultiPlate: false })
  assert.equal(target.subtaskName, 'Best Shot Golf - Plate 4')
  assert.equal(target.param, 'Metadata/plate_4.gcode')
  assert.equal(target.remoteName, 'Best Shot Golf - Plate 4.gcode.3mf')
})

test('assertBridgeAllowsPrinting rejects dispatch through a bridge that needs updating', async () => {
  for (const status of ['updateRequired', 'runnerUpdateRequired', 'unsupported']) {
    stubPrisma(rootPrisma.bridge, 'findFirst', async () => ({ name: 'Home', updateStatus: status }))
    await assert.rejects(
      () => printDispatcher.assertBridgeAllowsPrinting('bridge-1', 'workspace-1'),
      (error) => error instanceof HttpError
        && /needs to be updated/i.test(error.message)
        // The status detail travels as a param of the catalog text.
        && error.text?.params?.status === status,
      `status ${status} should block dispatch`
    )
  }
})

test('assertBridgeAllowsPrinting never blocks on a self-hosted bundle, even for a blocking status', async () => {
  // The bundled bridge is lockstep with the app; a stale self-reported status
  // must not refuse dispatch (the print would silently never reach Jobs) for an
  // update the operator cannot apply independently of the whole bundle.
  const previous = env.SELF_HOSTED
  env.SELF_HOSTED = true
  try {
    for (const status of ['updateRequired', 'runnerUpdateRequired', 'unsupported']) {
      stubPrisma(rootPrisma.bridge, 'findFirst', async () => ({ name: 'Home', updateStatus: status }))
      await assert.doesNotReject(
        () => printDispatcher.assertBridgeAllowsPrinting('bridge-1', 'workspace-1'),
        `self-hosted should not block on status ${status}`
      )
    }
  } finally {
    env.SELF_HOSTED = previous
  }
})

test('assertBridgeAllowsPrinting allows compatible or unevaluated bridges', async () => {
  // imageUpdateRequired warns without blocking: the app code stays lockstep
  // via bundle self-updates, so image drift is a rebuild reminder.
  for (const updateStatus of ['current', 'updateAvailable', 'updateHeldBack', 'imageUpdateRequired', null, undefined]) {
    stubPrisma(rootPrisma.bridge, 'findFirst', async () => ({ name: 'Home', updateStatus }))
    await assert.doesNotReject(
      () => printDispatcher.assertBridgeAllowsPrinting('bridge-1', 'workspace-1'),
      `status ${String(updateStatus)} should not block dispatch`
    )
  }
})

test('prunePlateAmsMapping reduces a single-nozzle plate to its used filament (H2D 0300-4010 fix)', () => {
  // 3-filament project, but the plate uses only filament 0 (blue/left). The other two
  // map to right-nozzle trays; sending them makes the printer run dual-nozzle offset
  // calibration on a nozzle the plate never uses. Prune to just the used filament.
  assert.deepEqual(prunePlateAmsMapping([2, 7, 4], new Set([0])), [2])
})

test('prunePlateAmsMapping leaves a genuinely multi-filament plate untouched', () => {
  assert.deepEqual(prunePlateAmsMapping([2, 7, 5], new Set([0, 1, 2])), [2, 7, 5])
  assert.deepEqual(prunePlateAmsMapping([2, 7], new Set([0, 1])), [2, 7])
})

test('prunePlateAmsMapping keeps a leading -1 but drops trailing unused entries', () => {
  // Plate uses only filament 1 (index 1): index 0 -> -1 (kept, positional), index 2 dropped.
  assert.deepEqual(prunePlateAmsMapping([5, 7, 4], new Set([1])), [-1, 7])
})

test('prunePlateAmsMapping is fail-safe: unchanged when usage is unknown or unmatched', () => {
  assert.deepEqual(prunePlateAmsMapping([2, 7, 4], new Set()), [2, 7, 4]) // read failed -> empty set
  assert.deepEqual(prunePlateAmsMapping([2, 7, 4], new Set([9])), [2, 7, 4]) // no mapped index matches
})

test('sanitizeRemoteName keeps brackets and common punctuation, strips reserved/non-ASCII', () => {
  // BambuStudio itself sends bracketed names to printers; only path separators,
  // FAT-reserved punctuation, and non-ASCII must be replaced.
  assert.equal(sanitizeRemoteName('Tablet Mount (landscape).gcode.3mf'), 'Tablet Mount (landscape).gcode.3mf')
  assert.equal(sanitizeRemoteName("Bob's bracket [v2] #3.gcode.3mf"), "Bob's bracket [v2] #3.gcode.3mf")
  assert.equal(sanitizeRemoteName('dir/sub\\name<bad>:e|d?*.gcode'), 'name_bad__e_d__.gcode')
  assert.equal(sanitizeRemoteName('h\u00e9llo\u4e16\u754c.gcode'), 'h_llo_.gcode')
})

test('buildProjectFilePrintCommand maps options onto the project_file payload', () => {
  const payload = buildProjectFilePrintCommand({
    remoteName: 'Widget - plate_2.gcode.3mf',
    param: 'Metadata/plate_2.gcode',
    subtaskName: 'Widget - plate_2',
    submissionId: '12345',
    bedLevel: 'auto',
    flowCalibration: 'on',
    vibrationCompensation: true,
    firstLayerInspection: false,
    filamentDynamicsCalibration: true,
    nozzleOffsetCalibration: 'off',
    timelapse: true,
    timelapseStorage: 'internal',
    externalFilamentChangeAssist: false,
    useAms: true,
    amsMapping: [0, 255],
    dualNozzles: false
  })
  assert.deepEqual(payload, {
    command: 'project_file',
    param: 'Metadata/plate_2.gcode',
    url: 'ftp:///Widget - plate_2.gcode.3mf',
    file: 'Widget - plate_2.gcode.3mf',
    md5: '',
    bed_type: 'auto',
    timelapse: true,
    bed_leveling: false,
    auto_bed_leveling: 2,
    flow_cali: true,
    auto_flow_cali: 1,
    vibration_cali: true,
    layer_inspect: false,
    use_ams: true,
    cfg: '4',
    extrude_cali_flag: 1,
    extrude_cali_manual_mode: 0,
    nozzle_offset_cali: 0,
    subtask_name: 'Widget - plate_2',
    profile_id: '0',
    project_id: '12345',
    subtask_id: '12345',
    task_id: '12345',
    ams_mapping: [0, -1],
    ams_mapping2: [
      { ams_id: 0, slot_id: 0 },
      { ams_id: 255, slot_id: 0 }
    ]
  })
})

test('buildProjectFilePrintCommand encodes external-spool assist only for an external mapping', () => {
  const base = {
    remoteName: 'Widget.gcode.3mf',
    param: 'Metadata/plate_1.gcode',
    subtaskName: 'Widget',
    submissionId: '12345',
    bedLevel: 'off' as const,
    flowCalibration: 'off' as const,
    vibrationCompensation: false,
    firstLayerInspection: true,
    filamentDynamicsCalibration: false,
    nozzleOffsetCalibration: 'off' as const,
    timelapse: false,
    externalFilamentChangeAssist: true,
    useAms: true,
    dualNozzles: false
  }

  assert.equal(buildProjectFilePrintCommand({ ...base, amsMapping: [0] }).cfg, '0')
  assert.equal(buildProjectFilePrintCommand({ ...base, amsMapping: [255] }).cfg, '0')
  assert.equal(buildProjectFilePrintCommand({ ...base, amsMapping: [255, 255] }).cfg, '1')
  assert.equal(buildProjectFilePrintCommand({ ...base, amsMapping: [255, 254] }).cfg, '0')
})

test('buildProjectFilePrintCommand encodes the mapping wire forms across the tray-index bands', () => {
  // Regular units, an AMS HT (128+ band, tray index IS the unit id: needs the
  // ams_mapping2 form or H2 firmware fails 0701-8012 at the first HT fetch), a
  // pruned -1 hole (0xff/0xff), external virtual trays (flat array carries -1;
  // H2 firmware rejects raw 254/255 there), and the ambiguous AMS Lite Mixed
  // band (24-27, unset in v2 so a wrong pair never contradicts the flat index).
  // Shape verified against real BambuStudio request-topic captures; note the
  // wire key is ams_mapping2, NOT ams_mapping_2.
  const base = {
    remoteName: 'a.gcode.3mf', param: 'Metadata/plate_1.gcode', subtaskName: 'a', submissionId: '1',
    bedLevel: 'off', flowCalibration: 'off', vibrationCompensation: false,
    firstLayerInspection: false, filamentDynamicsCalibration: false,
    nozzleOffsetCalibration: 'off', timelapse: false, useAms: true
  } as const

  const dual = buildProjectFilePrintCommand({ ...base, amsMapping: [6, 128, -1, 255, 254, 25], dualNozzles: true })
  assert.deepEqual(dual.ams_mapping, [6, 128, -1, -1, -1, 25])
  assert.deepEqual(dual.ams_mapping2, [
    { ams_id: 1, slot_id: 2 },
    { ams_id: 128, slot_id: 0 },
    { ams_id: 0xff, slot_id: 0xff },
    { ams_id: 255, slot_id: 0 },
    { ams_id: 254, slot_id: 0 },
    { ams_id: 0xff, slot_id: 0xff }
  ])
  assert.equal('ams_mapping_2' in dual, false)

  // Single-nozzle machines report the external tray as 254, but firmware only
  // routes ams_id 255 to the external spool there: 254 targets AMS tray 0.
  const single = buildProjectFilePrintCommand({ ...base, amsMapping: [254, 3], dualNozzles: false })
  assert.deepEqual(single.ams_mapping, [-1, 3])
  assert.deepEqual(single.ams_mapping2, [
    { ams_id: 255, slot_id: 0 },
    { ams_id: 0, slot_id: 3 }
  ])
})

test('buildProjectFilePrintCommand derives use_ams from the mapping (BambuStudio parity)', () => {
  // Mirrors SelectMachineDialog: an all-external mapping prints with
  // use_ams: false: sending true makes firmware build an AMS mapping table it
  // cannot satisfy and fail 07FF-8012 at print start on AMS-less machines
  // (public issue #9, P1S with its AMS disconnected). Any physical tray forces
  // true; a mapping with no trays at all carries no signal, so the caller's
  // flag passes through.
  const base = {
    remoteName: 'a.gcode.3mf', param: 'Metadata/plate_1.gcode', subtaskName: 'a', submissionId: '1',
    bedLevel: 'off', flowCalibration: 'off', vibrationCompensation: false,
    firstLayerInspection: false, filamentDynamicsCalibration: false,
    nozzleOffsetCalibration: 'off', timelapse: false
  } as const

  // All-external → false, while the mapping arrays still ride along unchanged.
  const external = buildProjectFilePrintCommand({ ...base, useAms: true, amsMapping: [255], dualNozzles: false })
  assert.equal(external.use_ams, false)
  assert.deepEqual(external.ams_mapping, [-1])
  assert.deepEqual(external.ams_mapping2, [{ ams_id: 255, slot_id: 0 }])

  // Pruned -1 holes beside an external tray still count as all-external.
  assert.equal(buildProjectFilePrintCommand({ ...base, useAms: true, amsMapping: [-1, 254], dualNozzles: true }).use_ams, false)

  // Any physical tray (mixed, or any band including AMS HT) → true, even if the caller said false.
  assert.equal(buildProjectFilePrintCommand({ ...base, useAms: true, amsMapping: [0, 255], dualNozzles: false }).use_ams, true)
  assert.equal(buildProjectFilePrintCommand({ ...base, useAms: false, amsMapping: [128], dualNozzles: true }).use_ams, true)

  // No mapping, or a mapping that names no tray at all → caller's flag.
  assert.equal(buildProjectFilePrintCommand({ ...base, useAms: true, dualNozzles: false }).use_ams, true)
  assert.equal(buildProjectFilePrintCommand({ ...base, useAms: false, dualNozzles: false }).use_ams, false)
  assert.equal(buildProjectFilePrintCommand({ ...base, useAms: true, amsMapping: [-1, -1], dualNozzles: false }).use_ams, true)
})

test('buildProjectFilePrintCommand omits ams_mapping when empty', () => {
  const withEmpty = buildProjectFilePrintCommand({
    remoteName: 'a.gcode', param: 'a.gcode', subtaskName: 'a', submissionId: '1',
    bedLevel: 'off', flowCalibration: 'off', vibrationCompensation: false,
    firstLayerInspection: false, filamentDynamicsCalibration: false,
    nozzleOffsetCalibration: 'off', timelapse: false, useAms: false, amsMapping: [], dualNozzles: false
  })
  assert.equal('ams_mapping' in withEmpty, false)
  assert.equal('ams_mapping2' in withEmpty, false)
})

test('buildProjectFilePrintCommand includes skip_objects when identify_ids are supplied', () => {
  // The start command carries the skip list directly (what Bambu Handy sends);
  // firmware without partskip support ignores it and the mid-print fallback covers it.
  const payload = buildProjectFilePrintCommand({
    remoteName: 'a.gcode.3mf', param: 'Metadata/plate_1.gcode', subtaskName: 'a', submissionId: '1',
    bedLevel: 'off', flowCalibration: 'off', vibrationCompensation: false,
    firstLayerInspection: false, filamentDynamicsCalibration: false,
    nozzleOffsetCalibration: 'off', timelapse: false, useAms: false, dualNozzles: false,
    skipObjects: [153, 154]
  })
  assert.deepEqual(payload.skip_objects, [153, 154])
})

test('buildProjectFilePrintCommand omits skip_objects when empty, null, or absent', () => {
  const base = {
    remoteName: 'a.gcode.3mf', param: 'Metadata/plate_1.gcode', subtaskName: 'a', submissionId: '1',
    bedLevel: 'off', flowCalibration: 'off', vibrationCompensation: false,
    firstLayerInspection: false, filamentDynamicsCalibration: false,
    nozzleOffsetCalibration: 'off', timelapse: false, useAms: false, dualNozzles: false
  } as const
  assert.equal('skip_objects' in buildProjectFilePrintCommand({ ...base, skipObjects: [] }), false)
  assert.equal('skip_objects' in buildProjectFilePrintCommand({ ...base, skipObjects: null }), false)
  assert.equal('skip_objects' in buildProjectFilePrintCommand({ ...base }), false)
})

test('dispatch recording keeps the live library source separate from its print snapshot', () => {
  const job = { ...buildDispatchFixture(), fileId: 'shared-snapshot', sourceLibraryFileId: 'original-file' }
  const dispatcher = printDispatcher as unknown as {
    buildPendingStartMetadata: (input: typeof job) => { fileId: string; sourceLibraryFileId: string }
  }
  const metadata = dispatcher.buildPendingStartMetadata(job)
  assert.equal(metadata.fileId, 'shared-snapshot')
  assert.equal(metadata.sourceLibraryFileId, 'original-file')
})

// --- Waiting for the printer to confirm a start (`starting`) ---------------------------------
// Handing the start command to the bridge proves nothing: a Bambu P1 has been seen to take the
// upload and the command and stay idle, which used to read as "sent" while the printer card sat
// at 0%. The job now waits in `starting` for the printer's verdict.

/** Put a `starting` job in place, wired to the real confirmation watcher as `runJob` wires it. */
function seedStartingJob(id: string, printerId: string): DispatchJobStateFixture {
  const fixture = buildDispatchFixture({ id, printerId, printerName: 'Shop P1S', status: 'starting', progressMessage: 'Waiting' })
  const dispatcher = printDispatcher as unknown as {
    resolveStart: (job: unknown, outcome: string, message: string) => void
  }
  ;(fixture as unknown as { disposeStartConfirmation: () => void }).disposeStartConfirmation = watchPrintStartConfirmation({
    jobId: id,
    onOutcome: (outcome) => dispatcher.resolveStart(fixture, outcome, 'Print started')
  })
  dispatchJobs().set(id, fixture)
  return fixture
}

test('a start the printer confirms ends sent', () => {
  const job = seedStartingJob('starting-confirmed', 'printer-start-1')
  try {
    printerEvents.emit('print-job.started', { jobId: 'starting-confirmed', printer: { id: 'printer-start-1' } as Printer, jobName: 'Cube' })
    assert.equal(job.status, 'sent')
    assert.equal(job.progressMessage, 'Print started')
  } finally {
    dispatchJobs().delete('starting-confirmed')
  }
})

test('a start the printer never acted on ends failed, with a reason, so it can be retried', () => {
  const job = seedStartingJob('starting-ignored', 'printer-start-2')
  try {
    printerEvents.emit('print-job.start-unconfirmed', { printerId: 'printer-start-2', jobId: 'starting-ignored' })
    assert.equal(job.status, 'failed')
    assert.equal(job.progressMessage, 'Printer did not start the print')
    assert.match(job.error ?? '', /Shop P1S did not start printing after the file and the start command were sent/)
  } finally {
    dispatchJobs().delete('starting-ignored')
  }
})

// The recorder can still adopt a start the printer picked up after the grace
// (`adoptLateTrackedStart`), and announces it under the dispatch id.
test('a start failed as not started becomes sent when the printer picks it up late', () => {
  const job = seedStartingJob('starting-late', 'printer-start-5')
  try {
    printerEvents.emit('print-job.start-unconfirmed', { printerId: 'printer-start-5', jobId: 'starting-late' })
    assert.equal(job.status, 'failed')

    printerEvents.emit('print-job.started', { jobId: 'starting-late', printer: { id: 'printer-start-5' } as Printer, jobName: 'Cube' })

    assert.equal(job.status, 'sent')
    assert.equal(job.error, null)
    assert.equal(job.progressMessage, 'Print started late')
  } finally {
    dispatchJobs().delete('starting-late')
  }
})

test('a retried start no longer counts as one the printer might still pick up', () => {
  const jobs = dispatchJobs()
  const job = buildDispatchFixture({ id: 'late-retried', printerId: 'printer-start-7', status: 'failed' })
  ;(job as unknown as { startNotConfirmed: boolean }).startNotConfirmed = true
  jobs.set('late-retried', job)
  try {
    mock.method(printerManager, 'getStatus', () => ({ online: true, stage: 'idle' }) as PrinterStatus)
    mock.method(printDispatcher as unknown as { enqueueForPrinter: () => void }, 'enqueueForPrinter', () => undefined)
    printDispatcher.retry('workspace-1', 'late-retried')
    assert.equal((job as unknown as { startNotConfirmed: boolean }).startNotConfirmed, false)
  } finally {
    mock.restoreAll()
    jobs.delete('late-retried')
  }
})

test('a dispatch that failed for another reason is not revived by a start event', () => {
  const jobs = dispatchJobs()
  const job = buildDispatchFixture({ id: 'upload-failed-late', printerId: 'printer-start-6', status: 'failed' })
  jobs.set('upload-failed-late', job)
  try {
    printerEvents.emit('print-job.started', { jobId: 'upload-failed-late', printer: { id: 'printer-start-6' } as Printer, jobName: 'Cube' })
    assert.equal(job.status, 'failed')
  } finally {
    jobs.delete('upload-failed-late')
  }
})

test('a starting job blocks another dispatch to its printer and cannot be cancelled', async () => {
  const job = seedStartingJob('starting-guard', 'printer-start-3')
  try {
    assert.equal(printDispatcher.hasActiveDispatchForPrinter('printer-start-3'), true)
    const result = await printDispatcher.cancel('workspace-1', 'starting-guard')
    assert.equal(result?.status, 'starting')
    assert.equal(job.cancelRequested, false)
  } finally {
    ;(job as unknown as { disposeStartConfirmation: () => void }).disposeStartConfirmation()
    dispatchJobs().delete('starting-guard')
  }
})

test('stop() closes a starting job as sent but unconfirmed, and stops waiting', async () => {
  const jobs = dispatchJobs()
  const saved = new Map(jobs)
  jobs.clear()
  const job = seedStartingJob('stop-starting', 'printer-start-4')
  try {
    await printDispatcher.stop()
    assert.equal(job.status, 'sent')
    assert.match(job.progressMessage, /before the printer confirmed it/)
    // A late verdict after shutdown must not rewrite the outcome.
    printerEvents.emit('print-job.start-unconfirmed', { printerId: 'printer-start-4', jobId: 'stop-starting' })
    assert.equal(job.status, 'sent')
  } finally {
    jobs.clear()
    for (const [key, value] of saved) jobs.set(key, value)
  }
})

// A retry re-uploads the SAME remote file name, so retrying onto a printer that picked the start
// up late (and is now printing it) would overwrite the file under the running print.
test('retry refuses while the printer is busy or offline', () => {
  const jobs = dispatchJobs()
  jobs.set('retry-guard', buildDispatchFixture({ id: 'retry-guard', printerId: 'printer-retry', status: 'failed' }))
  try {
    mock.method(printerManager, 'getStatus', () => ({ online: true, stage: 'printing' }) as PrinterStatus)
    assert.throws(() => printDispatcher.retry('workspace-1', 'retry-guard'), (error: unknown) => error instanceof HttpError && error.statusCode === 409)
    mock.restoreAll()
    mock.method(printerManager, 'getStatus', () => ({ online: false, stage: 'idle' }) as PrinterStatus)
    assert.throws(() => printDispatcher.retry('workspace-1', 'retry-guard'), (error: unknown) => error instanceof HttpError && error.statusCode === 409)
    assert.equal(jobs.get('retry-guard')?.status, 'failed')
  } finally {
    mock.restoreAll()
    jobs.delete('retry-guard')
  }
})

// --- Settling pause between the upload and the start command (P1 series) -----------------------
// Driven through the real `runJob` with its two side-effecting seams stubbed: the FTPS upload
// (`uploadArtifactWithRetry`) and the MQTT publish (`printerManager.publishCommand`). The pause runs
// on mocked timers, so nothing here actually waits five seconds.

const SETTLE_MESSAGE = /to settle before starting/

function stubStartPath(model: string) {
  const published: Array<Record<string, unknown>> = []
  const cleanups: string[] = []
  mock.timers.enable({ apis: ['setTimeout'] })
  mock.method(printerManager, 'getPrinter', (id: string) => ({ id, name: 'Shop printer', model }) as unknown as Printer)
  mock.method(printerManager, 'publishCommand', (_id: string, payload: Record<string, unknown>) => {
    published.push(payload)
    return true
  })
  const internals = printDispatcher as unknown as Record<string, unknown>
  mock.method(internals as { uploadArtifactWithRetry: () => Promise<void> }, 'uploadArtifactWithRetry', async () => undefined)
  mock.method(internals as { cleanupUploadedArtifact: (job: { id: string }) => Promise<void> }, 'cleanupUploadedArtifact', async (job: { id: string }) => {
    cleanups.push(job.id)
  })
  stubPrisma(rootPrisma.dispatchJob, 'update', async () => ({}))
  stubPrisma(rootPrisma.printJob, 'findUnique', async ({ where }: { where: { id: string } }) => ({ id: where.id, startedAt: new Date(), finishedAt: null, printerId: 'printer-settle', jobName: 'Cube' }))
  stubPrisma(rootPrisma.printJob, 'update', async ({ where }: { where: { id: string } }) => ({ id: where.id }))
  stubPrisma(rootPrisma.printer, 'findUnique', async () => null)
  return { published, cleanups }
}

function runDispatch(id: string): { job: DispatchJobStateFixture; done: Promise<void> } {
  const job = buildDispatchFixture({ id, printerId: `printer-${id}` })
  ;(job as unknown as { disposeStartConfirmation: null }).disposeStartConfirmation = null
  dispatchJobs().set(id, job)
  const runJob = (printDispatcher as unknown as { runJob: (job: unknown) => Promise<void> }).runJob.bind(printDispatcher)
  return { job, done: runJob(job) }
}

async function waitUntil(condition: () => boolean): Promise<void> {
  for (let turn = 0; turn < 500 && !condition(); turn += 1) {
    await new Promise((resolve) => setImmediate(resolve))
  }
  assert.ok(condition(), 'condition never became true')
}

function cleanupDispatch(job: DispatchJobStateFixture): void {
  ;(job as unknown as { disposeStartConfirmation: (() => void) | null }).disposeStartConfirmation?.()
  dispatchJobs().delete(job.id)
  mock.timers.reset()
  mock.restoreAll()
}

test('a P1 printer gets a settling pause between the upload and the start command', async () => {
  const { published } = stubStartPath('P1S')
  const { job, done } = runDispatch('settle-p1s')
  try {
    await waitUntil(() => SETTLE_MESSAGE.test(job.progressMessage))
    mock.timers.tick(4_999)
    for (let turn = 0; turn < 20; turn += 1) await new Promise((resolve) => setImmediate(resolve))
    assert.equal(published.length, 0)

    mock.timers.tick(1)
    await done
    assert.equal(published.length, 1)
    assert.equal(job.status, 'starting')
  } finally {
    cleanupDispatch(job)
  }
})

test('other printers get no settling pause', async () => {
  const { published } = stubStartPath('X1C')
  const { job, done } = runDispatch('settle-x1c')
  try {
    // No timer is ticked, so a pause here would stall: an X1C must reach the start command on
    // its own. Polled rather than awaited so a regression fails instead of hanging the suite.
    await waitUntil(() => published.length === 1)
    await done
    assert.equal(job.status, 'starting')
  } finally {
    cleanupDispatch(job)
  }
})

test('a cancel during the settling pause publishes nothing and removes the upload', async () => {
  const { published, cleanups } = stubStartPath('P1P')
  const { job, done } = runDispatch('settle-cancel')
  try {
    await waitUntil(() => SETTLE_MESSAGE.test(job.progressMessage))
    const cancelled = await printDispatcher.cancel('workspace-1', 'settle-cancel')
    assert.equal(cancelled?.cancelRequested, true)

    await done
    assert.equal(published.length, 0)
    assert.deepEqual(cleanups, ['settle-cancel'])
    assert.equal(job.status, 'cancelled')
  } finally {
    cleanupDispatch(job)
  }
})
