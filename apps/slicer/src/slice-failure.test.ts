import assert from 'node:assert/strict'
import test from 'node:test'
import { text } from '@printstream/shared'
import { SliceFailure, sliceFailureBody } from './slice-failure.js'

test('a worded slice failure answers with its English and its catalog text', () => {
  const failure = new SliceFailure(text('slicer.error.preset-incompatible', { detail: 'filament preset X is not compatible with printer Y' }))
  assert.deepEqual(sliceFailureBody(failure, text('slicing.failed')), {
    error: "Bambu Studio can't slice this project as set up: filament preset X is not compatible with printer Y. Pick a filament and process preset made for the selected printer, then slice again.",
    errorText: { key: 'slicer.error.preset-incompatible', params: { detail: 'filament preset X is not compatible with printer Y' } }
  })
})

test('an ordinary error answers with its English alone, and a bare one with the fallback', () => {
  assert.deepEqual(sliceFailureBody(new Error('Slicer CLI exited with code 251'), text('slicing.failed')), { error: 'Slicer CLI exited with code 251' })
  assert.deepEqual(sliceFailureBody(new Error(''), text('slicing.failed')), { error: 'Slicing failed', errorText: { key: 'slicing.failed' } })
})
