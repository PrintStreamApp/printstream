import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { SlicingPresetSummary } from '@printstream/shared'
import { effectiveNozzleSizes, filamentProfileForNozzle, isNozzleSizeInstalled, materialsBeyondNozzles, resolveMixedNozzleTarget, type MixedNozzleTarget } from './mixedNozzleSizes'

const machine = (size: string): SlicingPresetSummary => ({
  id: `builtin:machine:${size}`, kind: 'machine', source: 'builtin', name: `Bambu Lab H3C ${size} nozzle`,
  printerModels: ['Bambu Lab H3C'], nozzleDiameters: [Number(size)]
}) as SlicingPresetSummary
const filament = (name: string, size: string): SlicingPresetSummary => ({
  id: `builtin:filament:${name}:${size}`, kind: 'filament', source: 'builtin', name: `${name} @BBL H3C${size === '0.4' ? '' : ` ${size} nozzle`}`,
  compatiblePrinters: [`Bambu Lab H3C ${size} nozzle`]
}) as SlicingPresetSummary

const target: MixedNozzleTarget = { model: 'H3C', mainSize: '0.4', sizes: ['0.2', '0.4', '0.6'], machineProfiles: [machine('0.4'), machine('0.2')] }

test('only a printer and engine that can both do it offer mixed sizes', () => {
  assert.deepEqual(resolveMixedNozzleTarget({ ...target, engineVersion: '2.9.2.65' }), target)
  assert.equal(resolveMixedNozzleTarget({ ...target, engineVersion: '2.8.2.61' }), null)
  assert.equal(resolveMixedNozzleTarget({ ...target, engineVersion: null }), null)
  assert.deepEqual(resolveMixedNozzleTarget({ ...target, engineVersion: '2.9.1.70' }), target)
  assert.equal(resolveMixedNozzleTarget({ ...target, model: 'H2D', engineVersion: '2.9.1.70' }), null)
  assert.equal(resolveMixedNozzleTarget({ ...target, model: 'P1S', engineVersion: '2.9.2.65' }), null)
})

test('a material moves to its own preset for the size, and says so when there is none', () => {
  const pla = filament('Bambu PLA Basic', '0.4')
  const plaFine = filament('Bambu PLA Basic', '0.2')
  const carbon = filament('Bambu PLA-CF', '0.4')
  const all = [pla, plaFine, carbon, filament('Bambu PETG HF', '0.2')]
  assert.equal(filamentProfileForNozzle(pla, '0.2', all, target)?.id, plaFine.id)
  assert.equal(filamentProfileForNozzle(plaFine, '0.2', all, target)?.id, plaFine.id)
  assert.equal(filamentProfileForNozzle(carbon, '0.2', all, target), null)
  assert.equal(filamentProfileForNozzle(pla, '0.6', all, target), null, 'no printer preset for the size')
})

test('materials keep their own size on a rack and share one on a fixed nozzle', () => {
  assert.equal(effectiveNozzleSizes([1, 2], {}, '0.4', null), null)
  assert.equal(effectiveNozzleSizes([1, 2], { 1: '', 2: '' }, '0.4', null), null, 'turned off')
  assert.deepEqual(effectiveNozzleSizes([1, 2, 3], { 2: '0.2' }, '0.4', null), { 1: '0.4', 2: '0.2', 3: '0.4' })
  assert.deepEqual(
    effectiveNozzleSizes([1, 2, 3], { 1: '0.2', 2: '0.4', 3: '0.6' }, '0.4', { 1: 'nozzle-1', 2: 'nozzle-0', 3: 'nozzle-1' }),
    { 1: '0.2', 2: '0.4', 3: '0.2' }
  )
})

test('a third size on a printer with two nozzles is reported instead of printed with another size', () => {
  const sizes = { 1: '0.2', 2: '0.4', 3: '0.6', 4: '0.2' }
  assert.deepEqual([...materialsBeyondNozzles([1, 2, 3, 4], sizes, 2)], [3])
  assert.equal(materialsBeyondNozzles([1, 2, 3, 4], sizes, Infinity).size, 0, 'a rack holds them all')
  assert.equal(materialsBeyondNozzles([1, 2], null, 2).size, 0)
})

test('a size the printer has no hotend for is told apart, and nothing is while its hotends are not known', () => {
  assert.equal(isNozzleSizeInstalled('0.2', ['0.4', '0.6']), false)
  assert.equal(isNozzleSizeInstalled('0.4', ['0.40']), true)
  assert.equal(isNozzleSizeInstalled('0.2', null), true)
})
