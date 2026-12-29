/**
 * A grounded part's edge outline must not cost a second copy of its mesh, nor hold the page.
 *
 * three's `EdgesGeometry` computes the whole edge list eagerly and then keeps whatever it was given
 * in `parameters.geometry`, so handing it a clone once left every part with a second copy of its mesh
 * for the life of the scene (8.9% of all non-idle CPU while opening an 18 MB, 7-plate project). The
 * outline now holds only its lines, and a mesh read in a worker brings them along.
 *
 * Nothing type-checks either regression, and the symptom is invisible (slower opens, more memory,
 * identical pixels), so both are pinned here.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as THREE from 'three'
import { buildEdgeOutline, EDGE_OUTLINE_USER_DATA_KEY } from './meshParseCore'
import { createThreeMfPartObject } from './threeMfScene'

/** A part sitting ON the bed, which is what makes the edge outline render at all. */
function groundedPartGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.BoxGeometry(10, 10, 10).toNonIndexed()
  geometry.translate(0, 0, 5) // min z = 0: grounded, so `hasBedClearance` is false
  return geometry
}

function edgeLinesOf(group: THREE.Object3D): THREE.LineSegments | null {
  let found: THREE.LineSegments | null = null
  group.traverse((child) => { if ((child as THREE.LineSegments).isLineSegments) found = child as THREE.LineSegments })
  return found
}

test('the edge outline holds its lines and nothing of the mesh', () => {
  const edges = edgeLinesOf(createThreeMfPartObject(groundedPartGeometry(), { color: '#ff0000' }))

  assert.ok(edges, 'a grounded part should get an edge outline')
  assert.equal(
    (edges.geometry as THREE.BufferGeometry & { parameters?: unknown }).parameters,
    undefined,
    'the outline is an EdgesGeometry, which retains the mesh it was made from for the life of the scene'
  )
  // A box has 12 edges of two points each.
  assert.equal(edges.geometry.getAttribute('position').count, 24)
})

test('an outline that came with the mesh is drawn instead of being worked out again', () => {
  const geometry = groundedPartGeometry()
  const ready = buildEdgeOutline(geometry)
  geometry.userData[EDGE_OUTLINE_USER_DATA_KEY] = ready

  const edges = edgeLinesOf(createThreeMfPartObject(geometry, {}))
  assert.equal(edges?.geometry.getAttribute('position').array, ready)
})

test('the outline still describes the part', () => {
  // Guards the obvious way to "fix" the above: passing no geometry at all.
  const group = createThreeMfPartObject(groundedPartGeometry(), { color: '#ff0000' })
  const edges = edgeLinesOf(group)
  assert.ok(edges)
  const position = edges.geometry.getAttribute('position')
  assert.ok(position && position.count > 0, 'the edge outline has no vertices')
})

test('a mesh read without its outline has it worked out once, for the scene and every picture', () => {
  const geometry = groundedPartGeometry()
  const inScene = edgeLinesOf(createThreeMfPartObject(geometry, {}))
  const inPicture = edgeLinesOf(createThreeMfPartObject(geometry, {}))

  assert.ok(inScene && inPicture)
  assert.notEqual(inPicture.geometry, inScene.geometry, 'disposing the picture would free the scene\'s lines')
  assert.equal(inPicture.geometry.getAttribute('position').array, inScene.geometry.getAttribute('position').array)
})
