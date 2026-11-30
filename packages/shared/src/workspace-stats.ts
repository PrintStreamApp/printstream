/**
 * Shared contract for the workspace (workspace) stats page: the durable print/
 * filament rollups (mirroring `WorkspaceStats`), the get-started quick-start
 * checklist, and the activity history. Consumed by the workspace stats view.
 */
import { z } from 'zod'
import { statsActivityHistorySchema } from './stats-activity.js'
import { localizedTextSchema } from './messages/text-schema.js'

export const workspaceStatsQuickStartItemSchema = z.object({
  id: z.enum(['connect-bridge', 'add-printer', 'start-first-print']),
  /** English, kept for older clients and Home Assistant. */
  title: z.string().min(1),
  description: z.string().min(1),
  /** The same title and description as catalog text, which the web shows in the reader's language. */
  titleText: localizedTextSchema.optional().catch(undefined),
  descriptionText: localizedTextSchema.optional().catch(undefined),
  complete: z.boolean()
})

export type WorkspaceStatsQuickStartItem = z.infer<typeof workspaceStatsQuickStartItemSchema>

export const workspaceStatsSummarySchema = z.object({
  printerCount: z.number().int().nonnegative(),
  printsInProgress: z.number().int().nonnegative(),
  // Keep the existing wire key for older clients; selected ranges change its length.
  activityLast30Days: statsActivityHistorySchema,
  totalPrints: z.number().int().nonnegative(),
  successfulPrints: z.number().int().nonnegative(),
  failedPrints: z.number().int().nonnegative(),
  cancelledPrints: z.number().int().nonnegative(),
  failedOrCancelledPrints: z.number().int().nonnegative(),
  totalPrintHours: z.number().nonnegative(),
  successfulPrintHours: z.number().nonnegative(),
  failedPrintHours: z.number().nonnegative(),
  cancelledPrintHours: z.number().nonnegative(),
  wastedPrintHours: z.number().nonnegative(),
  filamentKilogramsPrinted: z.number().nonnegative().nullable(),
  successfulFilamentKilogramsPrinted: z.number().nonnegative().nullable(),
  failedFilamentKilogramsPrinted: z.number().nonnegative().nullable(),
  cancelledFilamentKilogramsPrinted: z.number().nonnegative().nullable(),
  wastedFilamentKilogramsPrinted: z.number().nonnegative().nullable(),
  filamentMetersPrinted: z.number().nonnegative().nullable(),
  successfulFilamentMetersPrinted: z.number().nonnegative().nullable(),
  failedFilamentMetersPrinted: z.number().nonnegative().nullable(),
  cancelledFilamentMetersPrinted: z.number().nonnegative().nullable(),
  wastedFilamentMetersPrinted: z.number().nonnegative().nullable(),
  filamentFeetPrinted: z.number().nonnegative().nullable(),
  successfulFilamentFeetPrinted: z.number().nonnegative().nullable(),
  failedFilamentFeetPrinted: z.number().nonnegative().nullable(),
  cancelledFilamentFeetPrinted: z.number().nonnegative().nullable(),
  wastedFilamentFeetPrinted: z.number().nonnegative().nullable()
})

export type WorkspaceStatsSummary = z.infer<typeof workspaceStatsSummarySchema>

export const workspaceStatsResponseSchema = z.object({
  setupRequired: z.boolean(),
  hasConnectedBridges: z.boolean(),
  quickStartCompletedCount: z.number().int().nonnegative(),
  quickStartItems: z.array(workspaceStatsQuickStartItemSchema),
  stats: workspaceStatsSummarySchema
})

export type WorkspaceStatsResponse = z.infer<typeof workspaceStatsResponseSchema>

/** Recorded outcomes for a current printer; manual usage adjustments are excluded. */
export const workspacePrinterOutcomeSchema = z.object({
  printerId: z.string(),
  name: z.string(),
  model: z.string(),
  successfulPrints: z.number().int().nonnegative(),
  failedPrints: z.number().int().nonnegative(),
  cancelledPrints: z.number().int().nonnegative()
})
export type WorkspacePrinterOutcome = z.infer<typeof workspacePrinterOutcomeSchema>

export const workspacePrinterOutcomesResponseSchema = z.object({
  printers: z.array(workspacePrinterOutcomeSchema)
})
export type WorkspacePrinterOutcomesResponse = z.infer<typeof workspacePrinterOutcomesResponseSchema>

/** Terminal print outcomes for one recorded material type. Multi-material jobs appear in each type. */
export const workspaceMaterialOutcomeSchema = z.object({
  materialType: z.string(),
  successfulPrints: z.number().int().nonnegative(),
  failedPrints: z.number().int().nonnegative(),
  cancelledPrints: z.number().int().nonnegative()
})
export type WorkspaceMaterialOutcome = z.infer<typeof workspaceMaterialOutcomeSchema>

export const workspaceMaterialOutcomesResponseSchema = z.object({
  materials: z.array(workspaceMaterialOutcomeSchema)
})
export type WorkspaceMaterialOutcomesResponse = z.infer<typeof workspaceMaterialOutcomesResponseSchema>
