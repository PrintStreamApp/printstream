import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as THREE from 'three'
import { replaceAddedPartSceneMeshes } from '../addedPartSceneMeshes'
import { computeFootprintCells, printableMeshBox, type LayerBandUniforms } from '../editorGeometry'
import type { EditorInstance, EditorState } from './editorModel'
import { createEditorInstanceGroupBuilder } from './editorInstanceGroup'
import { holdsExactShape } from './editorObjectPose'

function instance(source: EditorInstance['source']): EditorInstance {
  return {
    key: 'model', source, objectId: 7, instanceId: 0, name: 'Model',
    position: new THREE.Vector3(1, 2, 0), rotation: new THREE.Euler(),
    scale: new THREE.Vector3(1, 1, 1), filamentId: 1, printable: true,
    color: '#123456', parts: []
  }
}

function geometry(): THREE.BufferGeometry {
  const mesh = new THREE.BufferGeometry()
  mesh.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3))
  return mesh
}

function layerBands(): LayerBandUniforms {
  return {
    uFcCount: { value: 0 }, uFcHeights: { value: [] }, uFcColors: { value: [] },
    uPauseCount: { value: 0 }, uPauseHeights: { value: [] }
  }
}

test('a saved object with no source parts survives only when it has session-added volumes', async () => {
  let state = {} as EditorState
  let added = 0
  const build = createEditorInstanceGroupBuilder({
    getState: () => state,
    resolveColorFilamentId: (id) => id,
    getFilamentColors: () => null,
    getLayerBandUniforms: layerBands,
    fetchGeometry: async () => { throw new Error('no parts to fetch') },
    fetchImportGeometry: async () => { throw new Error('no imports to fetch') },
    seedPaintOverlays: () => undefined,
    addBrimEarMarkers: () => undefined,
    addSessionPartMeshes: () => { added += 1 }
  })
  const saved = instance({ kind: 'object' })
  assert.equal(await build(saved), null)
  assert.equal(added, 0)

  state = { addedParts: { 7: [{ key: 'volume' }] } } as unknown as EditorState
  const group = await build(saved)
  assert.ok(group)
  assert.equal(group.userData.instanceKey, 'model')
  assert.deepEqual(group.position.toArray(), [1, 2, 0])
  assert.equal(added, 1)
})

test('a staged import keeps its exact matrix and receives session overlays', async () => {
  let markers = 0
  let added = 0
  const build = createEditorInstanceGroupBuilder({
    getState: () => null,
    resolveColorFilamentId: (id) => id,
    getFilamentColors: () => ({ 1: '#abcdef' }),
    getLayerBandUniforms: layerBands,
    fetchGeometry: async () => { throw new Error('import must not read project geometry') },
    fetchImportGeometry: async () => geometry(),
    seedPaintOverlays: () => undefined,
    addBrimEarMarkers: () => { markers += 1 },
    addSessionPartMeshes: () => { added += 1 }
  })
  const imported = {
    ...instance({ kind: 'import', importId: 'staged', meshUrl: '/mesh', replacedObjectId: -7 }),
    exactMatrix: [1, 0, 0, 0.5, 1, 0, 0, 0, 1, 7, 8, 0]
  }
  const group = await build(imported)
  assert.ok(group)
  assert.equal(holdsExactShape(group), true)
  assert.deepEqual(group.position.toArray(), [7, 8, 0])
  assert.deepEqual((group.userData.rotor as THREE.Group).rotation.toArray().slice(0, 3), [0, 0, 0])
  assert.equal(markers, 1)
  assert.equal(added, 1)
})

test('a group built for measuring stands where the scene\'s does, without outlines, aids or copies', async () => {
  const box = new THREE.BoxGeometry(40, 10, 6).toNonIndexed().translate(0, 0, 3)
  const soup = new THREE.BoxGeometry(8, 8, 30).toNonIndexed().getAttribute('position').array as Float32Array
  const added = (key: string, subtype: string, x: number) => ({
    key, importId: key, subtype, soup,
    position: new THREE.Vector3(x, 0, 15), rotation: new THREE.Euler(0, 0, 0.4), scale: new THREE.Vector3(1, 2, 1)
  })
  const saved: EditorInstance = {
    ...instance({ kind: 'object' }),
    position: new THREE.Vector3(50, 60, 0), rotation: new THREE.Euler(0, 0, 0.7), scale: new THREE.Vector3(1.5, 1.5, 2),
    parts: [
      { entryPath: 'a', componentObjectId: 1, partIndex: 0, transform: [1, 0, 0, 0, 1, 0, 0, 0, 1, 5, 0, 0], filamentId: 1, name: null, color: null, subtype: null },
      { entryPath: 'a', componentObjectId: 2, partIndex: 1, transform: [1, 0, 0, 0, 1, 0, 0, 0, 1, 80, 0, 0], filamentId: 1, name: null, color: null, subtype: 'modifier_part' }
    ]
  } as EditorInstance
  const imported: EditorInstance = {
    ...instance({ kind: 'import', importId: 'staged', meshUrl: '/mesh', replacedObjectId: -7 }),
    exactMatrix: [1, 0, 0, 0.5, 1, 0, 0, 0, 1, 70, 80, 0]
  }
  const state = { addedParts: { 7: [added('boss', 'normal_part', 60), added('blocker', 'support_blocker', -90)] } } as unknown as EditorState
  let decorated = 0
  const build = createEditorInstanceGroupBuilder({
    getState: () => state,
    resolveColorFilamentId: (id) => id,
    getFilamentColors: () => null,
    getLayerBandUniforms: layerBands,
    fetchGeometry: async () => new Map([[1, box], [2, box]]),
    fetchImportGeometry: async () => box,
    seedPaintOverlays: () => { decorated += 1 },
    addBrimEarMarkers: () => { decorated += 1 },
    addSessionPartMeshes: (group, entry) => {
      decorated += 1
      replaceAddedPartSceneMeshes({
        group, instance: entry, state, resolveColorFilamentId: (id) => id, filamentColors: null,
        layerBandUniforms: layerBands(), seedPaintOverlays: () => undefined
      })
    }
  })

  for (const model of [saved, imported]) {
    const shown = (await build(model))!
    decorated = 0
    const bare = (await build(model, { measureOnly: true }))!
    assert.deepEqual([...computeFootprintCells(bare)].sort(), [...computeFootprintCells(shown)].sort())
    assert.ok(printableMeshBox(bare).equals(printableMeshBox(shown)))
    assert.equal(decorated, 0)
    bare.traverse((child) => {
      assert.ok(!(child as THREE.LineSegments).isLineSegments, 'an outline was built')
      const mesh = child as THREE.Mesh
      if (mesh.isMesh && mesh.parent !== bare.userData.rotor) {
        assert.equal(mesh.geometry.getAttribute('position'), box.getAttribute('position'), 'the vertices were copied')
        assert.notEqual(mesh.geometry, box, 'disposing it would free the cached geometry')
      }
    })
  }
})
