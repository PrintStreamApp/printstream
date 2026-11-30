import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  MAIN_NOZZLE_ID,
  fileNozzleLayout,
  printsOnRightNozzleOnly,
  resolveFilamentPrintNozzleId,
  trayBreaksRightNozzleRule,
  withPrintNozzleIds
} from './filament-print-nozzle.js'
import { evaluateQueueItemForPrinter, evaluateQueueMatch, type QueueItemPlacement } from './print-queue.js'
import { extractProjectExtruderCount } from './three-mf/index-parser.js'
import type { PrinterStatus } from './printer.js'

test('the file layout comes from the extruder count, else the model list, else unknown', () => {
  assert.equal(fileNozzleLayout({ projectExtruderCount: 1 }), 'single')
  assert.equal(fileNozzleLayout({ projectExtruderCount: 2, compatiblePrinterModels: ['P1S'] }), 'multi')
  assert.equal(fileNozzleLayout({ projectExtruderCount: null, compatiblePrinterModels: ['P1S', 'X1C'] }), 'single')
  assert.equal(fileNozzleLayout({ compatiblePrinterModels: ['X2D'] }), 'multi')
  assert.equal(fileNozzleLayout({ compatiblePrinterModels: [] }), 'unknown')
  assert.equal(fileNozzleLayout({}), 'unknown')
})

test('only a single-nozzle file on a dual-nozzle model is restricted, H2C included', () => {
  for (const model of ['H2D', 'H2DPRO', 'X2D', 'H2C']) assert.equal(printsOnRightNozzleOnly('single', model), true, model)
  for (const model of ['P1S', 'X1C', 'A1', 'H2S', 'unknown']) assert.equal(printsOnRightNozzleOnly('single', model), false, model)
  assert.equal(printsOnRightNozzleOnly('multi', 'X2D'), false)
  assert.equal(printsOnRightNozzleOnly('unknown', 'X2D'), false)
})

test('a declared binding always wins, and an unbound dual-nozzle filament stays unbound', () => {
  assert.equal(resolveFilamentPrintNozzleId(1, 'single', 'X2D'), 1)
  assert.equal(resolveFilamentPrintNozzleId(null, 'single', 'X2D'), MAIN_NOZZLE_ID)
  // The parser leaves a head-switching filament null on purpose; it must not become "right".
  assert.equal(resolveFilamentPrintNozzleId(null, 'multi', 'X2D'), null)
  assert.equal(resolveFilamentPrintNozzleId(null, 'single', 'P1S'), null)
})

test('withPrintNozzleIds returns the same array when nothing changes', () => {
  const filaments = [{ id: 1, nozzleId: null }]
  assert.equal(withPrintNozzleIds(filaments, 'single', 'P1S'), filaments)
  assert.deepEqual(withPrintNozzleIds(filaments, 'single', 'H2D'), [{ id: 1, nozzleId: MAIN_NOZZLE_ID }])
})

test('only a tray known to feed the left nozzle breaks the rule', () => {
  assert.equal(trayBreaksRightNozzleRule(1), true)
  assert.equal(trayBreaksRightNozzleRule(0), false)
  assert.equal(trayBreaksRightNozzleRule(null), false)
})

test('the extruder count is the length of nozzle_diameter, and unknown without it', () => {
  assert.equal(extractProjectExtruderCount(JSON.stringify({ nozzle_diameter: ['0.4'] })), 1)
  assert.equal(extractProjectExtruderCount(JSON.stringify({ nozzle_diameter: ['0.4', '0.4'] })), 2)
  assert.equal(extractProjectExtruderCount(JSON.stringify({})), null)
  assert.equal(extractProjectExtruderCount(null), null)
  assert.equal(extractProjectExtruderCount('not json'), null)
})

/** An X2D-like status: left AMS 2 Pro (tray 0, nozzle 1) with white PLA, right AMS HT (tray 128, nozzle 0) with white PLA. */
function dualNozzleStatus(): PrinterStatus {
  return {
    online: true,
    stage: 'idle',
    externalSpools: [],
    ams: [
      { unitId: 0, type: 'ams-2-pro', nozzleId: 1, slots: [{ slot: 0, filamentType: 'PLA', color: '#FFFFFF', remainPercent: 100, trayUuid: null }] },
      { unitId: 128, type: 'ams-ht', nozzleId: 0, slots: [{ slot: 0, filamentType: 'PLA', color: '#FFFFFF', remainPercent: 100, trayUuid: null }] }
    ]
  } as unknown as PrinterStatus
}

test('the auto suggestion for a single-nozzle file picks the right-side tray, not the lower left index', () => {
  const required = [{ id: 1, filamentType: 'PLA', color: '#FFFFFF', nozzleId: null }]
  const slots = [
    { trayIndex: 0, filamentType: 'PLA', color: '#FFFFFF', remainPercent: 100, occupied: true, nozzleId: 1 },
    { trayIndex: 128, filamentType: 'PLA', color: '#FFFFFF', remainPercent: 100, occupied: true, nozzleId: 0 }
  ]
  // Unresolved, the lowest tray index wins: the left AMS, which is the reported bug.
  assert.deepEqual(evaluateQueueMatch(required, slots, { allowTypeOnlyMatch: false }).amsMapping, [0])
  // Resolved for the X2D, only the right side is eligible.
  assert.deepEqual(
    evaluateQueueMatch(withPrintNozzleIds(required, 'single', 'X2D'), slots, { allowTypeOnlyMatch: false }).amsMapping,
    [128]
  )
  // With only the left side loaded there is no match at all rather than a wrong one.
  const leftOnly = evaluateQueueMatch(withPrintNozzleIds(required, 'single', 'X2D'), slots.slice(0, 1), { allowTypeOnlyMatch: false })
  assert.equal(leftOnly.matched, false)
})

test('the queue matcher places a single-nozzle file on the right side of a dual-nozzle printer', () => {
  const placement: QueueItemPlacement = {
    targetKind: 'any',
    targetPrinterId: null,
    targetModel: null,
    requiredFilaments: [{ id: 1, filamentType: 'PLA', color: '#FFFFFF' }],
    // No model list (so the model check does not block), but the index says one extruder.
    compatibleModels: [],
    projectExtruderCount: 1
  }
  const evaluation = evaluateQueueItemForPrinter(placement, { printerId: 'x2d', model: 'X2D', status: dualNozzleStatus() }, { allowTypeOnlyMatch: false })
  assert.equal(evaluation.eligible, true)
  assert.deepEqual(evaluation.amsMapping, [128])

  // An X2D-sliced file (two extruders) keeps the plain lowest-index pick: unchanged behaviour.
  const dual = evaluateQueueItemForPrinter({ ...placement, projectExtruderCount: 2 }, { printerId: 'x2d', model: 'X2D', status: dualNozzleStatus() }, { allowTypeOnlyMatch: false })
  assert.deepEqual(dual.amsMapping, [0])
})
