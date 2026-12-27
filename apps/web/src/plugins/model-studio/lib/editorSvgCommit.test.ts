import assert from 'node:assert/strict'
import test, { after, before } from 'node:test'
import type { JSDOM } from 'jsdom'
import { installJsdomGlobals } from '../../../test-utils/jsdom'
import type { EditorImportStore } from './editorImportStore'
import { addedPartHostId, buildSceneEdit, seedEmptyEditorState, type EditorState } from './editorModel'
import type { EditorSvgCommitOptions } from './editorSvgCommit'
import { standaloneArtwork } from './standaloneArtwork'

let dom: JSDOM
let parseSvgShapes: typeof import('./svgGeometry').parseSvgShapes
let commitEditorSvgArtwork: typeof import('./editorSvgCommit').commitEditorSvgArtwork

before(async () => {
  dom = installJsdomGlobals()
  Object.assign(globalThis, { DOMParser: dom.window.DOMParser })
  parseSvgShapes = (await import('./svgGeometry')).parseSvgShapes
  commitEditorSvgArtwork = (await import('./editorSvgCommit')).commitEditorSvgArtwork
})

after(() => dom.window.close())

test('standalone SVG staging failure leaves the editor scene and history untouched', async () => {
  const markup = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 40">
    <circle cx="20" cy="20" r="12" fill="black"/>
    <circle cx="70" cy="20" r="10" fill="black"/>
  </svg>`
  const state = { plates: [], svgSources: {}, addedParts: {} } as unknown as EditorState
  const stages: string[] = []
  const store = {
    stageFile: async (file: File) => {
      stages.push(file.name)
      if (stages.length === 2) throw new Error('staging failed')
      return { importId: 'body' }
    }
  } as unknown as EditorImportStore
  let checkpoints = 0
  let additions = 0
  const busy: boolean[] = []
  const oldWarn = console.warn
  const warnings: unknown[][] = []
  console.warn = (...args: unknown[]) => { warnings.push(args) }
  try {
    await commitEditorSvgArtwork({
      artwork: parseSvgShapes(markup),
      settings: { widthMm: 40, thickness: 2, operation: 'normal_part', includeBackground: false, colorRegions: false },
      fileName: 'two-shapes.svg', markup, archiveEntries: [], reedit: null,
      stateRef: { current: state }, activePlateIndex: 1, selectedKey: null,
      groupByKey: new Map(), importStore: store,
      projectFilamentCount: () => 1,
      projectMaterials: () => [],
      recordHistory: () => { checkpoints += 1 },
      addInstance: () => { additions += 1; return true },
      keepEditing: () => {},
      publishBakedState: () => {},
      refreshAddedPartMeshes: () => {},
      watchArtworkHost: () => () => {},
      regenerateThumbnail: () => {},
      closeTool: () => {},
      setImporting: (value) => { busy.push(value) }
    })
  } finally {
    console.warn = oldWarn
  }

  assert.equal(stages.length, 2)
  assert.equal(checkpoints, 0)
  assert.equal(additions, 0)
  assert.deepEqual(state.svgSources, {})
  assert.deepEqual(state.addedParts, {})
  assert.deepEqual(busy, [true, false])
  assert.equal(warnings.length, 1)
})

/** Add a drawing with nothing selected, to a project that starts empty. */
async function addAlone(markup: string) {
  const state = seedEmptyEditorState()
  let stagedCount = 0
  const kept: unknown[] = []
  const options: EditorSvgCommitOptions = {
    artwork: parseSvgShapes(markup),
    // Left behind by artwork that was open before: an object of its own must still print.
    settings: { widthMm: 40, thickness: 2, operation: 'negative_part', includeBackground: false, colorRegions: false },
    fileName: 'badge.svg', markup, archiveEntries: [], reedit: null,
    stateRef: { current: state }, activePlateIndex: 1, selectedKey: null, groupByKey: new Map(),
    importStore: {
      stageFile: async (file: File) => ({ importId: `import-${stagedCount += 1}`, name: file.name, parts: [{}] }),
      stageStlBytes: (name: string) => ({ importId: `import-${stagedCount += 1}`, name }),
      meshUrl: (id: string) => id
    } as unknown as EditorImportStore,
    projectFilamentCount: () => 1, projectMaterials: () => [], recordHistory: () => {},
    addInstance: (instance) => { instance.filamentId = 1; state.plates[0]!.instances.push(instance); return true },
    keepEditing: (artwork) => { kept.push(artwork) },
    publishBakedState: () => {}, refreshAddedPartMeshes: () => {}, watchArtworkHost: () => () => {},
    regenerateThumbnail: () => {}, closeTool: () => assert.fail('the tool closed on artwork it can edit'), setImporting: () => {}
  }
  await commitEditorSvgArtwork(options)
  return { state, options, kept, instance: state.plates[0]!.instances[0]! }
}

for (const [shapes, circles] of [[1, '<circle cx="20" cy="20" r="12"/>'], [2, '<circle cx="20" cy="20" r="12"/><circle cx="70" cy="20" r="10"/>']] as const) {
  test(`artwork of ${shapes} shape(s) added on its own is saved with its record and drawing`, async () => {
    const markup = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 40">${circles}</svg>`
    const { state, options, kept, instance } = await addAlone(markup)
    const hostId = addedPartHostId(instance)!

    assert.equal(instance.name, 'badge')
    assert.deepEqual(kept, [{ entryPath: '3D/badge.svg', hostId }])
    assert.equal(standaloneArtwork(state, instance)?.record.entryPath, '3D/badge.svg')

    const edit = buildSceneEdit(state)
    assert.deepEqual(edit.svgSources, [{ entryPath: '3D/badge.svg', markup }])
    assert.equal(edit.addedParts?.length, shapes)
    for (const part of edit.addedParts!) {
      assert.equal(part.subtype, 'normal_part')
      assert.equal(part.svgPart?.widthMm, 40)
      assert.equal(part.matrix[11], 1, 'the drawing does not stand on the bed')
      // BambuStudio's record says "this part is the whole drawing", which only one part can be.
      assert.equal(part.bambuShape != null, shapes === 1)
    }

    options.settings = { ...options.settings, thickness: 6 }
    options.reedit = { entryPath: '3D/badge.svg', hostId, loadedMarkup: markup }
    await commitEditorSvgArtwork(options)
    const updated = buildSceneEdit(state).addedParts!
    assert.equal(updated.length, shapes)
    for (const part of updated) assert.deepEqual([part.subtype, part.matrix[11], part.svgPart?.thickness], ['normal_part', 3, 6])
  })
}

test('the re-extrude summary passes its parts as a list the locale joins', async () => {
  const { svgUpdateSummaryText } = await import('./editorSvgCommit')
  const { renderText } = await import('@printstream/shared')
  assert.equal(renderText('en-US', svgUpdateSummaryText({ replacedCount: 2, addedCount: 0, removedCount: 0 })), 'Updated 2 parts of the artwork.')
  assert.equal(renderText('en-US', svgUpdateSummaryText({ replacedCount: 1, addedCount: 1, removedCount: 0 })), 'Updated 1 part and added 1 of the artwork.')
  assert.equal(renderText('en-US', svgUpdateSummaryText({ replacedCount: 2, addedCount: 1, removedCount: 3 })), 'Updated 2 parts, added 1, and removed 3 of the artwork.')
})
