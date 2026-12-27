import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as THREE from 'three'
import { contentCentreDepth, fitPerspectiveDepthRange, previewDepthRadius } from './previewDepthRange.js'

/**
 * Smallest depth step a linear 24-bit buffer can resolve at `z`, given the planes. This is the
 * number the whole module exists to control, so the tests assert on it rather than on the planes.
 */
function depthResolutionMm(z: number, near: number, far: number): number {
  return (z * z * (1 / near - 1 / far)) / (2 ** 24 - 1)
}

/** A framed H2D plate: ~350x320 bed, so a bounding sphere around 250mm viewed from ~700mm. */
const BED_RADIUS = 250
const FRAMED_DISTANCE = 700

test('the fitted range resolves depth far finer than a layer or the grid lift', () => {
  const { near, far } = fitPerspectiveDepthRange(FRAMED_DISTANCE, BED_RADIUS, FRAMED_DISTANCE)

  const resolution = depthResolutionMm(FRAMED_DISTANCE, near, far)
  // The two separations that were being lost: a 0.2mm layer (top surface vs the infill under it)
  // and the 0.01mm the bed grid / nozzle-only zones sit above the plate's top face.
  assert.ok(resolution < 0.01 / 100, `resolution ${resolution} must clear the 0.01mm grid lift by 100x`)

  // ...and prove the old fixed range did NOT, or this test would pass either way.
  const legacy = depthResolutionMm(FRAMED_DISTANCE, 0.1, Math.max(FRAMED_DISTANCE * 20, 5000))
  assert.ok(legacy > 0.01, `the fixed 0.1/far range resolved only ${legacy}mm, coarser than the grid lift`)
})

test('the range still brackets the content when the camera dollies inside it', () => {
  // distance - radius goes negative here; an unclamped near would invert the projection.
  const { near, far } = fitPerspectiveDepthRange(40, BED_RADIUS, 40)

  assert.ok(near > 0, 'near must stay positive')
  assert.ok(far > near, 'far must stay behind near')
  assert.ok(depthResolutionMm(40, near, far) < 0.01 / 10, 'close-up precision must still clear the grid lift')
})

test('the near plane keeps giving way as the camera closes in, so zoom never dead-ends', () => {
  // The reported bug: on a 350mm plate the near floor was a content-sized constant
  // (radius * 0.005 = 1.25mm), so past that distance the camera sat inside its own near plane and
  // the view clipped to nothing: zooming looked broken. The near plane must stay in FRONT of the
  // camera at every distance, including well inside a single extrusion.
  for (const distance of [10, 4, 1, 0.4, 0.1]) {
    const { near, far } = fitPerspectiveDepthRange(distance, BED_RADIUS, distance)
    assert.ok(near < distance, `near ${near} must stay in front of a camera ${distance}mm from the target`)
    assert.ok(far > near, 'far must stay behind near')
  }

  // And prove the previous rule did NOT, or the loop above would pass either way.
  const legacyFloor = BED_RADIUS * 0.005
  assert.ok(legacyFloor > 0.4, `the old content-sized floor (${legacyFloor}mm) clipped a 0.4mm approach`)
})

test('just inside the content sphere the content-sized floor still binds, so precision is untouched', () => {
  // Only the CLOSE range changes. Just inside the sphere the radius floor is still the smaller of
  // the two, so the depth resolution this module exists to protect is exactly as before.
  const { near } = fitPerspectiveDepthRange(200, BED_RADIUS, 200)
  assert.equal(near, BED_RADIUS * 0.005)

  // Outside the sphere the geometric answer wins, as it always did.
  assert.equal(fitPerspectiveDepthRange(260, BED_RADIUS, 260).near, 10)
})

test('near never reaches zero even with degenerate content', () => {
  for (const radius of [0, -5, Number.NaN]) {
    const { near, far } = fitPerspectiveDepthRange(0, radius, 0)
    assert.ok(Number.isFinite(near) && near > 0, `near must be a positive number for radius ${radius}`)
    assert.ok(Number.isFinite(far) && far > near, `far must exceed near for radius ${radius}`)
  }
})

test('the far plane always clears the back of the content', () => {
  const { far } = fitPerspectiveDepthRange(FRAMED_DISTANCE, BED_RADIUS, FRAMED_DISTANCE)
  assert.ok(far >= FRAMED_DISTANCE + BED_RADIUS, 'content behind the centre must not be clipped')
})

test('small model previews retain the entire floor grid at oblique viewing angles', () => {
  const radius = previewDepthRadius(20, {
    min: { x: -160, y: -160, z: -10 },
    max: { x: 160, y: 160, z: -10 }
  })
  const distance = 300
  const { near, far } = fitPerspectiveDepthRange(distance, radius, distance)
  const gridCornerDistance = Math.hypot(160, 160, 10)
  assert.ok(near <= distance - gridCornerDistance)
  assert.ok(far >= distance + gridCornerDistance)
  assert.ok(fitPerspectiveDepthRange(distance, 20, distance).far < distance + gridCornerDistance,
    'the model-only range clipped the floor')
  assert.equal(previewDepthRadius(250), 250, 'plated previews retain their existing depth precision')
})

test('a tall print keeps its nearest corner while the camera orbits a point on the plate', () => {
  // 256 mm square and 248 mm tall, centred on the origin, with the orbit target where orbiting
  // seats it: on the plate, 124 mm below the centre.
  const half = new THREE.Vector3(128, 128, 124)
  const target = new THREE.Vector3(0, 0, -half.z)
  const camera = new THREE.PerspectiveCamera(45, 1.6, 0.1, 5000)
  camera.up.set(0, 0, 1)
  camera.position.copy(target).addScaledVector(new THREE.Vector3(1, -1, 0.9).normalize(), 620)
  camera.lookAt(target)
  camera.updateMatrixWorld(true)

  const depths = [-1, 1].flatMap((x) => [-1, 1].flatMap((y) => [-1, 1].map((z) => (
    -new THREE.Vector3(x, y, z).multiply(half).applyMatrix4(camera.matrixWorldInverse).z
  ))))
  const focusDistance = camera.position.distanceTo(target)
  const { near, far } = fitPerspectiveDepthRange(contentCentreDepth(camera), half.length(), focusDistance)
  assert.ok(near <= Math.min(...depths), `near ${near} must not cut the corner at ${Math.min(...depths)}`)
  assert.ok(far >= Math.max(...depths))

  // Measuring to the orbit target instead is what cut it.
  const fittedToTarget = fitPerspectiveDepthRange(focusDistance, half.length(), focusDistance)
  assert.ok(fittedToTarget.near > Math.min(...depths))
})

test('the planes stay usable once the content centre is behind the camera', () => {
  const { near, far } = fitPerspectiveDepthRange(-60, BED_RADIUS, 20)
  assert.ok(near > 0 && near < 20)
  assert.ok(far >= BED_RADIUS - 60, 'content still ahead of the camera must not be clipped')
})
