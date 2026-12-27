import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as THREE from 'three'
import { settleBuiltObject } from './bedRest'
import { drawnObject } from './objectScene.testkit'

/** The height of a model after the scene built it, its lowest printed point having been at `z`. */
function heightAfterBuild(z: number, parts: number, isSaved: boolean, subtype: string | null = null): number {
  const cube = { name: 'Cube', boxes: [[0, 0, 4]] as const }
  const { group } = drawnObject(1, [cube, ...Array(parts - 1).fill({ ...cube, subtype })], { position: new THREE.Vector3(0, 0, z) })
  settleBuiltObject(group, isSaved)
  return Math.round(group.position.z * 1000) / 1000
}

test('opening a project leaves a floating object of several parts where it was saved', () => {
  assert.equal(heightAfterBuild(7, 2, true), 7)
  assert.equal(heightAfterBuild(7, 1, true), 0)
  assert.equal(heightAfterBuild(7, 2, true, 'modifier_part'), 0, 'a modifier is not a printed part')
  assert.equal(heightAfterBuild(7, 2, false), 0, 'a model added this session stands on the bed')
})

test('a sunk model stays sunk, and one wholly under the bed comes back in reach', () => {
  for (const parts of [1, 2]) assert.equal(heightAfterBuild(-2, parts, true), -2)
  assert.equal(heightAfterBuild(-9, 1, true), 0)
  assert.equal(heightAfterBuild(-9, 2, true), -3.95)
})
