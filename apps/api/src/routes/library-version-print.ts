/**
 * Print an archived library version without changing the current file.
 *
 * The parent registers this static version route before current-file id routes. Dispatch and
 * printing safeguards remain in library-printing; this route validates the request and records
 * the historical version and any accepted safety overrides in the audit trail.
 */
import type { Router } from 'express'
import { PRINTS_DISPATCH_PERMISSION, printFromLibrarySchema, text } from '@printstream/shared'
import { annotateRequestAuditLog, printOverrideAuditMetadata } from '../lib/audit-logs.js'
import { requireRequestPermission } from '../lib/authorization.js'
import { notFound } from '../lib/http-error.js'
import { enqueueLibraryPrintSource, toLibraryVersionPrintSource } from '../lib/library-printing.js'
import { prisma } from '../lib/prisma.js'
import { requireRouteParam } from '../lib/request-helpers.js'
import { broadcastPrintDispatchChanged } from '../lib/ws-resource-events.js'
import { invalidRequest } from '../lib/validation-error.js'

/** Register archived-version dispatch before current-file id routes. */
export function registerLibraryVersionPrintRoute(router: Router): void {
  router.post('/versions/:versionId/print', requireRequestPermission(PRINTS_DISPATCH_PERMISSION), async (request, response) => {
    const versionId = requireRouteParam(request.params.versionId, 'Version id')
    const parsed = printFromLibrarySchema.omit({ fileId: true }).safeParse(request.body)
    if (!parsed.success) {
      throw invalidRequest(parsed.error)
    }
    const version = await prisma.libraryFileVersion.findUnique({ where: { id: versionId } })
    if (!version) throw notFound(text('error.library.version-not-found'))
    const job = await enqueueLibraryPrintSource({
      fileId: version.libraryFileId,
      ...parsed.data
    }, toLibraryVersionPrintSource(version))
    annotateRequestAuditLog(request, {
      action: 'start-print-version',
      resource: 'print job',
      summary: `Queued print ${job.jobName} from version ${version.versionNumber} on ${job.printerName}.`,
      metadata: {
        jobId: job.id,
        printerId: job.printerId,
        printerName: job.printerName,
        fileId: version.libraryFileId,
        versionId: version.id,
        versionNumber: version.versionNumber,
        fileName: version.name,
        plate: job.plate,
        ...printOverrideAuditMetadata(parsed.data)
      }
    })
    broadcastPrintDispatchChanged(version.workspaceId)
    response.status(202).json({ job })
  })
}
