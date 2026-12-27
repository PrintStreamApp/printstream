import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { canonicalBambuModelKey } from './bambu-model-keys.js'
import { processSettingsCatalog } from './generated/process-settings.generated.js'
import {
  SUPPORT_RECOMMENDED_PARAMS,
  SUPPORT_RECOMMENDED_PARAMS_VERSION
} from './generated/support-recommended-params.generated.js'
import {
  evaluateSupportMaterialCombination,
  evaluateSupportMaterialCombinationForModels,
  supportCombinationChanges,
  type SupportMaterialProperties
} from './support-recommended-combinations.js'

/** A material by type, optionally named or flagged. */
function material(type: string, extra: Partial<SupportMaterialProperties> = {}): SupportMaterialProperties {
  return { name: null, type, soluble: false, support: false, ...extra }
}

const SUPPORT_FOR_PLA_PETG = material('PLA', { name: 'Bambu Support For PLA/PETG', support: true })

test('a printer entry wins over the default entry for the same pair', () => {
  const onH3c = evaluateSupportMaterialCombination(SUPPORT_FOR_PLA_PETG, material('PETG'), 'H3C')
  assert.deepEqual(onH3c?.entry.printerModels, ['Bambu Lab H3C', 'Bambu Lab H2D'])
  assert.equal(onH3c?.entry.params.support_interface_speed, '20')

  const elsewhere = evaluateSupportMaterialCombination(SUPPORT_FOR_PLA_PETG, material('PETG'), 'P1S')
  // Its type is PLA, so the default "PLA under PETG" entry outranks "any support material" on specificity.
  assert.deepEqual(elsewhere?.entry.printerModels, [])
  assert.equal(elsewhere?.entry.supportMatch, 'type')
  assert.equal(elsewhere?.entry.params.support_interface_speed, undefined)

  const underAbs = evaluateSupportMaterialCombination(SUPPORT_FOR_PLA_PETG, material('ABS'), 'P1S')
  assert.equal(underAbs?.entry.supportMatch, 'support')
})

test('printers match exactly: an H2D Pro does not take the H2D entry', () => {
  const onH2d = evaluateSupportMaterialCombination(SUPPORT_FOR_PLA_PETG, material('PETG'), 'Bambu Lab H2D')
  assert.equal(onH2d?.entry.params.support_interface_speed, '20')

  const onH2dPro = evaluateSupportMaterialCombination(SUPPORT_FOR_PLA_PETG, material('PETG'), 'Bambu Lab H2D Pro')
  assert.deepEqual(onH2dPro?.entry.printerModels, [])
})

test('the X2D tree-hybrid recipe is offered on the X2D only', () => {
  const onX2d = evaluateSupportMaterialCombination(material('PETG'), material('PLA'), 'X2D')
  assert.equal(onX2d?.entry.params.support_style, 'tree_hybrid')
  assert.equal(onX2d?.entry.params.support_interface_speed, '50')

  const onP1s = evaluateSupportMaterialCombination(material('PETG'), material('PLA'), 'P1S')
  assert.equal(onP1s?.entry.params.support_style, undefined)
  assert.equal(onP1s?.zeroTop, true)
})

test('an unknown or missing printer gets the default entries', () => {
  for (const printer of [null, undefined, '', 'Voron 2.4']) {
    const result = evaluateSupportMaterialCombination(material('PVA', { soluble: true }), material('ABS'), printer)
    assert.deepEqual(result?.entry.printerModels, [], String(printer))
  }
})

test('the more specific match wins a priority tie', () => {
  // PVA is both the type-listed PVA entry and "any soluble", at the same priority: type beats property.
  const pva = evaluateSupportMaterialCombination(material('PVA', { soluble: true }), material('ABS'), null)
  assert.equal(pva?.entry.supportMatch, 'type')
  assert.equal(pva?.entry.params.support_type, 'normal(auto)')
  assert.equal(pva?.zeroBottom, true)

  const otherSoluble = evaluateSupportMaterialCombination(material('BVOH', { soluble: true }), material('ABS'), null)
  assert.equal(otherSoluble?.entry.supportMatch, 'soluble')
  assert.equal(otherSoluble?.entry.params.support_object_xy_distance, '0.2')
  assert.equal(otherSoluble?.zeroBottom, false)
})

test('priority outranks specificity', () => {
  // A soluble dedicated support material matches "soluble" (priority 2) and "support" (priority 1).
  const result = evaluateSupportMaterialCombination(material('PA', { soluble: true, support: true }), material('PA'), null)
  assert.equal(result?.entry.supportMatch, 'soluble')
  assert.equal(result?.useAsSupportBase, true)
})

test('names compare without the printer suffix, case or the Bambu prefix', () => {
  for (const name of ['Bambu Support For PLA/PETG @BBL X2D', 'support for pla/petg', '  Bambu  Support For PLA/PETG ']) {
    const result = evaluateSupportMaterialCombination(material('PLA', { name }), material('PETG'), 'X2D')
    assert.equal(result?.entry.supportMatch, 'name', name)
  }
})

test('a model matched by name is found through a list of names', () => {
  const result = evaluateSupportMaterialCombination(material('ASA'), material('PA-CF', { name: 'Bambu PAHT-CF @BBL X2D' }), 'X2D')
  assert.equal(result?.entry.modelMatch, 'name')
  assert.equal(result?.zeroTop, true)
})

test('a pair the table does not know returns null', () => {
  assert.equal(evaluateSupportMaterialCombination(material('PC'), material('PETG'), 'X2D'), null)
  assert.equal(evaluateSupportMaterialCombination(material('PLA'), material('PLA'), null), null)
  // A material with no type and no name can only ever match an "any" side.
  assert.equal(evaluateSupportMaterialCombination(material('PLA'), material(''), null), null)
})

test('several model materials: every one must match', () => {
  const pla = material('PLA')
  assert.equal(evaluateSupportMaterialCombinationForModels(pla, [material('TPU'), material('ABS')], null), null)
  assert.equal(evaluateSupportMaterialCombinationForModels(pla, [], null), null)
})

test('several model materials: the lowest priority entry is offered and the flags must agree', () => {
  // PLA under TPU is priority 3, fit for the base, with a zero bottom gap. PLA under PETG is
  // priority 1 with neither. Together only what both agree on survives.
  const result = evaluateSupportMaterialCombinationForModels(material('PLA'), [material('TPU'), material('PETG')], null)
  assert.ok(result)
  assert.equal(result.modelIndex, 1)
  assert.deepEqual(result.entry.modelMaterials, ['PETG'])
  assert.equal(result.zeroTop, true)
  assert.equal(result.zeroBottom, false)
  assert.equal(result.useAsSupportBase, false)
  assert.deepEqual(supportCombinationChanges(result), {
    support_top_z_distance: '0',
    support_interface_spacing: '0',
    support_interface_pattern: 'rectilinear_interlaced',
    independent_support_layer_height: '0'
  })
})

test('several model materials: the first one wins a priority tie', () => {
  const result = evaluateSupportMaterialCombinationForModels(material('PVA', { soluble: true }), [material('ABS'), material('PLA')], null)
  assert.equal(result?.modelIndex, 0)
  assert.equal(result?.useAsSupportBase, true)
})

test('the changes follow the combined gap decision, not only the chosen entry', () => {
  const single = evaluateSupportMaterialCombination(material('PLA'), material('TPU-AMS'), null)
  assert.ok(single)
  const agreed = supportCombinationChanges(single)
  assert.equal(agreed.support_bottom_z_distance, '0')
  assert.equal(agreed.support_object_xy_distance, '0')

  // The same entry, once another material has vetoed its bottom gap and granted nothing else.
  const vetoed = supportCombinationChanges({ ...single, zeroBottom: false })
  assert.equal(vetoed.support_bottom_z_distance, undefined)
  assert.equal(vetoed.support_top_z_distance, '0')
})

test('every recommended value is one the process catalogue can hold', () => {
  for (const [index, entry] of SUPPORT_RECOMMENDED_PARAMS.entries()) {
    for (const [key, value] of Object.entries(entry.params)) {
      const option = processSettingsCatalog.options[key]
      assert.ok(option, `entry ${index} sets ${key}, which the process catalogue does not have`)
      if (option.type === 'enum') {
        assert.ok(option.enumValues?.includes(value), `entry ${index} sets ${key} to unknown enum value ${value}`)
      } else if (option.type === 'bool') {
        assert.ok(value === '0' || value === '1', `entry ${index} sets bool ${key} to ${value}`)
      } else {
        assert.ok(Number.isFinite(Number(value)), `entry ${index} sets ${key} to non-numeric ${value}`)
      }
    }
  }
})

test('every printer the table names is one we can recognise', () => {
  // An unrecognised name would never match, and its entries would silently fall to the defaults.
  for (const entry of SUPPORT_RECOMMENDED_PARAMS) {
    for (const printer of entry.printerModels) {
      assert.ok(canonicalBambuModelKey(printer), `${printer} resolves to no printer model key`)
    }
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
test('the generated table still matches the vendored BambuStudio source', async (t) => {
  const root = findWorkspaceRoot()
  const src = root ? join(root, 'tmp', 'bambustudio-src') : null
  if (!src || !existsSync(join(src, 'resources/profiles/BBL/filament/support_recommended_params.json'))) {
    t.skip('vendored BambuStudio source not present')
    return
  }
  const { extractSupportRecommendedParams } = await import(
    join(root!, 'scripts/dev/generate-support-recommended-params.mjs')
  ) as { extractSupportRecommendedParams: (src: string) => { version: string; entries: unknown } }
  const derived = extractSupportRecommendedParams(src)
  const message = 'Re-run scripts/dev/generate-support-recommended-params.mjs: BambuStudio changed its support recommendations'
  assert.equal(SUPPORT_RECOMMENDED_PARAMS_VERSION, derived.version, message)
  assert.deepEqual(JSON.parse(JSON.stringify(SUPPORT_RECOMMENDED_PARAMS)), JSON.parse(JSON.stringify(derived.entries)), message)
})
