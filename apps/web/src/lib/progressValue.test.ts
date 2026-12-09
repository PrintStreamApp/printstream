import assert from 'node:assert/strict'
import { test } from 'node:test'
import { IN_FLIGHT_MIN_PERCENT, resolveInFlightFill } from './progressValue.js'

test('an in-flight part splits the fill into a settled share and the rest', () => {
  assert.deepEqual(resolveInFlightFill(50, 25), { fillPercent: 50, settledShareOfFill: 50 })
})

test('work at 0% is still drawn a minimum width past where it starts', () => {
  assert.deepEqual(resolveInFlightFill(0, 0), { fillPercent: IN_FLIGHT_MIN_PERCENT, settledShareOfFill: 0 })
  const fill = resolveInFlightFill(51, 50)
  assert.equal(fill?.fillPercent, 50 + IN_FLIGHT_MIN_PERCENT)
})

test('the widened fill never runs past the track', () => {
  assert.deepEqual(resolveInFlightFill(99, 98), { fillPercent: 100, settledShareOfFill: 98 })
})

test('nothing is drawn in flight without a usable value or start', () => {
  assert.equal(resolveInFlightFill(null, 10), null)
  assert.equal(resolveInFlightFill(40, Number.NaN), null)
})
