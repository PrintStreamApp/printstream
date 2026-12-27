import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { canonicalBambuModelKey, KNOWN_BAMBU_PRINTER_MODEL_KEYS } from './bambu-model-keys.js'
import { BAMBU_BED_TYPES, PRINTER_REJECTED_PLATE_TYPES } from './generated/printer-rejected-plate-types.generated.js'
import { canonicalCurrBedType, isPlateTypeRejectedByPrinter, printerRejectedPlateTypes } from './plate-types.js'

test('canonicalCurrBedType maps code-form tokens and labels onto the serialized enum values', () => {
  // Code-form tokens the web UI circulates.
  assert.equal(canonicalCurrBedType('textured_pei_plate'), 'Textured PEI Plate')
  assert.equal(canonicalCurrBedType('cool_plate'), 'Cool Plate')
  assert.equal(canonicalCurrBedType('supertack_plate'), 'Supertack Plate')
  // Already-serialized values pass through unchanged.
  assert.equal(canonicalCurrBedType('High Temp Plate'), 'High Temp Plate')
  // BambuStudio display labels that differ from the enum value.
  assert.equal(canonicalCurrBedType('Smooth PEI Plate / High Temp Plate'), 'High Temp Plate')
  assert.equal(canonicalCurrBedType('Bambu Cool Plate SuperTack'), 'Supertack Plate')
})

test('canonicalCurrBedType passes unknown values through trimmed and blanks through as null', () => {
  assert.equal(canonicalCurrBedType('  Default Plate  '), 'Default Plate')
  assert.equal(canonicalCurrBedType(''), null)
  assert.equal(canonicalCurrBedType('   '), null)
  assert.equal(canonicalCurrBedType(null), null)
  assert.equal(canonicalCurrBedType(undefined), null)
})

test('3D Effect Plate is a recognised stored value in every spelling', () => {
  assert.equal(canonicalCurrBedType('3D Effect Plate'), '3D Effect Plate')
  assert.equal(canonicalCurrBedType('3d_effect_plate'), '3D Effect Plate')
  assert.equal(canonicalCurrBedType('3d effect plate'), '3D Effect Plate')
})

test('a printer rejects the plates its machine model file lists', () => {
  for (const printer of ['H3C', 'P3C', 'H2C', 'Bambu Lab H3C', 'Bambu Lab P3C 0.4 nozzle']) {
    assert.equal(isPlateTypeRejectedByPrinter('cool_plate', printer), true, printer)
    assert.equal(isPlateTypeRejectedByPrinter('High Temp Plate', printer), true, printer)
    assert.equal(isPlateTypeRejectedByPrinter('textured_pei_plate', printer), false, printer)
    assert.equal(isPlateTypeRejectedByPrinter('engineering_plate', printer), false, printer)
    assert.equal(isPlateTypeRejectedByPrinter('Supertack Plate', printer), false, printer)
  }
  assert.equal(isPlateTypeRejectedByPrinter('Cool Plate', 'H2D'), true)
  assert.equal(isPlateTypeRejectedByPrinter('high_temp_plate', 'H2D'), false)
  assert.equal(isPlateTypeRejectedByPrinter('Engineering Plate', 'A1 mini'), true)
  assert.equal(isPlateTypeRejectedByPrinter('Engineering Plate', 'A1'), false)
  assert.equal(isPlateTypeRejectedByPrinter('Cool Plate', 'X1C'), false)
})

test('the Smooth PEI spellings are the High Temp Plate to the printer check', () => {
  for (const plate of ['Smooth PEI Plate', 'smooth_pei_plate', 'Smooth PEI Plate / High Temp Plate']) {
    assert.equal(isPlateTypeRejectedByPrinter(plate, 'P3C'), true, plate)
    assert.equal(isPlateTypeRejectedByPrinter(plate, 'P1S'), false, plate)
  }
  // The check widens what it recognises; what a project file stores is unchanged.
  assert.equal(canonicalCurrBedType('Smooth PEI Plate'), 'Smooth PEI Plate')
})

test('no Bambu printer takes the 3D Effect Plate', () => {
  for (const printer of KNOWN_BAMBU_PRINTER_MODEL_KEYS) {
    assert.equal(isPlateTypeRejectedByPrinter('3D Effect Plate', printer), true, printer)
  }
})

test('an unknown printer or plate is never called unsuitable', () => {
  for (const printer of [null, undefined, '', 'unknown', 'Voron 2.4', 'Creality K1']) {
    assert.deepEqual(printerRejectedPlateTypes(printer), [], String(printer))
    assert.equal(isPlateTypeRejectedByPrinter('Cool Plate', printer), false, String(printer))
  }
  assert.equal(isPlateTypeRejectedByPrinter('Garolite Sheet', 'H3C'), false)
  assert.equal(isPlateTypeRejectedByPrinter(null, 'H3C'), false)
  assert.equal(isPlateTypeRejectedByPrinter('', 'H3C'), false)
})

test('every printer in the generated table is one we can recognise, and every known printer is in it', () => {
  // A name that resolves to no model key would drop out of the lookup and reject nothing.
  const keys = Object.keys(PRINTER_REJECTED_PLATE_TYPES).map((printer) => {
    const key = canonicalBambuModelKey(printer)
    assert.ok(key, `${printer} resolves to no printer model key`)
    return key
  })
  assert.equal(new Set(keys).size, keys.length, 'two printers resolve to the same model key')
  assert.deepEqual([...keys].sort(), [...KNOWN_BAMBU_PRINTER_MODEL_KEYS].sort())
})

test('every rejected plate is a value of the plate type enum', () => {
  const values = BAMBU_BED_TYPES.map((bedType) => bedType.value)
  for (const [printer, plateTypes] of Object.entries(PRINTER_REJECTED_PLATE_TYPES)) {
    for (const plateType of plateTypes) assert.ok(values.includes(plateType), `${printer} rejects unknown plate ${plateType}`)
  }
})

/** Walk up to the workspace root (the directory holding `packages/` and `apps/`). */
function findWorkspaceRoot(): string | null {
  let dir = dirname(fileURLToPath(import.meta.url))
  for (let depth = 0; depth < 8; depth += 1) {
    if (existsSync(join(dir, 'packages')) && existsSync(join(dir, 'apps'))) return dir
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return null
}

/**
 * Guards the generated table against vendor drift, the same way `filament-blacklist.test.ts`
 * guards its rules: re-derive from the vendored source and require an exact match. Skips when
 * `tmp/bambustudio-src` is absent, which makes it a ratchet for whoever bumps the vendored source.
 */
test('the generated plate types still match the vendored BambuStudio source', async (t) => {
  const root = findWorkspaceRoot()
  const src = root ? join(root, 'tmp', 'bambustudio-src') : null
  if (!src || !existsSync(join(src, 'resources/profiles/BBL.json'))) {
    t.skip('vendored BambuStudio source not present')
    return
  }
  const { extractPrinterRejectedPlateTypes } = await import(
    join(root!, 'scripts/dev/generate-printer-rejected-plate-types.mjs')
  ) as { extractPrinterRejectedPlateTypes: (src: string) => { bedTypes: unknown; rejectedByPrinter: unknown } }
  const derived = extractPrinterRejectedPlateTypes(src)
  const message = 'Re-run scripts/dev/generate-printer-rejected-plate-types.mjs: BambuStudio changed its plate types'
  assert.deepEqual(JSON.parse(JSON.stringify(BAMBU_BED_TYPES)), JSON.parse(JSON.stringify(derived.bedTypes)), message)
  assert.deepEqual(JSON.parse(JSON.stringify(PRINTER_REJECTED_PLATE_TYPES)), JSON.parse(JSON.stringify(derived.rejectedByPrinter)), message)
})
