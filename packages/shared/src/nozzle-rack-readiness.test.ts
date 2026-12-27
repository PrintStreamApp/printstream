/**
 * When spools may be loaded and unloaded, and the rack moved, on an H3C or P3C. Every status here is
 * built from BambuStudio 2.9's parsers, not captured from a printer.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { getFilamentWeightEditAvailability } from './filament-weight.js'
import {
  getAmsLoadFilamentAvailability,
  getAmsSpoolsChangeAvailability,
  getAmsUnloadFilamentAvailability,
  getExternalSpoolLoadAvailability,
  getExternalSpoolUnloadAvailability,
  getLoadFilamentAvailability,
  getNozzleRackControlAvailability,
  getPrinterRecoveryActions,
  needsSpoolChangeAtPrinter,
  getResumeAvailability,
  type PrinterActionAvailability
} from './printer-actions.js'
import type { NozzleRackSlot, PrinterStatus } from './printer-contracts.js'
import { getNozzleRackHotendMoveAvailability } from './nozzle-rack-hotend-actions.js'

function hotend(address: number, over: Partial<NozzleRackSlot> = {}): NozzleRackSlot {
  return {
    nozzleId: address, onRack: true, address, present: true, tool: 'nozzle', diameter: '0.4', typeCode: 'HS01', material: 'hardened-steel',
    flow: 'standard', wear: null, loadedFilamentColor: null, presenceReported: true, toolConnected: true, health: 'normal',
    infoReliable: true, filamentAtInlet: false, filamentEngagement: 'none', feedingSlot: null, boundAmsIds: [], ...over
  }
}

const slot = (index: number, over: Record<string, unknown> = {}) => ({ slot: index, occupied: true, filamentType: 'PLA', trayInfoIdx: 'GFA00', active: false, ...over })
const loadedFrom = (amsId: number, slotId: number) => ({ filamentAtInlet: true, filamentEngagement: 'engaged' as const, feedingSlot: { amsId, slotId } })

/**
 * An H3C at rest. Hotend 1 is mounted and empty, hotend 2 holds the built-in AMS's slot 2, hotend 3 has
 * AMS unit 0 attached and holds its slot 1, hotend 4 is loaded from its external holder (252).
 */
function h3c(over: Record<string, unknown> = {}, rack: Record<string, unknown> = {}): PrinterStatus {
  return {
    online: true, stage: 'idle', subStage: null, gcodeFile: null, deviceError: null, hmsErrors: [], jobId: 'job-1',
    filamentChange: { currentStepIndex: null, currentStepLabel: null, steps: [] },
    nozzleRack: {
      layout: 'direct', status: 'idle', position: 'unknown', replacingFromNozzleId: null, replacingToNozzleId: null, readingCount: 0, job: 0,
      nozzles: [
        hotend(0, { onRack: false }),
        hotend(1, loadedFrom(32, 1)),
        hotend(2, { boundAmsIds: [0], ...loadedFrom(0, 0) }),
        hotend(3, loadedFrom(252, 0))
      ],
      ...rack
    },
    ams: [
      { unitId: 32, type: 'ams-3h', slots: [0, 1, 2, 3, 4].map((index) => slot(index)) },
      { unitId: 0, type: 'ams', slots: [slot(0), slot(1)] },
      { unitId: 1, type: 'ams', slots: [slot(0)] }
    ],
    externalSpools: [{ amsId: 255, filamentType: 'PLA', trayInfoIdx: 'GFA00', active: false }, { amsId: 252, filamentType: 'PLA', trayInfoIdx: 'GFA00', active: false }],
    nozzles: [], filamentTrackSwitch: null, amsSettings: { autoRefill: false }, ...over
  } as unknown as PrinterStatus
}

const key = (availability: PrinterActionAvailability) => availability.allowed ? null : availability.reason?.key.replace('printer.action-blocked.', '')
const load = (status: PrinterStatus, amsId: number, slotId: number) => key(getAmsLoadFilamentAvailability(status, amsId, slotId))
const unload = (status: PrinterStatus, amsId: number, slotId: number) => key(getAmsUnloadFilamentAvailability(status, amsId, slotId))

test('a rack printer loads and unloads only while it is known to be idle', () => {
  assert.equal(load(h3c(), 32, 0), null)
  assert.equal(unload(h3c(), 32, 1), null)

  // BambuStudio counts PAUSE as printing, and SLICING, which reads as `unknown` here.
  const states: Array<[string, Record<string, unknown>]> = [
    ['spool-change-needs-idle', { stage: 'printing' }],
    ['spool-change-needs-idle', { stage: 'preparing' }],
    ['spool-change-needs-idle', { stage: 'unknown' }],
    ['spool-change-paused', { stage: 'paused' }],
    ['spool-change-paused', { stage: 'paused', subStage: '6' }],
    ['spool-change-needs-idle', { stage: 'printing', gcodeFile: '/usr/etc/print/auto_cali_for_user.gcode', subStage: '13' }],
    ['current-extruder-busy-changing-filament', { filamentChange: { currentStepIndex: 0, currentStepLabel: 'Heating', steps: [] } }]
  ]
  for (const [reason, over] of states) {
    const status = h3c(over)
    assert.equal(load(status, 32, 0), reason, JSON.stringify(over))
    assert.equal(unload(status, 32, 1), reason, JSON.stringify(over))
    assert.equal(key(getAmsSpoolsChangeAvailability(status, 'load', [{ amsId: 32, slotId: 0 }])), reason)
    assert.equal(key(getExternalSpoolLoadAvailability(status, 255)), reason)
    assert.equal(key(getExternalSpoolUnloadAvailability(status, 252)), reason)
  }
  for (const rack of [{ status: 'pickHotend' }, { status: 'unknown' }, { job: 1 }, { job: null }, { readingCount: 2 }, { readingCount: null }]) {
    assert.equal(load(h3c({}, rack), 32, 0), 'wait-nozzle-rack-finish-current-operation', JSON.stringify(rack))
  }
})

test('a calibration that ended does not count as running, whatever file name and stage code it left', () => {
  for (const stage of ['idle', 'finished', 'failed']) {
    for (const subStage of [null, '0', '-1', '255', '13']) {
      const status = h3c({ stage, subStage, gcodeFile: '/usr/etc/print/auto_cali_for_user.gcode' })
      const name = `${stage} ${subStage}`
      assert.equal(load(status, 32, 0), null, name)
      assert.equal(unload(status, 32, 1), null, name)
      assert.equal(key(getNozzleRackControlAvailability(status, 'home')), null, name)
      assert.equal(getNozzleRackHotendMoveAvailability(status, 'place', 0).allowed, true, name)
      assert.equal(getFilamentWeightEditAvailability('H3C', status, { amsId: 32, slotId: 0, totalGrams: 1000, remainGrams: 500 }).allowed, true, name)
    }
  }
})

test('an H3C TPU285 hotend is loaded from its external spool only', () => {
  const tpu = (over: Partial<NozzleRackSlot> = {}) => h3c({}, { nozzles: [hotend(0, { onRack: false, flow: 'tpu-285', ...over })] })
  assert.equal(load(tpu(), 32, 0), 'tpu285-hotend-external-only')
  assert.equal(key(getExternalSpoolLoadAvailability(tpu(), 255)), null)
  assert.equal(load(tpu({ flow: 'tpu-high' }), 32, 0), null)
  // What is loaded from the slot all the same can still be taken out, and an AMS beside the rack is left alone.
  assert.equal(unload(tpu(loadedFrom(32, 0)), 32, 0), null)
  assert.equal(load(tpu({ boundAmsIds: [1] }), 1, 0), null)
  // The P3C's built-in AMS has no such rule.
  const p3c = { ...tpu(), ams: [{ unitId: 33, type: 'ams-3p', slots: [slot(0)] }] } as unknown as PrinterStatus
  assert.equal(load(p3c, 33, 0), null)
})

test('a rack printer paused on a filament runout offers Resume, not a load that would be refused', () => {
  const runout = h3c({ stage: 'paused', subStage: '6' })
  assert.equal(key(getLoadFilamentAvailability(runout)), 'spool-change-paused')
  assert.equal(getResumeAvailability(runout).allowed, true)
  assert.deepEqual(getPrinterRecoveryActions(runout).map((action) => action.id), ['resume'])
  // A printer that feeds every slot through one toolhead keeps its recovery load.
  const classic = h3c({ stage: 'paused', subStage: '6', nozzleRack: null, ams: [{ unitId: 0, type: 'ams', slots: [slot(0)] }], externalSpools: [] })
  assert.equal(getLoadFilamentAvailability(classic).allowed, true)
  assert.equal(load(classic, 0, 0), null)

  // With no load to offer, the card says where the spool is changed; nobody else is told so.
  assert.equal(needsSpoolChangeAtPrinter(runout), true)
  assert.equal(needsSpoolChangeAtPrinter(classic), false)
  assert.equal(needsSpoolChangeAtPrinter(h3c({ stage: 'paused' })), false, 'a pause for another reason')
  assert.equal(needsSpoolChangeAtPrinter(h3c({ stage: 'paused', subStage: '6', online: false })), false)
})

test('older printers keep loading and unloading in every stage', () => {
  const classic = (stage: string) => h3c({ stage, nozzleRack: null, ams: [{ unitId: 0, type: 'ams', slots: [slot(0)] }], externalSpools: [{ amsId: 255, filamentType: 'PLA' }] })
  for (const stage of ['idle', 'printing', 'paused', 'preparing', 'unknown']) {
    assert.equal(load(classic(stage), 0, 0), null, stage)
    assert.equal(unload(classic(stage), 0, 0), null, stage)
    assert.equal(getExternalSpoolUnloadAvailability(classic(stage), 255).allowed, true, stage)
  }
  // The H2C has a rack but feeds it through the toolhead, so it is an older printer here.
  const h2c = { ...classic('printing'), nozzleRack: { ...h3c().nozzleRack!, layout: 'ab' as const } }
  assert.equal(load(h2c, 0, 0), null)
})

test('the hotend a slot feeds has to be there, be a hotend, and be healthy', () => {
  const withHotend1 = (over: Partial<NozzleRackSlot>) => h3c({}, { nozzles: [hotend(0, { onRack: false, ...over }), hotend(1, loadedFrom(32, 1))] })
  assert.equal(load(withHotend1({ present: false }), 32, 0), 'hotend-not-there')
  assert.equal(load(withHotend1({ presenceReported: undefined }), 32, 0), 'hotend-not-there')
  assert.equal(load(h3c(), 32, 4), 'hotend-not-there', 'a position the rack does not list')
  assert.equal(load(withHotend1({ health: 'abnormal' }), 32, 0), 'hotend-not-confirmed-healthy')
  assert.equal(load(withHotend1({ health: 'unknown' }), 32, 0), 'hotend-not-confirmed-healthy')
  assert.equal(load(withHotend1({ health: undefined }), 32, 0), 'hotend-not-confirmed-healthy')
  for (const tool of ['cutter', 'pen', 'laser', 'fan', 'other'] as const) {
    assert.equal(load(withHotend1({ tool }), 32, 0), 'position-holds-tool', tool)
    assert.equal(key(getExternalSpoolLoadAvailability(withHotend1({ tool }), 255)), 'position-holds-tool', tool)
  }
  assert.equal(load(withHotend1({ tool: undefined }), 32, 0), null, 'a report with no type is taken as a hotend')

  // An attached AMS no hotend lists could be plugged in anywhere. BambuStudio offers nothing for it either.
  assert.equal(load(h3c(), 1, 0), 'slot-hotend-not-reported')
})

test('a load needs an empty hotend, and an unload the slot that is loaded', () => {
  assert.equal(unload(h3c(), 32, 0), 'hotend-holds-no-filament')
  assert.equal(unload(h3c(), 32, 1), null)
  assert.equal(unload(h3c(), 32, 3), 'hotend-loaded-from-other-spool', 'hotend 4 holds its external spool')
  assert.equal(key(getExternalSpoolUnloadAvailability(h3c(), 252)), null)

  assert.equal(load(h3c(), 32, 1), 'selected-filament-source-already-loaded')
  assert.equal(load(h3c(), 32, 3), 'hotend-loaded-from-other-spool')
  assert.equal(load(h3c(), 32, 2), 'hotend-loaded-from-other-spool', 'hotend 3 holds the attached AMS')
  assert.equal(load(h3c(), 0, 0), 'selected-filament-source-already-loaded')
  assert.equal(load(h3c(), 0, 1), null, 'an attached AMS swaps between its own slots')

  const emptySlot = h3c({ ams: [{ unitId: 32, type: 'ams-3h', slots: [slot(0, { occupied: false })] }] })
  assert.equal(load(emptySlot, 32, 0), 'slot-empty')
})

test('one request may not give a hotend two spools, or name a slot twice', () => {
  // Hotend 3 is empty here, so either of the two sources it can be fed from would do alone.
  const emptyThird = h3c({}, { nozzles: [hotend(0), hotend(1, loadedFrom(32, 1)), hotend(2, { boundAmsIds: [0] })] })
  const change = (status: PrinterStatus, action: 'load' | 'unload', ...slots: Array<[number, number]>) =>
    key(getAmsSpoolsChangeAvailability(status, action, slots.map(([amsId, slotId]) => ({ amsId, slotId }))))
  assert.equal(change(h3c(), 'load', [32, 0], [32, 0]), 'slots-share-hotend')
  assert.equal(change(h3c(), 'unload', [32, 1], [32, 1]), 'slots-share-hotend')
  assert.equal(change(emptyThird, 'load', [32, 2], [0, 0]), 'slots-share-hotend', 'the built-in slot and the attached AMS of hotend 3')
  assert.equal(change(emptyThird, 'load', [32, 0], [0, 0]), null)
  assert.equal(change(h3c(), 'unload', [32, 1], [0, 0]), null)
  assert.equal(change(h3c(), 'load', [32, 0], [32, 4]), 'hotend-not-there', 'a slot that cannot be loaded at all says so first')
})

test('a printer known only by its built-in AMS is held to the rack rules too', () => {
  // The rack block has not been reported yet, so nothing vouches for any hotend.
  assert.equal(load(h3c({ nozzleRack: null }), 32, 0), 'wait-nozzle-rack-finish-current-operation')
})

test('moving a direct-feed rack needs everything a hotend move needs, and only its own movements', () => {
  const control = (status: PrinterStatus, action: 'home' | 'raiseA' | 'raiseB' | 'raise' | 'lower' | 'refreshAll') => key(getNozzleRackControlAvailability(status, action))
  for (const action of ['home', 'raise', 'lower', 'refreshAll'] as const) {
    assert.equal(control(h3c(), action), null, action)
    for (const over of [{ stage: 'unknown' }, { stage: 'paused' }, { stage: 'printing', gcodeFile: 'auto_cali_for_user.gcode', subStage: '13' }]) {
      assert.equal(control(h3c(over), action), 'finish-stop-print-moving-nozzle-rack', JSON.stringify(over))
    }
    for (const rack of [{ job: 1 }, { job: null }, { readingCount: 1 }, { readingCount: null }, { status: 'unknown' }]) {
      const status = h3c({}, rack)
      assert.equal(control(status, action), 'wait-nozzle-rack-finish-current-operation', JSON.stringify(rack))
      assert.equal(getNozzleRackHotendMoveAvailability(status, 'pick', 1).allowed, false, 'the same states refuse a hotend move')
    }
  }
  assert.equal(control(h3c(), 'raiseA'), 'rack-movement-other-layout')
  assert.equal(control(h3c(), 'raiseB'), 'rack-movement-other-layout')

  // The H2C keeps its gate, which never looked at the stage being known, the job or the reading count.
  const h2c = h3c({ stage: 'unknown' }, { layout: 'ab', job: 1, readingCount: 3 })
  for (const action of ['home', 'raiseA', 'raiseB', 'refreshAll'] as const) assert.equal(control(h2c, action), null, action)
  assert.equal(control(h2c, 'raise'), 'rack-movement-other-layout')
})

test('a tool that is not a hotend can still be picked up and put back', () => {
  const status = h3c({}, { nozzles: [hotend(0, { onRack: false, tool: 'cutter' }), hotend(1, { tool: 'pen' })] })
  assert.equal(getNozzleRackHotendMoveAvailability(status, 'pick', 1).allowed, true)
  assert.equal(getNozzleRackHotendMoveAvailability(status, 'place', 0).allowed, true)
})

test('a spool weight is not written during a job', () => {
  const edit = (over: Record<string, unknown>) => key(getFilamentWeightEditAvailability('H3C', h3c(over), { amsId: 32, slotId: 0, totalGrams: 1000, remainGrams: 500 }))
  assert.equal(edit({}), null)
  for (const stage of ['printing', 'paused', 'unknown']) assert.equal(edit({ stage }), 'filament-weight-needs-idle', stage)
})
