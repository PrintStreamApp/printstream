/**
 * Canonical Bambu printer model keys, name/alias resolution, and the
 * process-compatibility families: the single source of truth shared by the web
 * slice dialogs (profile matching, machine-switch warnings) and the slicer
 * service's cross-model machine-switch guard. Keys are the short model codes
 * (`H2D`, `X2D`, `P1S`, `A1MINI`, ...); aliases cover Bambu's internal device
 * codes (`N6`, `O1D`, ...) and display names ("X1 Carbon").
 */

/**
 * Canonical key -> every spelling that means it.
 *
 * The device codes (`C11`, `N1`, `BL-P001`, ...) are Bambu's own, and the authority for them is
 * BambuStudio's `resources/printers/<code>.json`, each of which states its `display_name`.
 * `bambu-model-keys.test.ts` re-derives this mapping from those files when the vendored source is
 * present, because three of them were inverted here for a long time (`C11` read as the X1C when it
 * is the P1P, and `N1`/`N2S` were swapped), which offered a P1P-named preset on an X1C.
 *
 * `A04` / `A11` / `A12` / `A1M` appear in no BambuStudio resource and cannot be verified against
 * it; they predate this note and are left alone rather than guessed at.
 */
const BAMBU_PRINTER_MODEL_ALIASES: Record<string, string[]> = {
  X1: ['X1', 'BL-P002'],
  X1C: ['X1C', 'X1 Carbon', 'BL-P001'],
  X1E: ['X1E', 'X1E Enterprise', 'C13'],
  X2D: ['X2D', 'N6'],
  P1S: ['P1S', 'C12'],
  P2S: ['P2S', 'N7'],
  P1P: ['P1P', 'C11'],
  A1: ['A1', 'A11', 'N2S'],
  A1mini: ['A1 mini', 'A1mini', 'A1M', 'A12', 'A04', 'N1'],
  A2L: ['A2L', 'N9'],
  H2D: ['H2D', 'O1D', 'BL-D001'],
  H2DPRO: ['H2D Pro', 'H2DPRO', 'O1E'],
  H2C: ['H2C', 'O1C', 'O1C2'],
  H2S: ['H2S', 'O1S'],
  H3C: ['H3C', 'N10', 'N10-V2'],
  P3C: ['P3C', 'N11', 'N11-V2']
}

export const KNOWN_BAMBU_PRINTER_MODEL_KEYS = Object.freeze(Object.keys(BAMBU_PRINTER_MODEL_ALIASES))

export function resolveBambuPrinterModelAliases(model: string): string[] {
  return BAMBU_PRINTER_MODEL_ALIASES[model] ?? [normalizeBambuStudioPrinterModelOption(model)]
}

export function normalizeBambuStudioPrinterModelOption(value: string): string {
  const trimmed = value.trim()
  const key = trimmed.toUpperCase()
  // Same authority as BAMBU_PRINTER_MODEL_ALIASES above; keep the two in step.
  const mapped: Record<string, string> = {
    A04: 'A1 mini',
    A1M: 'A1 mini',
    A11: 'A1',
    A12: 'A1 mini',
    N1: 'A1 mini',
    N2S: 'A1',
    N9: 'A2L',
    C11: 'P1P',
    C12: 'P1S',
    C13: 'X1E',
    N6: 'X2D',
    N7: 'P2S',
    'BL-P001': 'X1C',
    'BL-P002': 'X1',
    O1D: 'H2D',
    O1E: 'H2D Pro',
    O1S: 'H2S',
    'BL-D001': 'H2D',
    O1C: 'H2C',
    O1C2: 'H2C',
    N10: 'H3C',
    'N10-V2': 'H3C',
    N11: 'P3C',
    'N11-V2': 'P3C'
  }
  return mapped[key] ?? trimmed.replace(/^Bambu\s+Lab\s+/i, '').replace(/\s+/g, ' ').trim()
}

/**
 * Resolves a printer name, model string, or BambuStudio value (string or the
 * first entry of a serialized string array) to its canonical Bambu model key:
 * the `printerModelSchema` enum form (`H2D`, `H2DPRO`, `X1C`, `A1mini`, ...),
 * so the result round-trips through every API that validates a PrinterModel
 * (e.g. the editor's bed override). Returns null for non-Bambu printers or
 * values that do not resolve to a known Bambu model. Order matters: more
 * specific variants (e.g. H2D Pro, X1C) are checked before their prefixes
 * (H2D, X1) so they stay distinct.
 */
export function canonicalBambuModelKey(value: unknown): string | null {
  const normalized = typeof value === 'string'
    ? value.trim().toUpperCase()
    : Array.isArray(value)
      ? String(value[0] ?? '').trim().toUpperCase()
      : ''

  if (!normalized || normalized === 'UNKNOWN') return null
  if (normalized.includes('H2D PRO') || normalized.includes('H2DPRO') || normalized.includes('H2DP')) return 'H2DPRO'
  if (normalized.includes('H2D')) return 'H2D'
  if (normalized.includes('H2C')) return 'H2C'
  if (normalized.includes('H2S')) return 'H2S'
  if (normalized.includes('H3C')) return 'H3C'
  if (normalized.includes('P3C')) return 'P3C'
  if (normalized.includes('X2D')) return 'X2D'
  if (normalized.includes('P2S')) return 'P2S'
  if (normalized.includes('X1E')) return 'X1E'
  if (normalized.includes('X1 CARBON') || normalized.includes('X1C')) return 'X1C'
  if (normalized.includes('P1S')) return 'P1S'
  if (normalized.includes('P1P')) return 'P1P'
  if (normalized.includes('A2L')) return 'A2L'
  if (normalized.includes('A1 MINI') || normalized.includes('A1M')) return 'A1mini'
  // Word-boundary matches: real values include "BAMBU LAB A1" / "BAMBU LAB X1"
  // (no trailing space), which a bare `includes(' A1 ')` misses, and a
  // substring test would wrongly catch X1C/A1M, so those are checked above.
  if (/(^|[^A-Z0-9])A1($|[^A-Z0-9])/.test(normalized)) return 'A1'
  if (/(^|[^A-Z0-9])X1($|[^A-Z0-9])/.test(normalized)) return 'X1'
  return null
}

// Bambu groups the X1C-class 0.4mm machines as mutually process-compatible:
// BambuStudio's X1C process presets list X1 Carbon, X1, X1E, and P1S together,
// and PrintStream additionally treats P1P as part of this family.
const COMPATIBLE_BAMBU_MODEL_FAMILIES: readonly ReadonlySet<string>[] = [
  new Set(['X1', 'X1C', 'X1E', 'P1S', 'P1P'])
]

/**
 * Reports whether two canonical Bambu model keys are process-compatible. Two
 * keys are compatible when either side is unknown (non-Bambu or unresolved, so
 * we do not over-filter), when they are identical, or when they belong to the
 * same compatibility family. Distinct models that merely share a name prefix
 * (e.g. `H2D` and `H2DPRO`) are NOT compatible.
 */
export function bambuModelKeysAreCompatible(left: string | null, right: string | null): boolean {
  if (!left || !right) return true
  if (left === right) return true
  return COMPATIBLE_BAMBU_MODEL_FAMILIES.some((family) => family.has(left) && family.has(right))
}
