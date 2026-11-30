import { formatNozzleLabel } from '@printstream/shared'
import { trText } from '../localization/i18n'

/**
 * The name of a printer nozzle in the shown language ("Right nozzle", "Nozzle L"), for labels and
 * for values inserted into `tr` sentences, which take plain strings. Same arguments as the shared
 * `formatNozzleLabel`, which returns catalog text; null when there is no usable nozzle id.
 */
export function localizedNozzleLabel(
  nozzleId: number | null | undefined,
  variant: 'short' | 'long' = 'short',
  nozzleCount?: number | null
): string | null {
  const label = formatNozzleLabel(nozzleId, variant, nozzleCount)
  return label ? trText(label) : null
}
