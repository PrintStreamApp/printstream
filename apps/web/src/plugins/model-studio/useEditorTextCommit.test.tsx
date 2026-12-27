import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { after, afterEach, test } from 'node:test'
import opentype from 'opentype.js'
import { installJsdomGlobals } from '../../test-utils/jsdom'
import { seedEmptyEditorState } from './lib/editorModel'
import { loadUserFont } from './lib/textFonts'
import type { TextToolValue } from './lib/textToolValue'

const dom = installJsdomGlobals()
const { act, cleanup, renderHook } = await import('@testing-library/react')
const { useEditorTextCommit } = await import('./useEditorTextCommit')

type CommitOptions = Parameters<typeof useEditorTextCommit>[0]

afterEach(cleanup)
after(() => dom.window.close())

const opened: TextToolValue = {
  text: 'Sign', family: 'DejaVu Sans', bold: false, italic: false, fontSize: 10, thickness: 2, textGap: 0,
  rotateAngle: 0, embeddedDepth: 0, surfaceMode: 'horizontal', operation: 'normal_part'
}

/** Longer than the hook waits after a change before it builds. */
const settleTime = () => act(async () => { await new Promise((resolve) => { setTimeout(resolve, 260) }) })

/** A font file naming a family of its own, as one picked from disk would. */
async function fontFile(family: string): Promise<File> {
  const bytes = await readFile(new URL('../../../public/fonts/text-tool/dejavu-sans.ttf', import.meta.url))
  const source = opentype.parse(new Uint8Array(bytes).buffer)
  // The app only reads fonts, so its own typings leave out what writes one.
  const { Font } = opentype as unknown as { Font: new (options: object) => { toArrayBuffer(): ArrayBuffer } }
  const font = new Font({
    familyName: family, styleName: 'Regular', unitsPerEm: source.unitsPerEm,
    ascender: source.ascender, descender: source.descender, glyphs: [source.charToGlyph('\u4e2d'), source.charToGlyph('S')]
  })
  return new File([font.toArrayBuffer()], `${family}.ttf`)
}

/**
 * The Text tool on a standalone text, counting the builds that reach the font. With `fontArrives`
 * the text is still to be made, and every build waits for that promise.
 */
function openTool(value: TextToolValue, fontArrives?: Promise<void>) {
  const builds: string[] = []
  // A new function each time stands for the editor's own, which changes when a font is loaded.
  const resolver = (current: TextToolValue) => async () => {
    builds.push(current.text)
    await fontArrives
    return null
  }
  const options = {
    mode: 'text', value, isUnfinished: false, stateRef: { current: seedEmptyEditorState() },
    activePlateIndex: 1, hostKeyRef: { current: null }, selectedKeyRef: { current: null },
    editingObjectKeyRef: { current: fontArrives ? null : 'text' }, groupByKeyRef: { current: new Map() }, editingPartKey: null,
    pointedRef: { current: null }, promotingRef: { current: null }, loadedValueRef: { current: fontArrives ? null : value },
    resolveFace: resolver(value), restoreTokenRef: { current: 0 }, footprintCenterForRef: { current: null },
    settleValue: () => {}
  } as unknown as CommitOptions
  const view = renderHook(() => useEditorTextCommit(options))
  const show = (next: TextToolValue) => {
    Object.assign(options, { value: next, resolveFace: resolver(next) })
    view.rerender()
  }
  return { builds, show }
}

test('a change to text whose font is missing is built once that font is loaded', async () => {
  const value = { ...opened, family: 'Waiting Sans' }
  const { builds, show } = openTool(value)
  await settleTime()

  const edited = { ...value, text: 'Sign!' }
  show(edited)
  await settleTime()
  assert.deepEqual(builds, [])

  await loadUserFont(await fontFile('Waiting Sans'))
  show(edited)
  await settleTime()
  assert.deepEqual(builds, ['Sign!'])
})

test('loading the font of an unchanged text does not build it again', async () => {
  const value = { ...opened, family: 'Untouched Sans' }
  const { builds, show } = openTool(value)
  await settleTime()

  await loadUserFont(await fontFile('Untouched Sans'))
  show(value)
  await settleTime()
  assert.deepEqual(builds, [])
})

test('typing while the new text is still being made waits for it instead of making a second one', async () => {
  let deliverFont = () => {}
  const { builds, show } = openTool(opened, new Promise((resolve) => { deliverFont = resolve }))
  await settleTime()
  show({ ...opened, text: 'Hi' })
  await settleTime()
  assert.deepEqual(builds, ['Sign'])

  deliverFont()
  // Once for the first text to land, once for the edit that waited for it.
  await settleTime()
  await settleTime()
  assert.deepEqual(builds, ['Sign', 'Hi'])
})
