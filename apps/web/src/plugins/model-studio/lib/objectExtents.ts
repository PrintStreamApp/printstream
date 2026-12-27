/**
 * How big an editor object is and where its middle is, read from its printed vertices and cheap
 * enough to ask for on every frame of a drag.
 *
 * Measuring walks every vertex, so the result is kept: the model's reach along a direction of its
 * own depends only on its geometry. Moving a model or scaling it along the bed's axes asks for the
 * same directions again and costs nothing; only a turn asks for new ones. A part that is added,
 * moved or removed changes the signature, and the model is measured again.
 *
 * Only printed geometry counts, as for resting and the selection box (`isViewportAidMesh`).
 */
import * as THREE from 'three'
import { isViewportAidMesh, rotorOf } from '../editorGeometry'

/** One printed mesh with its placement inside the model. */
interface OwnMesh {
  position: THREE.BufferAttribute | THREE.InterleavedBufferAttribute
  toOwn: THREE.Matrix4
}

interface OwnGeometry {
  signature: string
  meshes: OwnMesh[]
  /** From the lowest to the highest point along a direction of the model's own. */
  spans: Map<string, readonly [min: number, max: number]>
}

const measuredGeometry = new WeakMap<THREE.Object3D, OwnGeometry>()

/** Enough for the directions in use at once. A long turn asks for new ones on every frame. */
const MAX_KEPT_SPANS = 64

const OWN_AXES = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)] as const

/** Collect the printed meshes under a node with their placement inside the model. */
function collectOwnMeshes(node: THREE.Object3D, toOwn: THREE.Matrix4, meshes: OwnMesh[], signature: string[]): void {
  const mesh = node as THREE.Mesh
  if (mesh.isMesh && !isViewportAidMesh(mesh)) {
    const position = mesh.geometry.getAttribute('position')
    if (position && position.count > 0) {
      meshes.push({ position, toOwn })
      signature.push(mesh.geometry.uuid, String(position.count), toOwn.elements.join(','))
    }
  }
  for (const child of node.children) {
    if (child.matrixAutoUpdate) child.updateMatrix()
    collectOwnMeshes(child, toOwn.clone().multiply(child.matrix), meshes, signature)
  }
}

/** The model's printed geometry in the frame its shape is applied to. */
function ownGeometry(group: THREE.Object3D): OwnGeometry {
  const meshes: OwnMesh[] = []
  const parts: string[] = []
  collectOwnMeshes(rotorOf(group), new THREE.Matrix4(), meshes, parts)
  const signature = parts.join('|')

  const known = measuredGeometry.get(group)
  if (known?.signature === signature) return known
  const measured = { signature, meshes, spans: new Map() }
  measuredGeometry.set(group, measured)
  return measured
}

/** How far the model reaches along a direction of its own, as the lowest and highest value there. */
function spanAlong(geometry: OwnGeometry, direction: THREE.Vector3): readonly [number, number] {
  const key = direction.toArray().map((value) => Math.round(value * 1e9)).join(',')
  const known = geometry.spans.get(key)
  if (known) return known

  let min = Infinity
  let max = -Infinity
  for (const { position, toOwn } of geometry.meshes) {
    // Along this direction a vertex's value is one row of numbers, so nothing is built per vertex.
    const e = toOwn.elements
    const x = direction.x * e[0]! + direction.y * e[1]! + direction.z * e[2]!
    const y = direction.x * e[4]! + direction.y * e[5]! + direction.z * e[6]!
    const z = direction.x * e[8]! + direction.y * e[9]! + direction.z * e[10]!
    const offset = direction.x * e[12]! + direction.y * e[13]! + direction.z * e[14]!
    for (let index = 0; index < position.count; index += 1) {
      const value = x * position.getX(index) + y * position.getY(index) + z * position.getZ(index) + offset
      if (value < min) min = value
      if (value > max) max = value
    }
  }

  if (geometry.spans.size >= MAX_KEPT_SPANS) geometry.spans.clear()
  geometry.spans.set(key, [min, max])
  return [min, max]
}

/** The model's box along its own axes, before its shape is applied. Empty without printed geometry. */
export function ownBox(group: THREE.Object3D): THREE.Box3 {
  const geometry = ownGeometry(group)
  const box = new THREE.Box3()
  if (geometry.meshes.length === 0) return box
  const [x, y, z] = OWN_AXES.map((axis) => spanAlong(geometry, axis)) as [readonly [number, number], readonly [number, number], readonly [number, number]]
  box.min.set(x[0], y[0], z[0])
  box.max.set(x[1], y[1], z[1])
  return box
}

/**
 * The box the printed model covers on the bed, exact for a turned or sheared one too.
 *
 * @param shape the model's rotation, scale and shear in one matrix, without its position
 */
export function printedBox(group: THREE.Object3D, shape: THREE.Matrix4): THREE.Box3 {
  const geometry = ownGeometry(group)
  const box = new THREE.Box3()
  if (geometry.meshes.length === 0) return box
  const e = shape.elements
  for (const [index, axis] of (['x', 'y', 'z'] as const).entries()) {
    // A row of the matrix says which of the model's own directions ends up along this bed axis.
    const direction = new THREE.Vector3(e[index]!, e[index + 4]!, e[index + 8]!)
    const stretch = direction.length()
    const [min, max] = stretch > 0 ? spanAlong(geometry, direction.divideScalar(stretch)) : [0, 0]
    box.min[axis] = group.position[axis] + min * stretch
    box.max[axis] = group.position[axis] + max * stretch
  }
  return box
}
