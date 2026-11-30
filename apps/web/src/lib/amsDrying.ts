/**
 * Web-side AMS drying presentation helpers: plain-language labels for the
 * drying phase reported by the unit. The drying domain logic itself (filament
 * catalogue, presets, heat-distortion limits, risk assessment) is shared with
 * the API's command validation and lives in `@printstream/shared/ams-drying`.
 */
import type { AmsUnit } from '@printstream/shared'
import { tr } from '../localization/i18n'

export function formatAmsDryingPhaseLabel(unit: AmsUnit): string {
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
