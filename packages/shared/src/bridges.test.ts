import assert from 'node:assert/strict'
import test from 'node:test'
import {
  bridgeUpdateBlocksPrinting,
  bridgeUpdateNeedsAttention,
  bridgeUpdateSupportsInAppUpdate,
  bridgeUpdateActionResponseSchema,
  bridgeUpdateStatusSchema,
  type BridgeUpdateStatus
} from './bridges.js'

const ALL_STATUSES = bridgeUpdateStatusSchema.options as readonly BridgeUpdateStatus[]

test('bridgeUpdateBlocksPrinting blocks only incompatible statuses', () => {
  const blocking: BridgeUpdateStatus[] = ['updateRequired', 'runnerUpdateRequired', 'unsupported']
  // imageUpdateRequired warns without blocking: bundle self-updates keep the
  // app code lockstep, so a drifted runner image is a rebuild reminder.
  const allowed: BridgeUpdateStatus[] = ['unknown', 'current', 'updateAvailable', 'updateHeldBack', 'imageUpdateRequired']
  for (const status of blocking) assert.equal(bridgeUpdateBlocksPrinting(status), true, `${status} should block`)
  for (const status of allowed) assert.equal(bridgeUpdateBlocksPrinting(status), false, `${status} should not block`)
  // Exhaustive: every enum value is classified.
  assert.equal(new Set([...blocking, ...allowed]).size, ALL_STATUSES.length)
})

test('bridgeUpdateNeedsAttention surfaces everything except current/unknown', () => {
  assert.equal(bridgeUpdateNeedsAttention('current'), false)
  assert.equal(bridgeUpdateNeedsAttention('unknown'), false)
  for (const status of ALL_STATUSES.filter((s) => s !== 'current' && s !== 'unknown')) {
    assert.equal(bridgeUpdateNeedsAttention(status), true, `${status} should need attention`)
  }
})

test('bridgeUpdateSupportsInAppUpdate excludes image/runner updates (which need an operator restart)', () => {
  // `unsupported` is still offered an in-place update attempt (matching the settings
  // UI): only image/runner updates genuinely require an operator image pull + restart.
  const selfUpdatable: BridgeUpdateStatus[] = ['updateAvailable', 'updateHeldBack', 'updateRequired', 'unsupported']
  const notSelfUpdatable: BridgeUpdateStatus[] = ['current', 'unknown', 'imageUpdateRequired', 'runnerUpdateRequired']
  for (const status of selfUpdatable) assert.equal(bridgeUpdateSupportsInAppUpdate(status), true, `${status} should self-update`)
  for (const status of notSelfUpdatable) assert.equal(bridgeUpdateSupportsInAppUpdate(status), false, `${status} should not self-update`)
})

test('bridge update results read with or without catalog text, from older and newer peers', () => {
  const english = { accepted: false, status: 'current', message: 'Bridge is current.' } as const

  // An older bridge or server sends no `messageText`.
  assert.deepEqual(bridgeUpdateActionResponseSchema.parse(english), english)

  // A current one sends the sentence as catalog text beside the English.
  const messageText = { key: 'bridges.update-result.current' }
  assert.deepEqual(bridgeUpdateActionResponseSchema.parse({ ...english, messageText }), { ...english, messageText })

  // A value this build cannot read is dropped, never a refusal: the server parses an install
  // result after the bridge has already applied the update.
  for (const unreadable of [{ key: 42 }, 'Bridge is current.', null]) {
    const parsed = bridgeUpdateActionResponseSchema.parse({ ...english, messageText: unreadable })
    assert.equal(parsed.messageText, undefined)
    assert.equal(parsed.message, english.message)
  }

  // Fields a newer peer adds are stripped rather than refused.
  assert.deepEqual(bridgeUpdateActionResponseSchema.parse({ ...english, laterField: true }), english)
})
