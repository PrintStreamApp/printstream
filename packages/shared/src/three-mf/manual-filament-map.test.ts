import assert from 'node:assert/strict'
import test from 'node:test'
import {
  applyFilamentGroupingOriginToModelSettings,
  applyFilamentGroupingOriginToProjectSettings,
  applyManualFilamentMapToModelSettings,
  buildManualNozzleAssignment,
  clearManualFilamentMapFromModelSettings,
  clearManualFilamentMapFromProjectSettings,
  isHandMadeFilamentMapMode,
  modelSettingsCarriesManualFilamentMap,
  resolveNozzleManualGrouping,
  readAuthoredManualFilamentMap
} from './manual-filament-map.js'

test('manual nozzle assignment accepts slice-target mappings and covers unassigned slots', () => {
  const assignment = buildManualNozzleAssignment({
    physical_extruder_map: ['1', '0'],
    filament_colour: ['#FFFFFF', '#000000', '#00FF00']
  }, [
    { projectFilamentId: 1, toolheadId: 'nozzle-1' },
    { projectFilamentId: 2, toolheadId: 'nozzle-0' },
    { projectFilamentId: 3 }
  ])
  assert.deepEqual(assignment, { filament_map_mode: 'Manual', filament_map: ['1', '2', '1'] })
})

test('manual nozzle assignment also accepts parsed filament metadata', () => {
  const assignment = buildManualNozzleAssignment(
    { physical_extruder_map: ['0', '1'] },
    new Map([[1, { nozzleId: 1 }], [2, { nozzleId: 0 }]])
  )
  assert.deepEqual(assignment?.filament_map, ['2', '1'])
})

test('model settings receives one escaped manual map on every plate', () => {
  const rewritten = applyManualFilamentMapToModelSettings(
    '<config><plate><metadata key="filament_map_mode" value="Auto For Flush"/></plate><plate><metadata key="name" value="Two"/></plate></config>',
    '2 1'
  )
  assert.equal(rewritten.match(/key="filament_map_mode" value="Manual"/g)?.length, 2)
  assert.equal(rewritten.match(/key="filament_maps" value="2 1"/g)?.length, 2)
  assert.ok(!rewritten.includes('Auto For Flush'))
})

test('authored manual maps are complete and valid', () => {
  assert.deepEqual(readAuthoredManualFilamentMap({
    filament_map_mode: 'Manual',
    filament_map: ['2', '1'],
    filament_settings_id: ['PLA', 'PETG']
  }), ['2', '1'])
  assert.equal(readAuthoredManualFilamentMap({ filament_map_mode: 'Auto For Flush' }), null)
  assert.throws(
    () => readAuthoredManualFilamentMap({ filament_map_mode: 'Manual', filament_map: ['1'], filament_type: ['PLA', 'PETG'] }),
    /1 of 2 material slots/
  )
  assert.throws(
    () => readAuthoredManualFilamentMap({
      filament_map_mode: 'Manual',
      filament_map: ['3'],
      physical_extruder_map: ['1', '0']
    }),
    /extruder this machine does not have/
  )
})

test('clears inherited manual maps from project and every plate', () => {
  assert.deepEqual(clearManualFilamentMapFromProjectSettings({
    filament_map_mode: 'Manual',
    filament_map: ['2', '1'],
    filament_type: ['PLA', 'PETG']
  }), { filament_type: ['PLA', 'PETG'] })

  const source = '<config><plate><metadata value="Manual" key="filament_map_mode"/><metadata value="2 1" key="filament_maps"/></plate><plate><metadata key="name" value="Two"/><metadata key="filament_map_mode" value="Manual"/></plate></config>'
  assert.equal(modelSettingsCarriesManualFilamentMap(source), true)
  const cleared = clearManualFilamentMapFromModelSettings(source)
  assert.equal(modelSettingsCarriesManualFilamentMap(cleared), false)
  assert.doesNotMatch(cleared, /key="filament_maps"/)
  assert.match(cleared, /key="name" value="Two"/)
})

test('a save records whether the nozzle grouping was made by hand', () => {
  const h2d = { physical_extruder_map: ['1', '0'], filament_colour: ['#111111', '#222222', '#333333'] }
  const saved = (settings: Record<string, unknown>, nozzleIds: Array<number | null>, mixedSlot = -1) => JSON.parse(
    applyFilamentGroupingOriginToProjectSettings(
      JSON.stringify(settings),
      nozzleIds.map((nozzleId, index) => ({ nozzleId, ...(index === mixedSlot ? { mixedFilament: {} } : {}) }))
    )
  ) as Record<string, unknown>

  // Runtime nozzle 1 is the left one, which this machine counts as its first extruder.
  const byHand = saved(h2d, [1, 0, 0])
  assert.deepEqual([byHand.filament_map_mode, byHand.filament_map], ['Manual', ['1', '2', '2']])

  // A mixed slot is a recipe and names no nozzle, so it does not stand in the way.
  assert.equal(saved(h2d, [1, 0, null], 2).filament_map_mode, 'Manual')

  // Handing the grouping back to the slicer drops the claim and keeps the map's length.
  const handedBack = saved({ ...h2d, filament_map_mode: 'Manual', filament_map: ['1', '2', '2'] }, [null, null, null])
  assert.deepEqual([handedBack.filament_map_mode, handedBack.filament_map], [undefined, ['1', '2', '2']])

  // Half a grouping, an automatic project and a single-nozzle machine are left exactly as they were.
  const automatic = { ...h2d, filament_map_mode: 'Auto For Flush' }
  assert.deepEqual(saved(automatic, [1, null, null]), automatic)
  assert.deepEqual(saved(automatic, [null, null, null]), automatic)
  assert.deepEqual(saved({ physical_extruder_map: ['0'] }, [0, 0]), { physical_extruder_map: ['0'] })
})

test('a save keeps the plates in step with who made the grouping', () => {
  const project = JSON.stringify({ physical_extruder_map: ['1', '0'], filament_colour: ['#111111', '#222222'] })
  const plates = (mode: string) => `<config><plate><metadata key="plater_id" value="1"/><metadata key="filament_map_mode" value="${mode}"/><metadata key="filament_maps" value="1 1"/></plate></config>`
  const saved = (xml: string, nozzleIds: Array<number | null>) =>
    applyFilamentGroupingOriginToModelSettings(xml, project, nozzleIds.map((nozzleId) => ({ nozzleId })))

  // Made by hand: every plate says so, with the map in the machine's extruder order.
  const byHand = saved(plates('Auto For Flush'), [0, 1])
  assert.match(byHand, /key="filament_map_mode" value="Manual"/)
  assert.match(byHand, /key="filament_maps" value="2 1"/)

  // Handed back to the slicer: a plate's leftover Manual goes, so reopening does not bring it back.
  assert.equal(modelSettingsCarriesManualFilamentMap(saved(plates('Manual'), [null, null])), false)

  // An automatic plate, half a grouping and a single-nozzle project are left exactly as they were.
  assert.equal(saved(plates('Auto For Match'), [null, null]), plates('Auto For Match'))
  assert.equal(saved(plates('Manual'), [0, null]), plates('Manual'))
  assert.equal(
    applyFilamentGroupingOriginToModelSettings(plates('Manual'), JSON.stringify({ physical_extruder_map: ['0'] }), [{ nozzleId: null }]),
    plates('Manual')
  )
})

// BambuStudio stores Custom grouping on a rack printer as "Nozzle Manual". Code that tested for the
// literal "Manual" left such a project's mode in place, and the engine refuses it (exit 254).
test('Nozzle Manual is a hand-made grouping everywhere, and is kept only as far as we can say it', () => {
  assert.equal(isHandMadeFilamentMapMode('Nozzle Manual'), true)
  assert.equal(isHandMadeFilamentMapMode(['manual']), true)
  assert.equal(isHandMadeFilamentMapMode('Auto For Flush'), false)

  const plate = '<config><plate><metadata key="filament_map_mode" value="Nozzle Manual"/><metadata key="filament_maps" value="1 1"/></plate></config>'
  assert.equal(modelSettingsCarriesManualFilamentMap(plate), true)

  const colours = { filament_colour: ['#111111', '#222222'] }
  assert.deepEqual(resolveNozzleManualGrouping({ ...colours, physical_extruder_map: ['1', '0'], filament_map: ['2', '1'] }, plate), { keptByExtruder: ['2', '1'] })
  assert.deepEqual(resolveNozzleManualGrouping({ ...colours, physical_extruder_map: ['0'], filament_map: ['1', '1'] }, plate), { handedToSlicer: true })
  assert.deepEqual(resolveNozzleManualGrouping({ ...colours, physical_extruder_map: ['1', '0'], filament_map: ['2'] }, plate), { handedToSlicer: true }, 'a short map cannot be kept')
  assert.deepEqual(resolveNozzleManualGrouping({ ...colours, physical_extruder_map: ['0'], filament_map_mode: 'Nozzle Manual' }, null), { handedToSlicer: true })
  assert.equal(resolveNozzleManualGrouping({ ...colours, physical_extruder_map: ['1', '0'], filament_map_mode: 'Manual', filament_map: ['2', '1'] }, null), null)

  // A save that hands the grouping back clears it from the plates and the project alike.
  const project = JSON.stringify({ ...colours, physical_extruder_map: ['1', '0'], filament_map_mode: 'Nozzle Manual', filament_map: ['2', '1'] })
  const handedBack = [{ nozzleId: null }, { nozzleId: null }]
  assert.equal(modelSettingsCarriesManualFilamentMap(applyFilamentGroupingOriginToModelSettings(plate, project, handedBack)), false)
  assert.equal('filament_map_mode' in JSON.parse(applyFilamentGroupingOriginToProjectSettings(project, handedBack)), false)
})
