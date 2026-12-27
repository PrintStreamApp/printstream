import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { SliceMaterialOption } from '../../lib/slicingPresetMatching'
import { mappingSyncEntries, matchMaterialsToAms, overrideSyncEntries, productOf, unusedAmsOptions, type MappableMaterial } from './amsMaterialMapping'

const slot = (trayId: number, materialType: string, color: string) =>
  ({ id: `loaded:${trayId}`, trayId, materialType, color, label: materialType, remainPercent: null, remainingGrams: null }) as SliceMaterialOption
const material = (projectFilamentId: number, color: string, type = 'PLA'): MappableMaterial =>
  ({ projectFilamentId, number: projectFilamentId, type, color, presetName: null, product: null })
const choiceOf = (option: SliceMaterialOption) => ({ optionId: option.id, color: option.color!, label: option.label })

// The case from the review: white body and black text, with the AMS holding them the other way round.
const ams = [slot(0, 'PLA', '#000000'), slot(1, 'PETG', '#ff0000'), slot(2, 'PLA', '#ffffff')]

test('each material finds its own colour wherever the AMS holds it', () => {
  assert.deepEqual(matchMaterialsToAms([material(1, '#ffffff'), material(2, '#000000')], ams, 'P1S'), { 1: 2, 2: 0 })
})

test('without its colour a material takes the nearest of its kind, and never another kind', () => {
  assert.deepEqual(matchMaterialsToAms([material(1, '#eeeeee'), material(2, '#101010'), material(3, '#000000', 'ABS')], ams, 'P1S'), { 1: 2, 2: 0, 3: null })
})

test('two materials get slots of their own, the closest pair first', () => {
  const reds = [slot(0, 'PLA', '#ff0000'), slot(1, 'PLA', '#ff8000')]
  // Listed first, the dark red is still not the one that takes the red slot.
  assert.deepEqual(matchMaterialsToAms([material(1, '#8b0000'), material(2, '#ff0000')], reds, 'P1S'), { 1: 1, 2: 0 })
})

test('colours are compared as BambuStudio compares them: a dark red is nearer a gray than a white', () => {
  // The walkthrough case: two reds, and only a gray and a white PLA loaded. Studio's distance (CIE76)
  // pairs the dark red with the gray first; the newer CIEDE2000 would have paired the bright red there.
  const loaded = [slot(0, 'PLA', '#a8adb4'), slot(1, 'PLA', '#f5f5f3')]
  assert.deepEqual(matchMaterialsToAms([material(1, '#8b0000'), material(2, '#ff0000')], loaded, 'H2D'), { 1: 0, 2: 1 })
})

test('a slot is shared only in exactly its colour, or when nothing else of its kind is left', () => {
  const reds = [slot(0, 'PLA', '#ff0000'), slot(1, 'PLA', '#ff8000')]
  assert.deepEqual(matchMaterialsToAms([material(1, '#ff0000'), material(2, '#ff0000')], reds, 'P1S'), { 1: 0, 2: 0 })
  assert.deepEqual(matchMaterialsToAms([material(1, '#ff0000'), material(2, '#ff8000'), material(3, '#8b0000')], reds, 'P1S'), { 1: 0, 2: 1, 3: 0 })
})

test('on a rack that feeds each hotend directly every material picks for itself', () => {
  // Tray 28 is the first slot of an H3C's built-in AMS.
  const reds = [slot(28, 'PLA', '#ff0000'), slot(29, 'PLA', '#ff8000')]
  assert.deepEqual(matchMaterialsToAms([material(1, '#8b0000'), material(2, '#ff0000')], reds, 'P1S'), { 1: 28, 2: 28 })
})

test('the same product in another colour beats another product in the right one, except where sizes can be mixed', () => {
  const basicBlue = { ...slot(0, 'PLA', '#0000ff'), filamentId: 'GFA00' }
  const matteRed = { ...slot(1, 'PLA', '#ff0000'), filamentId: 'GFA01' }
  const basicRed = { ...material(1, '#ff0000'), product: { filamentId: 'GFA00', presetName: null } }
  const match = (model: string, ...options: SliceMaterialOption[]) => matchMaterialsToAms([basicRed], options, model)[1]
  for (const model of ['X1C', 'P1S', 'A1', 'P2S', 'H2S', 'H2C']) assert.equal(match(model, basicBlue, matteRed), 0, model)
  for (const model of ['H2D', 'H2DPRO', 'H3C', 'P3C']) assert.equal(match(model, basicBlue, matteRed), 1, model)
  assert.equal(match('P1S', matteRed), 1, 'another product is still better than none')
  assert.equal(match('P1S', basicBlue, { ...slot(2, 'PLA', '#ee0000'), filamentId: 'GFA00' }), 2, 'the colour counts within the product')
})

test('a project preset without a filament id is matched by its name, whatever printer it is for', () => {
  const project = productOf({ profileId: null, spoolId: null, source: 'manual', material: 'Bambu PLA Basic @BBL X1C' })
  const basicBlue = { ...slot(0, 'PLA', '#0000ff'), filamentId: 'GFA00', profileId: 'basic', material: 'Bambu PLA Basic @BBL P1S' }
  const matteRed = { ...slot(1, 'PLA', '#ff0000'), filamentId: 'GFA01', profileId: 'matte', material: 'Bambu PLA Matte @BBL P1S' }
  assert.deepEqual(matchMaterialsToAms([{ ...material(1, '#ff0000'), product: project }], [basicBlue, matteRed], 'P1S'), { 1: 0 })
  assert.equal(productOf({ profileId: null, spoolId: 'spool', source: 'manual', material: 'PLA Basic' }), null, 'the text on a spool is no preset')
})

test('mapping keeps unmatched materials and adds the slots nothing took', () => {
  const materials = [material(1, '#ffffff'), material(3, '#000000', 'ABS')]
  const mapping = { 1: 2, 3: null }
  const added = unusedAmsOptions(mapping, ams, materials.length)
  assert.deepEqual(added.map((option) => option.trayId), [0, 1])
  assert.deepEqual(mappingSyncEntries(materials, mapping, ams, added, choiceOf).map((entry) => [entry.projectFilamentId, entry.choice?.optionId ?? null]),
    [[1, 'loaded:2'], [3, null], [null, 'loaded:0'], [null, 'loaded:1']])
  assert.equal(unusedAmsOptions(mapping, ams, 31).length, 1, 'no more than the list has room for')
})

test('overriding lays the slots over the materials in order', () => {
  assert.deepEqual(overrideSyncEntries([5, 7], ams, choiceOf).map((entry) => [entry.projectFilamentId, entry.choice?.optionId]),
    [[5, 'loaded:0'], [7, 'loaded:1'], [null, 'loaded:2']])
})
