import assert from 'node:assert/strict'
import test from 'node:test'
import { applyFilamentList } from './bake-filament-settings.js'
import { dropFilamentDevValueCounts, rewriteFilamentDevValues } from './filament-dev-values.js'

const TEMPERATURE = 'filament_dev_ams_drying_temperature'
const COUNTS = 'filament_dev_value_count'

/** PLA saved with four drying values, PETG with eight, as a 2.9.2 project mixes them. */
function project(): Record<string, unknown> {
  return {
    filament_colour: ['#FFFFFF', '#000000'],
    filament_type: ['PLA', 'PETG'],
    filament_settings_id: ['My PLA', 'My PETG'],
    [TEMPERATURE]: ['45', '45', '45', '45', '65', '65', '65', '65', '70', '70', '70', '70'],
    [COUNTS]: [`${TEMPERATURE}:4,8`]
  }
}

const slot = (sourceIndex: number, type: string, settingsId: string) => ({ sourceIndex, type, settingsId, color: '#FFFFFF' })

test('reordering materials moves each one\'s drying values and counts with it', () => {
  const next = JSON.parse(applyFilamentList(JSON.stringify(project()), [
    slot(1, 'PETG', 'My PETG'), slot(0, 'PLA', 'My PLA')
  ])) as Record<string, unknown>

  assert.deepEqual(next[TEMPERATURE], ['65', '65', '65', '65', '70', '70', '70', '70', '45', '45', '45', '45'])
  assert.deepEqual(next[COUNTS], [`${TEMPERATURE}:8,4`])
})

test('an unchanged material list leaves the drying values as they were', () => {
  const next = JSON.parse(applyFilamentList(JSON.stringify(project()), [
    slot(0, 'PLA', 'My PLA'), slot(1, 'PETG', 'My PETG')
  ])) as Record<string, unknown>

  assert.deepEqual(next[TEMPERATURE], project()[TEMPERATURE])
  assert.deepEqual(next[COUNTS], project()[COUNTS])
})

test('a changed material takes its preset\'s drying values and the others keep theirs', () => {
  const record = project()
  rewriteFilamentDevValues(record, 2, [
    { sourceSlot: null, preset: { [TEMPERATURE]: ['80', '85'] } },
    { sourceSlot: 1 }
  ])

  assert.deepEqual(record[TEMPERATURE], ['80', '85', '65', '65', '65', '65', '70', '70', '70', '70'])
  assert.deepEqual(record[COUNTS], [`${TEMPERATURE}:2,8`])
})

test('a changed material with no known preset never keeps the old drying values', () => {
  const record = project()
  rewriteFilamentDevValues(record, 2, [{ sourceSlot: null }, { sourceSlot: 1 }])

  assert.equal(TEMPERATURE in record, false)
  assert.equal(COUNTS in record, false)
})

test('a project without counts is split evenly and gains no counts', () => {
  const record: Record<string, unknown> = { [TEMPERATURE]: ['45', '46', '65', '66'] }
  rewriteFilamentDevValues(record, 2, [{ sourceSlot: 1 }])

  assert.deepEqual(record, { [TEMPERATURE]: ['65', '66'] })
})

test('counts of a rewritten option are forgotten and the rest are kept', () => {
  const record: Record<string, unknown> = { [COUNTS]: [`${TEMPERATURE}:4,8`, 'filament_dev_ams_drying_time:1,1'] }
  dropFilamentDevValueCounts(record, [TEMPERATURE])
  assert.deepEqual(record[COUNTS], ['filament_dev_ams_drying_time:1,1'])
})

test('the nozzle layout of a two-nozzle printer survives a change of two materials', () => {
  const layout = {
    extruder_nozzle_count: ['1', '1'],
    extruder_nozzle_volume_type: ['Standard', 'High Flow'],
    extruder_nozzle_diameter: ['0.4', '0.2'],
    extruder_nozzle_slot: ['0', '1'],
    ams_nozzle_idx: ['0', '1']
  }
  const next = JSON.parse(applyFilamentList(JSON.stringify({ ...project(), ...layout }), [
    slot(1, 'PETG', 'My PETG'), slot(0, 'ABS', 'My ABS')
  ])) as Record<string, unknown>

  for (const [key, value] of Object.entries(layout)) assert.deepEqual(next[key], value, key)
})
