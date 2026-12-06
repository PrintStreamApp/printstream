import assert from 'node:assert/strict'
import { test } from 'node:test'
import { rootPrisma } from '../../lib/prisma.js'
import { usePrismaStubs } from '../../test-utils/prisma-stubs.js'
import { createOrderQueueLinkHandlers } from './queue-link.js'

const stub = usePrismaStubs()
const logger = { info() {}, warn() {}, error() {} }

test('a queue dispatch binds the order print only while it is not tied to a live attempt', async () => {
  // A part started directly and still uploading: bound to its own dispatch, with a printer.
  const row = {
    id: 'order-print-1',
    status: 'started',
    startedAt: new Date(),
    startedPrinterId: 'printer-1',
    lastDispatchJobId: 'direct-dispatch',
    lastPrintJobId: null,
    lastPrintResult: null,
    lastPrintFinishedAt: null,
    updatedAt: new Date()
  }
  const guards: Array<Record<string, unknown>> = []
  stub(rootPrisma.orderPrint, 'findFirst', async () => ({ id: row.id }))
  stub(rootPrisma.orderPrint, 'findUnique', async () => row)
  stub(rootPrisma.printJob, 'findFirst', async () => null)
  stub(rootPrisma.dispatchJob, 'findFirst', async () => ({ status: 'uploading', printerId: 'printer-1', finishedAt: null, updatedAt: new Date() }))
  stub(rootPrisma.orderPrint, 'updateMany', async ({ where }: { where: Record<string, unknown> }) => {
    guards.push(where)
    return { count: 0 }
  })

  await createOrderQueueLinkHandlers({ logger }).onDispatched({
    workspaceId: 'workspace-1',
    orderPrintId: row.id,
    printerId: 'printer-2',
    fileName: 'widget.gcode',
    plate: 1,
    printJobId: 'queue-dispatch'
  })

  // The write is limited to pending prints and queued ones (started, no printer), which
  // excludes this directly started part.
  assert.deepEqual(guards[0]?.OR, [
    { status: 'pending' },
    { status: 'started', startedPrinterId: null }
  ])
})
