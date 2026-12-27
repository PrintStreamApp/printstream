import assert from 'node:assert/strict'
import test from 'node:test'
import { filamentPrintsOnToolhead, findUnprintableGrouping, onlyToolheadOfSize, type GroupingToolhead } from './filamentGroupingRules'

const toolhead = (overrides: Partial<GroupingToolhead> = {}): GroupingToolhead => ({
  id: 'nozzle-1', label: 'Left nozzle', printableBitIndex: 0, nozzleFlow: 'standard', extruderType: 'direct', preferSupport: false, ...overrides
})
const bambu = { filament_vendor: ['Bambu Lab'], from: 'system' }

test('the printable mask is a hard limit by slicer extruder position', () => {
  assert.equal(filamentPrintsOnToolhead({ filament_printable: '2' }, toolhead()), false)
  assert.equal(filamentPrintsOnToolhead({ filament_printable: '2' }, toolhead({ printableBitIndex: 1 })), true)
  assert.equal(filamentPrintsOnToolhead(null, toolhead()), true, 'an unresolved profile is not judged')
})

test('a Bambu filament needs a variant for the nozzle flow', () => {
  const standardOnly = { ...bambu, filament_extruder_variant: ['Direct Drive Standard'] }
  assert.equal(filamentPrintsOnToolhead(standardOnly, toolhead()), true)
  assert.equal(filamentPrintsOnToolhead(standardOnly, toolhead({ nozzleFlow: 'high' })), false)
  const both = { ...bambu, filament_extruder_variant: ['Direct Drive Standard', 'Direct Drive High Flow'] }
  assert.equal(filamentPrintsOnToolhead(both, toolhead({ nozzleFlow: 'high' })), true)
  assert.equal(filamentPrintsOnToolhead({ ...bambu, filament_extruder_variant: ['Something New'] }, toolhead({ nozzleFlow: 'high' })), true, 'no name this client knows')
})

test('a preset with no variant list counts as Standard, and a parentless user preset is never held to its list', () => {
  // BambuStudio defaults a missing list to "Direct Drive Standard" and still keeps other materials
  // off the 2.85 mm TPU nozzle.
  assert.equal(filamentPrintsOnToolhead({ filament_printable: '3' }, toolhead({ nozzleFlow: 'tpu-285' })), false)
  assert.equal(filamentPrintsOnToolhead({ ...bambu }, toolhead({ nozzleFlow: 'high' })), false)
  // Vendor alone does not make the list complete: the preset's base must be a system one.
  const ownPreset = { filament_vendor: ['Bambu Lab'], from: 'User', inherits: '', filament_extruder_variant: ['Direct Drive Standard'] }
  assert.equal(filamentPrintsOnToolhead(ownPreset, toolhead({ nozzleFlow: 'high' })), true)
  assert.equal(filamentPrintsOnToolhead({ ...ownPreset, inherits: 'Bambu PLA Basic @BBL H2D' }, toolhead({ nozzleFlow: 'high' })), false)
})

test('any other filament may use every ordinary nozzle, and the 2.85 mm TPU nozzle is exclusive both ways', () => {
  const custom = { filament_vendor: ['Generic'], filament_extruder_variant: ['Direct Drive Standard'] }
  assert.equal(filamentPrintsOnToolhead(custom, toolhead({ nozzleFlow: 'high' })), true)
  assert.equal(filamentPrintsOnToolhead(custom, toolhead({ nozzleFlow: 'tpu-285' })), false)
  const tpu = { filament_vendor: ['Generic'], filament_extruder_variant: ['Direct Drive TPU285'] }
  assert.equal(filamentPrintsOnToolhead(tpu, toolhead({ nozzleFlow: 'tpu-285' })), true)
  assert.equal(filamentPrintsOnToolhead(tpu, toolhead()), false)
})

test('a grouping names each material that sits on a nozzle that cannot print it', () => {
  const toolheads = [toolhead(), toolhead({ id: 'nozzle-0', label: 'Right nozzle', printableBitIndex: 1 })]
  const filaments = [{ id: 1, label: 'PLA' }, { id: 2, label: 'TPU' }, { id: 3, label: 'PETG' }]
  const configs = { 1: { filament_printable: '3' }, 2: { filament_printable: '2' }, 3: null }
  assert.deepEqual(
    findUnprintableGrouping(filaments, { 1: 'nozzle-1', 2: 'nozzle-1', 3: 'nozzle-1' }, configs, toolheads),
    [{ filamentId: 2, filamentLabel: 'TPU', toolheadId: 'nozzle-1', toolheadLabel: 'Left nozzle' }]
  )
  assert.deepEqual(findUnprintableGrouping(filaments, { 2: 'nozzle-0' }, configs, toolheads), [])
})

test('one nozzle of the print size leaves no grouping to choose', () => {
  const pair = [{ id: 'nozzle-1', nozzleDiameter: 0.4 }, { id: 'nozzle-0', nozzleDiameter: 0.6 }]
  assert.equal(onlyToolheadOfSize(pair, 0.4, false)?.id, 'nozzle-1')
  assert.equal(onlyToolheadOfSize(pair, 0.2, false), null)
  assert.equal(onlyToolheadOfSize(pair, 0.4, true), null, 'different extruder kinds always keep the grouping')
  assert.equal(onlyToolheadOfSize([{ id: 'a', nozzleDiameter: 0.4 }, { id: 'b', nozzleDiameter: 0.4 }], 0.4, false), null)
  assert.equal(onlyToolheadOfSize([{ id: 'a', nozzleDiameter: 0.4 }, { id: 'b', nozzleDiameter: null }], 0.4, false), null)
})
