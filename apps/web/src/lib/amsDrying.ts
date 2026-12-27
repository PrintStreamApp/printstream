/**
 * Web-side AMS drying presentation helpers: plain-language labels for the
 * drying phase reported by the unit, and for what went wrong with it. The drying domain logic itself (filament
 * catalogue, presets, heat-distortion limits, risk assessment) is shared with
 * the API's command validation and lives in `@printstream/shared/ams-drying`.
 */
import type { AmsUnit } from '@printstream/shared'
import { tr } from '../localization/i18n'

export function formatAmsDryingPhaseLabel(unit: AmsUnit): string {
  if (unit.dryingFault === 'heatOutOfControl') return tr('ams.drying.phase.heat-fault')
  if (unit.dryingFault === 'error') return tr('ams.drying.phase.error')
  switch (unit.dryingPhase) {
    case 'starting':
      return tr('ams.drying.phase.starting')
    case 'drying':
      return tr('ams.drying.phase.drying')
    case 'cooling':
      return tr('ams.drying.phase.cooling')
    case 'finishing':
      return tr('ams.drying.phase.finishing')
    case 'unknown':
      return unit.dryingActive ? tr('ams.drying.phase.active') : tr('ams.drying.phase.idle')
    case 'idle':
    default:
      return unit.dryingActive ? tr('ams.drying.phase.active') : tr('ams.drying.phase.idle')
  }
}

export function formatAmsDryingPhaseDescription(unit: AmsUnit): string {
  if (unit.dryingFault === 'heatOutOfControl') return tr('ams.drying.phase-description.heat-fault')
  if (unit.dryingFault === 'error') return tr('ams.drying.phase-description.error')
  switch (unit.dryingPhase) {
    case 'starting':
      return tr('ams.drying.phase-description.starting')
    case 'drying':
      return tr('ams.drying.phase-description.drying')
    case 'cooling':
      return tr('ams.drying.phase-description.cooling')
    case 'finishing':
      return tr('ams.drying.phase-description.finishing')
    case 'unknown':
      return tr('ams.drying.phase-description.unknown')
    case 'idle':
    default:
      return tr('ams.drying.phase-description.idle')
  }
}

/** The colour of a unit's drying state: red for a fault, amber while it dries. */
export function amsDryingStateColor(unit: AmsUnit): 'danger' | 'warning' | 'neutral' {
  if (unit.dryingFault) return 'danger'
  return unit.dryingActive ? 'warning' : 'neutral'
}
