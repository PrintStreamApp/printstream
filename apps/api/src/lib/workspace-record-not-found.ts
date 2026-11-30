/**
 * The not-found refusal for a workspace-scoped record, one sentence per kind of record.
 *
 * The workspace-scoping Prisma extension (`prisma.ts`) refuses a read or write of a row that is
 * missing or belongs to another workspace. Its message names what was not found in words a user
 * reads, never the database model's name, and each kind is its own catalog key so every language
 * words it its own way.
 */
import { text, type LocalizedText } from '@printstream/shared'

/** One refusal per model in `WORKSPACE_SCOPED_MODELS`; a test keeps the two lists in step. */
export const WORKSPACE_RECORD_NOT_FOUND: Readonly<Record<string, () => LocalizedText>> = {
  WorkspaceTag: () => text('error.database.not-found.tag'),
  Bridge: () => text('error.database.not-found.bridge'),
  Printer: () => text('error.database.not-found.printer'),
  PrintJob: () => text('error.database.not-found.print-job'),
  PrinterFault: () => text('error.database.not-found.printer-fault'),
  PrinterFaultGap: () => text('error.database.not-found.printer-fault'),
  PrintJobFault: () => text('error.database.not-found.printer-fault'),
  PrinterFaultIdlePeriod: () => text('error.database.not-found.printer-fault'),
  PrinterFaultJobSpan: () => text('error.database.not-found.printer-fault'),
  DispatchJob: () => text('error.database.not-found.dispatch-job'),
  LibraryFile: () => text('error.database.not-found.file'),
  LibraryFileVersion: () => text('error.database.not-found.file-version'),
  LibraryFileReplica: () => text('error.database.not-found.file'),
  LibraryDownloadLink: () => text('error.database.not-found.download-link'),
  LibraryFolder: () => text('error.database.not-found.folder'),
  LibraryFileFavorite: () => text('error.database.not-found.favorite'),
  PreparedSlicingSource: () => text('error.database.not-found.slicing-source'),
  SliceCacheEntry: () => text('error.database.not-found.sliced-file'),
  LibraryUploadCompletion: () => text('error.database.not-found.upload'),
  PrinterView: () => text('error.database.not-found.printer-view'),
  AuditLog: () => text('error.database.not-found.audit-entry'),
  AuthServiceAccount: () => text('error.database.not-found.service-account'),
  OrderTemplate: () => text('error.database.not-found.order-template'),
  OrderTemplateVariant: () => text('error.database.not-found.order-template-variant'),
  OrderTemplatePrint: () => text('error.database.not-found.order-template-print'),
  Order: () => text('error.database.not-found.order'),
  OrderVariantSelection: () => text('error.database.not-found.order-variant'),
  OrderPrint: () => text('error.database.not-found.order-print'),
  FilamentSpool: () => text('error.database.not-found.spool'),
  FilamentSpoolUsage: () => text('error.database.not-found.spool-usage'),
  CalibrationRun: () => text('error.database.not-found.calibration-run'),
  CalibrationResult: () => text('error.database.not-found.calibration-result'),
  QueueItem: () => text('error.database.not-found.queue-item'),
  WorkspaceStats: () => text('error.database.not-found.statistics'),
  PrinterStats: () => text('error.database.not-found.statistics'),
  PrinterMaintenanceTask: () => text('error.database.not-found.maintenance-task'),
  PrinterMaintenanceLog: () => text('error.database.not-found.maintenance-entry'),
  WorkspaceFeatureUsage: () => text('error.database.not-found.usage'),
  WorkspaceSubscription: () => text('error.database.not-found.subscription')
}

/**
 * The refusal for a missing `model` row. A model added to the scoped set without an entry here
 * still gets a readable sentence (the test catches the omission first).
 */
export function workspaceRecordNotFoundText(model: string): LocalizedText {
  return WORKSPACE_RECORD_NOT_FOUND[model]?.() ?? text('error.database.not-found.record')
}
