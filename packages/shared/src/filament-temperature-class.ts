/**
 * Which filament types run hot and which run cool, and so which must not share a plate.
 *
 * The single owner of BambuStudio's three lists (`resources/info/filament_info.json` 1.0.0.4). It
 * decides what Arrange all plates keeps apart, and what the editor and a slice result warn about.
 * `filament-temperature-class.test.ts` compares the lists with the vendored source when it is there.
 *
 * BambuStudio up to 2.8.2.61 refused to slice a plate that mixes the two. 2.9.2.65 slices it without
 * a word, so PrintStream warns instead. It never blocks: people do mix them on purpose.
 */

/** Needs a hot chamber and bed. */
const HIGH_TEMPERATURE_TYPES: ReadonlySet<string> = new Set([
  'ABS', 'ASA', 'ASA-CF', 'PC', 'PA', 'PA-CF', 'PA-GF', 'PA6-CF', 'PET-CF', 'PPS', 'PPS-CF',
  'PPA-CF', 'PPA-GF', 'ABS-GF', 'ASA-AERO'
])

/** Softens in a hot chamber. */
const LOW_TEMPERATURE_TYPES: ReadonlySet<string> = new Set([
  'PLA', 'TPU', 'TPU-AMS', 'PLA-CF', 'PLA-AERO', 'PVA', 'BVOH', 'PCTG', 'PETG', 'PETG-CF'
])

/** Goes with both. No rule needs these; they are only recognised. */
const EITHER_TEMPERATURE_TYPES: ReadonlySet<string> = new Set(['HIPS', 'PE', 'PP', 'EVA', 'PE-CF', 'PP-CF', 'PP-GF', 'PHA'])

/** The lists themselves, for the test that compares them with BambuStudio's. */
export const FILAMENT_TEMPERATURE_TYPES = {
  high: HIGH_TEMPERATURE_TYPES,
  low: LOW_TEMPERATURE_TYPES,
  either: EITHER_TEMPERATURE_TYPES
} as const

/**
 * Whether a name is exactly a filament type BambuStudio classifies, not a product name. Lets a
 * caller holding two names for a filament tell which one is the type.
 */
export function isClassifiedFilamentType(name: string): boolean {
  return HIGH_TEMPERATURE_TYPES.has(name) || LOW_TEMPERATURE_TYPES.has(name) || EITHER_TEMPERATURE_TYPES.has(name)
}

/**
 * The classified type behind a name a slice result or project can hold: "PLA-S" (support) and
 * "PLA-BASIC", "PLA-MATTE" or "PETG-HF" (grades BambuStudio writes into a sliced file) are the plain
 * material here, because a grade does not change how hot it runs. A type that has its own entry
 * ("PLA-CF") stays itself. A name with no classified type in it comes back whole, upper-cased.
 */
function classifiedFilamentType(name: string): string {
  const type = name.trim().toUpperCase()

  for (let base = type; base; base = base.replace(/(^|[- ])[^- ]*$/, '')) {
    if (isClassifiedFilamentType(base)) return base
  }

  return type
}

/** Whether a filament type needs a hot chamber and bed, such as ABS or PC. Reads grades and supports too. */
export function isHighTemperatureFilamentType(type: string): boolean {
  return HIGH_TEMPERATURE_TYPES.has(classifiedFilamentType(type))
}

/** Whether a filament type softens in a hot chamber, such as PLA or PETG. Reads grades and supports too. */
export function isLowTemperatureFilamentType(type: string): boolean {
  return LOW_TEMPERATURE_TYPES.has(classifiedFilamentType(type))
}

/**
 * The materials that clash on one plate because some run hot and others cool: the cool ones first,
 * each once. Empty when they can print together.
 *
 * Judges and returns each material by its {@link classifiedFilamentType}, as BambuStudio judges a
 * support filament by its base material. A type in no list clashes with nothing.
 */
export function clashingTemperatureTypes(types: Iterable<string>): string[] {
  const baseTypes = [...new Set([...types].map(classifiedFilamentType))]
  const low = baseTypes.filter(isLowTemperatureFilamentType)
  const high = baseTypes.filter(isHighTemperatureFilamentType)
  return low.length > 0 && high.length > 0 ? [...low, ...high] : []
}
