/**
 * How an object in the scene holds its placement, and the one way to turn it.
 *
 * An object group carries the position and the scale, its inner rotor the rotation, so a point of
 * the model is rotated first and then scaled along the BED's axes. Every shape the editor makes by
 * scaling fits that. A model that is stretched in one direction and then turned does not: position,
 * scale and rotation cannot describe it. Such an object holds its shape exactly: the rotor renders
 * from its own matrix (`matrixAutoUpdate` off), which is rotation, scale and shear in one.
 *
 * In both forms `group.position` places the object and `group.scale` scales it along the bed's axes,
 * so code that moves or scales an object needs no case for the exact one. Only a TURN has to come
 * here: writing to the rotor's rotation would turn the model inside its scale and stretch it along
 * another of its directions. BambuStudio turns the finished shape (`Selection::rotate`,
 * `ModelInstance::rotate`), and so does everything in this module, whatever form the object is in.
 *
 * The rotation SHOWN for an exact object is the turn it has from an upright one, the rotation part
 * of its polar decomposition. The rotor keeps it in its idle `rotation`, so a typed angle is shown
 * as it was typed.
 *
 * `EditorInstance.exactMatrix` stores the exact form; `poseGroupFromInstance` and
 * `editorObjectTransformWriteback.ts` go between the two.
 */
import * as THREE from 'three'
import { printableMeshBox, restObjectOnBed, rotorOf } from '../editorGeometry'
import { decomposeInstanceTransform, exactTransformIfShearing, type EditorInstance } from './editorModel'
import { aboutPoint, minEnclosingSphereCenter } from './multiSelectionTransform'
import { ownBox, printedBox } from './objectExtents'
import { createThreeMfMatrix } from './threeMfScene'

/** How far a matrix element may be off and still count as the same shape, as when a file is opened. */
const SAME_SHAPE_TOLERANCE = 1e-6

/** Scale factors below this cannot be divided by. */
const LEAST_SCALE = 1e-9

/** The size no model is scaled beyond along any axis, in mm. BambuStudio's `MAX_NUM`. */
const MAX_SIZE_MM = 9999.99

/**
 * Along which axes a scale stretches: the bed's, or the model's own. BambuStudio's "World
 * coordinates" and "Object coordinates". Its Scale tool starts with the bed's.
 */
export type ScaleCoordinates = 'world' | 'object'

/** The 12-element 3MF form of a matrix: the 3x3 part column by column, then the translation. */
function toThreeMfTransform(matrix: THREE.Matrix4): number[] {
  const e = matrix.elements
  return [e[0]!, e[1]!, e[2]!, e[4]!, e[5]!, e[6]!, e[8]!, e[9]!, e[10]!, e[12]!, e[13]!, e[14]!]
}

/** Whether the object's shape is one that position, scale and rotation cannot describe. */
export function holdsExactShape(group: THREE.Object3D): boolean {
  const rotor = rotorOf(group)
  return rotor !== group && !rotor.matrixAutoUpdate
}

/** Rotation, scale and shear of the object in one matrix, without its position. */
function shapeMatrix(group: THREE.Object3D): THREE.Matrix4 {
  const rotor = rotorOf(group)
  if (rotor === group) {
    return new THREE.Matrix4().compose(new THREE.Vector3(), group.quaternion, group.scale)
  }
  if (rotor.matrixAutoUpdate) rotor.updateMatrix()
  return new THREE.Matrix4().makeScale(group.scale.x, group.scale.y, group.scale.z).multiply(rotor.matrix)
}

/** Whether the 3x3 part is a plain rotation. */
function isRotation(matrix: THREE.Matrix4): boolean {
  const linear = new THREE.Matrix3().setFromMatrix4(matrix)
  if (linear.determinant() < 0) return false
  const product = linear.clone().multiply(linear.clone().transpose()).elements
  return product.every((value, index) => Math.abs(value - (index % 4 === 0 ? 1 : 0)) < SAME_SHAPE_TOLERANCE)
}

/**
 * The rotation part of a matrix that does not mirror: the proper rotation closest to it. Newton's
 * iteration for the polar decomposition, averaging the matrix with the inverse of its transpose.
 */
function rotationPart(matrix: THREE.Matrix4): THREE.Quaternion {
  const rotation = new THREE.Matrix3().setFromMatrix4(matrix)
  for (let round = 0; round < 60; round += 1) {
    const inverseTranspose = rotation.clone().invert().transpose().elements
    let change = 0
    rotation.elements.forEach((value, index) => {
      const next = (value + inverseTranspose[index]!) / 2
      change = Math.max(change, Math.abs(next - value))
      rotation.elements[index] = next
    })
    if (change < 1e-14) break
  }
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().setFromMatrix3(rotation)).normalize()
}

const isSameRotation = (a: THREE.Quaternion, b: THREE.Quaternion): boolean => Math.abs(a.dot(b)) > 1 - 1e-12

/** The signs of a scale: along which of the bed's axes it mirrors, as factors of 1 and -1. */
function signsOf({ x, y, z }: THREE.Vector3): THREE.Vector3 {
  return new THREE.Vector3(x < 0 ? -1 : 1, y < 0 ? -1 : 1, z < 0 ? -1 : 1)
}

/** The rotation of a shape once the mirroring in front of it is taken off. */
function rotationBehind(mirror: THREE.Vector3, shape: THREE.Matrix4): THREE.Quaternion {
  return rotationPart(new THREE.Matrix4().makeScale(mirror.x, mirror.y, mirror.z).multiply(shape))
}

/** Every way to mirror along the bed's axes; the first of each handedness is the one to assume. */
const MIRRORS = [[1, 1, 1], [-1, 1, 1], [1, -1, 1], [1, 1, -1], [-1, -1, -1], [-1, -1, 1], [-1, 1, -1], [1, -1, -1]]
  .map(([x, y, z]) => new THREE.Vector3(x, y, z))

/**
 * Which of the bed's axes the shape is mirrored along, as factors of 1 and -1. An exact shape does
 * not say: mirrored along Y is mirrored along X and turned by half. The rotation kept beside it
 * does. Without one that fits, a mirrored shape counts as mirrored along X, as
 * `decomposeInstanceTransform` reads it.
 */
function mirrorOf(group: THREE.Object3D, shape: THREE.Matrix4): THREE.Vector3 {
  if (!holdsExactShape(group)) return signsOf(group.scale)
  const kept = rotorOf(group).quaternion
  const possible = MIRRORS.filter(({ x, y, z }) => x * y * z * shape.determinant() > 0)
  return (possible.find((mirror) => isSameRotation(rotationBehind(mirror, shape), kept)) ?? possible[0] ?? MIRRORS[0]!).clone()
}

/** The rotation the object is shown with, in the panel and to the rotation fields. */
export function shownRotation(group: THREE.Object3D): THREE.Euler {
  const rotor = rotorOf(group)
  if (!holdsExactShape(group)) return rotor.rotation.clone()

  const shape = shapeMatrix(group)
  const rotation = rotationBehind(mirrorOf(group, shape), shape)
  // One rotation has several sets of angles. The ones it was given are the ones to show.
  return isSameRotation(rotation, rotor.quaternion) ? rotor.rotation.clone() : new THREE.Euler().setFromQuaternion(rotation, 'XYZ')
}

/** The scale the object is shown with: how far it is stretched along each of the bed's axes. */
export function shownScale(group: THREE.Object3D): THREE.Vector3 {
  if (!holdsExactShape(group)) return group.scale.clone()
  const shape = shapeMatrix(group)
  const { x, y, z } = decomposeInstanceTransform(toThreeMfTransform(shape)).scale
  return new THREE.Vector3(Math.abs(x), Math.abs(y), Math.abs(z)).multiply(mirrorOf(group, shape))
}

/** Hold a shape as scale and rotation. */
function holdEditable(group: THREE.Object3D, scale: THREE.Vector3, rotation: THREE.Quaternion): void {
  const rotor = rotorOf(group)
  rotor.matrixAutoUpdate = true
  group.scale.copy(scale)
  // Angles that already say this rotation stay as they are, rather than change to an equivalent set.
  if (!isSameRotation(rotation, rotor.quaternion)) rotor.quaternion.copy(rotation)
}

/**
 * Hold a shape exactly. The rotor's own rotation is idle then, and keeps the one to show.
 *
 * @param mirror the axes the shape counts as mirrored along; left out, the rotation stays as it is
 */
function holdExactly(group: THREE.Object3D, shape: THREE.Matrix4, mirror?: THREE.Vector3): void {
  const rotor = rotorOf(group)
  if (mirror && mirror.x * mirror.y * mirror.z * shape.determinant() > 0) {
    const rotation = rotationBehind(mirror, shape)
    if (!isSameRotation(rotation, rotor.quaternion)) rotor.quaternion.copy(rotation)
  }
  rotor.matrixAutoUpdate = false
  rotor.matrix.copy(shape)
  rotor.matrixWorldNeedsUpdate = true
  group.scale.set(1, 1, 1)
}

/**
 * Give the object this shape, as scale and rotation whenever they reproduce it.
 *
 * @param preferredScale tried first, so the numbers the user sees do not change sides for nothing.
 *   An even scale always works for a turned object, mirrored or not.
 * @param mirror the axes the shape counts as mirrored along if it has to be held exactly
 */
function holdShape(
  group: THREE.Object3D,
  shape: THREE.Matrix4,
  preferredScale: THREE.Vector3 | null,
  mirror: THREE.Vector3
): void {
  if (rotorOf(group) === group) {
    // A plain node applies its scale before its rotation and has no second one to hold a shear.
    shape.decompose(new THREE.Vector3(), group.quaternion, group.scale)
    return
  }
  if (preferredScale && Math.min(...preferredScale.toArray().map(Math.abs)) > LEAST_SCALE) {
    const unscaled = new THREE.Matrix4()
      .makeScale(1 / preferredScale.x, 1 / preferredScale.y, 1 / preferredScale.z)
      .multiply(shape)
    if (isRotation(unscaled)) {
      holdEditable(group, preferredScale.clone(), new THREE.Quaternion().setFromRotationMatrix(unscaled))
      return
    }
  }
  const transform = toThreeMfTransform(shape)
  if (exactTransformIfShearing(transform)) {
    holdExactly(group, shape, mirror)
    return
  }
  const { rotation, scale } = decomposeInstanceTransform(transform)
  holdEditable(group, scale, new THREE.Quaternion().setFromEuler(rotation))
}

/** A pose to come back to: what a drag starts from on every frame. */
export interface ObjectPose {
  position: THREE.Vector3
  shape: THREE.Matrix4
  /** Null for an exact shape, which has no scale of its own. */
  scale: THREE.Vector3 | null
  /** The axes the shape counts as mirrored along. */
  mirror: THREE.Vector3
}

export function readObjectPose(group: THREE.Object3D): ObjectPose {
  const shape = shapeMatrix(group)
  return {
    position: group.position.clone(),
    shape,
    mirror: mirrorOf(group, shape),
    scale: holdsExactShape(group) ? null : group.scale.clone()
  }
}

/**
 * Put the object where a change of the whole bed takes a pose it had, like BambuStudio's
 * `transform_instance_relative`: the change goes in front of everything the pose already is.
 *
 * @param scaled the factors along the bed's axes when the change is a scale
 */
export function poseObjectFrom(
  group: THREE.Object3D,
  start: ObjectPose,
  change: THREE.Matrix4,
  scaled: THREE.Vector3 = new THREE.Vector3(1, 1, 1)
): void {
  group.position.copy(start.position).applyMatrix4(change)
  const shape = change.clone().setPosition(0, 0, 0).multiply(start.shape)
  holdShape(group, shape, start.scale && start.scale.clone().multiply(scaled), start.mirror.clone().multiply(signsOf(scaled)))
}

/** The box the printed object covers on the bed. Exact, and cheap to ask for again. */
export function objectBox(group: THREE.Object3D): THREE.Box3 {
  return printedBox(group, shapeMatrix(group))
}

/** The box several objects cover on the bed together. */
export function selectionBox(groups: readonly THREE.Object3D[]): THREE.Box3 {
  const box = new THREE.Box3()
  for (const group of groups) box.union(objectBox(group))
  return box
}

/** A point of the model as it stands on the bed. */
function onBed(group: THREE.Object3D, point: THREE.Vector3, shape = shapeMatrix(group)): THREE.Vector3 {
  return point.applyMatrix4(shape).add(group.position)
}

/**
 * The point a selection turns about: the centre of the smallest sphere around the objects' own
 * boxes, BambuStudio's `rotation_pivot`. The boxes turn with the objects, so turning on does not
 * let the selection wander. For one object it is simply the middle of the model.
 */
export function turnPivot(groups: readonly THREE.Object3D[]): THREE.Vector3 | null {
  const corners: THREE.Vector3[] = []
  for (const group of groups) {
    const box = ownBox(group)
    if (box.isEmpty()) continue
    const shape = shapeMatrix(group)
    for (const x of [box.min.x, box.max.x]) {
      for (const y of [box.min.y, box.max.y]) {
        for (const z of [box.min.z, box.max.z]) corners.push(onBed(group, new THREE.Vector3(x, y, z), shape))
      }
    }
  }
  return minEnclosingSphereCenter(corners)
}

/** Turn the objects as one body about the middle of the selection. Their shapes stay the same. */
export function turnObjects(groups: readonly THREE.Object3D[], turn: THREE.Quaternion): void {
  const pivot = turnPivot(groups) ?? groups[0]?.position.clone()
  if (!pivot) return
  const change = aboutPoint(new THREE.Matrix4().makeRotationFromQuaternion(turn), pivot)
  for (const group of groups) poseObjectFrom(group, readObjectPose(group), change)
}

/** Turn the object about its middle until it is shown with these angles. Its shape stays the same. */
export function setObjectRotation(group: THREE.Object3D, rotation: THREE.Euler): void {
  const wanted = new THREE.Quaternion().setFromEuler(rotation)
  const { x, y, z } = mirrorOf(group, shapeMatrix(group))
  const turn = new THREE.Matrix4()
    .makeRotationFromQuaternion(wanted.clone().multiply(new THREE.Quaternion().setFromEuler(shownRotation(group)).invert()))
  // The angles describe the model as it was before it was mirrored; the turn is made after that.
  const mirror = new THREE.Matrix4().makeScale(x, y, z)
  turnObjects([group], new THREE.Quaternion().setFromRotationMatrix(mirror.clone().multiply(turn).multiply(mirror)))

  // Keep the angles as given where they say the same as what came out.
  const rotor = rotorOf(group)
  if (holdsExactShape(group) || isSameRotation(rotor.quaternion, wanted)) rotor.rotation.copy(rotation)
}

/**
 * The scale the object is shown with along these axes, as positive factors: BambuStudio does not
 * show a mirroring as a negative scale either.
 */
export function scaleAlong(group: THREE.Object3D, coordinates: ScaleCoordinates): THREE.Vector3 {
  if (coordinates === 'world') {
    const { x, y, z } = shownScale(group)
    return new THREE.Vector3(Math.abs(x), Math.abs(y), Math.abs(z))
  }
  // The length of a column is how far one of the model's own axes is stretched.
  return new THREE.Vector3().setFromMatrixScale(shapeMatrix(group))
}

/** How big the object is along these axes, in mm. Zero without printed geometry. */
export function sizeAlong(group: THREE.Object3D, coordinates: ScaleCoordinates): THREE.Vector3 {
  if (coordinates === 'world') return objectBox(group).getSize(new THREE.Vector3())
  return ownBox(group).getSize(new THREE.Vector3()).multiply(scaleAlong(group, 'object'))
}

/** Which way the object's own axes point on the bed, for a gizmo that scales along them. */
export function objectAxes(group: THREE.Object3D): THREE.Quaternion {
  const shape = shapeMatrix(group)
  const { x, y, z } = mirrorOf(group, shape)
  const mirror = new THREE.Matrix4().makeScale(x, y, z)
  const turn = new THREE.Matrix4().makeRotationFromQuaternion(rotationBehind(new THREE.Vector3(x, y, z), shape))
  return new THREE.Quaternion().setFromRotationMatrix(mirror.clone().multiply(turn).multiply(mirror))
}

/** Factors that leave no axis longer than the largest size allowed. Even factors stay even. */
export function limitScaleFactors(factors: THREE.Vector3, size: THREE.Vector3): THREE.Vector3 {
  const room = (['x', 'y', 'z'] as const)
    .map((axis) => Math.min(1, MAX_SIZE_MM / Math.max(LEAST_SCALE, size[axis] * Math.abs(factors[axis]))))
  const isEven = factors.x === factors.y && factors.y === factors.z
  return isEven
    ? factors.clone().multiplyScalar(Math.min(...room))
    : factors.clone().multiply(new THREE.Vector3(...room))
}

/**
 * A scale as one change of the whole bed, to be put in front of a pose ({@link poseObjectFrom}).
 *
 * @param pivot the point that stays where it is
 * @param own the shape whose own axes to scale along; left out, the scale goes along the bed's
 */
export function scaleChange(factors: THREE.Vector3, pivot: THREE.Vector3, own?: THREE.Matrix4): THREE.Matrix4 {
  const scale = new THREE.Matrix4().makeScale(factors.x, factors.y, factors.z)
  return aboutPoint(own ? own.clone().multiply(scale).multiply(own.clone().invert()) : scale, pivot)
}

/**
 * Scale the objects as one body about the middle of the selection. Negative factors mirror them.
 *
 * @param coordinates `object` only makes sense for a single object, whose axes are then used
 */
export function scaleObjects(groups: readonly THREE.Object3D[], factors: THREE.Vector3, coordinates: ScaleCoordinates = 'world'): void {
  const box = selectionBox(groups)
  const pivot = box.isEmpty() ? groups[0]?.position.clone() : box.getCenter(new THREE.Vector3())
  if (!pivot) return
  const size = coordinates === 'object' && groups[0] ? sizeAlong(groups[0], 'object') : box.getSize(new THREE.Vector3())
  const limited = box.isEmpty() ? factors : limitScaleFactors(factors, size)
  for (const group of groups) {
    const start = readObjectPose(group)
    if (coordinates === 'object') poseObjectFrom(group, start, scaleChange(limited, pivot, start.shape))
    else poseObjectFrom(group, start, scaleChange(limited, pivot), limited)
  }
}

/** Scale one object about its middle until it is shown with these scales, as factors. */
export function setObjectScale(group: THREE.Object3D, wanted: THREE.Vector3, coordinates: ScaleCoordinates): void {
  const shown = scaleAlong(group, coordinates)
  if (Math.min(...shown.toArray()) <= LEAST_SCALE) return
  scaleObjects([group], wanted.clone().divide(shown), coordinates)
}

/** Mirror the objects as one body along one of the bed's axes, about the middle of the selection. */
export function mirrorObjects(groups: readonly THREE.Object3D[], axis: 'x' | 'y' | 'z'): void {
  const factors = new THREE.Vector3(1, 1, 1)
  factors[axis] = -1
  scaleObjects(groups, factors)
}

/**
 * Take all scale off the object, a mirroring included, and leave it facing as it does, with its
 * middle where it was. This is the one thing that ends an exact shape: without its scale there is
 * nothing left that needs one.
 */
export function resetObjectScale(group: THREE.Object3D): void {
  const before = turnPivot([group])
  const rotation = shownRotation(group)
  rotorOf(group).rotation.copy(rotation)
  holdEditable(group, new THREE.Vector3(1, 1, 1), new THREE.Quaternion().setFromEuler(rotation))
  const after = turnPivot([group])
  if (before && after) group.position.add(before.sub(after))
}

/**
 * Turn the object as it stands on the bed, then rest it there with its footprint centred where it
 * was. A turned footprint is another one, so turning about the model's middle is not enough.
 */
export function turnObjectOnBed(group: THREE.Object3D, turn: THREE.Quaternion): void {
  const before = printableMeshBox(group, false)
  turnObjects([group], turn)
  const after = printableMeshBox(group, false)
  if (before.isEmpty() || after.isEmpty()) return
  group.position.x += (before.min.x + before.max.x) / 2 - (after.min.x + after.max.x) / 2
  group.position.y += (before.min.y + before.max.y) / 2 - (after.min.y + after.max.y) / 2
  restObjectOnBed(group)
}

/** Pose a group as its instance says: the scene build and every later sync from the state. */
export function poseGroupFromInstance(
  group: THREE.Object3D,
  instance: Pick<EditorInstance, 'position' | 'rotation' | 'scale' | 'exactMatrix'>
): void {
  const rotor = rotorOf(group)
  rotor.rotation.copy(instance.rotation)
  if (!instance.exactMatrix) {
    rotor.matrixAutoUpdate = true
    group.position.copy(instance.position)
    group.scale.copy(instance.scale)
    return
  }
  const matrix = createThreeMfMatrix(instance.exactMatrix)
  group.position.setFromMatrixPosition(matrix)
  holdExactly(group, matrix.setPosition(0, 0, 0))
}

/** The whole placement as the 12 elements an instance stores and a 3MF is written with. */
export function objectTransform(group: THREE.Object3D): number[] {
  return toThreeMfTransform(shapeMatrix(group).setPosition(group.position))
}
