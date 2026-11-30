import assert from 'node:assert/strict'
import { test } from 'node:test'
import { renderText, text } from '@printstream/shared'
import { storedTextForEnglish } from './stored-localized-text.js'

test('stored catalog text is returned while its English is the stored English', () => {
  // What the writers store: the English rendering beside the text (calibration failures, slicing).
  const reason = text('error.calibration.automatic-printer-disconnected')
  assert.deepEqual(storedTextForEnglish(reason, renderText('en-US', reason)), reason)
  // The calibration run manager's fallback pair for a slicing failure with no reason of its own.
  assert.deepEqual(storedTextForEnglish(text('slicing.failed'), 'Slicing failed'), text('slicing.failed'))
})

test('stale, malformed, or orphaned stored text is never returned', () => {
  const reason = text('error.calibration.automatic-printer-disconnected')
  // An older build after a rollback rewrote only the English: the earlier reason's text is stale.
  assert.equal(storedTextForEnglish(reason, 'Printer offline'), null)
  // No English reason at all, or nothing usable stored.
  assert.equal(storedTextForEnglish(reason, null), null)
  assert.equal(storedTextForEnglish(reason, ''), null)
  assert.equal(storedTextForEnglish(null, 'Printer offline'), null)
  assert.equal(storedTextForEnglish({ notAKey: true }, 'Printer offline'), null)
  // A key this build does not know renders as itself, so it only matches an English equal to the key.
  assert.equal(storedTextForEnglish({ key: 'error.unknown.future-key' }, 'Printer offline'), null)
})
