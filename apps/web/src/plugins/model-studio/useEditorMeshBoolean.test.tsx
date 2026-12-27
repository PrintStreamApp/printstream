/** Mesh boolean as a run: what happens to it when the tool, or the project under it, goes away. */
import assert from 'node:assert/strict'
import { after, afterEach, beforeEach, test } from 'node:test'
import * as THREE from 'three'
import type { StagedImport } from '@printstream/shared'
import { installJsdomGlobals } from '../../test-utils/jsdom'
import type { GizmoMode } from './editorGeometry'
import type { EditorInstance } from './lib/editorModel'
import type { MeshToolRequest, MeshToolResponse } from './lib/meshToolWorker'

/** A worker that answers with the first operand when a test says so. */
class StandInWorker {
  static current: StandInWorker
  onmessage: ((event: { data: MeshToolResponse }) => void) | null = null
  request: MeshToolRequest | null = null
  constructor() {
    StandInWorker.current = this
    setImmediate(() => this.onmessage?.({ data: { kind: 'ready' } }))
  }

  postMessage(request: MeshToolRequest): void {
    this.request = request
    requests += 1
  }

  terminate(): void { this.onmessage = null }

  answer(): void {
    const request = this.request!
    const soup = request.kind === 'boolean' ? request.listA[0]!.slice(0) : new ArrayBuffer(0)
    this.onmessage?.({ data: { kind: 'done', id: request.id, soup, paint: {}, coarsened: false } })
  }
}

const dom = installJsdomGlobals()
;(globalThis as { Worker?: unknown }).Worker = StandInWorker
const { act, cleanup, renderHook } = await import('@testing-library/react')
const { seedEmptyEditorState } = await import('./lib/editorModel')
const { useEditorMeshBoolean } = await import('./useEditorMeshBoolean')

let requests = 0
beforeEach(() => { requests = 0 })
afterEach(cleanup)
after(() => dom.window.close())

/** The tool open on two overlapping boxes, with everything it changes recorded. */
function openTool() {
  const state = seedEmptyEditorState()
  const groups = new Map<string, THREE.Group>()
  for (const [key, x] of [['a', 0], ['b', 5]] as const) {
    const group = new THREE.Group()
    group.add(new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10).translate(x, 0, 5).toNonIndexed()))
    groups.set(key, group)
    state.plates[0]!.instances.push({ key, name: key, filamentId: 1, printable: true, parts: [], source: { kind: 'object' } } as unknown as EditorInstance)
  }
  const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } }
  const staged = { importId: 'r', name: 'r', format: 'stl', triangleCount: 12, bounds, parts: [{ name: 'r', triangleCount: 12, bounds, subtype: null }] }
  const projectRevisionRef = { current: 0 }
  const changes: string[] = []
  const keys = ['a', 'b']
  const extraSelectedKeys = ['b']
  const allSelectedKeys = () => keys
  const ignore = () => {}
  const fixed = {
    setGizmoMode: ignore, selectedKey: 'a', extraSelectedKeys, allSelectedKeys, activePlateIndex: state.plates[0]!.index,
    stateRef: { current: state }, groupByKeyRef: { current: groups }, setState: () => { changes.push('scene') },
    importStore: { stageFile: async () => staged as unknown as StagedImport, meshUrl: () => '' },
    recordHistoryRef: { current: () => { changes.push('history') } }, projectRevisionRef, collectHelperVolumesFor: () => [],
    rotorOf: (group: THREE.Group) => group, resolveFilamentIdRef: { current: (id: number | null) => id }, nextInstanceKey: () => 'n',
    setSelectedKey: ignore, setExtraSelectedKeys: ignore, setPartSelection: ignore, setGizmoPart: ignore,
    setAddedPartMeshVersion: ignore, setRebuildToken: ignore, regenerateActiveThumbnailRef: { current: null },
    addedPartMeshVersion: 0, rebuildToken: 0
  } as unknown as Omit<Parameters<typeof useEditorMeshBoolean>[0], 'gizmoMode'>
  const view = renderHook(({ gizmoMode }) => useEditorMeshBoolean({ ...fixed, gizmoMode }), { initialProps: { gizmoMode: 'meshBoolean' as GizmoMode } })
  return { view, changes, projectRevisionRef }
}

/** Let the worker start and take what it is given. */
const settle = () => act(async () => { for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setImmediate(resolve)) })

test('a boolean left alone is applied as one undo step, however often Apply was pressed', async () => {
  const { view, changes } = openTool()
  act(() => { view.result.current.apply(); view.result.current.apply() })
  await settle()
  assert.equal(requests, 1)
  StandInWorker.current.answer()
  await settle()
  assert.deepEqual(changes, ['history', 'scene'])
})

test('closing the tool or the editor while it runs changes nothing, then or later', async () => {
  for (const leave of ['tool', 'editor'] as const) {
    const { view, changes } = openTool()
    act(() => view.result.current.apply())
    await settle()
    const worker = StandInWorker.current
    assert.ok(worker.request, 'fixture: the boolean is running')
    if (leave === 'tool') view.rerender({ gizmoMode: 'translate' })
    else view.unmount()
    worker.answer()
    await settle()
    assert.deepEqual(changes, [], leave)
  }
})

test('a project edited while the boolean ran does not get its result', async () => {
  const { view, changes, projectRevisionRef } = openTool()
  act(() => view.result.current.apply())
  await settle()
  projectRevisionRef.current += 1
  StandInWorker.current.answer()
  await settle()
  assert.deepEqual(changes, [])
})
