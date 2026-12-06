/**
 * Cross-plugin bridge: the print-queue emits `order-print.*` events on the shared
 * printerEvents bus when a queued item is linked to an order print. These handlers
 * mirror the queue lifecycle onto the order print so queuing and dispatching from the
 * queue advance the order, without either plugin importing the other.
 *
 * The state reuses the existing order-print machinery: an order print
 * with `status='started'` but no `startedPrinterId` reads as **queued**; setting the
 * printer at dispatch binds it to the dispatched job, after which the PrintJob
 * poll-sync (`syncOrderPrintState`) follows that job's result → awaiting-confirmation.
 *
 * Runs outside a request, so it uses `rootPrisma` with the event's explicit `workspaceId`
 * (mirrors the print-queue's completion handlers).
 */
import { rootPrisma } from '../../lib/prisma.js'
import { broadcastOrdersChanged } from '../../lib/ws-resource-events.js'
import type { PluginLogger } from '../../plugin/types.js'
import { syncOrderPrintState } from './print-sync.js'

interface OrderQueueLinkDeps {
  logger: PluginLogger
}

export interface OrderQueueLinkHandlers {
  onQueued: (event: { workspaceId: string; orderPrintId: string }) => Promise<void>
  onUnqueued: (event: { workspaceId: string; orderPrintId: string }) => Promise<void>
  onDispatched: (event: {
    workspaceId: string
    orderPrintId: string
    printerId: string
    fileName: string
    plate: number
    printJobId: string
  }) => Promise<void>
}

export function createOrderQueueLinkHandlers(deps: OrderQueueLinkDeps): OrderQueueLinkHandlers {
  async function onQueued(event: { workspaceId: string; orderPrintId: string }): Promise<void> {
    try {
      // Mark a not-yet-started print as queued; never clobber a started/completed one.
      const result = await rootPrisma.orderPrint.updateMany({
        where: { id: event.orderPrintId, workspaceId: event.workspaceId, status: 'pending' },
        data: {
          status: 'started',
          startedAt: new Date(),
          startedPrinterId: null,
          lastDispatchJobId: null,
          lastPrintJobId: null,
          lastPrintResult: null,
          lastPrintFinishedAt: null,
          completionSource: null,
          completedAt: null
        }
      })
      if (result.count > 0) broadcastOrdersChanged(event.workspaceId)
    } catch (error) {
      deps.logger.warn('Failed to mark order print as queued', { orderPrintId: event.orderPrintId, error })
    }
  }

  async function onUnqueued(event: { workspaceId: string; orderPrintId: string }): Promise<void> {
    try {
      // Revert only if still in the pre-dispatch queued pseudo-state (started, no printer/job).
      const result = await rootPrisma.orderPrint.updateMany({
        where: {
          id: event.orderPrintId,
          workspaceId: event.workspaceId,
          status: 'started',
          startedPrinterId: null,
          lastPrintJobId: null
        },
        data: { status: 'pending', startedAt: null }
      })
      if (result.count > 0) broadcastOrdersChanged(event.workspaceId)
    } catch (error) {
      deps.logger.warn('Failed to release order print from the queue', { orderPrintId: event.orderPrintId, error })
    }
  }

  async function onDispatched(event: {
    workspaceId: string
    orderPrintId: string
    printerId: string
    fileName: string
    plate: number
    printJobId: string
  }): Promise<void> {
    try {
      // Sync is lazy, so first bring the print up to date: a previous attempt may have
      // ended (a failed queue print being re-dispatched) without the row showing it yet.
      const current = await rootPrisma.orderPrint.findFirst({
        where: { id: event.orderPrintId, workspaceId: event.workspaceId },
        select: { id: true }
      })
      if (!current) return
      await syncOrderPrintState(rootPrisma, current.id)

      // Record the started print (mirrors the direct start route) and bind it to the
      // dispatched job, so the poll-sync follows that exact job's result. Only while the
      // print is not bound to a live attempt: pending, or queued (started with no printer).
      // A print started directly, or already printing, keeps its own attempt.
      const result = await rootPrisma.orderPrint.updateMany({
        where: {
          id: event.orderPrintId,
          workspaceId: event.workspaceId,
          OR: [
            { status: 'pending' },
            { status: 'started', startedPrinterId: null }
          ]
        },
        data: {
          status: 'started',
          libraryFileName: event.fileName,
          plate: event.plate,
          startedPrinterId: event.printerId,
          startedAt: new Date(),
          attemptCount: { increment: 1 },
          lastDispatchJobId: event.printJobId,
          lastPrintJobId: null,
          lastPrintResult: null,
          lastPrintFinishedAt: null,
          completionSource: null,
          completedAt: null
        }
      })
      if (result.count > 0) broadcastOrdersChanged(event.workspaceId)
    } catch (error) {
      deps.logger.warn('Failed to record a queue-dispatched order print', { orderPrintId: event.orderPrintId, error })
    }
  }

  return { onQueued, onUnqueued, onDispatched }
}
