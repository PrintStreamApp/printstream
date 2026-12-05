/**
 * Per-nozzle process columns: comparing them, and carrying a value across a printer switch.
 *
 * Projects store the process columns they use; installed presets can contain more nozzle/flow
 * variants. Two rules live here, deliberately different:
 *  - COMPARING two configs (`alignProcessConfigToLayout`) matches BOTH extruder id and variant
 *    name, because a repeated name alone is ambiguous on dual-nozzle printers. Unknown or
 *    malformed layouts stay untouched, so a comparison cannot hide an unproven difference.
 *  - CARRYING an override onto another printer (`layProcessOverrideOnto`) follows Bambu Studio's
 *    transfer: by variant name, to every matching column (see `transferColumns`).
 */
import { isPrintVariantOption } from './variant-options.js'

const ID_KEY = 'print_extruder_id'
const VARIANT_KEY = 'print_extruder_variant'

/** Read a complete, unambiguous layout; missing identity is not permission to infer from width. */
function layoutKeys(config: Record<string, unknown>): string[] | null {
  const ids = config[ID_KEY]
  const variants = config[VARIANT_KEY]
  if (!Array.isArray(ids) || !Array.isArray(variants) || ids.length === 0 || ids.length !== variants.length) {
    return null
  }
  const completeIds = ids.every((value) => typeof value === 'string' && value.length > 0)
  const completeVariants = variants.every((value) => typeof value === 'string' && value.length > 0)
  if (!completeIds || !completeVariants) {
    return null
  }
  const keys = ids.map((id, index) => JSON.stringify([id, variants[index]]))
  return new Set(keys).size === keys.length ? keys : null
}

/**
 * Locate destination columns by exact nozzle/variant identity. Null means the layout is invalid;
 * a -1 entry means a valid destination column is absent in the source. Comparisons reject either
 * uncertainty, while a machine retarget can apply its explicit new-variant fallback policy.
 */
export function processVariantColumnIndices(config: Record<string, unknown>, reference: Record<string, unknown>): number[] | null {
  const source = layoutKeys(config)
  const target = layoutKeys(reference)
  if (!source || !target) return null
  return target.map((key) => source.indexOf(key))
}

/**
 * Project `config` onto `reference`'s declared process columns without mutating either input.
 * Only native process-variant options move. Scalar values retain their broadcast semantics, and
 * unrelated vectors retain their order and width. Every destination column must have an exact
 * source match; otherwise return the original config, leaving uncertainty visible to callers.
 */
export function alignProcessConfigToLayout<T extends Record<string, unknown>>(config: T, reference: Record<string, unknown>): T {
  const columns = processVariantColumnIndices(config, reference)
  if (!columns || columns.some((column) => column < 0)) return config
  const sourceLength = (config[ID_KEY] as string[]).length
  if (sourceLength === columns.length && columns.every((column, index) => column === index)) return config

  const aligned: Record<string, unknown> = { ...config }
  for (const [key, value] of Object.entries(config)) {
    if (key === ID_KEY || key === VARIANT_KEY || !isPrintVariantOption(key) || !Array.isArray(value)) {
      continue
    }
    if (value.length === sourceLength) {
      aligned[key] = columns.map((column) => value[column])
    } else if (value.length === 1) {
      aligned[key] = columns.map(() => value[0])
    }
  }
  aligned[ID_KEY] = [...reference[ID_KEY] as string[]]
  aligned[VARIANT_KEY] = [...reference[VARIANT_KEY] as string[]]
  return aligned as T
}

/** The pair that names a record's process columns: `print_extruder_variant` + `print_extruder_id`. */
export interface ProcessVariantLayout {
  print_extruder_variant: string[]
  print_extruder_id: string[]
  /**
   * The source printer's main extruder (1-based), which Bambu Studio's transfer prefers when two
   * columns share a variant name but hold different values. Absent on single-extruder printers.
   */
  master_extruder_id?: string
}

/** A record's process column layout, or null when it declares none or a malformed one. */
export function readProcessVariantLayout(record: Record<string, unknown>): ProcessVariantLayout | null {
  if (!layoutKeys(record)) return null
  const master = Array.isArray(record.master_extruder_id) ? record.master_extruder_id[0] : record.master_extruder_id
  return {
    print_extruder_variant: [...record[VARIANT_KEY] as string[]],
    print_extruder_id: [...record[ID_KEY] as string[]],
    ...(typeof master === 'string' && /^\d+$/.test(master) ? { master_extruder_id: master } : {})
  }
}

/**
 * For each of `target`'s process columns, the authored column whose value it should take, or -1
 * to keep the target's own (preset) value.
 *
 * Mirrors Bambu Studio's `Tab::remap_variant_cache` (src/slic3r/GUI/Tab.cpp): a value is copied
 * to EVERY destination column whose variant name matches, whichever extruder it sits on, so a
 * single-nozzle wall speed reaches both direct-drive nozzles of an H2D. Where the source repeats a
 * variant name with DIFFERENT values (a dual-nozzle source tuned per nozzle), Studio's
 * `best_source_idx` takes the master extruder's: the later column when `master_extruder_id` is
 * above 1, else the earlier. Null when either layout is incomplete or ambiguous.
 */
function transferColumns(authoredLayout: ProcessVariantLayout, target: Record<string, unknown>, value: readonly string[]): number[] | null {
  if (!layoutKeys(authoredLayout as unknown as Record<string, unknown>) || !layoutKeys(target)) return null
  const sourceVariants = authoredLayout.print_extruder_variant
  const masterAfterFirst = Number.parseInt(authoredLayout.master_extruder_id ?? '1', 10) > 1
  return (target[VARIANT_KEY] as string[]).map((variant) => {
    const candidates = sourceVariants.flatMap((name, column) => (name === variant ? [column] : []))
    if (candidates.length === 0) return -1
    const agree = candidates.every((column) => value[column] === value[candidates[0]!])
    if (agree || !masterAfterFirst) return candidates[0]!
    return candidates[candidates.length - 1]!
  })
}

/**
 * Lay a process OVERRIDE onto `target`'s columns, given the layout it was authored against.
 *
 * Why: an override is carried from the project's old process onto a new machine's preset, and
 * written verbatim it kept the OLD machine's width. An X1C wall speed `["150","350"]` (DD Standard,
 * DD High Flow) over an X2D's six columns left the Bowden nozzle's columns out of range, and the
 * engine's `get_at` read 150 there instead of the preset's 50. Bambu Studio transfers a variant edit
 * by variant name to every matching column (`Tab.cpp` `remap_variant_cache`), and a column it
 * cannot match keeps the new preset's value; this does the same (see `transferColumns`).
 *
 * @param value the override vector
 * @param authoredLayout the layout `value` was written against; null when unknown
 * @param target the record being written, already carrying the FINAL layout and the preset's values
 * @param key the option, to read the preset's value for an unmatched column
 * @returns the vector to write, or `value` unchanged when it already fits or nothing can be decided
 */
export function layProcessOverrideOnto(
  value: string[],
  authoredLayout: ProcessVariantLayout | null,
  target: Record<string, unknown>,
  key: string
): string[] {
  const targetLayout = layoutKeys(target)
  if (!isPrintVariantOption(key) || !targetLayout) return value
  // Same width is only "already fits" when the columns are the SAME columns. An H2D vector (4
  // columns at 0.2 mm) written verbatim onto an X2D (also 4) put the left nozzle's direct-drive
  // speeds on the Bowden columns; an X1C High Flow value landed on an A2L's TPU column.
  const describesValue = authoredLayout != null && authoredLayout.print_extruder_id.length === value.length
  if (value.length === targetLayout.length && (!describesValue || sameLayout(authoredLayout, targetLayout))) return value
  const presetValue = target[key]
  const presetColumn = (row: number): string | undefined => {
    if (Array.isArray(presetValue)) {
      const entry = presetValue[row] ?? presetValue[0]
      return typeof entry === 'string' ? entry : undefined
    }
    return typeof presetValue === 'string' ? presetValue : undefined
  }

  // Known authoring layout of the same width: transfer by variant name, as Studio does.
  if (authoredLayout && authoredLayout.print_extruder_id.length === value.length) {
    const columns = transferColumns(authoredLayout, target, value)
    if (columns) {
      return columns.map((column, row) => (column >= 0 ? value[column] : presetColumn(row)) ?? value[0] ?? '')
    }
  }
  // A single value from an unknown layout is the engine's own broadcast form: keep it.
  if (value.length === 1) return value
  // Unknown layout, wrong width: keep the columns it does have positionally and let the preset
  // supply the rest, rather than leave the tail for the engine to read out of range.
  return targetLayout.map((_key, row) => (row < value.length ? value[row] : presetColumn(row)) ?? value[0] ?? '')
}

/** Whether a layout names exactly the target's columns, in the same order. */
function sameLayout(layout: ProcessVariantLayout, targetKeys: readonly string[]): boolean {
  const keys = layoutKeys(layout as unknown as Record<string, unknown>)
  return keys != null && keys.length === targetKeys.length && keys.every((key, index) => key === targetKeys[index])
}

/**
 * Whether a prepared project wrote a process override the way the browser's bake does.
 *
 * The bake writes an override verbatim, except a per-variant vector, which it lays onto the final
 * printer's nozzle columns by variant name with {@link layProcessOverrideOnto}, as Bambu
 * Studio does. A checker that expects the authored vector verbatim therefore refuses every tuned
 * speed carried onto a printer with a different layout (a P-series wall speed sliced for an X2D).
 * This redoes the same transfer against the written record: matched columns must hold the
 * override, and unmatched columns read the record's own (preset) value, which is exactly what the
 * transfer keeps there.
 *
 * @param written the prepared project's settings, carrying the final layout
 * @param key the overridden option
 * @param expected the override as the user authored it
 * @param authoredLayout the layout `expected` was authored against; null when unknown
 */
export function processOverrideWasWritten(
  written: Record<string, unknown>,
  key: string,
  expected: string | string[],
  authoredLayout: ProcessVariantLayout | null
): boolean {
  const actual = written[key]
  if (typeof expected === 'string') return actual === expected
  if (!isStringArray(actual)) return false
  // Whatever was selected, a per-nozzle vector the engine cannot index is never a valid write: it
  // must be one broadcast value or exactly one per declared column.
  const columns = layoutKeys(written)
  if (isPrintVariantOption(key) && columns && actual.length !== 1 && actual.length !== columns.length) return false
  if (sameStrings(actual, expected)) return true
  // A supplied layout must actually carry the override somewhere. Without this, a layout sharing
  // no variant with the written record maps every column to the record's own value, and any file
  // would pass.
  if (authoredLayout && authoredLayout.print_extruder_id.length === expected.length) {
    const columns = transferColumns(authoredLayout, written, expected)
    if (columns && columns.every((column) => column < 0)) return false
  }
  return sameStrings(actual, layProcessOverrideOnto(expected, authoredLayout, written, key))
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string')
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

/**
 * The process nozzle layout declared by a raw `project_settings.config`, or null when the text is
 * absent, unreadable, or declares no complete layout. For callers that hold a source project's
 * bytes and must say which layout its process overrides were authored against.
 */
export function readProcessVariantLayoutFromJson(projectSettingsJson: string | null | undefined): ProcessVariantLayout | null {
  if (!projectSettingsJson) return null
  try {
    const parsed = JSON.parse(projectSettingsJson) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return readProcessVariantLayout(parsed as Record<string, unknown>)
  } catch {
    return null
  }
}
