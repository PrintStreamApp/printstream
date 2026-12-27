#!/usr/bin/env node
/**
 * Generates BambuStudio's plate types and, for each Bambu printer, the plate types it does not
 * take.
 *
 * Why generated rather than hand-written:
 *
 * - Both are DATA in BambuStudio. The plate types are the `curr_bed_type` enum; the exclusions
 *   are `not_support_bed_type` in each printer's machine model file. A new printer arrives with
 *   its own list (the H3C and P3C do not take the Cool Plate or the Smooth PEI plate), and a
 *   hand-kept copy would go on offering every plate on every printer, which is what this replaces.
 * - The exclusions are written as the plate's DISPLAY label ("Smooth PEI Plate / High Temp
 *   Plate"), not the value a project stores ("High Temp Plate"). Resolving label to value here,
 *   against Studio's own enum, means an unknown label fails the run instead of silently
 *   excluding nothing.
 *
 * Only Bambu's own printers are read. The third-party machine files Studio ships exclude nothing
 * but the 3D Effect Plate, which no picker offers, so they would add rows and no behaviour.
 *
 * Sources:
 *   src/libslic3r/PrintConfig.cpp - the `curr_bed_type` enum values and labels
 *   resources/profiles/BBL.json - the list of Bambu machine model files
 *   resources/profiles/BBL/machine/<model>.json - `not_support_bed_type`
 *   src/libslic3r/PresetBundle.cpp - how Studio parses the field (a `;` separated list)
 *
 * Usage:
 *   node scripts/dev/generate-printer-rejected-plate-types.mjs [--src <bambustudio-src>]
 *
 * Output: packages/shared/src/generated/printer-rejected-plate-types.generated.ts
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..', '..')

function parseArgs(argv) {
  let src = path.join(repoRoot, 'tmp', 'bambustudio-src')
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--src') src = path.resolve(argv[++i])
  }
  return { src }
}

/** Every string a `def->enum_<field>.emplace_back(...)` line adds, in order. */
function enumStrings(block, field) {
  const pattern = new RegExp(`enum_${field}\\.emplace_back\\((?:L\\()?"([^"]*)"\\)?\\)`, 'g')
  return [...block.matchAll(pattern)].map((match) => match[1])
}

/** The `curr_bed_type` enum: each stored value with the label Studio shows for it, in order. */
export function extractBedTypes(src) {
  const source = readFileSync(path.join(src, 'src', 'libslic3r', 'PrintConfig.cpp'), 'utf8')
  const start = source.indexOf('this->add("curr_bed_type"')
  if (start === -1) throw new Error('PrintConfig.cpp no longer defines curr_bed_type')
  // The definition runs up to the next option's `this->add(`.
  const end = source.indexOf('this->add(', start + 1)
  const block = source.slice(start, end === -1 ? undefined : end)

  const values = enumStrings(block, 'values')
  const labels = enumStrings(block, 'labels')
  if (values.length === 0 || values.length !== labels.length) {
    throw new Error(`curr_bed_type has ${values.length} values and ${labels.length} labels; the vendored source changed shape`)
  }
  return values.map((value, index) => ({ value, label: labels[index] }))
}

/** Studio's `;` separated list. Quoted items are legal there and unused; refuse rather than misread one. */
function splitList(field, where) {
  if (field.includes('"')) throw new Error(`${where} uses quoting, which this generator does not parse`)
  return field.split(';').map((item) => item.trim()).filter(Boolean)
}

/** Each Bambu printer model name with the stored plate type values it does not take. */
export function extractPrinterRejectedPlateTypes(src) {
  const bedTypes = extractBedTypes(src)
  const valueByLabel = new Map(bedTypes.map((bedType) => [bedType.label, bedType.value]))
  const profiles = path.join(src, 'resources', 'profiles')
  const vendor = JSON.parse(readFileSync(path.join(profiles, 'BBL.json'), 'utf8'))
  const rejectedByPrinter = {}

  for (const listed of vendor.machine_model_list ?? []) {
    const model = JSON.parse(readFileSync(path.join(profiles, 'BBL', listed.sub_path), 'utf8'))
    if (typeof model.name !== 'string' || !model.name) throw new Error(`${listed.sub_path} has no name`)

    const where = `${listed.sub_path} not_support_bed_type`
    rejectedByPrinter[model.name] = splitList(model.not_support_bed_type ?? '', where).map((label) => {
      const value = valueByLabel.get(label)
      if (!value) {
        throw new Error(
          `${where} names ${JSON.stringify(label)}, which is not a curr_bed_type label. `
          + 'A plate that resolves to nothing would stay on offer, so this is fatal.'
        )
      }
      return value
    })
  }

  if (Object.keys(rejectedByPrinter).length === 0) throw new Error('BBL.json lists no machine models; the vendored source changed shape')
  return { bedTypes, rejectedByPrinter }
}

function render({ bedTypes, rejectedByPrinter }) {
  return `/**
 * GENERATED FILE - DO NOT EDIT.
 *
 * Regenerate with: node scripts/dev/generate-printer-rejected-plate-types.mjs
 * Source: BambuStudio \`src/libslic3r/PrintConfig.cpp\` (\`curr_bed_type\`) and
 * \`resources/profiles/BBL/machine/<model>.json\` (\`not_support_bed_type\`), vendored at tmp/bambustudio-src
 *
 * ${bedTypes.length} plate types, ${Object.keys(rejectedByPrinter).length} printers.
 * Read through \`../plate-types.ts\`, which owns the spelling and printer-name matching.
 */

/** Every plate type BambuStudio knows: the value a project stores and the label Studio shows. */
export const BAMBU_BED_TYPES: ReadonlyArray<{ readonly value: string; readonly label: string }> = ${JSON.stringify(bedTypes, null, 2)}

/** BambuStudio \`printer_model\` name -> the stored plate type values that printer does not take. */
export const PRINTER_REJECTED_PLATE_TYPES: Readonly<Record<string, readonly string[]>> = ${JSON.stringify(rejectedByPrinter, null, 2)}
`
}

// Only when RUN, not when imported: `plate-types.test.ts` imports the extractor to re-derive the
// table and compare, so importing this file must not rewrite the output.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { src } = parseArgs(process.argv.slice(2))
  const table = extractPrinterRejectedPlateTypes(src)
  const outPath = path.join(repoRoot, 'packages/shared/src/generated/printer-rejected-plate-types.generated.ts')
  mkdirSync(path.dirname(outPath), { recursive: true })
  writeFileSync(outPath, render(table))
  console.log(`Wrote ${outPath}`)
  console.log(`  plate types: ${table.bedTypes.length}, printers: ${Object.keys(table.rejectedByPrinter).length}`)
}
