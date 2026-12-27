/** Metadata-only regressions for sliced nozzle-group resolution; no customer geometry. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildThreeMfIndex } from './index-parser.js'
import { applyNozzleAssignmentToProjectSettings, rewriteSliceInfoNozzleGroups } from './bake-filament-settings.js'

const projectSettings = JSON.stringify({
  filament_type: Array(6).fill('PLA'),
  physical_extruder_map: ['1', '0'],
  filament_nozzle_map: ['1', '0', '0', '0', '0', '0'],
  extruder_nozzle_stats: ['Standard#1', 'High Flow#6']
})

function plate(index: number, groups: number[], extruders: number[]): string {
  return `<plate><metadata key="index" value="${index}"/>${groups.map((group, i) =>
    `<filament id="${i + 1}" group_id="${group}" type="PLA" used_g="1"/>`
  ).join('')}${extruders.map((extruder, id) =>
    `<nozzle id="${id}" extruder_id="${extruder}" nozzle_diameter="0.4"/>`
  ).join('')}</plate>`
}

const slicedPlate = plate(1, [5, 4, 3, 0, 2, 1], [1, 2, 2, 2, 2, 2])
const expected = [0, 0, 0, 1, 0, 0]

test('sliced group ids resolve through nozzle ids and one-based extruder ids', () => {
  const index = buildThreeMfIndex(`<config>${slicedPlate}</config>`, projectSettings, new Map(), new Map())
  assert.deepEqual(index.projectFilaments.map((f) => f.nozzleId), expected)
  assert.deepEqual(index.plates[0]?.filaments.map((f) => f.nozzleId), expected)
})

test('each plate resolves its own nozzle table and filament assignment', () => {
  const xml = `<config>${slicedPlate}${plate(2, [0, 1], [2, 1])}</config>`
  const index = buildThreeMfIndex(xml, projectSettings, new Map(), new Map())
  assert.deepEqual(index.plates[0]?.filaments.map((f) => f.nozzleId), expected)
  assert.deepEqual(index.plates[1]?.filaments.map((f) => f.nozzleId), [0, 1])
  // The project-wide summary retains its legacy last-record precedence; plate values are scoped.
  assert.deepEqual(index.projectFilaments.slice(0, 2).map((f) => f.nozzleId), [0, 1])
})

test('explicit sliced nozzle records outrank stale single-active project statistics', () => {
  const settings = JSON.stringify({ ...JSON.parse(projectSettings), extruder_nozzle_stats: ['Standard#1', 'High Flow#0'] })
  const index = buildThreeMfIndex(slicedPlate, settings, new Map(), new Map())
  assert.deepEqual(index.plates[0]?.filaments.map((f) => f.nozzleId), expected)
})

test('legacy slices without nozzle records retain their direct extruder groups', () => {
  const xml = plate(1, [0, 1], [])
  const index = buildThreeMfIndex(xml, projectSettings, new Map(), new Map())
  assert.deepEqual(index.plates[0]?.filaments.map((f) => f.nozzleId), [1, 0])
})

test('missing nozzle references never fall back to treating a group as an extruder', () => {
  const xml = plate(1, [0, 1], [2])
  const index = buildThreeMfIndex(xml, projectSettings, new Map(), new Map())
  assert.deepEqual(index.plates[0]?.filaments.map((f) => f.nozzleId), [0, null])
})

test('multiple groups on one extruder resolve, while multiple physical heads stay unknown', () => {
  const xml = plate(1, [0, 1], [1, 2, 2]).replace('group_id="0"', 'group_id="1,2"').replace('group_id="1"', 'group_id="0,1"')
  const index = buildThreeMfIndex(xml, projectSettings, new Map(), new Map())
  assert.deepEqual(index.plates[0]?.filaments.map((f) => f.nozzleId), [0, null])
})

test('plate scoping preserves ordinal indexes when legacy metadata omits explicit indexes', () => {
  const xml = `<config>${slicedPlate}${plate(2, [0, 1], [2, 1])}</config>`
    .replaceAll(/<metadata key="index" value="\d+"\/>/g, '')
  const index = buildThreeMfIndex(xml, projectSettings, new Map(), new Map())
  assert.deepEqual(index.plates[0]?.filaments.map((f) => f.nozzleId), expected)
  assert.deepEqual(index.plates[1]?.filaments.map((f) => f.nozzleId), [0, 1])
})

test('editor nozzle assignments round-trip through existing plate-local nozzle records', () => {
  const filaments = expected.map((nozzleId, sourceIndex) => ({ color: '#FFFFFF', sourceIndex, nozzleId: 1 - nozzleId }))
  const settings = applyNozzleAssignmentToProjectSettings(projectSettings, filaments)
  const xml = rewriteSliceInfoNozzleGroups(slicedPlate, filaments, ['1', '0'])
  const index = buildThreeMfIndex(xml, settings, new Map(), new Map())
  assert.deepEqual(index.projectFilaments.map((f) => f.nozzleId), expected.map((id) => 1 - id))
  assert.deepEqual(index.plates[0]?.filaments.map((f) => f.nozzleId), expected.map((id) => 1 - id))
})

test('a partial editor nozzle reassignment preserves the other filament groups and table rows', () => {
  const xml = rewriteSliceInfoNozzleGroups(slicedPlate, [{ color: '#FFFFFF', sourceIndex: 0, nozzleId: 1 }], ['1', '0'])
  const index = buildThreeMfIndex(xml, projectSettings, new Map(), new Map())
  assert.deepEqual(index.plates[0]?.filaments.map((f) => f.nozzleId), [1, 0, 0, 1, 0, 0])
  assert.ok(xml.includes('<nozzle id="5" extruder_id="2" nozzle_diameter="0.4"/>'))
})

test('moving to a previously unused head creates a table row without changing the other filaments', () => {
  const original = plate(1, [0, 0], [1])
  const xml = rewriteSliceInfoNozzleGroups(original, [{ color: '#FFFFFF', sourceIndex: 0, nozzleId: 0 }], ['1', '0'])
  const index = buildThreeMfIndex(xml, projectSettings, new Map(), new Map())
  assert.deepEqual(index.plates[0]?.filaments.map((f) => f.nozzleId), [0, 1])
  assert.ok(xml.includes('<nozzle id="1" extruder_id="2" nozzle_diameter="0.4"/>'))
})

test('the editor writer resolves nozzle ids independently for each plate', () => {
  const original = `<config>${plate(1, [0, 1], [1, 2])}${plate(2, [0, 1], [2, 1])}</config>`
  const filaments = [0, 1].map((nozzleId, sourceIndex) => ({ color: '#FFFFFF', sourceIndex, nozzleId }))
  const xml = rewriteSliceInfoNozzleGroups(original, filaments, ['1', '0'])
  const index = buildThreeMfIndex(xml, applyNozzleAssignmentToProjectSettings(projectSettings, filaments), new Map(), new Map())
  assert.deepEqual(index.plates.map((p) => p.filaments.map((f) => f.nozzleId)), [[0, 1], [0, 1]])
})

test('a grouping counts as made by hand only when a plate or the project says Manual', () => {
  const byHand = (modelSettingsXml: string | null, settings: Record<string, unknown> = {}) => buildThreeMfIndex(
    null, JSON.stringify({ ...JSON.parse(projectSettings), ...settings }), new Map(), new Map(), null, modelSettingsXml
  ).filamentGroupingByHand
  const plateMode = (...modes: string[]) => `<config>${modes.map((mode, index) =>
    `<plate><metadata key="plater_id" value="${index + 1}"/><metadata key="filament_map_mode" value="${mode}"/></plate>`
  ).join('')}</config>`

  assert.equal(byHand(plateMode('Auto For Flush')), false, 'a recorded nozzle is then only the last result')
  assert.equal(byHand(plateMode('Auto For Flush', 'Manual')), true)
  assert.equal(byHand(plateMode('Nozzle Manual')), true)
  assert.equal(byHand(null), false)
  assert.equal(byHand(null, { filament_map_mode: 'Manual' }), true)
  assert.equal(byHand(plateMode('Auto For Match'), { filament_map_mode: 'Manual' }), true, 'a save here records it on the project')
})

test('a sliced filament carries the flow of its nozzle and whether it is printed on its own', () => {
  const sliceInfo = '<config><plate><metadata key="index" value="1"/>'
    + '<filament id="1" type="PLA" used_g="1" nozzle_diameter="0.40" volume_type="High Flow" directly_used="true"/>'
    + '<filament id="2" type="PLA" used_g="1" nozzle_diameter="0.40" volume_type="Hybrid" directly_used="false"/>'
    + '<filament id="3" type="PLA" used_g="1"/>'
    + '</plate></config>'
  const filaments = buildThreeMfIndex(sliceInfo, projectSettings, new Map(), new Map()).plates[0]?.filaments ?? []
  assert.deepEqual(filaments.map((f) => [f.nozzleFlow, f.directlyUsed]), [['high', true], [undefined, false], [undefined, undefined]])
})

// On an H2C a "Nozzle Manual" project's `filament_nozzle_map` counts hotends of the rack. Read as
// an extruder, hotend 3 named a nozzle the printer does not have and the grouping was dropped.
test('a Nozzle Manual project on a two-extruder rack printer names each filament\'s extruder', () => {
  const settings = JSON.stringify({
    filament_type: ['PLA', 'PLA', 'PLA'], filament_colour: ['#111111', '#222222', '#333333'],
    physical_extruder_map: ['1', '0'], filament_map_mode: 'Nozzle Manual',
    filament_map: ['1', '2', '2'], filament_nozzle_map: ['0', '3', '5']
  })
  const index = buildThreeMfIndex(null, settings, new Map(), new Map())
  assert.equal(index.filamentGroupingByHand, true)
  // Extruder 1 is the left nozzle (runtime 1), extruder 2 the right one (runtime 0).
  assert.deepEqual(index.projectFilaments.map((filament) => filament.nozzleId), [1, 0, 0])
})
