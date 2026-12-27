import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import { MAX_ADDED_PARTS } from '@printstream/shared'
import { installJsdomGlobals } from '../../test-utils/jsdom'
import { effectiveAddedParts, type EditorState } from './lib/editorModel'
import { countingImportStore, drawnObject, sceneWith } from './lib/objectScene.testkit'

const dom = installJsdomGlobals()
const { act, cleanup, renderHook } = await import('@testing-library/react')
const { useEditorPartClone } = await import('./useEditorPartClone')

afterEach(cleanup)
after(() => dom.window.close())

test('cloning a part stops before it stages anything the project could not hold', async () => {
  const { instance, group } = drawnObject(1, [{ name: 'Sign', boxes: [[0, 0, 4]] }])
  const state = sceneWith(instance)
  state.addedParts = { 1: Array(MAX_ADDED_PARTS - 2).fill({ key: 'x' }) } as unknown as EditorState['addedParts']
  const importStore = countingImportStore()
  const cloner = (count: string) => renderHook(() => useEditorPartClone({
    activePlateIndex: 1, stateRef: { current: state }, groupByKeyRef: { current: new Map([[instance.key, group]]) },
    selectedKeyRef: { current: instance.key }, importStore, promptText: async () => count, recordHistory: () => {},
    setState: () => {}, setImporting: () => {}, selectNewParts: () => {}, refreshAddedPartMeshes: () => {}, regenerateThumbnailRef: { current: null }
  })).result.current

  const part = [{ kind: 'baked', partIndex: 0 }] as const

  const three = cloner('3')
  await act(() => three(1, part))
  assert.equal(importStore.files.length, 0)
  const two = cloner('2')
  await act(() => two(1, part))
  assert.equal(effectiveAddedParts(state, instance).length, MAX_ADDED_PARTS)
})

test('the copies of a part are staged a few at a time, in order', async () => {
  const { instance, group } = drawnObject(1, [{ name: 'Sign', boxes: [[0, 0, 4]] }])
  const state = sceneWith(instance)
  const counting = countingImportStore()
  let running = 0
  let most = 0
  const importStore = { ...counting, stageFile: async (...args: Parameters<typeof counting.stageFile>) => {
    running += 1
    most = Math.max(most, running)
    await new Promise((resolve) => setTimeout(resolve, 0))
    running -= 1
    return await counting.stageFile(...args)
  } }
  const clone = renderHook(() => useEditorPartClone({
    activePlateIndex: 1, stateRef: { current: state }, groupByKeyRef: { current: new Map([[instance.key, group]]) },
    selectedKeyRef: { current: instance.key }, importStore, promptText: async () => '20', recordHistory: () => {},
    setState: () => {}, setImporting: () => {}, selectNewParts: () => {}, refreshAddedPartMeshes: () => {}, regenerateThumbnailRef: { current: null }
  })).result.current
  await act(() => clone(1, [{ kind: 'baked', partIndex: 0 }]))

  const copies = effectiveAddedParts(state, instance)
  assert.equal(copies.length, 20)
  assert.ok(most <= 6, `${most} uploads at once`)
  const places = copies.map((part) => part.position.x)
  assert.deepEqual(places, [...places].sort((a, b) => a - b))
})
