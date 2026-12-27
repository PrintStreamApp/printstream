import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Printer } from '@printstream/shared'
import { usePrismaStubs } from '../../test-utils/prisma-stubs.js'
import { rootPrisma } from '../../lib/prisma.js'
import { printerManager } from '../../lib/printer-manager.js'
import { createQueueCompletionHandlers, failEndedQueueDispatches } from './completion.js'
import type { AnyPrismaClient } from '../../lib/prisma.js'

const stub = usePrismaStubs()

const logger = { info() {}, warn() {}, error() {} }
const printer = { id: 'printer-1' } as unknown as Printer

function handlers(isEnabledForWorkspace: (workspaceId: string | null) => boolean = () => true) {
  return createQueueCompletionHandlers({ isEnabledForWorkspace, logger })
}

function stubItem(item: { id: string; quantity: number; completedCount: number; pinned: boolean } | null) {
  const updates: Array<Record<string, unknown>> = []
  const deletes: Array<Record<string, unknown>> = []
  stub(printerManager, 'getWorkspaceId', () => 'workspace-1')
  stub(rootPrisma.queueItem, 'findFirst', async () => item)
  stub(rootPrisma.queueItem, 'update', async ({ data }: { data: Record<string, unknown> }) => {
    updates.push(data)
    return {}
  })
  stub(rootPrisma.queueItem, 'delete', async (args: Record<string, unknown>) => {
    deletes.push(args)
    return {}
  })
  return { updates, deletes }
}

test('a successful final copy removes an unpinned item from the queue', async () => {
  const { updates, deletes } = stubItem({ id: 'q1', quantity: 1, completedCount: 0, pinned: false })
  await handlers().onFinished({ jobId: 'job-1', printer, jobName: 'plate.gcode.3mf', result: 'success' })
  assert.equal(updates.length, 0)
  assert.equal(deletes.length, 1)
})

test('a successful final copy resets a pinned item for another manual start', async () => {
  const { updates, deletes } = stubItem({ id: 'q1', quantity: 1, completedCount: 0, pinned: true })
  await handlers().onFinished({ jobId: 'job-1', printer, jobName: 'plate.gcode.3mf', result: 'success' })
  assert.equal(deletes.length, 0)
  assert.equal(updates[0]?.completedCount, 0)
  assert.equal(updates[0]?.status, 'queued')
  assert.equal(updates[0]?.lastResult, 'success')
  assert.equal(updates[0]?.lastPrintJobId, null)
  assert.equal(updates[0]?.lastDispatchJobId, null)
})

test('a successful non-final copy returns the item to the queue and clears dispatch linkage', async () => {
  const { updates } = stubItem({ id: 'q1', quantity: 3, completedCount: 0, pinned: false })
  await handlers().onFinished({ jobId: 'job-1', printer, jobName: 'plate.gcode.3mf', result: 'success' })
  assert.equal(updates[0]?.completedCount, 1)
  assert.equal(updates[0]?.status, 'queued')
  assert.equal(updates[0]?.lastPrintJobId, null)
  assert.equal(updates[0]?.lastDispatchJobId, null)
})

test('a failed print moves the item to failed for manual re-queue', async () => {
  const { updates } = stubItem({ id: 'q1', quantity: 2, completedCount: 0, pinned: false })
  await handlers().onFinished({ jobId: 'job-1', printer, jobName: 'plate.gcode.3mf', result: 'failed' })
  assert.equal(updates[0]?.status, 'failed')
  assert.equal(updates[0]?.lastResult, 'failed')
})

test('a print start moves a dispatching item to printing', async () => {
  const { updates } = stubItem({ id: 'q1', quantity: 1, completedCount: 0, pinned: false })
  await handlers().onStarted({ jobId: 'job-1', printer, jobName: 'plate.gcode.3mf' })
  assert.equal(updates[0]?.status, 'printing')
  assert.equal(updates[0]?.lastPrintJobId, 'job-1')
})

test('no matching queue item is a no-op', async () => {
  const { updates } = stubItem(null)
  await handlers().onFinished({ jobId: 'job-x', printer, jobName: 'plate.gcode.3mf', result: 'success' })
  assert.equal(updates.length, 0)
})

test('events for a disabled workspace are ignored', async () => {
  const { updates } = stubItem({ id: 'q1', quantity: 1, completedCount: 0, pinned: false })
  await handlers(() => false).onFinished({ jobId: 'job-1', printer, jobName: 'plate.gcode.3mf', result: 'success' })
  assert.equal(updates.length, 0)
})

/**
 * Stub a queue item that only the printer + job-name fallback would find (no id match),
 * with `dispatchedJobIds` naming the jobs the dispatcher created.
 */
function stubNameOnlyItem(dispatchedJobIds: string[]) {
  const updates: Array<Record<string, unknown>> = []
  stub(printerManager, 'getWorkspaceId', () => 'workspace-1')
  stub(rootPrisma.queueItem, 'findFirst', async ({ where }: { where: { OR?: unknown } }) => (
    where.OR ? null : { id: 'q1', quantity: 2, completedCount: 0, pinned: false }
  ))
  stub(rootPrisma.dispatchJob, 'findFirst', async ({ where }: { where: { id: string } }) => (
    dispatchedJobIds.includes(where.id) ? { id: where.id } : null
  ))
  stub(rootPrisma.queueItem, 'update', async ({ data }: { data: Record<string, unknown> }) => {
    updates.push(data)
    return {}
  })
  return { updates }
}

test('a dispatched print made for something else never counts against a queue item with the same job name', async () => {
  // A library print or an order's direct start of the same file on the same printer.
  const { updates } = stubNameOnlyItem(['library-job'])
  await handlers().onFinished({ jobId: 'library-job', printer, jobName: 'plate.gcode.3mf', result: 'failed' })
  assert.equal(updates.length, 0)
})

test('a print started on the printer itself can still be matched to a queue item by job name', async () => {
  const { updates } = stubNameOnlyItem([])
  await handlers().onFinished({ jobId: 'external-job', printer, jobName: 'plate.gcode.3mf', result: 'success' })
  assert.equal(updates[0]?.completedCount, 1)
})

test('a queue item whose dispatch ended without printing is marked failed instead of staying dispatching', async () => {
  const updates: Array<{ where: Record<string, unknown>; data: Record<string, unknown> }> = []
  const items = [
    { id: 'upload-failed', status: 'dispatching', lastPrintJobId: null, lastDispatchJobId: 'd-failed', lastDispatchedAt: new Date('2026-12-05T10:00:00.000Z'), updatedAt: new Date() },
    { id: 'still-uploading', status: 'dispatching', lastPrintJobId: null, lastDispatchJobId: 'd-uploading', lastDispatchedAt: new Date('2026-12-05T10:00:00.000Z'), updatedAt: new Date() }
  ]
  const journals: Record<string, { status: string; printerId: string; finishedAt: Date | null; updatedAt: Date }> = {
    'd-failed': { status: 'failed', printerId: 'printer-1', finishedAt: new Date('2026-12-05T10:04:00.000Z'), updatedAt: new Date() },
    'd-uploading': { status: 'uploading', printerId: 'printer-1', finishedAt: null, updatedAt: new Date() }
  }
  const db = {
    queueItem: {
      findMany: async () => items,
      updateMany: async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => { updates.push(args); return { count: 1 } }
    },
    printJob: { findFirst: async () => null },
    dispatchJob: { findFirst: async ({ where }: { where: { id: string } }) => journals[where.id] ?? null }
  } as unknown as AnyPrismaClient

  assert.equal(await failEndedQueueDispatches(db), 1)
  assert.equal(updates.length, 1)
  assert.equal(updates[0]?.where.id, 'upload-failed')
  assert.equal(updates[0]?.data.status, 'failed')
  assert.equal(updates[0]?.data.lastResult, 'failed')
})

test('a queue item whose start the printer never confirmed is marked failed, not left dispatching', async () => {
  const updates: Array<{ where: Record<string, unknown>; data: Record<string, unknown> }> = []
  const closedAt = new Date('2026-12-05T10:05:00.000Z')
  const items = [
    { id: 'unconfirmed', status: 'dispatching', lastDispatchJobId: 'd-unconfirmed', lastPrintJobId: null, lastDispatchedAt: new Date('2026-12-05T10:00:00.000Z'), updatedAt: new Date() },
    { id: 'running', status: 'printing', lastDispatchJobId: 'd-running', lastPrintJobId: 'd-running', lastDispatchedAt: new Date('2026-12-05T10:00:00.000Z'), updatedAt: new Date() }
  ]
  const jobs: Record<string, { id: string; finishedAt: Date | null; result: string; taskId: string | null }> = {
    'd-unconfirmed': { id: 'd-unconfirmed', finishedAt: closedAt, result: 'unknown', taskId: null },
    // Still printing: its own finish event decides the item.
    'd-running': { id: 'd-running', finishedAt: null, result: 'unknown', taskId: 'task-1' }
  }
  const db = {
    queueItem: {
      findMany: async () => items,
      updateMany: async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => { updates.push(args); return { count: 1 } }
    },
    printJob: { findFirst: async ({ where }: { where: { id: string } }) => jobs[where.id] ?? null },
    dispatchJob: { findFirst: async () => null }
  } as unknown as AnyPrismaClient

  assert.equal(await failEndedQueueDispatches(db), 1)
  assert.equal(updates[0]?.where.id, 'unconfirmed')
  assert.equal(updates[0]?.data.status, 'failed')
  assert.equal(updates[0]?.data.lastFinishedAt, closedAt)
})

// A print whose end the recorder could not observe (closed `unknown`, for example after a
// restart) announces no finish, so its item would otherwise stay printing.
test('a printing queue item whose job was closed without an outcome is marked failed', async () => {
  const updates: Array<{ where: Record<string, unknown>; data: Record<string, unknown> }> = []
  const items = [{ id: 'printing', status: 'printing', lastDispatchJobId: null, lastPrintJobId: 'job-1', lastDispatchedAt: null, updatedAt: new Date() }]
  const db = {
    queueItem: {
      findMany: async () => items,
      updateMany: async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => { updates.push(args); return { count: 1 } }
    },
    printJob: { findFirst: async () => ({ id: 'job-1', finishedAt: new Date('2026-12-05T12:00:00.000Z'), result: 'unknown', taskId: 'task-1' }) },
    dispatchJob: { findFirst: async () => null }
  } as unknown as AnyPrismaClient

  assert.equal(await failEndedQueueDispatches(db), 1)
  assert.equal(updates[0]?.where.status, 'printing')
  assert.equal(updates[0]?.data.status, 'failed')
})

test('a dispatcher retry of a failed queue dispatch is still matched to its item by id', async () => {
  const lookups: Array<{ status: { in: string[] } }> = []
  stub(printerManager, 'getWorkspaceId', () => 'workspace-1')
  stub(rootPrisma.queueItem, 'findFirst', async ({ where }: { where: { status: { in: string[] } } }) => {
    lookups.push(where)
    return { id: 'q1', quantity: 1, completedCount: 0, pinned: false }
  })
  stub(rootPrisma.queueItem, 'update', async () => ({}))
  await handlers().onStarted({ jobId: 'd-failed', printer, jobName: 'plate.gcode.3mf' })
  assert.ok(lookups[0]?.status.in.includes('failed'))
})

test('a dispatch refused only because the printer was busy goes back to waiting, and a retry takes it again', async () => {
  const moves: Array<{ where: Record<string, unknown>; data: Record<string, unknown> }> = []
  stub(printerManager, 'getWorkspaceId', () => 'workspace-1')
  stub(rootPrisma.queueItem, 'updateMany', async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => { moves.push(args); return { count: 1 } })
  const event = { jobId: 'd-busy', printerId: 'printer-1' }

  await handlers().onRefusedBusy(event)
  // A listing in between may have marked it failed, which a busy printer must not cost it.
  assert.deepEqual(moves[0]?.where, { workspaceId: 'workspace-1', lastDispatchJobId: 'd-busy', status: { in: ['dispatching', 'failed'] } })
  assert.deepEqual(moves[0]?.data, { status: 'queued', lastResult: null, lastFinishedAt: null })

  await handlers().onRetried(event)
  assert.deepEqual(moves[1]?.where.status, { in: ['queued'] })
  assert.equal(moves[1]?.data.status, 'dispatching')
})
