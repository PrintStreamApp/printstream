import assert from 'node:assert/strict'
import test from 'node:test'
import { JSDOM } from 'jsdom'
import * as THREE from 'three'
import { OrbitControls } from 'three-stdlib'
import { DEFAULT_VIEWPORT_POINTER_PREFERENCES, type ViewportPointerPreferences } from '../../../lib/viewportPointerPreferences'
import { installViewportPointer } from './viewportPointer'

/** A real OrbitControls on a 400 px high view, looking straight down from 100 mm. */
function view(changes: Partial<ViewportPointerPreferences> = {}) {
  const { window } = new JSDOM('<div id="view"></div>')
  const element = window.document.getElementById('view') as HTMLElement
  Object.defineProperty(element, 'clientHeight', { value: 400 })
  const camera = new THREE.PerspectiveCamera(90, 1, 0.1, 1000)
  camera.position.set(0, 0, 100)
  const controls = new OrbitControls(camera, element)
  installViewportPointer(element, controls, camera, () => ({ ...DEFAULT_VIEWPORT_POINTER_PREFERENCES, zoomsToPointer: false, ...changes }))
  const wheel = (init: WheelEventInit) => element.dispatchEvent(new window.WheelEvent('wheel', { cancelable: true, bubbles: true, ...init }))
  return { camera, controls, element, wheel, window }
}

test('Shift and the wheel move the view by the wheel\'s pixels, without zooming', () => {
  const { camera, controls, wheel } = view()
  const gestures: string[] = []
  controls.addEventListener('start', () => gestures.push('start'))
  controls.addEventListener('end', () => gestures.push('end'))

  wheel({ shiftKey: true, deltaY: 40 })
  // 200 mm of plate fill the 400 px, so 40 px are 20 mm.
  assert.ok(controls.target.distanceTo(new THREE.Vector3(0, -20, 0)) < 1e-6)
  assert.ok(camera.position.distanceTo(new THREE.Vector3(0, -20, 100)) < 1e-6)
  wheel({ shiftKey: true, deltaX: 40 })
  assert.ok(Math.abs(controls.target.x - 20) < 1e-6)
  assert.deepEqual(gestures, ['start', 'end', 'start', 'end'])
})

test('the wheel zooms in the direction the user prefers, and a pinch is never reversed', () => {
  const usual = view()
  usual.wheel({ deltaY: -100 })
  assert.ok(usual.camera.position.z < 100)

  const reversed = view({ reversesWheel: true })
  reversed.wheel({ deltaY: -100 })
  assert.ok(reversed.camera.position.z > 100)
  assert.ok(reversed.controls.zoomSpeed > 0, 'the fingers read the same speed next')
})

test('a disabled view ignores the wheel, and a drag uses the chosen rotation speed', () => {
  const { camera, controls, element, wheel, window } = view({ rotationSpeed: 'fast' })
  controls.enabled = false
  wheel({ shiftKey: true, deltaY: 40 })
  assert.ok(Math.abs(camera.position.y) < 1e-6)

  element.dispatchEvent(new window.Event('pointerdown'))
  assert.equal(controls.rotateSpeed, 2)
})
