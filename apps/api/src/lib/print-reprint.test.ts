import assert from 'node:assert/strict'
import test from 'node:test'
import { buildReprintOptions, toPrintJobKind, type ReprintJobRow } from './print-reprint.js'

function makeRow(overrides: Partial<ReprintJobRow> = {}): ReprintJobRow {
  return {
    id: 'job-1',
    printerId: 'printer-1',
    sourceType: 'library',
    fileId: 'file-1',
    calibrationOption: null,
    useAms: true,
    bedLevel: null,
    plate: 1,
    amsMapping: null,
    printOptionsJson: null,
    ...overrides
  }
}

function recordedJson(options: Record<string, unknown>): string {
  return JSON.stringify({
    bedLevel: 'on',
    vibrationCompensation: false,
    flowCalibration: 'off',
    firstLayerInspection: true,
    timelapse: false,
    timelapseStorage: 'external',
    externalFilamentChangeAssist: false,
    filamentDynamicsCalibration: false,
    nozzleOffsetCalibration: 'auto',
    ...options
  })
}

// The reported bug (issue #97): 'auto' and 'on' both persisted as `bedLevel: true`, so a
// re-print could only guess 'on' and an Auto job came back as On.
test('a print started with auto bed leveling re-prints as auto, not on', () => {
  const options = buildReprintOptions(
    makeRow({ bedLevel: true, printOptionsJson: recordedJson({ bedLevel: 'auto' }) }),
    {}
  )

  assert.equal(options.bedLevel, 'auto')
})

test('every recorded option survives an override-less re-print', () => {
  // Deliberately every value AWAY from its schema default, so a knob that silently falls
  // back to the default fails here rather than passing by coincidence.
  const options = buildReprintOptions(
    makeRow({
      printOptionsJson: recordedJson({
        bedLevel: 'off',
        vibrationCompensation: true,
        flowCalibration: 'auto',
        firstLayerInspection: false,
        timelapse: true,
        timelapseStorage: 'internal',
        externalFilamentChangeAssist: true,
        filamentDynamicsCalibration: true,
        nozzleOffsetCalibration: 'off'
      })
    }),
    {}
  )

  assert.deepEqual(
    {
      bedLevel: options.bedLevel,
      vibrationCompensation: options.vibrationCompensation,
      flowCalibration: options.flowCalibration,
      firstLayerInspection: options.firstLayerInspection,
      timelapse: options.timelapse,
      timelapseStorage: options.timelapseStorage,
      externalFilamentChangeAssist: options.externalFilamentChangeAssist,
      filamentDynamicsCalibration: options.filamentDynamicsCalibration,
      nozzleOffsetCalibration: options.nozzleOffsetCalibration
    },
    {
      bedLevel: 'off',
      vibrationCompensation: true,
      flowCalibration: 'auto',
      firstLayerInspection: false,
      timelapse: true,
      timelapseStorage: 'internal',
      externalFilamentChangeAssist: true,
      filamentDynamicsCalibration: true,
      nozzleOffsetCalibration: 'off'
    }
  )
})

test('an explicit override still beats the recorded choice', () => {
  const options = buildReprintOptions(
    makeRow({ printOptionsJson: recordedJson({ bedLevel: 'auto', timelapse: true }) }),
    { bedLevel: 'off' }
  )

  assert.equal(options.bedLevel, 'off')
  // Unrelated knobs are not collateral damage of overriding one.
  assert.equal(options.timelapse, true)
})

// The consent flags mean "I accept this risk right now". Replaying one would re-grant a
// bypass the user is not being shown, so they must reset even when the row carries them.
test('consent flags are never restored from the recorded options', () => {
  const options = buildReprintOptions(
    makeRow({
      printOptionsJson: recordedJson({
        allowIncompatibleFilament: true,
        allowPlateTypeMismatch: true,
        allowPrinterModelMismatch: true,
        allowFilamentTrackSwitchMismatch: true,
        allowInsufficientFilament: true,
        allowBlacklistedFilament: true
      })
    }),
    {}
  )

  assert.equal(options.allowIncompatibleFilament, false)
  assert.equal(options.allowPlateTypeMismatch, false)
  assert.equal(options.allowPrinterModelMismatch, false)
  assert.equal(options.allowFilamentTrackSwitchMismatch, false)
  assert.equal(options.allowInsufficientFilament, false)
  assert.equal(options.allowBlacklistedFilament, false)
})

test('a legacy row with bedLevel off re-prints with bed leveling off', () => {
  const options = buildReprintOptions(makeRow({ bedLevel: false }), {})

  assert.equal(options.bedLevel, 'off')
})

// `bedLevel: true` was written by `bedLevel !== 'off'`, so it means "on OR auto" and the
// choice is genuinely unrecoverable. Falling through to the schema default keeps legacy
// history dispatching exactly as it did before the column existed.
test('a legacy row with bedLevel true re-prints unchanged, at the schema default', () => {
  assert.equal(buildReprintOptions(makeRow({ bedLevel: true }), {}).bedLevel, 'on')
  assert.equal(buildReprintOptions(makeRow({ bedLevel: null }), {}).bedLevel, 'on')
})

test('plate and AMS mapping still come from their own columns', () => {
  const options = buildReprintOptions(
    makeRow({ plate: 3, amsMapping: '[2,5]', useAms: false }),
    {}
  )

  assert.equal(options.plate, 3)
  assert.deepEqual(options.amsMapping, [2, 5])
  assert.equal(options.useAms, false)
})

// A plate that does not use every project filament records -1 at the unused indices (the
// dispatcher prunes it that way, mirroring BambuStudio). Validating those as TRAY INDICES
// rejected the mapping and took the whole re-print down with it.
test('a job whose plate skipped a filament re-prints with its pruned mapping intact', () => {
  // Exactly what `prunePlateAmsMapping([2, 5, 7], new Set([0, 2]))` persists.
  const options = buildReprintOptions(makeRow({ amsMapping: '[2,-1,7]' }), {})

  assert.deepEqual(options.amsMapping, [2, -1, 7])
})

// `amsMapping` is optional on the wire but not nullable, so an explicit null threw and took
// the whole re-print down with it, before any of the restored options could be used.
test('a job that recorded no AMS mapping re-prints instead of failing to parse', () => {
  const options = buildReprintOptions(
    makeRow({ amsMapping: null, printOptionsJson: recordedJson({ bedLevel: 'auto' }) }),
    {}
  )

  assert.equal(options.amsMapping, undefined)
  assert.equal(options.bedLevel, 'auto')
})

// Re-printing one history job onto several printers sends one request per printer. A tray
// mapping is a list of the ORIGINAL printer's tray indices, so a target whose request carried no
// mapping of its own must not inherit it: it means a different (or no) slot on another machine.
test('a re-print onto another printer never inherits the original printer\'s tray mapping', () => {
  const row = makeRow({ printerId: 'printer-1', amsMapping: '[2,-1,7]' })

  assert.equal(buildReprintOptions(row, { printerId: 'printer-2' }).amsMapping, undefined)
  assert.deepEqual(buildReprintOptions(row, { printerId: 'printer-1' }).amsMapping, [2, -1, 7])
  assert.deepEqual(buildReprintOptions(row, {}).amsMapping, [2, -1, 7])
})

test('a re-print onto another printer still uses the mapping chosen for that printer', () => {
  const row = makeRow({ printerId: 'printer-1', amsMapping: '[2,-1,7]' })

  assert.deepEqual(buildReprintOptions(row, { printerId: 'printer-2', amsMapping: [0, -1, 1] }).amsMapping, [0, -1, 1])
})

// The print dialog offers per-object deselection on a re-print as well; dropping it here
// printed every object the user had unticked.
test('a re-print keeps the objects the user deselected', () => {
  const options = buildReprintOptions(makeRow(), { skipObjects: [3], skipInstances: [41, 42] })

  assert.deepEqual(options.skipObjects, [3])
  assert.deepEqual(options.skipInstances, [41, 42])
})

// A library job reaches history with no `fileId` when its retained snapshot was reclaimed. That is
// a file job whose file is MISSING, not a foreign one: collapsing it to 'external' made the card
// claim "Started outside PrintStream" for a print PrintStream dispatched, and made the re-print
// route refuse it as externally started rather than as unavailable.
// The reported bug: a plate printed with one object kept was re-printed with every object,
// because the deselection was never recorded on the job.
test('an override-less re-print leaves out the objects the original print skipped', () => {
  const options = buildReprintOptions(makeRow({ skippedInstanceIdsJson: '[41,42]' }), {})

  assert.deepEqual(options.skipInstances, [41, 42])
  assert.equal(options.skipObjects, undefined)
})

test('an explicit empty selection prints every object despite the recorded skips', () => {
  const options = buildReprintOptions(makeRow({ skippedInstanceIdsJson: '[41,42]' }), { skipInstances: [] })

  assert.deepEqual(options.skipInstances, [])
})

test('a request naming only whole objects replaces the recorded skips', () => {
  const options = buildReprintOptions(makeRow({ skippedInstanceIdsJson: '[41,42]' }), { skipObjects: [3] })

  assert.deepEqual(options.skipObjects, [3])
  assert.equal(options.skipInstances, undefined)
})

test('a re-print of another plate does not carry the recorded skips over', () => {
  // identify_ids name placements on the job's own plate; on another plate they would reject the
  // dispatch or, worse, skip unrelated objects.
  const options = buildReprintOptions(makeRow({ plate: 2, skippedInstanceIdsJson: '[41]' }), { plate: 3 })

  assert.equal(options.skipInstances, undefined)
})

test('a re-print onto another printer keeps the recorded skips', () => {
  // The ids belong to the file, not the printer.
  const options = buildReprintOptions(makeRow({ skippedInstanceIdsJson: '[41]' }), { printerId: 'printer-2' })

  assert.deepEqual(options.skipInstances, [41])
})

test('a request naming the plate but no selection prints every object', () => {
  // What a browser tab from before this change sends with every box ticked: honouring the
  // recorded skips would leave out objects its screen shows as ticked.
  const options = buildReprintOptions(makeRow({ skippedInstanceIdsJson: '[41]' }), { plate: 1 })

  assert.equal(options.skipInstances, undefined)
})

test('a job that recorded no skips re-prints every object', () => {
  const options = buildReprintOptions(makeRow({ skippedInstanceIdsJson: null }), {})

  assert.equal(options.skipInstances, undefined)
  assert.equal(options.skipObjects, undefined)
})

test('a library job whose stored file was reclaimed stays a file job', () => {
  assert.equal(toPrintJobKind('library'), 'file')
})

test('source type alone decides the kind', () => {
  assert.equal(toPrintJobKind('external'), 'external')
  assert.equal(toPrintJobKind('calibration'), 'calibration')
  assert.equal(toPrintJobKind(null), 'file')
})
