import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findPlateAdvice, hasUnpurgedChange, type PlateAdviceInput } from './plateAdvice'

const advise = (types: string[], printable = [true], printerModel = 'H2D', extra: Partial<PlateAdviceInput> = {}) =>
  findPlateAdvice({
    printable, materialTypes: new Set(types), supportTypes: new Set(), printerModel, materialCount: types.length,
    isTowerOff: false, printsByObject: false, hasUnpurgedChange: false, hasUnsuitedNozzle: false,
    isClumpingDetectionOff: false, usesMix: false, nozzleCount: 1, ...extra
  })

test('a plate where nothing is set to print says only that', () => {
  assert.deepEqual(advise(['PLA', 'PETG'], [false, false]), ['nothing-prints'])
  assert.deepEqual(advise(['PLA'], [false, true]), [])
  assert.deepEqual(advise([], []), [], 'an empty plate needs no advice')
})

test('materials that bond badly are pointed out, except where they are fine together', () => {
  assert.deepEqual(advise(['PLA', 'PETG']), ['pla-with-petg'])
  assert.deepEqual(advise(['PLA', 'PETG'], [true], 'X2D'), [])
  assert.deepEqual(advise(['PLA-S', 'PETG']), [], 'support material is not part of the mixture')
  assert.deepEqual(advise(['PVA', 'PETG']), ['pva-with-petg'])
})

test('hot and cool materials on one plate are pointed out first, whatever the printer', () => {
  assert.deepEqual(advise(['PLA', 'ABS']), ['mixed-temperatures'])
  assert.deepEqual(advise(['PLA', 'PETG', 'ABS'], [true], 'A1'), ['mixed-temperatures', 'pla-with-petg'])
  assert.deepEqual(advise(['ABS', 'PLA-S']), ['mixed-temperatures'], 'support material counts here')
  assert.deepEqual(advise(['ABS'], [true], 'H2D', { supportTypes: new Set(['PLA-S']) }), ['mixed-temperatures'])
  assert.deepEqual(advise(['PETG'], [true], 'H2D', { supportTypes: new Set(['PLA']) }), [], 'supports only count for the temperature')
})

test('brittle materials are pointed out', () => {
  assert.deepEqual(advise(['PPS-CF']), ['brittle-material'])
  assert.deepEqual(advise(['PA-CF']), [])
})

test('several materials without a tower are pointed out, unless objects print one at a time', () => {
  const off = (types: string[], printable: boolean[], printsByObject = false) => advise(types, printable, 'H2D', { materialCount: types.length, isTowerOff: true, printsByObject })
  assert.deepEqual(off(['PLA', 'PLA-CF'], [true]), ['no-tower'])
  assert.deepEqual(off(['PLA'], [true]), [], 'one material never purges')
  assert.deepEqual(off(['PLA', 'PLA-CF'], [true, true], true), [])
  assert.deepEqual(off(['PLA', 'PLA-CF'], [true], true), ['no-tower'], 'a single object changes material all the way up')
})

test('clumping detection is recommended for hot materials, on printers that have it', () => {
  const off = (types: string[], printerModel: string) => advise(types, [true], printerModel, { isClumpingDetectionOff: true })
  assert.deepEqual(off(['ABS'], 'H2D'), ['clumping-risk'])
  assert.deepEqual(off(['PLA'], 'H2D'), [])
  assert.deepEqual(off(['ABS'], 'X2D'), [], 'BambuStudio does not offer it on an X2D')
  assert.deepEqual(advise(['ABS'], [true], 'H2D'), [], 'already on, or not known yet')
})

test('a mix is pointed out only where one nozzle prints every color', () => {
  const mixed = (printerModel: string, nozzleCount: number) => advise(['PLA'], [true], printerModel, { usesMix: true, nozzleCount })
  assert.deepEqual(mixed('A1', 1), ['mix-on-one-nozzle'])
  assert.deepEqual(mixed('H2D', 2), [])
  assert.deepEqual(mixed('H3C', 1), [], 'it changes hotends instead')
})

test('a material on a nozzle it does not suit is pointed out', () => {
  assert.deepEqual(advise(['PLA'], [true], 'A1', { hasUnsuitedNozzle: true }), ['unsuited-nozzle'])
})

test('a change that purges nothing matters only between materials on the plate', () => {
  const block = [[0, 280, 280], [280, 0, 0], [280, 280, 0]]
  assert.equal(hasUnpurgedChange([block], [1], [1, 2]), true)
  assert.equal(hasUnpurgedChange([block], [1], [0, 1]), false, 'the zeros on the diagonal are no change at all')
  assert.equal(hasUnpurgedChange([block], [0], [0, 1]), true, 'a multiplier of zero purges nothing anywhere')
  assert.equal(hasUnpurgedChange([block], [1], [0, 7]), false, 'a material added since has no volumes yet')
  assert.equal(hasUnpurgedChange(null, [1], [0, 1]), false)
})
