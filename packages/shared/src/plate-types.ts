/**
 * Bambu bed/plate types: the spellings a plate type arrives in, and which plates a printer takes.
 *
 * Spelling. BambuStudio serializes the project-global `curr_bed_type` in
 * `project_settings.config` (and the per-plate `bed_type` metadata in `model_settings.config`)
 * as exact enum values, while our UI also circulates code-form tokens (`textured_pei_plate`) and
 * display labels ("Bambu Cool Plate SuperTack"). {@link canonicalCurrBedType} maps any of those
 * onto the serialized enum value so a written project parses in BambuStudio and the CLI.
 *
 * Printers. Each Bambu printer's machine model file lists the plates it does not take
 * (`not_support_bed_type`), and Studio leaves those out of every plate picker.
 * {@link isPlateTypeRejectedByPrinter} is that rule. It only ever answers "rejected" for a
 * printer the table knows: an unknown or third-party printer rejects nothing, so its pickers
 * keep offering what they always did.
 *
 * The enum and the per-printer lists are generated from the vendored BambuStudio source
 * (`generated/printer-rejected-plate-types.generated.ts`, by
 * `scripts/dev/generate-printer-rejected-plate-types.mjs`).
 *
 * "3D Effect Plate" is in the enum, so a file that carries it keeps its value, but as of
 * BambuStudio 02.09.02.65 every printer rejects it. No picker offers it.
 */
import { canonicalBambuModelKey } from './bambu-model-keys.js'
import { BAMBU_BED_TYPES, PRINTER_REJECTED_PLATE_TYPES } from './generated/printer-rejected-plate-types.generated.js'

/** `curr_bed_type` values exactly as BambuStudio serializes them. */
export const BAMBU_CURR_BED_TYPE_VALUES: readonly string[] = BAMBU_BED_TYPES.map((bedType) => bedType.value)

/** Spelling-insensitive lookup key: lowercase with everything non-alphanumeric dropped. */
function plateTypeKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '')
}

const CANONICAL_BY_KEY: ReadonlyMap<string, string> = new Map([
  // The serialized enum values themselves plus our UI's code-form tokens collapse to the
  // same keys (e.g. "Cool Plate" and "cool_plate" -> "coolplate").
  ...BAMBU_CURR_BED_TYPE_VALUES.map((value): [string, string] => [plateTypeKey(value), value]),
  // BambuStudio's display labels, which differ from the enum value for two plates.
  ...BAMBU_BED_TYPES.map((bedType): [string, string] => [plateTypeKey(bedType.label), bedType.value])
])

/**
 * Resolve any plate-type spelling to the `curr_bed_type` value BambuStudio serializes.
 * Unknown values pass through trimmed (they most likely came from a project's existing
 * `curr_bed_type`, which is already in serialized form); null/blank stays null.
 */
export function canonicalCurrBedType(value: string | null | undefined): string | null {
  if (!value) return null
  const trimmed = value.trim()
  if (!trimmed) return null
  return CANONICAL_BY_KEY.get(plateTypeKey(trimmed)) ?? trimmed
}

/**
 * Spellings that name a known plate without being a value BambuStudio writes. Kept apart from
 * {@link canonicalCurrBedType}, which decides what a project file stores and passes these through
 * unchanged: this only widens what the printer check recognises.
 */
const PLATE_ALIASES_BY_KEY: ReadonlyMap<string, string> = new Map([
  // Our printer form offers the two halves of Studio's "Smooth PEI Plate / High Temp Plate" label separately.
  [plateTypeKey('Smooth PEI Plate'), 'High Temp Plate']
])

/** Canonical model key -> the plate type values that printer does not take. */
const REJECTED_BY_MODEL_KEY: ReadonlyMap<string, readonly string[]> = new Map(
  Object.entries(PRINTER_REJECTED_PLATE_TYPES).flatMap(([printerModel, plateTypes]): Array<[string, readonly string[]]> => {
    const key = canonicalBambuModelKey(printerModel)
    return key ? [[key, plateTypes]] : []
  })
)

/**
 * The plate types a printer does not take, as serialized `curr_bed_type` values.
 *
 * @param printerModel the printer in any spelling `canonicalBambuModelKey` reads (a model key,
 *   a display name, a preset name)
 * @returns an empty list for a printer the table does not know, which therefore rejects nothing
 */
export function printerRejectedPlateTypes(printerModel: string | null | undefined): readonly string[] {
  const key = canonicalBambuModelKey(printerModel)
  return (key && REJECTED_BY_MODEL_KEY.get(key)) || []
}

/**
 * Whether a printer does not take a plate type, in whatever spelling the plate arrives. False
 * when either side is unknown: an unrecognised plate or printer is never called unsuitable.
 */
export function isPlateTypeRejectedByPrinter(
  plateType: string | null | undefined,
  printerModel: string | null | undefined
): boolean {
  const canonical = canonicalCurrBedType(plateType)
  if (!canonical) return false
  const value = PLATE_ALIASES_BY_KEY.get(plateTypeKey(canonical)) ?? canonical
  return printerRejectedPlateTypes(printerModel).includes(value)
}
