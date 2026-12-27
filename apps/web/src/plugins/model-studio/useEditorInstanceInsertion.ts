/**
 * Owns insertion of new and staged instances into the active plate. The shared
 * placement helper enforces material and collision rules for every caller;
 * accepted source colours join the same undo frame as the imported geometry.
 */
import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import type { StagedImport } from '@printstream/shared'
import type * as THREE from 'three'
import type { SliceSettingsController } from '../../components/library/SliceSettingsPanel'
import { toast } from '../../lib/toast'
import { insertEditorInstance, type EditorInstanceFootprint } from './lib/editorInstanceInsertion'
import { addedPartHostId, instanceFromStagedImport, stagedFootprint, supportPaintKey,
  type EditorInstance, type EditorState } from './lib/editorModel'
import type { EditorImportStore } from './lib/editorImportStore'
import type { SourceColorPaintCommit } from './lib/editorGeometryReplacement'
import { rememberImportSource } from './lib/importedMeshSource'
import { triangleSoupToBinaryStl } from './lib/meshCut'
import { PRIMITIVE_ADDED_MESSAGES, PRIMITIVE_LABELS, primitiveTriangleSoup, type PrimitiveKind } from './lib/primitives'
import { tr } from '../../localization/i18n'

interface EditorInstanceInsertionOptions {
  activePlateIndex: number
  sliceConfigRef: MutableRefObject<SliceSettingsController | undefined>
  stateRef: MutableRefObject<EditorState | null>
  setState: Dispatch<SetStateAction<EditorState | null>>
  groupsRef: MutableRefObject<Map<string, THREE.Group>>
  updatePlates: Parameters<typeof insertEditorInstance>[0]['updatePlates']
  setSelectedKey: Dispatch<SetStateAction<string | null>>
  importStore: Pick<EditorImportStore, 'meshUrl' | 'stageFile'>
  setImporting: Dispatch<SetStateAction<boolean>>
}

/** Return the common insertion gate plus staged-model and built-in primitive actions. */
/** Below this a mesh encloses nothing, in mm3 (`zero_volume`, BambuStudio's `Model.cpp`). */
const NO_VOLUME = 1e-10

export function useEditorInstanceInsertion({
  activePlateIndex,
  sliceConfigRef,
  stateRef,
  setState,
  groupsRef,
  updatePlates,
  setSelectedKey,
  importStore,
  setImporting
}: EditorInstanceInsertionOptions) {
  const addInstanceToActivePlate = useCallback((
    instance: EditorInstance,
    footprint?: EditorInstanceFootprint,
    options: { recordHistory?: boolean } = {}
  ) => insertEditorInstance({
    instance,
    footprint,
    recordHistory: options.recordHistory,
    projectFilamentCount: sliceConfigRef.current?.projectFilaments?.length ?? 0,
    activePlateIndex,
    state: stateRef.current,
    groups: groupsRef.current,
    updatePlates,
    selectInstance: setSelectedKey
  }), [activePlateIndex, sliceConfigRef, stateRef, groupsRef, updatePlates, setSelectedKey])

  const addStagedImport = useCallback((
    staged: StagedImport,
    sourceColorPaint?: SourceColorPaintCommit,
    options: {
      recordHistory?: boolean
      scale?: number
      /** A solid the editor made itself, which came from no file. */
      isPrimitive?: boolean
    } = {}
  ) => {
    // BambuStudio drops these from an import too. An older server sends no volume to judge by.
    if (staged.volume !== undefined && staged.volume < NO_VOLUME) {
      toast.error(tr('editor.import.no-volume', { name: staged.name }))
      return false
    }
    // Foreign meshes keep file-local coordinates; the staged footprint lets placement centre
    // their visible bounds at a free bed spot instead of centring an arbitrary file origin.
    const instance = instanceFromStagedImport(staged, importStore.meshUrl)
    if (!options.isPrimitive) rememberImportSource(instance, staged)
    const scale = options.scale ?? 1
    instance.scale.setScalar(scale)
    const { center, size } = stagedFootprint(staged)
    const footprint = {
      center: { x: center.x * scale, y: center.y * scale },
      size: { width: size.width * scale, depth: size.depth * scale }
    }
    if (sourceColorPaint) instance.filamentId = sourceColorPaint.filamentId
    const added = addInstanceToActivePlate(instance, footprint, options)
    if (!added) return false
    if (!sourceColorPaint) return true
    const paintByPart = { 0: sourceColorPaint.colorPaint, ...sourceColorPaint.otherPartColorPaint }
    const paintedParts = Object.entries(paintByPart).filter(([, paint]) => Object.keys(paint).length > 0)
    if (paintedParts.length === 0) return true
    const hostId = addedPartHostId(instance)
    if (hostId == null) return true
    // No second checkpoint: accepting colour and geometry is one user import action.
    setState((current) => current ? {
      ...current,
      colorPaint: {
        ...(current.colorPaint ?? {}),
        // A staged model's parts are keyed by their index (see `instanceFromStagedImport`).
        ...Object.fromEntries(paintedParts.map(([partIndex, paint]) => [supportPaintKey(hostId, Number(partIndex)), paint]))
      }
    } : current)
    return true
  }, [addInstanceToActivePlate, importStore.meshUrl, setState])

  /** Stage a built-in solid and insert it through the same placement gate as a file import. */
  const addPrimitive = useCallback(async (kind: PrimitiveKind) => {
    if (!stateRef.current?.plates.some((plate) => plate.index === activePlateIndex)) return
    setImporting(true)
    try {
      const stl = triangleSoupToBinaryStl(primitiveTriangleSoup(kind))
      const file = new File([stl], `${PRIMITIVE_LABELS[kind]}.stl`, { type: 'application/octet-stream' })
      const staged = await importStore.stageFile(file, 'object')
      if (addStagedImport(staged, undefined, { isPrimitive: true })) toast.success(PRIMITIVE_ADDED_MESSAGES[kind]())
    } catch (error) {
      toast.error(error instanceof Error ? error.message : tr('editor.primitive.add-failed'))
    } finally {
      setImporting(false)
    }
  }, [activePlateIndex, addStagedImport, importStore, setImporting, stateRef])

  return { addInstanceToActivePlate, addStagedImport, addPrimitive }
}
