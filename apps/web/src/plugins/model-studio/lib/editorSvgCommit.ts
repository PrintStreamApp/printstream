/**
 * Stages and commits one SVG tool action. Preparation, refusal, and all geometry staging finish
 * before a history checkpoint or live state mutation. EditorView supplies its current scene and
 * UI callbacks; this module owns the three artwork paths: re-edit, hosted part, standalone object.
 * Importing as coloured regions is a fourth gesture with its own module, dispatched from here.
 */
import { tr, trText } from '../../../localization/i18n'
import * as THREE from 'three'
import { extractErrorMessage, text, type LocalizedText } from '@printstream/shared'
import { toast } from '../../../lib/toast'
import { PLAIN_PLACEMENT, placeOnModel } from './artworkPlacement'
import type { EditorImportStore } from './editorImportStore'
import {
  addedPartHostId,
  planSvgReextrude,
  stagedFootprint,
  svgArtworkParts,
  type EditorInstance,
  type EditorState
} from './editorModel'
import { applyEditorSvgReextrude } from './editorSvgReextrudeCommit'
import { prepareSvgReextrudeSafety } from './editorSvgReextrudeSafety'
import { commitEditorSvgColorRegions } from './editorSvgColorRegionCommit'
import { appendEditorSvgParts, stageEditorSvgPieces } from './editorSvgPartCommit'
import { meshesOfParts } from './grabbedPartMeshes'
import { stagePartsOnlyObject } from './partsOnlyObject'
import type { SourceColorMaterial } from './sourceColorImport'
import { standaloneArtwork } from './standaloneArtwork'
import { artworkBaseName, prepareSvgArtwork } from './svgArtworkPreparation'
import type { ParsedSvg } from './svgGeometry'
import type { SvgToolValue } from './svgToolValue'

interface SvgReeditTarget {
  entryPath: string
  hostId: number
  loadedMarkup: string
}

export interface EditorSvgCommitOptions {
  artwork: ParsedSvg | null
  settings: SvgToolValue
  fileName: string | null
  markup: string | null
  archiveEntries: readonly string[]
  reedit: SvgReeditTarget | null
  stateRef: { current: EditorState | null }
  activePlateIndex: number
  selectedKey: string | null
  groupByKey: ReadonlyMap<string, THREE.Group>
  importStore: EditorImportStore
  projectFilamentCount: () => number
  /** The project's materials with their colours, for matching coloured regions to them. */
  projectMaterials: () => readonly SourceColorMaterial[]
  recordHistory: () => void
  addInstance: (
    instance: EditorInstance,
    footprint: ReturnType<typeof stagedFootprint>,
    options: { recordHistory: false }
  ) => boolean
  /** Keep the tool open on artwork now on a model, so it can be dragged and changed there. */
  keepEditing: (artwork: { entryPath: string; hostId: number }) => void
  publishBakedState: (state: EditorState) => void
  refreshAddedPartMeshes: () => void
  /** Measure the object before its artwork changes; the returned function puts it back on the bed. */
  watchArtworkHost: (group: THREE.Group) => () => void
  regenerateThumbnail: () => void
  closeTool: () => void
  setImporting: (busy: boolean) => void
}

/** The mesh of one saved part in its own space, or null when it is not drawn. */
export function savedPartBox(group: THREE.Object3D, partIndex: number): THREE.Box3 | null {
  const [mesh] = meshesOfParts(group, [{ kind: 'baked', partIndex }])
  const position = mesh?.geometry.getAttribute('position')
  return position ? new THREE.Box3().setFromBufferAttribute(position as THREE.BufferAttribute) : null
}

type PreparedSvgArtwork = NonNullable<ReturnType<typeof prepareSvgArtwork>>

/** Run one SVG Add or Update and report a stage or commit failure to the user and client log. */
export async function commitEditorSvgArtwork(options: EditorSvgCommitOptions): Promise<void> {
  const { artwork } = options
  if (!artwork) return

  options.setImporting(true)
  try {
    // Regions are never a re-edit: they carry no artwork record to reopen. The flag outlives the
    // file it was ticked for, so it only counts while this artwork has colours to offer, which is
    // also the only time the panel shows it.
    if (options.settings.colorRegions && !options.reedit && artwork.colorLoops.length > 0) {
      await commitEditorSvgColorRegions(options)
      return
    }

    const state = options.stateRef.current
    const prepared = prepareSvgArtwork({
      artwork,
      settings: options.settings,
      fileName: options.fileName,
      markup: options.markup,
      state,
      archiveEntries: options.archiveEntries,
      reedit: options.reedit
    })
    if (!prepared) return

    if (state && options.reedit) {
      await reextrudeArtwork(options, prepared, state, options.reedit)
      return
    }

    const plate = state?.plates.find((entry) => entry.index === options.activePlateIndex)
    const instance = options.selectedKey
      ? plate?.instances.find((entry) => entry.key === options.selectedKey) ?? null
      : null
    const group = options.selectedKey ? options.groupByKey.get(options.selectedKey) : null
    const hostId = instance ? addedPartHostId(instance) : null
    if (state && instance && group && hostId != null) {
      await addHostedArtwork(options, prepared, state, instance, group, hostId)
      return
    }

    await addStandaloneArtwork(options, prepared)
  } catch (error) {
    console.warn('[editor] could not add SVG artwork', extractErrorMessage(error))
    toast.error(extractErrorMessage(error) || tr('editor.svg.add-failed'))
  } finally {
    options.setImporting(false)
  }
}

/** Replace one artwork's surviving pieces, retaining each baked survivor's material and pose. */
async function reextrudeArtwork(
  options: EditorSvgCommitOptions,
  prepared: PreparedSvgArtwork,
  state: EditorState,
  reedit: SvgReeditTarget
): Promise<void> {
  const { soups, split, partName, entryPath } = prepared
  // The artwork's own host wins over whichever object is now selected.
  const artworkHost = state.plates.flatMap((entry) => entry.instances)
    .find((entry) => addedPartHostId(entry) === reedit.hostId) ?? null
  const artworkGroup = artworkHost ? options.groupByKey.get(artworkHost.key) : null
  // An object that is the artwork has nothing else to print, so its pieces stay printed parts. The
  // tool may still hold the operation of an artwork that was open before.
  const operation = standaloneArtwork(state, artworkHost) ? 'normal_part' : options.settings.operation
  const landed = artworkGroup
    ? placeOnModel(artworkGroup, soups, operation, options.settings.thickness)
    : { soups, placement: PLAIN_PLACEMENT() }
  const survivors = svgArtworkParts(state, reedit.hostId, reedit.entryPath)
  const plan = planSvgReextrude(survivors, soups.map((piece) => piece.index), split)
  const safety = prepareSvgReextrudeSafety(state, reedit.hostId, operation, plan)
  if (safety.refused) {
    toast.error(tr('editor.svg.nothing-left'))
    return
  }

  const staged = await stageEditorSvgPieces(options.importStore, soups, partName)
  options.recordHistory()
  const settleHost = artworkGroup ? options.watchArtworkHost(artworkGroup) : null
  const result = applyEditorSvgReextrude({
    state,
    hostId: reedit.hostId,
    operation,
    thickness: options.settings.thickness,
    prepared,
    plan,
    safety,
    stagedPieces: staged,
    dropPlacement: landed.placement,
    savedPartBox: (partIndex) => artworkGroup ? savedPartBox(artworkGroup, partIndex) : null,
    fallbackFilamentId: artworkHost?.filamentId ?? 1
  })
  if (result.bakedStateChanged) {
    options.publishBakedState(state)
    // The viewport drops the replaced parts with its next render, and they must not be measured below.
    if (artworkGroup) {
      const replaced = [...safety.removedBaked].map((partIndex) => ({ kind: 'baked', partIndex }) as const)
      for (const mesh of meshesOfParts(artworkGroup, replaced)) mesh.removeFromParent()
    }
  }
  options.refreshAddedPartMeshes()
  settleHost?.()
  options.regenerateThumbnail()
  if (entryPath) options.keepEditing({ entryPath, hostId: reedit.hostId })
  else options.closeTool()
  toast.success(trText(svgUpdateSummaryText(result)))
}

/**
 * The toast after re-extruding artwork: what was updated, added and removed, each part only when
 * it happened. The parts go in as a list, so the shown language joins them its own way.
 */
export function svgUpdateSummaryText(result: { replacedCount: number; addedCount: number; removedCount: number }): LocalizedText {
  const changes: LocalizedText[] = []
  if (result.replacedCount > 0) changes.push(text('editor.svg.summary-updated', { count: result.replacedCount }))
  if (result.addedCount > 0) changes.push(text('editor.svg.summary-added', { count: result.addedCount }))
  if (result.removedCount > 0) changes.push(text('editor.svg.summary-removed', { count: result.removedCount }))
  return text('editor.svg.update-summary', { changes })
}

/** Put every SVG shape on the surface of the selected model at a shared artwork origin. */
async function addHostedArtwork(
  options: EditorSvgCommitOptions,
  prepared: PreparedSvgArtwork,
  state: EditorState,
  instance: EditorInstance,
  group: THREE.Group,
  hostId: number
): Promise<void> {
  const { split, partName, entryPath } = prepared
  const { operation, thickness } = options.settings
  const { soups, placement } = placeOnModel(group, prepared.soups, operation, thickness)
  const staged = await stageEditorSvgPieces(options.importStore, soups, partName)
  options.recordHistory()
  appendEditorSvgParts({
    state, hostId, prepared, stagedPieces: staged,
    operation, filamentId: instance.filamentId, placement
  })
  options.refreshAddedPartMeshes()
  options.regenerateThumbnail()
  // Without stored artwork there is nothing for the tool to stay open on.
  if (entryPath) options.keepEditing({ entryPath, hostId })
  else options.closeTool()
  toast.success(split ? tr('editor.svg.added-parts', { count: soups.length }) : tr('editor.svg.added-as-part'))
}

/**
 * Make the artwork an object of its own, standing on the bed.
 *
 * Its shapes are the object's parts, exactly as they are on a model, so their records are saved and
 * the tool reopens them after a save as before it.
 */
async function addStandaloneArtwork(
  options: EditorSvgCommitOptions,
  prepared: PreparedSvgArtwork
): Promise<void> {
  const { soups, entryPath, partName } = prepared
  // All geometry must be ready before the first session mutation, or a failed piece leaves half a drawing.
  const staged = await stageEditorSvgPieces(options.importStore, soups, partName)
  const created = await stagePartsOnlyObject(options.importStore, artworkBaseName(options.fileName))
  if (options.projectFilamentCount() === 0) {
    toast.error(tr('editor.objects.add-material-to-project-first'))
    return
  }

  options.recordHistory()
  // The gesture already owns its checkpoint. The shared object add must not take a second one.
  if (!options.addInstance(created, soupFootprint(soups), { recordHistory: false })) return
  const live = options.stateRef.current
  const hostId = addedPartHostId(created)
  if (!live || hostId == null) return

  appendEditorSvgParts({
    state: live, hostId, prepared, stagedPieces: staged,
    operation: 'normal_part', filamentId: created.filamentId,
    // The pieces are built around their middle, so this stands them on the bed.
    placement: { ...PLAIN_PLACEMENT(), position: new THREE.Vector3(0, 0, options.settings.thickness / 2) }
  })
  options.refreshAddedPartMeshes()
  options.regenerateThumbnail()
  if (entryPath) options.keepEditing({ entryPath, hostId })
  else options.closeTool()
  toast.success(soups.length > 1
    ? tr('editor.svg.added-with-shapes', { count: soups.length - 1 })
    : tr('editor.svg.added'))
}

/** What the pieces cover across the plate, in the drawing's own coordinates. */
function soupFootprint(soups: PreparedSvgArtwork['soups']): ReturnType<typeof stagedFootprint> {
  const box = new THREE.Box3()
  const point = new THREE.Vector3()
  for (const { soup } of soups) {
    for (let at = 0; at < soup.length; at += 3) box.expandByPoint(point.fromArray(soup, at))
  }
  const center = box.getCenter(new THREE.Vector3())
  const size = box.getSize(new THREE.Vector3())
  return { center: { x: center.x, y: center.y }, size: { width: size.x, depth: size.y } }
}
