import assert from 'node:assert/strict'
import { test } from 'node:test'
import { text, type SliceEngineWarning } from '@printstream/shared'
import { groupSliceEngineWarnings, sliceEngineWarningGroupsNeedHeadings } from './sliceEngineWarnings'

const towerClose = text('slicer.warning.prime-tower-too-close')
const overhangs = (object: string) => text('slicer.warning.large-overhangs', { object })

test('a single-plate result is one group that needs no heading', () => {
  const warnings: SliceEngineWarning[] = [{ plate: 1, message: towerClose }, { plate: 1, text: 'engine words' }]
  const groups = groupSliceEngineWarnings(warnings, [1])

  assert.deepEqual(groups, [{ scope: { kind: 'plate', plate: 1 }, warnings }])
  assert.equal(sliceEngineWarningGroupsNeedHeadings(groups, 1), false)
})

test('several plates group per plate in plate order, with unplaced warnings first', () => {
  const groups = groupSliceEngineWarnings([
    { plate: 3, message: overhangs('C') },
    { plate: null, text: 'about the whole job' },
    { plate: 1, message: overhangs('A') }
  ], [1, 2, 3])

  assert.deepEqual(groups.map((group) => group.scope), [{ kind: 'unplaced' }, { kind: 'plate', plate: 1 }, { kind: 'plate', plate: 3 }])
  assert.equal(sliceEngineWarningGroupsNeedHeadings(groups, 3), true)
})

test('a warning every sliced plate raised is shown once, under all plates', () => {
  const groups = groupSliceEngineWarnings([
    { plate: 1, message: towerClose },
    { plate: 1, message: overhangs('A') },
    { plate: 2, message: towerClose }
  ], [1, 2])

  assert.deepEqual(groups, [
    { scope: { kind: 'all-plates' }, warnings: [{ plate: 1, message: towerClose }] },
    { scope: { kind: 'plate', plate: 1 }, warnings: [{ plate: 1, message: overhangs('A') }] }
  ])
})

test('one warned plate of several still gets its heading, so the reader knows which', () => {
  const groups = groupSliceEngineWarnings([{ plate: 2, message: towerClose }], [1, 2])
  assert.equal(sliceEngineWarningGroupsNeedHeadings(groups, 2), true)
})

test('warnings on several plates get headings even when the result lists no plates', () => {
  const groups = groupSliceEngineWarnings([{ plate: 1, message: towerClose }, { plate: 2, message: towerClose }], [])
  assert.equal(groups.length, 2)
  assert.equal(sliceEngineWarningGroupsNeedHeadings(groups, 0), true)
})
