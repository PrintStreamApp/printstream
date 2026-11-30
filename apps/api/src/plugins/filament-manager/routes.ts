/**
 * HTTP routes for the filament-manager plugin, mounted at
 * `/api/plugins/filament-manager`. Reads use `LIBRARY_VIEW`; mutations use
 * `LIBRARY_MANAGE`; the auto-add toggle uses `SETTINGS_MANAGE`. Handlers stay
 * thin: data logic lives in `store.ts`, serialization in `dto.ts`.
 */
import { clearSlotMaterial } from '../../lib/slot-materials.js'
import { printerManager } from '../../lib/printer-manager.js'
import {
  LIBRARY_MANAGE_PERMISSION,
  LIBRARY_VIEW_PERMISSION,
  SETTINGS_MANAGE_PERMISSION,
  spoolCreateSchema,
  spoolUpdateSchema,
  spoolAdjustSchema,
  spoolAssignSchema,
  filamentManagerSettingsSchema,
  filamentBarcodeLookupInputSchema,
  type FilamentUsageEntry,
  type FilamentUsageSource,
  text
} from '@printstream/shared'
import type { FilamentSpoolUsage } from '@prisma/client'
import type { ApiPluginContext } from '../../plugin/types.js'
import { annotateRequestAuditLog, skipRequestAuditLog } from '../../lib/audit-logs.js'
import { requireRequestPermission } from '../../lib/authorization.js'
import { HttpError, notFound } from '../../lib/http-error.js'
import { requireRequestWorkspaceId, requireRouteParam } from '../../lib/request-helpers.js'
import { getWorkspaceCurrency } from '../../lib/general-settings.js'
import { broadcastPluginSettingsChanged } from '../../lib/ws-resource-events.js'
import { toSpoolDto } from './dto.js'
import { broadcastSpoolsChanged } from './events.js'
import { loadAutoAddBambuSpools, setAutoAddBambuSpools } from './settings.js'
import type { FilamentBarcodeCatalog } from './barcode-catalog.js'
import {
  adjustSpoolRow,
  assignSpoolRow,
  createSpoolRow,
  deleteSpoolRow,
  getSpoolRow,
  listSpoolRows,
  listUsageRows,
  readFilamentUsageStats,
  recycleSpoolRow,
  restoreSpoolRow,
  unassignSpoolRow,
  updateSpoolRow
} from './store.js'
import { invalidRequest } from '../../lib/validation-error.js'

function usageToDto(row: FilamentSpoolUsage): FilamentUsageEntry {
  return {
    id: row.id,
    spoolId: row.spoolId,
    jobId: row.jobId,
    grams: row.grams,
    source: row.source as FilamentUsageSource,
    note: row.note,
    recordedAt: row.recordedAt.toISOString()
  }
}

export function registerFilamentManagerRoutes(context: ApiPluginContext, barcodeCatalog: FilamentBarcodeCatalog): void {
  const db = context.prisma

  // --- settings -----------------------------------------------------
  context.router.get('/settings', requireRequestPermission(SETTINGS_MANAGE_PERMISSION), async (request, response) => {
    const workspaceId = requireRequestWorkspaceId(request)
    response.json({ autoAddBambuSpools: await loadAutoAddBambuSpools(context.settings, workspaceId) })
  })

  context.router.put('/settings', requireRequestPermission(SETTINGS_MANAGE_PERMISSION), async (request, response) => {
    const workspaceId = requireRequestWorkspaceId(request)
    const parsed = filamentManagerSettingsSchema.safeParse(request.body)
    if (!parsed.success) throw invalidRequest(parsed.error)
    await setAutoAddBambuSpools(context.settings, workspaceId, parsed.data.autoAddBambuSpools)
    annotateRequestAuditLog(request, {
      action: 'update-filament-manager-settings',
      resource: 'filament-manager settings',
      summary: `Auto-add Bambu spools ${parsed.data.autoAddBambuSpools ? 'enabled' : 'disabled'}.`,
      metadata: { autoAddBambuSpools: parsed.data.autoAddBambuSpools }
    })
    broadcastPluginSettingsChanged(context.pluginName, workspaceId)
    response.json({ autoAddBambuSpools: parsed.data.autoAddBambuSpools })
  })

  // --- stats --------------------------------------------------------
  context.router.get('/stats', requireRequestPermission(LIBRARY_VIEW_PERMISSION), async (request, response) => {
    const workspaceId = requireRequestWorkspaceId(request)
    response.json(await readFilamentUsageStats(db, workspaceId))
  })

  // A lookup reads a public catalog and changes no PrintStream state. Barcode scanners may retry
  // rapidly while settling on a label, so recording each attempt would create audit-log noise.
  context.router.post('/barcodes/lookup', requireRequestPermission(LIBRARY_MANAGE_PERMISSION), async (request, response) => {
    skipRequestAuditLog(request)
    const parsed = filamentBarcodeLookupInputSchema.safeParse(request.body)
    if (!parsed.success) throw invalidRequest(parsed.error)
    try {
      response.json({
        code: parsed.data.code,
        source: 'open-filament-database',
        product: await barcodeCatalog.lookup(parsed.data.code)
      })
    } catch (error) {
      context.logger.warn('Filament barcode lookup is unavailable', error)
      throw new HttpError(503, text('error.filament-manager.filament-barcode-catalog-temporarily'))
    }
  })

  // --- spools -------------------------------------------------------
  context.router.get('/spools', requireRequestPermission(LIBRARY_VIEW_PERMISSION), async (request, response) => {
    const workspaceId = requireRequestWorkspaceId(request)
    const rows = await listSpoolRows(db, workspaceId, {
      includeArchived: request.query.includeArchived === 'true',
      includeDeleted: request.query.includeDeleted === 'true'
    })
    response.json({ spools: rows.map(toSpoolDto) })
  })

  context.router.post('/spools', requireRequestPermission(LIBRARY_MANAGE_PERMISSION), async (request, response) => {
    const workspaceId = requireRequestWorkspaceId(request)
    const parsed = spoolCreateSchema.safeParse(request.body)
    if (!parsed.success) throw invalidRequest(parsed.error)
    const row = await createSpoolRow(db, workspaceId, parsed.data, await getWorkspaceCurrency(workspaceId))
    annotateRequestAuditLog(request, {
      action: 'create-filament-spool',
      resource: 'filament spool',
      summary: `Added ${row.brand ?? ''} ${row.filamentType} spool to the filament library.`.trim(),
      metadata: { spoolId: row.id, filamentType: row.filamentType }
    })
    broadcastSpoolsChanged(context, workspaceId)
    response.status(201).json(toSpoolDto(row))
  })

  context.router.get('/spools/:id', requireRequestPermission(LIBRARY_VIEW_PERMISSION), async (request, response) => {
    const workspaceId = requireRequestWorkspaceId(request)
    const id = requireRouteParam(request.params.id, 'id')
    const row = await getSpoolRow(db, workspaceId, id)
    if (!row) throw notFound(text('error.filament-manager.filament-spool-not-found'))
    response.json(toSpoolDto(row))
  })

  context.router.patch('/spools/:id', requireRequestPermission(LIBRARY_MANAGE_PERMISSION), async (request, response) => {
    const workspaceId = requireRequestWorkspaceId(request)
    const id = requireRouteParam(request.params.id, 'id')
    const parsed = spoolUpdateSchema.safeParse(request.body)
    if (!parsed.success) throw invalidRequest(parsed.error)
    const row = await updateSpoolRow(db, workspaceId, id, parsed.data, await getWorkspaceCurrency(workspaceId))
    if (!row) throw notFound(text('error.filament-manager.filament-spool-not-found'))
    annotateRequestAuditLog(request, {
      action: 'update-filament-spool',
      resource: 'filament spool',
      summary: `Updated ${row.filamentType} spool.`,
      metadata: { spoolId: row.id }
    })
    broadcastSpoolsChanged(context, workspaceId)
    response.json(toSpoolDto(row))
  })

  context.router.post('/spools/:id/adjust', requireRequestPermission(LIBRARY_MANAGE_PERMISSION), async (request, response) => {
    const workspaceId = requireRequestWorkspaceId(request)
    const id = requireRouteParam(request.params.id, 'id')
    const parsed = spoolAdjustSchema.safeParse(request.body)
    if (!parsed.success) throw invalidRequest(parsed.error)
    const row = await adjustSpoolRow(db, workspaceId, id, parsed.data)
    if (!row) throw notFound(text('error.filament-manager.filament-spool-not-found'))
    annotateRequestAuditLog(request, {
      action: 'adjust-filament-spool',
      resource: 'filament spool',
      summary: `Adjusted remaining filament to ${Math.round(row.remainingGrams)}g.`,
      metadata: { spoolId: row.id, remainingGrams: row.remainingGrams }
    })
    broadcastSpoolsChanged(context, workspaceId)
    response.json(toSpoolDto(row))
  })

  context.router.post('/spools/:id/assign', requireRequestPermission(LIBRARY_MANAGE_PERMISSION), async (request, response) => {
    const workspaceId = requireRequestWorkspaceId(request)
    const id = requireRouteParam(request.params.id, 'id')
    const parsed = spoolAssignSchema.safeParse(request.body)
    if (!parsed.success) throw invalidRequest(parsed.error)
    const row = await assignSpoolRow(db, workspaceId, id, parsed.data)
    if (!row) throw notFound(text('error.filament-manager.filament-spool-not-found'))
    await clearSlotMaterial(workspaceId, parsed.data.printerId, parsed.data.amsId, parsed.data.slotId ?? null)
    printerManager.refreshSlotMaterials(parsed.data.printerId)
    annotateRequestAuditLog(request, {
      action: 'assign-filament-spool',
      resource: 'filament spool',
      summary: `Loaded ${row.filamentType} spool into a printer slot.`,
      metadata: { spoolId: row.id, printerId: parsed.data.printerId, amsId: parsed.data.amsId, slotId: parsed.data.slotId ?? null }
    })
    broadcastSpoolsChanged(context, workspaceId)
    if (parsed.data.slotId != null) {
      context.printerEvents.emit('ams-slot.filament-loaded', {
        workspaceId,
        printerId: parsed.data.printerId,
        amsId: parsed.data.amsId,
        slotId: parsed.data.slotId,
        spoolId: row.id,
        brand: row.brand,
        filamentType: row.filamentType,
        materialSubtype: row.materialSubtype,
        colorName: row.colorName
      })
    }
    response.json(toSpoolDto(row))
  })

  context.router.post('/spools/:id/unassign', requireRequestPermission(LIBRARY_MANAGE_PERMISSION), async (request, response) => {
    const workspaceId = requireRequestWorkspaceId(request)
    const id = requireRouteParam(request.params.id, 'id')
    const row = await unassignSpoolRow(db, workspaceId, id)
    if (!row) throw notFound(text('error.filament-manager.filament-spool-not-found'))
    broadcastSpoolsChanged(context, workspaceId)
    response.json(toSpoolDto(row))
  })

  context.router.post('/spools/:id/recycle', requireRequestPermission(LIBRARY_MANAGE_PERMISSION), async (request, response) => {
    const workspaceId = requireRequestWorkspaceId(request)
    const id = requireRouteParam(request.params.id, 'id')
    const recycled = await recycleSpoolRow(db, workspaceId, id)
    if (!recycled) throw notFound(text('error.filament-manager.filament-spool-not-found'))
    annotateRequestAuditLog(request, {
      action: 'recycle-filament-spool',
      resource: 'filament spool',
      summary: 'Moved a filament spool to the recycle bin.',
      metadata: { spoolId: id }
    })
    broadcastSpoolsChanged(context, workspaceId)
    response.json({ id, deleted: true })
  })

  context.router.post('/spools/:id/restore', requireRequestPermission(LIBRARY_MANAGE_PERMISSION), async (request, response) => {
    const workspaceId = requireRequestWorkspaceId(request)
    const id = requireRouteParam(request.params.id, 'id')
    const row = await restoreSpoolRow(db, workspaceId, id)
    if (!row) throw notFound(text('error.filament-manager.filament-spool-not-found'))
    broadcastSpoolsChanged(context, workspaceId)
    response.json(toSpoolDto(row))
  })

  context.router.delete('/spools/:id', requireRequestPermission(LIBRARY_MANAGE_PERMISSION), async (request, response) => {
    const workspaceId = requireRequestWorkspaceId(request)
    const id = requireRouteParam(request.params.id, 'id')
    const deleted = await deleteSpoolRow(db, workspaceId, id)
    if (!deleted) throw notFound(text('error.filament-manager.filament-spool-not-found'))
    annotateRequestAuditLog(request, {
      action: 'delete-filament-spool',
      resource: 'filament spool',
      summary: 'Permanently deleted a filament spool.',
      metadata: { spoolId: id }
    })
    broadcastSpoolsChanged(context, workspaceId)
    response.json({ id, deleted: true })
  })

  context.router.get('/spools/:id/usage', requireRequestPermission(LIBRARY_VIEW_PERMISSION), async (request, response) => {
    const workspaceId = requireRequestWorkspaceId(request)
    const id = requireRouteParam(request.params.id, 'id')
    const spool = await getSpoolRow(db, workspaceId, id)
    if (!spool) throw notFound(text('error.filament-manager.filament-spool-not-found'))
    const rows = await listUsageRows(db, workspaceId, id)
    response.json({ usage: rows.map(usageToDto) })
  })
}
