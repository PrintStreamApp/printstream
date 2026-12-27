/**
 * Puts an object back on the bed after one of its parts was moved, turned, scaled or mirrored, by the
 * rules an object itself follows (`bedRest.ts`). BambuStudio ends every gesture on a part the same way
 * (`GLCanvas3D::do_move`, `do_rotate`, `do_scale`, `do_mirror`): a part may be all an object stands
 * on, so without it the object would hang in the air, and be saved and sliced like that.
 *
 * A part belongs to every copy of its object. The copies on the plate in view are measured as they
 * are drawn. Those on other plates have nothing in the scene, so the copy in view is measured for
 * them, the way they stand.
 */
import * as THREE from 'three'
import { printableMeshBox } from '../editorGeometry'
import { isSunkenBox, liftAfterMove, liftAfterReshape } from './bedRest'
import { addedPartHostId, instancePlacementTransform, raiseInstance, type EditorInstance, type EditorState } from './editorModel'
import { printedBox } from './objectExtents'
import { createThreeMfMatrix } from './threeMfScene'

/** What was done to the part, which decides whether an object that stood on the bed may now be sunk. */
export type PartChange = 'move' | 'reshape'

export interface PartHostRestContext {
  state: EditorState | null
  groupByKey: ReadonlyMap<string, THREE.Group>
  writeBackGroupTransform: (group: THREE.Object3D) => void
}

/** BambuStudio's `EPSILON`: less than this is rounding, and is not worth a new height. */
const NEGLIGIBLE_MM = 1e-4

/** The object a part's node is drawn in. */
function hostGroupOf(part: THREE.Object3D): THREE.Object3D | null {
  let node: THREE.Object3D | null = part
  while (node && typeof node.userData.instanceKey !== 'string') node = node.parent
  return node
}

/** What an undrawn copy covers, measured on the drawn one. */
function boxOfCopy(drawn: THREE.Object3D, copy: EditorInstance): THREE.Box3 {
  const shape = createThreeMfMatrix(instancePlacementTransform(copy))
  const height = new THREE.Vector3().setFromMatrixPosition(shape).z
  return printedBox(drawn, shape).translate(new THREE.Vector3(0, 0, height - drawn.position.z))
}

/**
 * Call before a part changes; the returned function settles every copy of its object afterwards.
 * It must only be called once the gesture is over: settling during a drag moves the part away from
 * the pointer.
 */
export function watchPartHost(context: PartHostRestContext, part: THREE.Object3D, change: PartChange): () => void {
  const { state, groupByKey, writeBackGroupTransform } = context
  const drawn = hostGroupOf(part)
  const instances = state?.plates.flatMap((plate) => plate.instances) ?? []
  const host = instances.find((instance) => instance.key === drawn?.userData.instanceKey)
  const hostId = host ? addedPartHostId(host) : null
  if (!drawn || !host) return () => {}

  const copies = hostId === null ? [host] : instances.filter((instance) => addedPartHostId(instance) === hostId)
  const boxOf = (copy: EditorInstance): THREE.Box3 => {
    const group = groupByKey.get(copy.key)
    return group ? printableMeshBox(group) : boxOfCopy(drawn, copy)
  }
  // Measuring walks every vertex, and only a reshape asks where the object was before.
  const sunken = new Set(change === 'move' ? [] : copies.filter((copy) => isSunkenBox(boxOf(copy))))

  return () => {
    for (const copy of copies) {
      const box = boxOf(copy)
      const lift = change === 'move' ? liftAfterMove(box) : liftAfterReshape(box, sunken.has(copy))
      if (Math.abs(lift) <= NEGLIGIBLE_MM) continue
      const group = groupByKey.get(copy.key)
      if (group) {
        group.position.z += lift
        writeBackGroupTransform(group)
      } else {
        raiseInstance(copy, lift)
      }
    }
  }
}
