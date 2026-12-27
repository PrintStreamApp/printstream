import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as THREE from 'three'
import { selectionOrbitPivot } from './selectionOrbitPivot'

function cube(x: number): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshBasicMaterial())
  mesh.position.set(x, 0, 5)
  mesh.updateMatrixWorld(true)
  return mesh
}

function cameraAbove(): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000)
  camera.position.set(0, -100, 100)
  camera.lookAt(0, 0, 0)
  return camera
}

test('the view turns around the middle of everything selected', () => {
  assert.deepEqual(selectionOrbitPivot(cameraAbove(), [cube(-10), cube(20)])?.toArray(), [5, 0, 5])
})

test('nothing selected, or a selection out of view, leaves the choice to the caller', () => {
  assert.equal(selectionOrbitPivot(cameraAbove(), []), null)
  assert.equal(selectionOrbitPivot(cameraAbove(), [cube(500)]), null)
})
