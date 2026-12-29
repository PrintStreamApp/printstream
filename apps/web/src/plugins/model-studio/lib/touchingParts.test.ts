import assert from 'node:assert/strict'
import test from 'node:test'
import * as THREE from 'three'
import { createThreeMfPartObject } from './threeMfScene'
import { createTouchingPartOrder, stepsBack, type RendererPrecision } from './touchingParts'

function rendererRoundingTo(subpixelBits: number): RendererPrecision {
  return { getContext: () => ({ SUBPIXEL_BITS: 0x0d50, getParameter: () => subpixelBits }) }
}

function box(minX: number, maxX: number): THREE.Box3 {
  return new THREE.Box3(new THREE.Vector3(minX, 0, 0), new THREE.Vector3(maxX, 1, 1))
}

/** A cube part `size` mm across whose low corner sits at `x` on the bed. */
function part(x: number, size: number, subtype?: string): THREE.Mesh<THREE.BufferGeometry, THREE.Material> {
  const geometry = new THREE.BoxGeometry(size, size, size).toNonIndexed().translate(x + size / 2, size / 2, size / 2)
  const group = createThreeMfPartObject(geometry, { subtype: subtype ?? null })
  return group.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.Material>
}

test('a part is pushed back once more than any later part it touches', () => {
  assert.deepEqual(stepsBack([box(0, 10), box(2, 4), box(6, 8)]), [1, 0, 0], 'two separate inlays need one step')
  assert.deepEqual(stepsBack([box(0, 10), box(2, 6), box(4, 8)]), [2, 1, 0], 'inlays that also touch each other need two')
  assert.deepEqual(stepsBack([box(0, 1), box(5, 6), box(8, 9)]), [0, 0, 0], 'parts apart are left alone')
})

test('a tall pile of touching parts stays within the largest push', () => {
  const steps = stepsBack(Array.from({ length: 200 }, () => box(0, 1)))
  assert.equal(Math.max(...steps), 32)
  assert.equal(steps.at(-1), 0, 'the last part is never moved')
})

test('a line of lettering too long to order letter by letter still stands out from its plaque', () => {
  const letters = Array.from({ length: 60 }, (_, index) => box(index * 10, index * 10 + 10.5))
  const steps = stepsBack([box(0, 700), ...letters])
  assert.ok(steps.slice(1).every((step) => step < steps[0]!), `plaque ${steps[0]}, letters up to ${Math.max(...steps.slice(1))}`)
})

test('the later of two parts sharing a surface is drawn in front, and only while they touch', () => {
  const scene = new THREE.Scene()
  const plaque = part(0, 10)
  const inlay = part(2, 4)
  scene.add(plaque.parent!, inlay.parent!)
  const order = createTouchingPartOrder(rendererRoundingTo(8))
  const update = (): void => {
    scene.updateMatrixWorld()
    order.update(scene)
  }

  update()
  assert.ok(plaque.material.polygonOffset && plaque.material.polygonOffsetFactor > 0)
  assert.equal(inlay.material.polygonOffset, false)

  inlay.parent!.position.x = 50
  update()
  assert.equal(plaque.material.polygonOffset, false, 'moved apart')

  inlay.parent!.position.x = 0
  plaque.material = new THREE.MeshBasicMaterial()
  update()
  assert.ok(plaque.material.polygonOffset, 'a replaced material is set up again')

  inlay.parent!.visible = false
  update()
  assert.equal(plaque.material.polygonOffset, false, 'a hidden part hides its claim too')
})

test('see-through helper volumes take no part in the order', () => {
  const scene = new THREE.Scene()
  const plaque = part(0, 10)
  scene.add(plaque.parent!, part(2, 4, 'modifier_part').parent!)
  scene.updateMatrixWorld()
  createTouchingPartOrder(rendererRoundingTo(8)).update(scene)
  assert.equal(plaque.material.polygonOffset, false)
})

test('coarser corner rounding gets a larger push', () => {
  const scene = new THREE.Scene()
  const plaque = part(0, 10)
  scene.add(plaque.parent!, part(2, 4).parent!)
  const slopeFor = (subpixelBits: number): number => {
    createTouchingPartOrder(rendererRoundingTo(subpixelBits)).update(scene)
    return plaque.material.polygonOffsetFactor
  }
  assert.equal(slopeFor(4), slopeFor(8) * 16)
})
