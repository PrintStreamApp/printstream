/** Picking a nozzle size per material: what the rows show, and what the slice request and saved project record. */
import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import type { LibraryFile, SlicingPresetSummary, ThreeMfIndex } from '@printstream/shared'
import { installJsdomGlobals } from '../../test-utils/jsdom'
import type { MixedNozzleTarget } from '../../lib/mixedNozzleSizes'
import { buildSliceMaterialOptions } from '../../lib/slicingPresetMatching'
import type { SliceProjectFilament } from './useMaterialSlots'

const dom = installJsdomGlobals()

const { renderHook, act, cleanup } = await import('@testing-library/react')
const { useMaterialSlots } = await import('./useMaterialSlots')

afterEach(() => { cleanup() })
after(() => { dom.window.close() })

const FILE = { id: 'f1', name: 'Sign.3mf', kind: '3mf', projectFilamentChips: [] } as unknown as LibraryFile
const machine = (size: string) => ({
  id: `builtin:machine:${size}`, kind: 'machine', source: 'builtin', name: `Bambu Lab H3C ${size} nozzle`,
  printerModels: ['Bambu Lab H3C'], nozzleDiameters: [Number(size)]
}) as SlicingPresetSummary
const filament = (name: string, size: string) => ({
  id: `builtin:filament:${name}:${size}`, kind: 'filament', source: 'builtin',
  name: `${name} @BBL H3C${size === '0.4' ? '' : ` ${size} nozzle`}`, compatiblePrinters: [`Bambu Lab H3C ${size} nozzle`]
}) as SlicingPresetSummary

const PLA = filament('Bambu PLA Basic', '0.4')
const PLA_FINE = filament('Bambu PLA Basic', '0.2')
const CARBON = filament('Bambu PLA-CF', '0.4')
const PROFILES = [PLA, PLA_FINE, CARBON]
const MATERIAL_OPTIONS = buildSliceMaterialOptions([PLA, CARBON], [])
const MACHINE = machine('0.4')
const TARGET: MixedNozzleTarget = { model: 'H3C', mainSize: '0.4', sizes: ['0.2', '0.4'], machineProfiles: [MACHINE, machine('0.2')] }
const SLOTS: SliceProjectFilament[] = [1, 2].map((projectFilamentId) => ({ projectFilamentId, label: 'PLA', color: '#111111', nozzleId: null, usedOnSelectedPlate: true }))

function renderSlots(input: { target?: MixedNozzleTarget | null; projectSizes?: string[]; toolheadOptions?: Array<{ id: string }> } = {}) {
  const bakedIndex = input.projectSizes
    ? { plates: [], projectFilaments: input.projectSizes.map((nozzleDiameter, index) => ({ id: index + 1, nozzleDiameter })) } as unknown as ThreeMfIndex
    : null
  const props = {
    file: FILE, bakedIndex, baseProjectFilaments: SLOTS, filamentProfiles: PROFILES, compatibleFilamentProfiles: [PLA, CARBON],
    materialOptions: MATERIAL_OPTIONS, selectedMachineProfile: MACHINE, mixedNozzles: input.target === undefined ? TARGET : input.target,
    toolheadOptions: input.toolheadOptions
  }
  const view = renderHook(() => useMaterialSlots(props))
  act(() => { view.result.current.setFilamentMaterialOptionIds({ 1: `profile:${PLA.id}`, 2: `profile:${PLA.id}` }) })
  return view
}

test('one material can use a finer nozzle, with its own preset for that size', () => {
  const { result } = renderSlots()
  assert.equal(result.current.materialNozzleSizes?.byId, null, 'off until asked for')
  assert.deepEqual(result.current.filamentMappingResult.mappings.map((mapping) => mapping.nozzleDiameter), [null, null])

  act(() => { result.current.materialNozzleSizes!.setMixed(true) })
  act(() => { result.current.materialNozzleSizes!.setSize(2, '0.2') })
  assert.deepEqual(result.current.materialNozzleSizes?.byId, { 1: '0.4', 2: '0.2' })
  const { mappings } = result.current.filamentMappingResult
  assert.deepEqual(mappings.map(({ profileId, nozzleDiameter }) => [profileId, nozzleDiameter]), [[PLA.id, 0.4], [PLA_FINE.id, 0.2]])
  assert.deepEqual(result.current.desiredFilaments?.map(({ settingsId, nozzleDiameter }) => [settingsId, nozzleDiameter]), [[PLA.name, 0.4], [PLA_FINE.name, 0.2]])

  act(() => { result.current.materialNozzleSizes!.setMixed(false) })
  assert.equal(result.current.materialNozzleSizes?.byId, null)
  assert.deepEqual(result.current.desiredFilaments?.map((entry) => entry.nozzleDiameter), [null, null])
})

test('a material without a preset for its size stops the slice instead of using another size', () => {
  const { result } = renderSlots()
  act(() => { result.current.materialNozzleSizes!.setSize(2, '0.2') })
  act(() => { result.current.setFilamentMaterialOptionIds((current) => ({ ...current, 2: `profile:${CARBON.id}` })) })
  assert.deepEqual(result.current.filamentMappingResult.unresolved.map(({ projectFilamentId, reason }) => [projectFilamentId, reason]), [[2, 'noPresetForNozzle']])
})

test('sizes saved in a project come back, and stay off once turned off', () => {
  const { result, rerender } = renderSlots({ projectSizes: ['0.4', '0.2'] })
  assert.deepEqual(result.current.materialNozzleSizes?.byId, { 1: '0.4', 2: '0.2' })
  act(() => { result.current.materialNozzleSizes!.setMixed(false) })
  rerender()
  assert.equal(result.current.materialNozzleSizes?.byId, null)
})

test('materials on the same fixed nozzle change size together', () => {
  const { result } = renderSlots({ toolheadOptions: [{ id: 'nozzle-1' }, { id: 'nozzle-0' }] })
  act(() => { result.current.setFilamentToolheadIds({ 1: 'nozzle-1', 2: 'nozzle-1' }) })
  act(() => { result.current.materialNozzleSizes!.setSize(2, '0.2') })
  assert.deepEqual(result.current.materialNozzleSizes?.byId, { 1: '0.2', 2: '0.2' })
})

test('a printer that cannot mix sizes records no opinion, so the project keeps its own', () => {
  const { result } = renderSlots({ target: null, projectSizes: ['0.4', '0.2'] })
  assert.equal(result.current.materialNozzleSizes, null)
  assert.equal('nozzleDiameter' in result.current.filamentMappingResult.mappings[0]!, false)
  assert.equal('nozzleDiameter' in result.current.desiredFilaments![0]!, false)
})
