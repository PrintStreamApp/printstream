/** How long a postponed or ignored reconnect notice stays hidden, and what brings it back. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { describeNotice, isNoticeDismissed, REMIND_LATER_MS } from './signInNoticeDismissal'

const now = Date.parse('2026-12-16T12:00:00.000Z')
const signIn = {
  status: 'connected' as const,
  connectedAt: '2026-09-20T17:00:00.000Z',
  expiresAt: '2026-12-19T17:57:00.000Z'
}
const subject = describeNotice(signIn, 'expiring')

test('"Remind me later" ends after a day', () => {
  const dismissal = { subject, untilMs: now + REMIND_LATER_MS }
  assert.equal(isNoticeDismissed(dismissal, subject, now), true)
  assert.equal(isNoticeDismissed(dismissal, subject, now + REMIND_LATER_MS - 1), true)
  assert.equal(isNoticeDismissed(dismissal, subject, now + REMIND_LATER_MS), false)
})

test('"Ignore" has no end date, but covers only that notice about that sign-in', () => {
  const dismissal = { subject, untilMs: null }
  assert.equal(isNoticeDismissed(dismissal, subject, now + 365 * 86_400_000), true)

  assert.equal(isNoticeDismissed(dismissal, describeNotice(signIn, 'lapsed'), now), false)
  assert.equal(isNoticeDismissed(dismissal, describeNotice({ ...signIn, connectedAt: '2026-12-18T09:00:00.000Z' }, 'expiring'), now), false)
})

test('a notice nobody dismissed is shown', () => {
  assert.equal(isNoticeDismissed(null, subject, now), false)
})
