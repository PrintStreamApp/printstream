/**
 * The editor reads each mesh with its edge outline, whichever kind of model it comes from.
 *
 * Nothing else fails when a loader stops asking: the outline is then worked out on the page, with
 * the same pixels, and only a dense model on a slow device shows it, as a freeze. Kept apart from the
 * other loader tests because those run without a worker, which the parser remembers.
 */
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import type { EditorImportStore } from './lib/editorImportStore'
import type { EditorProjectSource } from './lib/editorProjectSource'
import { EDGE_OUTLINE_USER_DATA_KEY } from './lib/meshParseCore'
import { installMeshWorker } from './lib/meshParseWorker.testkit'
import { installJsdomGlobals } from '../../test-utils/jsdom'

const dom = installJsdomGlobals()
const { cleanup, renderHook } = await import('@testing-library/react')
const { useEditorGeometryLoaders } = await import('./useEditorGeometryLoaders')

after(() => { cleanup(); dom.window.close() })

test('project parts and imports both arrive with the outline the worker found', async (t) => {
  const edgeOutline = new Float32Array([0, 0, 0, 1, 0, 0])
  const worker = installMeshWorker({ objectId: 1, position: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), edgeOutline })
  t.after(worker.restore)

  // Bytes the page's own readers could not parse, so a silent fallback would fail the test.
  const projectSource = { loadEntry: async () => new Uint8Array([1]) } as unknown as EditorProjectSource
  const importStore = { fetchMesh: async () => new Uint8Array([1]).buffer } as unknown as EditorImportStore
  const { result } = renderHook(() => useEditorGeometryLoaders(
    projectSource, importStore, { current: new Map() }, { current: new Map() }
  ))
  const part = (await result.current.fetchGeometry('3D/Objects/a.model')).get(1)
  const imported = await result.current.fetchImportGeometry('staged')

  assert.deepEqual(worker.requests.map((request) => [request.kind, request.withOutlines]), [['threemf', true], ['stl', true]])
  assert.equal(part?.userData[EDGE_OUTLINE_USER_DATA_KEY], edgeOutline)
  assert.equal(imported.userData[EDGE_OUTLINE_USER_DATA_KEY], edgeOutline)
})
