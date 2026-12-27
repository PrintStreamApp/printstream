/**
 * Resolves which Text record an editor tool opening should adopt. Standalone objects, saved baked
 * parts, and session-added parts have different identities, but each loads its existing panel value
 * before the live rebuild runs. A new session starts with the default word and remembered settings.
 *
 * **Opening never changes a part.** A hosted text that was scaled with the part gizmo opens with
 * that scale folded into the panel value (`textScaleAbsorption.ts`), so the panel shows the size the
 * text really has, but the part keeps its matrix and its mesh. Such a session reports
 * `absorbedScale`; the scale leaves the matrix only when a rebuild lands, in the same step as the
 * new mesh (`editorHostedTextCommit.ts`). A text BambuStudio made also opens with its angle read
 * from its matrix, as Studio reads it (`textStudioFrame.ts`).
 */
import { canonicalThreeMfPartSubtype } from '@printstream/shared'
import * as THREE from 'three'
import type { EditorAddedPart, EditorInstance, EditorInstancePart } from './editorModel'
import {
  absorbTextScale, hostLinearMatrix, isStudioTextRecord, textPartUserScale, withoutUserScale
} from './textScaleAbsorption'
import { standaloneTextInfo } from './standaloneText'
import { studioTextAngle } from './textStudioFrame'
import { freshTextToolValue, textToolValueFromInfo, type TextToolValue } from './textToolValue'
import { createThreeMfMatrix, threeMfTransformFromMatrix } from './threeMfScene'

interface BakedTextCandidate {
  part: EditorInstancePart
  instance: EditorInstance
  hostId: number
  partIndex: number
}

interface AddedTextCandidate {
  part: EditorAddedPart
  hostInstanceKey: string
}

export type EditorTextSession =
  | { kind: 'standalone'; objectKey: string; value: TextToolValue }
  | {
    kind: 'baked'
    hostKey: string
    hostId: number
    partIndex: number
    transform: number[]
    value: TextToolValue
    /** A gizmo scale was folded into `value` and taken out of `transform`, not out of the part. */
    absorbedScale: boolean
    /** The angle a BambuStudio text opened at, degrees; null for a text this editor made. */
    studioAngle: number | null
  }
  | {
    kind: 'added'
    hostKey: string
    partKey: string
    value: TextToolValue
    /** A gizmo scale was folded into `value`; the part keeps it until a rebuild lands. */
    absorbedScale: boolean
  }
  | { kind: 'new'; value: TextToolValue }

/**
 * Open a saved baked text part, folding any gizmo scale into its value.
 *
 * The transform returned is a copy, so the scale is taken out of the promotion record and the saved
 * part itself stays untouched until the first rebuild replaces it.
 */
function openBakedText(baked: BakedTextCandidate): {
  transform: number[]
  value: TextToolValue
  absorbedScale: boolean
  studioAngle: number | null
} {
  const info = baked.part.textInfo!
  const matrix = createThreeMfMatrix(baked.part.transform)
  const loaded = textToolValueFromInfo(info, canonicalThreeMfPartSubtype(baked.part.subtype))
  // Studio's matrix is the text's frame, so its angle is the one the text really has.
  const studioAngle = isStudioTextRecord(info)
    ? studioTextAngle(info.rotateAngle, hostLinearMatrix(baked.instance).multiply(matrix))
    : null
  const value = studioAngle == null
    ? loaded
    : { ...loaded, rotateAngle: studioAngle }
  const userScale = textPartUserScale(matrix, baked.instance, info)
  if (!userScale) return { transform: [...baked.part.transform], value, absorbedScale: false, studioAngle }

  // Taken out of the matrix as it is rather than out of its parts: a text turned on an unevenly
  // scaled host has a matrix that position, rotation and scale cannot spell.
  const undo = withoutUserScale(new THREE.Vector3(1, 1, 1), userScale)
  const unscaled = matrix.clone().scale(undo)
  return {
    transform: threeMfTransformFromMatrix(unscaled),
    value: absorbTextScale(value, userScale),
    absorbedScale: true,
    studioAngle
  }
}

/** A session-added part's own transform under its host. */
export function addedPartMatrix(part: Pick<EditorAddedPart, 'position' | 'rotation' | 'scale'>): THREE.Matrix4 {
  return new THREE.Matrix4().compose(
    part.position, new THREE.Quaternion().setFromEuler(part.rotation), part.scale
  )
}

/**
 * Open a text part added this session, folding any gizmo scale into its value.
 *
 * The part is only read. Rewriting its scale here, before any rebuild had landed, left the text at
 * its recorded size whenever the tool was closed again or the rebuild failed.
 */
function openAddedText(added: AddedTextCandidate, host: EditorInstance | null): {
  value: TextToolValue
  absorbedScale: boolean
} {
  const { part } = added
  const info = part.textInfo!
  const value = textToolValueFromInfo(info, part.subtype)
  const userScale = textPartUserScale(addedPartMatrix(part), host, info)
  if (!userScale) return { value, absorbedScale: false }

  return { value: absorbTextScale(value, userScale), absorbedScale: true }
}

/** Choose the existing Text identity before any panel state or scene geometry changes. */
export function resolveEditorTextSession(options: {
  current: TextToolValue
  selectedInstance: EditorInstance | null
  baked: BakedTextCandidate | null
  added: AddedTextCandidate | null
  /** The active plate's objects, to find the host of a session-added part. */
  hostInstances?: readonly EditorInstance[]
}): EditorTextSession {
  const { current, selectedInstance, baked, added } = options
  // Asked before the saved part: a text that is its whole object has no host to be a part of. A text
  // added to such an object is a part like any other, and was picked as one.
  const standalone = added?.part.textInfo ? null : standaloneTextInfo(selectedInstance)
  if (selectedInstance && standalone) {
    const value = textToolValueFromInfo(standalone, 'normal_part')
    // With no surface to sink into, the letters are as thick as all of the record's depth.
    return {
      kind: 'standalone',
      objectKey: selectedInstance.key,
      value: { ...value, thickness: value.thickness + value.embeddedDepth, embeddedDepth: 0 }
    }
  }
  if (baked?.part.textInfo) {
    return {
      kind: 'baked',
      hostKey: baked.instance.key,
      hostId: baked.hostId,
      partIndex: baked.partIndex,
      ...openBakedText(baked)
    }
  }
  if (added?.part.textInfo) {
    const host = options.hostInstances?.find((entry) => entry.key === added.hostInstanceKey) ?? null
    return {
      kind: 'added',
      hostKey: added.hostInstanceKey,
      partKey: added.part.key,
      ...openAddedText(added, host)
    }
  }
  return { kind: 'new', value: freshTextToolValue(current) }
}
