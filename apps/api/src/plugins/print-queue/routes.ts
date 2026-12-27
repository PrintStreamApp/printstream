/**
 * HTTP routes for the print-queue plugin, mounted at `/api/plugins/print-queue`.
 *
 * The shared backlog: list/add/edit/reorder/remove queued items, manual single and
 * "start all idle" dispatch (which never bypasses `enqueueLibraryPrintSource`, so print
 * guards and the dispatcher still run), manual re-queue of failures, and per-workspace
 * settings. Dispatch claims an item (`queued -> dispatching`) atomically before
 * enqueuing so concurrent bulk-starts can't hand the same item or printer two jobs.
 */
import {
  JOBS_VIEW_PERMISSION,
  PRINTS_DISPATCH_PERMISSION,
  evaluateQueueItemForPrinter,
  isPrinterActiveJobStage,
  queueDispatchSchema,
  queueItemCreateSchema,
  queueItemUpdateSchema,
  queuePrintOptionsSchema,
  queueReorderSchema,
  queueSettingsSchema,
  type PrintFromLibrary,
  type QueueDryRunResult,
  type QueuePrintOptions,
  type QueueRequiredFilament,
  renderText,
  text,
  type LocalizedText
} from '@printstream/shared'
import { annotateRequestAuditLog, printOverrideAuditMetadata } from '../../lib/audit-logs.js'
import { requireRequestPermission } from '../../lib/authorization.js'
import { HttpError, badRequest, conflict, notFound } from '../../lib/http-error.js'
import { enqueueLibraryPrintSource, resolveLibraryPrintSource, validateLibraryPrint } from '../../lib/library-printing.js'
import { getPrintSourceKind } from '../../lib/print-dispatcher.js'
import { InsufficientFilamentError } from '../../lib/print-filament-compatibility.js'
import { printerEvents } from '../../lib/printer-events.js'
import { printerManager } from '../../lib/printer-manager.js'
import type { AnyPrismaClient } from '../../lib/prisma.js'
import { requireRequestWorkspaceId, requireRouteParam } from '../../lib/request-helpers.js'
import { broadcastPluginSettingsChanged, broadcastPrintDispatchChanged, broadcastQueueChanged } from '../../lib/ws-resource-events.js'
import type { ApiPluginContext } from '../../plugin/types.js'
import { resolveQueueDispatchConsents, type QueueDispatchConsents } from './dispatch-consent.js'
import { buildQueueDispatchLinkage } from './dispatch-linkage.js'
import { sweepQueue } from './sweep.js'
import {
  buildOrderedPrinterContexts,
  loadQueueSettings,
  resolveDispatchTarget,
  saveQueueSettings,
  toMatchOptions,
  type DispatchTarget,
  type ServerPrinterContext
} from './eligibility.js'
import {
  inspectQueuePlate,
  mergeAmsMapping,
  parseAmsMapping,
  parsePrintOptions,
  parseRequiredFilaments,
  queueItemInclude,
  resolveQueueableLibraryFile,
  resolveQueuedFileSource,
  toQueueItemDto,
  toQueueItemPlacement,
  withPlateSliceDataFrom,
  type QueueItemRow
} from './store.js'
import { invalidRequest } from '../../lib/validation-error.js'
import { failEndedQueueDispatches } from './completion.js'

const DISPATCHABLE_STATUSES = new Set(['queued', 'failed'])
/** Statuses whose details can still be edited (i.e. before the print has started). */
const EDITABLE_STATUSES = new Set(['queued', 'held', 'failed'])

export function registerQueueRoutes(context: ApiPluginContext): void {
  const { router, prisma, settings, logger } = context

  router.get('/items', requireRequestPermission(JOBS_VIEW_PERMISSION), async (_request, response) => {
    response.json({ items: await listQueueItems(prisma) })
  })

  router.post('/items', requireRequestPermission(PRINTS_DISPATCH_PERMISSION), async (request, response) => {
    const parsed = queueItemCreateSchema.safeParse(request.body)
    if (!parsed.success) throw invalidRequest(parsed.error)
    const workspaceId = requireRequestWorkspaceId(request)

    // Resolves the file by id, keeping (un-hiding) a slice-to-queue output so it
    // persists past the unreferenced-slice cleanup; rejects recycled/non-printable files.
    const file = await resolveQueueableLibraryFile(prisma, parsed.data.libraryFileId)
    await assertTargetPrinter(prisma, parsed.data.target)

    const plate = await inspectQueuePlate(file, parsed.data.plate, logger)
    if (!plate.plateExists) throw badRequest(text('error.print-queue.plate-not-in-file', { plate: parsed.data.plate, file: file.name }))

    const options = queuePrintOptionsSchema.parse(parsed.data.options ?? {})
    // Explicit required-material overrides (general "any printer" mapping) win over what the plate reports
    // for identity, but per-filament grams always come from the slice (the override omits them).
    const requiredFilaments = withPlateSliceDataFrom(parsed.data.requiredFilaments ?? plate.requiredFilaments, plate.requiredFilaments)
    const sortKey = await nextSortKey(prisma)

    // An order-linked item maps 1:1 to a single order print, so it is always a single
    // copy (the quantity control is hidden for order items on the client).
    const orderLink = parsed.data.orderLink ?? null
    const created = await prisma.queueItem.create({
      data: {
        workspaceId,
        libraryFileId: file.id,
        libraryFileStoredPath: file.storedPath,
        fileName: file.name,
        kind: getPrintSourceKind(file.name),
        plateIndex: parsed.data.plate,
        plateName: plate.plateName,
        quantity: orderLink ? 1 : parsed.data.quantity,
        pinned: orderLink ? false : parsed.data.pinned,
        sortKey,
        targetKind: parsed.data.target.kind,
        targetPrinterId: parsed.data.target.kind === 'printer' ? parsed.data.target.printerId ?? null : null,
        targetModel: parsed.data.target.kind === 'model' ? parsed.data.target.model ?? null : null,
        printOptionsJson: JSON.stringify(options),
        requiredFilamentsJson: JSON.stringify(requiredFilaments),
        compatibleModelsJson: JSON.stringify(plate.compatibleModels),
        plateType: plate.plateType,
        nozzleDiametersJson: JSON.stringify(plate.nozzleDiameters),
        projectExtruderCount: plate.projectExtruderCount,
        amsMappingJson: parsed.data.amsMapping?.length ? JSON.stringify(parsed.data.amsMapping) : null,
        label: normalizeLabel(parsed.data.label),
        orderId: orderLink?.orderId ?? null,
        orderPrintId: orderLink?.orderPrintId ?? null,
        status: 'queued'
      },
      include: queueItemInclude
    })

    annotateRequestAuditLog(request, {
      action: 'queue-item-add',
      resource: 'queue item',
      summary: `Added "${created.fileName}" to the print queue.`,
      metadata: {
        queueItemId: created.id,
        libraryFileId: file.id,
        quantity: created.quantity,
        pinned: created.pinned
      }
    })
    // Mirror the queued state onto the order print (shows "queued", blocks a double start).
    if (orderLink) {
      context.printerEvents.emit('order-print.queued', { workspaceId, orderPrintId: orderLink.orderPrintId })
    }
    broadcastQueueChanged(workspaceId)
    response.status(201).json({ item: toQueueItemDto(created) })
  })

  router.patch('/items/:id', requireRequestPermission(PRINTS_DISPATCH_PERMISSION), async (request, response) => {
    const id = requireRouteParam(request.params.id, 'id')
    const parsed = queueItemUpdateSchema.safeParse(request.body)
    if (!parsed.success) throw invalidRequest(parsed.error)

    const existing = await prisma.queueItem.findUnique({ where: { id }, include: queueItemInclude })
    if (!existing) throw notFound(text('error.print-queue.queue-item-not-found'))
    if (!EDITABLE_STATUSES.has(existing.status)) {
      throw conflict(text('error.print-queue.queued-item-can-no'))
    }

    if (parsed.data.status === 'held' && existing.status !== 'queued') {
      throw conflict(text('error.print-queue.only-queued-item-can'))
    }
    if (parsed.data.status === 'queued' && existing.status !== 'held') {
      throw conflict(text('error.print-queue.only-held-item-can'))
    }
    if (parsed.data.target) await assertTargetPrinter(prisma, parsed.data.target)
    if (parsed.data.pinned === true && existing.orderPrintId) {
      throw conflict(text('error.print-queue.order-linked-queue-items'))
    }

    // A plate change re-inspects the 3MF to refresh the plate name and the default
    // required materials (unless the caller also sent an explicit material override).
    let plateIndex: number | undefined
    let plateName: string | null | undefined
    let inspectedRequiredFilaments: QueueRequiredFilament[] | undefined
    let inspectedCompatibleModels: string[] | undefined
    let inspectedPlateType: string | null | undefined
    let inspectedNozzleDiameters: string[] | undefined
    let inspectedProjectExtruderCount: number | null | undefined
    if (parsed.data.plate !== undefined && parsed.data.plate !== existing.plateIndex) {
      const file = resolveQueuedFileSource(existing)
      if (!file) throw notFound(text('error.print-queue.library-file-queued-item'))
      const plate = await inspectQueuePlate(file, parsed.data.plate, logger)
      if (!plate.plateExists) throw badRequest(text('error.print-queue.plate-not-in-file', { plate: parsed.data.plate, file: file.name }))
      plateIndex = parsed.data.plate
      plateName = plate.plateName
      inspectedRequiredFilaments = plate.requiredFilaments
      inspectedCompatibleModels = plate.compatibleModels
      inspectedPlateType = plate.plateType
      inspectedNozzleDiameters = plate.nozzleDiameters
      inspectedProjectExtruderCount = plate.projectExtruderCount
    }

    // Grams come from the slice, not the user's identity override: source them from the freshly-inspected
    // plate (when the plate changed) or the prior stored row, matched by filament id.
    const gramsSource = inspectedRequiredFilaments ?? parseRequiredFilaments(existing.requiredFilamentsJson)
    const requiredFilamentsJson = parsed.data.requiredFilaments !== undefined
      ? JSON.stringify(withPlateSliceDataFrom(parsed.data.requiredFilaments, gramsSource))
      : inspectedRequiredFilaments !== undefined
        ? JSON.stringify(inspectedRequiredFilaments)
        : undefined
    const amsMappingJson = parsed.data.amsMapping === undefined
      ? undefined
      : parsed.data.amsMapping === null || parsed.data.amsMapping.length === 0
        ? null
        : JSON.stringify(parsed.data.amsMapping)

    await prisma.queueItem.update({
      where: { id: existing.id },
      data: {
        plateIndex,
        plateName,
        quantity: parsed.data.quantity ?? undefined,
        pinned: parsed.data.pinned ?? undefined,
        targetKind: parsed.data.target?.kind ?? undefined,
        targetPrinterId: parsed.data.target
          ? (parsed.data.target.kind === 'printer' ? parsed.data.target.printerId ?? null : null)
          : undefined,
        targetModel: parsed.data.target
          ? (parsed.data.target.kind === 'model' ? parsed.data.target.model ?? null : null)
          : undefined,
        printOptionsJson: resolveUpdatedPrintOptionsJson(existing, parsed.data.options, plateIndex),
        requiredFilamentsJson,
        compatibleModelsJson: inspectedCompatibleModels !== undefined ? JSON.stringify(inspectedCompatibleModels) : undefined,
        plateType: inspectedPlateType !== undefined ? inspectedPlateType : undefined,
        nozzleDiametersJson: inspectedNozzleDiameters !== undefined ? JSON.stringify(inspectedNozzleDiameters) : undefined,
        projectExtruderCount: inspectedProjectExtruderCount,
        amsMappingJson,
        label: parsed.data.label !== undefined ? normalizeLabel(parsed.data.label) : undefined,
        status: parsed.data.status ?? undefined
      }
    })

    const updated = await readQueueItem(prisma, existing.id)
    annotateRequestAuditLog(request, {
      action: 'queue-item-update',
      resource: 'queue item',
      summary: `Updated "${updated.fileName}" in the print queue.`,
      metadata: {
        queueItemId: updated.id,
        quantity: updated.quantity,
        pinned: updated.pinned,
        targetKind: updated.target.kind
      }
    })
    broadcastQueueChanged(requireRequestWorkspaceId(request))
    response.json({ item: updated })
  })

  router.post('/items/reorder', requireRequestPermission(PRINTS_DISPATCH_PERMISSION), async (request, response) => {
    const parsed = queueReorderSchema.safeParse(request.body)
    if (!parsed.success) throw invalidRequest(parsed.error)

    // updateMany is workspace-scoped (foreign/unknown ids no-op), so a fractional rank
    // is unnecessary: small backlogs renumber cheaply and unambiguously.
    await Promise.all(parsed.data.orderedIds.map((id, index) => (
      prisma.queueItem.updateMany({ where: { id }, data: { sortKey: index } })
    )))

    broadcastQueueChanged(requireRequestWorkspaceId(request))
    response.json({ items: await listQueueItems(prisma) })
  })

  router.post('/items/:id/dispatch', requireRequestPermission(PRINTS_DISPATCH_PERMISSION), async (request, response) => {
    const id = requireRouteParam(request.params.id, 'id')
    const parsed = queueDispatchSchema.safeParse(request.body ?? {})
    if (!parsed.success) throw invalidRequest(parsed.error)
    const workspaceId = requireRequestWorkspaceId(request)

    const item = await prisma.queueItem.findUnique({ where: { id }, include: queueItemInclude })
    if (!item) throw notFound(text('error.print-queue.queue-item-not-found'))
    assertDispatchable(item)

    const queueSettings = await loadQueueSettings(settings, workspaceId)
    const contexts = await buildOrderedPrinterContexts(prisma, queueSettings)
    const consents = resolveQueueDispatchConsents(
      parsed.data.dryRun ? 'dry-run' : 'person-start',
      {
        allowInsufficientFilament: parsed.data.allowInsufficientFilament === true,
        allowBlacklistedFilament: parsed.data.allowBlacklistedFilament === true,
        allowPrinterModelMismatch: parsed.data.allowPrinterModelMismatch === true
      }
    )
    const target = resolveDispatchTarget(
      toQueueItemPlacement(item),
      contexts,
      toMatchOptions(queueSettings),
      parsed.data.printerId,
      parsed.data.amsMapping,
      consents.allowPrinterModelMismatch
    )

    // Dry run ("Check"): report what a real Start would do, without uploading or starting.
    if (parsed.data.dryRun) {
      response.json(await buildQueueDryRunResult(
        item,
        target,
        contexts,
        parsed.data.amsMapping,
        workspaceId,
        consents
      ))
      return
    }

    if (!target.ok) throw conflict(target.reason)

    // Claim before enqueuing. The dispatcher can accept work before the HTTP request
    // finishes, so claiming afterward leaves a window where a second Start can enqueue
    // the same item. Preserve `failed` on rollback so a retry does not erase its history.
    const previousStatus = item.status
    const claim = await prisma.queueItem.updateMany({
      where: { id: item.id, status: previousStatus },
      data: { status: 'dispatching' }
    })
    if (claim.count !== 1) throw conflict(text('error.print-queue.queued-item-already-progress'))

    // An explicit mapping is the user's per-start material choice and wins outright; the auto path still
    // merges the item's stored slot overrides with the matcher's result.
    let job
    let dispatchAccepted = false
    try {
      job = await applyDispatch(
        prisma,
        item,
        target.printerId,
        target.amsMapping,
        workspaceId,
        parsed.data.amsMapping,
        consents,
        () => {
          dispatchAccepted = true
        }
      )
    } catch (error) {
      if (!dispatchAccepted) {
        try {
          await prisma.queueItem.updateMany({
            where: { id: item.id, status: 'dispatching' },
            data: { status: previousStatus }
          })
        } catch (rollbackError) {
          logger.warn('Could not roll back failed queue dispatch claim', {
            queueItemId: item.id,
            error: rollbackError
          })
        }
      }
      throw error
    }

    annotateRequestAuditLog(request, {
      action: 'queue-item-dispatch',
      resource: 'queue item',
      summary: `Dispatched a queued print to ${job.printerName}.`,
      // The consents ride the metadata for the same reason the library paths record theirs: a
      // person can waive the low-filament and blacklist guards from this dialog, and a bypass with
      // no durable trace is the one thing the audit trail exists to prevent.
      metadata: {
        queueItemId: item.id,
        printerId: target.printerId,
        jobId: job.printJobId,
        ...printOverrideAuditMetadata(consents)
      }
    })
    broadcastQueueChanged(workspaceId)
    broadcastPrintDispatchChanged(workspaceId)
    response.status(202).json({ item: await readQueueItem(prisma, item.id), job })
  })

  router.post('/items/dispatch-all', requireRequestPermission(PRINTS_DISPATCH_PERMISSION), async (request, response) => {
    const workspaceId = requireRequestWorkspaceId(request)
    const queueSettings = await loadQueueSettings(settings, workspaceId)
    const matchOptions = toMatchOptions(queueSettings)
    const contexts = await buildOrderedPrinterContexts(prisma, queueSettings)
    const idleContexts = contexts.filter((entry) => entry.status.online && !isPrinterActiveJobStage(entry.status.stage))

    const queuedItems = await prisma.queueItem.findMany({
      where: { status: 'queued' },
      orderBy: [{ sortKey: 'asc' }, { createdAt: 'asc' }],
      include: queueItemInclude
    })

    const started = await sweepQueue(idleContexts, queuedItems, {
      match: (item, printer) => {
        const evaluation = evaluateQueueItemForPrinter(toQueueItemPlacement(item), printer, matchOptions)
        return evaluation.eligible && evaluation.idle ? { amsMapping: evaluation.amsMapping } : null
      },
      // Atomic claim: only the bulk-start that flips queued -> dispatching proceeds.
      claim: async (item) => {
        const result = await prisma.queueItem.updateMany({ where: { id: item.id, status: 'queued' }, data: { status: 'dispatching' } })
        return result.count === 1
      },
      release: async (item, printer) => {
        try {
          await prisma.queueItem.updateMany({ where: { id: item.id, status: 'dispatching' }, data: { status: 'queued' } })
        } catch (rollbackError) {
          logger.warn('Could not roll back failed bulk queue dispatch claim', {
            queueItemId: item.id,
            printerId: printer.printerId,
            error: rollbackError
          })
        }
      },
      start: async (item, printer, amsMapping, onAccepted) => {
        const consents = resolveQueueDispatchConsents('unattended-sweep')
        const job = await applyDispatch(prisma, item, printer.printerId, amsMapping, workspaceId, undefined, consents, onAccepted)
        return job.printJobId
      },
      // The print checks answer 409 for what does not fit this printer.
      isRefusal: (error) => error instanceof HttpError && error.statusCode === 409,
      onFailure: (item, printer, error) => {
        logger.warn('Queue auto-dispatch failed for item', { queueItemId: item.id, printerId: printer.printerId, error })
      }
    })
    const dispatched = started.map(({ item, printer, jobId }) => ({ itemId: item.id, printerId: printer.printerId, jobId }))

    if (dispatched.length > 0) {
      annotateRequestAuditLog(request, {
        action: 'queue-dispatch-all',
        resource: 'queue',
        summary: `Started ${dispatched.length} queued print${dispatched.length === 1 ? '' : 's'} across idle printers.`,
        metadata: { dispatchedCount: dispatched.length }
      })
      broadcastQueueChanged(workspaceId)
      broadcastPrintDispatchChanged(workspaceId)
    }
    response.json({ dispatched, items: await listQueueItems(prisma) })
  })

  router.post('/items/:id/requeue', requireRequestPermission(PRINTS_DISPATCH_PERMISSION), async (request, response) => {
    const id = requireRouteParam(request.params.id, 'id')
    const existing = await prisma.queueItem.findUnique({ where: { id } })
    if (!existing) throw notFound(text('error.print-queue.queue-item-not-found'))
    if (existing.status !== 'failed') throw conflict(text('error.print-queue.only-failed-item-can'))

    await prisma.queueItem.update({
      where: { id: existing.id },
      data: { status: 'queued', lastPrintJobId: null, lastDispatchJobId: null }
    })
    broadcastQueueChanged(requireRequestWorkspaceId(request))
    response.json({ item: await readQueueItem(prisma, existing.id) })
  })

  router.delete('/items/:id', requireRequestPermission(PRINTS_DISPATCH_PERMISSION), async (request, response) => {
    const id = requireRouteParam(request.params.id, 'id')
    const existing = await prisma.queueItem.findUnique({ where: { id } })
    if (!existing) throw notFound(text('error.print-queue.queue-item-not-found'))

    await prisma.queueItem.delete({ where: { id: existing.id } })
    annotateRequestAuditLog(request, {
      action: 'queue-item-remove',
      resource: 'queue item',
      summary: `Removed "${existing.fileName}" from the print queue.`,
      metadata: { queueItemId: existing.id }
    })
    // Removing a still-queued order item releases its order print back to pending.
    // (A dispatched/printing/done item has already advanced the order: leave it.)
    if (existing.orderPrintId && (existing.status === 'queued' || existing.status === 'held')) {
      printerEvents.emit('order-print.unqueued', {
        workspaceId: requireRequestWorkspaceId(request),
        orderPrintId: existing.orderPrintId
      })
    }
    broadcastQueueChanged(requireRequestWorkspaceId(request))
    response.status(204).end()
  })

  router.get('/settings', requireRequestPermission(JOBS_VIEW_PERMISSION), async (request, response) => {
    response.json({ settings: await loadQueueSettings(settings, requireRequestWorkspaceId(request)) })
  })

  router.put('/settings', requireRequestPermission(PRINTS_DISPATCH_PERMISSION), async (request, response) => {
    const parsed = queueSettingsSchema.safeParse(request.body)
    if (!parsed.success) throw invalidRequest(parsed.error)
    const workspaceId = requireRequestWorkspaceId(request)
    await saveQueueSettings(settings, workspaceId, parsed.data)
    broadcastPluginSettingsChanged(context.pluginName, workspaceId)
    response.json({ settings: parsed.data })
  })
}

async function listQueueItems(prisma: AnyPrismaClient) {
  await failEndedQueueDispatches(prisma)
  const rows = await prisma.queueItem.findMany({
    orderBy: [{ sortKey: 'asc' }, { createdAt: 'asc' }],
    include: queueItemInclude
  })
  return rows.map(toQueueItemDto)
}

async function readQueueItem(prisma: AnyPrismaClient, id: string) {
  const row = await prisma.queueItem.findUnique({ where: { id }, include: queueItemInclude })
  if (!row) throw notFound(text('error.print-queue.queue-item-not-found'))
  return toQueueItemDto(row)
}

async function nextSortKey(prisma: AnyPrismaClient): Promise<number> {
  const last = await prisma.queueItem.findFirst({ orderBy: { sortKey: 'desc' }, select: { sortKey: true } })
  return (last?.sortKey ?? 0) + 1
}

function assertDispatchable(item: QueueItemRow): void {
  if (DISPATCHABLE_STATUSES.has(item.status)) return
  if (item.status === 'held') throw conflict(text('error.print-queue.resume-item-before-dispatching'))
  if (item.status === 'done') throw conflict(text('error.print-queue.queued-item-already-complete'))
  throw conflict(text('error.print-queue.queued-item-already-progress'))
}

/**
 * Enqueue a queued item to a printer through the shared library-print path and record
 * the dispatch linkage used for completion reconciliation. Callers claim the row as
 * `dispatching` before entering this helper, so accepting a job cannot leave it eligible
 * for a concurrent second dispatch.
 */
async function applyDispatch(
  prisma: AnyPrismaClient,
  item: QueueItemRow,
  printerId: string,
  computedAmsMapping: number[] | null,
  workspaceId: string,
  explicitAmsMapping: number[] | undefined,
  // Required, not defaulted: these are consent flags, and a default hands every
  // caller that forgets them the unattended sweep's override. See
  // `resolveQueueDispatchConsents`.
  consents: QueueDispatchConsents,
  /** Marks the irreversible boundary after the dispatcher accepts the print. */
  onAccepted: () => void
) {
  if (!item.libraryFileId) throw notFound(text('error.print-queue.library-file-queued-item'))

  // A per-start manual override is used verbatim (the user picked every slot). Otherwise: explicit
  // stored slot choices win per filament; -1 "auto" entries (material-mode filaments pinned to a
  // library / custom material) resolve from the matcher's computed mapping for this printer.
  const amsMapping = explicitAmsMapping ?? mergeAmsMapping(parseAmsMapping(item.amsMappingJson), computedAmsMapping ?? undefined)

  // The bytes it was queued with, even when the library file has been replaced since.
  const source = await resolveLibraryPrintSource(item.libraryFileId, workspaceId, item.libraryFileStoredPath)
  const job = await enqueueLibraryPrintSource(
    buildQueueDispatchInput(item, item.libraryFileId, printerId, amsMapping, consents),
    source
  )
  onAccepted()

  await prisma.queueItem.update({
    where: { id: item.id },
    data: buildQueueDispatchLinkage(job, printerId)
  })
  // Record the dispatch against the linked order print (the orders plugin listens);
  // it marks the print started so its existing PrintJob poll-sync tracks the result.
  if (item.orderPrintId) {
    printerEvents.emit('order-print.dispatched', {
      workspaceId,
      orderPrintId: item.orderPrintId,
      printerId,
      fileName: item.fileName,
      plate: item.plateIndex,
      printJobId: job.printJobId
    })
  }
  return job
}

/**
 * Build a dry-run ("Check") result: report whether a real Start would succeed and, if not, the first
 * failure: placement (no idle/eligible printer) or, via {@link validateLibraryPrint}, a resolved-but-
 * broken file ("File not found" / "File missing on bridge"), an offline printer, a print guard, or a
 * plate/filament incompatibility. Nothing is uploaded, started, or claimed.
 */
async function buildQueueDryRunResult(
  item: QueueItemRow,
  target: DispatchTarget,
  contexts: ServerPrinterContext[],
  explicitAmsMapping: number[] | undefined,
  workspaceId: string,
  consents: QueueDispatchConsents
): Promise<QueueDryRunResult> {
  if (!item.libraryFileId) {
    return dryRunFailure(text('error.print-queue.dispatch.library-file-gone'), null, null)
  }
  if (!target.ok) {
    return dryRunFailure(target.reason, null, null)
  }
  const printerName = contexts.find((ctx) => ctx.printerId === target.printerId)?.name ?? null
  const amsMapping = explicitAmsMapping ?? mergeAmsMapping(parseAmsMapping(item.amsMappingJson), target.amsMapping ?? undefined)
  const input = buildQueueDispatchInput(item, item.libraryFileId, target.printerId, amsMapping, consents)
  try {
    await validateLibraryPrint(input, workspaceId, item.libraryFileStoredPath)
    return { ok: true, reason: null, warning: null, printerId: target.printerId, printerName }
  } catch (error) {
    // A low-filament slot is not a failure: the unattended sweep waives it and a person is
    // offered a confirmation, so both real paths start the print. The check withholds consent
    // (see `allowsInsufficientFilament`) purely so this guard RUNS and can be reported.
    if (error instanceof InsufficientFilamentError) {
      return { ok: true, reason: null, warning: error.message, warningText: error.text, printerId: target.printerId, printerName }
    }
    if (error instanceof HttpError && error.text) return dryRunFailure(error.text, target.printerId, printerName)
    if (error instanceof Error) {
      return { ok: false, reason: error.message, warning: null, printerId: target.printerId, printerName }
    }
    return dryRunFailure(text('error.print-queue.dispatch.start-would-fail'), target.printerId, printerName)
  }
}

/**
 * A failed dry-run result: the reason in English for older clients, and as catalog text, which the
 * web shows in the reader's language.
 */
function dryRunFailure(reason: LocalizedText, printerId: string | null, printerName: string | null): QueueDryRunResult {
  return { ok: false, reason: renderText('en-US', reason), reasonText: reason, warning: null, printerId, printerName }
}

/**
 * Build the `PrintFromLibrary` input for a queued dispatch. The queue resolves the printer at dispatch
 * time, so the **printer-specific** plate type + nozzle diameters come from the resolved printer, not the
 * create-time options, which had no printer (a null plate type made the compatibility check throw a false
 * "choose the printer's current plate type" mismatch). Nozzle already falls back to the live status; we
 * still pass the configured value for parity with the print dialog.
 */
function buildQueueDispatchInput(
  item: QueueItemRow,
  libraryFileId: string,
  printerId: string,
  amsMapping: number[] | undefined,
  consents: QueueDispatchConsents
): PrintFromLibrary {
  const printer = printerManager.getPrinter(printerId)
  return {
    ...parsePrintOptions(item.printOptionsJson),
    fileId: libraryFileId,
    printerId,
    plate: item.plateIndex,
    amsMapping,
    // True for the unattended sweep over idle printers, which has nobody to answer a
    // low-filament confirmation: holding the item would stall a queue on an ESTIMATE (the
    // printer reports only a percent, only for tagged spools) to avoid something it already
    // handles by pausing when a slot runs dry. A person pressing Start passes their own
    // answer through, so the start dialog's confirmation means the same as every other one
    // and the "Check" dry run reports exactly what that Start would do.
    ...consents,
    currentPlateType: printer?.currentPlateType ?? null,
    currentNozzleDiameters: printer?.currentNozzleDiameters ?? []
  }
}

async function assertTargetPrinter(prisma: AnyPrismaClient, target: { kind: string; printerId?: string | null }): Promise<void> {
  if (target.kind !== 'printer' || !target.printerId) return
  const printer = await prisma.printer.findFirst({ where: { id: target.printerId }, select: { id: true } })
  if (!printer) throw badRequest(text('error.print-queue.pinned-printer-not-found'))
}

function normalizeLabel(value: string | null | undefined): string | null {
  const normalized = value?.trim()
  return normalized ? normalized : null
}

/**
 * Stored print options for an item update. A skip selection (`skipObjects` for whole models,
 * `skipInstances` for individual copies) is plate-specific, so a plate change without a fresh
 * options payload strips BOTH rather than silently carrying them over to a plate they were never
 * chosen for. `undefined` = leave the column untouched.
 */
function resolveUpdatedPrintOptionsJson(
  existing: Pick<QueueItemRow, 'printOptionsJson'>,
  options: QueuePrintOptions | undefined,
  changedPlateIndex: number | undefined
): string | undefined {
  if (options !== undefined) return JSON.stringify(options)
  if (changedPlateIndex === undefined) return undefined
  const stored = parsePrintOptions(existing.printOptionsJson)
  // BOTH skip fields are plate-specific and both must go: `skipInstances` holds `identify_id`s,
  // which belong to one plate even more strictly than object ids do, so a stale one does not merely
  // skip the wrong model, it fails the dispatch outright as an unmatched handle.
  const hasSkipObjects = stored.skipObjects != null && stored.skipObjects.length > 0
  const hasSkipInstances = stored.skipInstances != null && stored.skipInstances.length > 0
  if (!hasSkipObjects && !hasSkipInstances) return undefined
  const { skipObjects: _droppedObjects, skipInstances: _droppedInstances, ...rest } = stored
  return JSON.stringify(rest)
}
