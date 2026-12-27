import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import opentype from 'opentype.js'
import { defaultTextInfo } from '@printstream/shared/three-mf'
import { BUNDLED_FONTS, loadUserFont, loadedUserFaces, textFaceFor } from './textFonts'
import {
  freshTextToolValue, textGeometryOptions, textLineCount, textToolValueFromInfo, textToolValuesEqual,
  type TextToolValue
} from './textToolValue'

test('a saved text keeps the name of a font that is not here, and a new text does not start in it', () => {
  const saved = {
    ...defaultTextInfo('Saved', 'Unavailable Font'),
    surfaceType: 'surfaceChar' as const
  }

  const loaded = textToolValueFromInfo(saved, 'negative_part')
  assert.equal(loaded.text, 'Saved')
  assert.equal(loaded.family, 'Unavailable Font', 'the font was swapped without a word')
  assert.equal(textFaceFor(loaded.family, loaded.bold, loaded.italic, loadedUserFaces()), null)
  assert.equal(freshTextToolValue(loaded).family, BUNDLED_FONTS[0]!.family)
  assert.equal(loaded.surfaceMode, 'surface')
  assert.equal(loaded.operation, 'negative_part')
})

const base: TextToolValue = {
  text: 'Two\nlines', family: BUNDLED_FONTS[0]!.family, bold: false, italic: false,
  fontSize: 12, thickness: 1, textGap: 0, rotateAngle: 0, embeddedDepth: 0,
  surfaceMode: 'surface', operation: 'normal_part'
}

test('a font loaded from a file is found again for as long as the page is open', async () => {
  const bytes = await readFile(path.resolve(import.meta.dirname, '../../../../public/fonts/text-tool/dejavu-serif.ttf'))
  const source = opentype.parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
  // The app only reads fonts, so its own typings leave out what writes one.
  const { Font } = opentype as unknown as { Font: new (options: object) => { toArrayBuffer(): ArrayBuffer } }
  const renamed = new Font({
    familyName: 'My Own Face', styleName: 'Regular', unitsPerEm: source.unitsPerEm,
    ascender: source.ascender, descender: source.descender, glyphs: [source.charToGlyph('\u4e2d'), source.charToGlyph('A')]
  })
  const face = await loadUserFont(new File([renamed.toArrayBuffer()], 'mine.ttf'))
  assert.equal(face.family, 'My Own Face')

  // Another text was open in between, so nothing but this module remembers the file.
  const reopened = textToolValueFromInfo(defaultTextInfo('A', 'My Own Face'), 'normal_part')
  assert.equal(textFaceFor(reopened.family, true, false, loadedUserFaces())?.id, face.id)
  assert.equal(freshTextToolValue(reopened).family, 'My Own Face')
})

test('the letters are as deep as the thickness and the sink depth together', () => {
  assert.equal(textGeometryOptions({ ...base, thickness: 2, embeddedDepth: 0.5 }).thickness, 2.5)
  // Saved before the thickness left the sink depth out: 3 mm in all, 1 of them sunk.
  const { thicknessAboveSurface: _rule, ...earlier } = { ...defaultTextInfo('A', base.family), thickness: 3, embeddedDepth: 1 }
  const opened = textToolValueFromInfo(earlier, 'normal_part')
  assert.equal(opened.thickness, 2)
  assert.equal(textGeometryOptions(opened).thickness, 3, 'the saved letters changed depth')
  // BambuStudio's own record already says what stands above the surface.
  assert.equal(textToolValueFromInfo({ ...earlier, fontIndex: -1 }, 'normal_part').thickness, 3)
})

test('an absent setting equals its default, and a set one is an edit', () => {
  assert.ok(textToolValuesEqual(base, { ...base, lineGap: 0, charRotation: 0, horizontalAlign: 'center', verticalAlign: 'middle' }))
  assert.equal(textToolValuesEqual(base, { ...base, lineGap: 1 }), false)
  assert.equal(textToolValuesEqual(base, { ...base, charRotation: 5 }), false)
  assert.equal(textToolValuesEqual(base, { ...base, horizontalAlign: 'left' }), false)
  assert.equal(textToolValuesEqual(base, { ...base, verticalAlign: 'top' }), false)
})

test('every layout setting reaches the geometry', () => {
  const options = textGeometryOptions({
    ...base, lineGap: 1.5, charRotation: 20, horizontalAlign: 'right', verticalAlign: 'bottom'
  })
  assert.equal(options.lineGap, 1.5)
  assert.equal(options.charRotation, 20)
  assert.equal(options.horizontalAlign, 'right')
  assert.equal(options.verticalAlign, 'bottom')
})

test('fresh text keeps the remembered settings but not an alignment the panel cannot undo', () => {
  const fresh = freshTextToolValue({ ...base, horizontalAlign: 'left', verticalAlign: 'top', lineGap: 2 })
  assert.equal(fresh.text, 'Text')
  assert.equal(fresh.horizontalAlign, 'left')
  assert.equal(fresh.lineGap, 2)
  assert.equal(Object.hasOwn(fresh, 'verticalAlign'), false)
})

test('lines are counted as BambuStudio counts them', () => {
  assert.equal(textLineCount('one'), 1)
  assert.equal(textLineCount('one\ntwo'), 2)
  assert.equal(textLineCount('one\n'), 2)
})
