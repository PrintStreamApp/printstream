/**
 * Committing an SVG as coloured regions: which part becomes the object, which material each part
 * takes, and that these parts are plain parts the SVG tool will not try to reopen.
 */
import assert from 'node:assert/strict'
import test, { after, before } from 'node:test'
import type { JSDOM } from 'jsdom'
import { installJsdomGlobals } from '../../../test-utils/jsdom'
import type { EditorImportStore } from './editorImportStore'
import type { EditorInstance, EditorState } from './editorModel'
import type { EditorSvgCommitOptions } from './editorSvgCommit'
import type { SourceColorMaterial } from './sourceColorImport'

let dom: JSDOM
let parseSvgShapes: typeof import('./svgGeometry').parseSvgShapes
let commitEditorSvgArtwork: typeof import('./editorSvgCommit').commitEditorSvgArtwork
let addedPartHostId: typeof import('./editorModel').addedPartHostId

before(async () => {
  dom = installJsdomGlobals()
  Object.assign(globalThis, { DOMParser: dom.window.DOMParser, XMLSerializer: dom.window.XMLSerializer })
  parseSvgShapes = (await import('./svgGeometry')).parseSvgShapes
  commitEditorSvgArtwork = (await import('./editorSvgCommit')).commitEditorSvgArtwork
  addedPartHostId = (await import('./editorModel')).addedPartHostId
})

after(() => dom.window.close())

/** A big white square, a red square over part of it, and a second red square beside it. */
const MARKUP = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 60">
  <rect x="0" y="0" width="60" height="60" fill="#ffffff"/>
  <rect x="40" y="10" width="20" height="20" fill="#ff0000"/>
  <rect x="80" y="10" width="20" height="20" fill="#ee0000"/>
</svg>`

const MATERIALS = [
  { id: 1, color: '#000000', label: 'Black' },
  { id: 2, color: '#f5f5f5', label: 'White' },
  { id: 3, color: '#e01010', label: 'Red' }
] as unknown as SourceColorMaterial[]

function commitOptions(overrides: Partial<EditorSvgCommitOptions>): { options: EditorSvgCommitOptions; added: EditorInstance[] } {
  const state = { plates: [], svgSources: {}, addedParts: {} } as unknown as EditorState
  const added: EditorInstance[] = []
  const store = {
    stageFile: async (file: File) => ({
      importId: file.name,
      name: file.name,
      parts: [{ name: file.name }],
      bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } }
    }),
    meshUrl: (importId: string) => `mesh:${importId}`
  } as unknown as EditorImportStore
  const options: EditorSvgCommitOptions = {
    artwork: parseSvgShapes(MARKUP),
    settings: { widthMm: 100, thickness: 2, operation: 'normal_part', includeBackground: false, colorRegions: true },
    fileName: 'logo.svg', markup: MARKUP, archiveEntries: [], reedit: null,
    stateRef: { current: state }, activePlateIndex: 1, selectedKey: null,
    groupByKey: new Map(), importStore: store,
    projectFilamentCount: () => MATERIALS.length,
    projectMaterials: () => MATERIALS,
    recordHistory: () => {},
    addInstance: (instance) => { added.push(instance); return true },
    keepEditing: () => {},
    publishBakedState: () => {},
    refreshAddedPartMeshes: () => {},
    watchArtworkHost: () => () => {},
    regenerateThumbnail: () => {},
    closeTool: () => {},
    setImporting: () => {},
    ...overrides
  }
  return { options, added }
}

test('coloured regions become one object whose parts each take the closest material', async () => {
  const { options, added } = commitOptions({})
  await commitEditorSvgArtwork(options)

  // White covers the most, so it is the object's body; both reds share a material and are one part.
  assert.equal(added.length, 1)
  assert.equal(added[0]!.filamentId, 2)
  const parts = options.stateRef.current!.addedParts![addedPartHostId(added[0]!)!]!
  assert.equal(parts.length, 1)
  assert.equal(parts[0]!.filamentId, 3)
  assert.equal(parts[0]!.subtype, 'normal_part')
  // Plain parts: no artwork record, no stored markup, so the SVG tool never reopens them.
  assert.equal(parts[0]!.svgPart, undefined)
  assert.equal(parts[0]!.bambuShape, undefined)
  assert.equal(added[0]!.svgPart, undefined)
  assert.deepEqual(options.stateRef.current!.svgSources, {})
})

test('coloured regions are refused before anything is staged when the project has no material', async () => {
  let staged = 0
  const { options, added } = commitOptions({ projectMaterials: () => [] })
  options.importStore = { stageFile: async () => { staged += 1; throw new Error('must not stage') } } as unknown as EditorImportStore
  await commitEditorSvgArtwork(options)
  assert.equal(staged, 0)
  assert.equal(added.length, 0)
})
