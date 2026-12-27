#!/usr/bin/env node
/**
 * Generates BambuStudio's support-material recommendation table: which support settings suit a
 * given support material under a given model material on a given printer.
 *
 * Why generated rather than transcribed by hand:
 *
 * - The table is DATA in BambuStudio (`support_recommended_params.json`) and it moves between
 *   releases. The hand-copied predecessor of this file sat two table versions behind, still
 *   recommending the X2D tree-hybrid recipe on every printer.
 * - Entries share values through `param_sets` and `inherits`. Resolving those here, in the order
 *   Studio's loader applies them (each inherited set, then the entry's own `recommended_params`),
 *   means the app never re-implements the merge.
 * - Values are re-encoded once, into the serialized scalars the process catalogue uses (`0.2`,
 *   `1`/`0` for booleans, enum values as written).
 *
 * The run fails rather than guessing when the source stops looking like what the port in
 * `packages/shared/src/support-recommended-combinations.ts` understands: an unknown match kind,
 * an unknown param set, an entry that needs a material list and has none, or a value that is not
 * a plain number, boolean or string. Studio's own loader skips such entries with a log line; a
 * skipped entry here would read as "no recommendation", so it is fatal instead.
 *
 * Sources:
 *   resources/profiles/BBL/filament/support_recommended_params.json - the table
 *   src/libslic3r/SupportRecommendedParams.cpp - the loader this mirrors (and the matcher the
 *     shared module ports)
 *
 * Usage:
 *   node scripts/dev/generate-support-recommended-params.mjs [--src <bambustudio-src>]
 *
 * Output: packages/shared/src/generated/support-recommended-params.generated.ts
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..', '..')

const SOURCE_FILE = 'resources/profiles/BBL/filament/support_recommended_params.json'

/** Match kinds that compare against a material list; the rest test a filament property. */
const LIST_MATCH_KINDS = new Set(['name', 'type'])
const MODEL_MATCH_KINDS = new Set(['name', 'type', 'any'])
const SUPPORT_MATCH_KINDS = new Set(['name', 'type', 'soluble', 'support'])

function parseArgs(argv) {
  let src = path.join(repoRoot, 'tmp', 'bambustudio-src')
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--src') src = path.resolve(argv[++i])
  }
  return { src }
}

/** A JSON value that is a string or a list of strings, as a list (Studio's `json_string_list`). */
function stringList(value, where) {
  if (value === undefined) return []
  const list = typeof value === 'string' ? [value] : value
  if (!Array.isArray(list) || list.some((item) => typeof item !== 'string' || item === '')) {
    throw new Error(`${where} must be a non-empty string or a list of them`)
  }
  return list
}

/** One recommended value in the process catalogue's serialized form. */
function serializeParam(key, value, where) {
  if (typeof value === 'boolean') return value ? '1' : '0'
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (typeof value === 'string') return value
  throw new Error(
    `${where} sets ${key} to ${JSON.stringify(value)}. Only numbers, booleans and strings are understood; `
    + 'teach serializeParam and the shared port the new shape before regenerating.'
  )
}

/** Merge one `param_sets` block or `recommended_params` object into an entry's values. */
function mergeParams(target, params, where) {
  if (params === null || typeof params !== 'object' || Array.isArray(params)) {
    throw new Error(`${where} is not an object of settings`)
  }
  for (const [key, value] of Object.entries(params)) {
    target[key] = serializeParam(key, value, where)
  }
}

/** The table, with every entry's inherited values resolved. */
export function extractSupportRecommendedParams(src) {
  const raw = JSON.parse(readFileSync(path.join(src, SOURCE_FILE), 'utf8'))
  if (typeof raw.version !== 'string') throw new Error(`${SOURCE_FILE} has no version`)
  const paramSets = raw.param_sets ?? {}
  const entries = []

  for (const [index, combo] of (raw.combinations ?? []).entries()) {
    const where = `combinations[${index}]`
    // Studio defaults both kinds to "type" when the entry leaves them out.
    const modelMatch = combo.model_material_type ?? 'type'
    const supportMatch = combo.support_material_type ?? 'type'
    if (!MODEL_MATCH_KINDS.has(modelMatch)) throw new Error(`${where} has unknown model_material_type ${JSON.stringify(modelMatch)}`)
    if (!SUPPORT_MATCH_KINDS.has(supportMatch)) throw new Error(`${where} has unknown support_material_type ${JSON.stringify(supportMatch)}`)

    const modelMaterials = stringList(combo.model_material, `${where}.model_material`)
    const supportMaterials = stringList(combo.support_material_list, `${where}.support_material_list`)
    if (LIST_MATCH_KINDS.has(modelMatch) && modelMaterials.length === 0) throw new Error(`${where} matches the model by ${modelMatch} but lists no model_material`)
    if (LIST_MATCH_KINDS.has(supportMatch) && supportMaterials.length === 0) throw new Error(`${where} matches the support by ${supportMatch} but lists no support_material_list`)

    if (combo.priority !== undefined && !Number.isInteger(combo.priority)) throw new Error(`${where} has a non-integer priority`)
    if (combo.use_as_support_base !== undefined && typeof combo.use_as_support_base !== 'boolean') {
      throw new Error(`${where} has a non-boolean use_as_support_base`)
    }

    const params = {}
    for (const setName of stringList(combo.inherits, `${where}.inherits`)) {
      if (!Object.hasOwn(paramSets, setName)) throw new Error(`${where} inherits unknown param set ${JSON.stringify(setName)}`)
      mergeParams(params, paramSets[setName], `param_sets.${setName}`)
    }
    if (combo.recommended_params !== undefined) mergeParams(params, combo.recommended_params, `${where}.recommended_params`)
    if (Object.keys(params).length === 0) throw new Error(`${where} recommends nothing`)

    entries.push({
      modelMatch,
      // A property match needs no list; emitting one would suggest it is consulted.
      modelMaterials: LIST_MATCH_KINDS.has(modelMatch) ? modelMaterials : [],
      supportMatch,
      supportMaterials: LIST_MATCH_KINDS.has(supportMatch) ? supportMaterials : [],
      printerModels: stringList(combo.printer_models, `${where}.printer_models`),
      priority: combo.priority ?? 0,
      useAsSupportBase: combo.use_as_support_base === true,
      params
    })
  }

  if (entries.length === 0) throw new Error(`${SOURCE_FILE} produced no entries; the vendored source changed shape`)
  return { version: raw.version, entries }
}

function render({ version, entries }) {
  const printerEntries = entries.filter((entry) => entry.printerModels.length > 0).length
  return `/**
 * GENERATED FILE - DO NOT EDIT.
 *
 * Regenerate with: node scripts/dev/generate-support-recommended-params.mjs
 * Source: BambuStudio \`${SOURCE_FILE}\` (vendored at tmp/bambustudio-src)
 *
 * Table version ${version}: ${entries.length} entries (${printerEntries} for named printers, ${entries.length - printerEntries} defaults).
 * The matcher that reads these lives in \`../support-recommended-combinations.ts\`; read its header first.
 */

/** How one side of an entry is matched: against its list, or by a filament property. */
export type SupportRecommendedMatchKind = 'name' | 'type' | 'any' | 'soluble' | 'support'

/** One table entry, with the values of every param set it inherits already merged in. */
export interface SupportRecommendedParamsEntry {
  modelMatch: SupportRecommendedMatchKind
  /** Model material names or types; empty when \`modelMatch\` is \`any\`. */
  modelMaterials: readonly string[]
  supportMatch: SupportRecommendedMatchKind
  /** Support material names or types; empty when \`supportMatch\` is a property match. */
  supportMaterials: readonly string[]
  /** BambuStudio \`printer_model\` names this entry is for; empty marks a default entry. */
  printerModels: readonly string[]
  /** Higher wins. Order in the table breaks what priority and specificity leave tied. */
  priority: number
  /** The support material also suits the support base. */
  useAsSupportBase: boolean
  /** Recommended values as serialized process-config scalars. */
  params: Readonly<Record<string, string>>
}

export const SUPPORT_RECOMMENDED_PARAMS_VERSION = ${JSON.stringify(version)}

export const SUPPORT_RECOMMENDED_PARAMS: readonly SupportRecommendedParamsEntry[] = ${JSON.stringify(entries, null, 2)}
`
}

// Only when RUN, not when imported: the drift test imports `extractSupportRecommendedParams` to
// re-derive the table and compare, so importing this file must not rewrite the output.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { src } = parseArgs(process.argv.slice(2))
  const table = extractSupportRecommendedParams(src)
  const outPath = path.join(repoRoot, 'packages/shared/src/generated/support-recommended-params.generated.ts')
  mkdirSync(path.dirname(outPath), { recursive: true })
  writeFileSync(outPath, render(table))
  console.log(`Wrote ${outPath}`)
  console.log(`  table version ${table.version}, ${table.entries.length} entries`)
}
