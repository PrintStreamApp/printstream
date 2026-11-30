/**
 * Grade a material's remaining quantity against a print's required grams for the queue material
 * pickers' right-aligned badge. Three states so the user sees whether a material actually covers the
 * print, not just "low or not": **enough** (comfortable headroom), **low** (enough but within a thin
 * margin), **short** (less than required). Without a known requirement it just states the remaining
 * amount.
 *
 * The headroom is imported, not restated: this module used to declare its own `= 25` alongside a
 * comment promising it matched the slot picker's, which is two constants that must stay equal and
 * nothing to keep them that way. `slotRemaining.ts` and the print dialogs' low-filament
 * confirmation grade against the same shared value.
 */
import { LOW_FILAMENT_HEADROOM_GRAMS } from '@printstream/shared'
import { tr } from '../localization/i18n'

export { LOW_FILAMENT_HEADROOM_GRAMS }

export type FilamentRemainingTone = 'text.tertiary' | 'warning.plainColor' | 'danger.plainColor'

export interface FilamentRemainingStatus {
  text: string
  tone: FilamentRemainingTone
}

/**
 * The one shared remaining-badge text, e.g. `67% (~670g)`. The weight is always an estimate, printer
 * trays report only a percent (grams are roughly percent * 10) and tracked spool weights drift, so it
 * carries a leading `~` and, when a percent is known, sits in brackets after the percent. Every surface routes
 * through here: the print dialogs' AMS slot pickers (`SlotOptionLabel` in `PrinterMapping` /
 * `StoragePrintModal` / `SliceFileModal`) and the library/queue material pickers
 * ({@link filamentRemainingStatus} → `FilamentOptionLabel`), so the estimate marker, brackets, and
 * placement stay identical instead of drifting.
 */
export function formatFilamentRemaining(
  remainingGrams: number,
  remainPercent?: number | null,
  /** True when the grams sum across several spools: adds a "total" suffix so that's clear. */
  aggregated = false
): string {
  const weight = aggregated
    ? tr('filament.remaining.grams-total', { grams: remainingGrams })
    : tr('filament.remaining.grams', { grams: remainingGrams })
  return remainPercent != null ? tr('filament.remaining.percent-with-weight', { percent: Math.round(remainPercent), weight }) : weight
}

export function filamentRemainingStatus(
  remainingGrams: number | null | undefined,
  requiredGrams: number | null | undefined,
  remainPercent?: number | null,
  /** True when the grams sum across several spools: adds a "total" suffix so that's clear. */
  aggregated = false
): FilamentRemainingStatus | null {
  if (remainingGrams == null) return null
  const lead = formatFilamentRemaining(remainingGrams, remainPercent, aggregated)
  if (requiredGrams != null && remainingGrams < requiredGrams) {
    const short = Math.max(1, Math.round(requiredGrams - remainingGrams))
    return { text: tr('filament.remaining.short', { remaining: lead, grams: short }), tone: 'danger.plainColor' }
  }
  if (requiredGrams != null && remainingGrams < requiredGrams + LOW_FILAMENT_HEADROOM_GRAMS) {
    return { text: tr('filament.remaining.low', { remaining: lead }), tone: 'warning.plainColor' }
  }
  // The "left" word only reads well for a single spool; an aggregate uses the "total" suffix instead.
  return { text: remainPercent != null || aggregated ? lead : tr('filament.remaining.left', { grams: remainingGrams }), tone: 'text.tertiary' }
}
