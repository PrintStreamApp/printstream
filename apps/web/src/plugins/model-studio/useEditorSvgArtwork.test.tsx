import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import type { SvgPartRecord } from '@printstream/shared/three-mf'
import { installJsdomGlobals } from '../../test-utils/jsdom'
import type { EditorProjectSource } from './lib/editorProjectSource'
import type { EditorState } from './lib/editorModel'

const dom = installJsdomGlobals()
;(globalThis as { DOMParser?: typeof DOMParser }).DOMParser = dom.window.DOMParser
Object.assign(globalThis, { XMLSerializer: dom.window.XMLSerializer })
const { act, cleanup, renderHook, waitFor } = await import('@testing-library/react')
const { useEditorSvgArtwork } = await import('./useEditorSvgArtwork')

afterEach(cleanup)
after(() => dom.window.close())

const markup = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><circle cx="20" cy="20" r="12" fill="black"/></svg>'
const record: SvgPartRecord = {
  entryPath: '3D/logo.svg', fileName: 'logo.svg', pieceIndex: 0,
  widthMm: 50, thickness: 3, includeBackground: false
}

test('reopen reads unsaved SVG bytes and leaving the tool clears its pending session', async () => {
  const calls: string[] = []
  const source = {
    listEntries: async () => { calls.push('list'); return [] },
    loadEntry: async () => { calls.push('archive'); throw new Error('archive was read') }
  } as unknown as EditorProjectSource
  const state = { plates: [], svgSources: { '3D/logo.svg': markup } } as unknown as EditorState
  const projectSourceRef = { current: source }
  const stateRef = { current: state }
  const busy: boolean[] = []
  const { result, rerender } = renderHook(
    ({ active }) => useEditorSvgArtwork({
      active, projectSourceRef, stateRef,
      setImporting: (value) => { if (typeof value === 'boolean') busy.push(value) }
    }),
    { initialProps: { active: true } }
  )

  await act(async () => { await result.current.reopenArtwork(record, 7, 'normal_part') })
  assert.deepEqual(calls, ['list'])
  assert.deepEqual(busy, [true, false])
  assert.equal(result.current.svgMarkup, markup)
  assert.equal(result.current.svgTool.widthMm, 50)
  assert.equal(result.current.svgTool.thickness, 3)
  assert.equal(result.current.reeditSvgRef.current?.hostId, 7)

  rerender({ active: false })
  await waitFor(() => assert.equal(result.current.svgArtwork, null))
  assert.equal(result.current.svgMarkup, null)
  assert.equal(result.current.reeditSvgRef.current, null)
})

test('a new file with no painted shape leaves a useful error instead of stale artwork', async () => {
  const source = { listEntries: async () => [] } as unknown as EditorProjectSource
  const { result } = renderHook(() => useEditorSvgArtwork({
    active: true,
    projectSourceRef: { current: source },
    stateRef: { current: null },
    setImporting: () => {}
  }))

  await act(async () => {
    await result.current.fileChosen({
      name: 'empty.svg', text: async () => '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>'
    } as File)
  })
  assert.equal(result.current.svgArtwork, null)
  assert.match(result.current.svgEmptyReason ?? '', /Nothing in this file is painted/)
  assert.equal(result.current.svgFileName, 'empty.svg')
})

test('reopening stored artwork reads it the way it was saved, and says what is not trimmed', async () => {
  const clipped = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
    <defs><clipPath id="c"><rect width="50" height="100"/></clipPath></defs>
    <rect width="80" height="80" clip-path="url(#c)"/></svg>`
  const state = { plates: [], svgSources: { '3D/logo.svg': clipped } } as unknown as EditorState
  const source = { listEntries: async () => [] } as unknown as EditorProjectSource
  const { result } = renderHook(() => useEditorSvgArtwork({
    active: true, projectSourceRef: { current: source }, stateRef: { current: state }, setImporting: () => {}
  }))

  // Saved before the importer knew clip paths: the parts are whole, so they must be read whole.
  await act(async () => { await result.current.reopenArtwork(record, 7, 'normal_part') })
  assert.equal(result.current.svgArtwork?.width, 80)
  assert.match(result.current.svgEmptyReason ?? '', /could not be trimmed/)

  await act(async () => { await result.current.reopenArtwork({ ...record, clipsApplied: true }, 7, 'normal_part') })
  assert.ok(Math.abs(result.current.svgArtwork!.width - 50) < 1e-6)
  assert.equal(result.current.svgEmptyReason, null)
})

test('a new file starts at its own size, and a Studio part opens at the width it has', async () => {
  const stated = '<svg xmlns="http://www.w3.org/2000/svg" width="80mm" height="80mm" viewBox="0 0 40 40"><rect width="20" height="40"/></svg>'
  const state = { plates: [], svgSources: { '3D/logo.svg': stated } } as unknown as EditorState
  const source = { listEntries: async () => [] } as unknown as EditorProjectSource
  const { result } = renderHook(() => useEditorSvgArtwork({
    active: true, projectSourceRef: { current: source }, stateRef: { current: state }, setImporting: () => {}
  }))

  await act(async () => { await result.current.fileChosen({ name: 'stated.svg', text: async () => stated } as File) })
  assert.equal(result.current.svgTool.widthMm, 40, 'half of an 80 mm page')

  // BambuStudio's record has no width, so it was opened at whatever the panel last showed.
  const studio = { ...record, widthMm: 0, clipsApplied: true }
  await act(async () => { await result.current.reopenArtwork(studio, 7, 'normal_part', 120) })
  assert.equal(result.current.svgTool.widthMm, 120)

  // Another file for artwork already on the model takes the size that artwork has.
  await act(async () => { await result.current.fileChosen({ name: 'bare.svg', text: async () => markup } as File) })
  assert.equal(result.current.svgTool.widthMm, 120)
})

test('artwork stays open after it is added, and undoing it goes back to a file not added yet', async () => {
  const state = { plates: [], addedParts: { 7: [{ key: 'a', subtype: 'normal_part', svgPart: record }] } } as unknown as EditorState
  const source = { listEntries: async () => [] } as unknown as EditorProjectSource
  const options = {
    active: true, projectSourceRef: { current: source }, stateRef: { current: state }, setImporting: () => {}, restoreToken: 0
  }
  const { result, rerender } = renderHook(() => useEditorSvgArtwork({ ...options }))
  await act(async () => { await result.current.fileChosen({ name: 'logo.svg', text: async () => markup } as File) })
  act(() => { result.current.continueEditing({ entryPath: '3D/logo.svg', hostId: 7 }) })
  assert.equal(result.current.reeditSvgCount, 1)
  assert.equal(result.current.reeditSvgRef.current?.loadedMarkup, markup)

  state.addedParts = {}
  options.restoreToken = 1
  rerender()
  assert.equal(result.current.reeditSvgCount, 0)
  assert.equal(result.current.reeditSvgRef.current, null)
  assert.equal(result.current.svgMarkup, markup, 'the file has to be chosen again')
})
