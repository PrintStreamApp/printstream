import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findSliceTemperatureClashes } from './sliceTemperatureClashes'

const plate = (index: number, ...types: Array<string | null>) => ({ index, materials: types.map((type, id) => ({ id: id + 1, type })) })

test('names the plates that mix hot and cool materials, together when the materials are the same', () => {
  assert.deepEqual(
    findSliceTemperatureClashes({ plates: [plate(1, 'PLA', 'ABS'), plate(2, 'PLA', 'PETG'), plate(3, 'ABS', 'PLA'), plate(4, 'PC', 'TPU')] }),
    [{ plates: [1, 3], materials: ['PLA', 'ABS'] }, { plates: [4], materials: ['TPU', 'PC'] }]
  )
})

test('a result that names grades is read as their plain materials', () => {
  assert.deepEqual(findSliceTemperatureClashes({ plates: [plate(1, 'ABS', 'PLA-BASIC')] }), [{ plates: [1], materials: ['PLA', 'ABS'] }])
  assert.deepEqual(
    findSliceTemperatureClashes({ plates: [plate(1, 'ABS', 'PLA-BASIC', 'PLA-CF'), plate(2, 'PLA-CF', 'PLA-SILK', 'ABS')] }),
    [{ plates: [1, 2], materials: ['PLA', 'PLA-CF', 'ABS'] }],
    'whatever the grade and the order of the slots'
  )
})

test('materials on different plates do not clash, and an unknown one is ignored', () => {
  assert.deepEqual(findSliceTemperatureClashes({ plates: [plate(1, 'PLA'), plate(2, 'ABS', null)] }), [])
  assert.deepEqual(findSliceTemperatureClashes({ plates: [{ index: 1 }] }), [])
  assert.deepEqual(findSliceTemperatureClashes(undefined), [])
})
