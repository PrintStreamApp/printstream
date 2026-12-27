import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as THREE from 'three'
import { gripArtwork, moveArtwork, placeOnModel } from './artworkPlacement'
import { addedPartMatrix } from './editorTextSession'
import { centeredExtent, measuredExtent, reseatedPlacement } from './svgReseat'

/** A 40 x 40 x 20 block standing on the bed, under the turn and scale given. */
function block(scale = new THREE.Vector3(1, 1, 1), turn = 0) {
  const group = new THREE.Group()
  const rotor = new THREE.Group()
  group.userData.rotor = rotor
  group.add(rotor)
  group.scale.copy(scale)
  rotor.rotation.z = turn
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(40, 40, 20).translate(0, 0, 10), new THREE.MeshBasicMaterial())
  rotor.add(mesh)
  group.updateMatrixWorld(true)
  return { group, rotor }
}

/** A 10 x 6 x 2 slab centred on its own origin, as artwork is built. */
const artwork = () => ({ soup: Float32Array.from(new THREE.BoxGeometry(10, 6, 2).toNonIndexed().getAttribute('position').array) })

function onPlate(soup: Float32Array, matrix: THREE.Matrix4): THREE.Box3 {
  return new THREE.Box3().setFromBufferAttribute(new THREE.BufferAttribute(soup.slice(), 3).applyMatrix4(matrix))
}

function close(actual: THREE.Box3, expected: [number[], number[]], label = ''): void {
  const found = [...actual.min.toArray(), ...actual.max.toArray()]
  expected.flat().forEach((value, index) => assert.ok(Math.abs(found[index]! - value) < 1e-4, `${label} ${found}`))
}

test('a Join stands on the surface and a Cut lies in it, at its own size on any model', () => {
  for (const host of [block(), block(new THREE.Vector3(2, 2, 2))]) {
    const top = 20 * host.group.scale.z
    for (const [operation, low, high] of [['normal_part', top, top + 2], ['negative_part', top - 2, top]] as const) {
      const { soups, placement } = placeOnModel(host.group, [artwork(), artwork()], operation, 2)
      const matrix = host.rotor.matrixWorld.clone().multiply(addedPartMatrix(placement))
      close(onPlate(soups[0]!.soup, matrix), [[-5, -3, low], [5, 3, high]], operation)
    }
  }
})

test('artwork dragged to a wall lies on it upright, and a sloped face takes it flat', () => {
  const { group, rotor } = block()
  const { soups, placement } = placeOnModel(group, [artwork()], 'normal_part', 2)
  const start = addedPartMatrix(placement)
  const hit = { point: new THREE.Vector3(1, 1, 20), normal: new THREE.Vector3(0, 0, 1) }
  const grip = gripArtwork({ group, part: start, hit, operation: 'normal_part', thickness: 2 })

  const still = moveArtwork(group, grip, hit)
  assert.ok(still.elements.every((value, index) => Math.abs(value - new THREE.Matrix4().elements[index]!) < 1e-9))

  // The front wall: across stays across and up the drawing becomes up the wall. It was held 1 mm off
  // its middle both ways, and still is.
  const wall = moveArtwork(group, grip, { point: new THREE.Vector3(0, -20, 10), normal: new THREE.Vector3(0, -1, 0) })
  close(onPlate(soups[0]!.soup, rotor.matrixWorld.clone().multiply(wall).multiply(start)), [[-6, -22, 6], [4, -20, 12]])

  const slope = new THREE.Vector3(0, -1, 1).normalize()
  const point = new THREE.Vector3(3, 4, 5)
  const tilted = rotor.matrixWorld.clone().multiply(moveArtwork(group, grip, { point, normal: slope })).multiply(start)
  const heights: number[] = []
  for (let index = 0; index < soups[0]!.soup.length; index += 3) {
    heights.push(new THREE.Vector3().fromArray(soups[0]!.soup, index).applyMatrix4(tilted).sub(point).dot(slope))
  }
  assert.ok(Math.abs(Math.min(...heights)) < 1e-4 && Math.abs(Math.max(...heights) - 2) < 1e-4)
})

test('a drag keeps the turn and scale a piece already has', () => {
  const { group } = block(new THREE.Vector3(2, 1, 1), 0.4)
  const start = group.matrixWorld.clone().multiply(new THREE.Matrix4().makeRotationZ(0.4)).invert()
    .multiply(new THREE.Matrix4().makeRotationZ(0.7).scale(new THREE.Vector3(3, 3, 1)).setPosition(0, 0, 21))
  const top = { point: new THREE.Vector3(0, 0, 20), normal: new THREE.Vector3(0, 0, 1) }
  const grip = gripArtwork({ group, part: start, hit: top, operation: 'normal_part', thickness: 2 })
  const moved = moveArtwork(group, grip, { ...top, point: new THREE.Vector3(8, -5, 20) }).multiply(start)
  const plate = group.userData.rotor.matrixWorld.clone().multiply(moved) as THREE.Matrix4
  const expected = new THREE.Matrix4().makeRotationZ(0.7).scale(new THREE.Vector3(3, 3, 1)).setPosition(8, -5, 21)
  plate.elements.forEach((value, index) => assert.ok(Math.abs(value - expected.elements[index]!) < 1e-4, `${index}: ${value}`))
})

test('extruding again keeps the side on the surface where it is', () => {
  const placement = {
    position: new THREE.Vector3(1, 2, 21), rotation: new THREE.Euler(), scale: new THREE.Vector3(1, 1, 1)
  }
  const before = { placement, before: centeredExtent(2), operationBefore: 'normal_part' as const }
  // A Join on the surface at 20: thicker grows up, and a Cut goes down from the same surface.
  assert.equal(reseatedPlacement({ ...before, operation: 'normal_part', thickness: 5 }).position.z, 22.5)
  assert.equal(reseatedPlacement({ ...before, operation: 'negative_part', thickness: 5 }).position.z, 17.5)
  assert.deepEqual(reseatedPlacement({ ...before, operation: 'normal_part', thickness: 2 }).position.toArray(), [1, 2, 21])

  // BambuStudio's mesh starts at the surface and need not be centred: it stays where it was drawn.
  const studio = new THREE.Box3(new THREE.Vector3(-4, 0, 0), new THREE.Vector3(6, 4, 2))
  const turned = { ...placement, position: new THREE.Vector3(0, 0, 20), rotation: new THREE.Euler(0, 0, Math.PI / 2) }
  const reseated = reseatedPlacement({
    placement: turned, before: measuredExtent(studio), operationBefore: 'normal_part', operation: 'normal_part', thickness: 2
  })
  reseated.position.toArray().forEach((value, index) => assert.ok(Math.abs(value - [-2, 1, 21][index]!) < 1e-9))
})
