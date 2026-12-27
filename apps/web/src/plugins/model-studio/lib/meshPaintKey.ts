/**
 * Where this session's painting of a mesh on screen is stored.
 *
 * A baked part is an object plus the MESH it draws (parts sharing a mesh share their paint, which is
 * BambuStudio's behaviour). A session-added volume owns its mesh outright and is named by the import
 * that carries it. Reading the tag by hand is how the second case gets missed: painting then runs,
 * updates nothing and draws nothing.
 */
import type * as THREE from 'three'
import { addedPartPaintKey, supportPaintKey } from './editorModel'

/** The mesh's key in the editor's paint maps, or null for a mesh that cannot be painted. */
export function meshPaintKey(mesh: THREE.Mesh): string | null {
  const target = mesh.userData.supportPaintPart as
    | { objectId: number; componentObjectId: number }
    | { addedPartImportId: string }
    | undefined
  if (!target) return null
  return 'addedPartImportId' in target
    ? addedPartPaintKey(target.addedPartImportId)
    : supportPaintKey(target.objectId, target.componentObjectId)
}
