import assert from 'node:assert/strict'
import { test } from 'node:test'
import { defaultHeadDiameter, paintedBrimTypeLabel } from './brimEarSettings'

test('a new ear is 16 first-layer lines across, kept to what the slider offers', () => {
  assert.equal(defaultHeadDiameter('0.5', '0.4'), 8)
  assert.equal(defaultHeadDiameter('125%', '0.4'), 8)
  assert.equal(defaultHeadDiameter('0.25', '0.2'), 5)
  assert.equal(defaultHeadDiameter(null, null), 8)
})

test('the brim type is named as the settings list names it', () => {
  assert.equal(paintedBrimTypeLabel(), 'Painted')
})
