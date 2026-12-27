import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as THREE from 'three'
import type { StagedImport } from '@printstream/shared'
import { createEditorIndependentCopyImports } from './editorIndependentCopyImports'
import type { EditorImportStore } from './editorImportStore'
import {
  addedPartHostId, buildSceneEdit, cloneEditorState, duplicateInstance, effectiveAddedParts, makeInstanceIndependent,
  type EditorInstance, type EditorState
} from './editorModel'
import { boxSoup, drawnObject, sceneWith } from './objectScene.testkit'

function importedCopy(): EditorInstance {
  return {
    key: 'copy',
    name: 'Copied model',
    parts: [],
    source: { kind: 'import', importId: 'shared', meshUrl: '/mesh/shared' }
  } as unknown as EditorInstance
}

test('independent copies get separate process overrides, base meshes, and added volumes', async () => {
  const copy = importedCopy()
  const volume = {
    key: 'volume',
    name: 'Blocker',
    soup: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    importId: 'shared-volume'
  }
  const state = {
    plates: [{ instances: [copy] }],
    addedParts: { 42: [volume] }
  } as unknown as EditorState
  const staged: Array<{ name: string; normalization: string }> = []
  const store = {
    async fetchMesh() { return new Uint8Array([1, 2, 3]).buffer },
    async stageFile(file: File, normalization: string) {
      staged.push({ name: file.name, normalization })
      return { importId: `private-${staged.length}` } as StagedImport
    },
    duplicate: (importId: string) => `copy of ${importId}`,
    meshUrl(importId: string) { return `/mesh/${importId}` }
  } as unknown as EditorImportStore
  let changed = 0
  let nextSettings: Record<string, Record<string, string | string[]>> | null = null
  const sourceSettings = { 12: { wall_loops: '4' } }
  const controller = createEditorIndependentCopyImports({
    stateRef: { current: state },
    importStore: store,
    getPerObjectSettings: () => ({
      value: sourceSettings,
      onChange: (next) => { nextSettings = next }
    }),
    onImportsChanged: () => { changed += 1 }
  })

  controller.copyProcessOverrides([{ sourceObjectId: 12, cloneObjectId: 42 }])
  await controller.restageMesh('copy')
  controller.separateVolumes(42)

  assert.deepEqual(nextSettings, { 12: { wall_loops: '4' }, 42: { wall_loops: '4' } })
  assert.notEqual(nextSettings?.['42'], sourceSettings[12])
  assert.deepEqual(staged, [{ name: 'Copied model.stl', normalization: 'part' }])
  assert.equal(copy.source.kind === 'import' ? copy.source.importId : null, 'private-1')
  assert.equal(state.addedParts?.[42]?.[0]?.importId, 'copy of shared-volume')
  assert.equal(changed, 1)
})

test('late mesh staging cannot attach an import to a copy removed by undo', async () => {
  const copy = importedCopy()
  const state = { plates: [{ instances: [copy] }] } as EditorState
  let finishFetch: ((bytes: ArrayBuffer) => void) | null = null
  const store = {
    fetchMesh: () => new Promise<ArrayBuffer>((resolve) => { finishFetch = resolve }),
    async stageFile() { return { importId: 'late-import' } as StagedImport },
    meshUrl: (importId: string) => `/mesh/${importId}`
  } as unknown as EditorImportStore
  let changed = 0
  const controller = createEditorIndependentCopyImports({
    stateRef: { current: state },
    importStore: store,
    getPerObjectSettings: () => null,
    onImportsChanged: () => { changed += 1 }
  })

  const pending = controller.restageMesh('copy')
  state.plates[0]!.instances.length = 0
  finishFetch!(new Uint8Array([1, 2, 3]).buffer)
  await pending

  assert.equal(copy.source.kind === 'import' ? copy.source.importId : null, 'shared')
  assert.equal(changed, 0)
})

test('a copy has its painting the moment it exists, and painting it leaves the source alone', () => {
  const { instance } = drawnObject(1, [{ name: 'Sign', boxes: [[0, 0, 4]] }])
  const state = sceneWith(instance)
  state.addedParts = { 1: [{
    key: 'letter', importId: 'letter', name: 'Letter', subtype: 'normal_part', soup: boxSoup([[0, 0, 1]]),
    position: new THREE.Vector3(), rotation: new THREE.Euler(), scale: new THREE.Vector3(1, 1, 1)
  }] }
  state.colorPaint = { 'import:letter': { 0: '8' } }
  state.supportPaint = { 'import:letter': { 1: '4' } }
  const before = cloneEditorState(state)

  const copy = duplicateInstance(instance)
  state.plates[0]!.instances.push(copy)
  makeInstanceIndependent(state, copy)
  createEditorIndependentCopyImports({
    stateRef: { current: state }, importStore: { duplicate: (importId: string) => `${importId}-copy` } as EditorImportStore,
    getPerObjectSettings: () => null, onImportsChanged: () => {}
  }).separateVolumes(addedPartHostId(copy)!)

  assert.equal(effectiveAddedParts(state, copy)[0]!.importId, 'letter-copy')
  assert.deepEqual([state.colorPaint['import:letter-copy'], state.supportPaint['import:letter-copy']], [{ 0: '8' }, { 1: '4' }])
  state.colorPaint['import:letter-copy']![5] = '4C'
  assert.deepEqual(state.colorPaint['import:letter'], { 0: '8' })
  assert.deepEqual(buildSceneEdit(state).importPaint?.map((entry) => [entry.importId, entry.channel, Object.keys(entry.triangles).length]).sort(), [
    ['letter', 'color', 1], ['letter', 'support', 1], ['letter-copy', 'color', 2], ['letter-copy', 'support', 1]
  ])
  assert.deepEqual(before.colorPaint, { 'import:letter': { 0: '8' } }, 'undo goes back to a project without the copy')
})
