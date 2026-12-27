/**
 * The project's physical materials as the parts a mix can be made of.
 *
 * One reading of the material list for everything that reasons about mixes: the mixing dialog, the
 * check that a stored mix can still be printed, and the colours of an imported model.
 */
import type { ThreeMfIndex } from '@printstream/shared'
import { tr } from '../../localization/i18n'
import { describeMixProblem, findMixDraftProblems, sharesFromRatios, type ColorMatchBlock, type MixDraftProblem,
  type MixedFilamentComponentOption } from '../../lib/mixedFilamentDraft'
import { isPalettePresetName } from '../../lib/paletteKit'
import { normalizeSliceFilamentColor, plateHasSliceData, type SliceMaterialOption } from '../../lib/slicingPresetMatching'
import type { SliceProjectFilament } from './useMaterialSlots'

export interface MixedComponentOptionInputs {
  projectFilaments: readonly SliceProjectFilament[]
  materialOptions: readonly SliceMaterialOption[]
  materialOptionIds: Readonly<Record<number, string>>
  materialTypeFilters: Readonly<Record<number, string>>
  colors: Readonly<Record<number, string>>
  /** Nozzle size per material, or null while the print uses one size. */
  nozzleSizes: Readonly<Record<number, string>> | null
  /** The material type the FILE records per material, for one whose preset is not resolved. */
  fileTypes?: Readonly<Record<number, string | null>> | null
  /** How solid the FILE says a see-through material's colour is, per material. */
  fileOpacities?: Readonly<Record<number, number>> | null
}

/**
 * Presents physical project filaments as candidates for a virtual mixed slot.
 * Existing virtual slots are excluded because the slicer format only supports
 * physical filaments as mixture components.
 */
export function buildMixedFilamentComponentOptions(
  inputs: MixedComponentOptionInputs
): MixedFilamentComponentOption[] {
  const options: MixedFilamentComponentOption[] = []

  inputs.projectFilaments.forEach((filament, index) => {
    if (filament.mixedFilament) {
      return
    }

    const selectedOption = inputs.materialOptions.find(
      (option) => option.id === inputs.materialOptionIds[filament.projectFilamentId]
    )
    // The label of a file's material is its preset's NAME, so it never stands in for the type.
    const knownType = selectedOption?.materialType
      || inputs.materialTypeFilters[filament.projectFilamentId]
      || inputs.fileTypes?.[filament.projectFilamentId]
      || null

    const color = normalizeSliceFilamentColor(inputs.colors[filament.projectFilamentId] ?? filament.color)
    // What the file says about its colour holds only while that is the colour shown.
    const fileOpacity = normalizeSliceFilamentColor(filament.color) === color ? inputs.fileOpacities?.[filament.projectFilamentId] : undefined
    const matchBlock = colorMatchBlock({
      type: knownType,
      isSeeThrough: (selectedOption?.opacity ?? fileOpacity ?? 1) < 1,
      colorCount: selectedOption?.colors?.length ?? 0
    })

    // The name the material list shows for it.
    const name = selectedOption ? selectedOption.presetLabel ?? selectedOption.label : filament.label

    options.push({
      id: filament.projectFilamentId,
      number: index + 1,
      nozzleSize: inputs.nozzleSizes?.[filament.projectFilamentId] ?? null,
      label: tr('editor.material.row-with-label', { number: index + 1, label: name }),
      name,
      type: knownType ?? filament.label,
      isTypeKnown: knownType !== null,
      color,
      ...(matchBlock ? { matchBlock } : {}),
      // A material picked from the printer or the inventory names its preset in either field.
      isPalette: isPalettePresetName(selectedOption?.material) || isPalettePresetName(selectedOption?.presetLabel)
    })
  })

  return options
}

/**
 * Why a material is left out of colour matching, by BambuStudio's rules (`MixedFilamentDialog`,
 * `decompose_color_block_reason`): support materials by their `-S` type, then see-through ones,
 * then those with several colours.
 */
function colorMatchBlock(material: { type: string | null; isSeeThrough: boolean; colorCount: number }): ColorMatchBlock | null {
  if (material.type?.toUpperCase().endsWith('-S')) return 'support'
  if (material.isSeeThrough) return 'transparent'
  return material.colorCount > 1 ? 'multicolor' : null
}

/**
 * The material type the file records for each of its materials, by id. Used for a material whose
 * preset is not resolved (a cleared pick, a printer switch), so that its type is still known.
 */
export function fileFilamentTypes(
  filaments: ReadonlyArray<{ id: number; filamentType: string | null }> | null | undefined
): Record<number, string | null> {
  return Object.fromEntries((filaments ?? []).map((filament) => [filament.id, filament.filamentType]))
}

/** How solid each see-through material of the file is, by id. Opaque ones are left out. */
export function fileFilamentOpacities(
  filaments: ReadonlyArray<{ id: number; opacity?: number }> | null | undefined
): Record<number, number> {
  return Object.fromEntries((filaments ?? []).flatMap((filament) =>
    filament.opacity === undefined ? [] : [[filament.id, filament.opacity]]))
}

/** When a mix's problem stops a slice. */
export type MixSliceStop = 'always' | 'when-used' | 'never'

/** A mixed material with something wrong with it, and what. */
export interface BrokenMix {
  projectFilamentId: number
  /** Its place in the material list, from 1. */
  number: number
  problem: MixDraftProblem
  stopsSlice: MixSliceStop
}

/**
 * What each problem of a stored mix means for slicing, following BambuStudio and its engine.
 *
 * - A part that is gone, and parts on different nozzle sizes: the engine refuses the project for
 *   ANY such mix, used or not (`validate_mixed_filament_params`, and
 *   `check_mixed_filament_diameter_consistency` under the CLI, both in `PrintConfig.cpp`).
 * - Parts of different material types: the engine slices it, and BambuStudio stops only when what
 *   is being sliced uses the mix (`Plater.cpp`, `m_mixed_filament_broken`).
 * - More than three parts: a limit of the mixing dialogs, not of the engine. Shown, never a stop.
 *
 * Shares and repeated parts are not judged: a project from elsewhere may hold ones the dialog would
 * not offer, and both slice.
 */
const MIX_SLICE_STOPS: Partial<Record<MixDraftProblem['kind'], MixSliceStop>> = {
  missing: 'always',
  size: 'always',
  type: 'when-used',
  count: 'never'
}

/** Most serious first. */
const STOP_ORDER: readonly MixSliceStop[] = ['always', 'when-used', 'never']

/**
 * The mixes of a project that have something wrong with them.
 *
 * Checked against the materials as they are now, because a mix that was fine when it was made
 * breaks later: one of its materials is removed, given another preset, or moved to another nozzle
 * size, or the list is replaced from the printer.
 */
export function findBrokenMixes(
  projectFilaments: readonly SliceProjectFilament[],
  components: readonly MixedFilamentComponentOption[]
): BrokenMix[] {
  return projectFilaments.flatMap((filament, index) => {
    const mix = filament.mixedFilament
    if (!mix) return []
    const draft = { componentIds: mix.componentIds, shares: sharesFromRatios(mix.ratios, mix.componentIds.length) }
    // A mix can have several things wrong with it; the one that matters most for slicing is named.
    const judged = findMixDraftProblems(draft, components)
      .flatMap((problem) => MIX_SLICE_STOPS[problem.kind] ? [{ problem, stopsSlice: MIX_SLICE_STOPS[problem.kind]! }] : [])
      .sort((a, b) => STOP_ORDER.indexOf(a.stopsSlice) - STOP_ORDER.indexOf(b.stopsSlice))[0]
    return judged ? [{ projectFilamentId: filament.projectFilamentId, number: index + 1, ...judged }] : []
  })
}

/** Whether what is being sliced prints with a mix, by its id. */
export type IsMixInUse = (projectFilamentId: number) => boolean

/**
 * What the opened file says about which mixes a plate prints with.
 *
 * An unsliced plate lists the materials its objects and parts are assigned, mixes included. A sliced
 * one lists the physical materials it used, not the mixes they were blended into, so there a mix
 * also counts when every one of its parts is listed. Areas painted with a mix on an unsliced plate
 * are not in the file's record: such a mix reads as unused, which the engine slices all the same.
 *
 * @param selectedPlate The plate to slice, or 0 for all of them.
 */
export function mixesUsedByFile(index: ThreeMfIndex | null, selectedPlate: number): IsMixInUse {
  if (!index) return NO_MIX_IN_USE
  const plates = index.plates.filter((plate) => selectedPlate === 0 || plate.index === selectedPlate)
  const namedBySettings = new Set([...(index.supportFilamentIds ?? []), ...(index.featureFilamentIds ?? [])])
  return (id) => {
    if (namedBySettings.has(id)) return true
    const componentIds = index.projectFilaments.find((filament) => filament.id === id)?.mixedFilament?.componentIds ?? []
    return plates.some((plate) => {
      const listed = new Set(plate.filaments.map((filament) => filament.id))
      if (listed.has(id)) return true
      return plateHasSliceData(plate) && componentIds.length > 0 && componentIds.every((component) => listed.has(component))
    })
  }
}

/** Whether a broken mix stops this slice. */
export function mixStopsSlice(broken: BrokenMix, isInUse: IsMixInUse): boolean {
  return broken.stopsSlice === 'always' || (broken.stopsSlice === 'when-used' && isInUse(broken.projectFilamentId))
}

/** For a check made where the scene is not known: only what stops every slice counts. */
export const NO_MIX_IN_USE: IsMixInUse = () => false

/**
 * The first mix that stops a slice, with its problem in words; null when nothing stops it.
 *
 * The editor's slice settings ask with {@link NO_MIX_IN_USE}, because only the editor itself knows
 * what its plates print with, and it adds that answer (`useEditorMixStop`).
 */
export function findSliceBlockingMix(
  inputs: MixedComponentOptionInputs,
  isInUse: IsMixInUse
): { number: number; problem: string } | null {
  if (!inputs.projectFilaments.some((filament) => filament.mixedFilament)) return null
  const broken = findBrokenMixes(inputs.projectFilaments, buildMixedFilamentComponentOptions(inputs))
    .find((entry) => mixStopsSlice(entry, isInUse))
  return broken ? { number: broken.number, problem: describeMixProblem(broken.problem) } : null
}
