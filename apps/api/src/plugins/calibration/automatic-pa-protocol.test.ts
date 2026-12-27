import assert from 'node:assert/strict'
import { test } from 'node:test'
import { automaticPaSetup, automaticPaStartFields, automaticPaResult } from './automatic-pa-protocol.js'

const setup = automaticPaSetup({ nozzle_temperature: ['220'], textured_plate_temp: ['55'], filament_max_volumetric_speed: ['12'], filament_id: 'GFA00', setting_id: 'preset' }, 'Textured PEI Plate', 2)
const result = { result: 'success', nozzle_diameter: '0.4', filaments: [{ tray_id: 2, filament_id: 'GFA00', k_value: '0.025', n_coef: '1.4', confidence: 0 }] }

test('automatic calibration freezes actual preset temperatures and starts only the chosen tray', () => {
  assert.equal(setup.bedTemperature, 55)
  assert.deepEqual((automaticPaStartFields(setup, '0.4', 0, 2).filaments as unknown[]).length, 1)
  assert.throws(() => automaticPaSetup({}, 'Textured PEI Plate', 2), /valid automatic calibration settings/)
  assert.throws(() => automaticPaSetup({}, null, 2), /supported build plate/)
})

test('every plate the app offers has a bed temperature, however it is spelled', () => {
  const temperatures = { cool_plate_temp: '35', eng_plate_temp: '56', hot_plate_temp: '57', textured_plate_temp: '58', supertack_plate_temp: '45' }
  const bedFor = (plate: string) => automaticPaSetup({ nozzle_temperature: '220', filament_max_volumetric_speed: '12', filament_id: 'GFA00', ...temperatures }, plate, 0).bedTemperature
  // The names the printer form and the calibration dialog use, then Studio's own label for the last.
  assert.deepEqual(
    ['Cool Plate', 'Engineering Plate', 'High Temp Plate', 'Smooth PEI Plate', 'Textured PEI Plate', 'Supertack Plate', 'Bambu Cool Plate SuperTack'].map(bedFor),
    [35, 56, 57, 57, 58, 45, 45]
  )
})

test('result matching requires tray, filament, nozzle and successful confidence code', () => {
  assert.deepEqual(automaticPaResult(result, setup, '0.4'), { k: 0.025, n: 1.4 })
  assert.equal(automaticPaResult(result, { ...setup, trayIndex: 3 }, '0.4'), null)
  assert.equal(automaticPaResult(result, { ...setup, filamentId: 'other' }, '0.4'), null)
  assert.equal(automaticPaResult(result, setup, '0.6'), null)
  assert.equal(automaticPaResult({ result: 'fail' }, setup, '0.4'), null)
  assert.throws(() => automaticPaResult({ ...result, filaments: [{ ...result.filaments[0], confidence: 1 }] }, setup, '0.4'), /reliably/)
  assert.throws(() => automaticPaResult({ ...result, filaments: [{ ...result.filaments[0], k_value: '' }] }, setup, '0.4'), /invalid/)
})

test('the automatic start command for a single-nozzle printer is exactly what it has always been', () => {
  // Pinned before calibration learned about several nozzles: an X1 must be sent this, byte for byte.
  assert.deepEqual(automaticPaStartFields(setup, '0.4', 0, 2), {
    mode: 0,
    nozzle_diameter: '0.4',
    filaments: [{
      tray_id: 2, ams_id: 0, slot_id: 2, extruder_id: 0,
      nozzle_id: 'HS00-0.4', nozzle_diameter: '0.4',
      filament_id: 'GFA00', setting_id: 'preset',
      nozzle_temp: 220, bed_temp: 55,
      max_volumetric_speed: '12'
    }]
  })
})
