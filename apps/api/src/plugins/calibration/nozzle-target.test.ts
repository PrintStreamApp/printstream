import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createCalibrationRunSchema, printFromLibrarySchema, type CalibrationNozzle, type PrinterModel, type PrinterStatus } from '@printstream/shared'
import { assertLibraryPrintCompatibilityForIndex } from '../../lib/print-filament-compatibility.js'
import type { ThreeMfIndex } from '../../lib/three-mf.js'
import {
  calibrationTrayForNozzle,
  machinePresetNozzleSize,
  requireCalibrationNozzle,
  requireMachinePresetForNozzle,
  requireNozzleUnchanged,
  requireSlicedForNozzle
} from './nozzle-target.js'
import { calibrationPrintRequest, calibrationSliceRequest } from './run-manager.js'

const left: CalibrationNozzle = { extruderId: 1, hotendAddress: null, diameter: '0.6', flow: 'high', slicedFlow: null, typeCode: 'HH01' }
const hotend: CalibrationNozzle = { extruderId: 0, hotendAddress: 2, diameter: '0.6', flow: 'high', slicedFlow: null, typeCode: 'HH01' }

const h2d = {
  online: true,
  stage: 'idle',
  ams: [{ unitId: 1, type: 'ams', nozzleId: 1, switchInput: null, slots: [] }],
  nozzles: [{ extruderId: 1, diameter: '0.6', flow: 'high', typeCode: 'HH01' }],
  nozzleRack: null
} as unknown as PrinterStatus

/** The catalog key a thrown refusal carries. */
function refusalKey(action: () => void): string | undefined {
  try {
    action()
  } catch (error) {
    return (error as { text?: { key: string } }).text?.key
  }
  return undefined
}

/** `h2d` with its left nozzle changed. */
function h2dWith(change: Record<string, unknown>, rest: Record<string, unknown> = {}): PrinterStatus {
  return { ...h2d, ...rest, nozzles: [{ ...h2d.nozzles[0], ...change }] } as PrinterStatus
}

test('the nozzle is read from the slot, and a printer with a single nozzle is never asked', () => {
  assert.deepEqual(requireCalibrationNozzle({ model: 'H2D', status: h2d, amsId: 1, slotId: 0 }), left)
  assert.equal(requireCalibrationNozzle({ model: 'P1S', status: undefined, amsId: 0, slotId: 0 }), null)
  assert.equal(requireCalibrationNozzle({ model: 'P1S', status: { ...h2d, stage: 'printing' }, amsId: 0, slotId: 0 }), null)
  assert.equal(refusalKey(() => requireCalibrationNozzle({ model: 'H2D', status: undefined, amsId: 1, slotId: 0 })), 'error.calibration.nozzle-not-reported')
  assert.equal(requireCalibrationNozzle({
    model: 'H2D', status: h2dWith({ diameter: null }), amsId: 1, slotId: 0, savedNozzleDiameters: [{ extruderId: 1, diameter: '0.4' }]
  })?.diameter, '0.4')
})

test('a test can be prepared while the printer is busy, and is refused only when it is sent', () => {
  const printing = { ...h2d, stage: 'printing' } as PrinterStatus
  assert.deepEqual(requireCalibrationNozzle({ model: 'H2D', status: printing, amsId: 1, slotId: 0 }), left)
  assert.doesNotThrow(() => requireNozzleUnchanged(left, { model: 'H2D', status: h2d, amsId: 1, slotId: 0 }))
  assert.equal(refusalKey(() => requireNozzleUnchanged(left, { model: 'H2D', status: printing, amsId: 1, slotId: 0 })), 'error.calibration.printer-must-online-idle')
})

test('a nozzle swapped for another size or flow since the test was prepared stops it being sent', () => {
  const send = (prepared: CalibrationNozzle, change: Record<string, unknown>) =>
    refusalKey(() => requireNozzleUnchanged(prepared, { model: 'H2D', status: h2dWith(change), amsId: 1, slotId: 0 }))
  assert.equal(send(left, { diameter: '0.4' }), 'error.calibration.printer-nozzle-changed-prepare')
  assert.equal(send(left, { flow: 'standard' }), 'error.calibration.printer-nozzle-changed-prepare')
  assert.equal(send(left, { flow: null }), 'error.calibration.printer-nozzle-changed-prepare')
  // A flow type the printer had not reported may turn out to be the one the test was sliced for.
  assert.equal(send({ ...left, flow: null }, { flow: 'standard' }), undefined)
  assert.equal(send({ ...left, flow: null }, { flow: 'high' }), 'error.calibration.printer-nozzle-changed-prepare')
})

test('an external spool is its own tray, and an unknown AMS slot has none', () => {
  assert.equal(calibrationTrayForNozzle(0, 2), 2)
  assert.equal(calibrationTrayForNozzle(254, null), 254)
  assert.equal(calibrationTrayForNozzle(3, null), null)
})

test('a printer preset says its nozzle size itself, else by name', () => {
  assert.equal(machinePresetNozzleSize({ name: 'Bambu Lab H3C 0.6 nozzle' }), '0.6')
  assert.equal(machinePresetNozzleSize({ name: 'Mine', content: JSON.stringify({ nozzle_diameter: ['0.40', '0.40'] }) }), '0.4')
  assert.equal(machinePresetNozzleSize({ name: 'Mine', content: '{' }), null)
})

test('a preset for another nozzle size, or of no known size, is refused', () => {
  assert.doesNotThrow(() => requireMachinePresetForNozzle(left, { name: 'Bambu Lab H2D 0.6 nozzle' }))
  assert.equal(refusalKey(() => requireMachinePresetForNozzle(left, { name: 'Bambu Lab H2D 0.4 nozzle' })), 'error.calibration.nozzle-preset-size-mismatch')
  assert.equal(refusalKey(() => requireMachinePresetForNozzle(left, { name: 'Mine' })), 'error.calibration.nozzle-preset-size-unknown')
  assert.equal(refusalKey(() => requireMachinePresetForNozzle(left, undefined)), 'error.calibration.nozzle-preset-size-unknown')
})

test('a sliced test is sent only when it prints on the prepared nozzle', () => {
  const sent = (nozzle: CalibrationNozzle, extruderId: number | null, size: string, flow: 'standard' | 'high' | null) =>
    refusalKey(() => requireSlicedForNozzle(nozzle, { extruderId, nozzleSizes: [size], flow }))
  assert.equal(sent(left, 1, '0.6', 'high'), undefined)
  assert.equal(sent(left, 0, '0.6', 'high'), 'error.calibration.nozzle-sliced-for-other')
  assert.equal(sent(left, null, '0.6', 'high'), 'error.calibration.nozzle-sliced-for-other')
  assert.equal(sent(left, 1, '0.4', 'high'), 'error.calibration.printer-nozzle-changed-prepare')
  assert.equal(sent(left, 1, '0.6', 'standard'), 'error.calibration.nozzle-sliced-for-other')
  assert.equal(refusalKey(() => requireSlicedForNozzle(left, null)), 'error.calibration.nozzle-sliced-file-unreadable')
  // A file may name no flow type on two extruders; the slicer service was told it and checks the result.
  assert.equal(sent(left, 1, '0.6', null), undefined)
  // A rack hotend is picked by the slot at the printer, so its size and flow are what must fit.
  assert.equal(sent(hotend, null, '0.6', 'high'), undefined)
  assert.equal(sent(hotend, null, '0.6', 'standard'), 'error.calibration.nozzle-sliced-for-other')
  assert.equal(sent(hotend, null, '0.6', null), 'error.calibration.nozzle-sliced-for-other')
})

test('the slice is made for exactly the resolved nozzle, rack hotends included', () => {
  const input = createCalibrationRunSchema.parse({
    printerId: 'h2d', amsId: 1, slotId: 0,
    parameters: { kind: 'pressureAdvance', startK: 0, endK: 0.1, step: 0.002 },
    printerProfileId: 'machine', processProfileId: 'process', filamentProfileId: 'filament'
  })
  const target = (nozzle: CalibrationNozzle) => calibrationSliceRequest({
    sourceFileId: 'file', input, filamentSettingOverrides: {}, processSettingOverrides: undefined, label: 'Tower', nozzle
  }).target
  assert.deepEqual(target(left).pinnedNozzle, { extruderId: 1, diameter: '0.6', flow: 'high' })
  assert.equal(target(left).filamentMappings[0]!.toolheadId, 'nozzle-1')
  assert.deepEqual(target(hotend).pinnedNozzle, { extruderId: 0, diameter: '0.6', flow: 'high' })
  // A rack hotend is not an extruder, so the result is not labelled with one.
  assert.equal('toolheadId' in target(hotend).filamentMappings[0]!, false)
  // A nozzle whose flow type nobody can name is sliced as the engine would by itself.
  assert.equal(target({ ...left, flow: null }).pinnedNozzle?.flow, 'standard')
})

test('the dispatcher accepts a test printed from an external spool, on two extruders and on a rack', async () => {
  const spool = (amsId: number, nozzleId: number) => ({ amsId, nozzleId, filamentType: 'PLA', trayInfoIdx: 'GFA00', color: '#FFFFFF', remainPercent: null })
  const rack = {
    layout: 'direct', status: 'idle',
    nozzles: [{ nozzleId: 2, onRack: true, address: 2, present: true, diameter: '0.6', typeCode: 'HH01', flow: 'high' }]
  }
  /** The refusal a sliced test meets at dispatch, if any. */
  const dispatch = async (printerModel: PrinterModel, trayIndex: number, status: object, filament: object) => {
    const request = printFromLibrarySchema.parse(calibrationPrintRequest('out-1', 'printer-1', [trayIndex]))
    const index = {
      plates: [{ index: 1, plateType: null, nozzleSizes: ['0.6'], filaments: [{ id: 1, filamentType: 'PLA', filamentName: null, color: null, usedGrams: 2, ...filament }] }],
      projectFilaments: [], compatiblePrinterModels: [printerModel], supportFilamentIds: [], slicedWithFilamentTrackSwitch: false, projectExtruderCount: null
    } as unknown as ThreeMfIndex
    return assertLibraryPrintCompatibilityForIndex(index, {
      ...request, workspaceId: 'workspace-1', printerModel, printerStatus: { ams: [], ...status } as unknown as PrinterStatus
    }).then(() => null, (error: Error) => error.message)
  }
  const sliced = { nozzleDiameter: '0.6', nozzleFlow: 'high' }
  assert.equal(await dispatch('H2D', 254, { ...h2d, ams: [], externalSpools: [spool(254, 1)] }, { ...sliced, nozzleId: 1 }), null)
  // The spool holder of hotend 3.
  assert.equal(await dispatch('H3C', 253, { nozzles: [], nozzleRack: rack, externalSpools: [spool(253, 0)] }, { ...sliced, nozzleId: null }), null)
  assert.match(await dispatch('H3C', 253, { nozzles: [], nozzleRack: rack, externalSpools: [spool(253, 0)] }, { ...sliced, nozzleFlow: 'standard', nozzleId: null }) ?? '', /another flow type/)
})
