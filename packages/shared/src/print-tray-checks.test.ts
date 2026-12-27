import assert from 'node:assert/strict'
import { test } from 'node:test'
import { renderText } from './messages/catalogs.js'
import { findPrintTrayIssues, printTrayIssueText } from './print-tray-checks.js'
import { evaluateQueueMatch, evaluateQueuePlacementConstraints, loadedSlotsFromStatus } from './print-queue.js'
import type { NozzleRackSlot, PrinterStatus } from './printer-contracts.js'

const hotend = (address: number, over: Partial<NozzleRackSlot> = {}) => ({
  nozzleId: address, onRack: true, address, present: true, presenceReported: true, health: 'normal', infoReliable: true,
  diameter: '0.4', flow: 'standard', ...over
}) as unknown as NozzleRackSlot

const slot = (index: number) => ({ slot: index, occupied: true, filamentType: 'PLA', color: '#FF0000', colors: ['#FF0000'], remainPercent: null, trayUuid: null, trayInfoIdx: null, trayName: null })

/** An H3C: hotends 1 and 2 fitted, 3 reported empty, 4 a pen, nothing listed beyond; external holders of hotends 1 and 4. */
function h3c(over: Record<string, unknown> = {}, nozzles = [hotend(0, { onRack: false }), hotend(1), hotend(2, { present: false }), hotend(3, { tool: 'pen' })]): PrinterStatus {
  return {
    online: true,
    nozzleRack: { layout: 'direct', nozzles },
    ams: [{ unitId: 32, type: 'ams-3h', nozzleId: null, slots: [0, 1, 2, 3, 4].map(slot) }],
    externalSpools: [{ amsId: 255, colors: [] }, { amsId: 252, colors: [] }], nozzles: [], ...over
  } as unknown as PrinterStatus
}

const issues = (status: PrinterStatus | undefined, amsMapping: number[] | undefined, over: Partial<Parameters<typeof findPrintTrayIssues>[0]> = {}) =>
  findPrintTrayIssues({ printerModel: 'H3C', status, amsMapping, plateFilaments: [{ id: 1 }], needsMapping: true, ...over }).map((issue) => issue.kind)

test('on a rack every used filament needs a slot with a hotend in it', () => {
  assert.deepEqual(issues(h3c(), [28]), [])
  assert.deepEqual(issues(h3c(), [255]), [])
  assert.deepEqual(issues(h3c(), [30]), ['hotendMissing'])
  assert.deepEqual(issues(h3c(), [31]), ['notAHotend'])
  assert.deepEqual(issues(h3c(), [252]), ['notAHotend'])
  assert.deepEqual(issues(h3c(), [32]), ['hotendMissing'], 'a position the printer leaves out of its list')
  assert.deepEqual(issues(h3c(), undefined), ['unmapped'])
  assert.deepEqual(issues(h3c(), [-1]), ['unmapped'])
  assert.deepEqual(issues(h3c(), [28, -1], { plateFilaments: [{ id: 1 }, { id: 2 }] }), ['unmapped'])
  assert.deepEqual(issues(h3c(), [28, 250], { plateFilaments: [{ id: 1 }] }), [], 'a filament the plate does not use says nothing')
})

test('a hotend that is there but not vouched for, or not placed, never refuses', () => {
  const shaky = hotend(0, { health: 'abnormal', infoReliable: false })
  assert.deepEqual(issues(h3c({}, [shaky]), [28]), [])
  // No presence list: an unlisted position says nothing.
  assert.deepEqual(issues(h3c({}, [hotend(0, { presenceReported: undefined })]), [29]), [])
  // The hotend on the toolhead has not said where it belongs, so it may be the one that looks missing.
  assert.deepEqual(issues(h3c({}, [hotend(0, { onRack: false, address: null }), hotend(1)]), [30]), [])
  // The mounted hotend and the place it left share a position; the one that is there counts.
  assert.deepEqual(issues(h3c({}, [hotend(1, { present: false }), hotend(1, { onRack: false, nozzleId: 0 })]), [29]), [])
})

test('a tool off its holder stops every print on the rack, used or not', () => {
  const detached = (over: Partial<NozzleRackSlot> = {}) => hotend(6, { tool: 'cutter', present: false, toolConnected: true, ...over })
  const withTool = (...tools: NozzleRackSlot[]) => h3c({}, [hotend(0), hotend(1), ...tools])
  assert.deepEqual(issues(withTool(detached()), [28]), ['toolDetached'])
  assert.deepEqual(issues(withTool(detached({ address: 1, tool: 'nozzle' }), ), [28]), ['toolDetached'])
  // An ordinary empty position, and anything the printer does not report, stops nothing.
  for (const over of [{ toolConnected: false }, { toolConnected: null }, { toolConnected: undefined }, { presenceReported: undefined }]) {
    assert.deepEqual(issues(withTool(detached(over)), [28]), [], JSON.stringify(over))
  }
  // The hotend on the toolhead left its place on purpose, or has not said which place that is.
  assert.deepEqual(issues(withTool(detached(), hotend(6, { nozzleId: 0, onRack: false })), [28]), [])
  assert.deepEqual(issues(withTool(detached(), hotend(0, { onRack: false, address: null })), [28]), [])
  // The chosen slot's own hotend is named once.
  assert.deepEqual(issues(h3c({}, [hotend(0), hotend(2, { present: false, toolConnected: true })]), [30]), ['hotendMissing'])
  const h2c = h3c({ ams: [{ unitId: 0, type: 'ams', slots: [slot(0)] }] }, [hotend(0), detached()])
  Object.assign(h2c.nozzleRack!, { layout: 'ab', dockingCalibratedPositions: [] })
  assert.deepEqual(issues(h2c, [0], { printerModel: 'H2C' }), [], 'the H2C is left as it was')
})

test('a rack with no docking calibration stops a print only when the printer says so', () => {
  const calibrated = (dockingCalibratedPositions: number[] | null | undefined, over: Record<string, unknown> = {}) => {
    const status = h3c(over)
    Object.assign(status.nozzleRack!, { dockingCalibratedPositions })
    return issues(status, [28])
  }
  assert.deepEqual(calibrated([]), ['dockingNotCalibrated'])
  for (const value of [[0], null, undefined]) assert.deepEqual(calibrated(value), [], String(value))
  assert.deepEqual(calibrated([], { online: false }), [])
  // One position without it takes its own slot out, and leaves the others.
  assert.deepEqual(calibrated([1]), ['positionNotCalibrated'])
  assert.deepEqual(calibrated([1], { online: false }), [])
})

test('the queue does not send jobs to a rack that refuses them all, and says why', () => {
  const place = (status: PrinterStatus) => evaluateQueuePlacementConstraints(
    { targetKind: 'any', compatibleModels: [], requiredFilaments: [] } as unknown as Parameters<typeof evaluateQueuePlacementConstraints>[0],
    { printerId: 'p', model: 'H3C', status: { ...status, stage: 'idle' } } as unknown as Parameters<typeof evaluateQueuePlacementConstraints>[1]
  )
  assert.equal(place(h3c()).eligible, true)
  const detached = place(h3c({}, [hotend(0), hotend(6, { present: false, toolConnected: true })]))
  assert.equal(detached.eligible, false)
  assert.match(renderText('en-US', detached.reason!), /position 7 of the rack is detached/)
})

test('a slot the printer does not report is refused, and only new kinds of slot on an older printer', () => {
  assert.deepEqual(issues(h3c(), [250]), ['notReported'])
  assert.deepEqual(issues(h3c(), [5]), ['notReported'])
  assert.deepEqual(issues(h3c({ online: false }), [250]), [], 'an offline printer has nothing to compare with')
  assert.deepEqual(issues(undefined, undefined), ['unmapped'], 'the model alone says the slot decides the hotend')

  const x1c = { online: true, nozzleRack: null, nozzles: [], ams: [{ unitId: 0, type: 'ams', slots: [0, 1, 2, 3].map(slot) }], externalSpools: [{ amsId: 255 }] } as unknown as PrinterStatus
  const older = (amsMapping: number[] | undefined) => issues(x1c, amsMapping, { printerModel: 'X1C' })
  assert.deepEqual(older([250]), ['notReported'])
  assert.deepEqual(older([29]), ['notReported'])
  // Everything accepted before stays accepted: an AMS that is not reported just now, either external id
  // on a printer with one holder, AMS Lite Mixed, AMS HT, and no mapping at all.
  for (const mapping of [[0], [5], [15], [24], [128], [254], [255], [-1], undefined]) assert.deepEqual(older(mapping), [], JSON.stringify(mapping))
})

test('a file that lists no filaments is judged on the slots it was sent with', () => {
  const unread = { plateFilaments: null }
  assert.deepEqual(issues(h3c(), undefined, unread), ['unmapped'])
  assert.deepEqual(issues(h3c(), undefined, { ...unread, needsMapping: false }), [], 'plain G-code needs none')
  assert.deepEqual(issues(h3c(), [250], { ...unread, needsMapping: false }), ['notReported'])
  assert.deepEqual(issues(h3c(), [0, 28], unread), [], 'the dialogs write 0 for a filament the plate does not use')
})

test('each refusal names the filament or the hotend the user can act on', () => {
  const sentence = (amsMapping: number[]) => {
    const [issue] = findPrintTrayIssues({ printerModel: 'H3C', status: h3c(), amsMapping, plateFilaments: [{ id: 1 }], needsMapping: true })
    return renderText('en-US', printTrayIssueText(issue!))
  }
  assert.match(sentence([30]), /^Hotend 3 is not in the printer/)
  assert.match(sentence([31]), /^Position 4 of the rack/)
  assert.match(sentence([250]), /filament 1/)
  assert.match(sentence([-1]), /^Filament 1 has no slot/)
})

test('the automatic spool choice never picks a slot with no hotend', () => {
  const only = (index: number) => evaluateQueueMatch(
    [{ id: 1, filamentType: 'PLA', color: '#FF0000' }],
    loadedSlotsFromStatus(h3c()).filter((entry) => entry.trayIndex === 28 + index),
    { allowTypeOnlyMatch: false }
  ).matched
  assert.equal(only(1), true)
  assert.equal(only(2), false, 'its hotend is missing')
  assert.equal(only(3), false, 'a pen sits there')
})
