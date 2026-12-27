import assert from 'node:assert/strict'
import test from 'node:test'
import { overrideSwitchedOff, overrideSwitchedOn } from './filamentOverrideToggle'

const on = (input: Partial<Parameters<typeof overrideSwitchedOn>[0]>) =>
  overrideSwitchedOn({ current: undefined, remembered: undefined, printer: null, fallback: '0.8', types: 2, ...input })

test('each nozzle type starts from its own printer value', () => {
  assert.deepEqual(on({ printer: ['30', '20'] }), ['30', '20'])
  assert.deepEqual(on({ printer: ['30', null] }), ['30', '30'])
  assert.deepEqual(on({}), ['0.8', '0.8'])
  assert.deepEqual(on({ current: ['nil', '0.4'], printer: ['0.8', '0.8'] }), ['0.8', '0.4'], 'the preset keeps its High Flow value')
})

test('switching on and off again leaves everything as it was', () => {
  const opening = ['nil', '0.4']
  assert.deepEqual(overrideSwitchedOff(opening, 2), opening)
  assert.deepEqual(overrideSwitchedOff(['0.6', '0.4'], 2), ['nil', 'nil'])
  assert.deepEqual(on({ current: ['nil', 'nil'], remembered: ['0.6', '0.4'], printer: ['1', '1'] }), ['0.6', '0.4'])
})
