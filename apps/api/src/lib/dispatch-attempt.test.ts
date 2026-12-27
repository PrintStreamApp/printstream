import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AnyPrismaClient } from './prisma.js'
import { DISPATCH_JOURNAL_WRITE_GRACE_MS, resolveDispatchAttempt } from './dispatch-attempt.js'

const boundAt = new Date('2026-12-05T10:00:00.000Z')

/** A client holding at most one printer job and one journal row for dispatch `d1`. */
function client(rows: { job?: Record<string, unknown>; journal?: Record<string, unknown> }): AnyPrismaClient {
  return {
    printJob: { findFirst: async () => rows.job ?? null },
    dispatchJob: { findFirst: async () => rows.journal ?? null }
  } as unknown as AnyPrismaClient
}

const journal = (status: string) => ({
  status,
  printerId: 'printer-1',
  finishedAt: new Date('2026-12-05T10:03:00.000Z'),
  updatedAt: new Date('2026-12-05T10:03:00.000Z')
})

test('a dispatch whose printer job exists is recorded, whatever the journal says', async () => {
  const attempt = await resolveDispatchAttempt(client({ job: { id: 'd1' }, journal: journal('failed') }), 'd1', boundAt)
  assert.equal(attempt.state, 'recorded')
})

test('a queued or uploading dispatch is in flight on its journal printer', async () => {
  assert.deepEqual(await resolveDispatchAttempt(client({ journal: journal('uploading') }), 'd1', boundAt), { state: 'in-flight', printerId: 'printer-1' })
})

test('a failed upload stays retryable, while cancelled and interrupted dispatches have ended', async () => {
  assert.equal((await resolveDispatchAttempt(client({ journal: journal('failed') }), 'd1', boundAt)).state, 'failed')
  assert.deepEqual(await resolveDispatchAttempt(client({ journal: journal('cancelled') }), 'd1', boundAt), { state: 'ended', result: 'cancelled', finishedAt: new Date('2026-12-05T10:03:00.000Z') })
  assert.deepEqual(await resolveDispatchAttempt(client({ journal: journal('interrupted') }), 'd1', boundAt), { state: 'ended', result: 'failed', finishedAt: new Date('2026-12-05T10:03:00.000Z') })
})

test('a sent dispatch with no printer job had its history deleted, so its outcome is unknown', async () => {
  const attempt = await resolveDispatchAttempt(client({ journal: journal('sent') }), 'd1', boundAt)
  assert.equal(attempt.state, 'ended')
  assert.equal(attempt.state === 'ended' ? attempt.result : 'x', null)
})

test('a missing journal row is in flight inside the write grace and gone after it', async () => {
  const soon = new Date(boundAt.getTime() + DISPATCH_JOURNAL_WRITE_GRACE_MS - 1)
  const later = new Date(boundAt.getTime() + DISPATCH_JOURNAL_WRITE_GRACE_MS + 1)
  assert.deepEqual(await resolveDispatchAttempt(client({}), 'd1', boundAt, soon), { state: 'in-flight', printerId: null })
  assert.equal((await resolveDispatchAttempt(client({}), 'd1', boundAt, later)).state, 'ended')
})

test('a start that was never sent stays closed, until a retry sends the same dispatch again', async () => {
  const job = { id: 'd1', finishedAt: new Date('2026-12-05T10:03:00.000Z'), result: 'unknown' }
  assert.equal((await resolveDispatchAttempt(client({ job, journal: journal('failed') }), 'd1', boundAt)).state, 'recorded')
  assert.deepEqual(await resolveDispatchAttempt(client({ job, journal: journal('uploading') }), 'd1', boundAt), { state: 'in-flight', printerId: 'printer-1' })
  // A real outcome is never second-guessed by a journal row that was left behind.
  assert.equal((await resolveDispatchAttempt(client({ job: { ...job, result: 'success' }, journal: journal('uploading') }), 'd1', boundAt)).state, 'recorded')
})
