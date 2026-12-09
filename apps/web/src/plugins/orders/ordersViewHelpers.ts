/**
 * Pure, module-level helpers, constants, and shared types extracted from
 * `OrdersView.tsx`.
 *
 * Owns the orders-plugin data transforms that carry no React state: the order
 * date comparator and sort options, the template/order search matchers, the
 * template copy/variant/file counters, the order print grouping + recency
 * comparator, the order-create variant/print selection builders, and the
 * project-filament draft normalization and color-option derivations shared by
 * `OrdersView`, the order/template cards, and the order/template dialogs. It
 * also holds the cross-file types those surfaces pass around
 * (`PrintTargetState`, the print launchers, `OrderPrintGroup`,
 * `SelectedTemplatePrint*`, etc.).
 *
 * Invariant: nothing here may touch React (no hooks, JSX, or component
 * state/props). These are deterministic helpers and constant tables so the
 * view and its sub-components can import them without pulling in render
 * concerns; keep new pure helpers here rather than re-growing the view.
 *
 * Note: `stopEventPropagation` is a trivial per-plugin copy. Date formatting is
 * NOT duplicated here, order views use the shared `formatDateTime` from
 * `lib/time` so dates render consistently with the rest of the app.
 */
import type {
  LibraryFile,
  Order,
  OrderCreateInput,
  OrderTemplate,
  PrinterStatus,
  ThreeMfProjectFilament,
  ThreeMfIndex
} from '@printstream/shared'
import { type DirectorySortDirection } from '../../components/DirectoryControls'
import {
  commonFilamentColorName,
  resolveFilamentColorSwatches,
  resolveProjectFilamentColorName,
  filamentColorDisplayName
} from '../../lib/filamentColor'
import { bambuMaterialFromPresetName, bambuMaterialFromType } from '../../data/bambuColors'
import { brandFromPresetName } from '../../data/bambuFilamentPresets'
import { tr } from '../../localization/i18n'

export interface PrintTargetState {
  orderId: string
  printId: string
  file: LibraryFile
  plate: number
  projectFilamentOverrides: Order['prints'][number]['projectFilamentOverrides']
}

export type OrderPrintLauncher = (
  file: LibraryFile,
  printId: string,
  plate: number,
  projectFilamentOverrides: Order['prints'][number]['projectFilamentOverrides']
) => void

export type OrderListPrintLauncher = (
  orderId: string,
  file: LibraryFile,
  printId: string,
  plate: number,
  projectFilamentOverrides: Order['prints'][number]['projectFilamentOverrides']
) => void

export const LIST_PAGE_SIZE_OPTIONS = [5, 10, 25] as const
/** The fields an order list can sort by. */
export const ORDER_SORT_FIELDS = ['updated', 'created'] as const

/** The order lists' sort options, labeled in the current language. */
export function orderSortOptions() {
  return [
    { value: 'updated', label: tr('orders.sort.updated') },
    { value: 'created', label: tr('orders.sort.created') }
  ] as const
}

export type OrderSortValue = (typeof ORDER_SORT_FIELDS)[number]

/** A started slicing run for an unsliced-3MF order item, awaiting its print. */
export interface SliceThenPrintState {
  orderId: string
  printId: string
  sourceFile: LibraryFile
  jobId: string
}

export function compareOrderDates(left: Order, right: Order, sortValue: OrderSortValue, sortDirection: DirectorySortDirection): number {
  const leftDate = sortValue === 'created' ? left.createdAt : left.updatedAt
  const rightDate = sortValue === 'created' ? right.createdAt : right.updatedAt
  return sortDirection === 'desc'
    ? rightDate.localeCompare(leftDate)
    : leftDate.localeCompare(rightDate)
}

export function matchesTemplateSearch(template: OrderTemplate, search: string): boolean {
  const normalizedSearch = search.trim().toLowerCase()
  if (!normalizedSearch) return true

  const haystack = [
    template.name,
    template.code,
    template.description,
    template.notesTemplate,
    ...template.variants.map((variant) => variant.name),
    ...template.items.map((item) => [item.libraryFileName, item.notes].join(' '))
  ].filter(Boolean).join(' ').toLowerCase()

  return haystack.includes(normalizedSearch)
}

export function matchesOrderSearch(order: Order, search: string): boolean {
  const normalizedSearch = search.trim().toLowerCase()
  if (!normalizedSearch) return true

  const haystack = [
    order.name,
    order.templateName,
    order.templateCode,
    order.templateDescription,
    order.notes,
    ...order.selectedVariants.map((variant) => variant.templateVariantName),
    ...order.prints.map((print) => [print.libraryFileName, print.notes, print.startedPrinterName].join(' '))
  ].filter(Boolean).join(' ').toLowerCase()

  return haystack.includes(normalizedSearch)
}

export function countTemplateCopies(template: OrderTemplate): number {
  return template.items.reduce((sum, item) => sum + item.quantity, 0)
}

export function countTemplateVariantCopies(variant: OrderTemplate['variants'][number]): number {
  return variant.items.reduce((sum, item) => sum + item.quantity, 0)
}

export function countTemplateFiles(template: OrderTemplate): number {
  return new Set(template.items.map((item) => item.libraryFileName)).size
}

/**
 * The selected variants an order shows. An order of one copy of its template's default variant
 * says nothing about variants, since there was no choice to show; that is recognized by the
 * snapshot flag, never by the variant's name, which can be in any language.
 */
export function getVisibleOrderSelectedVariants(order: Order): Order['selectedVariants'] {
  if (order.selectedVariants.length === 0) return []

  if (
    order.selectedVariants.length === 1
    && order.selectedVariants[0]?.quantity === 1
    && order.selectedVariants[0].templateVariantIsDefault
  ) {
    return []
  }

  return order.selectedVariants
}

export function stopEventPropagation(event: { stopPropagation(): void }): void {
  event.stopPropagation()
}

export interface OrderPrintGroup {
  key: string
  groupPosition: number
  libraryFileId: string | null
  libraryFileName: string
  plate: number
  notes: string | null
  projectFilamentOverrides: Order['prints'][number]['projectFilamentOverrides']
  total: number
  completed: number
  awaitingConfirmation: number
  active: number
  pending: number
  fileAvailable: boolean
  startablePrint: Order['prints'][number] | null
  confirmablePrint: Order['prints'][number] | null
  manuallyCompletablePrint: Order['prints'][number] | null
  reopenablePrint: Order['prints'][number] | null
  /** Where the group's copies are printing, or where the last one finished; see `summarizeOrderPrintPrinterActivity`. */
  printerActivity: OrderPrintPrinterActivity[]
  /**
   * The printer of each copy the server says is printing right now, once each. Queued copies are
   * left out: a queued copy's printer may be busy with another job, whose progress is not theirs.
   */
  printingPrinterIds: string[]
}

/**
 * A printer a print group's row points at: one running a copy now, or the one the
 * latest copy finished on, so the user knows which printer to go to.
 */
export interface OrderPrintPrinterActivity {
  printerId: string
  printerName: string
  /** `active` while a copy is queued on or printing on it; `finished` once the latest copy is done there. */
  kind: 'active' | 'finished'
  /** When the finished copy ended (ISO), or null for an active one. */
  finishedAt: string | null
}

/**
 * Picks the printers a print group's row names. Every printer running one of its
 * copies, once each, in copy order; when none is running, the printer the most
 * recent successful copy finished on, so the part can be found and collected. A
 * failed or cancelled copy left nothing to collect, so it is never named. Empty when no copy has reached a printer, or the printer was not
 * recorded.
 */
export function summarizeOrderPrintPrinterActivity(prints: Order['prints']): OrderPrintPrinterActivity[] {
  // Copies on a printer right now, one entry per printer.
  const active: OrderPrintPrinterActivity[] = []
  for (const print of prints) {
    const running = print.activityState === 'queued' || print.activityState === 'printing'
    if (!running || !print.startedPrinterId) continue
    if (active.some((entry) => entry.printerId === print.startedPrinterId)) continue
    active.push({
      printerId: print.startedPrinterId,
      printerName: print.startedPrinterName ?? '',
      kind: 'active',
      finishedAt: null
    })
  }
  if (active.length > 0) return active

  // Otherwise the latest finished copy's printer.
  const finished = prints
    .filter((print) => print.lastPrintResult === 'success' && print.lastPrintFinishedAt && print.startedPrinterId)
    .sort(compareOrderPrintRecency)[0]
  if (!finished?.startedPrinterId) return []
  return [{
    printerId: finished.startedPrinterId,
    printerName: finished.startedPrinterName ?? '',
    kind: 'finished',
    finishedAt: finished.lastPrintFinishedAt
  }]
}

export function groupOrderPrints(prints: Order['prints']): OrderPrintGroup[] {
  const groups = new Map<string, Order['prints']>()

  for (const print of prints) {
    const key = [
      print.groupPosition,
      print.templatePrintId ?? '',
      print.libraryFileId ?? '',
      print.libraryFileName,
      print.plate,
      print.notes ?? ''
    ].join('\u0000')
    const existing = groups.get(key)
    if (existing) {
      existing.push(print)
      continue
    }
    groups.set(key, [print])
  }

  return Array.from(groups.entries(), ([key, groupedPrints]) => {
    const sorted = [...groupedPrints].sort((left, right) => left.sequenceNumber - right.sequenceNumber)
    const startablePrint = sorted.find((print) => (
      print.activityState === 'pending'
      || print.activityState === 'failed'
      || print.activityState === 'cancelled'
    )) ?? null
    const confirmablePrint = sorted.find((print) => print.activityState === 'awaiting-confirmation') ?? null
    const reopenablePrint = [...sorted].reverse().find((print) => print.status === 'completed') ?? null

    return {
      key,
      groupPosition: sorted[0]?.groupPosition ?? 0,
      libraryFileId: sorted[0]?.libraryFileId ?? null,
      libraryFileName: sorted[0]?.libraryFileName ?? '',
      plate: sorted[0]?.plate ?? 1,
      notes: sorted[0]?.notes ?? null,
      projectFilamentOverrides: sorted[0]?.projectFilamentOverrides ?? null,
      total: sorted.length,
      completed: sorted.filter((print) => print.status === 'completed').length,
      awaitingConfirmation: sorted.filter((print) => print.activityState === 'awaiting-confirmation').length,
      active: sorted.filter((print) => print.activityState === 'queued' || print.activityState === 'printing').length,
      pending: sorted.filter((print) => (
        print.activityState === 'pending'
        || print.activityState === 'failed'
        || print.activityState === 'cancelled'
      )).length,
      fileAvailable: sorted.some((print) => print.fileAvailable),
      startablePrint,
      confirmablePrint,
      manuallyCompletablePrint: startablePrint,
      reopenablePrint,
      printerActivity: summarizeOrderPrintPrinterActivity(sorted),
      printingPrinterIds: listOrderPrintPrintingPrinterIds(sorted)
    }
  }).sort((left, right) => left.groupPosition - right.groupPosition)
}

/** A state worth calling out beside a print group's progress bar. */
export type OrderPrintGroupNotice = 'missing-file' | 'awaiting-confirmation' | 'active'

/** The printer of each copy that is printing now, once each, in copy order; see `OrderPrintGroup.printingPrinterIds`. */
function listOrderPrintPrintingPrinterIds(prints: Order['prints']): string[] {
  const ids: string[] = []
  for (const print of prints) {
    if (print.activityState !== 'printing' || !print.startedPrinterId) continue
    if (!ids.includes(print.startedPrinterId)) ids.push(print.startedPrinterId)
  }
  return ids
}

/**
 * Whether the copies printing now are moving: `running` while any printer is
 * actively working on one (heating and preparing included), `paused` when every
 * one that reports is paused, `null` when none is reporting an active job
 * (offline, or the status has not arrived yet).
 */
export type OrderPrintGroupMotion = 'running' | 'paused' | null

/** What a print group's progress row shows: how full the bar is and what to call out beside it. */
export interface OrderPrintGroupProgress {
  /**
   * How full the bar is, 0-100: copies that are done or finished awaiting
   * confirmation, plus the live share of the ones printing now.
   */
  percent: number
  /** The solid part of the bar, 0-100: copies done or finished awaiting confirmation. The rest up to `percent` is in flight. */
  settledPercent: number
  /** Whether the in-flight part of the bar animates; see `OrderPrintGroupMotion`. */
  motion: OrderPrintGroupMotion
  /** True once every copy is confirmed done, so the bar can read as finished. */
  complete: boolean
  /** Notices to show, most urgent first; empty when nothing needs calling out. */
  notices: OrderPrintGroupNotice[]
}

/** The live printer fields the bar reads; telemetry-free so the row need not re-render on temperatures. */
export type OrderPrintGroupPrinterStatus = Pick<PrinterStatus, 'online' | 'stage' | 'progressPercent'>

/** Printer stages that mean a job is running and moving, as opposed to paused. */
const MOVING_JOB_STAGES = new Set<PrinterStatus['stage']>(['printing', 'preparing', 'heating'])

/**
 * Summarizes a print group for its checklist row.
 *
 * A printing copy adds its live share (the printer's reported percent of ONE
 * copy); once the printer reports it finished, and then while it awaits
 * confirmation, it counts whole, so the bar does not dip at the hand-off. It turns
 * green (`complete`) only once every copy is confirmed, which is what the done
 * count beside it says. A printer that is offline, or not reporting a job, adds
 * nothing rather than a guess, so its share drops out while it is unreachable.
 *
 * The notices are ordered by urgency so a row too narrow to show them all keeps
 * the one that blocks work (a missing file) and drops the purely informational
 * one (active) first.
 *
 * @param statuses Live printer statuses by printer id; omitted or missing
 *   entries count as not reporting.
 */
export function summarizeOrderPrintGroupProgress(
  group: Pick<OrderPrintGroup, 'total' | 'completed' | 'awaitingConfirmation' | 'active' | 'fileAvailable' | 'printingPrinterIds'>,
  statuses: Record<string, OrderPrintGroupPrinterStatus | undefined> = {}
): OrderPrintGroupProgress {
  const notices: OrderPrintGroupNotice[] = []
  if (!group.fileAvailable) notices.push('missing-file')
  if (group.awaitingConfirmation > 0) notices.push('awaiting-confirmation')
  if (group.active > 0) notices.push('active')

  const complete = group.total > 0 && group.completed >= group.total
  if (group.total <= 0) {
    return { percent: 0, settledPercent: 0, motion: null, complete, notices }
  }

  // Live share of the copies printing now, and whether any of them is moving.
  let printerFinishedCopies = 0
  let liveCopies = 0
  let anyMoving = false
  let anyPaused = false
  for (const printerId of group.printingPrinterIds) {
    const status = statuses[printerId]
    if (!status?.online || !status.stage) continue
    if (status.stage === 'finished') {
      // The printer is done but the server has not yet moved the copy to awaiting
      // confirmation; count it whole and settled (solid) so the bar does not dip meanwhile.
      printerFinishedCopies += 1
      continue
    }
    if (MOVING_JOB_STAGES.has(status.stage)) {
      anyMoving = true
    } else if (status.stage === 'paused') {
      anyPaused = true
    } else {
      continue
    }
    if (status.progressPercent != null && Number.isFinite(status.progressPercent)) {
      liveCopies += Math.max(0, Math.min(100, status.progressPercent)) / 100
    }
  }

  let motion: OrderPrintGroupMotion = null
  if (anyMoving) {
    motion = 'running'
  } else if (anyPaused) {
    motion = 'paused'
  }

  const settledCopies = Math.min(group.total, group.completed + group.awaitingConfirmation + printerFinishedCopies)
  const settledPercent = (settledCopies / group.total) * 100
  const percent = Math.min(100, ((settledCopies + liveCopies) / group.total) * 100)

  return { percent, settledPercent, motion, complete, notices }
}

/** The one action a checklist row offers as its main button; every other action lives in the row's menu. */
export type OrderPrintPrimaryAction = 'start' | 'confirm' | null

/**
 * Picks a print group's next step for its main button: start the next copy while
 * the order is active and a copy is left, otherwise confirm a finished copy that
 * is waiting for a quality check. Null when neither applies (a finished part), so
 * the row leaves the slot empty rather than promoting a secondary action into it.
 *
 * @param canLaunch Whether starting is possible right now (the file exists and
 *   the user may start prints). When it is not and a copy awaits confirmation,
 *   confirm takes the button instead of a disabled start; with nothing to
 *   confirm, the disabled start stays to show the part still needs printing.
 */
export function pickOrderPrintPrimaryAction(
  group: Pick<OrderPrintGroup, 'startablePrint' | 'confirmablePrint'>,
  orderIsActive: boolean,
  canLaunch: boolean
): OrderPrintPrimaryAction {
  const startable = Boolean(group.startablePrint) && orderIsActive
  if (startable && (canLaunch || !group.confirmablePrint)) return 'start'
  if (group.confirmablePrint) return 'confirm'
  return null
}

export function compareOrderPrintRecency(left: Order['prints'][number], right: Order['prints'][number]): number {
  const leftTime = Date.parse(left.lastPrintFinishedAt ?? left.startedAt ?? '')
  const rightTime = Date.parse(right.lastPrintFinishedAt ?? right.startedAt ?? '')
  return (Number.isFinite(rightTime) ? rightTime : -Infinity) - (Number.isFinite(leftTime) ? leftTime : -Infinity)
}

export function formatTemplateDraftPlateSummary(plate: ThreeMfIndex['plates'][number]): string {
  const uniqueObjects = Array.from(new Set(plate.objects.map((object) => object.name.trim()).filter(Boolean)))
  if (uniqueObjects.length > 0) {
    return uniqueObjects.join(', ')
  }
  if (plate.filaments.length > 0) {
    return tr('orders.plate.filament-count', { count: plate.filaments.length })
  }
  return tr('orders.plate.no-indexed-objects')
}

export interface SelectedTemplatePrint {
  variantId: string
  variantName: string
  variantQuantity: number
  item: OrderTemplate['variants'][number]['items'][number]
}

export interface SelectedTemplatePrintWithFilaments extends SelectedTemplatePrint {
  plateInfo: ThreeMfIndex['plates'][number] | undefined
  projectFilaments: ThreeMfProjectFilament[]
}

export function createInitialOrderVariantQuantities(template: OrderTemplate | null): Record<string, number> {
  if (!template || template.variants.length <= 1) return {}

  return Object.fromEntries(template.variants.map((variant) => [variant.id, 0]))
}

export function buildSelectedOrderVariantSelections(
  template: OrderTemplate | null,
  variantQuantities: Record<string, number>
): NonNullable<OrderCreateInput['variants']> {
  if (!template) return []

  return template.variants.flatMap((variant) => {
    const quantity = Math.max(0, Math.trunc(variantQuantities[variant.id] ?? 0))
    return quantity > 0
      ? [{ variantId: variant.id, quantity }]
      : []
  })
}

export function buildSelectedTemplatePrints(
  template: OrderTemplate | null,
  variantQuantities: Record<string, number>
): SelectedTemplatePrint[] {
  if (!template) return []

  return template.variants.flatMap((variant) => {
    const variantQuantity = template.variants.length <= 1
      ? 1
      : Math.max(0, Math.trunc(variantQuantities[variant.id] ?? 0))
    if (variantQuantity <= 0) return []

    return variant.items.map((item) => ({
      variantId: variant.id,
      variantName: variant.name,
      variantQuantity,
      item
    }))
  })
}

export function buildTemplatePrintVariantCopyKey(templatePrintId: string, variantCopyIndex: number): string {
  return `${templatePrintId}:${variantCopyIndex}`
}

export function buildTemplatePrintProjectFilaments(
  item: OrderTemplate['variants'][number]['items'][number],
  fileIndex: ThreeMfIndex | undefined
): ThreeMfProjectFilament[] {
  if (!fileIndex) return []
  const plate = fileIndex.plates.find((entry) => entry.index === item.plate)

  if (fileIndex.projectFilaments.length > 0) {
    const plateFilamentIds = new Set((plate?.filaments ?? []).map((filament) => filament.id))
    const relevantProjectFilaments = plateFilamentIds.size > 0
      ? fileIndex.projectFilaments.filter((filament) => plateFilamentIds.has(filament.id))
      : fileIndex.projectFilaments

    return relevantProjectFilaments.map(normalizeProjectFilamentDraft)
  }

  return (plate?.filaments ?? []).map((filament) => normalizeProjectFilamentDraft({
    id: filament.id,
    filamentType: filament.filamentType,
    filamentName: filament.filamentName,
    color: filament.color,
    nozzleId: filament.nozzleId ?? null,
    chamberTemperature: filament.chamberTemperature ?? null
  }))
}

export function buildOrderPrintFilamentOverrides(
  selectedTemplatePrints: Array<SelectedTemplatePrint & { projectFilaments: ThreeMfProjectFilament[] }>,
  printFilamentOverrides: Record<string, ThreeMfProjectFilament[]>
): NonNullable<OrderCreateInput['printFilamentOverrides']> {
  return selectedTemplatePrints.flatMap((templatePrint) => (
    Array.from({ length: templatePrint.variantQuantity }, (_unused, variantCopyIndex) => {
      const projectFilaments = printFilamentOverrides[
        buildTemplatePrintVariantCopyKey(templatePrint.item.id, variantCopyIndex)
      ]
      return projectFilaments && projectFilaments.length > 0
        ? [{
          templatePrintId: templatePrint.item.id,
          variantCopyIndex,
          projectFilaments: projectFilaments.map(normalizeProjectFilamentDraft)
        }]
        : []
    })
  )).flat()
}

export function mergeProjectFilamentDrafts(
  sourceProjectFilaments: readonly ThreeMfProjectFilament[],
  existingProjectFilaments: readonly ThreeMfProjectFilament[] | undefined
): ThreeMfProjectFilament[] {
  const existingById = new Map((existingProjectFilaments ?? []).map((filament) => [filament.id, filament] as const))
  return sourceProjectFilaments.map((filament) => normalizeProjectFilamentDraft(existingById.get(filament.id) ?? filament))
}

export function updateProjectFilamentDraft(
  filaments: readonly ThreeMfProjectFilament[],
  filamentId: number,
  update: (filament: ThreeMfProjectFilament) => ThreeMfProjectFilament
): ThreeMfProjectFilament[] {
  return filaments.map((filament) => filament.id === filamentId
    ? normalizeProjectFilamentDraft(update(filament))
    : normalizeProjectFilamentDraft(filament))
}

export function normalizeProjectFilamentDraft(filament: ThreeMfProjectFilament): ThreeMfProjectFilament {
  return {
    id: filament.id,
    filamentType: filament.filamentType?.trim() || null,
    filamentName: filament.filamentName?.trim() || null,
    color: filament.color?.trim() || null,
    nozzleId: filament.nozzleId ?? null,
    chamberTemperature: filament.chamberTemperature ?? null
  }
}

export function resolveProjectFilamentColorOptions(filament: Pick<ThreeMfProjectFilament, 'filamentName' | 'filamentType'>) {
  const presetBrand = filament.filamentName?.trim()
    ? brandFromPresetName(filament.filamentName.trim())
    : null
  const material = bambuMaterialFromPresetName(filament.filamentName?.trim() ?? '')
    ?? (filament.filamentType ? bambuMaterialFromType(filament.filamentType) : null)
    ?? filament.filamentType

  return resolveFilamentColorSwatches(material, { presetBrand })
}

export function describeProjectFilamentColorOptions(filament: Pick<ThreeMfProjectFilament, 'filamentName' | 'filamentType'>): string {
  const presetBrand = filament.filamentName?.trim()
    ? brandFromPresetName(filament.filamentName.trim())
    : null
  const material = bambuMaterialFromPresetName(filament.filamentName?.trim() ?? '')
    ?? (filament.filamentType ? bambuMaterialFromType(filament.filamentType) : null)
    ?? filament.filamentType
    ?? tr('orders.filament.fallback')
  const { usesCommonFallback } = resolveProjectFilamentColorOptions(filament)

  return !usesCommonFallback && presetBrand === 'Bambu'
    ? tr('orders.filament.bambu-colors', { material })
    : tr('orders.filament.color-suggestions', { material })
}

export function formatProjectFilamentLabel(filament: ThreeMfProjectFilament): string {
  const name = filament.filamentName?.trim() || filament.filamentType?.trim() || tr('orders.filament.numbered', { id: filament.id })
  const color = formatProjectFilamentColorLabel(filament)
  return [name, color].filter(Boolean).join(' · ')
}

/** The colour to show for a project filament: its name in the shown language, else its hex. */
export function formatProjectFilamentColorLabel(filament: Pick<ThreeMfProjectFilament, 'color' | 'filamentName' | 'filamentType'>): string | null {
  return filamentColorDisplayName(resolveProjectFilamentColorName(filament) ?? commonFilamentColorName(filament.color))
    ?? filament.color?.toUpperCase()
    ?? null
}

export function toColorPickerValue(color: string | null | undefined): string {
  return /^#[0-9a-fA-F]{6}$/.test(color ?? '')
    ? (color ?? '').toUpperCase()
    : '#808080'
}
