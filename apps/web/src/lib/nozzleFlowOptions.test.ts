import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { PrinterStatus, SlicingPresetSummary } from '@printstream/shared'
import { applyNozzleFlowsToProjectSettings } from '@printstream/shared/three-mf'
import { hotendsDecideNozzleFlow, machineNozzleFlowOptions, nozzleFlowFields, offeredNozzleFlows, toolheadsForSave } from './nozzleFlowOptions'
import { buildSliceDialogToolheads } from './slicingPresetMatching'

const h2d = [{ extruderId: 0, flows: ['standard' as const, 'high' as const, 'tpu-high' as const] }, { extruderId: 1, flows: ['standard' as const, 'high' as const] }]

test('the dialog offers what the preset lists, and only Standard when none says', () => {
  const preset = { id: 'h2d', nozzleFlows: h2d } as unknown as SlicingPresetSummary
  assert.deepEqual(offeredNozzleFlows(machineNozzleFlowOptions({ id: 'project' } as unknown as SlicingPresetSummary, [preset]), 0), ['standard', 'high', 'tpu-high'])
  assert.deepEqual(offeredNozzleFlows(h2d, 1), ['standard', 'high'], 'each nozzle has its own list')
  assert.deepEqual(offeredNozzleFlows(machineNozzleFlowOptions(null, []), 0), ['standard'])
  assert.deepEqual(['H3C', 'P3C', 'H2C', 'H2D', 'A1'].map(hotendsDecideNozzleFlow), [true, true, true, false, false])
})

test('a pick lands on the nozzles made in that flow', () => {
  const flows = (picked: 'tpu-high' | 'high', status?: PrinterStatus) => buildSliceDialogToolheads('0.4', { 0: picked, 1: picked }, status, 'H2D', undefined, h2d).map((toolhead) => toolhead.nozzleFlow)
  assert.deepEqual(flows('tpu-high'), ['standard', 'tpu-high'])
  assert.deepEqual(flows('high'), ['high', 'high'])
  // An old nozzle name says nothing about flow, so the pick stands.
  const p1s = { nozzles: [{ extruderId: 0, diameter: '0.4', typeCode: 'HARDENED_STEEL', flow: 'standard' }] } as unknown as PrinterStatus
  assert.deepEqual(buildSliceDialogToolheads('0.4', { 0: 'high' }, p1s, 'P1S').map((toolhead) => toolhead.nozzleFlow), ['high'])
})

test('a save with no flow picked leaves the project alone, whatever the printer reports or the slicer offers', () => {
  const project = {
    nozzle_diameter: ['0.4'], printer_extruder_id: ['1', '1', '1'], printer_extruder_variant: ['Direct Drive Standard', 'Direct Drive High Flow', 'Direct Drive E3D High Flow'],
    nozzle_volume_type: ['E3D High Flow'], filament_colour: ['#FFFFFF'], flush_volumes_matrix: ['0']
  }
  const reported = { nozzles: [{ extruderId: 0, diameter: '0.4', typeCode: 'HS01', flow: 'standard' }] } as unknown as PrinterStatus
  const states = [{ extruderId: 0, flow: 'e3d-high' as const }]
  const offered = [{ extruderId: 0, flows: ['standard' as const, 'high' as const] }]
  for (const status of [reported, undefined]) {
    const toolheads = buildSliceDialogToolheads('0.4', {}, status, 'P2S', states, offered)
    assert.equal(applyNozzleFlowsToProjectSettings(project, toolheadsForSave(toolheads, {})), project)
  }
  const picked = toolheadsForSave(buildSliceDialogToolheads('0.4', { 0: 'high' }, undefined, 'P2S', states, offered), { 0: 'high' })
  assert.deepEqual(applyNozzleFlowsToProjectSettings(project, picked).nozzle_volume_type, ['High Flow'])
})

test('a save states only the nozzle whose flow was picked', () => {
  const toolheads = buildSliceDialogToolheads('0.4', { 1: 'high' }, undefined, 'H2D', undefined, h2d)
  assert.deepEqual(toolheadsForSave(toolheads, { 1: 'high' }).map((toolhead) => toolhead.nozzleFlow), ['high', null])
  // The printer reports another flow than the one picked, or the nozzle is not made in it.
  const reported = { nozzles: [{ extruderId: 1, diameter: '0.4', typeCode: 'HS01', flow: 'standard' }, { extruderId: 0, diameter: '0.4', typeCode: 'HS01', flow: 'standard' }] } as unknown as PrinterStatus
  const saved = (picked: 'high' | 'tpu-high', status?: PrinterStatus) =>
    toolheadsForSave(buildSliceDialogToolheads('0.4', { 1: picked }, status, 'H2D', undefined, h2d), { 1: picked }).map((toolhead) => toolhead.nozzleFlow)
  assert.deepEqual(saved('high', reported), [null, null])
  assert.deepEqual(saved('tpu-high'), [null, null])
})

test('two fixed nozzles get a choice each, and every other printer one', () => {
  const fields = (model: string, options: Parameters<typeof nozzleFlowFields>[1], reported: number[] = [], hotendsDecide = false) =>
    nozzleFlowFields(buildSliceDialogToolheads('0.4', { 1: 'high' }, undefined, model, undefined, options), options, reported, hotendsDecide)
      .map(({ nozzleLabel, flows, options: offered, fixed }) => [nozzleLabel, flows, offered.length, fixed])

  assert.deepEqual(fields('H2D', h2d), [['Left nozzle', ['high'], 2, false], ['Right nozzle', ['standard'], 3, false]])
  assert.deepEqual(fields('H2D', h2d, [0]), [['Left nozzle', ['high'], 2, false], ['Right nozzle', ['standard'], 3, true]], 'the printer names one of them')
  assert.deepEqual(fields('H2D', h2d, [0, 1]), [[null, ['high', 'standard'], 2, true]], 'nothing to pick on either')
  const standardOnly = [0, 1].map((extruderId) => ({ extruderId, flows: ['standard' as const] }))
  assert.deepEqual(fields('H2D', standardOnly), [[null, ['standard', 'standard'], 1, false]])
  assert.equal(fields('H2C', h2d, [], true).length, 1)
  assert.deepEqual(fields('P2S', [h2d[1]!].map((entry) => ({ ...entry, extruderId: 0 }))), [[null, ['standard'], 2, false]])
})
