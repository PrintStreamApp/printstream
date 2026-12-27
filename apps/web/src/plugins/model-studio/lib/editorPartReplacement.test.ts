import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as THREE from 'three'
import {
  addedPartPaintKey, buildSceneEdit, partSlotKey, seedEmptyEditorState, supportPaintKey, type EditorAddedPart, type EditorInstance
} from './editorModel'
import { commitPartReplacement, planPartReplacement, soleReplaceablePart } from './editorPartReplacement'
import type { PartMember } from './selectionModel'

const OBJECT_ID = 7
const lid: PartMember = { kind: 'baked', partIndex: 1 }

function soupOf(geometry: THREE.BufferGeometry): Float32Array {
  return Float32Array.from(geometry.toNonIndexed().getAttribute('position').array)
}

/** A case of three saved parts (body, lid, cut-out) and a blocker added this session. */
function fixture() {
  const state = seedEmptyEditorState()
  const part = (partIndex: number, name: string, subtype: string, filamentId: number) => ({
    entryPath: 'x', componentObjectId: 20 + partIndex, partIndex, name, subtype, filamentId, color: null,
    transform: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]
  })
  const instance = {
    key: 'case', source: { kind: 'object' }, objectId: OBJECT_ID, instanceId: 0, name: 'Case', filamentId: 1,
    printable: true, color: null,
    position: new THREE.Vector3(), rotation: new THREE.Euler(), scale: new THREE.Vector3(1, 1, 1),
    parts: [part(0, 'Body', 'normal_part', 1), part(1, 'Lid', 'normal_part', 3), part(2, 'Hole', 'negative_part', 1)]
  } as unknown as EditorInstance
  state.plates[0]!.instances.push(instance)
  const blocker = {
    key: 'blocker', importId: 'blocker-mesh', subtype: 'support_blocker', name: 'Blocker', soup: soupOf(new THREE.BoxGeometry(2, 2, 2)),
    position: new THREE.Vector3(), rotation: new THREE.Euler(), scale: new THREE.Vector3(1, 1, 1)
  } as EditorAddedPart
  state.addedParts = { [OBJECT_ID]: [blocker] }

  const group = new THREE.Group()
  const rotor = new THREE.Group()
  group.userData.rotor = rotor
  group.add(rotor)
  const draw = (tag: object, geometry: THREE.BufferGeometry, extra: object = {}) => {
    const holder = new THREE.Group()
    const mesh = new THREE.Mesh(geometry)
    Object.assign(holder.userData, tag)
    Object.assign(mesh.userData, extra)
    holder.add(mesh)
    rotor.add(holder)
    return { holder, mesh }
  }
  const painted = (partIndex: number) => ({ supportPaintPart: { objectId: OBJECT_ID, componentObjectId: 20 + partIndex } })
  draw({ partRef: { partIndex: 0 } }, new THREE.BoxGeometry(20, 20, 10).translate(0, 0, 5), painted(0))
  // The lid's own mesh is off its origin, as one exported in place is.
  draw({ partRef: { partIndex: 1 } }, new THREE.BoxGeometry(20, 20, 2).translate(0, 0, 11), painted(1))
  draw({ partRef: { partIndex: 2 }, isHelperVolume: true }, new THREE.BoxGeometry(4, 4, 30), { isHelperVolume: true })
  draw({ addedPartKey: 'blocker', isHelperVolume: true }, new THREE.BoxGeometry(2, 2, 2), { addedPartKey: 'blocker', isHelperVolume: true })
  return { state, instance, group }
}

test('replacing one part keeps the other parts, the cut-out and the blocker, and the part keeps what it was set to', async () => {
  const { state, instance, group } = fixture()
  state.partProcessOverrides = { [partSlotKey(OBJECT_ID, 1)]: { wall_loops: '4' } }
  // Painted on the lid's top, which the new, smaller lid shares, and on a side, which it does not.
  state.supportPaint = { [supportPaintKey(OBJECT_ID, 21)]: { 0: '4', 8: '4', 9: '4' } }
  const mesh = soupOf(new THREE.BoxGeometry(12, 12, 2))

  const plan = await planPartReplacement(state, instance, group, lid, { soup: mesh })
  assert.ok(plan)
  const created = plan.entries.filter((entry) => 'create' in entry)
  const written = commitPartReplacement(state, instance, plan, created.map((_, index) => `new-${index}`))
  const after = written.state.plates[0]!.instances[0]!

  assert.deepEqual(after.parts.map((part) => part.name), ['Body', 'Hole'])
  const added = written.state.addedParts![OBJECT_ID]!
  assert.deepEqual(added.map((part) => part.name).sort(), ['Blocker', 'Lid'])
  const newLid = added.find((part) => part.key === written.partKey)!
  assert.deepEqual([newLid.name, newLid.subtype, newLid.filamentId, newLid.settings], ['Lid', 'normal_part', 3, { wall_loops: '4' }])
  // Middle on middle: the old lid was drawn around z 11.
  assert.deepEqual(newLid.position.toArray(), [0, 0, 11])
  assert.equal(newLid.soup!.length, mesh.length)
  const paint = written.state.supportPaint![addedPartPaintKey(newLid.importId!)]!
  assert.deepEqual(Object.keys(paint).sort(), ['8', '9'], 'paint landed on a face the old lid did not have')

  // It saves as it stands, without a save in between: the old lid out, the new one in, the rest untouched.
  const edit = buildSceneEdit(written.state)
  assert.deepEqual(edit.addedParts?.map((part) => [part.name, part.subtype]).sort(), [['Blocker', 'support_blocker'], ['Lid', 'normal_part']])
  assert.deepEqual(edit.removedParts, [{ objectId: OBJECT_ID, partIndex: 1 }])
})

test('a taller replacement grows upwards, so the other parts stay on the bed', async () => {
  const { state, instance, group } = fixture()
  const body: PartMember = { kind: 'baked', partIndex: 0 }
  // The body stands on the bed, 10 tall. Centred on the old one, a body 30 tall would reach 10 below.
  const plan = await planPartReplacement(state, instance, group, body, { soup: soupOf(new THREE.BoxGeometry(20, 20, 30)) })
  const replacement = plan!.entries.flatMap((entry) => 'create' in entry ? [entry.create] : [])[plan!.replacementIndex]!
  assert.deepEqual(replacement.part.position.toArray(), [0, 0, 15])
  assert.equal(new THREE.Box3().setFromArray(plan!.printedSoup).min.z, 0)
})

test('a revised file is lined up with the old one by the coordinates of both, along the turned part', async () => {
  const { state, instance, group } = fixture()
  // The lid's mesh is off its origin by 11, so its file drew the middle of the lid at 111, 50, 6.
  instance.parts[1]!.meshSource = { file: 'lid.stl', offset: { x: 111, y: 50, z: -5 } }
  const holder = group.userData.rotor.children[1] as THREE.Group
  holder.rotation.z = Math.PI / 2
  holder.scale.x = 2
  // The same lid with a tab of 4 on its +x side: its middle moved 2 along x and nothing else.
  const revised = { file: 'lid v2.stl', offset: { x: 113, y: 50, z: 6 } }

  const plan = await planPartReplacement(state, instance, group, lid, { soup: soupOf(new THREE.BoxGeometry(24, 20, 2)), source: revised })
  const { part } = plan!.entries.flatMap((entry) => 'create' in entry ? [entry.create] : [])[plan!.replacementIndex]!
  // Twice as far, for the scale, and along y, for the quarter turn.
  assert.deepEqual(part.position.toArray().map((value) => Number(value.toFixed(6)) || 0), [0, 4, 11])
  assert.deepEqual(part.meshSource, revised)
})

test('a part that was text or artwork is neither once its mesh is replaced', async () => {
  const { state, instance, group } = fixture()
  Object.assign(instance.parts[1]!, { textInfo: { text: 'Lid' } })
  const plan = await planPartReplacement(state, instance, group, lid, { soup: soupOf(new THREE.BoxGeometry(1, 1, 1)) })
  const replacement = plan!.entries.flatMap((entry) => 'create' in entry ? [entry.create] : [])[plan!.replacementIndex]!
  assert.equal(replacement.part.textInfo, undefined)
})

test('an object-level Replace means its one printed part, and the whole object when it has several', () => {
  const { state, instance, group } = fixture()
  assert.equal(soleReplaceablePart(state, instance, group), null)

  instance.parts = instance.parts.filter((part) => part.partIndex !== 1)
  group.userData.rotor.remove(group.userData.rotor.children[1])
  assert.deepEqual(soleReplaceablePart(state, instance, group), { kind: 'baked', partIndex: 0 })
})
