import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createInstanceList, takeGroups } from './gcodeBeadGroupList'

const tables = {
  looseGroups: Uint8Array.of(0, 1, 0, 0, 1, 0),
  groupInstance: Uint32Array.of(10, 1, 20, 30, 4, 50)
}
const itemsOf = (list: ReturnType<typeof createInstanceList>) => [...list.items.subarray(0, list.count)]

test('wanted groups go to the list for their template, once', () => {
  const runs = createInstanceList()
  const loose = createInstanceList()
  const drawn = Uint8Array.of(0, 0, 1, 0, 0, 0)
  const wanted = Uint8Array.of(1, 1, 1, 0, 1, 1)
  assert.equal(takeGroups(tables, wanted, drawn, 0, 6, 100, runs, loose), 4)
  assert.deepEqual(itemsOf(runs), [10, 50])
  assert.deepEqual(itemsOf(loose), [1, 4])
  assert.equal(takeGroups(tables, wanted, drawn, 0, 6, 100, runs, loose), 0, 'all drawn by now')
})

test('a limit stops partway, and the next call carries on from there', () => {
  const runs = createInstanceList()
  const loose = createInstanceList()
  const drawn = new Uint8Array(6)
  const wanted = new Uint8Array(6).fill(1)
  assert.equal(takeGroups(tables, wanted, drawn, 0, 6, 2, runs, loose), 2)
  assert.deepEqual([...drawn], [1, 1, 0, 0, 0, 0])
  assert.equal(takeGroups(tables, wanted, drawn, 0, 6, 100, runs, loose), 4)
  assert.deepEqual(itemsOf(runs), [10, 20, 30, 50])
})

test('lists grow without losing what they hold', () => {
  const count = 5000
  const many = { looseGroups: new Uint8Array(count), groupInstance: Uint32Array.from({ length: count }, (_, i) => i) }
  const runs = createInstanceList()
  const loose = createInstanceList()
  const all = new Uint8Array(count).fill(1)
  const drawn = new Uint8Array(count)
  takeGroups(many, all, drawn, 0, 700, count, runs, loose)
  takeGroups(many, all, drawn, 700, count, count, runs, loose)
  assert.equal(runs.count, count)
  assert.ok(runs.items.subarray(0, count).every((item, i) => item === i))
})
