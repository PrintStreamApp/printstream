import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import { useState } from 'react'
import { installJsdomGlobals } from '../../test-utils/jsdom'
import type { EditorState } from './lib/editorModel'
import { countingImportStore, drawnObject, sceneWith } from './lib/objectScene.testkit'

const dom = installJsdomGlobals()
const { act, cleanup, renderHook } = await import('@testing-library/react')
const { useEditorShellSplit } = await import('./useEditorShellSplit')

afterEach(cleanup)
after(() => dom.window.close())

function fixture(onStage: (stateRef: { current: EditorState | null }) => void = () => {}) {
  const { instance: source, group } = drawnObject(7, [
    { name: 'White', boxes: [[0, 0, 4], [10, 0, 2]], filamentId: 1 },
    { name: 'Black', boxes: [[20, 0, 2]], filamentId: 2 }
  ])
  const stateRef: { current: EditorState | null } = { current: sceneWith(source) }
  stateRef.current!.partProcessOverrides = { '7:1': { wall_loops: '5' } }
  const importStore = countingImportStore()
  const { stageFile } = importStore
  importStore.stageFile = (...args) => {
    onStage(stateRef)
    return stageFile(...args)
  }
  const overrides: unknown[] = []
  let history = 0
  const view = renderHook(() => {
    const [selectedKey, selectExclusive] = useState<string | null>(source.key)
    const [importing, setImporting] = useState(false)
    const actions = useEditorShellSplit({
      activePlateIndex: 1,
      stateRef,
      groupByKeyRef: { current: new Map([[source.key, group]]) },
      importStore,
      resolveFilamentIdRef: { current: (id) => id ?? 1 },
      processOverrides: { joinProcessOverrides: (targets) => { overrides.push(...targets) } },
      recordHistory: () => { history += 1 },
      publishGeometry: (next) => { stateRef.current = next },
      selectExclusive,
      setImporting
    })
    return { selectedKey, importing, ...actions }
  })
  return { ...view, source, stateRef, overrides, get history() { return history } }
}

test('Split to objects is one step, selects a result and hands on the settings of object and part', async () => {
  const setup = fixture()
  await act(async () => setup.result.current.handleSplitToObjects(setup.source.key))

  const instances = setup.stateRef.current!.plates[0]!.instances
  assert.deepEqual(instances.map((entry) => [entry.name, entry.filamentId]), [['White', 1], ['Black', 2]])
  assert.equal(setup.result.current.selectedKey, instances[0]!.key)
  assert.equal(setup.history, 1)
  assert.equal(setup.result.current.importing, false)
  assert.deepEqual(setup.overrides.map((target) => {
    const { sourceIds, own } = target as { sourceIds: number[]; own: Record<string, string> }
    return [sourceIds, own]
  }), [[[7], {}], [[7], { wall_loops: '5' }]])
})

test('Split to parts changes the object in place, as one step', async () => {
  const setup = fixture()
  await act(async () => setup.result.current.handleSplitToParts(setup.source.key))
  assert.deepEqual(setup.stateRef.current!.addedParts?.[7]?.map((part) => part.name), ['White_1', 'White_2', 'Black'])
  assert.equal(setup.result.current.selectedKey, setup.source.key)
  assert.equal(setup.history, 1)
})

test('a split that is staged after the project changed is dropped', async () => {
  const setup = fixture((stateRef) => { stateRef.current = { ...stateRef.current! } })
  await act(async () => setup.result.current.handleSplitToParts(setup.source.key))
  await act(async () => setup.result.current.handleSplitToObjects(setup.source.key))
  assert.equal(setup.history, 0)
  assert.equal(setup.stateRef.current!.addedParts, undefined)
  assert.equal(setup.result.current.importing, false)
})
