import assert from 'node:assert/strict'
import test from 'node:test'
import { createRelaunchLimiter } from './runner.js'

test('relaunches are limited within a sliding window, not over the tray\'s lifetime', () => {
  let clock = 0
  const allow = createRelaunchLimiter(3, 60_000, () => clock)

  // A storm: three relaunches pass, the fourth inside the same minute stops the tray.
  assert.equal(allow(), true)
  clock = 10_000
  assert.equal(allow(), true)
  clock = 20_000
  assert.equal(allow(), true)
  clock = 30_000
  assert.equal(allow(), false)

  // Once the first relaunch has left the window, one more fits.
  clock = 60_000
  assert.equal(allow(), true)
  assert.equal(allow(), false)

  // Ordinary language changes, far apart, are never refused however many there are.
  const spaced = createRelaunchLimiter(3, 60_000, () => clock)
  for (let change = 0; change < 50; change++) {
    clock += 120_000
    assert.equal(spaced(), true)
  }
})
