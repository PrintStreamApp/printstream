import assert from 'node:assert/strict'
import test from 'node:test'
import { packSegmentState, unpackSegmentStates } from './gcodeSegmentState'

test('every value survives packing, at both ends of its range and across layers', () => {
  const states = unpackSegmentStates([
    [packSegmentState(0, 0, 0, 0), packSegmentState(100, 100, 255, 255)],
    [],
    [packSegmentState(35, 70, 3, 8)]
  ])
  assert.deepEqual([...states.fanSpeeds], [0, 100, 35])
  assert.deepEqual([...states.auxFanSpeeds], [0, 100, 70])
  assert.deepEqual([...states.filaments], [0, 255, 3])
  assert.deepEqual([...states.nozzles], [0, 255, 8])
})

test('a packed state fits the 31 bits an engine stores in place', () => {
  assert.ok(packSegmentState(100, 100, 255, 255) < 2 ** 30)
})
