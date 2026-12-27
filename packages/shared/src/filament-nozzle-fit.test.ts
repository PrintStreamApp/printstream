import assert from 'node:assert/strict'
import test from 'node:test'
import {
  findFilamentsNoNozzlePrints,
  findUnprintableManualGrouping,
  nozzleFlowPrintsFilament,
  projectFilamentNozzleProfiles
} from './filament-nozzle-fit.js'

// PLA with a Standard and a High Flow variant, and a TPU that only names the 2.85 mm nozzle.
const project = {
  filament_settings_id: ['Bambu PLA Basic @BBL H3C', 'Bambu TPU 85A @BBL H3C', 'My PETG'],
  filament_colour: ['#111111', '#222222', '#333333'],
  filament_vendor: ['Bambu Lab', 'Bambu Lab', 'Bambu Lab'],
  filament_printable: ['3', '3', '1'],
  filament_extruder_variant: ['Direct Drive Standard', 'Direct Drive High Flow', 'Direct Drive TPU285', 'Direct Drive Standard'],
  filament_self_index: ['1', '1', '2', '3'],
  inherits_group: ['', '', '', '', '']
}

test('a complete variant list must name the flow, and an incomplete one only guards the TPU nozzle', () => {
  const complete = { variants: ['Direct Drive Standard'], variantsComplete: true }
  assert.equal(nozzleFlowPrintsFilament('standard', complete), true)
  assert.equal(nozzleFlowPrintsFilament('high', complete), false)
  assert.equal(nozzleFlowPrintsFilament('high', { ...complete, variantsComplete: false }), true)
  assert.equal(nozzleFlowPrintsFilament('tpu-285', { ...complete, variantsComplete: false }), false)
  // No list at all reads as Standard, as in BambuStudio.
  assert.equal(nozzleFlowPrintsFilament('tpu-285', { variants: [], variantsComplete: false }), false)
  assert.equal(nozzleFlowPrintsFilament('high', { variants: [], variantsComplete: true }), false)
  assert.equal(nozzleFlowPrintsFilament('high', { variants: ['Something New'], variantsComplete: true }), true, 'a name we do not know is not held against the print')
})

test('a project slot is complete only on a Bambu system base', () => {
  const profiles = projectFilamentNozzleProfiles(project)
  assert.deepEqual(profiles?.map((profile) => [profile.variants.length, profile.variantsComplete]), [[2, true], [1, true], [1, false]])
  // A user preset derived from a system one has that base too.
  const derived = projectFilamentNozzleProfiles({ ...project, inherits_group: ['', '', '', 'Bambu PETG HF @BBL H3C', ''] })
  assert.equal(derived?.[2]?.variantsComplete, true)
})

test('no installed hotend prints a material: the used ones are named, an unused one is not', () => {
  assert.deepEqual(findFilamentsNoNozzlePrints(project, ['standard', 'high']), [2], 'the 2.85 mm TPU has no nozzle')
  assert.deepEqual(findFilamentsNoNozzlePrints(project, ['standard', 'high'], new Set([1, 3])), [])
  assert.deepEqual(findFilamentsNoNozzlePrints(project, ['tpu-285']), [1, 3], 'nothing but the TPU prints on a TPU-only rack')
  assert.deepEqual(findFilamentsNoNozzlePrints(project, ['tpu-285', 'standard']), [])
  assert.deepEqual(findFilamentsNoNozzlePrints(project, []), [], 'no list, no verdict')
})

test('a hand-made grouping is held to each extruder nozzle and its printable bit', () => {
  const twoNozzles = { ...project, nozzle_volume_type: ['Standard', 'High Flow'] }
  assert.deepEqual(findUnprintableManualGrouping(twoNozzles, ['1', '1', '1']), [2], 'the TPU cannot print on a Standard nozzle')
  assert.deepEqual(findUnprintableManualGrouping(twoNozzles, ['2', '2', '2']), [2, 3], 'slot 3 may not use the second extruder at all')
  assert.deepEqual(findUnprintableManualGrouping({ ...twoNozzles, nozzle_volume_type: ['Hybrid', 'TPU285'] }, ['1', '2', '1']), [])
  assert.deepEqual(findUnprintableManualGrouping(twoNozzles, null), [], 'an automatic grouping is the engine\'s to make')
})
