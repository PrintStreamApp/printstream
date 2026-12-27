/**
 * Lays flat artwork on the surface of a model, and moves it over that surface.
 *
 * Artwork is one rigid block: its back lies on the plane that touches the surface at one point, its
 * face looks the way the surface does, and it is as upright as the surface allows, as BambuStudio
 * lays an SVG (`SurfaceDrag.cpp`). Where the surface is comes from the Text tool
 * (`textPlacement.ts`), so a logo and a word land in the same place.
 *
 * All of it is worked out on the plate and turned into the host's own space once, at the end.
 */
import * as THREE from 'three'
import type { SceneEditPartSubtype } from '@printstream/shared'
import { rotorOf } from '../editorGeometry'
import { defaultSurfacePoint, textSeatDepth, textSeatFor, type SurfacePoint } from './textPlacement'
import { suggestUp } from './textSurfaceProjection'
import { placeSoupExactly, type PartPlacement } from './threeMfPartTransform'

/** Two directions this close are the same surface. */
const SAME_DIRECTION = 0.999

/** How far the middle of a block of artwork lies from the surface it is on, along its normal, mm. */
export function artworkSeatDepth(operation: SceneEditPartSubtype, thickness: number): number {
  return textSeatDepth({ thickness, embeddedDepth: 0 }, textSeatFor(operation, true))
}

/** The turn that lays artwork's back on a surface facing `normal`, upright and then turned by `angle`. */
function surfaceTurn(normal: THREE.Vector3, angle: number): THREE.Matrix4 {
  const outward = normal.clone().normalize()
  const suggested = suggestUp(outward)
  const up = new THREE.Vector3(suggested.x, suggested.y, suggested.z).applyAxisAngle(outward, angle)
  return new THREE.Matrix4().makeBasis(new THREE.Vector3().crossVectors(up, outward), up, outward)
}

/** The turn in a matrix that may also move, scale and slant: its Y as up and its Z as outward. */
function turnOf(matrix: THREE.Matrix4): THREE.Matrix4 {
  const up = new THREE.Vector3().setFromMatrixColumn(matrix, 1)
  // The face's own direction, which is square to the block's two sides however it was scaled.
  const outward = new THREE.Vector3().setFromMatrixColumn(matrix, 0).cross(up).normalize()
  up.addScaledVector(outward, -up.dot(outward)).normalize()
  return new THREE.Matrix4().makeBasis(new THREE.Vector3().crossVectors(up, outward), up, outward)
}

/** The angle a turn has beyond the upright one for its own direction, in radians. */
function angleOf(turn: THREE.Matrix4): number {
  const up = new THREE.Vector3().setFromMatrixColumn(turn, 1)
  const outward = new THREE.Vector3().setFromMatrixColumn(turn, 2)
  const suggested = suggestUp(outward)
  const upright = new THREE.Vector3(suggested.x, suggested.y, suggested.z)
  return Math.atan2(new THREE.Vector3().crossVectors(upright, up).dot(outward), up.dot(upright))
}

/** The host's own space on the plate. */
function hostMatrix(group: THREE.Object3D): THREE.Matrix4 {
  const rotor = rotorOf(group)
  rotor.updateWorldMatrix(true, false)
  return rotor.matrixWorld
}

/**
 * Where new artwork goes on a model: on its uppermost surface near the middle, at its own size on the
 * plate whatever the model's scale. As a transform in the host's own space, or null for a model with
 * no surface.
 */
export function landArtwork(group: THREE.Object3D, operation: SceneEditPartSubtype, thickness: number): THREE.Matrix4 | null {
  const surface = defaultSurfacePoint(group)
  if (!surface) return null
  const middle = surface.point.clone().addScaledVector(surface.normal, artworkSeatDepth(operation, thickness))
  const onPlate = surfaceTurn(surface.normal, 0).setPosition(middle)
  return hostMatrix(group).clone().invert().multiply(onPlate)
}

/** No move, turn or scale. */
export const PLAIN_PLACEMENT = (): PartPlacement => ({
  position: new THREE.Vector3(), rotation: new THREE.Euler(), scale: new THREE.Vector3(1, 1, 1)
})

/**
 * Put new pieces of artwork on a model, all at one transform so they stay registered.
 *
 * On a model that was stretched and then turned the pieces take a slant that a transform cannot
 * hold, so their meshes carry it. A model with no surface gets them at its own origin.
 */
export function placeOnModel<Piece extends { soup: Float32Array }>(
  group: THREE.Object3D, pieces: readonly Piece[], operation: SceneEditPartSubtype, thickness: number
): { soups: Piece[]; placement: PartPlacement } {
  const matrix = landArtwork(group, operation, thickness)
  if (!matrix) return { soups: [...pieces], placement: PLAIN_PLACEMENT() }
  const placed = pieces.map((piece) => placeSoupExactly(piece.soup, matrix))
  const { soup: _soup, ...placement } = placed[0]!
  return { soups: pieces.map((piece, index) => ({ ...piece, soup: placed[index]!.soup })), placement }
}

/** Artwork held by the pointer: how it lay when it was grabbed, and by which point. */
export interface ArtworkGrip {
  /** The block on the plate when it was grabbed, without its scale: where its middle was and its turn. */
  turn: THREE.Matrix4
  angle: number
  /** From the grabbed point to the block's middle, along the block's own sides and out of its face. */
  offset: THREE.Vector3
}

/**
 * Take hold of artwork at the point of the surface under the pointer.
 *
 * `part` is one of its pieces, in the host's own space. The distance from the surface is kept, as
 * Studio keeps it, when the artwork lies on the surface it is grabbed over; artwork standing off or
 * facing another way takes the seat a new one would have.
 */
export function gripArtwork(options: {
  group: THREE.Object3D
  part: THREE.Matrix4
  hit: SurfacePoint
  operation: SceneEditPartSubtype
  thickness: number
}): ArtworkGrip {
  const onPlate = hostMatrix(options.group).clone().multiply(options.part)
  const middle = new THREE.Vector3().setFromMatrixPosition(onPlate)
  const turn = turnOf(onPlate)
  const offset = middle.clone().sub(options.hit.point).applyMatrix4(turn.clone().invert())

  const depth = new THREE.Vector3().setFromMatrixColumn(onPlate, 2).length() * options.thickness
  const isOnSurface = new THREE.Vector3().setFromMatrixColumn(turn, 2).dot(options.hit.normal) > SAME_DIRECTION
    && Math.abs(offset.z) <= depth
  if (!isOnSurface) offset.z = artworkSeatDepth(options.operation, depth)
  return { turn: turn.setPosition(middle), angle: angleOf(turn), offset }
}

/**
 * The movement on the plate that brings gripped artwork to the surface now under the pointer, as a
 * change to the host's own space. Every piece takes the same one, so the pieces keep their places
 * against each other, their scale and any turn of their own.
 */
export function moveArtwork(group: THREE.Object3D, grip: ArtworkGrip, hit: SurfacePoint): THREE.Matrix4 {
  const turn = surfaceTurn(hit.normal, grip.angle)
  const middle = grip.offset.clone().applyMatrix4(turn).add(hit.point)
  const change = turn.setPosition(middle).multiply(grip.turn.clone().invert())
  const host = hostMatrix(group)
  return host.clone().invert().multiply(change).multiply(host)
}
