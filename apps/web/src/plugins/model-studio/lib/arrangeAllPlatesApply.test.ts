import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as THREE from 'three'
import type { PlateArrangement } from './arrangeAllPlates'
import { applyPlateArrangement } from './arrangeAllPlatesApply'
import { INHERITED_PLATE_SETTINGS, type EditorInstance, type EditorPlate } from './editorModel'

function instance(key: string, x: number, y: number, extra: Partial<EditorInstance> = {}): EditorInstance {
  return {
    key, source: { kind: 'object' }, objectId: 7, instanceId: 0, name: key,
    position: new THREE.Vector3(x, y, 3), rotation: new THREE.Euler(), scale: new THREE.Vector3(1, 1, 1),
    filamentId: 2, printable: true, parts: [], color: null, ...extra
  } as EditorInstance
}

function plate(index: number, instances: EditorInstance[], extra: Partial<EditorPlate> = {}): EditorPlate {
  return {
    index, plateId: index * 10, sourcePlateIndex: index, name: `Plate ${index}`,
    ...INHERITED_PLATE_SETTINGS,
    bed: { minX: 0, maxX: 256, minY: 0, maxY: 256, maxZ: 250, excludeAreas: [] },
    instances, primeTower: { x: 200, y: 200, width: 20, sizing: {} as never },
    ...extra
  } as EditorPlate
}

function arrangement(partial: Partial<PlateArrangement>): PlateArrangement {
  return { placements: new Map(), towers: new Map(), opened: [], emptied: [], unplaced: [], ...partial }
}

test('a model changes plate as the same record, and its exact matrix travels with it', () => {
  const sheared = instance('sheared', 10, 20, { exactMatrix: [1, 0, 0, 0.3, 1, 0, 0, 0, 1, 10, 20, 3] })
  const staying = instance('staying', 50, 50)
  const plates = [plate(1, [staying], { plateTypeOverride: 'textured', locked: false }), plate(2, [sheared], { name: 'Spares' })]

  const next = applyPlateArrangement(plates, arrangement({
    placements: new Map([['sheared', { plate: 10, move: { dx: 100, dy: -4 } }]]),
    emptied: [20]
  }))

  assert.equal(next.length, 1, 'the emptied plate is given up')
  const moved = next[0]!.instances.find((entry) => entry.key === 'sheared')!
  assert.deepEqual([moved.position.x, moved.position.y, moved.position.z], [110, 16, 3])
  assert.deepEqual(moved.exactMatrix, [1, 0, 0, 0.3, 1, 0, 0, 0, 1, 110, 16, 3], 'the shear is kept; only the translation moves')
  assert.deepEqual([moved.objectId, moved.filamentId, moved.printable, moved.parts], [7, 2, true, sheared.parts])
  assert.equal(next[0]!.instances[0], staying, 'a model that does not move is the same record')
  assert.equal(next[0]!.plateTypeOverride, 'textured', 'the receiving plate keeps its own settings')

  // The input is untouched, so a replayed state update gives the same result.
  assert.deepEqual([sheared.position.x, sheared.exactMatrix?.[9], plates[1]!.instances.length], [10, 10, 1])
})

test('a turned model is rotated on the bed and a tower only moves when given a corner', () => {
  const plates = [plate(1, [instance('a', 10, 10)]), plate(2, [instance('b', 10, 10)])]
  const next = applyPlateArrangement(plates, arrangement({
    placements: new Map([['a', { plate: 10, move: { dx: 2, dy: 2, angle: Math.PI / 2 } }]]),
    towers: new Map([[10, { x: 30, y: 40 }]])
  }))

  assert.ok(Math.abs(next[0]!.instances[0]!.rotation.z - Math.PI / 2) < 1e-9)
  assert.deepEqual([next[0]!.primeTower!.x, next[0]!.primeTower!.y, next[0]!.primeTower!.width], [30, 40, 20])
  assert.equal(next[1], plates[1], 'a plate the arrangement does not touch is the same record')
})

test('new plates are opened after the last one and the plates are numbered again', () => {
  const plates = [plate(1, [instance('a', 10, 10)]), plate(2, []), plate(3, [instance('c', 10, 10)], { locked: true })]
  const next = applyPlateArrangement(plates, arrangement({
    placements: new Map([['a', { plate: 77, move: { dx: 5, dy: 5 } }]]),
    opened: [77],
    emptied: [20]
  }))

  assert.deepEqual(next.map((entry) => [entry.index, entry.plateId]), [[1, 10], [2, 30], [3, 77]])
  assert.equal(next[1]!.instances, plates[2]!.instances, 'the locked plate is untouched; only its number changes')
  assert.equal(next[1]!.locked, true)
  assert.deepEqual(next[2]!.instances.map((entry) => entry.key), ['a'])
  assert.deepEqual([next[2]!.locked, next[2]!.sourcePlateIndex, next[2]!.printSequence], [false, null, null])
})

test('a plate is never dropped while it still holds a model', () => {
  const plates = [plate(1, []), plate(2, [instance('unprintable', 10, 10, { printable: false })])]
  const next = applyPlateArrangement(plates, arrangement({ emptied: [20] }))
  assert.equal(next.length, 2)
})
