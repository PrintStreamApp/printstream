import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  calibrationChoosesNozzle,
  calibrationNozzlePrinterBusyReason,
  calibrationSliceFlow,
  resolveCalibrationNozzle
} from './calibration-nozzle.js'
import { supportsAutomaticPressureAdvance } from './calibration.js'
import type { PrinterStatus } from './printer-contracts.js'

type NozzleStatus = Parameters<typeof resolveCalibrationNozzle>[0]['status']

/** An H2D: AMS 0 on the right extruder (0.4), AMS 1 on the left (0.6 high flow). */
const twoNozzles = {
  ams: [
    { unitId: 0, type: 'ams', nozzleId: 0, switchInput: null, slots: [] },
    { unitId: 1, type: 'ams', nozzleId: 1, switchInput: null, slots: [] },
    { unitId: 2, type: 'ams', nozzleId: null, switchInput: 'A', slots: [] }
  ],
  nozzles: [
    { extruderId: 0, diameter: '0.4', flow: 'standard', typeCode: 'HS00' },
    { extruderId: 1, diameter: '0.6', flow: 'high', typeCode: 'HH01' }
  ],
  nozzleRack: null
} as unknown as NozzleStatus

/** An H3C: hotend 1 is 0.4 and mounted, hotend 3 is 0.6 and parked, position 2 is empty. */
const directRack = {
  ams: [
    { unitId: 32, type: 'ams-3h', nozzleId: 0, switchInput: null, slots: [] },
    { unitId: 0, type: 'ams', nozzleId: 0, switchInput: null, slots: [] }
  ],
  nozzles: [{ extruderId: 0, diameter: '0.4', flow: 'standard', typeCode: 'HS00' }],
  nozzleRack: {
    layout: 'direct',
    status: 'idle',
    nozzles: [
      { nozzleId: 0, onRack: false, address: 0, present: true, diameter: '0.4', typeCode: 'HS00', flow: 'standard' },
      { nozzleId: 2, onRack: true, address: 2, present: true, diameter: '0.6', typeCode: 'HH01', flow: 'high' },
      { nozzleId: 3, onRack: true, address: 3, present: true, diameter: '1.0', typeCode: 'HS00', flow: 'standard' },
      { nozzleId: 4, onRack: true, address: 4, present: true, diameter: null, typeCode: null, flow: null }
    ]
  }
} as unknown as NozzleStatus

function reasonKey(resolution: ReturnType<typeof resolveCalibrationNozzle>): string | null {
  return resolution.ok ? null : resolution.reason.key
}

test('a printer with one nozzle has nothing to choose, and no other nozzle to ask for', () => {
  for (const model of ['X1C', 'P1S', 'A1', 'A1mini', 'P2S', 'H2S', 'A2L', 'unknown']) {
    assert.equal(calibrationChoosesNozzle(model), false)
    assert.deepEqual(resolveCalibrationNozzle({ model, status: null, amsId: 0, slotId: 0 }), { ok: true, nozzle: null })
  }
  assert.equal(reasonKey(resolveCalibrationNozzle({ model: 'P1S', status: null, amsId: 0, slotId: 0, choice: { extruderId: 1, hotendAddress: null } })), 'error.calibration.nozzle-missing')
})

test('the AMS a slot belongs to decides the extruder on a printer with two', () => {
  for (const model of ['H2D', 'H2DPRO', 'X2D']) {
    assert.deepEqual(resolveCalibrationNozzle({ model, status: twoNozzles, amsId: 1, slotId: 2 }), {
      ok: true,
      nozzle: { extruderId: 1, hotendAddress: null, diameter: '0.6', flow: 'high', slicedFlow: null, typeCode: 'HH01' }
    })
  }
  const right = resolveCalibrationNozzle({ model: 'H2D', status: twoNozzles, amsId: 0, slotId: 0, choice: { extruderId: 0, hotendAddress: null } })
  assert.equal(right.ok && right.nozzle?.diameter, '0.4')
})

test('a pick the slot does not feed is refused, never redirected', () => {
  const wrongSide = resolveCalibrationNozzle({ model: 'H2D', status: twoNozzles, amsId: 0, slotId: 0, choice: { extruderId: 1, hotendAddress: null } })
  assert.equal(reasonKey(wrongSide), 'error.calibration.nozzle-slot-mismatch')
  const wrongHotend = resolveCalibrationNozzle({ model: 'H3C', status: directRack, amsId: 32, slotId: 0, choice: { extruderId: 0, hotendAddress: 2 } })
  assert.equal(reasonKey(wrongHotend), 'error.calibration.nozzle-slot-mismatch')
})

test('what the printer does not say for certain is refused with its reason', () => {
  assert.equal(reasonKey(resolveCalibrationNozzle({ model: 'H2D', status: null, amsId: 0, slotId: 0 })), 'error.calibration.nozzle-not-reported')
  assert.equal(reasonKey(resolveCalibrationNozzle({ model: 'H2D', status: twoNozzles, amsId: 2, slotId: 0 })), 'error.calibration.nozzle-track-switch')
  assert.equal(reasonKey(resolveCalibrationNozzle({ model: 'H2D', status: twoNozzles, amsId: 3, slotId: 0 })), 'error.calibration.nozzle-slot-unknown')
  assert.equal(reasonKey(resolveCalibrationNozzle({ model: 'H2D', status: { ...twoNozzles!, nozzles: [] }, amsId: 0, slotId: 0 })), 'error.calibration.nozzle-missing')
  // An H3C whose report carries no rack yet.
  assert.equal(reasonKey(resolveCalibrationNozzle({ model: 'H3C', status: twoNozzles, amsId: 0, slotId: 0 })), 'error.calibration.nozzle-not-reported')
})

/** The `twoNozzles` printer as an H2C whose right side holds these hotends: the first mounted, the rest parked. */
function swapRack(...right: Array<Record<string, unknown>>): NozzleStatus {
  return {
    ...twoNozzles!,
    nozzleRack: {
      layout: 'ab',
      status: 'idle',
      nozzles: [
        { nozzleId: 1, onRack: false, address: null, present: true, diameter: '0.6', flow: 'high' },
        ...right.map((hotend, index) => ({ nozzleId: index, onRack: index > 0, address: null, present: true, diameter: '0.4', flow: 'standard', ...hotend }))
      ]
    }
  } as unknown as NozzleStatus
}

/** What resolving the H2C's right side gives: the filed flow, the sliced flow and the notices. */
function resolveRightSide(status: NozzleStatus) {
  const resolved = resolveCalibrationNozzle({ model: 'H2C', status, amsId: 0, slotId: 0 })
  assert.ok(resolved.ok && resolved.nozzle, reasonKey(resolved) ?? '')
  assert.equal(resolved.nozzle.extruderId, 0)
  return { flow: resolved.nozzle.flow, sliced: calibrationSliceFlow(resolved.nozzle), notices: resolved.notices?.map((notice) => notice.key) }
}

test('the H2C calibrates both sides, and says the printer picks the hotend on the right', () => {
  const left = resolveCalibrationNozzle({ model: 'H2C', status: swapRack({}), amsId: 1, slotId: 0 })
  assert.deepEqual(left.ok && [left.nozzle?.extruderId, left.nozzle?.flow, left.notices], [1, 'high', undefined])

  assert.deepEqual(resolveRightSide(swapRack({}, {})), { flow: 'standard', sliced: 'standard', notices: ['calibration.nozzle-notice.printer-picks-hotend'] })
  // Another size in the rack is not a candidate for a 0.4 mm test.
  assert.equal(resolveRightSide(swapRack({}, { diameter: '0.6', flow: 'high' })).flow, 'standard')
})

test('an H2C whose hotends differ in flow is not filed under one of them', () => {
  const notices = ['calibration.nozzle-notice.printer-picks-hotend', 'calibration.nozzle-notice.hotend-flows-differ']
  assert.deepEqual(resolveRightSide(swapRack({ flow: 'high' }, {})), { flow: null, sliced: 'standard', notices })
  // With no standard hotend to print a standard slice, it is sliced for a type the rack has.
  assert.deepEqual(resolveRightSide(swapRack({ flow: 'high' }, { flow: 'tpu-high' })), { flow: null, sliced: 'high', notices })
  // One hotend of unknown flow leaves the same doubt.
  assert.deepEqual(resolveRightSide(swapRack({}, { flow: null })).flow, null)
  assert.equal(reasonKey(resolveCalibrationNozzle({ model: 'H2C', status: swapRack({ infoReliable: false }), amsId: 0, slotId: 0 })), 'error.calibration.nozzle-distrusted')
})

test('a size the printer leaves out comes from the one saved on it, never the other side', () => {
  const silent = { ...twoNozzles!, nozzles: [{ extruderId: 0, diameter: null, flow: null, typeCode: null }, twoNozzles!.nozzles[1]] } as NozzleStatus
  const resolve = (savedNozzleDiameters?: Array<{ extruderId: number; diameter: string | null }>) =>
    resolveCalibrationNozzle({ model: 'H2D', status: silent, amsId: 0, slotId: 0, savedNozzleDiameters })
  const saved = resolve([{ extruderId: 0, diameter: '0.4' }])
  assert.deepEqual(saved.ok && [saved.nozzle?.diameter, saved.nozzle?.flow, saved.notices?.[0]?.key], ['0.4', null, 'calibration.nozzle-notice.flow-not-reported'])
  assert.equal(reasonKey(resolve([{ extruderId: 1, diameter: '0.6' }])), 'error.calibration.nozzle-size-unknown')
  // What the printer does report always wins over the saved size.
  const reported = resolveCalibrationNozzle({ model: 'H2D', status: silent, amsId: 1, slotId: 0, savedNozzleDiameters: [{ extruderId: 1, diameter: '0.4' }] })
  assert.equal(reported.ok && reported.nozzle?.diameter, '0.6')
})

test('on a direct-feed rack the slot names its own hotend, wherever that hotend is', () => {
  for (const model of ['H3C', 'P3C']) {
    assert.deepEqual(resolveCalibrationNozzle({ model, status: directRack, amsId: 32, slotId: 2 }), {
      ok: true,
      nozzle: { extruderId: 0, hotendAddress: 2, diameter: '0.6', flow: 'high', slicedFlow: null, typeCode: 'HH01' }
    })
  }
  // The external spool of hotend 1.
  const external = resolveCalibrationNozzle({ model: 'H3C', status: directRack, amsId: 255, slotId: 0 })
  assert.equal(external.ok && external.nozzle?.hotendAddress, 0)
})

test('a rack slot with no hotend, an unknown size, an odd size, or an AMS beside the rack is refused', () => {
  assert.equal(reasonKey(resolveCalibrationNozzle({ model: 'H3C', status: directRack, amsId: 32, slotId: 1 })), 'error.calibration.nozzle-missing')
  assert.equal(reasonKey(resolveCalibrationNozzle({ model: 'H3C', status: directRack, amsId: 32, slotId: 4 })), 'error.calibration.nozzle-size-unknown')
  assert.equal(reasonKey(resolveCalibrationNozzle({ model: 'H3C', status: directRack, amsId: 32, slotId: 3 })), 'error.calibration.nozzle-size-unsupported')
  assert.equal(reasonKey(resolveCalibrationNozzle({ model: 'H3C', status: directRack, amsId: 0, slotId: 0 })), 'error.calibration.nozzle-slot-unknown')
})

/** `directRack` with the hotend at one position changed. */
function rackWith(address: number, change: Record<string, unknown>): NozzleStatus {
  const rack = directRack!.nozzleRack!
  return { ...directRack!, nozzleRack: { ...rack, nozzles: rack.nozzles.map((slot) => slot.address === address ? { ...slot, ...change } : slot) } } as NozzleStatus
}

test('a rack hotend of unknown flow, or one the printer does not vouch for, is refused before slicing', () => {
  const refusal = (change: Record<string, unknown>) => reasonKey(resolveCalibrationNozzle({ model: 'H3C', status: rackWith(2, change), amsId: 32, slotId: 2 }))
  assert.equal(refusal({ flow: null }), 'error.calibration.nozzle-flow-unknown')
  assert.equal(refusal({ infoReliable: false }), 'error.calibration.nozzle-distrusted')
  assert.equal(refusal({ health: 'abnormal' }), 'error.calibration.nozzle-distrusted')
  // Saying nothing about health is not saying it is unhealthy.
  assert.equal(refusal({ infoReliable: null, health: null }), null)
})

test('a mounted hotend that reports no position belongs to the slot feeding it', () => {
  const resolve = (feedingSlot: { amsId: number; slotId: number } | null) =>
    resolveCalibrationNozzle({ model: 'H3C', status: rackWith(0, { address: null, feedingSlot }), amsId: 32, slotId: 0 })
  const placed = resolve({ amsId: 32, slotId: 0 })
  assert.deepEqual(placed.ok && [placed.nozzle?.hotendAddress, placed.nozzle?.diameter], [0, '0.4'])
  assert.equal(reasonKey(resolve({ amsId: 32, slotId: 1 })), 'error.calibration.nozzle-missing')
  assert.equal(reasonKey(resolve(null)), 'error.calibration.nozzle-missing')
})

test('a rack that cannot print for now is said while preparing, not refused', () => {
  const notices = (status: NozzleStatus) => {
    const resolved = resolveCalibrationNozzle({ model: 'H3C', status, amsId: 32, slotId: 2 })
    assert.ok(resolved.ok)
    return resolved.notices?.map((notice) => notice.key)
  }
  const calibrated = (positions: number[]) => {
    return { ...directRack!, nozzleRack: { ...directRack!.nozzleRack!, dockingCalibratedPositions: positions } } as NozzleStatus
  }
  assert.equal(notices(calibrated([0, 2])), undefined)
  assert.deepEqual(notices(calibrated([])), ['error.print.rack-docking-not-calibrated'])
  assert.deepEqual(notices(calibrated([0])), ['error.print.slot-hotend-not-calibrated'])
  // A tool off its holder stops every slot, not only its own.
  assert.deepEqual(notices(rackWith(3, { present: false, presenceReported: true, toolConnected: true })), ['error.print.rack-tool-detached'])
})

test('an AMS beside the rack counts once the printer says which hotend it is attached to', () => {
  const rack = directRack!.nozzleRack!
  const attached = {
    ...directRack!,
    nozzleRack: { ...rack, nozzles: rack.nozzles.map((slot) => slot.address === 2 ? { ...slot, boundAmsIds: [0] } : slot) }
  } as NozzleStatus
  const resolved = resolveCalibrationNozzle({ model: 'H3C', status: attached, amsId: 0, slotId: 1 })
  assert.equal(resolved.ok && resolved.nozzle?.hotendAddress, 2)
})

test('a busy or offline printer, or a moving rack, cannot take a nozzle calibration', () => {
  const idle = { online: true, stage: 'idle', nozzleRack: directRack!.nozzleRack } as unknown as PrinterStatus
  assert.equal(calibrationNozzlePrinterBusyReason(idle), null)
  assert.equal(calibrationNozzlePrinterBusyReason(null)?.key, 'error.calibration.printer-must-online-idle')
  assert.equal(calibrationNozzlePrinterBusyReason({ ...idle, online: false })?.key, 'error.calibration.printer-must-online-idle')
  assert.equal(calibrationNozzlePrinterBusyReason({ ...idle, stage: 'printing' })?.key, 'error.calibration.printer-must-online-idle')
  // `SLICING` and a stage never reported both read as unknown, and either may be a job.
  for (const over of [{ stage: 'unknown' }, { stage: 'paused' }, { stage: 'printing', gcodeFile: 'auto_cali_for_user.gcode', subStage: '13' }]) {
    assert.equal(calibrationNozzlePrinterBusyReason({ ...idle, ...over } as PrinterStatus)?.key, 'error.calibration.printer-must-online-idle', JSON.stringify(over))
  }
  for (const stage of ['finished', 'failed'] as const) assert.equal(calibrationNozzlePrinterBusyReason({ ...idle, stage }), null)
  for (const subStage of ['-1', '255', '13']) {
    const calibrated = { ...idle, stage: 'finished', gcodeFile: 'auto_cali_for_user.gcode', subStage } as PrinterStatus
    assert.equal(calibrationNozzlePrinterBusyReason(calibrated), null, `a self-calibration that ended, stage code ${subStage}`)
  }
  for (const rack of [{ job: 1 }, { readingCount: 2 }, { status: 'unknown' }]) {
    const busy = { ...idle, nozzleRack: { ...idle.nozzleRack!, status: 'idle', ...rack } } as unknown as PrinterStatus
    assert.equal(calibrationNozzlePrinterBusyReason(busy)?.key, 'printer.action-blocked.wait-nozzle-rack-finish-current-operation', JSON.stringify(rack))
  }
  const moving = { ...idle, nozzleRack: { ...idle.nozzleRack!, status: 'picking' } } as unknown as PrinterStatus
  assert.equal(calibrationNozzlePrinterBusyReason(moving)?.key, 'printer.action-blocked.wait-nozzle-rack-finish-current-operation')
})

test('the printer-measured pressure advance stays on the X1 family', () => {
  for (const model of ['H2D', 'H2DPRO', 'H2C', 'X2D', 'H3C', 'P3C']) assert.equal(supportsAutomaticPressureAdvance(model), false)
})

test('a slot that feeds a cutter, pen, laser or fan cannot be calibrated', () => {
  assert.equal(resolveCalibrationNozzle({ model: 'H3C', status: directRack!, amsId: 32, slotId: 12 }).ok, false, 'a slot the unit does not have')
  for (const tool of ['cutter', 'pen', 'laser', 'fan', 'other'] as const) {
    const status = { ...directRack!, nozzleRack: { ...directRack!.nozzleRack!, nozzles: directRack!.nozzleRack!.nozzles.map((slot) => ({ ...slot, tool })) } } as NozzleStatus
    const resolved = resolveCalibrationNozzle({ model: 'H3C', status, amsId: 32, slotId: 2 })
    assert.equal(resolved.ok, false)
    assert.equal(!resolved.ok && resolved.reason.key, 'printer.action-blocked.position-holds-tool', tool)
  }
})
