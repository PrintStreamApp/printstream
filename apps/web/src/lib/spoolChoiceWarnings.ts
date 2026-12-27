/**
 * What to warn about in the spools chosen for a print, apart from whether they fit the material: a
 * spool nobody described, and a nozzle fed from both an AMS slot and an external spool.
 *
 * Both warn and never stop a print. Shared by the library's and the printer storage's print dialog.
 */
import { rackAddressFedByTray, type PrinterStatus, type ThreeMfProjectFilament } from '@printstream/shared'
import { tr } from '../localization/i18n'
import type { PrinterTrayOption } from './libraryViewHelpers'

export interface SpoolChoice {
  /** Positional over the project's filaments, as `ams_mapping` is. */
  mapping: readonly number[]
  trayByMappingValue: ReadonlyMap<number, PrinterTrayOption>
  filaments: readonly ThreeMfProjectFilament[]
  status: Pick<PrinterStatus, 'nozzleRack'> | undefined
}

/** The chosen tray of every filament that has one. */
function chosenTrays({ mapping, trayByMappingValue, filaments }: SpoolChoice) {
  return filaments.flatMap((filament) => {
    const mappingValue = mapping[filament.id - 1] ?? -1
    const tray = mappingValue < 0 ? undefined : trayByMappingValue.get(mappingValue)
    return tray ? [{ filament, mappingValue, tray }] : []
  })
}

/**
 * Whether one nozzle gets filament from both an AMS slot and an external spool, which somebody has to
 * swap by hand during the print. Two nozzles with one source each need no swap, so this is asked per
 * hotend on a rack that feeds its hotends directly and per side on a two-nozzle printer, as in
 * BambuStudio (`mix_check_per_nozzle` in `SelectMachine.cpp`).
 */
export function mixesSourcesOnOneNozzle(choice: SpoolChoice): boolean {
  const kindsByNozzle = new Map<string, Set<PrinterTrayOption['kind']>>()
  for (const { filament, mappingValue, tray } of chosenTrays(choice)) {
    const hotend = rackAddressFedByTray(choice.status, mappingValue)
    const nozzle = hotend === null ? `side-${tray.nozzleId ?? filament.nozzleId ?? 0}` : `hotend-${hotend}`
    kindsByNozzle.set(nozzle, (kindsByNozzle.get(nozzle) ?? new Set()).add(tray.kind))
  }
  return [...kindsByNozzle.values()].some((kinds) => kinds.size > 1)
}

/** The warnings, in the shown language. */
export function spoolChoiceWarnings(choice: SpoolChoice): string[] {
  const hasUndescribedSpool = chosenTrays(choice).some(({ tray }) => !tray.filamentType && !tray.trayInfoIdx)
  return [
    ...(hasUndescribedSpool ? [tr('library.print.unknown-tray-details')] : []),
    ...(mixesSourcesOnOneNozzle(choice) ? [tr('library.print.mixed-trays')] : [])
  ]
}
