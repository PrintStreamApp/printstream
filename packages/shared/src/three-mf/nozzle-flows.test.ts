import assert from 'node:assert/strict'
import test from 'node:test'
import { applyNozzleFlowsToProjectSettings, readProjectNozzleFlows } from './nozzle-flows.js'
import { resetNozzleFlowsForNewPrinter } from './nozzle-layout.js'
import { applyNozzleAssignmentToProjectSettings } from './bake-filament-settings.js'
import { buildThreeMfIndex } from './index-parser.js'

/** An H2D as its preset lists it: the left nozzle (extruder 1) first, and TPU High Flow on the right only. */
const h2d: Record<string, unknown> = {
  printer_model: 'Bambu Lab H2D',
  nozzle_diameter: ['0.4', '0.4'],
  physical_extruder_map: ['1', '0'],
  extruder_max_nozzle_count: ['1', '1'],
  printer_extruder_id: ['1', '1', '2', '2', '2'],
  printer_extruder_variant: ['Direct Drive Standard', 'Direct Drive High Flow', 'Direct Drive Standard', 'Direct Drive High Flow', 'Direct Drive TPU High Flow'],
  default_nozzle_volume_type: ['Standard', 'Standard'],
  nozzle_volume_type: ['Standard', 'Standard'],
  extruder_nozzle_stats: ['Standard#2', 'Standard#0'],
  extruder_nozzle_count: ['1', '1'],
  extruder_nozzle_volume_type: ['Standard', 'Standard'],
  filament_colour: ['#FFFFFF', '#000000'],
  flush_volumes_matrix: ['0', '1', '2', '0', '0', '1', '2', '0'],
  flush_multiplier: ['1']
}
const x1c: Record<string, unknown> = {
  printer_model: 'Bambu Lab X1 Carbon', nozzle_diameter: ['0.4'], physical_extruder_map: ['0'], extruder_max_nozzle_count: ['1'],
  printer_extruder_id: ['1', '1'], printer_extruder_variant: ['Direct Drive Standard', 'Direct Drive High Flow'], nozzle_volume_type: ['Standard']
}
const a1 = { ...x1c, printer_model: 'Bambu Lab A1', printer_extruder_id: ['1'], printer_extruder_variant: ['Direct Drive Standard'] }
const sides = (left: unknown, right: unknown) => [{ id: 'nozzle-1', nozzleFlow: left }, { id: 'nozzle-0', nozzleFlow: right }] as never

test('each nozzle flow lands on the extruder the machine preset gives that nozzle', () => {
  const right = applyNozzleFlowsToProjectSettings(h2d, sides('standard', 'high'))
  assert.deepEqual(right.nozzle_volume_type, ['Standard', 'High Flow'])
  assert.deepEqual(right.extruder_nozzle_stats, ['Standard#2', 'High Flow#0'], 'an extruder that prints nothing stays idle')
  assert.equal('extruder_nozzle_volume_type' in right, false, 'the old list would outrank the flows')
  assert.equal('flush_volumes_matrix' in right, false, 'the engine works the purge volumes out again')
  assert.deepEqual(right.flush_multiplier, ['1', '1'], 'one entry for two extruders is refused by the engine')
  assert.deepEqual(h2d.nozzle_volume_type, ['Standard', 'Standard'], 'the input is left alone')
})

test('a flow nobody named stays what the project says', () => {
  const high = { ...h2d, nozzle_volume_type: ['High Flow', 'High Flow'] }
  assert.equal(applyNozzleFlowsToProjectSettings(high, sides(null, undefined)), high)
  assert.equal(applyNozzleFlowsToProjectSettings(high, undefined), high)
  assert.equal(applyNozzleFlowsToProjectSettings(high, sides('high', 'high')), high)
  assert.deepEqual(applyNozzleFlowsToProjectSettings(high, sides(null, 'standard')).nozzle_volume_type, ['High Flow', 'Standard'])
})

test('a flow the machine is not made for is not written', () => {
  assert.equal(applyNozzleFlowsToProjectSettings(h2d, sides('tpu-high', 'e3d-high')), h2d, 'the left side has no TPU variant')
  assert.equal(applyNozzleFlowsToProjectSettings(h2d, sides('tpu-285', null)), h2d)
  const fine = { ...h2d, nozzle_diameter: ['0.2', '0.2'] }
  assert.equal(applyNozzleFlowsToProjectSettings(fine, sides('high', 'high')), fine, 'no 0.2 mm High Flow nozzle is made')
  // Kept from the project where that one exists.
  const high = { ...h2d, nozzle_volume_type: ['High Flow', 'High Flow'] }
  assert.equal(applyNozzleFlowsToProjectSettings(high, sides('tpu-high', null)), high)
})

test('an X1C and an A1 sliced at standard flow keep their project as it is', () => {
  const toolhead = (nozzleFlow: string) => [{ id: 'primary', nozzleFlow }] as never
  for (const project of [x1c, a1, { ...a1, nozzle_volume_type: undefined }]) {
    assert.equal(applyNozzleFlowsToProjectSettings(project, toolhead('standard')), project)
  }
  assert.equal(applyNozzleFlowsToProjectSettings(a1, toolhead('high')), a1, 'the A1 has no High Flow variant')
  assert.deepEqual(applyNozzleFlowsToProjectSettings(x1c, toolhead('high')).nozzle_volume_type, ['High Flow'])
  // A flow another printer left behind is corrected as soon as one is named.
  assert.deepEqual(applyNozzleFlowsToProjectSettings({ ...a1, nozzle_volume_type: ['High Flow'] }, toolhead('high')).nozzle_volume_type, ['Standard'])
})

test('a nozzle rack is left to its own hotend list', () => {
  const h2c = { ...h2d, extruder_max_nozzle_count: ['1', '6'] }
  assert.equal(applyNozzleFlowsToProjectSettings(h2c, sides('high', 'high')), h2c)
  assert.deepEqual(readProjectNozzleFlows(h2c), [])
})

test('the project index names each nozzle flow by the printer side it is on', () => {
  const index = buildThreeMfIndex(null, JSON.stringify({ ...h2d, nozzle_volume_type: ['Standard', 'High Flow'] }))
  assert.deepEqual(index.projectNozzleFlows, [{ extruderId: 0, flow: 'high' }, { extruderId: 1, flow: 'standard' }])
  assert.equal(buildThreeMfIndex(null, JSON.stringify({ ...h2d, nozzle_volume_type: undefined })).projectNozzleFlows, undefined)
})

test('assigning materials to nozzles keeps the flow each nozzle has', () => {
  const high = JSON.stringify({ ...h2d, nozzle_volume_type: ['Standard', 'High Flow'] })
  const assigned = JSON.parse(applyNozzleAssignmentToProjectSettings(high, [{ nozzleId: 0 }, { nozzleId: 1 }] as never)) as Record<string, unknown>
  assert.deepEqual(assigned.extruder_nozzle_stats, ['Standard#1', 'High Flow#1'])
})

test('moving to another printer, or another nozzle size, puts the flows back to the preset', () => {
  const moved = (machine: Record<string, unknown>) => {
    const record: Record<string, unknown> = { ...machine, nozzle_volume_type: ['High Flow', 'High Flow'] }
    resetNozzleFlowsForNewPrinter(record, h2d)
    return record.nozzle_volume_type
  }
  assert.deepEqual(moved(x1c), ['Standard'])
  assert.deepEqual(moved({ ...h2d, printer_model: 'Bambu Lab H2D Pro', default_nozzle_volume_type: ['High Flow', 'Standard'] }), ['High Flow', 'Standard'])
  assert.deepEqual(moved({ ...h2d, nozzle_diameter: ['0.6', '0.6'] }), ['Standard', 'Standard'], 'the nozzles were chosen at 0.4 mm')
  assert.deepEqual(moved(h2d), ['High Flow', 'High Flow'], 'the same printer keeps them')
  // A default per hotend: one name when they agree, none when they do not, which the engine works out.
  const rack = { printer_model: 'Bambu Lab H3C', nozzle_diameter: ['0.4'], extruder_max_nozzle_count: ['3'] }
  assert.deepEqual(moved({ ...rack, default_nozzle_volume_type: ['Standard', 'Standard', 'Standard'] }), ['Standard'])
  assert.equal(moved({ ...rack, default_nozzle_volume_type: ['Standard', 'TPU285', 'Standard'] }), undefined)
})
