/**
 * Pure, module-level helpers extracted from `pages/LibraryView.tsx`.
 *
 * Owns the library-view data transforms and constant tables that carry no
 * React state: the saved view-mode / sort encode-decode, library resource
 * path + sliced-output naming, the distinct-filter-value collector, and the
 * print-dialog tray/compatibility derivations (tray grouping, AMS/external
 * spool labels, status-chip presentation, and the issue formatters) shared by
 * `LibraryView`, the slice dialog stack, and `components/library/PrintModal`.
 *
 * Invariant: nothing here may touch React (no hooks, JSX, or component
 * state/props). These are deterministic helpers and constant tables so the
 * view and its sub-components can import them without pulling in render
 * concerns; keep new pure helpers here rather than re-growing the view.
 *
 * Note: a few names here (`parseLibraryViewMode`, `parseLibrarySort`,
 * `collectDistinctLibraryFilterValues`, ...) mirror
 * copies in `printersViewHelpers.ts` / `printerViewConstants.ts`. These are
 * deliberate per-view copies, not a shared contract; do not dedupe them.
 */
import { z } from 'zod'
import type {
  ExternalSpool,
  FilamentCompatibilityIssue,
  LibraryFile,
  LibraryFileVersion,
  NozzleDiameterCompatibilityIssue,
  PrinterNozzleFlow,
  Printer,
  PrinterStatus,
  SceneEdit,
  SceneEditPlateFilamentChanges,
  SceneEditPlatePauses,
  SlicingCapabilities,
  SlicingPresetSummary,
  ThreeMfProjectFilament
} from '@printstream/shared'
import { amsBackupGroupKey, createSlicingJobSchema, plainFilamentType } from '@printstream/shared'
import {
  externalSpoolLabelText,
  printerExternalSpoolLabelText,
  isExternalTrayIndex,
  nozzleDiameterIssueLabel,
  nozzleIssueSpecLabel,
  nozzleMismatchCause,
  rackSizesLabel,
  amsTrayIndex,
  effectiveAmsNozzleId,
  expandMixedFilamentIds,
  fallbackPlateNumber,
  getPrinterControlCapabilities,
  isAmsHtUnitId,
  isDualReachableAmsUnit,
  mappingNeedsExternalSpoolChangeAssist,
  supportsPrinterDoorSensor
} from '@printstream/shared'
import { hasLoadedFilament } from './filamentColor'
import { readTabSessionId } from './tabSession'
import { LIBRARY_GROUP_VALUES, type LibraryGroupBy } from './libraryDirectory'
import { amsSlotBadge, amsUnitName, type PrinterTrayGroup as PrinterTrayGroupBase } from './printerTrayMapping'
import { type LibrarySort, type LibraryViewMode } from '../components/LibraryBrowser'
import { joinClauses, tr, trText } from '../localization/i18n'
import { localizedNozzleLabel } from './nozzleLabel'
import { spoolChoiceWarnings } from './spoolChoiceWarnings'
import { plateTypeDisplayLabel } from './slicingPresetMatching'

export const LIBRARY_PAGE_SIZE_OPTIONS = [25, 50, 100] as const
/** The library's sort options, in display order, labeled in the current language. */
export function librarySortOptions() {
  return [
    { value: 'name', label: tr('library.sort.name') },
    { value: 'date', label: tr('library.sort.date') },
    { value: 'size', label: tr('library.sort.size') },
    { value: 'mostPrinted', label: tr('library.sort.most-printed') },
    { value: 'lastPrinted', label: tr('library.sort.last-printed') }
  ] as const
}
export function parseLibraryGroup(raw: string): LibraryGroupBy | null {
  return (LIBRARY_GROUP_VALUES as readonly string[]).includes(raw) ? (raw as LibraryGroupBy) : null
}
export const VIRTUAL_TRAY_MAIN_ID = 255
export const VIRTUAL_TRAY_DEPUTY_ID = 254
export const AVAILABLE_PRINT_STAGES = new Set<PrinterStatus['stage']>(['idle', 'finished', 'failed', 'unknown'])
/** The public demo's notice above the library, in the current language. */
export function publicDemoLibraryUploadNotice(): string {
  return tr('library.demo.upload-notice')
}
export const EMPTY_SLICER_TARGETS: SlicingCapabilities['targets'] = []
export const EMPTY_SLICING_PRESETS: SlicingPresetSummary[] = []

export interface PlateTypeMismatchIssue {
  requiredPlateType: string
  selectedPlateType: string | null
}

export interface PrinterTrayOption {
  mappingValue: number
  key: string
  kind: 'ams' | 'external'
  label: string
  badgeLabel: string
  groupLabel: string | null
  color: string | null
  colors: string[]
  filamentType: string | null
  trayName: string | null
  trayInfoIdx: string | null
  remainPercent: number | null
  /** Spool identity (RFID/Bambu tag). Null for third-party spools that cannot report remaining. */
  trayUuid: string | null
  nozzleId: number | null
  /** Slot reports a physical spool even though its identity is unreadable. */
  occupied?: boolean | null
  /** AMS coordinates, for opening the slot editor on this tray (AMS trays only). */
  amsUnitId?: number
  amsSlotId?: number
  /**
   * The printer is reading this slot's spool right now (a rescan in progress), from live status.
   * AMS trays only: an external spool has no tag reader of its own, so it never reports one.
   */
  isReading?: boolean
}

export type PrinterTrayGroup = PrinterTrayGroupBase<PrinterTrayOption>

export function buildLibraryResourceBasePath(fileId: string, versionId: string | null = null): string {
  return versionId ? `/api/library/versions/${versionId}` : `/api/library/${fileId}`
}

export function toHistoryPrintFile(version: LibraryFileVersion): LibraryFile {
  return {
    id: version.libraryFileId,
    name: version.name,
    sizeBytes: version.sizeBytes,
    uploadedAt: version.uploadedAt,
    kind: version.kind,
    thumbnailPath: version.thumbnailPath,
    folderId: version.folderId,
    compatiblePrinterModels: version.compatiblePrinterModels,
    plateTypeChips: version.plateTypeChips,
    nozzleSizeChips: version.nozzleSizeChips,
    projectFilamentChips: version.projectFilamentChips,
    favorite: false,
    printCount: 0,
    lastPrintedAt: null
  }
}

export function buildSlicedOutputFileName(
  fileName: string,
  options?: { plateName?: string | null; plateNumber?: number | null; plateCount?: number | null }
): string {
  const baseName = humanizeProjectName(fileName.replace(/\.3mf$/i, ''))
  const plateLabel = buildSlicedPlateLabel(options?.plateName, options?.plateNumber, options?.plateCount)
  const suffix = plateLabel ? ` - ${plateLabel}` : ''
  return `${baseName}${suffix}.gcode.3mf`
}

/** Convert underscore separators in a project file name into spaces ("Best_Shot_Golf" -> "Best Shot Golf"). */
export function humanizeProjectName(value: string): string {
  const humanized = value.replace(/_/g, ' ').replace(/\s+/g, ' ').trim()
  return humanized || value.trim()
}

/**
 * Build a human-readable plate label ("Plate 4") for a sliced output file, preserving spaces.
 *
 * `plateCount` suppresses the NUMBERED fallback on a single-plate project: "Plate 1" is noise
 * there, since it distinguishes nothing. An explicitly NAMED plate still shows even when it is the
 * only one: the user named it on purpose, so it carries information a number does not. A stored
 * generic name (`plate_4`) is not a name the user gave, so it gets the numbered label too, in the
 * shown language, with the number the name carries.
 */
export function buildSlicedPlateLabel(
  plateName: string | null | undefined,
  plateNumber: number | null | undefined,
  plateCount?: number | null
): string | null {
  const normalized = plateName?.trim().replace(/\s+/g, ' ')
  const genericPlate = normalized ? fallbackPlateNumber(normalized) : null
  if (normalized && genericPlate == null) return normalized
  if (plateCount === 1) return null

  // A generic name keeps its own number, as the printer job name shows it (`formatPrinterJobDisplayName`).
  const number = genericPlate ?? (plateNumber != null && plateNumber > 0 ? plateNumber : null)
  if (number != null) return tr('library.plate.number', { number })
  return null
}

export function printerHasChamber(model: Printer['model']): boolean {
  const controls = getPrinterControlCapabilities(model)
  return controls.chamberFan || controls.chamberTemperature || supportsPrinterDoorSensor(model)
}

export function parseLibraryViewMode(raw: string): LibraryViewMode | null {
  return raw === 'list' || raw === 'icon' ? raw : null
}

export function parseLibrarySort(raw: string): LibrarySort | null {
  try {
    const parsed = JSON.parse(raw) as Partial<LibrarySort>
    const key = parsed.key
    const dir = parsed.dir
    const validKey = key === 'name' || key === 'date' || key === 'size' || key === 'mostPrinted' || key === 'lastPrinted'
    const validDir = dir === 'asc' || dir === 'desc'
    return validKey && validDir ? { key, dir } : null
  } catch {
    return null
  }
}

export function collectDistinctLibraryFilterValues(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))].sort((left, right) => left.localeCompare(right))
}

export function stopEventPropagation(event: { stopPropagation(): void }): void {
  event.stopPropagation()
}

/** The printer-status chip's lower-case stage names. `finished` reads as idle once available. */
const PRINT_CHIP_STAGE_LABELS: Record<PrinterStatus['stage'], () => string> = {
  idle: () => tr('library.print.chip-idle'),
  preparing: () => tr('library.print.chip-preparing'),
  heating: () => tr('library.print.chip-heating'),
  printing: () => tr('library.print.chip-printing'),
  paused: () => tr('library.print.chip-paused'),
  finished: () => tr('library.print.chip-idle'),
  failed: () => tr('library.print.chip-failed'),
  unknown: () => tr('library.print.chip-unknown')
}

/**
 * Short label shown in the printer-status chip on the print dialog's
 * printer rows. Mirrors the wording used in the previous inline text:
 * "offline" when the printer isn't reachable, the stage name otherwise,
 * with "busy" appended when the printer is online but unavailable for a
 * new dispatch (e.g. mid-print).
 */
export function printerStatusChipLabel(
  status: PrinterStatus | undefined,
  available: boolean
): string {
  if (!status?.online) return tr('library.print.chip-offline')
  const stage = PRINT_CHIP_STAGE_LABELS[status.stage]()
  return available ? stage : tr('library.print.chip-busy', { stage })
}
/**
 * Joy palette for the printer-status chip. Picks the most attention-worthy
 * tone for the printer's current state so the row reads at a glance.
 */
export function printerStatusChipColor(
  status: PrinterStatus | undefined,
  available: boolean
): 'neutral' | 'primary' | 'success' | 'warning' | 'danger' {
  if (!status?.online) return 'neutral'
  if (!available) return 'warning'
  switch (status.stage) {
    case 'paused':
      return 'warning'
    case 'failed':
      return 'danger'
    case 'printing':
      return 'success'
    case 'preparing':
    case 'heating':
      return 'primary'
    case 'idle':
    case 'finished':
    case 'unknown':
    default:
      return 'neutral'
  }
}

export function formatPlateTypeIssue(issue: PlateTypeMismatchIssue): string {
  if (!issue.selectedPlateType) {
    return tr('library.print.plate-issue-unset', { required: plateTypeDisplayLabel(issue.requiredPlateType) })
  }
  return tr('library.print.plate-issue', { required: plateTypeDisplayLabel(issue.requiredPlateType), selected: plateTypeDisplayLabel(issue.selectedPlateType) })
}

export function formatNozzleDiameterIssue(issue: NozzleDiameterCompatibilityIssue, nozzleCount?: number | null): string {
  const label = nozzleDiameterIssueLabel(issue, nozzleCount)
  const nozzleLabel = label ? trText(label) : tr('library.print.required-nozzle')
  // A flow mismatch names size and flow on both sides; a size mismatch names the sizes alone.
  const specLabel = (diameter: string, flow: typeof issue.requiredFlow) => {
    const label = nozzleIssueSpecLabel(diameter, flow)
    return typeof label === 'string' ? label : trText(label)
  }
  const required = specLabel(issue.requiredDiameter, issue.requiredFlow)
  if (!issue.selectedDiameter) {
    return tr('library.print.nozzle-issue-unknown', { nozzle: nozzleLabel, required })
  }
  const cause = nozzleMismatchCause(issue)
  if (cause === 'rackHotendSize') {
    return tr('error.print.rack-size-issue', { nozzle: nozzleLabel, required, sizes: rackSizesLabel(issue) })
  }
  const selected = specLabel(issue.selectedDiameter, issue.selectedFlow)
  // A hotend is fitted, not set: there is no saved size to correct for it.
  return cause === 'printerNozzleSize'
    ? tr('library.print.nozzle-issue', { nozzle: nozzleLabel, required, selected })
    : tr('library.print.nozzle-issue-fitted', { nozzle: nozzleLabel, required, selected })
}

export function filamentsForMapping(
  filaments: ThreeMfProjectFilament[],
  usedIds: Set<number>
): ThreeMfProjectFilament[] {
  return filaments.filter((filament) => usedIds.size === 0 || usedIds.has(filament.id))
}

/**
 * The filaments to offer for AMS mapping on the print dialog.
 *
 * For a SLICED plate, `slice_info.config` lists exactly the filaments the plate
 * consumes, so we narrow the project palette to those (`usedIds`), a multi-plate
 * project then shows only the selected plate's filaments.
 *
 * For an UNSLICED plate, `usedIds` is only a geometry estimate built from each
 * object's `extruder` metadata, which captures the object's *base* extruder but
 * NOT colour-PAINTED filaments (paint lives in the mesh, not the extruder field).
 * Filtering by that estimate would hide a painted secondary colour (e.g. black on
 * a white base) and make it un-mappable, so we fall back to the full project
 * palette: matching what the editor and Bambu Studio show.
 */
export function visibleMappingFilaments(
  filaments: ThreeMfProjectFilament[],
  usedIds: Set<number>,
  plateIsSliced: boolean
): ThreeMfProjectFilament[] {
  const physicalFilaments = filaments.filter((filament) => !filament.mixedFilament)

  if (!plateIsSliced) {
    return physicalFilaments
  }

  const physicalUsedIds = expandMixedFilamentIds(filaments, usedIds)
  return filamentsForMapping(physicalFilaments, physicalUsedIds)
}

export function trayHasLoadedFilament(tray: Pick<PrinterTrayOption, 'filamentType' | 'color' | 'colors' | 'trayInfoIdx' | 'trayName'>): boolean {
  return hasLoadedFilament(tray.filamentType, tray.color, tray.colors, {
    trayInfoIdx: tray.trayInfoIdx,
    trayName: tray.trayName
  })
}

/**
 * A spool is physically present but the printer couldn't identify it (no type,
 * colour, or tray identity). The printers view marks these with a warning "?";
 * mapping pickers must NOT call them "Empty".
 */
export function trayHasUnknownSpool(tray: Pick<PrinterTrayOption, 'filamentType' | 'color' | 'colors' | 'trayInfoIdx' | 'trayName' | 'occupied'>): boolean {
  return !trayHasLoadedFilament(tray) && tray.occupied === true
}

/**
 * Every slot a print can feed from, by unit. The external spools come last, as in BambuStudio's slot
 * picker: an H3C has nine of them, mostly empty, which would push its AMS slots out of sight.
 */
export function buildPrinterTrayGroups(status: PrinterStatus | undefined): PrinterTrayGroup[] {
  if (!status) return []
  const groups: PrinterTrayGroup[] = []
  const external: PrinterTrayGroup[] = []
  const nozzleCount = status.nozzles.length > 0 ? status.nozzles.length : null
  if (status.externalSpools.length > 0) {
    external.push({
      key: 'external',
      label: tr('spools.location.external'),
      trays: status.externalSpools.map((spool) => ({
        mappingValue: spool.amsId,
        key: `external-${spool.amsId}`,
        kind: 'external',
        label: trText(printerExternalSpoolLabelText(status, spool.amsId)),
        badgeLabel: trText(printerExternalSpoolLabelText(status, spool.amsId)),
        groupLabel: tr('spools.location.external'),
        color: spool.color,
        colors: spool.colors,
        filamentType: spool.filamentType,
        trayName: spool.trayName,
        trayInfoIdx: spool.trayInfoIdx,
        remainPercent: spool.remainPercent,
        trayUuid: spool.trayUuid,
        backupGroup: amsBackupGroupKey(status, { amsId: spool.amsId, slotId: 0 }),
        nozzleId: spool.nozzleId
      }))
    })
  }
  for (const unit of status.ams) {
    // "AMS A", or "HT-A" for an AMS HT, whose single slot is named by the unit alone.
    const groupLabel = amsUnitName(unit.unitId)
    const singleSlotUnit = isAmsHtUnitId(unit.unitId)
    // A unit behind a Filament Track Switch feeds EITHER nozzle, so it must not
    // carry a nozzle binding into the pickers: `filterTrayGroupsForFilament`
    // would otherwise hide it from the nozzle it can also reach.
    const unitNozzleId = effectiveAmsNozzleId(unit)
    groups.push({
      key: `ams-${unit.unitId}`,
      label: [
        groupLabel,
        isDualReachableAmsUnit(unit)
          ? tr('library.print.track-switch-input', { input: String(unit.switchInput) })
          // With one nozzle its name is only "Nozzle", which tells no unit from another.
          : nozzleCount === 1 ? null : localizedNozzleLabel(unitNozzleId, 'long', nozzleCount)
      ].filter(Boolean).join(' · '),
      trays: unit.slots.map((slot) => ({
        mappingValue: amsTrayIndex(unit.type, unit.unitId, slot.slot),
        key: `ams-${unit.unitId}-${slot.slot}`,
        kind: 'ams',
        label: singleSlotUnit ? groupLabel : tr('library.print.slot-numbered', { number: slot.slot + 1 }),
        badgeLabel: amsSlotBadge(unit.unitId, slot.slot),
        groupLabel,
        color: slot.color,
        colors: slot.colors,
        filamentType: slot.filamentType,
        trayName: slot.trayName,
        trayInfoIdx: slot.trayInfoIdx,
        remainPercent: slot.remainPercent,
        trayUuid: slot.trayUuid,
        backupGroup: amsBackupGroupKey(status, { amsId: unit.unitId, slotId: slot.slot }),
        nozzleId: unitNozzleId,
        occupied: slot.occupied ?? null,
        amsUnitId: unit.unitId,
        amsSlotId: slot.slot,
        isReading: slot.isReading
      }))
    })
  }
  return [...groups, ...external]
}

/**
 * How a print dialog names the tray a filament is mapped to in a compatibility problem: the
 * external spool's own label, or the AMS group and slot together ("AMS A Slot 2"), joined the way
 * the shown language writes them.
 */
export function mappedTrayLabel(tray: PrinterTrayOption): string {
  // An external spool, and an AMS HT's single slot, are already named in full ("Ext-R", "HT-A").
  if (tray.kind === 'external' || tray.label === tray.groupLabel) return tray.label
  return tr('library.print.slot-label', { group: tray.groupLabel ?? 'AMS', slot: tray.label })
}

export function buildPrinterTrayMap(status: PrinterStatus | undefined): Map<number, PrinterTrayOption> {
  return new Map(
    buildPrinterTrayGroups(status).flatMap((group) => group.trays.map((tray) => [tray.mappingValue, tray] as const))
  )
}

export function printerHasSelectableTrays(status: PrinterStatus | undefined): boolean {
  if (!status) return false
  if (status.externalSpools.length > 0) return true
  return status.ams.some((unit) => unit.slots.length > 0)
}

export function isExternalSpoolMappingValue(value: number): boolean {
  return isExternalTrayIndex(value)
}

/** Whether any filament shown for the selected plate will print from an external spool. */
export function mappingUsesExternalSpool(
  mapping: readonly number[] | null | undefined,
  filaments: readonly Pick<ThreeMfProjectFilament, 'id'>[]
): boolean {
  return filaments.some((filament) => isExternalSpoolMappingValue(mapping?.[filament.id - 1] ?? -1))
}

/** Whether the selected plate maps multiple filaments onto the same external spool. */
export function plateMappingNeedsExternalSpoolChangeAssist(
  mapping: readonly number[] | null | undefined,
  filaments: readonly Pick<ThreeMfProjectFilament, 'id'>[]
): boolean {
  return mappingNeedsExternalSpoolChangeAssist(
    filaments.map((filament) => mapping?.[filament.id - 1] ?? -1)
  )
}

/** The short name of an external spool holder in the shown language ("Ext", "Ext-L", "Ext-R"). */
export function externalSpoolLabel(spool: ExternalSpool, spoolCount: number): string {
  return trText(externalSpoolLabelText(spool.amsId, spoolCount))
}

/** What a sliced material is called beside its slot: its preset, or its type when the file names none. */
export function requiredMaterialLabel(filament: Pick<ThreeMfProjectFilament, 'filamentName' | 'filamentType'>, colorLabel: string | null): string {
  const material = filament.filamentName ?? (filament.filamentType && plainFilamentType(filament.filamentType))
  return [material || 'filament', colorLabel].filter(Boolean).join(' \u00b7 ')
}

export function formatCompatibilityIssue(issue: FilamentCompatibilityIssue, nozzleCount?: number | null): string {
  const subject = tr('library.print.issue-subject', { id: issue.filamentId, filament: issue.requiredFilamentName ?? issue.requiredFilamentType ?? tr('library.print.issue-subject-fallback') })
  // The web's own trays carry the picker's label; catalog text (from shared code) renders here.
  const trayLabel = issue.trayLabel == null
    ? tr('library.print.selected-tray')
    : typeof issue.trayLabel === 'string' ? issue.trayLabel : trText(issue.trayLabel)
  const parts: string[] = []

  if (issue.typeMismatch) {
    parts.push(tr('library.print.issue-type', {
      tray: trayLabel,
      selected: issue.selectedFilamentType ?? tr('library.print.issue-unknown-material'),
      required: issue.requiredFilamentType ? plainFilamentType(issue.requiredFilamentType) : tr('library.print.issue-sliced-material')
    }))
  }
  if (issue.nozzleMismatch) {
    parts.push(tr('library.print.issue-nozzle', {
      tray: trayLabel,
      selected: localizedNozzleLabel(issue.trayNozzleId, 'long', nozzleCount) ?? tr('library.print.issue-wrong-nozzle'),
      required: localizedNozzleLabel(issue.nozzleId, 'long', nozzleCount) ?? tr('library.print.the-target-nozzle')
    }))
  }

  return tr('library.print.issue', { subject, problems: joinClauses(parts) })
}

export function getSelectedTrayWarningMessages(input: {
  mapping: number[]
  trayByMappingValue: Map<number, PrinterTrayOption>
  filaments: ThreeMfProjectFilament[]
  status: PrinterStatus | undefined
}): string[] {
  const warnings = spoolChoiceWarnings(input)
  if (input.status?.sdCardPresent === false) {
    // Without storage the FTPS upload fails after a long, opaque "Dispatch failed",
    // so surface it while the user is still choosing the printer. Subsumes the
    // former timelapse-specific storage note (no storage blocks the whole print,
    // not just timelapse).
    warnings.push(tr('library.print.no-storage'))
  }

  return warnings
}

export function resolvePrinterNozzleCount(printer: Printer, status: PrinterStatus | undefined): number | null {
  if (status?.nozzles.length) return status.nozzles.length
  if (printer.currentNozzleDiameters.length > 0) return printer.currentNozzleDiameters.length
  return null
}

/**
 * Which way a `SliceFileModal` submission resolves: persist the sliced output
 * to the library (`save`), hand off to printer selection (`print`), or run a
 * hidden no-save slice that opens the results dialog (`slice`). Shared between
 * the `SliceFileModal` `onSubmit` signature and the `LibraryView` mutation that
 * consumes it.
 */
export type SliceFileSubmitAction = 'save' | 'print' | 'slice'

/**
 * Payload the slice/editor dialog (`SliceFileModal`) emits on submit. Carries
 * the chosen slicer target, resolved printer/process/filament target, output
 * naming, plate scope, and (for the interactive editor) an authoritative
 * multi-plate `sceneEdit`. Shared with `LibraryView` (and, via `ComponentProps`,
 * the printers/orders flows) so both sides agree on the wire shape.
 */
export type SliceFileSubmitInput = {
  slicerTargetId: string
  /**
   * Which BYTES to bake `sceneEdit` from, when the editor supplied one. It is the editor session's
   * pinned base, the same field its SAVE sends, and it must ride along for the same reason: the
   * edit is a diff against the file as OPENED, so baking the file's current content re-applies an
   * edit an earlier save already baked in (see `contentBase` in the shared slicing schema).
   *
   * Absent for every non-editor slice, which carries no `sceneEdit` to re-apply.
   */
  contentBase?: { fileId: string; versionId?: string | null } | null
  target: {
    mode: 'realPrinter' | 'manualProfile'
    printerId?: string
    printerProfileId: string
    printerModel?: string
    plateType?: string | null
    nozzleDiameters?: number[]
    toolheads?: Array<{ id: string; label: string; nozzleDiameter?: number | null; nozzleFlow?: PrinterNozzleFlow | null; position?: 'left' | 'right' | 'single' | null }>
    processProfileId?: string | null
    processSettingOverrides?: Record<string, string | string[]>
    machineSettingOverrides?: Record<string, string | string[]>
    filamentSettingOverrides?: Record<string, string | string[]>
    filamentMappings?: Array<{
      projectFilamentId: number
      profileId?: string | null
      material?: string | null
      color?: string | null
      source?: 'ams' | 'externalSpool' | 'manual'
      trayId?: number | null
      toolheadId?: string | null
      settingOverrides?: Record<string, string | string[]>
    }>
  }
  outputFileName: string
  outputFolderId?: string | null
  plate: number
  /** Object ids (Bambu `object_id`) to keep; omitted ⇒ all. Only used for single-plate slices. */
  selectedObjectIds?: number[]
  /** Per-object process overrides keyed by `object_id`; only used for single-plate slices. */
  objectProcessOverrides?: Record<string, Record<string, string | string[]>>
  /** Slice-time per-plate layer filament changes (replace semantics); ignored with a sceneEdit. */
  filamentChanges?: SceneEditPlateFilamentChanges[]
  /** Slice-time per-plate layer pauses (replace semantics); ignored with a sceneEdit. */
  pauses?: SceneEditPlatePauses[]
  /** Edited multi-plate arrangement from the interactive 3D editor; authoritative when present. */
  sceneEdit?: SceneEdit
  /**
   * The user acknowledged the "saved by a newer Bambu Studio than this engine" warning and chose
   * to slice anyway. Without it BambuStudio refuses to open the project at all (exit 232).
   */
  allowNewerProjectFile?: boolean
  /**
   * A hidden staged row holding the final browser-authored engine input.
   *
   * How an editor slice reaches the slicer without saving the user's project. The request keeps
   * the original source as lineage and names these bytes separately as `preparedSource`; every
   * authoring input is suppressed because the prepared archive already contains it.
   */
  preparedSourceId?: string | null
}

/**
 * Per-caller fields the slice/print dialog does not carry: which file (and optional archived
 * version) to slice, where the output lands, and whether it is hidden. Everything object-shaped
 * (object selection, per-object overrides, scene edit, target) comes from the shared dialog input.
 */
export type CreateSlicingJobBodyExtras = {
  sourceFileId: string
  sourceVersionId?: string | null
  outputFolderId?: string | null
  hiddenOutput?: boolean
}

/**
 * Build the `POST /api/slicing/jobs` request body from a dialog submit payload.
 *
 * Every slice/print entry point (library, printers, orders, print queue) emits the same
 * `SliceFileSubmitInput`; funnelling them all through this one builder keeps the wire shape in
 * lockstep. Hand-building the body per call site is how the printers flow silently dropped
 * `selectedObjectIds` and printed deselected objects: the object-selection, per-object override,
 * and `sceneEdit` fields are fixed here so no caller can omit them again. The genuinely per-caller
 * differences (archived source version, output destination, hidden-output rule) are passed as
 * `extras`.
 */
export function buildCreateSlicingJobBody(
  input: SliceFileSubmitInput,
  extras: CreateSlicingJobBodyExtras
): z.input<typeof createSlicingJobSchema> {
  // A STAGED source is already the complete browser-authored engine input. Keep `sourceFileId` as
  // lineage (the project this slice is ABOUT) and name the immutable bytes separately; replacing
  // the source id made output placement, history, and project preservation point at the snapshot.
  const staged = input.preparedSourceId ?? null
  return {
    sourceFileId: extras.sourceFileId,
    sourceVersionId: extras.sourceVersionId ?? undefined,
    preparedSource: staged ? { id: staged, contractVersion: 1 as const } : undefined,
    // Fixed here rather than per call site, exactly like `sceneEdit` above: the two travel
    // together or the edit is baked against the wrong bytes, and only this builder sees both.
    // A prepared snapshot already contains the edit, but the server still needs the pinned base
    // identity to verify that the preparation proof belongs to the bytes this editor opened.
    contentBase: input.contentBase ?? undefined,
    slicerTargetId: input.slicerTargetId,
    allowNewerProjectFile: input.allowNewerProjectFile,
    target: input.target.mode === 'realPrinter'
      ? {
          mode: 'realPrinter',
          printerId: input.target.printerId ?? '',
          printerProfileId: input.target.printerProfileId,
          plateType: input.target.plateType,
          nozzleDiameters: input.target.nozzleDiameters,
          toolheads: input.target.toolheads,
          processProfileId: input.target.processProfileId,
          processSettingOverrides: input.target.processSettingOverrides,
          machineSettingOverrides: input.target.machineSettingOverrides,
          filamentSettingOverrides: input.target.filamentSettingOverrides,
          filamentMappings: input.target.filamentMappings
        }
      : {
          mode: 'manualProfile',
          printerProfileId: input.target.printerProfileId,
          printerModel: input.target.printerModel ?? 'unknown',
          plateType: input.target.plateType,
          nozzleDiameters: input.target.nozzleDiameters,
          toolheads: input.target.toolheads,
          processProfileId: input.target.processProfileId,
          processSettingOverrides: input.target.processSettingOverrides,
          machineSettingOverrides: input.target.machineSettingOverrides,
          filamentSettingOverrides: input.target.filamentSettingOverrides,
          filamentMappings: input.target.filamentMappings
        },
    outputFileName: input.outputFileName,
    outputFolderId: extras.outputFolderId ?? null,
    hiddenOutput: extras.hiddenOutput,
    // Every browser-started slice is owned by the tab that started it: only that tab toasts it,
    // and the API cancels it when the tab is gone. Stamped here rather than at each call site so
    // no slice entry point can forget it (see tabSession.ts).
    ownerClientId: readTabSessionId(),
    plate: input.plate,
    selectedObjectIds: staged ? undefined : input.selectedObjectIds,
    // Suppressed for a prepared source for the same reason as `sceneEdit`: the browser baked them in,
    // and sending them again would apply them TWICE. Worse than redundant, because removing the
    // edit flips the api's `!sceneEdit` guard and its object-customization pass applies the map
    // WITHOUT the re-key an edit-backed slice did, so an override on an object created by "Replace
    // with..." or an independent copy is written against a placeholder id the baked file never used.
    objectProcessOverrides: staged ? undefined : input.objectProcessOverrides,
    filamentChanges: staged ? undefined : input.filamentChanges,
    pauses: staged ? undefined : input.pauses,
    sceneEdit: staged ? undefined : input.sceneEdit,
    // Output preview embedding happens after the engine returns, so it remains server-owned even
    // though the same PNGs are already present in the prepared input archive.
    plateThumbnails: staged ? input.sceneEdit?.plateThumbnails : undefined
  }
}
