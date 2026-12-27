/**
 * The scene's side of carrying paint through a tool: reads each mesh's painting and material off
 * the object on screen, and writes a result's painting into the editor state.
 *
 * `paintReproject.ts` does the geometry and knows nothing of the editor; this is what feeds it.
 */
import * as THREE from 'three'
import { currentPaint } from './clonePart'
import { effectivePartFilamentId, type EditorInstance, type EditorState } from './editorModel'
import { forEachWorldTriangleMesh, type WorldTriangleOptions } from './meshCut'
import { TRIANGLE_PAINT_SOURCES } from './meshParseCore'
import { meshPaintKey } from './meshPaintKey'
import type { PaintByKey, PaintSource } from './paintReproject'

/**
 * Turns a stored material id into the one that prints: none set, or one since removed from the
 * project, is the project's first. The editor's own rule (`resolveColorFilamentId`), passed in so
 * a material written into colour paint is numbered exactly as the viewport colours it.
 */
export type FilamentResolver = (id: number | null) => number | null

/** For a caller with no project to ask: ids as stored, and the first slot for none. */
const storedFilamentId: FilamentResolver = (id) => id ?? 1

/** The material an object's own unpainted faces print in. */
export function instanceFilamentId(
  instance: Pick<EditorInstance, 'filamentId'>,
  resolve: FilamentResolver = storedFilamentId
): number {
  return resolve(instance.filamentId) ?? 1
}

/** A tag on a mesh or the nearest group above it. */
function ancestorTag<T>(mesh: THREE.Object3D, name: string): T | undefined {
  for (let node: THREE.Object3D | null = mesh; node; node = node.parent) {
    const tag = node.userData[name] as T | undefined
    if (tag !== undefined) return tag
  }
  return undefined
}

/** The material one mesh of an object prints in, by the rule the viewport colours it with. */
function meshFilamentId(state: EditorState, instance: EditorInstance, mesh: THREE.Mesh, resolve: FilamentResolver): number {
  const own = instanceFilamentId(instance, resolve)
  const resolved = (id: number | null | undefined) => (id == null ? own : resolve(id) ?? own)
  const addedKey = ancestorTag<string>(mesh, 'addedPartKey')
  if (addedKey) {
    const added = Object.values(state.addedParts ?? {}).flat().find((part) => part.key === addedKey)
    return resolved(added && effectivePartFilamentId(added, instance.filamentId))
  }
  const partRef = ancestorTag<{ partIndex: number }>(mesh, 'partRef') ?? ancestorTag<{ partIndex: number }>(mesh, 'importPartRef')
  const part = partRef ? instance.parts.find((entry) => entry.partIndex === partRef.partIndex) : undefined
  return resolved(part && effectivePartFilamentId(part, instance.filamentId))
}

/**
 * Every printed mesh under `root` as a paint source, in world space.
 *
 * Laid end to end, the sources' triangles ARE `collectWorldTriangles(root, options)`: both come
 * from one walk, so a tool can use the joined soup as its geometry and these as its paint.
 */
export function collectPaintSources(
  state: EditorState,
  instance: EditorInstance,
  root: THREE.Object3D,
  options?: WorldTriangleOptions,
  resolveFilamentId: FilamentResolver = storedFilamentId
): PaintSource[] {
  const sources: PaintSource[] = []
  forEachWorldTriangleMesh(root, options, (mesh, soup) => {
    sources.push({
      soup,
      paint: currentPaint(state, mesh, meshPaintKey(mesh)),
      filamentId: meshFilamentId(state, instance, mesh, resolveFilamentId)
    })
  })
  return sources
}

/** The sources' triangles laid end to end. */
export function joinSourceSoups(sources: readonly PaintSource[]): Float32Array {
  const joined = new Float32Array(sources.reduce((total, source) => total + source.soup.length, 0))
  let offset = 0
  for (const source of sources) {
    joined.set(source.soup, offset)
    offset += source.soup.length
  }
  return joined
}

/**
 * Set one mesh's painting in the editor state, replacing whatever its key held.
 *
 * Replacing, not merging: the key may be an object whose geometry was just swapped, and paint left
 * over from the old triangles would land on whichever new ones took their numbers.
 */
export function withMeshPaint<State extends Pick<EditorState, 'supportPaint' | 'seamPaint' | 'colorPaint' | 'fuzzyPaint'>>(
  state: State,
  paintKey: string,
  paint: PaintByKey
): State {
  const next = { ...state }
  for (const { userDataKey } of TRIANGLE_PAINT_SOURCES) {
    const codes = paint[userDataKey]
    const hasCodes = codes != null && Object.keys(codes).length > 0
    if (!hasCodes && state[userDataKey]?.[paintKey] === undefined) continue
    const channel = { ...(state[userDataKey] ?? {}) }
    if (hasCodes) channel[paintKey] = codes
    else delete channel[paintKey]
    next[userDataKey] = channel
  }
  return next
}
