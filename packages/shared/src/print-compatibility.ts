/**
 * Shared helpers for comparing sliced filament requirements against the
 * printer tray selections chosen in the UI or enforced by the API.
 */
import type { PrinterModel } from './printer.js'
import { amsUnitCode, amsUnitLetter, isAmsHtUnitId, isRackAmsUnitId, VIRTUAL_TRAY_MAIN_ID } from './ams-tray-index.js'
import { text, type LocalizedText } from './messages/localized-text.js'

export interface FilamentCompatibilityRequirement {
  filamentId: number
  filamentType: string | null
  filamentName: string | null
  nozzleId?: number | null
}

export interface FilamentCompatibilityTray {
  filamentType: string | null
  /** How the surface names the tray: catalog text from the API, the picker's own label on the web. */
  label?: string | LocalizedText | null
  nozzleId?: number | null
}

export interface PrinterNozzleDiameterSelection {
  extruderId: number
  diameter: string | null
}

import type { PrinterStatus } from './printer.js'
import type { PrinterNozzleFlow } from './printer-contracts.js'

export interface FilamentCompatibilityIssue {
  filamentId: number
  requiredFilamentType: string | null
  requiredFilamentName: string | null
  requiredFamily: string | null
  selectedFilamentType: string | null
  selectedFamily: string | null
  trayLabel: string | LocalizedText | null
  nozzleId: number | null
  trayNozzleId: number | null
  typeMismatch: boolean
  nozzleMismatch: boolean
}

const FILAMENT_FAMILY_PATTERNS: Array<{ family: string; pattern: RegExp }> = [
  { family: 'SUPPORT-PLA', pattern: /SUPPORT\s*[-_/ ]*PLA|PLA\s*[-_/ ]*SUPPORT/i },
  { family: 'SUPPORT-PETG', pattern: /SUPPORT\s*[-_/ ]*PETG|PETG\s*[-_/ ]*SUPPORT/i },
  { family: 'BVOH', pattern: /\bBVOH\b/i },
  { family: 'PVA', pattern: /\bPVA\b/i },
  { family: 'HIPS', pattern: /\bHIPS\b/i },
  { family: 'PCTG', pattern: /\bPCTG\b/i },
  { family: 'PETG', pattern: /\bPETG\b/i },
  { family: 'PLA', pattern: /\bPLA\b/i },
  { family: 'ASA', pattern: /\bASA\b/i },
  { family: 'ABS', pattern: /\bABS\b/i },
  { family: 'PC', pattern: /\bPC\b|POLYCARBONATE/i },
  { family: 'PA', pattern: /\bPA(?:6|12|66|CF|GF)?\b|\bNYLON\b/i },
  { family: 'PP', pattern: /\bPP\b|POLYPROPYLENE/i },
  { family: 'TPU', pattern: /\bTPU\b|\bTPE\b|\bFLEX(?:IBLE)?\b/i },
  { family: 'PEEK', pattern: /\bPEEK\b/i },
  { family: 'PEI', pattern: /\bPEI\b|\bULTEM\b/i },
  { family: 'PPS', pattern: /\bPPS\b/i },
  { family: 'SUPPORT', pattern: /\bSUPPORT\b|BREAKAWAY|INTERFACE/i }
]

const PRINTER_COMPATIBILITY_FAMILIES: readonly (readonly PrinterModel[])[] = [
  // Bambu Studio's current machine resources declare these models mutually compatible.
  // This is deliberately narrower than "same bed size": other cross-model prints still
  // require the explicit, audited override at dispatch.
  ['X1', 'X1C', 'X1E', 'P1P', 'P1S']
]

export function normalizeFilamentFamily(value: string | null | undefined): string | null {
  if (!value) return null
  const canonical = value
    .trim()
    .toUpperCase()
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')

  if (!canonical) return null
  for (const { family, pattern } of FILAMENT_FAMILY_PATTERNS) {
    if (pattern.test(canonical)) return family
  }
  return canonical
}

export function areFilamentTypesCompatible(
  requiredType: string | null | undefined,
  selectedType: string | null | undefined
): boolean {
  const requiredFamily = normalizeFilamentFamily(requiredType)
  const selectedFamily = normalizeFilamentFamily(selectedType)
  if (!requiredFamily || !selectedFamily) return true
  return requiredFamily === selectedFamily
}

export function trayCanSatisfyRequirement(
  requirement: FilamentCompatibilityRequirement,
  tray: FilamentCompatibilityTray
): boolean {
  if (!areFilamentTypesCompatible(requirement.filamentType, tray.filamentType)) {
    return false
  }

  const requiredNozzleId = numberOrNull(requirement.nozzleId)
  const trayNozzleId = numberOrNull(tray.nozzleId)
  if (requiredNozzleId === null) return true
  if (trayNozzleId === null) return true
  return requiredNozzleId === trayNozzleId
}

export function isPrinterModelCompatible(
  compatibleModels: readonly PrinterModel[] | null | undefined,
  printerModel: PrinterModel | null | undefined
): boolean {
  if (!compatibleModels || compatibleModels.length === 0) return true
  if (!printerModel || printerModel === 'unknown') return false
  if (compatibleModels.includes(printerModel)) return true

  const printerFamily = findPrinterCompatibilityFamily(printerModel)
  if (!printerFamily) return false
  return compatibleModels.some((model) => printerFamily.includes(model))
}

function findPrinterCompatibilityFamily(model: PrinterModel): readonly PrinterModel[] | null {
  return PRINTER_COMPATIBILITY_FAMILIES.find((family) => family.includes(model)) ?? null
}

export function normalizePlateType(value: string | null | undefined): string | null {
  if (!value) return null
  const normalized = value.trim().replace(/\s+/g, ' ')
  return normalized || null
}

export function isPlateTypeCompatible(
  requiredPlateType: string | null | undefined,
  selectedPlateType: string | null | undefined
): boolean {
  const required = normalizePlateType(requiredPlateType)
  const selected = normalizePlateType(selectedPlateType)
  if (!required || !selected) return true
  return required.toUpperCase() === selected.toUpperCase()
}

export function normalizeNozzleDiameter(value: string | null | undefined): string | null {
  if (!value) return null
  const numeric = Number.parseFloat(value)
  if (!Number.isFinite(numeric) || numeric <= 0) return null
  return numeric.toString()
}

export function formatNozzleDiameterLabel(value: string | null | undefined): string | null {
  const normalized = normalizeNozzleDiameter(value)
  return normalized ? `${normalized} mm` : null
}

export function getDetectedPrinterNozzleDiameters(
  status: Pick<PrinterStatus, 'nozzles'> | null | undefined
): PrinterNozzleDiameterSelection[] {
  if (!status || status.nozzles.length === 0) return []

  return status.nozzles
    .map((nozzle) => ({
      extruderId: nozzle.extruderId,
      diameter: normalizeNozzleDiameter(nozzle.diameter)
    }))
    .filter((entry) => entry.diameter !== null)
    .sort((left, right) => left.extruderId - right.extruderId)
}

export function resolvePrinterNozzleDiameters(
  status: Pick<PrinterStatus, 'nozzles'> | null | undefined,
  savedSelections: readonly PrinterNozzleDiameterSelection[] | null | undefined
): PrinterNozzleDiameterSelection[] {
  const resolved = new Map<number, string | null>()

  for (const selection of savedSelections ?? []) {
    const extruderId = numberOrNull(selection.extruderId)
    if (extruderId === null || resolved.has(extruderId)) continue
    resolved.set(extruderId, normalizeNozzleDiameter(selection.diameter))
  }

  for (const selection of getDetectedPrinterNozzleDiameters(status)) {
    resolved.set(selection.extruderId, selection.diameter)
  }

  return Array.from(resolved.entries())
    .map(([extruderId, diameter]) => ({ extruderId, diameter }))
    .sort((left, right) => left.extruderId - right.extruderId)
}

/** What showing a printer's nozzle size needs of its status. */
type ShownNozzleStatus = Pick<PrinterStatus, 'nozzles'> & Partial<Pick<PrinterStatus, 'nozzleRack'>>

/**
 * Distinct formatted nozzle-size labels for a machine ("0.4 mm"), resolved detected-over-saved
 * like `resolvePrinterNozzleDiameters` and deduped so a dual-extruder machine with matching
 * nozzles reads as one size. Order follows extruder id, so the first label is extruder 0's.
 */
export function resolvePrinterNozzleSizeLabels(
  status: ShownNozzleStatus | null | undefined,
  savedSelections: readonly PrinterNozzleDiameterSelection[] | null | undefined
): string[] {
  // On a rack that feeds its hotends directly (H3C, P3C) the toolhead can be empty, and a size saved
  // on the printer would then name a hotend that is not there.
  const fallback = status?.nozzleRack?.layout === 'direct' ? null : savedSelections
  return Array.from(new Set(
    resolvePrinterNozzleDiameters(status, fallback)
      .map((selection) => formatNozzleDiameterLabel(selection.diameter))
      .filter((label): label is string => Boolean(label))
  ))
}

/**
 * The one-chip nozzle-size label ("0.4 mm", or "0.4 mm / 0.2 mm" on a dual-extruder machine with
 * differing nozzles) shared by the printer card header and the printer picker rows, so a machine
 * reads identically on both. Null when no nozzle size is known from status or saved selections.
 */
export function formatPrinterNozzleSizesLabel(
  status: ShownNozzleStatus | null | undefined,
  savedSelections: readonly PrinterNozzleDiameterSelection[] | null | undefined
): string | null {
  const labels = resolvePrinterNozzleSizeLabels(status, savedSelections)
  return labels.length > 0 ? labels.join(' / ') : null
}

export function buildRequiredNozzleDiametersByExtruder(
  requirements: ReadonlyArray<{ nozzleId?: number | null; nozzleDiameter?: string | null }>,
  fallbackDiameters?: readonly string[] | null
): Map<number, string> {
  const required = new Map<number, string>()

  for (const requirement of requirements) {
    const nozzleId = numberOrNull(requirement.nozzleId)
    const nozzleDiameter = normalizeNozzleDiameter(requirement.nozzleDiameter)
    if (nozzleId === null || !nozzleDiameter || required.has(nozzleId)) continue
    required.set(nozzleId, nozzleDiameter)
  }

  if (required.size > 0) return required

  const fallback = Array.from(new Set(
    (fallbackDiameters ?? [])
      .map((value) => normalizeNozzleDiameter(value))
      .filter((value): value is string => Boolean(value))
  ))
  if (fallback.length === 1) required.set(0, fallback[0] ?? '')
  return required
}

export interface NozzleDiameterCompatibilityIssue {
  /** On a direct-feed rack, the zero-based position of the hotend the filament would print from. */
  hotendAddress?: number
  extruderId: number
  requiredDiameter: string
  selectedDiameter: string | null
  /**
   * Set when the size fits and the FLOW does not: the file was sliced for a hotend of
   * `requiredFlow`, and the printer would print it with one of `selectedFlow`. Only raised when both
   * the file and the printer state a flow.
   */
  requiredFlow?: PrinterNozzleFlow
  selectedFlow?: PrinterNozzleFlow
  /**
   * Set on an H2C's right extruder when none of its hotends has the size: the sizes it does have,
   * mounted and parked, smallest first.
   */
  rackDiameters?: string[]
}

/** The name of a nozzle's flow, as catalog text. */
export function nozzleFlowLabelText(flow: PrinterNozzleFlow): LocalizedText {
  switch (flow) {
    case 'standard': return text('printer.nozzle.flow-standard')
    case 'high': return text('printer.nozzle.flow-high')
    case 'tpu-high': return text('printer.nozzle.flow-tpu-high')
    case 'e3d-high': return text('printer.nozzle.flow-e3d-high')
    case 'tpu-285': return text('printer.nozzle.flow-tpu-285')
  }
}

/**
 * How a nozzle issue names one side of the mismatch: the size alone, or size and flow together when
 * the flow is what differs ("0.4 mm, High Flow").
 */
export function nozzleIssueSpecLabel(diameter: string, flow: PrinterNozzleFlow | undefined): LocalizedText | string {
  const size = formatNozzleDiameterLabel(diameter) ?? diameter
  return flow ? text('printer.nozzle.size-and-flow', { size, flow: nozzleFlowLabelText(flow) }) : size
}

export function findNozzleDiameterCompatibilityIssues(
  requiredByExtruder: ReadonlyMap<number, string>,
  selectedNozzles: readonly PrinterNozzleDiameterSelection[]
): NozzleDiameterCompatibilityIssue[] {
  const selectedByExtruder = new Map<number, string | null>()
  for (const selection of selectedNozzles) {
    const extruderId = numberOrNull(selection.extruderId)
    if (extruderId === null || selectedByExtruder.has(extruderId)) continue
    selectedByExtruder.set(extruderId, normalizeNozzleDiameter(selection.diameter))
  }

  const issues: NozzleDiameterCompatibilityIssue[] = []
  for (const [extruderId, requiredDiameter] of requiredByExtruder) {
    const selectedDiameter = selectedByExtruder.get(extruderId) ?? null
    if (selectedDiameter === requiredDiameter) continue
    issues.push({ extruderId, requiredDiameter, selectedDiameter })
  }

  return issues
}

/**
 * The name of a printer nozzle, as catalog text so it reads in the reader's language when it is
 * inserted into a sentence or shown as a label. `nozzleId` is the extruder id (0 is the right
 * nozzle on a two-nozzle printer, 1 the left). `short` gives a compact label ("Nozzle R"); `long`
 * gives the spelled-out name ("Right nozzle"). A printer known to have one nozzle (`nozzleCount`
 * of 1 or less) gets the generic "Nozzle", or lowercase "nozzle" in the long form, which is used
 * inside sentences. Returns null when there is no usable id.
 */
export function formatNozzleLabel(
  nozzleId: number | null | undefined,
  variant: 'short' | 'long' = 'short',
  nozzleCount?: number | null
): LocalizedText | null {
  if (nozzleId == null || !Number.isFinite(nozzleId)) return null
  if (nozzleId === 0 && nozzleCount != null && nozzleCount <= 1) {
    return variant === 'short' ? text('printer.controls.nozzle') : text('printer.nozzle.label-single-long')
  }
  if (nozzleId === 0) return variant === 'short' ? text('printer.nozzle.label-right-short') : text('printer.controls.right-nozzle')
  if (nozzleId === 1) return variant === 'short' ? text('printer.nozzle.label-left-short') : text('printer.controls.left-nozzle')
  // Any further extruder is named by its raw id, as before (both variants read the same).
  return text('slicing.toolhead.nozzle-number', { number: nozzleId })
}

/**
 * The name of one AMS unit ("AMS A", "HT-A" for an AMS HT, "AMS-3H" for one built into a nozzle
 * rack), as catalog text.
 */
export function amsUnitNameText(unitId: number): LocalizedText {
  if (isRackAmsUnitId(unitId)) return text('printer.ams.rack-unit-name', { code: amsUnitCode(unitId) })
  return isAmsHtUnitId(unitId)
    ? text('printer.ams.ht-unit-name', { letter: amsUnitLetter(unitId) })
    : text('printer.ams.unit-name', { letter: amsUnitLetter(unitId) })
}

/**
 * The name of one AMS slot as the API's refusals write it ("AMS A slot 1"), as catalog text.
 * An AMS HT has a single slot, so its slot is named by the unit alone ("HT-A"), as BambuStudio does.
 * `slotIndex` is the zero-based slot within the unit.
 */
export function amsSlotLabelText(unitId: number, slotIndex: number): LocalizedText {
  if (isAmsHtUnitId(unitId)) return amsUnitNameText(unitId)
  if (isRackAmsUnitId(unitId)) return text('printer.ams.rack-slot-label', { code: amsUnitCode(unitId), slot: slotIndex + 1 })
  return text('printer.ams.slot-label', { letter: amsUnitLetter(unitId), slot: slotIndex + 1 })
}

/**
 * The short name of an external spool holder ("Ext", or "Ext-L" and "Ext-R" when the printer has
 * two), as catalog text. `amsId` 255 is the main (right) holder. A nozzle rack has one holder per
 * hotend, named by the hotend's number ("Ext-3").
 */
export function externalSpoolLabelText(amsId: number, spoolCount: number): LocalizedText {
  if (spoolCount > 2) return text('printer.external-spool.numbered', { number: VIRTUAL_TRAY_MAIN_ID - amsId + 1 })
  if (spoolCount > 1) return amsId === 255 ? text('printer.external-spool.right') : text('printer.external-spool.left')
  return text('printer.external-spool.single')
}

export function findFilamentCompatibilityIssues(
  requirements: readonly FilamentCompatibilityRequirement[],
  selectedTraysByFilamentId: ReadonlyMap<number, FilamentCompatibilityTray>
): FilamentCompatibilityIssue[] {
  const issues: FilamentCompatibilityIssue[] = []

  for (const requirement of requirements) {
    const tray = selectedTraysByFilamentId.get(requirement.filamentId)
    if (!tray) continue

    const requiredFamily = normalizeFilamentFamily(requirement.filamentType)
    const selectedFamily = normalizeFilamentFamily(tray.filamentType)
    const nozzleId = numberOrNull(requirement.nozzleId)
    const trayNozzleId = numberOrNull(tray.nozzleId)
    const nozzleMismatch =
      nozzleId !== null && trayNozzleId !== null && nozzleId !== trayNozzleId
    const typeMismatch = !areFilamentTypesCompatible(
      requirement.filamentType,
      tray.filamentType
    )

    if (!typeMismatch && !nozzleMismatch) continue

    issues.push({
      filamentId: requirement.filamentId,
      requiredFilamentType: requirement.filamentType ?? null,
      requiredFilamentName: requirement.filamentName ?? null,
      requiredFamily,
      selectedFilamentType: tray.filamentType ?? null,
      selectedFamily,
      trayLabel: tray.label ?? null,
      nozzleId,
      trayNozzleId,
      typeMismatch,
      nozzleMismatch
    })
  }

  return issues
}

function numberOrNull(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}
