/**
 * Applies a preflighted SVG re-extrusion to one host's session parts. The caller stages every
 * replacement and records one history checkpoint before invoking this mutation. Baked parts are
 * removed from the precomputed safe state; added parts are updated, inserted, or dropped by the
 * piece reconciliation plan. The caller publishes the changed state and refreshes the scene.
 */
import { threeMfPartSubtypeCarriesFilament, type SceneEditPartSubtype } from '@printstream/shared'
import type * as THREE from 'three'
import { centeredExtent, measuredExtent, reseatedPlacement } from './svgReseat'
import { decomposeThreeMfPartTransform, type PartPlacement } from './threeMfPartTransform'
import { nextInstanceKey, type EditorAddedPart, type EditorState, type SvgArtworkPart } from './editorModel'
import type { StagedAddedPartGeometry } from './addedParts'
import type { prepareSvgArtwork } from './svgArtworkPreparation'
import type { planSvgReextrude } from './editorModel'
import type { prepareSvgReextrudeSafety } from './editorSvgReextrudeSafety'
import type { SvgPieceSoup } from './svgGeometry'
import { storeEditorSvgSource } from './editorSvgPartCommit'

type PreparedSvgArtwork = NonNullable<ReturnType<typeof prepareSvgArtwork>>
type SvgReextrudePlan = ReturnType<typeof planSvgReextrude>
type SvgReextrudeSafety = ReturnType<typeof prepareSvgReextrudeSafety>

interface SvgReextrudeCommitOptions {
  state: EditorState
  hostId: number
  operation: SceneEditPartSubtype
  /** The depth the pieces were extruded at, mm. */
  thickness: number
  prepared: PreparedSvgArtwork
  plan: SvgReextrudePlan
  safety: SvgReextrudeSafety
  stagedPieces: ReadonlyArray<{ piece: SvgPieceSoup; staged: StagedAddedPartGeometry }>
  /** Where artwork with no piece left in the project goes. */
  dropPlacement: PartPlacement
  /** A saved part's own mesh, for artwork BambuStudio made, whose record does not describe it fully. */
  savedPartBox?: (partIndex: number) => THREE.Box3 | null
  fallbackFilamentId: number
}

export interface SvgReextrudeCommitResult {
  replacedCount: number
  addedCount: number
  removedCount: number
  bakedStateChanged: boolean
}

/**
 * Where a piece goes once it is extruded again: its own place, with the side that was on the surface
 * still on it. `parts` are the host's session-added parts.
 */
function placementAfter(
  options: SvgReextrudeCommitOptions, survivor: SvgArtworkPart, parts: readonly EditorAddedPart[]
): PartPlacement | null {
  const added = survivor.kind === 'added' ? parts.find((entry) => entry.key === survivor.key) : null
  if (survivor.kind === 'added' && !added) return null
  const isStudioMade = survivor.kind === 'baked' && survivor.record.widthMm === 0
  const box = isStudioMade ? options.savedPartBox?.(survivor.partIndex) : null

  return reseatedPlacement({
    placement: survivor.kind === 'baked' ? decomposeThreeMfPartTransform(survivor.transform) : added!,
    before: box ? measuredExtent(box) : centeredExtent(survivor.record.thickness),
    operationBefore: survivor.operation,
    operation: options.operation,
    thickness: options.thickness
  })
}

/** Mutate the live session only after staging and refusal checks have succeeded. */
export function applyEditorSvgReextrude(options: SvgReextrudeCommitOptions): SvgReextrudeCommitResult {
  const {
    state, hostId, operation, prepared, plan, safety, stagedPieces,
    dropPlacement, fallbackFilamentId
  } = options
  if (safety.refused) {
    console.error('[editor] refused SVG re-extrusion reached the commit stage')
    throw new Error('Refused SVG re-extrusion cannot be committed.')
  }

  storeEditorSvgSource(state, prepared)

  const parts = ((state.addedParts ??= {})[hostId] ??= [])
  const pieceKey = (index: number) => (prepared.split ? index : 0)
  const survivorByPiece = new Map<number, SvgArtworkPart>(
    plan.replace.map(({ pieceIndex, survivor }) => [pieceKey(pieceIndex), survivor])
  )
  // Every piece shares one origin, so a piece that comes back takes the place of any other.
  const placements = new Map([...plan.replace.map(({ survivor }) => survivor), ...plan.remove]
    .map((survivor) => [survivor, placementAfter(options, survivor, parts)]))
  const sharedPlacement = [...placements.values()].find((placement) => placement != null) ?? dropPlacement
  let replacedCount = 0
  let addedCount = 0

  for (const { piece, staged } of stagedPieces) {
    const record = prepared.recordFor(piece.index)
    const survivor = survivorByPiece.get(pieceKey(piece.index))
    const shape = prepared.bambuShapeFor()

    if (survivor?.kind === 'added') {
      const existing = parts.find((entry) => entry.key === survivor.key)
      const moved = placements.get(survivor)
      if (!existing || !moved) continue
      existing.position.copy(moved.position)
      existing.importId = staged.importId
      existing.soup = staged.soup
      existing.subtype = operation
      existing.name = prepared.partName(piece.index)
      if (!threeMfPartSubtypeCarriesFilament(operation)) delete existing.filamentId
      if (record) existing.svgPart = record
      // A whole-artwork Studio record is invalid after a split or backdrop change.
      if (shape) existing.bambuShape = shape
      else delete existing.bambuShape
      replacedCount += 1
      continue
    }

    // A baked survivor has no editable soup. Its replacement inherits the part's own material
    // and full placement, not the host object's material or a translation alone.
    const placement = (survivor && placements.get(survivor)) ?? sharedPlacement
    if (survivor) replacedCount += 1
    else addedCount += 1
    const inheritedFilament = survivor?.kind === 'baked' ? survivor.filamentId : null
    parts.push({
      key: nextInstanceKey(),
      importId: staged.importId,
      subtype: operation,
      name: prepared.partName(piece.index),
      ...(threeMfPartSubtypeCarriesFilament(operation)
        ? { filamentId: inheritedFilament ?? fallbackFilamentId }
        : {}),
      position: placement.position.clone(),
      rotation: placement.rotation.clone(),
      scale: placement.scale.clone(),
      soup: staged.soup,
      ...(record ? { svgPart: record } : {}),
      ...(shape ? { bambuShape: shape } : {})
    })
  }

  if (safety.droppedAdded.size > 0) {
    const kept = parts.filter((entry) => !safety.droppedAdded.has(entry.key))
    parts.length = 0
    parts.push(...kept)
  }
  const bakedStateChanged = safety.removedBaked.size > 0 && safety.removedState !== null
  if (bakedStateChanged && safety.removedState) {
    state.plates = safety.removedState.plates
    state.removedParts = safety.removedState.removedParts
    state.partOrder = safety.removedState.partOrder
  }

  return { replacedCount, addedCount, removedCount: plan.remove.length, bakedStateChanged }
}
