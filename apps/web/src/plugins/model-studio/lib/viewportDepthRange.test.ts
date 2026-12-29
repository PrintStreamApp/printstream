import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as THREE from 'three'
import { EDITOR_MAX_FAR, fitPerspectiveDepthRange, measureVisibleDepth, perspectiveDepthRange } from './viewportDepthRange.js'

/**
 * Smallest depth step a linear 24-bit buffer can resolve at `z`, given the planes. This is the
 * number the whole module exists to control, so the tests assert on it rather than on the planes.
 */
function depthResolutionMm(z: number, near: number, far: number): number {
  return (z * z * (1 / near - 1 / far)) / (2 ** 24 - 1)
}

/** The bed grid's height above the plate, the finest separation any viewport has to resolve. */
const GRID_LIFT_MM = 0.01
/** A framed H2D plate: ~350x320 bed viewed from ~700mm. */
const FRAMED_DISTANCE = 700

function mesh(size: [number, number, number], at: [number, number, number]): THREE.Mesh {
  const object = new THREE.Mesh(new THREE.BoxGeometry(...size), new THREE.MeshBasicMaterial())
  object.position.set(...at)
  return object
}

/** A plate-sized scene: a wide bed with one part standing on it. */
function plateScene(): { scene: THREE.Scene; part: THREE.Mesh } {
  const scene = new THREE.Scene()
  const part = mesh([40, 40, 60], [0, 0, 30])
  // The grid is flat, like the real one: a box with no thickness must not count as surrounding us.
  const grid = new THREE.Mesh(new THREE.PlaneGeometry(350, 320), new THREE.MeshBasicMaterial())
  grid.position.z = GRID_LIFT_MM
  scene.add(mesh([350, 320, 1], [0, 0, -0.5]), grid, part)
  return { scene, part }
}

function cameraAt(position: [number, number, number], target: [number, number, number]): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 5000)
  camera.up.set(0, 0, 1)
  camera.position.set(...position)
  camera.lookAt(...target)
  camera.updateMatrixWorld()
  return camera
}

/** The nearest and farthest surface depth over a grid of rays, the slow way to the same answer. */
function depthByRays(scene: THREE.Scene, camera: THREE.PerspectiveCamera): { nearest: number; farthest: number } {
  const raycaster = new THREE.Raycaster()
  const forward = camera.getWorldDirection(new THREE.Vector3())
  let nearest = Infinity
  let farthest = -Infinity
  for (let x = -1; x <= 1; x += 0.05) {
    for (let y = -1; y <= 1; y += 0.05) {
      raycaster.setFromCamera(new THREE.Vector2(x, y), camera)
      for (const hit of raycaster.intersectObjects(scene.children, true)) {
        const depth = hit.point.clone().sub(camera.position).dot(forward)
        nearest = Math.min(nearest, depth)
        farthest = Math.max(farthest, depth)
      }
    }
  }
  return { nearest, farthest }
}

test('the planes hold everything in view and resolve far finer than the grid lift', () => {
  const { scene } = plateScene()
  const views: Array<[[number, number, number], [number, number, number]]> = [
    [[-400, -450, 350], [0, 0, 20]],
    // Orbiting a corner of the plate, with most of the bed nearer to the camera than the target.
    [[-250, -250, 200], [170, 150, 0]],
    // Close to the part, where the bed reaches behind the camera.
    [[-60, -20, 50], [-20, 0, 45]],
    [[0, 0, 400], [0, 0.01, 0]],
    [[-300, 0, 2], [0, 0, 2]]
  ]
  for (const [position, target] of views) {
    const camera = cameraAt(position, target)
    fitPerspectiveDepthRange(camera, scene, new THREE.Vector3(...target))
    const seen = depthByRays(scene, camera)

    assert.ok(camera.near <= seen.nearest, `near ${camera.near} cuts a surface at ${seen.nearest} from ${position}`)
    assert.ok(camera.far >= seen.farthest, `far ${camera.far} cuts a surface at ${seen.farthest} from ${position}`)
    const resolution = depthResolutionMm(seen.farthest, camera.near, camera.far)
    assert.ok(resolution < GRID_LIFT_MM / 5, `resolves only ${resolution}mm at the back of the view from ${position}`)
  }

  // ...and prove the old fixed range did NOT, or this test would pass either way.
  assert.ok(depthResolutionMm(FRAMED_DISTANCE, 0.1, 5000) > GRID_LIFT_MM)
})

test('a box is measured where the camera can see it, not where it ends', () => {
  // The bed runs under and behind this camera; only the patch in front of it can be drawn.
  const { scene } = plateScene()
  const camera = cameraAt([-60, -20, 50], [-20, 0, 45])
  scene.updateMatrixWorld()

  const extent = measureVisibleDepth(scene, camera)
  const seen = depthByRays(scene, camera)
  assert.ok(extent)
  assert.ok(extent.nearest > 0, 'the bed behind the camera must not count')
  assert.ok(extent.nearest <= seen.nearest)
  assert.ok(extent.nearest > seen.nearest * 0.85, `measured ${extent.nearest}, the nearest surface is at ${seen.nearest}`)
})

test('what is not drawn is not measured', () => {
  const { scene, part } = plateScene()
  const camera = cameraAt([-400, -450, 350], [0, 0, 20])
  scene.updateMatrixWorld()
  const before = measureVisibleDepth(scene, camera)

  const hidden = new THREE.Group()
  hidden.visible = false
  hidden.add(mesh([10, 10, 10], [-390, -440, 340]))
  // A transform gizmo carries a 100m invisible picking plane right through the camera.
  const pickingPlane = new THREE.Mesh(new THREE.PlaneGeometry(100000, 100000), new THREE.MeshBasicMaterial({ visible: false }))
  const behind = mesh([10, 10, 10], [-800, -900, 700])
  scene.add(hidden, pickingPlane, behind)
  scene.updateMatrixWorld()
  assert.deepEqual(measureVisibleDepth(scene, camera), before)

  // The selection outline is on a layer this camera skips, and is drawn with the same planes later.
  const outline = mesh([400, 400, 400], [0, 0, 0])
  outline.layers.set(1)
  part.add(outline)
  scene.updateMatrixWorld()
  assert.ok(measureVisibleDepth(scene, camera)!.nearest < before!.nearest)
})

test('a sprite counts whichever way it faces', () => {
  const scene = new THREE.Scene()
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial())
  sprite.scale.set(30, 40, 1)
  scene.add(sprite)
  const camera = cameraAt([0, -100, 0], [0, 0, 0])
  scene.updateMatrixWorld()
  const extent = measureVisibleDepth(scene, camera)!
  assert.ok(Math.abs(extent.nearest - 75) < 1e-6)
  assert.ok(Math.abs(extent.farthest - 125) < 1e-6)
})

test('a pointer that framing ignores is still never cut by the near plane', () => {
  // As the preview's toolhead pointer is built: no box, only a sphere.
  const pointer = mesh([10, 10, 10], [0, 0, 80])
  pointer.geometry.boundingBox = new THREE.Box3()
  pointer.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 9)
  const { scene } = plateScene()
  scene.add(pointer)
  // The pointer is the nearest thing in this view, well in front of the part below it.
  const camera = cameraAt([0, -1, 100], [0, 0, 0])
  fitPerspectiveDepthRange(camera, scene, new THREE.Vector3())
  assert.ok(camera.near <= 15, `near ${camera.near} cuts a pointer whose top is 15mm away`)

  // Beside the view it costs nothing, and an infinite sphere only means "never cull this".
  const bare = plateScene().scene
  bare.updateMatrixWorld()
  const before = measureVisibleDepth(bare, camera)
  pointer.position.set(500, 0, 80)
  scene.updateMatrixWorld()
  assert.equal(measureVisibleDepth(scene, camera)!.nearest, before!.nearest)
  pointer.position.set(0, 0, 80)
  pointer.geometry.boundingSphere.radius = Infinity
  scene.updateMatrixWorld()
  assert.equal(measureVisibleDepth(scene, camera)!.nearest, before!.nearest)
})

/** The camera of `cameraAt`, looking down at `target` from the south-east like the preview does. */
function orbitCamera(target: THREE.Vector3, distance: number): THREE.PerspectiveCamera {
  const position = new THREE.Vector3(1, -1, 0.9).normalize().multiplyScalar(distance).add(target)
  return cameraAt(position.toArray(), target.toArray())
}

test('a tall print keeps every corner while the camera orbits a point on the plate, panned or not', () => {
  // 256 mm square and 248 mm tall, centred on the origin as the preview centres it. Orbiting seats
  // the target on the plate, 124 mm below the centre, and panning moves it anywhere.
  const half = new THREE.Vector3(128, 128, 124)
  const scene = new THREE.Scene()
  scene.add(mesh([256, 256, 248], [0, 0, 0]))
  for (const target of [new THREE.Vector3(0, 0, -half.z), new THREE.Vector3(-90, 110, -half.z), new THREE.Vector3(160, -60, half.z)]) {
    const camera = orbitCamera(target, 620)
    fitPerspectiveDepthRange(camera, scene, target)
    for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) {
      const seen = new THREE.Vector3(x, y, z).multiply(half).project(camera)
      if (Math.abs(seen.x) > 1 || Math.abs(seen.y) > 1) continue
      assert.ok(Math.abs(seen.z) <= 1, `corner ${x},${y},${z} is cut while orbiting ${target.toArray()}`)
    }
  }
})

test('the planes stay usable once the centre of the print is behind the camera', () => {
  const { scene } = plateScene()
  const target = new THREE.Vector3(0, 150, 0)
  const camera = cameraAt([0, 100, 20], target.toArray())
  fitPerspectiveDepthRange(camera, scene, target)
  const seen = depthByRays(scene, camera)
  assert.ok(camera.near > 0 && camera.near <= seen.nearest)
  assert.ok(camera.far >= seen.farthest, 'what is still ahead of the camera must not be cut')
})

test('an empty view leaves the camera as it was', () => {
  const { scene } = plateScene()
  const camera = cameraAt([0, -900, 100], [0, -2000, 100])
  fitPerspectiveDepthRange(camera, scene, new THREE.Vector3(0, -2000, 100))
  assert.deepEqual([camera.near, camera.far], [0.1, 5000])
})

test('the near plane keeps giving way as the camera closes in, so zoom never dead-ends', () => {
  // The reported bug: on a 350mm plate the near floor was a content-sized constant (~1.25mm), so
  // past that distance the camera sat inside its own near plane and the view clipped to nothing:
  // zooming looked broken. Inside an object's bounds the plane must stay in FRONT of the target at
  // every distance, including well inside a single extrusion.
  const inside = { nearest: 0, farthest: 500 }
  for (const distance of [10, 4, 1, 0.4, 0.1]) {
    const { near, far } = perspectiveDepthRange(inside, distance)
    assert.ok(near < distance, `near ${near} must stay in front of a target ${distance}mm away`)
    assert.ok(far > near, 'far must stay behind near')
  }

  // Further back the span floor binds instead, which keeps the bed resolvable from inside a part.
  assert.ok(perspectiveDepthRange(inside, 200).near >= 1.25)
})

test('unusable measurements still give usable planes', () => {
  for (const extent of [
    { nearest: 0, farthest: 0 },
    { nearest: Number.NaN, farthest: Number.NaN },
    { nearest: -5, farthest: 0.01 },
    { nearest: 100, farthest: 100 }
  ]) {
    for (const focus of [0, 100, Number.NaN]) {
      const { near, far } = perspectiveDepthRange(extent, focus)
      assert.ok(Number.isFinite(near) && near > 0, `near ${near} for ${JSON.stringify(extent)}`)
      assert.ok(Number.isFinite(far) && far > near, `far ${far} for ${JSON.stringify(extent)}`)
    }
  }
})

test('a model many metres across is drawn whole, however far away the camera has to be', () => {
  // A mesh saved in the wrong unit. The preview frames it at 1.6 times its size.
  const size = 10_000
  const scene = new THREE.Scene()
  scene.add(mesh([size, size, size], [0, 0, 0]))
  const camera = cameraAt([size * 0.9, -size * 0.9, size * 0.95], [0, 0, 0])
  fitPerspectiveDepthRange(camera, scene, new THREE.Vector3())
  const seen = depthByRays(scene, camera)
  assert.ok(camera.near <= seen.nearest && camera.far >= seen.farthest, `${camera.near} to ${camera.far} cuts ${seen.nearest} to ${seen.farthest}`)

  // The editor keeps the limit it has always had, which its gizmos' guide lines need.
  fitPerspectiveDepthRange(camera, scene, new THREE.Vector3(), EDITOR_MAX_FAR)
  assert.ok(camera.far <= Math.max(EDITOR_MAX_FAR, camera.near * 1.02))
})

test('a surface right in front of the camera is never cut, whatever lies behind it', () => {
  const { near } = perspectiveDepthRange({ nearest: 1, farthest: 600 }, 100)
  assert.ok(near < 1)
})
