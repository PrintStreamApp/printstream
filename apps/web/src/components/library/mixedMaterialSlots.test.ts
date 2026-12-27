import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mixFilamentColors } from '@printstream/shared'
import { insertionRemap, physicalInsertIndex, planMaterialSync, recolorMixes, reorderTarget, positionsAfterAdding } from './mixedMaterialSlots'
import type { SessionFilamentSlot } from './useMaterialSlots'

const physical = (projectFilamentId: number, color = '#FFFFFF') =>
  ({ projectFilamentId, sourceIndex: null, label: 'PLA', color, nozzleId: null }) as SessionFilamentSlot
const mix = (projectFilamentId: number, componentIds: number[], color = '#123456') => ({
  ...physical(projectFilamentId, color),
  mixedFilament: { componentIds, ratios: componentIds.map(() => 1 / componentIds.length) }
}) as SessionFilamentSlot

test('a new material goes before the mixes and their slot numbers move up', () => {
  const slots = [physical(1), physical(2), mix(3, [1, 2])]
  assert.equal(physicalInsertIndex(slots), 2)
  const remap = insertionRemap(slots, 2)!
  assert.deepEqual([remap.get(1), remap.get(2), remap.get(3)], [1, 2, 4])
  assert.equal(insertionRemap([physical(1)], 1), null, 'nothing moves without a mix')
})

test('syncing keeps the mixes whose materials stay, behind the new list', () => {
  const slots = [physical(1), physical(2), physical(3), mix(4, [1, 2]), mix(5, [2, 3])]
  assert.deepEqual(planMaterialSync(slots, [1, 2]), { physicalIds: [1, 2], keptMixIds: [4], removedPositions: [5, 3], remap: null })

  const grown = planMaterialSync(slots, [1, 2, 3, null])
  assert.deepEqual(grown.physicalIds, [1, 2, 3, null])
  assert.deepEqual([...grown.remap!], [[1, 1], [2, 2], [3, 3], [4, 5], [5, 6]])
})

test('a material dropped from the middle takes its mixes with it and moves the rest up', () => {
  const slots = [physical(1), physical(2), physical(3), mix(4, [1, 3]), mix(5, [2, 3])]
  const plan = planMaterialSync(slots, [1, 3])
  assert.deepEqual([plan.keptMixIds, plan.removedPositions, plan.remap], [[4], [5, 2], null])
})

test('a mix follows the colour of its materials, and only when one changed', () => {
  const before = [physical(1, '#0000FF'), physical(2, '#FFFF00'), mix(3, [1, 2])]
  assert.equal(recolorMixes(before, before, null)[2], before[2])

  const after = [{ ...before[0]!, pickedColor: '#FF0000' }, before[1]!, before[2]!]
  assert.equal(recolorMixes(before, after, null)[2]!.pickedColor, mixFilamentColors(['#FF0000', '#FFFF00'], [1, 1]))
})

test('dragging never puts a physical material behind a mix, or a mix ahead of one', () => {
  const slots = [physical(1), physical(2), mix(3, [1, 2]), mix(4, [1, 2])]
  assert.equal(reorderTarget(slots, 1, 3), 1, 'a material stops before the first mix')
  assert.equal(reorderTarget(slots, 0, 1), 1)
  assert.equal(reorderTarget(slots, 3, 0), 2, 'a mix stops after the last material')
  assert.equal(reorderTarget([physical(1), physical(2)], 0, 1), 1)
})

test('a mix whose material was swapped for another gets a new colour', () => {
  const before = [physical(1, '#FF0000'), physical(2, '#0000FF'), physical(5, '#FFFF00'), mix(3, [1, 2], '#800080')]
  const after = [before[0]!, before[2]!, mix(3, [1, 5], '#800080')]
  assert.equal(recolorMixes(before, after, null)[2]!.pickedColor, mixFilamentColors(['#FF0000', '#FFFF00'], [0.5, 0.5], null))
})

test('materials added before the mixes move the mixes along, one place each', () => {
  const slots = [{ mixedFilament: null }, { mixedFilament: null }, { mixedFilament: { components: [1, 2] } }] as unknown as Parameters<typeof positionsAfterAdding>[0]
  assert.deepEqual([...positionsAfterAdding(slots, 2)!], [[1, 1], [2, 2], [3, 5]])
  assert.equal(positionsAfterAdding(slots.slice(0, 2), 1), null, 'nothing moves without a mix')
})
