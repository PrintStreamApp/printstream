/**
 * Presentation helpers for the Filament Track Switch (FTS) surfaces: the printer
 * card chip and the controls-dialog section. Pure formatting only.
 *
 * The SEMANTICS (readiness, reachability, which extruder an input feeds) live in
 * `@printstream/shared`'s `filament-track-switch.ts`, this module only turns
 * them into words, so a rule cannot drift between the UI and the API. The data
 * comes from `PrinterStatus.filamentTrackSwitch`, which is `null` on every
 * machine without the module, so callers must null-check first.
 */
import {
  extruderIdForSwitchInput,
  type FilamentTrackSwitch,
  type FilamentTrackSwitchInput,
  type FilamentTrackSwitchSummary,
  isAmsHtUnitId
} from '@printstream/shared'
import { amsSlotName, amsUnitLetter, amsUnitName } from './printerTrayMapping'
import { tr } from '../localization/i18n'
import { localizedNozzleLabel } from './nozzleLabel'

/**
 * Where an input's filament comes from, e.g. `AMS B · Slot 3`. `null` when
 * nothing is docked to that input: rendered as "Not connected" rather than
 * omitted, because an empty input is a real state the user may need to fix.
 */
export function formatSwitchInputSource(slot: { amsId: number; slotId: number } | null): string | null {
  if (!slot) return null
  // An AMS HT's single slot is named by the unit alone ("HT-A").
  if (isAmsHtUnitId(slot.amsId)) return amsSlotName(slot.amsId, slot.slotId)
  return tr('filament.track-switch.source-slot', { unit: amsUnitLetter(slot.amsId), slot: slot.slotId + 1 })
}

/**
 * Where an input's filament goes, e.g. `Left nozzle`. `null` when the output is
 * unmapped (`0xE` on the wire), which is what an un-set-up switch reports.
 */
export function formatSwitchOutputTarget(
  trackSwitch: FilamentTrackSwitch,
  input: FilamentTrackSwitchInput,
  nozzleCount?: number | null
): string | null {
  return localizedNozzleLabel(extruderIdForSwitchInput(trackSwitch, input), 'long', nozzleCount)
}

/** The switch's state as a code, for callers that word each state themselves. */
export type FilamentTrackSwitchState = 'calibrating' | 'not-fitted' | 'not-set-up' | 'ready'

/**
 * The switch's state, ordered by what the user most needs to act on: a switch mid-calibration is
 * busy, an installed switch that is not set up is the state that blocks loading and printing.
 */
export function filamentTrackSwitchState(summary: FilamentTrackSwitchSummary): FilamentTrackSwitchState {
  if (summary.calibrating) return 'calibrating'
  if (!summary.installed) return 'not-fitted'
  if (!summary.ready) return 'not-set-up'
  return 'ready'
}

/** The state word for each {@link FilamentTrackSwitchState}. */
const FILAMENT_TRACK_SWITCH_STATE_LABELS: Record<FilamentTrackSwitchState, () => string> = {
  calibrating: () => tr('filament.track-switch.state.calibrating'),
  'not-fitted': () => tr('filament.track-switch.state.not-fitted'),
  'not-set-up': () => tr('filament.track-switch.state.not-set-up'),
  ready: () => tr('filament.track-switch.state.ready')
}

/** Compact state label for the card chip's accessible name and the section header. */
export function formatFilamentTrackSwitchState(summary: FilamentTrackSwitchSummary): string {
  return FILAMENT_TRACK_SWITCH_STATE_LABELS[filamentTrackSwitchState(summary)]()
}

/** Tone for the state chip: the "not set up" state is a warning, not a failure. */
export function filamentTrackSwitchStateColor(
  summary: FilamentTrackSwitchSummary
): 'primary' | 'warning' | 'success' | 'neutral' {
  if (summary.calibrating) return 'primary'
  if (!summary.installed) return 'neutral'
  if (!summary.ready) return 'warning'
  return 'success'
}

/** One row of the section: an input, what feeds it, and what it drives. */
export interface FilamentTrackSwitchInputRow {
  input: FilamentTrackSwitchInput
  /** AMS slot docked to this input, already formatted; `null` when nothing is. */
  source: string | null
  /** Nozzle this input currently feeds, already formatted; `null` when unmapped. */
  target: string | null
  /** "feeds AMS A, B" for the units routed through this input, already formatted; `null` when none are. */
  feeds: string | null
}

/**
 * The "feeds AMS A, B" line for the units behind one input. With an AMS HT among them each unit is
 * named in full ("feeds AMS A, HT-A"), because "AMS" in front of "HT-A" would misname it.
 */
export function formatSwitchInputFeeds(unitIds: readonly number[]): string | null {
  if (unitIds.length === 0) return null
  if (unitIds.some((unitId) => isAmsHtUnitId(unitId))) {
    return tr('filament.track-switch.feeds-ams-ht', { units: unitIds.map((unitId) => amsUnitName(unitId)).join(', ') })
  }
  return tr('filament.track-switch.feeds-ams', { units: unitIds.map((unitId) => amsUnitLetter(unitId)).join(', ') })
}

/**
 * Build both input rows in a fixed A-then-B order. Deliberately NOT the wire
 * order: `fila_switch.in`/`out` are B-first (see the parser), and surfacing
 * that ordering quirk to the user would be meaningless.
 */
export function buildFilamentTrackSwitchRows(
  trackSwitch: FilamentTrackSwitch,
  summary: FilamentTrackSwitchSummary,
  nozzleCount?: number | null
): FilamentTrackSwitchInputRow[] {
  return (['A', 'B'] as const).map((input) => ({
    input,
    source: formatSwitchInputSource(input === 'A' ? trackSwitch.inputA : trackSwitch.inputB),
    target: formatSwitchOutputTarget(trackSwitch, input, nozzleCount),
    feeds: formatSwitchInputFeeds(summary.unitsByInput[input])
  }))
}
