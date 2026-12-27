/**
 * The gap Auto-arrange, Arrange all plates and Fill bed keep between models when the user has not
 * chosen one.
 *
 * Supports stand wider than the model they carry, so models with supports need more room, as in
 * BambuStudio (`get_arrange_poly`, `update_selected_items_inflation`): a model with normal supports
 * keeps 6 mm around itself, and one with tree supports makes every model on the plate keep 12 mm,
 * 24 mm in all. Without supports Studio leaves almost nothing between models. We keep 6 mm there,
 * which is our own choice: a model is easier to take off the plate, and a small brim still fits.
 *
 * A chosen gap wins over all of this. Supports painted on by hand do not count, as in Studio.
 */
import type { ArrangeMaterialSources } from './arrangeItemMaterials'
import { settingIn } from './arrangeItemMaterials'
import { addedPartHostId, type EditorInstance } from './editorModel'
import { PLATE_PACKING_GAP_MM } from './platePackingRoom'

type ProcessSettings = ArrangeMaterialSources['processSettings']

/** Room around a model with normal supports, and the gap a plate with tree supports keeps, in mm. */
const NORMAL_SUPPORT_ROOM_MM = 6
const TREE_SUPPORT_GAP_MM = 24

/** The supports a model prints with, from its own settings, the project's and the process. */
function supportsOf(instance: EditorInstance, settings: ProcessSettings): 'none' | 'normal' | 'tree' {
  const layers = [
    settings?.value[String(addedPartHostId(instance))],
    settings?.globalOverrides,
    settings?.readProjectConfig?.()
  ]
  if (settingIn(layers, 'enable_support') !== '1') return 'none'
  // Studio's own default is a normal support.
  return (settingIn(layers, 'support_type') ?? 'normal(auto)').startsWith('normal') ? 'normal' : 'tree'
}

/**
 * The gap that fits between any two of these models, in mm.
 *
 * @param chosen the gap the user asked for, 0 for automatic
 */
export function arrangeGap(instances: readonly EditorInstance[], settings: ProcessSettings, chosen: number): number {
  if (chosen > 0) return chosen
  const supports = instances.map((instance) => supportsOf(instance, settings))
  if (supports.includes('tree')) return TREE_SUPPORT_GAP_MM
  // Packing uses one gap for a whole plate, so the two widest neighbours decide it.
  const withNormal = Math.min(2, supports.filter((kind) => kind === 'normal').length)
  return Math.max(PLATE_PACKING_GAP_MM, withNormal * NORMAL_SUPPORT_ROOM_MM)
}
