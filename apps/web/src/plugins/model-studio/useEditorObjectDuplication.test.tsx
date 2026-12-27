import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import { useState } from 'react'
import * as THREE from 'three'
import { MAX_ADDED_PARTS, type StagedImport } from '@printstream/shared'
import { installJsdomGlobals } from '../../test-utils/jsdom'
import type { createEditorIndependentCopyImports } from './lib/editorIndependentCopyImports'
import { instanceFromStagedImport, seedEmptyEditorState, type EditorState } from './lib/editorModel'

const dom = installJsdomGlobals()
const { act, cleanup, renderHook } = await import('@testing-library/react')
const { useEditorObjectDuplication } = await import('./useEditorObjectDuplication')

afterEach(cleanup)
after(() => dom.window.close())

const bounds = { min: { x: -5, y: -5, z: 0 }, max: { x: 5, y: 5, z: 10 } }
const staged: StagedImport = {
  importId: 'shared', name: 'Bracket', format: 'stl', triangleCount: 12, bounds,
  parts: [{ name: 'Bracket', triangleCount: 12, bounds, subtype: null }]
}

function duplicationFixture() {
  const initial = seedEmptyEditorState()
  const source = instanceFromStagedImport(staged)
  initial.plates[0]!.instances.push(source)
  const stateRef: { current: EditorState | null } = { current: initial }
  const restages: Array<{ key: string; live: boolean }> = []
  const history = { frames: 0 }
  const settingsCopies: Array<ReadonlyArray<{ sourceObjectId: number; cloneObjectId: number }>> = []
  const imports = {
    copyProcessOverrides(copies) { settingsCopies.push(copies) },
    joinProcessOverrides() {},
    separateVolumes() {},
    async restageMesh(key: string) {
      const live = stateRef.current?.plates.some((plate) =>
        plate.instances.some((instance) => instance.key === key)) ?? false
      restages.push({ key, live })
    }
  } as ReturnType<typeof createEditorIndependentCopyImports>

  const view = renderHook(() => {
    const [state, setState] = useState<EditorState | null>(initial)
    stateRef.current = state
    const actions = useEditorObjectDuplication({
      activePlateIndex: 1,
      state,
      stateRef,
      selectionFor: (key) => [key],
      updatePlates: (updater) => setState((current) => current
        ? { ...current, plates: updater(current.plates) }
        : current),
      selectExclusive: () => {},
      independentCopyImports: imports,
      promptText: async () => null,
      recordHistoryRef: { current: () => { history.frames += 1 } },
      refreshAddedPartMeshes: () => {},
      regenerateThumbnailRef: { current: null },
      setState
    })
    return { state, ...actions }
  })
  return { ...view, source, restages, history, settingsCopies }
}

test('independent duplication re-homes an import only after its clone is on the live plate', () => {
  const fixture = duplicationFixture()
  act(() => fixture.result.current.handleDuplicate(fixture.source.key, true))

  const clone = fixture.result.current.state!.plates[0]!.instances[1]!
  assert.equal(fixture.result.current.state!.plates[0]!.instances.length, 2)
  assert.notEqual(clone.source.kind === 'import' ? clone.source.replacedObjectId : null,
    fixture.source.source.kind === 'import' ? fixture.source.source.replacedObjectId : null)
  assert.deepEqual(fixture.restages, [{ key: clone.key, live: true }])
  assert.equal(fixture.result.current.linkedCopyCountFor(clone.key), 1)
})

test('linked duplication retains one editable identity and does not restage an import', () => {
  const fixture = duplicationFixture()
  act(() => fixture.result.current.handleDuplicate(fixture.source.key))

  const clone = fixture.result.current.state!.plates[0]!.instances[1]!
  assert.equal(fixture.result.current.linkedCopyCountFor(clone.key), 2)
  assert.deepEqual(fixture.restages, [])
})

test('making copies independent unlinks every copy but the first, as one undo step', () => {
  const fixture = duplicationFixture()
  act(() => fixture.result.current.handleDuplicate(fixture.source.key, false, 2))
  const keys = fixture.result.current.state!.plates[0]!.instances.map((instance) => instance.key)
  assert.equal(fixture.result.current.linkedCopyCountFor(keys[0]!), 3)

  const framesBefore = fixture.history.frames
  act(() => fixture.result.current.handleMakeCopiesIndependent(keys))
  assert.equal(fixture.history.frames - framesBefore, 1)

  for (const key of keys) assert.equal(fixture.result.current.linkedCopyCountFor(key), 1, key)
  // The unlinked copies re-stage their own meshes; the first keeps the original's.
  assert.deepEqual(fixture.restages.map((entry) => entry.key), keys.slice(1))
})

test('an independent copy is refused when the project could not hold its parts, and a linked one is not', () => {
  const fixture = duplicationFixture()
  const { source } = fixture
  const hostId = source.source.kind === 'import' ? source.source.replacedObjectId! : 0
  fixture.result.current.state!.addedParts = {
    [hostId]: Array.from({ length: MAX_ADDED_PARTS / 2 + 1 }, (_unused, index) => ({
      key: `part-${index}`, importId: `part-${index}`, name: 'Part', subtype: 'normal_part', soup: new Float32Array(9),
      position: new THREE.Vector3(), rotation: new THREE.Euler(), scale: new THREE.Vector3(1, 1, 1)
    }))
  }
  const placed = () => fixture.result.current.state!.plates[0]!.instances.length
  act(() => fixture.result.current.handleDuplicate(source.key, true))
  assert.equal(placed(), 1)
  act(() => fixture.result.current.handleDuplicate(source.key))
  assert.equal(placed(), 2)
})

test('several independent copies take their settings in one change, as one undo step', () => {
  const fixture = duplicationFixture()
  act(() => fixture.result.current.handleDuplicate(fixture.source.key, true, 3))

  // The settings are read again only on the next render, so a change per copy would leave the last one.
  assert.equal(fixture.settingsCopies.length, 1)
  assert.equal(new Set(fixture.settingsCopies[0]!.map((copy) => copy.cloneObjectId)).size, 3)
  assert.equal(fixture.history.frames, 1)
  const placed = fixture.result.current.state!.plates[0]!.instances
  assert.equal(new Set(placed.map((instance) => `${instance.position.x},${instance.position.y}`)).size, 4)
})
