/**
 * Printer job-name display policy is shared with the Home Assistant card.
 * The shared print-plate module owns fallback plate names and observed paths; the web words a
 * generic plate suffix (`plate_4`) with its own numbered label in the shown language, where the
 * Home Assistant card keeps English.
 */
import { formatPrinterJobDisplayName as formatSharedPrinterJobDisplayName } from '@printstream/shared'
import { tr } from '../localization/i18n'

/**
 * A printer job's name for display: the shared policy, with a generic plate suffix shown as the
 * numbered plate label in the shown language ("Best Shot Golf - Platte 4" in German).
 */
export function formatPrinterJobDisplayName(input: Parameters<typeof formatSharedPrinterJobDisplayName>[0]): string {
  return formatSharedPrinterJobDisplayName(input, (plate) => tr('library.plate.number', { number: plate }))
}
