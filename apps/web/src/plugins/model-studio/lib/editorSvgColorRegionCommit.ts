/**
 * Commits an SVG as coloured regions: one part per project material, each wearing the closest one.
 *
 * Sibling of the ordinary artwork paths in `editorSvgCommit.ts`, kept apart because almost nothing
 * is shared beyond the gesture. These parts carry NO artwork record and store no markup: a region
 * is what was left of a shape after the shapes painted over it were removed, which is not something
 * the SVG tool can reopen and re-extrude. BambuStudio's colour-region parts are plain parts for the
 * same reason.
 */
import * as THREE from 'three'
import { tr } from '../../../localization/i18n'
import { toast } from '../../../lib/toast'
import { stageAddedPartGeometry } from './addedParts'
import { PLAIN_PLACEMENT, placeOnModel } from './artworkPlacement'
import {
  addedPartHostId,
  instanceFromStagedImport,
  nextInstanceKey,
  stagedFootprint,
  type EditorState
} from './editorModel'
import type { EditorSvgCommitOptions } from './editorSvgCommit'
import { triangleSoupToBinaryStl } from './meshCut'
import { PlanarClipBudgetError } from './planarTriangleClip'
import {
  buildSvgColorParts,
  closestMaterialByColor,
  resolveSvgColorRegions,
  svgRegionColors,
  type SvgColorPart
} from './svgColorRegions'
import { artworkBaseName } from './svgArtworkPreparation'
import { svgObjectFrameShift } from './svgGeometry'
import type { PartPlacement } from './threeMfPartTransform'

/** Build the parts, or report why not and return null. Nothing has been staged or changed yet. */
function preparedColorParts(options: EditorSvgCommitOptions): SvgColorPart[] | null {
  const materials = options.projectMaterials()
  if (materials.length === 0) {
    toast.error(tr('editor.objects.add-material-to-project-first'))
    return null
  }
  try {
    const regions = resolveSvgColorRegions(options.artwork?.colorLoops ?? [], options.settings.widthMm)
    if (regions.length === 0) {
      toast.error(tr('editor.svg.no-colored-outlines'))
      return null
    }
    const filamentByColor = closestMaterialByColor(svgRegionColors(regions), materials)
    const { parts, leftOut } = buildSvgColorParts(regions, (color) => filamentByColor.get(color)!, options.settings.thickness)
    if (parts.length === 0) {
      toast.error(tr('editor.svg.color-regions-failed'))
      return null
    }
    if (leftOut > 0) toast.warn(tr('editor.svg.color-parts-left-out', { count: leftOut }))
    // Largest first: the first part becomes a standalone import's body.
    return parts.sort((a, b) => b.area - a.area)
  } catch (error) {
    if (!(error instanceof PlanarClipBudgetError)) throw error
    toast.error(tr('editor.svg.color-regions-failed'))
    return null
  }
}

/** Add coloured regions to the selected model, or as their own object when nothing is selected. */
export async function commitEditorSvgColorRegions(options: EditorSvgCommitOptions): Promise<void> {
  const parts = preparedColorParts(options)
  if (!parts) return
  const base = artworkBaseName(options.fileName)
  const partName = (index: number) => (parts.length > 1 ? `${base} ${index + 1}` : base)

  const state = options.stateRef.current
  const plate = state?.plates.find((entry) => entry.index === options.activePlateIndex)
  const instance = options.selectedKey
    ? plate?.instances.find((entry) => entry.key === options.selectedKey) ?? null
    : null
  const group = options.selectedKey ? options.groupByKey.get(options.selectedKey) : null
  const hostId = instance ? addedPartHostId(instance) : null

  if (state && group && hostId != null) {
    const { soups, placement } = placeOnModel(group, parts, 'normal_part', options.settings.thickness)
    const staged = await stageColorParts(options, soups, partName, 0)
    options.recordHistory()
    appendColorParts(state, hostId, staged, placement)
    finishColorRegions(options, parts.length)
    return
  }

  const body = parts[0]!
  const frame = svgObjectFrameShift(body.soup)
  const stagedBody = await options.importStore.stageFile(
    new File([triangleSoupToBinaryStl(body.soup)], `${partName(0)}.stl`, { type: 'application/octet-stream' }),
    'object'
  )
  // All geometry must be ready before the first session mutation, or a failed part leaves a body.
  const stagedRest = await stageColorParts(options, parts.slice(1), partName, 1)

  options.recordHistory()
  const created = instanceFromStagedImport(stagedBody, options.importStore.meshUrl)
  created.filamentId = body.filamentId
  // The gesture already owns its checkpoint. The shared object add must not take a second one.
  if (!options.addInstance(created, stagedFootprint(stagedBody), { recordHistory: false })) return
  const restHostId = addedPartHostId(created)
  const live = options.stateRef.current
  if (stagedRest.length > 0 && restHostId != null && live) {
    // Object staging moved the body's origin; the other parts keep their drawing coordinates.
    appendColorParts(live, restHostId, stagedRest, {
      ...PLAIN_PLACEMENT(), position: new THREE.Vector3(frame.x, frame.y, frame.z)
    })
  }
  finishColorRegions(options, parts.length)
}

interface StagedColorPart {
  part: SvgColorPart
  name: string
  importId: string
  soup: Float32Array
}

/** Stage every part before any editor state changes. `firstIndex` keeps names in size order. */
async function stageColorParts(
  options: EditorSvgCommitOptions,
  parts: readonly SvgColorPart[],
  partName: (index: number) => string,
  firstIndex: number
): Promise<StagedColorPart[]> {
  return Promise.all(parts.map(async (part, index) => {
    const name = partName(firstIndex + index)
    const staged = await stageAddedPartGeometry(options.importStore, { kind: 'soup', soup: part.soup, name }, 0)
    return { part, name, importId: staged.importId, soup: staged.soup }
  }))
}

/** Append parts at one artwork origin, each on its own material. */
function appendColorParts(
  state: EditorState,
  hostId: number,
  stagedParts: readonly StagedColorPart[],
  placement: PartPlacement
): void {
  const parts = ((state.addedParts ??= {})[hostId] ??= [])
  for (const staged of stagedParts) {
    parts.push({
      key: nextInstanceKey(),
      importId: staged.importId,
      subtype: 'normal_part',
      name: staged.name,
      filamentId: staged.part.filamentId,
      position: placement.position.clone(),
      rotation: placement.rotation.clone(),
      scale: placement.scale.clone(),
      soup: staged.soup
    })
  }
}

function finishColorRegions(options: EditorSvgCommitOptions, count: number): void {
  options.refreshAddedPartMeshes()
  options.regenerateThumbnail()
  options.closeTool()
  toast.success(tr('editor.svg.added-color-parts', { count }))
}
