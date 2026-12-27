import assert from 'node:assert/strict'
import test from 'node:test'
import { BAMBU_STUDIO_PLATE_TYPES, formatPlateTypeLabel, plateTypesOfferedForPrinter } from '../../lib/slicingPresetMatching'
import { resolveCalibrationPlateType } from './calibrationPlate'

/** The plates the dialog offers for a model, in its own order. */
function offered(model: string): string[] {
  return plateTypesOfferedForPrinter(BAMBU_STUDIO_PLATE_TYPES, model).map(formatPlateTypeLabel)
}

test('a printer with no recorded plate calibrates on Textured PEI, not the first plate offered', () => {
  for (const model of ['H2D', 'H2S', 'H2C', 'P2S', 'X2D', 'A2L', 'H3C', 'P3C', 'A1mini', 'P1S']) {
    const options = offered(model)
    assert.match(resolveCalibrationPlateType(options, null, null) ?? '', /textured pei/i, model)
  }
})

test('the installed plate wins over the default, and the user\'s choice over both', () => {
  const options = offered('H2D')
  const other = options.find((plate) => !/textured pei/i.test(plate))!
  assert.equal(resolveCalibrationPlateType(options, null, other), other)
  const third = options.find((plate) => plate !== other && !/textured pei/i.test(plate)) ?? other
  assert.equal(resolveCalibrationPlateType(options, third, other), third)
})

test('no plate offered resolves to none', () => {
  assert.equal(resolveCalibrationPlateType([], null, null), null)
})
