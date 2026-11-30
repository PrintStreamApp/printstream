/**
 * Derives the human-readable progress detail shown for a printer: maps Bambu
 * sub-stage codes/text to labels, decides when that secondary stage should be
 * preferred over the primary stage (e.g. during preparation/heating), summarizes
 * device/HMS errors needing attention, and detects when a pending dispatched
 * print has actually started so the optimistic placeholder can be cleared.
 */
import {
  isPrinterDeviceFault,
  isIntentionalPrintPause,
  isPrinterActiveJobStage,
  isPrinterIdleCompatibleStage,
  type PrinterStatus
} from '@printstream/shared'
import { tr } from '../localization/i18n'

type ProgressSummaryStatus = Pick<PrinterStatus, 'stage' | 'currentLayer' | 'remainingMinutes'>
type SecondaryStageStatus = Pick<PrinterStatus, 'stage' | 'subStage'>
type LiveSecondaryStageSummaryStatus = Pick<PrinterStatus, 'online' | 'stage' | 'currentLayer' | 'remainingMinutes'>
type PendingDispatchStatus = Pick<PrinterStatus, 'online' | 'stage' | 'progressPercent' | 'subStage'>
type AttentionSummaryStatus = Pick<PrinterStatus, 'deviceError' | 'hmsErrors'> & Partial<Pick<PrinterStatus, 'stage'>>

export interface PrinterAttentionSummary {
  kind: 'deviceError' | 'hmsError' | 'intentionalPause'
  code: string
  message: string | null
  count: number
}

const BAMBU_STUDIO_SUB_STAGE_LABELS: Record<number, string> = {
  1: 'Auto bed leveling',
  2: 'Heatbed preheating',
  3: 'Vibration compensation',
  4: 'Changing filament',
  5: 'M400 pause',
  6: 'Paused (filament ran out)',
  7: 'Heating nozzle',
  8: 'Calibrating dynamic flow',
  9: 'Scanning bed surface',
  10: 'Inspecting first layer',
  11: 'Identifying build plate type',
  12: 'Calibrating Micro Lidar',
  13: 'Homing toolhead',
  14: 'Cleaning nozzle tip',
  15: 'Checking extruder temperature',
  16: 'Paused by the user',
  17: 'Pause (front cover fall off)',
  18: 'Calibrating the micro lidar',
  19: 'Calibrating flow ratio',
  20: 'Pause (nozzle temperature malfunction)',
  21: 'Pause (heatbed temperature malfunction)',
  22: 'Filament unloading',
  23: 'Pause (step loss)',
  24: 'Filament loading',
  25: 'Motor noise cancellation',
  26: 'Pause (AMS offline)',
  27: 'Pause (low speed of the heatbreak fan)',
  28: 'Pause (chamber temperature control problem)',
  29: 'Cooling chamber',
  30: 'Pause (G-code inserted by user)',
  31: 'Motor noise showoff',
  32: 'Pause (nozzle clumping)',
  33: 'Pause (cutter error)',
  34: 'Pause (first layer error)',
  35: 'Pause (nozzle clog)',
  36: 'Measuring motion precision',
  37: 'Enhancing motion precision',
  38: 'Measure motion accuracy',
  39: 'Nozzle offset calibration',
  40: 'high temperature auto bed levelling',
  41: 'Auto Check: Quick Release Lever',
  42: 'Auto Check: Door and Upper Cover',
  43: 'Laser Calibration',
  44: 'Auto Check: Platform',
  45: 'Confirming BirdsEye Camera location',
  46: 'Calibrating BirdsEye Camera',
  47: 'Auto bed leveling -phase 1',
  48: 'Auto bed leveling -phase 2',
  49: 'Heating chamber',
  50: 'Adjusting heatbed temperature',
  51: 'Printing calibration lines',
  52: 'Auto Check: Material',
  53: 'Live View Camera Calibration',
  54: 'Waiting for heatbed to reach target temperature',
  55: 'Auto Check: Material Position',
  56: 'Cutting Module Offset Calibration',
  57: 'Measuring Surface',
  58: 'Thermal Preconditioning for first layer optimization',
  59: 'Homing Blade Holder',
  60: 'Calibrating Camera Offset',
  61: 'Calibrating Blade Holder Position',
  62: 'Hotend Pick and Place Test',
  63: 'Waiting for the Chamber temperature to equalize',
  64: 'Preparing Hotend',
  65: 'Calibrating the detection position of nozzle clumping',
  66: 'Purifying the chamber air',
  67: 'Measuring Rotary Attachment',
  68: 'The toolhead moves above the purge chute',
  69: 'Cooling down the nozzle',
  70: 'The toolhead moves to the center of the heatbed',
  71: 'Active Arc Fitting',
  72: 'Hotend Type Detection',
  73: 'Build plate alignment detection',
  74: 'Heatbed surface foreign object detection',
  75: 'Heatbed underside foreign object detection',
  76: 'Pre-extrusion before printing',
  77: 'Preparing AMS'
}

/**
 * The same sub-stages in the current language, for display. The English table above stays the
 * one the logic reads (`PREPARATION_STAGE_LABEL_PATTERN`, the stage comparison), so behavior does
 * not depend on the language.
 */
const SUB_STAGE_DISPLAY_LABELS: Record<number, () => string> = {
  1: () => tr('printer.sub-stage.1'),
  2: () => tr('printer.sub-stage.2'),
  3: () => tr('printer.sub-stage.3'),
  4: () => tr('printer.sub-stage.4'),
  5: () => tr('printer.sub-stage.5'),
  6: () => tr('printer.sub-stage.6'),
  7: () => tr('printer.sub-stage.7'),
  8: () => tr('printer.sub-stage.8'),
  9: () => tr('printer.sub-stage.9'),
  10: () => tr('printer.sub-stage.10'),
  11: () => tr('printer.sub-stage.11'),
  12: () => tr('printer.sub-stage.12'),
  13: () => tr('printer.sub-stage.13'),
  14: () => tr('printer.sub-stage.14'),
  15: () => tr('printer.sub-stage.15'),
  16: () => tr('printer.sub-stage.16'),
  17: () => tr('printer.sub-stage.17'),
  18: () => tr('printer.sub-stage.18'),
  19: () => tr('printer.sub-stage.19'),
  20: () => tr('printer.sub-stage.20'),
  21: () => tr('printer.sub-stage.21'),
  22: () => tr('printer.sub-stage.22'),
  23: () => tr('printer.sub-stage.23'),
  24: () => tr('printer.sub-stage.24'),
  25: () => tr('printer.sub-stage.25'),
  26: () => tr('printer.sub-stage.26'),
  27: () => tr('printer.sub-stage.27'),
  28: () => tr('printer.sub-stage.28'),
  29: () => tr('printer.sub-stage.29'),
  30: () => tr('printer.sub-stage.30'),
  31: () => tr('printer.sub-stage.31'),
  32: () => tr('printer.sub-stage.32'),
  33: () => tr('printer.sub-stage.33'),
  34: () => tr('printer.sub-stage.34'),
  35: () => tr('printer.sub-stage.35'),
  36: () => tr('printer.sub-stage.36'),
  37: () => tr('printer.sub-stage.37'),
  38: () => tr('printer.sub-stage.38'),
  39: () => tr('printer.sub-stage.39'),
  40: () => tr('printer.sub-stage.40'),
  41: () => tr('printer.sub-stage.41'),
  42: () => tr('printer.sub-stage.42'),
  43: () => tr('printer.sub-stage.43'),
  44: () => tr('printer.sub-stage.44'),
  45: () => tr('printer.sub-stage.45'),
  46: () => tr('printer.sub-stage.46'),
  47: () => tr('printer.sub-stage.47'),
  48: () => tr('printer.sub-stage.48'),
  49: () => tr('printer.sub-stage.49'),
  50: () => tr('printer.sub-stage.50'),
  51: () => tr('printer.sub-stage.51'),
  52: () => tr('printer.sub-stage.52'),
  53: () => tr('printer.sub-stage.53'),
  54: () => tr('printer.sub-stage.54'),
  55: () => tr('printer.sub-stage.55'),
  56: () => tr('printer.sub-stage.56'),
  57: () => tr('printer.sub-stage.57'),
  58: () => tr('printer.sub-stage.58'),
  59: () => tr('printer.sub-stage.59'),
  60: () => tr('printer.sub-stage.60'),
  61: () => tr('printer.sub-stage.61'),
  62: () => tr('printer.sub-stage.62'),
  63: () => tr('printer.sub-stage.63'),
  64: () => tr('printer.sub-stage.64'),
  65: () => tr('printer.sub-stage.65'),
  66: () => tr('printer.sub-stage.66'),
  67: () => tr('printer.sub-stage.67'),
  68: () => tr('printer.sub-stage.68'),
  69: () => tr('printer.sub-stage.69'),
  70: () => tr('printer.sub-stage.70'),
  71: () => tr('printer.sub-stage.71'),
  72: () => tr('printer.sub-stage.72'),
  73: () => tr('printer.sub-stage.73'),
  74: () => tr('printer.sub-stage.74'),
  75: () => tr('printer.sub-stage.75'),
  76: () => tr('printer.sub-stage.76'),
  77: () => tr('printer.sub-stage.77')
}

/**
 * Each displayed sub-stage label mapped back to its English label, so callers that pass the
 * displayed label to `shouldPreferSecondaryStageLabel` get the same answer in every language.
 */
const ENGLISH_SUB_STAGE_BY_DISPLAYED = new Map<string, string>()


const PREPARATION_STAGE_LABEL_PATTERN = /\b(auto bed leveling|bed levelling|calibrat(?:e|ing|ion)|preheat(?:ing)?|heat(?:ing)?(?: nozzle| chamber| bed| heatbed)?|scann(?:ing)?|inspect(?:ing)?|identif(?:y|ying)|hom(?:e|ing)|clean(?:ing)?|check(?:ing)?|wait(?:ing)?|prepar(?:e|ing)|measur(?:e|ing)|cool(?:ing)? chamber|chang(?:e|ing) filament|filament (?:load|unload)(?:ing)?|motor noise|thermal preconditioning|pre extrusion|pre-extrusion|foreign object detection|build plate alignment|nozzle offset|purifying the chamber air|preparing ams)\b/i
const LAYER_SUB_STAGE_PATTERN = /^layer\s+\d+\s*\/\s*\d+$/i

function normalizeStageComparison(value: string): string {
  return value
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/[^a-z0-9() ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function formatStageText(raw: string): string {
  const normalized = raw
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  if (!normalized) return ''

  return normalized.replace(/\b\w+/g, (word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
}

export function formatSecondaryStageLabel(status: SecondaryStageStatus | undefined): string | null {
  const raw = status?.subStage?.trim()
  if (!status || !raw) return null
  if (LAYER_SUB_STAGE_PATTERN.test(raw)) return null

  const numericCode = /^-?\d+$/.test(raw) ? Number(raw) : null
  const label = numericCode != null
    ? BAMBU_STUDIO_SUB_STAGE_LABELS[numericCode] ?? ''
    : formatStageText(raw)

  if (!label) return null
  if (numericCode === 0 || numericCode === -1 || numericCode === 255) return null
  if (normalizeStageComparison(label) === normalizeStageComparison(status.stage)) return null

  // A known code shows in the current language; text the printer sent shows as sent.
  const displayed = numericCode != null ? SUB_STAGE_DISPLAY_LABELS[numericCode]?.() ?? label : label
  if (displayed !== label) ENGLISH_SUB_STAGE_BY_DISPLAYED.set(displayed, label)
  return displayed
}

export function shouldPreferSecondaryStageLabel(
  status: ProgressSummaryStatus | undefined,
  secondaryStageLabel: string | null
): boolean {
  if (!status || !secondaryStageLabel) {
    return false
  }

  if (status.stage === 'preparing' || status.stage === 'heating') {
    return true
  }

  if (PREPARATION_STAGE_LABEL_PATTERN.test(ENGLISH_SUB_STAGE_BY_DISPLAYED.get(secondaryStageLabel) ?? secondaryStageLabel)) {
    return true
  }

  if (status.remainingMinutes == null) {
    return false
  }

  if (!isPrinterActiveJobStage(status.stage)) {
    return false
  }

  return status.currentLayer == null || status.currentLayer <= 1
}

export function shouldShowLiveSecondaryStageSummary(
  status: LiveSecondaryStageSummaryStatus | undefined,
  secondaryStageLabel: string | null
): boolean {
  if (status?.online !== true || !secondaryStageLabel) {
    return false
  }

  return shouldPreferSecondaryStageLabel(status, secondaryStageLabel)
}

/**
 * @param options.includeHmsErrors When false, HMS alerts are omitted from the
 *   summary (the active view's "HMS errors" card toggle is off); a more serious
 *   device error still surfaces. Defaults to true.
 *
 * A device error that only records a cancellation is not an attention item: the
 * print ended because someone asked it to, and surfacing "The task was canceled."
 * in the card's warning row reads as a fault the user has to clear.
 * Intentional pauses stay visible as warnings only while paused; HMS faults
 * take precedence when the active view includes them.
 */
export function getPrinterAttentionSummary(
  status: AttentionSummaryStatus | undefined,
  options: { includeHmsErrors?: boolean } = {}
): PrinterAttentionSummary | null {
  if (!status) return null

  const intentionalPause = isIntentionalPrintPause(status.deviceError)
  if (status.deviceError && isPrinterDeviceFault(status.deviceError)) {
    return {
      kind: 'deviceError',
      code: status.deviceError.code,
      message: status.deviceError.message,
      count: 1
    }
  }

  // Faults take precedence over the informational pause reason. Sticky pause
  // codes disappear from the summary after Resume, even if firmware retains one.
  const firstHmsError = options.includeHmsErrors === false ? undefined : status.hmsErrors[0]
  if (!firstHmsError) {
    if (intentionalPause && status.stage === 'paused' && status.deviceError) {
      return {
        kind: 'intentionalPause',
        code: status.deviceError.code,
        message: status.deviceError.message,
        count: 1
      }
    }
    return null
  }

  return {
    kind: 'hmsError',
    code: firstHmsError.code,
    message: firstHmsError.message,
    count: status.hmsErrors.length
  }
}

export function shouldClearPendingDispatchedPrint(status: PendingDispatchStatus | undefined): boolean {
  if (!status?.online) {
    return false
  }

  if (status.progressPercent != null) {
    return true
  }

  if (!isPrinterIdleCompatibleStage(status.stage)) {
    return true
  }

  return formatSecondaryStageLabel(status) != null
}
