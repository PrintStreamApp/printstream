/**
 * The name of a nozzle in the G-code preview, in the shown language: "Hotend 3" on a rack printer,
 * "Left nozzle" on a two-nozzle one, both where a side holds several.
 *
 * Apart from `gcodeNozzles.ts` (which decides WHERE a nozzle sits and stays free of the catalogue so
 * it can be tested bare) and shared by the legend and the move readout, so one nozzle cannot be
 * named two ways on one screen.
 */
import { formatNozzleLabel } from '@printstream/shared'
import { tr, trText } from '../../../localization/i18n'
import { gcodeNozzlePlace, type GcodeNozzleLayout } from './gcodeNozzles'

/** The nozzle's name, or null when the printer has one nozzle or the number is not one of its own. */
export function gcodeNozzleLabel(layout: GcodeNozzleLayout, nozzle: number | null | undefined): string | null {
  if (nozzle == null) return null
  const place = gcodeNozzlePlace(layout, nozzle)
  if (!place) return null

  const position = place.position == null ? null : tr('printer.nozzle-rack.hotend-number', { number: place.position })
  if (place.extruderId == null) return position

  const side = formatNozzleLabel(place.extruderId, 'long', 2)
  return [side ? trText(side) : null, position].filter(Boolean).join(' · ')
}
