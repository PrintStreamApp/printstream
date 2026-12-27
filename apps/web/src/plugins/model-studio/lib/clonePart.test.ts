import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as THREE from 'three'
import { addPartCopies, partCopyStep, readPartCopies, withoutCollapsedTriangles } from './clonePart'
import { addedPartPaintKey, partSlotKey, seedEmptyEditorState, supportPaintKey, type EditorInstance } from './editorModel'
import type { PartMember } from './selectionModel'

const OBJECT_ID = 7
const lid: PartMember = { kind: 'baked', partIndex: 1 }

/** One object on screen with a lid part, turned and moved inside it. */
function fixture() {
  const state = seedEmptyEditorState()
  const instance = {
    key: 'a', source: { kind: 'object' }, objectId: OBJECT_ID, instanceId: 0, name: 'Box', filamentId: 1, printable: true, color: null,
    position: new THREE.Vector3(), rotation: new THREE.Euler(), scale: new THREE.Vector3(1, 1, 1),
    parts: [{ entryPath: 'x', componentObjectId: 21, partIndex: 1, transform: [], filamentId: 3, name: 'Lid', color: null, subtype: 'normal_part' }]
  } as unknown as EditorInstance
  state.plates[0]!.instances.push(instance)

  const group = new THREE.Group()
  const rotor = new THREE.Group()
  group.userData.rotor = rotor
  group.add(rotor)
  const partGroup = new THREE.Group()
  partGroup.userData.partRef = { componentObjectId: 21, partIndex: 1 }
  partGroup.position.set(5, 0, 2)
  partGroup.rotation.set(0, 0, Math.PI / 2)
  rotor.add(partGroup)
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(4, 2, 1))
  mesh.geometry.userData.supportPaint = { 0: '4', 5: '8' }
  mesh.userData.supportPaintPart = { objectId: OBJECT_ID, componentObjectId: 21 }
  partGroup.add(mesh)
  return { state, instance, group, partGroup, mesh }
}

test('a copy keeps the material, settings, placement and painting of its part', () => {
  const { state, instance, group } = fixture()
  state.partProcessOverrides = { [partSlotKey(OBJECT_ID, 1)]: { wall_loops: '4' } }
  state.colorPaint = { [supportPaintKey(OBJECT_ID, 21)]: { 2: '8' } }
  const [source] = readPartCopies(state, instance, group, [lid])
  const [copy] = addPartCopies(state, OBJECT_ID, [{ source: source!, importId: 'copy-1', offset: new THREE.Vector3(2, -1, 0) }])

  assert.deepEqual([copy!.name, copy!.filamentId, copy!.settings], ['Lid', 3, { wall_loops: '4' }])
  assert.deepEqual(copy!.position.toArray().map(Math.round), [7, -1, 2])
  assert.ok(Math.abs(copy!.rotation.z - Math.PI / 2) < 1e-6)
  assert.equal(copy!.soup.length, 12 * 9)
  assert.deepEqual(state.addedParts?.[OBJECT_ID]?.map((part) => part.key), [copy!.key])
  // The file's own painting and this session's both come along, each on the copy's own mesh.
  assert.deepEqual(state.supportPaint?.[addedPartPaintKey('copy-1')], { 0: '4', 5: '8' })
  assert.deepEqual(state.colorPaint?.[addedPartPaintKey('copy-1')], { 2: '8' })
})

test('copies do not share settings with each other', () => {
  const { state, instance, group } = fixture()
  state.partProcessOverrides = { [partSlotKey(OBJECT_ID, 1)]: { wall_loops: '4' } }
  const source = readPartCopies(state, instance, group, [lid])[0]!
  const [first, second] = addPartCopies(state, OBJECT_ID, ['a', 'b'].map((importId) => ({ source, importId, offset: new THREE.Vector3() })))
  first!.settings!.wall_loops = '9'
  assert.equal(second!.settings!.wall_loops, '4')
})

test('a slanted part keeps its exact shape, which a placement alone cannot describe', () => {
  const { state, instance, group, partGroup, mesh } = fixture()
  partGroup.matrixAutoUpdate = false
  partGroup.matrix.makeShear(0.5, 0, 0, 0, 0, 0)
  const { part } = readPartCopies(state, instance, group, [lid])[0]!
  const corner = new THREE.Vector3().fromBufferAttribute(mesh.geometry.toNonIndexed().getAttribute('position'), 0).applyMatrix4(partGroup.matrix)
  assert.deepEqual(part.position.toArray(), [0, 0, 0])
  assert.ok(new THREE.Vector3(...part.soup.slice(0, 3) as unknown as [number, number, number]).distanceTo(corner) < 1e-5)
})

test('a copy stands beside its part as seen on the plate, whatever way the object is turned', () => {
  const { group } = fixture()
  const rotor = group.userData.rotor as THREE.Group
  rotor.rotation.z = Math.PI / 2
  group.updateMatrixWorld(true)
  const world = partCopyStep(group, [lid]).applyMatrix3(new THREE.Matrix3().setFromMatrix4(rotor.matrixWorld))
  assert.deepEqual(world.toArray().map((value) => Math.round(value * 10) / 10), [4, -2, 0])
})

test('a triangle with no area is left out, and the paint after it keeps to its own triangle', () => {
  const triangle = (x: number) => [x, 0, 0, x + 1, 0, 0, x, 1, 0]
  const collapsed = [9, 9, 9, 9, 9, 9, 8, 8, 8]
  const soup = Float32Array.from([...triangle(0), ...collapsed, ...triangle(20)])
  const clean = withoutCollapsedTriangles(soup, { supportPaint: { 0: '4', 1: '8', 2: '4C' } })
  assert.deepEqual([...clean.soup], [...triangle(0), ...triangle(20)])
  assert.deepEqual(clean.paint, { supportPaint: { 0: '4', 1: '4C' } })

  const untouched = Float32Array.from(triangle(0))
  assert.equal(withoutCollapsedTriangles(untouched, {}).soup, untouched)
})
