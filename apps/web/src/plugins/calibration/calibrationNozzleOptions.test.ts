import assert from 'node:assert/strict'
import test from 'node:test'
import type { PrinterStatus } from '@printstream/shared'
import { calibratableNozzles, calibrationResultNozzleLabel, calibrationSlotOfTray, isCalibrationTray, resolveSlotNozzles } from './calibrationNozzleOptions'

test('a saved value names its flow type only when it is for one', () => {
  assert.equal(calibrationResultNozzleLabel({ nozzleDiameter: '0.4', nozzleFlow: 'high' }), '0.4 mm · High Flow')
  assert.equal(calibrationResultNozzleLabel({ nozzleDiameter: '0.4', nozzleFlow: null }), '0.4 mm')
  assert.equal(calibrationResultNozzleLabel({ nozzleDiameter: '0.4' }), '0.4 mm')
})

test('an external spool is calibrated by its own id, and listed only with a filament set', () => {
  assert.deepEqual(calibrationSlotOfTray({ kind: 'external', mappingValue: 253 }), { amsId: 253, slotId: 0 })
  assert.deepEqual(calibrationSlotOfTray({ kind: 'ams', mappingValue: 31, amsUnitId: 32, amsSlotId: 3 }), { amsId: 32, slotId: 3 })
  assert.equal(isCalibrationTray({ kind: 'external', filamentType: 'TPU' }), true)
  assert.equal(isCalibrationTray({ kind: 'external', filamentType: null }), false)
  assert.equal(isCalibrationTray({ kind: 'ams', filamentType: null }), true)
})

test('the dialog offers a nozzle whose size only the saved printer knows', () => {
  const status = {
    ams: [{ unitId: 0, type: 'ams', nozzleId: 0, switchInput: null, slots: [] }, { unitId: 1, type: 'ams', nozzleId: 1, switchInput: null, slots: [] }],
    nozzles: [{ extruderId: 0, diameter: '0.4', flow: 'standard', typeCode: 'HS00' }, { extruderId: 1, diameter: null, flow: null, typeCode: null }],
    nozzleRack: null
  } as unknown as PrinterStatus
  const slots = [{ amsId: 0, slotId: 0 }, { amsId: 0, slotId: 1 }, { amsId: 1, slotId: 0 }]
  const offered = (saved: Array<{ extruderId: number; diameter: string | null }>) =>
    calibratableNozzles(resolveSlotNozzles('H2D', status, slots, saved)).map((nozzle) => [nozzle.extruderId, nozzle.diameter])
  assert.deepEqual(offered([]), [[0, '0.4']])
  assert.deepEqual(offered([{ extruderId: 1, diameter: '0.6' }]), [[0, '0.4'], [1, '0.6']])
})
