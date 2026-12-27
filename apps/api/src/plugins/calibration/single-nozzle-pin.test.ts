/**
 * Pins what a single-nozzle printer's calibration test is sliced and printed with, so choosing a
 * nozzle on printers that have several cannot change it unnoticed.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createCalibrationRunSchema } from '@printstream/shared'
import { calibrationOption } from '../../lib/printer-calibration.js'
import { calibrationPrintRequest, calibrationSliceRequest } from './run-manager.js'

test('a single-nozzle printer slices its pressure advance tower exactly as before', () => {
  const input = createCalibrationRunSchema.parse({
    printerId: 'p1s', amsId: 0, slotId: 2,
    parameters: { kind: 'pressureAdvance', startK: 0, endK: 0.1, step: 0.002, pressureAdvanceMode: 'linear' },
    printerProfileId: 'machine', processProfileId: 'process', filamentProfileId: 'filament'
  })
  assert.deepEqual(calibrationSliceRequest({
    sourceFileId: 'file-1', input, filamentSettingOverrides: {}, processSettingOverrides: { wall_loops: '2' }, label: 'Pressure advance tower'
  }), {
    sourceFileId: 'file-1',
    target: {
      mode: 'realPrinter',
      printerId: 'p1s',
      printerProfileId: 'machine',
      processProfileId: 'process',
      filamentMappings: [{ projectFilamentId: 1, source: 'manual', profileId: 'filament' }],
      processSettingOverrides: { wall_loops: '2' }
    },
    plate: 1,
    hiddenOutput: true,
    outputFileName: 'Pressure advance tower (sliced).gcode.3mf'
  })
})

test('a single-nozzle printer is sent its calibration print exactly as before', () => {
  assert.deepEqual(calibrationPrintRequest('out-1', 'p1s', [2]), {
    fileId: 'out-1',
    printerId: 'p1s',
    plate: 1,
    useAms: true,
    amsMapping: [2],
    flowCalibration: 'off',
    filamentDynamicsCalibration: false,
    bedLevel: 'on',
    vibrationCompensation: false,
    firstLayerInspection: true,
    timelapse: false,
    timelapseStorage: 'external',
    externalFilamentChangeAssist: false,
    nozzleOffsetCalibration: 'auto',
    allowIncompatibleFilament: true,
    allowPlateTypeMismatch: true,
    allowPrinterModelMismatch: false,
    allowFilamentTrackSwitchMismatch: false,
    allowInsufficientFilament: false,
    allowBlacklistedFilament: false
  })
  assert.equal('amsMapping' in calibrationPrintRequest('out-1', 'p1s', undefined), false)
})

test('the printer self-calibration option bits are unchanged', () => {
  assert.equal(calibrationOption({ type: 'calibrate', xcam: true, bedLeveling: true, vibration: true, motorNoise: true, nozzleOffset: false, highTempHeatbed: false, nozzleClumping: false }), 0b1111)
  assert.equal(calibrationOption({ type: 'calibrate', xcam: false, bedLeveling: false, vibration: false, motorNoise: false, nozzleOffset: true, highTempHeatbed: true, nozzleClumping: true }), 0b1110000)
})
