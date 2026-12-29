import assert from 'node:assert/strict'
import test from 'node:test'
import * as THREE from 'three'
import type { LibraryThreeMfScene } from '@printstream/shared'
import { installMeshWorker } from './meshParseWorker.testkit'
import { createFileOrderPlacer, streamThreeMfSceneParts } from './threeMfSceneStream'

test('parts stand in file order whichever finishes loading first', () => {
  const plate = new THREE.Group()
  const bed = new THREE.Object3D()
  plate.add(bed)
  const parts = Array.from({ length: 5 }, () => new THREE.Object3D())
  const place = createFileOrderPlacer(plate)
  for (const position of [3, 0, 4, 2, 1]) place(parts[position]!, position)

  assert.deepEqual(plate.children, [bed, ...parts])
  assert.ok(parts.every((part) => part.parent === plate))
})

test('the worker reads the parts and their outlines, leaving the page neither', async (t) => {
  const outline = new Float32Array([0, 0, 0, 1, 0, 0])
  const worker = installMeshWorker({ objectId: 1, position: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), edgeOutline: outline })
  t.after(worker.restore)

  const plate = new THREE.Group()
  const part = { entryPath: '3D/a.model', objectId: 1, transform: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0] }
  const scene = { parts: [part] } as unknown as LibraryThreeMfScene
  // Bytes the page's own reader could not parse, so a silent fallback would fail the test.
  await streamThreeMfSceneParts(async () => new Uint8Array([1]), scene, plate, new AbortController().signal, () => {})

  assert.deepEqual(worker.requests.map((request) => request.withOutlines), [true])
  const lines: THREE.LineSegments[] = []
  plate.traverse((child) => { if (child instanceof THREE.LineSegments) lines.push(child) })
  assert.equal(lines[0]?.geometry.getAttribute('position').array, outline)
})
