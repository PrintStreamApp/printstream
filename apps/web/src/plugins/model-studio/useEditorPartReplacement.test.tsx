import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import type { StagedImport } from '@printstream/shared'
import { installJsdomGlobals } from '../../test-utils/jsdom'
import { countingImportStore, drawnObject, sceneWith } from './lib/objectScene.testkit'

const dom = installJsdomGlobals()
const { cleanup, renderHook } = await import('@testing-library/react')
const { useEditorPartReplacement } = await import('./useEditorPartReplacement')

afterEach(cleanup)
after(() => dom.window.close())

test('a piece of a cut is not replaced, part or whole, and nothing is asked, staged or changed', async () => {
  const { instance, group } = drawnObject(1, [{ name: 'Half', boxes: [[0, 0, 4]] }, { name: 'Peg', boxes: [[0, 0, 1]] }], { cutId: 1 })
  const importStore = countingImportStore()
  const untouched = () => assert.fail('the project changed')
  const { current } = renderHook(() => useEditorPartReplacement({
    activePlateIndex: 1, stateRef: { current: sceneWith(instance) }, groupByKeyRef: { current: new Map([[instance.key, group]]) },
    selectedKeyRef: { current: instance.key }, importStore, resolveFilamentIdRef: { current: (id) => id },
    projectRevisionRef: { current: 0 }, confirm: async () => untouched(), recordHistory: untouched,
    publishGeometry: untouched, selectNewParts: untouched
  })).result

  const staged = { importId: 'new', name: 'New', parts: [{ name: 'New' }] } as StagedImport
  await assert.rejects(current.replacePart(1, { kind: 'baked', partIndex: 0 }, staged), /piece of a cut/)
  await assert.rejects(current.shouldReplaceWhole(instance.key, staged), /piece of a cut/)
  assert.equal(importStore.files.length, 0)
})
