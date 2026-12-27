/**
 * Which of the active plate's objects have reversed faces, for the object list's mark.
 *
 * The mesh worker decides it per mesh (`lib/meshWinding.ts`); this only reads the built scene, once
 * each time a build finishes, so dragging an object costs nothing.
 */
import { useEffect, useState, type MutableRefObject } from 'react'
import type * as THREE from 'three'
import { isViewportAidMesh } from './editorGeometry'
import { REVERSED_FACES_USER_DATA_KEY } from './lib/meshParseCore'

const NONE: ReadonlySet<string> = new Set()

/** Return the instance keys to mark; empty while the scene is building. */
export function useEditorReversedFaces(
  groupByKeyRef: MutableRefObject<Map<string, THREE.Group>>,
  building: boolean,
  activePlate: unknown
): ReadonlySet<string> {
  const [keys, setKeys] = useState(NONE)
  useEffect(() => {
    if (building) return
    const found = [...groupByKeyRef.current]
      .filter(([, group]) => groupHasReversedFaces(group))
      .map(([key]) => key)
    setKeys((previous) => sameKeys(previous, found) ? previous : new Set(found))
  }, [groupByKeyRef, building, activePlate])
  return keys
}

function groupHasReversedFaces(group: THREE.Group): boolean {
  let found = false
  group.traverse((child) => {
    const mesh = child as THREE.Mesh
    if (!mesh.isMesh || isViewportAidMesh(mesh)) return
    if (mesh.geometry.userData[REVERSED_FACES_USER_DATA_KEY] === true) found = true
  })
  return found
}

function sameKeys(previous: ReadonlySet<string>, next: readonly string[]): boolean {
  return previous.size === next.length && next.every((key) => previous.has(key))
}
