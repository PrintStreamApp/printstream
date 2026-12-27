import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatLayerTime } from './gcodeLayerTime'

test('layer times keep their seconds, so steps a few seconds apart stay apart', () => {
  assert.equal(formatLayerTime(3.44, 'en-US'), '3.4 s')
  assert.equal(formatLayerTime(47.4, 'en-US'), '47s')
  assert.equal(formatLayerTime(64, 'en-US'), '1m 4s')
  assert.equal(formatLayerTime(120, 'en-US'), '2m')
  assert.equal(formatLayerTime(3 * 3600 + 125, 'en-US'), '3h 2m')
})
