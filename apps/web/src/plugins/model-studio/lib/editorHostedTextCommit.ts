/**
 * Owns hosted Text's staged part create and replacement, including promotion of a saved baked
 * part. The editor supplies the pinned host and live callbacks; this module keeps the session's
 * part mutation, removal safety decision, and mesh refresh in one place.
 *
 * **Nothing about the existing text changes until the new mesh is staged.** A gizmo scale the panel
 * value has absorbed leaves the part's matrix here, in the same step as the mesh built at the
 * absorbed size, so a rebuild that fails or never runs leaves the text at its full size.
 *
 * **A rebuild that is not a drag keeps the text where it is.** For text this editor made that
 * means keeping the part's transform, unless the new mesh is seated or framed differently
 * (`textKeptPose.ts`). For text BambuStudio made it means reading Studio's frame
 * once and writing it as a placement of our kind (`textStudioFrame.ts`).
 */
import { canonicalThreeMfPartSubtype, type SceneEditPartSubtype } from '@printstream/shared'
import { textThicknessAboveSurface, type TextInfo } from '@printstream/shared/three-mf'
import { tr } from '../../../localization/i18n'
import type { Dispatch, SetStateAction } from 'react'
import * as THREE from 'three'
import { toast } from '../../../lib/toast'
import { textGeometryOptions, textToolValueFromInfo, type TextToolValue } from './textToolValue'
import type { EditorImportStore } from './editorImportStore'
import { stageAddedPartGeometry } from './addedParts'
import { rotorOf } from '../editorGeometry'
import type { BakedTextPromotion } from './editorToolModeChange'
import { addedPartMatrix } from './editorTextSession'
import {
  hostSurfaceNear, measuredTextSeat, textAnchorForEdit, textPartNode, textSeatDepth, textSeatFor,
  withTextRebuildContext, type SurfacePoint, type TextPlacement, type TextRebuildContext, type TextSeat
} from './textPlacement'
import { keptTextPose, type TextPose } from './textKeptPose'
import { absorbTextScale, isStudioTextRecord, textPartUserScale, withoutUserScale } from './textScaleAbsorption'
import { studioFlatTransform, studioFrameNormal } from './textStudioFrame'
import { createThreeMfMatrix } from './threeMfScene'
import { createAddedTextPart, textInfoForTool, textPartName, updateAddedTextPart } from './textAuthoring'
import { flatTextPivotOffset } from './textGeometry'
import { decomposeThreeMfPartTransform, placeSoupExactly } from './threeMfPartTransform'
import { triangleSoupsEqual } from './meshCut'
import {
  nextInstanceKey,
  withRemovedParts,
  type EditorAddedPart,
  type EditorInstance,
  type EditorState
} from './editorModel'


export interface HostedTextCommitOptions {
  stateRef: { current: EditorState | null }
  instance: EditorInstance
  group: THREE.Group
  hostId: number
  editingPartKey: string | null
  pointed: { point: THREE.Vector3; normal: THREE.Vector3 } | null
  promotingRef: { current: BakedTextPromotion | null }
  value: TextToolValue
  buildPlacement: (
    group: THREE.Group,
    anchor: THREE.Vector3 | null,
    normal: THREE.Vector3 | null
  ) => Promise<TextPlacement | null>
  importStore: EditorImportStore
  setEditingPartKey: (key: string | null) => void
  setEditingHost: (key: string | null) => void
  selectAddedPart: (hostId: number, partKey: string) => void
  clearSelectedPart: () => void
  setState: Dispatch<SetStateAction<EditorState | null>>
  refreshAddedPartMeshes: () => void
  regenerateThumbnail: () => void
  /**
   * Take the undo step for this change, called just before the first state it changes. Absent when
   * the gesture has its own: creating the text, and dragging it.
   */
  recordHistory?: () => void
  /** Has an undo or redo replaced the scene since this rebuild started? */
  isSuperseded?: () => boolean
}

/** The text a rebuild starts from: what it was made of, and where it is drawn. */
interface ExistingText {
  record: TextInfo
  subtype: SceneEditPartSubtype
  /** The part's own transform under its host, as it stands (gizmo scale included). */
  matrix: THREE.Matrix4
  node: THREE.Object3D | null
}

/** The session-added or saved text part this rebuild replaces, or null for a brand new text. */
function existingTextOf(
  options: HostedTextCommitOptions,
  existing: EditorAddedPart | null,
  promotingFrom: BakedTextPromotion | null
): ExistingText | null {
  if (existing?.textInfo) {
    return {
      record: existing.textInfo,
      subtype: existing.subtype,
      matrix: addedPartMatrix(existing),
      node: textPartNode(options.group, existing.key, null)
    }
  }
  const saved = promotingFrom
    ? options.instance.parts.find((part) => part.partIndex === promotingFrom.partIndex)
    : null
  if (!saved?.textInfo) return null
  return {
    record: saved.textInfo,
    subtype: canonicalThreeMfPartSubtype(saved.subtype),
    matrix: createThreeMfMatrix(saved.transform),
    node: textPartNode(options.group, null, saved.partIndex)
  }
}

/**
 * The point of the host's surface an existing text was placed on, and the way it faces.
 *
 * Studio's text says so itself: its frame's origin lies on the surface and its Z is the normal.
 * Ours is asked of the host, from wherever the part's origin is.
 */
function surfaceUnder(
  options: HostedTextCommitOptions,
  text: ExistingText,
  context: TextRebuildContext
): SurfacePoint | null {
  const rotor = rotorOf(options.group)
  rotor.updateWorldMatrix(true, false)
  const onPlate = new THREE.Matrix4().copy(rotor.matrixWorld).multiply(text.matrix)
  const origin = new THREE.Vector3().setFromMatrixPosition(onPlate)
  if (isStudioTextRecord(text.record)) return { point: origin, normal: studioFrameNormal(onPlate) }
  return hostSurfaceNear(options.group, origin, context)
}

/**
 * The seat an existing text keeps when it is rebuilt as a modifier without a drag.
 *
 * A Join stands on the surface and a Cut lies in it, so those say it themselves. A modifier may
 * have been built either way (see `textSeatFor`), so its own mesh is measured; with nothing to
 * measure, Studio's text is taken as sunk, which is Studio's rule, and ours as raised, which was
 * ours.
 */
function rememberedSeat(
  options: HostedTextCommitOptions,
  text: ExistingText,
  context: TextRebuildContext
): TextSeat {
  if (text.subtype === 'normal_part') return 'raised'
  if (text.subtype === 'negative_part') return 'sunk'

  const surface = text.node ? surfaceUnder(options, text, context) : null
  // The record's depths are the text's own; a gizmo scale still in the matrix stretches them.
  const depthScale = textPartUserScale(text.matrix, options.instance, text.record)?.depth ?? 1
  const measured = text.node && surface
    ? measuredTextSeat(text.node, surface, {
      thickness: textThicknessAboveSurface(text.record) * depthScale,
      embeddedDepth: text.record.embeddedDepth * depthScale
    })
    : null
  return measured ?? (isStudioTextRecord(text.record) ? 'sunk' : 'raised')
}

/** Is this a modifier or another helper type, whose seat its type alone does not decide? */
function hasOpenSeat(subtype: SceneEditPartSubtype): boolean {
  return subtype !== 'normal_part' && subtype !== 'negative_part'
}

/**
 * The seat a rebuild that is not a drag gives the text: what its operation says, and for a modifier
 * the seat it already has. A Join or a Cut turned into a modifier has no seat to keep as one, so it
 * is sunk like any new modifier.
 */
function seatAfterEdit(
  options: HostedTextCommitOptions,
  text: ExistingText,
  context: TextRebuildContext
): TextSeat {
  const { operation } = options.value
  const remembered = hasOpenSeat(operation) && hasOpenSeat(text.subtype)
    ? rememberedSeat(options, text, context)
    : 'sunk'
  return textSeatFor(operation, false, remembered)
}

/** Our own text as it is drawn now, with the settings that build it at that size. */
function standingTextOf(options: HostedTextCommitOptions, text: ExistingText): TextRebuildContext['standing'] {
  if (isStudioTextRecord(text.record) || !text.node) return undefined
  const recorded = textToolValueFromInfo(text.record, text.subtype)
  const userScale = textPartUserScale(text.matrix, options.instance, text.record)
  return { value: userScale ? absorbTextScale(recorded, userScale) : recorded, node: text.node }
}

/** What the placement build is told about the text being rebuilt. */
function rebuildContextFor(options: HostedTextCommitOptions, text: ExistingText | null): TextRebuildContext {
  const context: TextRebuildContext = {
    textPartIndices: new Set(
      options.instance.parts.filter((part) => part.textInfo).map((part) => part.partIndex)
    )
  }
  if (!text || options.pointed) return context

  return {
    ...context,
    modifierSeat: seatAfterEdit(options, text, context),
    standing: standingTextOf(options, text)
  }
}

/** The transform an existing text keeps, and the new mesh as it has to be under that transform. */
type KeptText = TextPose & { soup: Float32Array }

/** A promoted Studio text's frame on the plate: the host's rotor times the part's kept transform. */
function studioFrameOnPlate(group: THREE.Group, promotingFrom: BakedTextPromotion): THREE.Matrix4 {
  const rotor = rotorOf(group)
  rotor.updateWorldMatrix(true, false)
  return new THREE.Matrix4().copy(rotor.matrixWorld).multiply(createThreeMfMatrix(promotingFrom.transform))
}

/**
 * Where a saved BambuStudio text goes when the rebuild is not a drag.
 *
 * It was built on the surface and lies there already, so a wrapped build is used as it is (null); a
 * flat one takes Studio's frame, re-expressed for a mesh built by our rule.
 */
function keptStudioPose(
  options: HostedTextCommitOptions,
  promotingFrom: BakedTextPromotion & { studioAngle: number },
  placement: TextPlacement,
  seat: TextSeat
): KeptText | null {
  if (placement.wrapped) return null

  const onPlate = studioFrameOnPlate(options.group, promotingFrom)
  const outward = new THREE.Vector3().setFromMatrixColumn(onPlate, 2)
  const block = placement.block ?? placement.soup
  return placeSoupExactly(block, studioFlatTransform({
    frame: createThreeMfMatrix(promotingFrom.transform),
    openedAngle: promotingFrom.studioAngle,
    seatDepth: textSeatDepth(options.value, seat),
    plateDepthScale: outward.length(),
    pivotOffset: flatTextPivotOffset(block, textGeometryOptions(options.value))
  }))
}

/** A finished build and the text it replaces, as both stand when it lands. */
interface TextLanding {
  /** Null for a new text, and for a part that carries no record to compare with. */
  text: ExistingText | null
  existing: EditorAddedPart | null
  promotingFrom: BakedTextPromotion | null
  placement: TextPlacement
  context: TextRebuildContext
}

/**
 * Where our own text goes when the rebuild is not a drag: its own transform, without the gizmo scale
 * the panel value has absorbed, or null when the new mesh needs the transform it was built with.
 */
function keptOwnPose(options: HostedTextCommitOptions, landing: TextLanding): TextPose | null {
  const { text, existing, promotingFrom, placement, context } = landing
  const userScale = text && textPartUserScale(text.matrix, options.instance, text.record)
  const pose = existing
    ? {
      position: existing.position,
      rotation: existing.rotation,
      scale: userScale ? withoutUserScale(existing.scale, userScale) : existing.scale
    }
    : promotingFrom && decomposeThreeMfPartTransform(promotingFrom.transform)
  if (!pose || !text) return pose

  const rotor = rotorOf(options.group)
  rotor.updateWorldMatrix(true, false)
  return keptTextPose({
    record: text.record,
    pose,
    rotorWorld: rotor.matrixWorld,
    depthScale: userScale?.depth ?? 1,
    seatBefore: rememberedSeat(options, text, context),
    seatAfter: seatAfterEdit(options, text, context),
    value: options.value,
    wrapped: Boolean(placement.wrapped),
    countersHost: !placement.block
  })
}

/** Where an existing text goes when the rebuild is not a drag; null takes the build's own placement. */
function keptPlacementFor(options: HostedTextCommitOptions, landing: TextLanding): KeptText | null {
  const { text, existing, promotingFrom, placement, context } = landing
  const studioAngle = existing ? null : promotingFrom?.studioAngle
  if (text && promotingFrom && studioAngle != null) {
    return keptStudioPose(options, { ...promotingFrom, studioAngle }, placement, seatAfterEdit(options, text, context))
  }
  const pose = keptOwnPose(options, landing)
  // A transform of its own counters the host by itself, so it goes with the plain block.
  return pose && { ...pose, soup: placement.block ?? placement.soup }
}

/** The host's session-added parts, and the one this session is editing if it has one yet. */
function editedPart(state: EditorState, options: HostedTextCommitOptions): {
  parts: EditorAddedPart[]
  existing: EditorAddedPart | null
} {
  const parts = state.addedParts?.[options.hostId] ?? []
  const existing = options.editingPartKey
    ? parts.find((part) => part.key === options.editingPartKey) ?? null
    : null
  return { parts, existing }
}

/** Has the saved part this promotion names already been replaced? */
function isPartRemoved(state: EditorState | null, saved: BakedTextPromotion): boolean {
  return state?.removedParts?.[saved.hostId]?.includes(saved.partIndex) ?? false
}

/** Apply one live hosted text rebuild after staging any changed geometry. */
export async function commitHostedText(options: HostedTextCommitOptions): Promise<void> {
  const state = options.stateRef.current
  if (!state) return

  // What the build has to know about the text as it stands, read before anything is built.
  const promotingFrom = options.promotingRef.current
  const text = existingTextOf(options, editedPart(state, options).existing, promotingFrom)
  const context = rebuildContextFor(options, text)
  // Studio's text names its own surface: the frame's Z is the normal it was placed along.
  const studioNormal = !options.pointed && promotingFrom?.studioAngle != null
    ? studioFrameNormal(studioFrameOnPlate(options.group, promotingFrom))
    : null

  // The pointed face wins; otherwise retain the current added or baked part's own world anchor.
  const anchor = textAnchorForEdit(
    options.group,
    options.pointed?.point ?? null,
    options.editingPartKey,
    promotingFrom?.partIndex ?? null
  )
  const built = await withTextRebuildContext(options.group, context, () =>
    options.buildPlacement(options.group, anchor, options.pointed?.normal ?? studioNormal))
  if (!built) return

  // Read again: the build was awaited, and the part list is the session's to change meanwhile.
  const { parts, existing } = editedPart(state, options)
  /** What the part keeps, from the part as it stands at that moment. */
  const keptNow = (): KeptText | null => options.pointed ? null : keptPlacementFor(options, {
    text: existingTextOf(options, existing, promotingFrom), existing, promotingFrom, placement: built, context
  })
  const placement = { ...built, soup: keptNow()?.soup ?? built.soup }
  // A flat drag changes only pose. Reuse the import id instead of staging identical soup again.
  const unchanged = existing?.importId != null && existing.soup != null
    && triangleSoupsEqual(existing.soup, placement.soup)
  const staged = unchanged
    ? { importId: existing.importId }
    : await stageAddedPartGeometry(
      options.importStore,
      { kind: 'soup', soup: placement.soup, name: textPartName(options.value.text) },
      0
    )
  // An overlapping rebuild has already replaced the saved part. The session now edits its part, and
  // the next rebuild carries this one's value there; landing here too would add a second text.
  if (!existing && promotingFrom && isPartRemoved(options.stateRef.current, promotingFrom)) return

  if (options.isSuperseded?.()) return

  options.recordHistory?.()
  const textInfo = textInfoForTool(options.value, placement.face, {
    standalone: false,
    hit: options.pointed
  })
  // Measured now, not before the build: another rebuild may have landed while this one was away, and
  // taking the gizmo scale out of a part it has already left would halve the text.
  const keptPlacement = keptNow()

  if (existing) {
    updateAddedTextPart({
      part: existing,
      importId: staged.importId,
      placement,
      value: options.value,
      textInfo,
      keptPlacement
    })
  } else {
    const partKey = nextInstanceKey()
    const created = createAddedTextPart({
      key: partKey,
      importId: staged.importId,
      placement,
      keptPlacement,
      value: options.value,
      textInfo,
      filamentId: options.instance.filamentId
    })
    // Store only after staging succeeds. A rejected file must not create an empty addedParts entry.
    if (!state.addedParts) state.addedParts = {}
    if (!state.addedParts[options.hostId]) state.addedParts[options.hostId] = parts
    parts.push(created)
    options.setEditingPartKey(partKey)
    options.setEditingHost(options.instance.key)
    options.selectAddedPart(options.hostId, partKey)

    // Promotion consumes the baked volume exactly once. A refusal removes the candidate and its
    // selection, preserving the original rather than leaving two parts for one text edit.
    options.promotingRef.current = null
    if (promotingFrom && options.hostId === promotingFrom.hostId) {
      const removed = withRemovedParts(state, promotingFrom.hostId, new Set([promotingFrom.partIndex]))
      if (removed) {
        options.setState((current) => current
          ? withRemovedParts(current, promotingFrom.hostId, new Set([promotingFrom.partIndex])) ?? current
          : current)
      } else {
        parts.pop()
        options.setEditingPartKey(null)
        options.clearSelectedPart()
        toast.error(tr('editor.text.nothing-left'))
      }
    }
  }

  options.refreshAddedPartMeshes()
  options.regenerateThumbnail()
}
