import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as THREE from 'three'
import { suggestUp } from './textSurfaceProjection'
import { studioFlatTransform, studioFrameAngle, studioFrameNormal, studioTextAngle } from './textStudioFrame'

/** BambuStudio's text frame on the plate: `generate_text_tran_in_world` (`GLGizmoText.cpp:1581`). */
function studioFrame(normal: THREE.Vector3, position: THREE.Vector3, degrees: number): THREE.Matrix4 {
  const z = normal.clone().normalize()
  const up = suggestUp(z)
  const y = new THREE.Vector3(up.x, up.y, up.z)
  const x = new THREE.Vector3().crossVectors(y, z)
  return new THREE.Matrix4().makeBasis(x, y, z).setPosition(position)
    .multiply(new THREE.Matrix4().makeRotationZ(THREE.MathUtils.degToRad(degrees)))
}

test('a Studio text frame reads back the angle it was built with, on any face', () => {
  const normals = [
    new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, -1), new THREE.Vector3(1, 0, 0),
    new THREE.Vector3(0, -1, 0), new THREE.Vector3(0, 0.6428, 0.766)
  ]
  for (const normal of normals) {
    for (const degrees of [0, 30, -75, 179]) {
      const frame = studioFrame(normal, new THREE.Vector3(3, 4, 5), degrees)
      assert.ok(Math.abs(studioFrameAngle(frame) - degrees) < 1e-6, `${normal.toArray()} at ${degrees}`)
      assert.ok(studioFrameNormal(frame).distanceTo(normal.clone().normalize()) < 1e-9)
    }
  }
  // A scaled frame turns the same way: only its directions are read.
  const scaled = studioFrame(new THREE.Vector3(1, 0, 0), new THREE.Vector3(), 30)
    .multiply(new THREE.Matrix4().makeScale(2, 0.5, 3))
  assert.ok(Math.abs(studioFrameAngle(scaled) - 30) < 1e-6)
})

test('the panel keeps a recorded angle the matrix agrees with, and the matrix angle otherwise', () => {
  const frame = studioFrame(new THREE.Vector3(0, 0, -1), new THREE.Vector3(), 180)
  // What BambuStudio 2.3 wrote for a text at 180 degrees; plus and minus 180 are the same turn.
  assert.equal(studioTextAngle(-179.99998474121094, frame), -179.99998474121094)
  assert.ok(Math.abs(Math.abs(studioTextAngle(20, frame)) - 180) < 1e-3)
})

test('a flat Studio frame becomes a placement that leaves our mesh upright on the surface', () => {
  // Our flat mesh carries the whole panel angle and is centred on its own origin. Under the
  // placement it has to come out upright in Studio's frame and seated on Studio's surface point.
  const frame = studioFrame(new THREE.Vector3(1, 0, 0), new THREE.Vector3(30, 2, 4), 30)
  const placed = studioFlatTransform({ frame, openedAngle: 30, seatDepth: 1, plateDepthScale: 1 })
  const ourMesh = new THREE.Matrix4().makeRotationZ(THREE.MathUtils.degToRad(30))
  const result = placed.clone().multiply(ourMesh)
  const expected = new THREE.Matrix4().copy(frame).multiply(new THREE.Matrix4().makeTranslation(0, 0, 1))
  result.elements.forEach((entry, index) => {
    assert.ok(Math.abs(entry - expected.elements[index]!) < 1e-9, `element ${index}`)
  })

  // On a host scaled 2x the frame is half size, and one plate millimetre is two of its own.
  const half = new THREE.Matrix4().copy(frame).multiply(new THREE.Matrix4().makeScale(0.5, 0.5, 0.5))
  const lifted = studioFlatTransform({ frame: half, openedAngle: 0, seatDepth: 1, plateDepthScale: 0.5 })
  assert.ok(Math.abs(new THREE.Vector3().setFromMatrixPosition(lifted).x - 31) < 1e-9)
})
