import assert from 'node:assert/strict'
import { test } from 'node:test'
import { getAmsBackupEditAvailability, getAmsLoadFilamentAvailability, getAmsSpoolsChangeAvailability } from './printer-actions.js'
import type { PrinterStatus } from './printer-contracts.js'

const slot = (index: number, filamentType: string | null = 'PLA') => ({ slot: index, filamentType, trayName: null, trayInfoIdx: filamentType ? 'GFA00' : null, color: '#FF0000', active: false })
const hotend = (address: number) => ({ nozzleId: address, onRack: true, address, present: true, presenceReported: true, health: 'normal', filamentAtInlet: false, feedingSlot: null })
const status = (over: Record<string, unknown> = {}) => ({
  online: true, stage: 'idle', ams: [{ unitId: 0, type: 'ams', slots: [slot(0), slot(1), slot(2, null)] }], externalSpools: [],
  filamentChange: { currentStepIndex: null, currentStepLabel: null, steps: [] },
  nozzleRack: { layout: 'direct', status: 'idle', job: 0, readingCount: 0, nozzles: [hotend(0), hotend(1), hotend(2)] }, amsSettings: { canChooseBackups: true, autoRefill: true }, ...over
}) as unknown as PrinterStatus
const slots = [{ amsId: 32, slotId: 0 }, { amsId: 32, slotId: 1 }]
const builtIn = { ams: [{ unitId: 32, type: 'ams-3h', slots: [slot(0), slot(1), slot(2, null)] }] }

test('backup spools can be chosen only where the printer allows it and backup is on', () => {
  assert.equal(getAmsBackupEditAvailability(status()).allowed, true)
  assert.equal(getAmsBackupEditAvailability(status({ amsSettings: { autoRefill: true } })).allowed, false)
  assert.equal(getAmsBackupEditAvailability(status({ amsSettings: { canChooseBackups: true, autoRefill: false } })).allowed, false)
  assert.equal(getAmsBackupEditAvailability(status({ online: false })).allowed, false)
})

test('several spools need a hotend per slot, and every slot must be ready', () => {
  assert.equal(getAmsSpoolsChangeAvailability(status(builtIn), 'load', slots).allowed, true)
  const classic = slots.map((entry) => ({ ...entry, amsId: 0 }))
  assert.equal(getAmsSpoolsChangeAvailability(status({ nozzleRack: null }), 'load', classic).allowed, false)
  assert.equal(getAmsSpoolsChangeAvailability(status({ nozzleRack: null }), 'load', classic.slice(0, 1)).allowed, true)
  assert.equal(getAmsSpoolsChangeAvailability(status(builtIn), 'load', [...slots, { amsId: 32, slotId: 2 }]).allowed, false, 'unknown filament')
})

test('a stopped change that the printer is still finishing holds back the next one', () => {
  const change = (over: Record<string, unknown>) => ({ filamentChange: { currentStepIndex: null, currentStepLabel: null, steps: [], ...over } })
  const load = (over: Record<string, unknown>) => getAmsLoadFilamentAvailability(status({ nozzleRack: null, ...over }), 0, 1)
  const finishing = change({ printerStage: 'finishing' })
  assert.equal(load(finishing).reason?.key, 'printer.action-blocked.filament-change-finishing')
  assert.equal(load(change({ printerStage: 'changing' })).allowed, true, 'no step reported yet')
  assert.equal(load({ ...finishing, stage: 'paused' }).allowed, true, 'during a job the stage is the job\'s')
  const running = change({ currentStepIndex: 0, currentStepLabel: 'Heat the nozzle', printerStage: 'changing' })
  assert.equal(load(running).reason?.key, 'printer.action-blocked.current-extruder-busy-changing-filament')
})
