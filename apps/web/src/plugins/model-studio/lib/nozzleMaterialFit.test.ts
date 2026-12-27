import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isUnsuitedToNozzle } from './nozzleMaterialFit'

test('a material is judged for the size and the flow of its nozzle together', () => {
  assert.equal(isUnsuitedToNozzle('Bambu PLA Wood', '0.2', 'standard'), true)
  assert.equal(isUnsuitedToNozzle('Bambu PLA Wood', '0.4', 'standard'), false)
  assert.equal(isUnsuitedToNozzle('Bambu PLA-CF', '0.4', 'high'), true)
  assert.equal(isUnsuitedToNozzle('Bambu PLA-CF', '0.4', 'standard'), false)
  assert.equal(isUnsuitedToNozzle('Bambu PLA-CF', '0.6', 'high'), false)
})

test('a nozzle that is not decided yet is not judged', () => {
  assert.equal(isUnsuitedToNozzle('Bambu PLA-CF', '0.4', null), false)
})
