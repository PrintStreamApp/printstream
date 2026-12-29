import assert from 'node:assert/strict'
import test from 'node:test'
import { gcodePreviewLimitFor } from './gcodePreviewLimit'

const megabytes = (onPhoneOrTablet: boolean, memory: number | null) => gcodePreviewLimitFor(onPhoneOrTablet, memory).megabytes

test('a computer has the full limit unless it reports little memory', () => {
  assert.equal(megabytes(false, null), 200)
  assert.equal(megabytes(false, 32), 200)
  assert.equal(megabytes(false, 8), 200)
  assert.equal(megabytes(false, 4), 100)
  assert.equal(megabytes(false, 2), 100)
})

test('a phone or tablet has the low limit unless it reports plenty of memory', () => {
  assert.equal(megabytes(true, null), 40)
  assert.equal(megabytes(true, 4), 40)
  assert.equal(megabytes(true, 8), 80)
  assert.equal(megabytes(true, 16), 80)
})
