import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import opentype from 'opentype.js'
import * as THREE from 'three'
import { parseTextInfo, serializeTextInfo } from '@printstream/shared/three-mf'
import {
  createAddedTextPart, standaloneTextSoup, textInfoForTool, textPartName, updateAddedTextPart
} from './textAuthoring'
import { textToolValueFromInfo, type TextToolValue } from './textToolValue'

const face = { id: 'dejavu-sans', family: 'DejaVu Sans', bold: false, italic: false }
const value: TextToolValue = {
  text: 'A', family: 'Unavailable face', bold: false, italic: false,
  fontSize: 10, thickness: 2, textGap: 0, rotateAngle: 0,
  embeddedDepth: 0.5, surfaceMode: 'surface', operation: 'normal_part'
}

test('hosted text records the resolved face and pointed surface', () => {
  const record = textInfoForTool(value, face, {
    standalone: false,
    hit: { point: { x: 4, y: 5, z: 6 }, normal: { x: 0, y: 1, z: 0 } }
  })
  assert.equal(record.fontName, face.family)
  assert.equal(record.fontIndex, 0)
  assert.equal(record.surfaceType, 'surface')
  assert.deepEqual(record.hitPosition, [4, 5, 6])
  assert.deepEqual(record.hitNormal, [0, 1, 0])
})

test('standalone text uses a horizontal record and sits on the bed', async () => {
  const record = textInfoForTool(value, face, { standalone: true })
  assert.equal(record.surfaceType, 'horizontal')
  assert.equal(record.embeddedDepth, 0, 'a text with no surface recorded a depth below one')
  assert.deepEqual(record.hitPosition, [0, 0, 0])
  assert.deepEqual(record.hitNormal, [0, 0, 1])

  const fontPath = path.resolve(import.meta.dirname, '../../../../public/fonts/text-tool/dejavu-sans.ttf')
  const bytes = await readFile(fontPath)
  const font = opentype.parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
  const soup = standaloneTextSoup(font, value)
  assert.ok(soup.length > 0)
  let minZ = Infinity
  let maxZ = -Infinity
  for (let i = 2; i < soup.length; i += 3) {
    minZ = Math.min(minZ, soup[i]!)
    maxZ = Math.max(maxZ, soup[i]!)
  }
  assert.ok(Math.abs(minZ) < 1e-6)
  assert.ok(Math.abs(maxZ - value.thickness) < 1e-6)
})

test('live text keeps saved placement until a pointed drag supplies a new one', () => {
  const record = textInfoForTool(value, face, { standalone: false })
  const placement = {
    position: new THREE.Vector3(1, 2, 3),
    rotation: new THREE.Euler(0, 0, 0),
    scale: new THREE.Vector3(1, 1, 1),
    soup: new Float32Array([1, 2, 3])
  }
  const kept = {
    position: new THREE.Vector3(10, 20, 30),
    rotation: new THREE.Euler(0.2, 0.3, 0.4),
    scale: new THREE.Vector3(2, 3, 4)
  }
  const part = createAddedTextPart({
    key: 'text-part', importId: 'first', placement, keptPlacement: kept,
    value, textInfo: record, filamentId: 7
  })
  assert.deepEqual(part.position.toArray(), [10, 20, 30])
  assert.deepEqual([part.rotation.x, part.rotation.y, part.rotation.z], [0.2, 0.3, 0.4])
  assert.deepEqual(part.scale.toArray(), [2, 3, 4])
  assert.equal(part.filamentId, 7)

  updateAddedTextPart({
    part, importId: 'second', placement, value: { ...value, text: 'Edited' },
    textInfo: record, keptPlacement: part
  })
  assert.equal(part.importId, 'second')
  assert.equal(part.name, 'Edited')
  assert.deepEqual(part.position.toArray(), [10, 20, 30])

  updateAddedTextPart({ part, importId: 'third', placement, value, textInfo: record, keptPlacement: null })
  assert.deepEqual(part.position.toArray(), [1, 2, 3])
  assert.deepEqual(part.scale.toArray(), [1, 1, 1])

  const cut = createAddedTextPart({
    key: 'cut', importId: 'cut-mesh', placement, keptPlacement: null,
    value: { ...value, operation: 'negative_part' }, textInfo: record, filamentId: 7
  })
  assert.equal(Object.hasOwn(cut, 'filamentId'), false)
})

test('a BambuStudio multi-line record survives being opened, edited and saved', () => {
  // As Studio 2.9 writes it: line breaks as character references, the line gap in font units.
  const studio = '<text_info text="First line&#xA;Second" font_name="DejaVu Sans" font_version="2.3" '
    + 'style_name="" boldness="0" skew="0" font_index="0" font_size="12" thickness="1.5" embeded_depth="0" '
    + 'rotate_angle="15" text_gap="0.5" line_gap="341" char_rotation="-30" horizontal="left" vertical="top" '
    + 'bold="0" italic="0" surface_type="1" hit_mesh="0" hit_position="1 2 3" hit_normal="0 0 1"/>'
  const record = parseTextInfo(studio)
  assert.ok(record)
  assert.equal(record.text, 'First line\nSecond')

  // Opened: the panel shows the gap in mm, converted from the stored font units.
  const opened = textToolValueFromInfo(record, 'normal_part')
  assert.ok(Math.abs(opened.lineGap! - (341 * 12) / 2048) < 1e-12)
  assert.equal(opened.charRotation, -30)
  assert.equal(opened.horizontalAlign, 'left')
  assert.equal(opened.verticalAlign, 'top', 'the alignment with no control was dropped on open')

  // Edited: a field the new settings have nothing to do with.
  const edited = { ...opened, text: 'First line\nSecond!', thickness: 2 }
  const saved = textInfoForTool(edited, face, { standalone: false })
  assert.equal(saved.lineGap, 341, 'the stored line gap drifted through mm and back')
  assert.equal(saved.charRotation, -30)
  assert.equal(saved.horizontalAlign, 'left')
  assert.equal(saved.verticalAlign, 'top', 'the alignment with no control was dropped on save')

  const xml = serializeTextInfo(saved)
  assert.match(xml, /text="First line&#xA;Second!"/)
  assert.match(xml, / line_gap="341" /)
  assert.match(xml, / char_rotation="-30" /)
  assert.match(xml, / horizontal="left" vertical="top" /)
  assert.deepEqual(parseTextInfo(xml), { ...saved })
})

test('the line gap follows the size it is saved at, and plain text writes none of the new fields', () => {
  // 2 mm stays 2 mm when the size changes, so the stored font units must change instead.
  const gapped = { ...value, text: 'A\nB', lineGap: 2 }
  assert.equal(textInfoForTool(gapped, face, { standalone: false }).lineGap, 410)
  assert.equal(textInfoForTool({ ...gapped, fontSize: 20 }, face, { standalone: false }).lineGap, 205)

  const plain = textInfoForTool({ ...value, lineGap: 0, charRotation: 0, horizontalAlign: 'center' }, face, {
    standalone: false
  })
  for (const field of ['lineGap', 'charRotation', 'horizontalAlign', 'verticalAlign']) {
    assert.equal(Object.hasOwn(plain, field), false, `${field} was written for plain text`)
  }
})

test('a part is named after its text on one line', () => {
  assert.equal(textPartName('First line\nSecond'), 'First line Second')
  assert.equal(textPartName('A\r\n\tB'), 'A B')
  assert.equal(textPartName('x'.repeat(60)).length, 40)
  assert.equal(textPartName('\n'), '')
})
