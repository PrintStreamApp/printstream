import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as THREE from 'three'
import { arrangePlateItems } from './arrange'
import type { EditorInstance } from './editorModel'
import { computeFootprintCells } from '../editorGeometry'
import { turnedFootprints, turnedRotation } from './turnedFootprints'

function bar(scaleX = 1) {
  const group = new THREE.Group()
  group.add(new THREE.Mesh(new THREE.BoxGeometry(60, 8, 4), new THREE.MeshBasicMaterial()))
  group.scale.set(scaleX, 1, 1)
  return { group, instance: { scale: new THREE.Vector3(scaleX, 1, 1), rotation: new THREE.Euler() } as unknown as EditorInstance }
}

test('a long model that only fits the other way round is turned, and left alone where it fits', () => {
  const { group, instance } = bar()
  const item = { key: 'bar', cells: [...computeFootprintCells(group)], turned: () => turnedFootprints(instance, group) }

  const narrow = arrangePlateItems([item], { bed: { minX: 0, maxX: 30, minY: 0, maxY: 100 } })
  assert.equal(narrow.moves.get('bar')?.angle, Math.PI / 2)
  assert.deepEqual(narrow.unplaced, [])
  const wide = arrangePlateItems([item], { bed: { minX: 0, maxX: 100, minY: 0, maxY: 100 } })
  assert.equal(wide.moves.get('bar')?.angle, undefined)
  assert.deepEqual(group.quaternion.toArray(), [0, 0, 0, 1], 'measuring does not move the model')
})

test('a model stretched along one axis is never turned', () => {
  const { group, instance } = bar(2)
  assert.deepEqual(turnedFootprints(instance, group), [])
})

test('turning adds to the rotation a model already has', () => {
  const turned = new THREE.Vector3(1, 0, 0).applyEuler(turnedRotation(new THREE.Euler(0, 0, Math.PI / 4), Math.PI / 4))
  assert.ok(Math.abs(turned.x) < 1e-9 && Math.abs(turned.y - 1) < 1e-9)
})
