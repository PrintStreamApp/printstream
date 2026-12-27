import assert from 'node:assert/strict'
import { test } from 'node:test'
import { filamentPrintSeconds } from './filamentPrintTime'

test('filament changes are charged as recorded and the rest by move time', () => {
  const times = filamentPrintSeconds([{ id: 1, changeSeconds: 100 }, { id: 3, changeSeconds: 300 }], [30, 0, 10], 1200)
  assert.deepEqual([...times], [[1, 100 + 600], [3, 300 + 200]])
})

test('a file without recorded changes is shared by move time alone', () => {
  assert.deepEqual([...filamentPrintSeconds([{ id: 1 }, { id: 2 }], [30, 10], 400)], [[1, 300], [2, 100]])
})

test('nothing is reported when there are no moves, and impossible changes are ignored', () => {
  assert.equal(filamentPrintSeconds([{ id: 1 }], [], 400).size, 0)
  assert.deepEqual([...filamentPrintSeconds([{ id: 1, changeSeconds: 900 }], [5], 400)], [[1, 400]])
})
