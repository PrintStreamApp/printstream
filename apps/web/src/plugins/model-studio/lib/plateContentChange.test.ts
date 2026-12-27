import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as THREE from 'three'
import { cloneEditorState, INHERITED_PLATE_SETTINGS, supportPaintKey, type EditorInstance, type EditorPlate, type EditorState } from './editorModel'
import { platesWithChangedContent } from './plateContentChange'

function instance(key: string, objectId: number): EditorInstance {
  return {
    key, source: { kind: 'object' }, objectId, instanceId: 0, name: key,
    position: new THREE.Vector3(10, 10, 0), rotation: new THREE.Euler(), scale: new THREE.Vector3(1, 1, 1),
    filamentId: 1, printable: true, parts: [], color: null
  } as EditorInstance
}

function plate(index: number, instances: EditorInstance[]): EditorPlate {
  return {
    index, plateId: index * 10, sourcePlateIndex: index, name: null, ...INHERITED_PLATE_SETTINGS,
    bed: { minX: 0, maxX: 256, minY: 0, maxY: 256, maxZ: 250, excludeAreas: [] }, instances, primeTower: null
  } as EditorPlate
}

/** Three plates; plates 1 and 2 hold linked copies of object 7. */
const project = (): EditorState => ({ plates: [plate(1, [instance('a', 7)]), plate(2, [instance('b', 7)]), plate(3, [instance('c', 8)])] }) as EditorState

test('a restored copy of the same project changed no plate, although every record in it is new', () => {
  const before = project()
  assert.deepEqual(platesWithChangedContent(before, cloneEditorState(before)), [])
})

test('a moved model, a new plate and paint on a shared object each name the plates that look different', () => {
  const before = project()

  const moved = cloneEditorState(before)
  moved.plates[2]!.instances[0]!.position.x += 5
  assert.deepEqual(platesWithChangedContent(before, moved), [30])

  const painted = cloneEditorState(before)
  painted.colorPaint = { [supportPaintKey(7, 1)]: { 0: '8' } }
  assert.deepEqual(platesWithChangedContent(before, painted), [10, 20], 'both plates with a copy of the object')

  const boss = (soup: Float32Array) => ({
    key: 'boss', importId: 'boss', subtype: 'normal_part' as const, name: 'Boss', soup,
    position: new THREE.Vector3(), rotation: new THREE.Euler(), scale: new THREE.Vector3(1, 1, 1)
  })
  const built = cloneEditorState(before)
  built.addedParts = { 8: [boss(new Float32Array(9))] }
  assert.deepEqual(platesWithChangedContent(before, built), [30])
  assert.deepEqual(platesWithChangedContent(built, cloneEditorState(built)), [])
  const reshaped = cloneEditorState(built)
  reshaped.addedParts = { 8: [boss(new Float32Array(18))] }
  assert.deepEqual(platesWithChangedContent(built, reshaped), [30], 'the same volume with another mesh')

  const opened = cloneEditorState(before)
  opened.plates.push(plate(4, []))
  assert.deepEqual(platesWithChangedContent(before, opened), [40])
  assert.deepEqual(platesWithChangedContent(null, before), [10, 20, 30])
})

test('what a tile does not draw does not count: the name, the settings and the plate\'s position', () => {
  const before = project()
  const after = cloneEditorState(before)
  Object.assign(after.plates[0]!, { index: 2, name: 'Front', locked: true, printSequence: 'by object' })
  assert.deepEqual(platesWithChangedContent(before, after), [])
})
