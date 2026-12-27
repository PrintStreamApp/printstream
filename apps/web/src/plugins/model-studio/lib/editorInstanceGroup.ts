/**
 * Builds one editor instance group around the saved-project and staged-import mesh builders.
 * The group owns placement, empty-object disposal, and the two session overlays. Live getters
 * preserve material and state reads without rebuilding geometry after every swatch change.
 */
import * as THREE from 'three'
import {
  effectiveAddedParts,
  effectiveBrimEars,
  type EditorBrimEar,
  type EditorInstance,
  type EditorState
} from './editorModel'
import { createThreeMfMatrix, disposeObject3D } from './threeMfScene'
import { poseGroupFromInstance } from './editorObjectPose'
import { measuredAddedPartMeshes } from './measuredPartObject'
import type { LayerBandUniforms } from '../editorGeometry'
import { buildImportedInstanceMeshes } from './editorImportedInstanceMeshes'
import { buildSavedInstanceMeshes } from './editorSavedInstanceMeshes'

interface InstanceGroupBuilderOptions {
  getState: () => EditorState | null
  resolveColorFilamentId: (id: number | null) => number | null
  getFilamentColors: () => Readonly<Record<number, string>> | null
  getLayerBandUniforms: () => LayerBandUniforms
  fetchGeometry: (entryPath: string) => Promise<Map<number, THREE.BufferGeometry>>
  fetchImportGeometry: (importId: string, partIndex?: number) => Promise<THREE.BufferGeometry>
  seedPaintOverlays: (mesh: THREE.Mesh, paintKey: string, instanceKey: string) => void
  addBrimEarMarkers: (group: THREE.Group, ears: EditorBrimEar[]) => void
  addSessionPartMeshes: (group: THREE.Group, instance: EditorInstance) => void
}

/** What a built group is for. */
export interface InstanceGroupPurpose {
  /**
   * The group is measured and thrown away, never drawn: it stands exactly as the scene's would, but
   * holds only the printed meshes, without outlines, materials, paint or brim ear markers.
   */
  measureOnly?: boolean
  /**
   * The group is drawn once, for a plate's picture on its tile. A part of many triangles gets no
   * edge outlines there: they cost the page far more than the rest of the picture, and at that size
   * they are finer than a pixel on such a part.
   */
  forPicture?: boolean
}

/** The most triangles a part may have to be drawn with its outlines in a plate's picture. */
const PICTURE_OUTLINE_TRIANGLES = 10_000

/** Builds one instance as the viewport shows it, or bare for measuring. */
export type InstanceGroupBuilder = (instance: EditorInstance, purpose?: InstanceGroupPurpose) => Promise<THREE.Group | null>

/**
 * Return an async group builder. A saved object with no source or session-added geometry
 * returns null after disposing its empty group; a staged import may have a removed body.
 */
export function createEditorInstanceGroupBuilder(options: InstanceGroupBuilderOptions): InstanceGroupBuilder {
  const {
    getState,
    resolveColorFilamentId,
    getFilamentColors,
    getLayerBandUniforms,
    fetchGeometry,
    fetchImportGeometry,
    seedPaintOverlays,
    addBrimEarMarkers,
    addSessionPartMeshes
  } = options

  return async (instance, { measureOnly = false, forPicture = false } = {}) => {
    const outlineTriangleLimit = forPicture ? PICTURE_OUTLINE_TRIANGLES : undefined
    const group = new THREE.Group()
    group.userData.instanceKey = instance.key
    // Rotation belongs inside the outer scale so gizmo scaling follows bed axes.
    const rotor = new THREE.Group()
    group.add(rotor)
    group.userData.rotor = rotor

    const meshFilamentId = resolveColorFilamentId(instance.filamentId)
    const meshColor = (meshFilamentId != null && getFilamentColors()?.[meshFilamentId]) || instance.color
    // The part builders need the complete world transform to choose bed clearance materials.
    const placement = instance.exactMatrix
      ? createThreeMfMatrix(instance.exactMatrix)
      : new THREE.Matrix4().compose(
        instance.position,
        new THREE.Quaternion().setFromEuler(instance.rotation),
        instance.scale
      )

    if (instance.source.kind === 'import') {
      await buildImportedInstanceMeshes({
        instance,
        rotor,
        placement,
        meshColor,
        meshFilamentId,
        getState,
        resolveColorFilamentId,
        getFilamentColors,
        getLayerBandUniforms,
        fetchImportGeometry,
        seedPaintOverlays,
        measureOnly,
        outlineTriangleLimit
      })
    } else {
      const placedParts = await buildSavedInstanceMeshes({
        instance,
        rotor,
        placement,
        meshColor,
        getState,
        resolveColorFilamentId,
        getFilamentColors,
        getLayerBandUniforms,
        fetchGeometry,
        fetchImportGeometry,
        seedPaintOverlays,
        measureOnly,
        outlineTriangleLimit
      })
      // Session-added volumes can be an object's only geometry. A helper-only object must
      // remain visible so the user can fix it, even though it has no printed part.
      if (placedParts === 0 && effectiveAddedParts(getState(), instance).length === 0) {
        disposeObject3D(group)
        return null
      }
    }

    poseGroupFromInstance(group, instance)

    if (measureOnly) {
      for (const mesh of measuredAddedPartMeshes(effectiveAddedParts(getState(), instance))) rotor.add(mesh)
      return group
    }
    addBrimEarMarkers(group, effectiveBrimEars(getState(), instance))
    addSessionPartMeshes(group, instance)
    return group
  }
}
