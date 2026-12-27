import assert from 'node:assert/strict'
import { test } from 'node:test'
import { byObjectGap } from './printHeadClearance'

test('models printed one at a time stand a print head apart, unless the head passes over them', () => {
  assert.deepEqual([byObjectGap('X1C', 50), byObjectGap('Bambu Lab H2D Pro 0.4 nozzle', 50)], [68, 96])
  assert.equal(byObjectGap('X1C', 3), 4)
  assert.equal(byObjectGap(null, 50), 96, 'an unknown printer gets the most room')
})
