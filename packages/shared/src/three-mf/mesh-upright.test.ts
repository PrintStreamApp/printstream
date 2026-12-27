import assert from 'node:assert/strict'
import test from 'node:test'
import { computeMeshBounds } from './mesh-stl.js'
import { turnYUpMeshUpright } from './mesh-upright.js'

test('a Y-up model is stood on the bed facing the front, with its parts', () => {
  // A figure 3 tall along Y, with its front at +Z.
  const positions = [0, 0, 0, 1, 3, 2]
  const part = { positions: [...positions], indices: [], bounds: computeMeshBounds(positions) }
  const mesh = turnYUpMeshUpright({
    positions: [...positions], indices: [], bounds: computeMeshBounds(positions), parts: [{ name: 'Body', mesh: part }]
  })

  assert.deepEqual(mesh.positions, [0, 0, 0, 1, -2, 3])
  assert.deepEqual(mesh.bounds, { min: { x: 0, y: -2, z: 0 }, max: { x: 1, y: 0, z: 3 } })
  assert.deepEqual(mesh.parts?.[0]?.mesh.positions, [0, 0, 0, 1, -2, 3])
  assert.deepEqual(mesh.parts?.[0]?.mesh.bounds, mesh.bounds)
})

test('a part that shares the model\'s positions is turned once', () => {
  const positions = [1, 2, 3]
  const shared = { positions, indices: [], bounds: computeMeshBounds(positions) }
  turnYUpMeshUpright({ ...shared, parts: [{ name: 'Only', mesh: shared }] })
  assert.deepEqual(positions, [1, -3, 2])
})
