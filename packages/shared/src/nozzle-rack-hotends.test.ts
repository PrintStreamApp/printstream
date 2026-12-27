/**
 * The rack rules added for printing from, and looking after, an H3C or P3C's hotends. Every status
 * here is built from BambuStudio 2.9's parsers, not captured from a printer.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { filamentWeightSlotId, getFilamentWeightEditAvailability, initialFilamentWeight } from './filament-weight.js'
import { renderText } from './messages/catalogs.js'
import {
  findPrintNozzleDiameterIssues,
  printerExternalSpoolLabelText,
  rackAddressFedByTray,
  rackHotendFedByTray,
  slotHasPressureAdvanceNozzle,
  staleNozzleRack
} from './nozzle-rack.js'
import { getNozzleRackHotendMoveAvailability, getNozzleRackHotendReadAvailability } from './nozzle-rack-hotend-actions.js'
import { findRackPrintAdvisories, rackPrintAdvisoryText } from './nozzle-rack-print-advisories.js'
import { evaluateQueueMatch, loadedSlotsFromStatus } from './print-queue.js'
import { getPrintStartAvailability, getStopFilamentChangeAvailability } from './printer-actions.js'
import type { NozzleRackSlot, PrinterStatus } from './printer-contracts.js'

/** A hotend the printer fully vouches for. */
function hotend(address: number, over: Partial<NozzleRackSlot> = {}): NozzleRackSlot {
  return {
    nozzleId: address, onRack: true, address, present: true, diameter: '0.4', typeCode: 'HS01', material: 'hardened-steel',
    flow: 'standard', wear: null, loadedFilamentColor: null, presenceReported: true, toolConnected: true, health: 'normal',
    infoReliable: true, filamentAtInlet: false, filamentEngagement: 'none', feedingSlot: null, boundAmsIds: [], ...over
  }
}

const tray = (slot: number, filamentType = 'PLA') => ({
  slot, occupied: true, trayInfoIdx: 'GFA00', trayUuid: null, trayName: null, filamentType, color: '#FF0000', colors: ['#FF0000'],
  remainPercent: null, materialIdentity: null, active: false
})

/**
 * An H3C: hotend 1 mounted, hotends 2 and 3 parked (3 is 0.6 mm and has an AMS attached), position 4
 * reported empty. The built-in AMS has spools in slots 1 to 4, the attached AMS one spool.
 */
function h3c(over: Record<string, unknown> = {}, nozzles?: NozzleRackSlot[]): PrinterStatus {
  return {
    online: true, stage: 'idle', filamentChange: { currentStepIndex: null, currentStepLabel: null, steps: [] },
    nozzleRack: {
      layout: 'direct', status: 'idle', position: 'unknown', replacingFromNozzleId: null, replacingToNozzleId: null, readingCount: 0, job: 0,
      nozzles: nozzles ?? [
        hotend(0, { onRack: false, nozzleId: 0 }),
        hotend(1),
        hotend(2, { diameter: '0.6', boundAmsIds: [0] }),
        hotend(3, { present: false })
      ]
    },
    ams: [
      { unitId: 32, type: 'ams-3h', nozzleId: null, switchInput: null, slots: [tray(0), tray(1), tray(2), tray(3)] },
      { unitId: 0, type: 'ams', nozzleId: null, switchInput: null, slots: [tray(0)] }
    ],
    externalSpools: [], nozzles: [], filamentTrackSwitch: null, amsSettings: { autoRefill: false }, ...over
  } as unknown as PrinterStatus
}

test('an AMS attached beside the rack feeds the hotend that lists it', () => {
  assert.equal(rackAddressFedByTray(h3c(), 0), 2, 'unit 0 is attached to hotend 3')
  assert.equal(rackHotendFedByTray(h3c(), 0)?.diameter, '0.6')
  assert.equal(rackAddressFedByTray(h3c(), 4), null, 'a unit no hotend lists stays unplaced')
  assert.equal(rackAddressFedByTray(h3c(), 28 + 1), 1, 'a built-in slot keeps its own hotend')

  // A plate sliced for 0.4 mm now fails the size check from the attached AMS, as from a built-in slot.
  const issues = findPrintNozzleDiameterIssues({
    status: h3c(), savedNozzleDiameters: [], plateFilaments: [{ id: 1 }], plateNozzleSizes: ['0.4'], amsMapping: [0]
  })
  assert.deepEqual(issues, [{ extruderId: 0, hotendAddress: 2, requiredDiameter: '0.4', selectedDiameter: '0.6' }])
})

test('pressure advance is offered only where the slot has a known hotend', () => {
  assert.equal(slotHasPressureAdvanceNozzle(h3c(), 28), true)
  assert.equal(slotHasPressureAdvanceNozzle(h3c(), 0), true, 'the attached AMS names its hotend')
  assert.equal(slotHasPressureAdvanceNozzle(h3c(), 4), false, 'an AMS no hotend lists has no nozzle to file under')
  assert.equal(slotHasPressureAdvanceNozzle(h3c(), 28 + 3), false, 'an empty position')
  assert.equal(slotHasPressureAdvanceNozzle({ nozzleRack: null }, 0), true, 'printers without such a rack are unaffected')
})

test('a rack names its external spool holders by hotend, even when it reports only two', () => {
  const twoHolders = { nozzleRack: { layout: 'direct' as const }, externalSpools: [{}, {}] }
  assert.equal(renderText('en-US', printerExternalSpoolLabelText(twoHolders, 255)), 'Ext-1')
  assert.equal(renderText('en-US', printerExternalSpoolLabelText(twoHolders, 247)), 'Ext-9')
  // A dual-nozzle printer keeps left and right.
  const dualNozzle = { nozzleRack: null, externalSpools: [{}, {}] }
  assert.equal(renderText('en-US', printerExternalSpoolLabelText(dualNozzle, 255)), 'Ext-R')
  assert.equal(renderText('en-US', printerExternalSpoolLabelText(dualNozzle, 254)), 'Ext-L')
})

test('the automatic choice skips a slot whose hotend is another size', () => {
  const status = h3c()
  status.nozzleRack!.nozzles[0]!.diameter = '0.6'
  const slots = loadedSlotsFromStatus(status)
  const match = (nozzleDiameter: string | null) => evaluateQueueMatch(
    [{ id: 1, filamentType: 'PLA', color: '#FF0000', nozzleDiameter }], slots, { allowTypeOnlyMatch: false }
  ).amsMapping

  assert.deepEqual(match('0.4'), [29], 'slot 1 feeds a 0.6 mm hotend, so slot 2 is chosen')
  assert.deepEqual(match('0.6'), [0], 'the lowest tray whose hotend is 0.6 mm')
  assert.deepEqual(match(null), [0], 'an unknown size narrows nothing')

  // A hotend with no known size keeps its slot eligible, and other printers carry no hotend size.
  status.nozzleRack!.nozzles[0]!.diameter = null
  assert.equal(loadedSlotsFromStatus(status).find((slot) => slot.trayIndex === 28)?.hotendDiameter, undefined)
  assert.equal(loadedSlotsFromStatus(h3c({ nozzleRack: null })).some((slot) => 'hotendDiameter' in slot), false)
})

test('print advice names the hotend and never appears without a report behind it', () => {
  const kinds = (status: PrinterStatus, amsMapping: number[], types: string[] = ['PLA']) => findRackPrintAdvisories({
    status, printerModel: 'H3C', amsMapping, plateFilaments: types.map((filamentType, index) => ({ id: index + 1, filamentType }))
  }).map((advisory) => `${advisory.kind}:${advisory.hotendAddress}`)

  assert.deepEqual(kinds(h3c(), [28]), [])
  assert.deepEqual(kinds(h3c(), [28 + 3]), [], 'a missing hotend is refused, not advised on')
  assert.deepEqual(kinds(h3c({}, [hotend(0, { health: 'abnormal' })]), [28]), ['hotendFault:0'])
  assert.deepEqual(kinds(h3c({}, [hotend(0, { health: 'unknown' })]), [28]), ['hotendUnidentified:0'])
  assert.deepEqual(kinds(h3c({}, [hotend(0, { filamentAtInlet: true, filamentEngagement: 'suspect', feedingSlot: { amsId: 32, slotId: 0 } })]), [28]), ['feedSuspect:0'])

  // Fields the printer never sent say nothing, and neither does a printer without such a rack.
  const silent = hotend(0, { presenceReported: undefined, health: undefined, infoReliable: undefined, filamentAtInlet: undefined, filamentEngagement: undefined })
  assert.deepEqual(kinds(h3c({}, [silent]), [255]), [])
  assert.deepEqual(kinds(h3c({ nozzleRack: null }), [28]), [])
})

test('print advice covers hand feeding, a filament that cannot retract, mixed sources and TPU slip', () => {
  const advise = (status: PrinterStatus, amsMapping: number[], types: string[], printerModel = 'H3C') => findRackPrintAdvisories({
    status, printerModel, amsMapping, plateFilaments: types.map((filamentType, index) => ({ id: index + 1, filamentType }))
  }).map((advisory) => `${advisory.kind}:${advisory.hotendAddress}`)

  // An external spool is pushed in by hand; once it is the one at the inlet there is nothing to say.
  assert.deepEqual(advise(h3c(), [255], ['PLA']), ['notLoaded:0'])
  const loadedFromExternal = h3c({}, [hotend(0, { filamentAtInlet: true, filamentEngagement: 'engaged', feedingSlot: { amsId: 255, slotId: 0 } })])
  assert.deepEqual(advise(loadedFromExternal, [255], ['PLA']), [])
  // The same hotend printed from its built-in slot must first be emptied by hand.
  assert.deepEqual(advise(loadedFromExternal, [28], ['PLA']), ['manualUnload:0'])

  // The built-in AMS and the attached AMS both feeding hotend 3.
  assert.deepEqual(advise(h3c(), [28 + 2, 0], ['PLA', 'PLA']), ['mixedSources:2'])

  // TPU in hotend 6 of an H3C slips only when the print changes hotends.
  const six = h3c({}, [hotend(5), hotend(0)])
  six.ams[0]!.slots.push(tray(5, 'TPU') as never)
  assert.deepEqual(advise(six, [28 + 5, 28], ['TPU', 'PLA']), ['tpuSlip:5'])
  assert.deepEqual(advise(six, [28 + 5], ['TPU']), [])
  assert.deepEqual(advise(six, [28 + 5, 28], ['TPU', 'PLA'], 'P3C'), [], 'the P3C position is 4')
  assert.match(renderText('en-US', rackPrintAdvisoryText({ kind: 'tpuSlip', hotendAddress: 5 })), /hotend 6/)
})

test('a hotend is moved only when the printer reports every state the move relies on', () => {
  const allowed = (status: PrinterStatus, move: 'pick' | 'place', address: number) =>
    getNozzleRackHotendMoveAvailability(status, move, address).allowed

  assert.equal(allowed(h3c(), 'pick', 1), true)
  assert.equal(allowed(h3c(), 'place', 0), true)
  // The holder's connection bit clears once a hotend is mounted, so putting it back cannot need it.
  assert.equal(allowed(h3c({}, [hotend(0, { onRack: false, toolConnected: false }), hotend(1)]), 'place', 0), true)
  assert.equal(allowed(h3c({}, [hotend(0, { onRack: false, health: undefined }), hotend(1)]), 'place', 0), false)
  assert.equal(allowed(h3c(), 'pick', 0), false, 'already on the toolhead')
  assert.equal(allowed(h3c(), 'place', 1), false, 'only the mounted hotend can be put back, in its own position')
  assert.equal(allowed(h3c(), 'pick', 3), false, 'empty position')
  assert.equal(allowed(h3c(), 'pick', 7), false, 'a position the rack does not report')

  assert.equal(allowed(h3c({ online: false }), 'pick', 1), false)
  assert.equal(allowed(h3c({ stage: 'printing' }), 'pick', 1), false)
  // A stage the printer never reported, or one we do not recognise (SLICING), may be a job.
  assert.equal(allowed(h3c({ stage: 'unknown' }), 'pick', 1), false)
  assert.equal(allowed(h3c({ stage: 'finished' }), 'pick', 1), true)
  const calibration = { gcodeFile: '/usr/etc/print/auto_cali_for_user.gcode', subStage: '13' }
  assert.equal(allowed(h3c({ ...calibration, stage: 'printing' }), 'pick', 1), false, 'a calibration')
  assert.equal(allowed(h3c({ ...calibration, stage: 'finished', subStage: '-1' }), 'pick', 1), true, 'one that ended')
  // After a disconnect the rack's activity is unknown until the printer reports it again.
  const reconnected = h3c()
  reconnected.nozzleRack = staleNozzleRack(reconnected.nozzleRack)
  assert.equal(reconnected.nozzleRack?.nozzles.length, 4, 'the hotends stay listed')
  assert.equal(allowed(reconnected, 'pick', 1), false)
  assert.equal(allowed(h3c({ filamentChange: { currentStepIndex: 1, currentStepLabel: 'Heating', steps: [] } }), 'pick', 1), false)
  assert.equal(allowed(null as unknown as PrinterStatus, 'pick', 1), false)
  assert.equal(allowed(h3c({ nozzleRack: null }), 'pick', 1), false)

  const rackStates: Array<Record<string, unknown>> = [
    { status: 'unknown' }, { status: 'pickHotend' }, { readingCount: 1 }, { readingCount: null }, { readingCount: undefined },
    { job: 1 }, { job: null }, { job: undefined }, { layout: 'ab' }
  ]
  for (const rackOver of rackStates) {
    const status = h3c()
    Object.assign(status.nozzleRack!, rackOver)
    assert.equal(allowed(status, 'pick', 1), false, JSON.stringify(rackOver))
  }

  // A missing report is not a good report.
  const unknowns: Array<Partial<NozzleRackSlot>> = [
    { presenceReported: undefined }, { toolConnected: undefined }, { toolConnected: false }, { health: undefined },
    { health: 'abnormal' }, { health: 'unknown' }
  ]
  for (const over of unknowns) {
    assert.equal(allowed(h3c({}, [hotend(0, { onRack: false }), hotend(1, over)]), 'pick', 1), false, JSON.stringify(over))
  }
})

test('a spool load can be stopped only while one runs outside a print', () => {
  const running = { currentStepIndex: 0, currentStepLabel: 'Heating', steps: ['Heating'] }
  const stop = (over: Record<string, unknown>, model = 'H3C') => getStopFilamentChangeAvailability(model, h3c(over)).allowed
  assert.equal(stop({ filamentChange: running }), true)
  assert.equal(stop({}), false, 'nothing is running')
  assert.equal(stop({ filamentChange: running, stage: 'printing' }), false)
  assert.equal(stop({ filamentChange: running, stage: 'paused' }), false)
  assert.equal(stop({ filamentChange: running, online: false }), false)
  assert.equal(getStopFilamentChangeAvailability('H3C', undefined).allowed, false)

  // SLICING and a never-reported stage both read as `unknown`, and Studio counts SLICING as printing.
  assert.equal(stop({ filamentChange: running, stage: 'unknown' }), false)
  // Studio refuses during a calibration. One that ended leaves its file name and a stage code behind.
  const calibration = { filamentChange: running, gcodeFile: '/usr/etc/print/auto_cali_for_user.gcode' }
  assert.equal(stop({ ...calibration, stage: 'printing', subStage: '13' }), false)
  for (const subStage of ['0', '-1', '255', '13']) assert.equal(stop({ ...calibration, stage: 'finished', subStage }), true, subStage)
})

test('Stop is offered only where the firmware or the model says the printer can stop a change', () => {
  const running = { currentStepIndex: 0, currentStepLabel: 'Heating', steps: ['Heating'] }
  const stop = (model: string, over: Record<string, unknown> = {}) =>
    getStopFilamentChangeAvailability(model, h3c({ nozzleRack: null, filamentChange: running, ...over })).allowed

  for (const model of ['X1', 'X1C', 'X1E', 'X2D', 'P2S', 'H2S', 'H2D', 'H2DPRO', 'H2C', 'H3C', 'P3C']) assert.equal(stop(model), true, model)
  // Studio's config leaves these four out, so only the firmware's own flag allows it.
  for (const model of ['P1P', 'P1S', 'A1', 'A1MINI']) {
    assert.equal(stop(model), false, model)
    assert.equal(stop(model, { filamentChangeAbortSupported: false }), false, model)
    assert.equal(stop(model, { filamentChangeAbortSupported: true }), true, model)
  }
  assert.equal(stop('unknown'), false)
})

test('a hotend change a rack reports can be stopped outside a print, and only on a direct rack', () => {
  const rackDoing = (rackOver: Record<string, unknown>, over: Record<string, unknown> = {}) => {
    const status = h3c(over)
    Object.assign(status.nozzleRack!, rackOver)
    return getStopFilamentChangeAvailability('H3C', status).allowed
  }
  assert.equal(rackDoing({ status: 'pickHotend', job: 1 }), true)
  assert.equal(rackDoing({ job: 1 }), true)
  assert.equal(rackDoing({ readingCount: 3 }), true, 'a re-read, whatever the motion state says')
  assert.equal(rackDoing({ status: 'liftHotendRack', job: 0, readingCount: 0 }), false, 'raise, lower and home cannot be stopped')
  assert.equal(rackDoing({ status: 'unknown', job: null, readingCount: null }), false, 'an unreported rack is not a busy one')
  assert.equal(rackDoing({ job: 1 }, { stage: 'printing' }), false, 'a change that belongs to a print')
  assert.equal(rackDoing({ job: 1, layout: 'ab' }), false)
})

test('a print waits while a direct rack re-reads its hotends', () => {
  const reading = (rackOver: Record<string, unknown>) => {
    const status = h3c()
    Object.assign(status.nozzleRack!, rackOver)
    return getPrintStartAvailability(status).allowed
  }
  assert.equal(reading({ readingCount: 3 }), false)
  assert.equal(reading({ readingCount: 0 }), true)
  assert.equal(reading({ readingCount: null }), true, 'a count the printer never sent holds nothing back')
  assert.equal(reading({ readingCount: 3, layout: 'ab' }), true, 'the H2C is left as it was')
})

test('the size of a hotend the printer does not vouch for is unknown, which warns and never refuses', () => {
  const issuesFor = (over: Partial<NozzleRackSlot>) => findPrintNozzleDiameterIssues({
    status: h3c({}, [hotend(0, { onRack: false }), hotend(1, { diameter: '0.4', ...over })]),
    savedNozzleDiameters: [], plateFilaments: [{ id: 1 }], plateNozzleSizes: ['0.6'], amsMapping: [29]
  }).map((issue) => issue.selectedDiameter)

  assert.deepEqual(issuesFor({}), ['0.4'], 'a vouched-for size is a definite mismatch')
  assert.deepEqual(issuesFor({ infoReliable: false }), [null])
  assert.deepEqual(issuesFor({ health: 'unknown' }), [null])
  assert.deepEqual(issuesFor({ health: 'abnormal' }), [null])
  assert.deepEqual(issuesFor({ health: undefined, infoReliable: undefined }), ['0.4'], 'a printer that sends no health keeps today\'s check')

  // The automatic choice does not treat such a size as known either.
  const unreliable = h3c({}, [hotend(0, { onRack: false, infoReliable: false })])
  assert.equal(loadedSlotsFromStatus(unreliable).find((slot) => slot.trayIndex === 28)?.hotendDiameter, undefined)
})

test('the automatic choice prefers a hotend known to fit over one it cannot place', () => {
  // Slot 2 of the built-in AMS feeds a known 0.4 mm hotend; AMS B is attached to no hotend we know of.
  const status = h3c()
  status.ams = [status.ams[1]!, { ...status.ams[1]!, unitId: 1 }, { ...status.ams[0]!, slots: [status.ams[0]!.slots[1]!] }] as never
  status.nozzleRack!.nozzles[2]!.boundAmsIds = []
  const mapping = (nozzleDiameter: string | null) => evaluateQueueMatch(
    [{ id: 1, filamentType: 'PLA', color: '#FF0000', nozzleDiameter }], loadedSlotsFromStatus(status), { allowTypeOnlyMatch: false }
  ).amsMapping
  assert.deepEqual(mapping('0.4'), [29])
  assert.deepEqual(mapping(null), [0], 'with no size asked for, the order is as before')
})

test('a spool weight is accepted only on a rack printer and within the printer\'s limits', () => {
  const weight = (over: Record<string, number> = {}) => ({ amsId: 32, slotId: 0, totalGrams: 1000, remainGrams: 400, ...over })
  assert.equal(getFilamentWeightEditAvailability('H3C', h3c(), weight()).allowed, true)
  assert.equal(getFilamentWeightEditAvailability('X1C', h3c(), weight()).allowed, false)
  assert.equal(getFilamentWeightEditAvailability('H3C', h3c({ online: false }), weight()).allowed, false)
  assert.equal(getFilamentWeightEditAvailability('H3C', h3c(), weight({ slotId: 9 })).allowed, false, 'no such slot')
  // BambuStudio never sends a weight for a slot whose filament is not set.
  const emptySlot = h3c()
  emptySlot.ams[0]!.slots[0]!.filamentType = null
  assert.equal(getFilamentWeightEditAvailability('H3C', emptySlot, weight()).allowed, false)
  // An external holder is one spool whatever slot is named, and the printer is always sent slot 0.
  const external = h3c({ externalSpools: [{ amsId: 250, filamentType: 'PLA', trayUuid: null }] })
  assert.equal(getFilamentWeightEditAvailability('H3C', external, weight({ amsId: 250, slotId: 3 })).allowed, true)
  assert.equal(filamentWeightSlotId(250, 3), 0)
  assert.equal(filamentWeightSlotId(32, 3), 3)
  // The form starts a spool at its own weight when the printer reports one.
  assert.deepEqual(initialFilamentWeight({ totalWeightGrams: 250, remainPercent: 40 }), { totalGrams: 250, remainGrams: 100 })
  assert.deepEqual(initialFilamentWeight({ totalWeightGrams: null, remainPercent: 40 }), { totalGrams: 1000, remainGrams: 400 })
  assert.deepEqual(initialFilamentWeight({ remainPercent: null }), { totalGrams: 1000, remainGrams: null })
  assert.equal(getFilamentWeightEditAvailability('H3C', h3c(), weight({ remainGrams: 1200 })).allowed, false, 'more than the total')

  // A third-party spool may hold more than a kilogram; a Bambu-tagged one may not.
  assert.equal(getFilamentWeightEditAvailability('H3C', h3c(), weight({ totalGrams: 3000, remainGrams: 2500 })).allowed, true)
  const tagged = h3c()
  tagged.ams[0]!.slots[0]!.trayUuid = 'A1B2C3D4E5F60718293A4B5C6D7E8F90'
  assert.equal(getFilamentWeightEditAvailability('H3C', tagged, weight({ totalGrams: 3000, remainGrams: 2500 })).allowed, false)
})

test('one hotend can be re-read on either rack while the rack is at rest', () => {
  const canRead = (status: PrinterStatus, address: number) => getNozzleRackHotendReadAvailability(status, address).allowed
  assert.equal(canRead(h3c(), 0), true, 'also the one on the toolhead')
  assert.equal(canRead(h3c(), 1), true)
  assert.equal(canRead(h3c(), 3), false, 'an empty position')
  assert.equal(canRead(h3c({ stage: 'printing' }), 1), false)
  assert.equal(canRead(h3c({}, [hotend(1, { health: 'unknown' })]), 1), true, 'the one it is most useful for')
  assert.equal(canRead(h3c({}, [hotend(1, { health: 'abnormal' })]), 1), false)
  assert.equal(canRead(h3c({}, [hotend(1, { tool: 'cutter' })]), 1), false)

  // An H2C hotend reports no position: a parked one goes by its id, a fixed one has none.
  const h2c = h3c({}, [hotend(0, { address: null, nozzleId: 0, onRack: false }), hotend(1, { address: null, nozzleId: 2, onRack: true })])
  h2c.nozzleRack!.layout = 'ab'
  assert.deepEqual([canRead(h2c, 2), canRead(h2c, 0)], [true, false])
})
