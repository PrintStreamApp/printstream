/**
 * What switching a filament override on or off writes, with one value per nozzle type. The dialog
 * shows the first type only, so the others must not change unseen.
 *
 * BambuStudio switches one nozzle type at a time (`TabFilament`, `Tab.cpp`); with one switch for all
 * of them, each type here starts from its own printer value.
 */
const NIL = 'nil'
type OverrideValue = string | string[] | undefined

const isNil = (value: string | undefined): boolean => value === undefined || value.trim().toLowerCase() === NIL

/** One entry per nozzle type; a single value stands for all of them. */
function perType(value: OverrideValue, types: number): string[] {
  if (Array.isArray(value) && value.length === types) return [...value]
  return Array.from({ length: types }, () => (Array.isArray(value) ? value[0] : value) ?? NIL)
}

/**
 * @param current what the override holds now; types that already have a value keep it
 * @param remembered what it held when it was switched off in this dialog, if it was
 * @param printer the printer's own value per nozzle type, null where it has none
 * @param fallback for a type neither of them knows
 */
export function overrideSwitchedOn(input: {
  current: OverrideValue
  remembered: string[] | undefined
  printer: ReadonlyArray<string | null> | null
  fallback: string
  types: number
}): string[] {
  if (input.remembered) return perType(input.remembered, input.types)
  const common = input.printer?.find((value) => value !== null) ?? input.fallback
  return perType(input.current, input.types).map((value, type) => isNil(value) ? input.printer?.[type] ?? common : value)
}

/** @param preset what the preset itself holds, which is what "off" means when its first type has no value */
export function overrideSwitchedOff(preset: OverrideValue, types: number): string[] {
  const before = perType(preset, types)
  return isNil(before[0]) ? before : before.map(() => NIL)
}
