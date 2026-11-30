/**
 * Saved printer-view CRUD.
 *
 * Views persist Printers page preferences such as printer subsets,
 * cards-per-row, sort mode, and per-card content visibility so the web
 * app can restore named dashboard layouts from the database.
 */
import { Router } from 'express'
import { PRINTERS_VIEW_PERMISSION, printerViewInputSchema, text } from '@printstream/shared'
import { annotateRequestAuditLog } from '../lib/audit-logs.js'
import { requireRequestPermission } from '../lib/authorization.js'
import { conflict, badRequest, notFound } from '../lib/http-error.js'
import { prisma } from '../lib/prisma.js'
import { isUniqueConstraintError } from '../lib/prisma-errors.js'
import {
  serializePrinterCardContentSettings,
  serializePrinterViewIds,
  serializePrinterViewModelFilter,
  serializePrinterViewNozzleDiameterFilter,
  serializePrinterViewPlateTypeFilter,
  toPrinterViewDto
} from '../lib/printer-view-record.js'
import { clearPrintersDefaultViewIdIfMatches } from '../lib/general-settings.js'
import { requireRequestWorkspaceId } from '../lib/request-helpers.js'
import { broadcastPrinterViewsChanged } from '../lib/ws-resource-events.js'
import { invalidRequest } from '../lib/validation-error.js'

export const printerViewsRouter = Router()

printerViewsRouter.use(requireRequestPermission(PRINTERS_VIEW_PERMISSION))

printerViewsRouter.get('/', async (_request, response) => {
  const rows = await prisma.printerView.findMany({ orderBy: { name: 'asc' } })
  response.json({ views: rows.map(toPrinterViewDto) })
})

printerViewsRouter.post('/', async (request, response) => {
  const parsed = printerViewInputSchema.safeParse(request.body)
  if (!parsed.success) {
    throw invalidRequest(parsed.error)
  }
  const workspaceId = requireRequestWorkspaceId(request)

  await assertKnownPrinterIds(parsed.data.printerIds)

  try {
    const created = await prisma.printerView.create({
      data: {
        workspaceId,
        name: parsed.data.name,
        printerIds: serializePrinterViewIds(parsed.data.printerIds),
        cardsPerRow: parsed.data.cardsPerRow,
        stateFilter: parsed.data.stateFilter,
        modelFilter: serializePrinterViewModelFilter(parsed.data.modelFilter),
        nozzleDiameterFilter: serializePrinterViewNozzleDiameterFilter(parsed.data.nozzleDiameterFilter),
        plateTypeFilter: serializePrinterViewPlateTypeFilter(parsed.data.plateTypeFilter),
        sortKey: parsed.data.sort.key,
        sortDirection: parsed.data.sort.direction,
        group: parsed.data.group,
        cardContentSettings: serializePrinterCardContentSettings(parsed.data.cardContentSettings)
      }
    })
    annotateRequestAuditLog(request, {
      action: 'create-printer-view',
      resource: 'printer view',
      summary: `Created printer view ${created.name}.`,
      metadata: {
        viewId: created.id,
        viewName: created.name
      }
    })
    broadcastPrinterViewsChanged(workspaceId)
    response.status(201).json({ view: toPrinterViewDto(created) })
  } catch (error) {
    if (isUniqueConstraintError(error)) throw conflict(text('error.printer-views.name-taken'))
    throw error
  }
})

printerViewsRouter.patch('/:id', async (request, response) => {
  const parsed = printerViewInputSchema.safeParse(request.body)
  if (!parsed.success) {
    throw invalidRequest(parsed.error)
  }
  const workspaceId = requireRequestWorkspaceId(request)

  const existing = await prisma.printerView.findUnique({ where: { id: request.params.id } })
  if (!existing) throw notFound(text('error.printer-views.not-found'))

  await assertKnownPrinterIds(parsed.data.printerIds)

  try {
    const updated = await prisma.printerView.update({
      where: { id: existing.id },
      data: {
        name: parsed.data.name,
        printerIds: serializePrinterViewIds(parsed.data.printerIds),
        cardsPerRow: parsed.data.cardsPerRow,
        stateFilter: parsed.data.stateFilter,
        modelFilter: serializePrinterViewModelFilter(parsed.data.modelFilter),
        nozzleDiameterFilter: serializePrinterViewNozzleDiameterFilter(parsed.data.nozzleDiameterFilter),
        plateTypeFilter: serializePrinterViewPlateTypeFilter(parsed.data.plateTypeFilter),
        sortKey: parsed.data.sort.key,
        sortDirection: parsed.data.sort.direction,
        group: parsed.data.group,
        cardContentSettings: serializePrinterCardContentSettings(parsed.data.cardContentSettings)
      }
    })
    annotateRequestAuditLog(request, {
      action: 'update-printer-view',
      resource: 'printer view',
      summary: existing.name !== updated.name
        ? `Updated printer view ${existing.name} (renamed to ${updated.name}).`
        : `Updated printer view ${updated.name}.`,
      metadata: {
        viewId: updated.id,
        previousName: existing.name,
        viewName: updated.name
      }
    })
    broadcastPrinterViewsChanged(workspaceId)
    response.json({ view: toPrinterViewDto(updated) })
  } catch (error) {
    if (isUniqueConstraintError(error)) throw conflict(text('error.printer-views.name-taken'))
    throw error
  }
})

printerViewsRouter.delete('/:id', async (request, response) => {
  const workspaceId = requireRequestWorkspaceId(request)
  const existing = await prisma.printerView.findUnique({ where: { id: request.params.id } })
  if (!existing) throw notFound(text('error.printer-views.not-found'))
  annotateRequestAuditLog(request, {
    action: 'delete-printer-view',
    resource: 'printer view',
    summary: `Deleted printer view ${existing.name}.`,
    metadata: {
      viewId: existing.id,
      viewName: existing.name
    }
  })
  await prisma.printerView.delete({ where: { id: existing.id } })
  // The workspace default-view setting must not keep naming the deleted view.
  await clearPrintersDefaultViewIdIfMatches(existing.id)
  broadcastPrinterViewsChanged(workspaceId)
  response.status(204).end()
})

async function assertKnownPrinterIds(printerIds: readonly string[]): Promise<void> {
  if (printerIds.length === 0) return
  const rows = await prisma.printer.findMany({
    where: { id: { in: [...printerIds] } },
    select: { id: true }
  })
  const knownIds = new Set(rows.map((row) => row.id))
  const unknownId = printerIds.find((id) => !knownIds.has(id))
  if (unknownId) {
    throw badRequest(text('error.printer-views.unknown-printer', { id: unknownId }))
  }
}

