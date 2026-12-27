/**
 * The brim ear tool's own state: the size of new ears, where automatic ones go, and whether the
 * selected object's Brim type will print them. Placing and removing single ears is
 * `useEditorBrimEarActions`.
 */
import { useCallback, useMemo, useState, type MutableRefObject } from 'react'
import type * as THREE from 'three'
import type { ProcessConfigResolver } from '../../components/ProcessSettingsDialog'
import type { SliceSettingsController } from '../../components/library/SliceSettingsPanel'
import { toast } from '../../lib/toast'
import { tr } from '../../localization/i18n'
import type { BrimEarEdit } from './useEditorBrimEarActions'
import { brimEarCorners, firstLayerOutline, largestDetectionRadius, type OutlineLoop } from './lib/brimEarPlacement'
import { DEFAULT_DETECTION_RADIUS_MM, DEFAULT_MAX_ANGLE, defaultHeadDiameter, firstProcessValue, PAINTED_BRIM_TYPE } from './lib/brimEarSettings'
import { collectEditorHelperVolumes } from './lib/editorHelperVolumeCollection'
import { addedPartHostId, type EditorInstance, type EditorPlate, type EditorState } from './lib/editorModel'
import { PlanarClipBudgetError } from './lib/planarTriangleClip'
import { forEachWorldTriangleMesh } from './lib/meshCut'
import { useResolvedProcessConfig } from './lib/useResolvedProcessConfig'

interface BrimEarToolOptions {
  isOpen: boolean
  plate: EditorPlate | null | undefined
  selectedKey: string | null
  stateRef: { readonly current: EditorState | null }
  groupByKeyRef: { readonly current: ReadonlyMap<string, THREE.Group> }
  /** The size the viewport places new ears at; kept in step with the panel. */
  brimEarDiameterRef: MutableRefObject<number>
  perObject: SliceSettingsController['perObjectSettings'] | null
  /** Must be stable; see `useResolvedProcessConfig`. */
  resolveProcessConfig: ProcessConfigResolver | undefined
  editSelectedBrimEars: (edit: BrimEarEdit) => void
  recordSliceConfigHistory: () => void
}

/**
 * The outline the object prints on the bed: its printed parts less its negative ones. Null when it is
 * too intricate to work out.
 */
function objectOutline(state: EditorState | null, instance: EditorInstance, group: THREE.Group): OutlineLoop[] | null {
  const printed: Float32Array[] = []
  forEachWorldTriangleMesh(group, undefined, (_mesh, soup) => printed.push(soup))
  const negative = collectEditorHelperVolumes(state, instance, group)
    .filter((volume) => volume.subtype === 'negative_part').map((volume) => volume.soup)
  try {
    return firstLayerOutline(printed, negative)
  } catch (error) {
    if (error instanceof PlanarClipBudgetError) return null
    throw error
  }
}

export function useEditorBrimEarTool(options: BrimEarToolOptions) {
  const {
    isOpen, plate, selectedKey, stateRef, groupByKeyRef, brimEarDiameterRef, perObject, resolveProcessConfig,
    editSelectedBrimEars, recordSliceConfigHistory
  } = options
  const instance = plate?.instances.find((entry) => entry.key === selectedKey)
  const hostId = instance ? addedPartHostId(instance) : null

  const { config, loading } = useResolvedProcessConfig({
    enabled: isOpen && perObject != null,
    slicerTargetId: perObject?.slicerTargetId ?? '',
    processProfileId: perObject?.processProfileId ?? '',
    sourceFileId: perObject?.sourceFileId ?? null,
    ...(resolveProcessConfig ? { resolveConfig: resolveProcessConfig } : {})
  })
  const inProject = (key: string) => firstProcessValue(perObject?.globalOverrides[key]) ?? firstProcessValue(config?.[key])

  // Follows the process until the user picks a size of their own.
  const [pickedDiameter, setHeadDiameter] = useState<number | null>(null)
  const headDiameter = pickedDiameter
    ?? defaultHeadDiameter(inProject('initial_layer_line_width'), perObject?.visibilityContext.nozzleDiameter ?? null)
  brimEarDiameterRef.current = headDiameter

  const [maxAngle, setMaxAngle] = useState(DEFAULT_MAX_ANGLE)
  const [detectionRadius, setDetectionRadius] = useState(DEFAULT_DETECTION_RADIUS_MM)
  const maxDetectionRadius = useMemo(() => {
    const group = selectedKey ? groupByKeyRef.current.get(selectedKey) : undefined
    return isOpen && instance && group ? largestDetectionRadius(objectOutline(stateRef.current, instance, group) ?? []) : 1
  }, [groupByKeyRef, instance, isOpen, selectedKey, stateRef])

  /** Add an ear to every sharp corner of the object's outline on the bed. */
  const generateEars = useCallback(() => {
    const group = selectedKey ? groupByKeyRef.current.get(selectedKey) : undefined
    if (!instance || !group) return
    const outline = objectOutline(stateRef.current, instance, group)
    if (!outline) {
      toast.error(tr('editor.brim-ears.too-intricate'))
      return
    }
    const spots = brimEarCorners(outline, maxAngle, detectionRadius)
    if (spots.length === 0) {
      toast.info(tr('editor.brim-ears.none-found'))
      return
    }
    editSelectedBrimEars({ kind: 'addAll', group, spots })
  }, [detectionRadius, editSelectedBrimEars, groupByKeyRef, instance, maxAngle, selectedKey, stateRef])

  const ownBrimType = hostId == null ? null : firstProcessValue(perObject?.value[String(hostId)]?.brim_type)
  const brimType = ownBrimType ?? inProject('brim_type')
  // Nothing is said while the preset is still being read, or on a host without process settings.
  const willNotPrint = perObject != null && hostId != null && !loading && brimType !== PAINTED_BRIM_TYPE

  /** Set the selected object's own Brim type so that its ears print. */
  const setPaintedBrimType = useCallback(() => {
    if (!perObject || hostId == null) return
    recordSliceConfigHistory()
    const key = String(hostId)
    perObject.onChange({ ...perObject.value, [key]: { ...perObject.value[key], brim_type: PAINTED_BRIM_TYPE } })
  }, [hostId, perObject, recordSliceConfigHistory])

  return {
    headDiameter, setHeadDiameter,
    maxAngle, setMaxAngle,
    detectionRadius: Math.min(detectionRadius, maxDetectionRadius), setDetectionRadius, maxDetectionRadius,
    generateEars, willNotPrint, setPaintedBrimType
  }
}

export type EditorBrimEarTool = ReturnType<typeof useEditorBrimEarTool>
