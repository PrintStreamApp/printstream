import assert from 'node:assert/strict'
import test from 'node:test'
import * as THREE from 'three'
import { BRIM_EAR_MARKER_COLOR, BRIM_EAR_MARKER_NAME } from '../editorGeometry'
import { createBrimEarHover } from './editorBrimEarHover'
import { REMOVAL_HOVER_COLOR } from './editorRemovalHover'

function fixture() {
  const group = new THREE.Group()
  const ear = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 1), new THREE.MeshStandardMaterial({ color: BRIM_EAR_MARKER_COLOR }))
  ear.name = BRIM_EAR_MARKER_NAME
  ear.userData.brimEarIndex = 0
  group.add(ear)
  group.updateMatrixWorld(true)
  const raycaster = new THREE.Raycaster()
  const canvas = { style: { cursor: '' }, title: '' } as unknown as HTMLCanvasElement
  let active = true
  const hover = createBrimEarHover({
    canvas, raycaster, isActive: () => active, getSelectedGroup: () => group, removeTip: () => 'Click to remove'
  })
  /** Point straight down at `x`. */
  const pointAt = (x: number, meshHit: { point: THREE.Vector3 } | null = null) => {
    raycaster.set(new THREE.Vector3(x, 0, 10), new THREE.Vector3(0, 0, -1))
    return hover.update(meshHit)
  }
  return { hover, canvas, pointAt, color: () => ear.material.color.getHex(), stop: () => { active = false } }
}

test('the ear a click would remove turns red with a hand and a tip, until the pointer leaves it', () => {
  const setup = fixture()
  assert.equal(setup.pointAt(0), true)
  assert.equal(setup.color(), REMOVAL_HOVER_COLOR)
  assert.equal(setup.canvas.style.cursor, 'pointer')
  assert.equal(setup.canvas.title, 'Click to remove')

  assert.equal(setup.pointAt(5), false)
  assert.equal(setup.color(), BRIM_EAR_MARKER_COLOR)
  assert.equal(setup.canvas.style.cursor, '')
  assert.equal(setup.canvas.title, '')
})

test('an ear behind the model stays as it is, because a click there adds one', () => {
  const setup = fixture()
  assert.equal(setup.pointAt(0, { point: new THREE.Vector3(0, 0, 8) }), false)
  assert.equal(setup.color(), BRIM_EAR_MARKER_COLOR)
})

test('leaving the tool puts the ear back', () => {
  const setup = fixture()
  setup.pointAt(0)
  setup.stop()
  assert.equal(setup.pointAt(0), false)
  assert.equal(setup.hover.visible, false)
  assert.equal(setup.color(), BRIM_EAR_MARKER_COLOR)
})
