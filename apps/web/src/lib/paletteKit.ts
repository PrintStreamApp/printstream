/**
 * Bambu's PLA Palette mixing kit: five base colours (cyan, magenta, yellow, black and white) that
 * Bambu printed and measured in a few hundred mixes.
 *
 * A project that holds all five on one nozzle size can use those measured recipes instead of a
 * predicted one, which is what BambuStudio does (`ColorDecomposeSupport.cpp`,
 * `collect_official_mixing_kit_groups`). Which colours make up the kit is read from the measured
 * table the slicer ships, never written down here, so without the table there is no kit to offer.
 */
import { closestKitMix, MAX_MIXED_FILAMENTS, MAX_PHYSICAL_FILAMENTS, MAX_PROJECT_FILAMENTS, mixingKitColors,
  type MeasuredMixTable, type MixingKit } from '@printstream/shared'
import type { AddedMaterialChoice } from '../components/library/useMaterialSlots'
import type { MixedFilamentComponentOption, MixSwatch } from './mixedFilamentDraft'
import { normalizeSliceFilamentColor, type SliceMaterialOption } from './slicingPresetMatching'

const PALETTE_KIT: MixingKit = 'CMYKW'

/** How BambuStudio's presets for the kit's material are named, before the printer part. */
const PALETTE_PRESET_NAME = 'Bambu PLA Palette'

/** Whether a preset is the kit's material, by its name as BambuStudio also accepts. */
export function isPalettePresetName(name: string | null | undefined): boolean {
  return name?.startsWith(PALETTE_PRESET_NAME) ?? false
}

/** The kit's preset for the selected printer, or null when that printer has none. */
export function findPalettePreset(materialOptions: readonly SliceMaterialOption[]): SliceMaterialOption | null {
  return materialOptions.find((option) =>
    option.source === 'manual' && option.profileId !== null && isPalettePresetName(option.material)) ?? null
}

export interface PaletteKitState {
  /** The kit's base colours. */
  colors: string[]
  /** The project material holding each base colour, when all are there on one nozzle size. */
  slots: Map<string, number> | null
  /** Base colours no kit material in the project has. */
  missingColors: string[]
}

const sameColor = (a: string, b: string) => normalizeSliceFilamentColor(a) === normalizeSliceFilamentColor(b)

/**
 * Where a project stands with the kit, or null when the slicer has no measurements for it.
 *
 * Only a material using the kit's preset in exactly a base colour counts, as in BambuStudio: a
 * yellow PETG is not the kit's yellow. With several complete sets the first in the list wins.
 */
export function findPaletteKit(
  materials: readonly MixedFilamentComponentOption[],
  table: MeasuredMixTable | null
): PaletteKitState | null {
  const colors = mixingKitColors(PALETTE_KIT, table)
  if (colors.length === 0) return null

  const kitMaterials = materials.filter((material) => material.isPalette)
  const sizes = [...new Set(kitMaterials.map((material) => material.nozzleSize ?? null))]
  const slotsOn = (size: string | null) => {
    const slots = new Map<string, number>()
    for (const color of colors) {
      const holder = kitMaterials.find((material) => (material.nozzleSize ?? null) === size && sameColor(material.color, color))
      if (holder) slots.set(color, holder.id)
    }
    return slots
  }

  const complete = sizes.map(slotsOn).find((slots) => slots.size === colors.length) ?? null
  const missingColors = colors.filter((color) => !kitMaterials.some((material) => sameColor(material.color, color)))
  return { colors, slots: complete, missingColors }
}

/**
 * The measured kit recipe closest to a colour, as a mix of the project's own kit materials.
 * Null unless the project holds the complete kit.
 */
export function paletteKitRecipe(target: string, kit: PaletteKitState | null, table: MeasuredMixTable | null): MixSwatch | null {
  const recipe = kit?.slots && table ? closestKitMix(target, PALETTE_KIT, table) : null
  if (!kit?.slots || !recipe) return null

  const componentIds: number[] = []
  for (const component of recipe.components) {
    const base = kit.colors.find((color) => sameColor(color, component.color))
    const id = base === undefined ? undefined : kit.slots.get(base)
    if (id === undefined) return null
    componentIds.push(id)
  }
  return { componentIds, shares: recipe.components.map((component) => component.ratio), color: recipe.color }
}

export type PaletteKitAddition =
  | { kind: 'add'; choices: AddedMaterialChoice[] }
  /** The project's material list is too full to take the missing colours and one mix. */
  | { kind: 'no-room'; needed: number }

/**
 * Plan adding the kit colours a project lacks, or null when there is nothing to offer: the kit is
 * unknown, already there, or the selected printer has no preset for it.
 *
 * Room is checked for the colours and for one mix, since a kit nobody can mix with is no use.
 */
export function planPaletteKitAddition(input: {
  kit: PaletteKitState | null
  preset: SliceMaterialOption | null
  physicalCount: number
  mixCount: number
}): PaletteKitAddition | null {
  const { kit, preset, physicalCount, mixCount } = input
  if (!kit || !preset || kit.missingColors.length === 0) return null

  const needed = kit.missingColors.length
  const hasRoom = physicalCount + needed <= MAX_PHYSICAL_FILAMENTS
    && mixCount < MAX_MIXED_FILAMENTS
    && physicalCount + mixCount + needed < MAX_PROJECT_FILAMENTS
  if (!hasRoom) return { kind: 'no-room', needed }

  return {
    kind: 'add',
    choices: kit.missingColors.map((color) => ({
      optionId: preset.id,
      color: normalizeSliceFilamentColor(color),
      label: preset.materialType || 'PLA'
    }))
  }
}
