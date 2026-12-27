/**
 * Which file the editor's models came from, and the placement of a revised file by it.
 *
 * `@printstream/shared` owns the record (`three-mf/mesh-source.ts`). Here it is taken from a model
 * the user loads, and used the way BambuStudio's Replace does (`Plater.cpp:16088`): the old and the
 * new file are laid over each other by their own coordinates, so what did not change stays put.
 */
import * as THREE from 'three'
import type { StagedImport } from '@printstream/shared'
import { shiftedMeshSource, type MeshPoint, type MeshSource } from '@printstream/shared/three-mf'
import { createThreeMfMatrix } from './threeMfScene'
import { composeTSRMatrix, effectiveAddedParts, type EditorInstance, type EditorState } from './editorModel'

/** What a freshly loaded model's solid says about its file, or undefined when the file does not say. */
export function importedMeshSource(staged: StagedImport, partIndex: number): MeshSource | undefined {
  const offset = staged.parts[partIndex]?.sourceOffset
  return offset ? { file: `${staged.name}.${staged.format}`, offset } : undefined
}

/** The same for a model loaded as ONE part whose mesh was then moved to put `centre` on its origin. */
export function importedPartSource(staged: StagedImport, centre: MeshPoint): MeshSource | undefined {
  const source = staged.parts.length === 1 ? importedMeshSource(staged, 0) : undefined
  return source && shiftedMeshSource(source, centre)
}

/**
 * Note on a new object which file each of its solids came from. Only for a model the USER loaded: a
 * mesh the editor made itself goes through the same staging, but no file ever held it.
 */
export function rememberImportSource(instance: EditorInstance, staged: StagedImport): void {
  if (instance.parts.length === 0) {
    const source = importedMeshSource(staged, 0)
    if (source) instance.meshSource = source
    return
  }
  instance.parts = instance.parts.map((part) => {
    const source = importedMeshSource(staged, part.partIndex)
    return source ? { ...part, meshSource: source } : part
  })
}

/** One volume's record and how it stands in its object. */
interface PlacedSource {
  source: MeshSource | undefined
  transform: () => THREE.Matrix4
}

/** The volumes an object is made of, as {@link objectSourceOffset} needs them. */
function placedSources(state: EditorState, instance: EditorInstance): PlacedSource[] {
  const hasBody = instance.parts.length === 0 && !instance.bodyRemoved
  return [
    ...(hasBody ? [{ source: instance.meshSource, transform: () => new THREE.Matrix4() }] : []),
    ...instance.parts.map((part) => ({ source: part.meshSource, transform: () => createThreeMfMatrix(part.transform) })),
    ...effectiveAddedParts(state, instance).map((part) => ({
      source: part.meshSource,
      transform: () => new THREE.Matrix4().compose(part.position, new THREE.Quaternion().setFromEuler(part.rotation), part.scale)
    }))
  ]
}

/**
 * Where the origin of an object of ONE volume was in the file it came from. Null for an object of
 * several, for a volume turned or scaled inside its object, and when the file is not known.
 */
export function objectSourceOffset(state: EditorState, instance: EditorInstance): MeshPoint | null {
  const volumes = placedSources(state, instance)
  const [only] = volumes
  if (volumes.length !== 1 || !only?.source) return null

  const { elements } = only.transform()
  const isMovedOnly = new THREE.Matrix4().identity().elements
    .every((value, index) => index >= 12 || Math.abs(elements[index]! - value) < 1e-6)
  if (!isMovedOnly) return null
  return shiftedMeshSource(only.source, { x: -elements[12]!, y: -elements[13]!, z: -elements[14]! }).offset
}

/**
 * Move a replaced object sideways to where its new file has it, seen from where the old one stood.
 *
 * Height is left alone: standing the new model on the bed, or as deep in it as the old one, has
 * settled that (`replaceInstanceGeometry`), as BambuStudio does after its own shift.
 *
 * @param before The object as it was. `after` has taken over its rotation and scale.
 * @param oldOffset {@link objectSourceOffset} of the old geometry.
 * @param newOffset The same of the new file.
 */
export function placeBySourceOffset(
  after: EditorInstance, before: EditorInstance, oldOffset: MeshPoint, newOffset: MeshPoint
): void {
  const basis = after.exactMatrix
    ? createThreeMfMatrix(after.exactMatrix).setPosition(0, 0, 0)
    : composeTSRMatrix(new THREE.Vector3(), after.rotation, after.scale)
  const shift = new THREE.Vector3(newOffset.x - oldOffset.x, newOffset.y - oldOffset.y, newOffset.z - oldOffset.z)
    .applyMatrix4(basis)
  after.position.setX(before.position.x + shift.x).setY(before.position.y + shift.y)
  if (after.exactMatrix) after.exactMatrix.splice(9, 3, ...after.position.toArray())
}
