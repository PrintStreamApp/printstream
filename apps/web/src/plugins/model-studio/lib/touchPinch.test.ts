import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { installJsdomGlobals } from '../../../test-utils/jsdom'
import { createTouchPinch } from './touchPinch'

const dom = installJsdomGlobals()
class TestPointerEvent extends dom.window.MouseEvent {
  readonly pointerId: number
  readonly pointerType: string
  readonly isPrimary: boolean
  constructor(type: string, init: PointerEventInit) {
    super(type, init)
    this.pointerId = init.pointerId ?? 0
    this.pointerType = init.pointerType ?? ''
    this.isPrimary = init.isPrimary ?? false
  }
}
Object.assign(globalThis, { PointerEvent: TestPointerEvent })
after(() => dom.window.close())

const finger = (pointerId: number, x = 0, y = 0) =>
  new PointerEvent('pointerdown', { pointerId, pointerType: 'touch', isPrimary: pointerId === 1, clientX: x, clientY: y })

function rig(given: { selecting?: boolean; held?: boolean; gizmo?: boolean } = {}) {
  const calls: string[] = []
  let isHeld = given.held ?? true
  const pinch = createTouchPinch({
    canvas: {
      dispatchEvent: (event) => {
        const press = event as PointerEvent
        calls.push(`camera ${press.pointerId} at ${press.clientX},${press.clientY}`)
        assert.equal(pinch.isForCamera(press), true, 'the repeated press reached the models')
        return true
      }
    },
    isSelecting: () => given.selecting ?? true,
    isContentHeld: () => isHeld,
    isGizmoDragged: () => given.gizmo ?? false,
    rememberSelection: () => () => { calls.push('selection back') },
    endDrag: () => { isHeld = false; calls.push('drag ended') },
    setGizmoEnabled: (isEnabled) => { calls.push(`gizmo ${isEnabled}`) }
  })
  return { pinch, calls }
}

test('a second finger ends the press on a model and gives the camera both fingers', () => {
  const { pinch, calls } = rig()
  pinch.onPress(finger(1, 10, 20))
  assert.equal(pinch.isForCamera(finger(1)), false)
  assert.equal(pinch.allowsDrag(finger(1, 12, 21)), false, 'a resting finger moved the model')
  pinch.onPress(finger(2, 90, 20))
  assert.deepEqual(calls, ['gizmo false', 'drag ended', 'selection back', 'camera 1 at 12,21'])
  assert.equal(pinch.isForCamera(finger(2)), true)

  pinch.onPress(finger(3))
  pinch.onRelease(finger(1))
  pinch.onRelease(finger(2))
  assert.equal(calls.length, 4, 'a third finger changed something')
  pinch.onRelease(finger(3))
  assert.equal(calls.at(-1), 'gizmo true')
})

test('a model that was really being dragged stays selected', () => {
  const { pinch, calls } = rig()
  pinch.onPress(finger(1))
  assert.equal(pinch.allowsDrag(finger(1, 30, 0)), true)
  assert.equal(pinch.allowsDrag(finger(1, 1, 0)), true, 'coming back stopped the drag')
  pinch.onPress(finger(2))
  assert.deepEqual(calls, ['gizmo false', 'drag ended', 'camera 1 at 1,0'])
})

test('a camera that already has the first finger is not told twice, and the second picks nothing', () => {
  const { pinch, calls } = rig({ held: false })
  pinch.onPress(finger(1))
  pinch.onPress(finger(2))
  assert.deepEqual(calls, ['gizmo false'])
  assert.equal(pinch.isForCamera(finger(2)), true)
})

test('tools, a dragged handle and the mouse keep their own behaviour', () => {
  const tool = rig({ selecting: false })
  tool.pinch.onPress(finger(1))
  tool.pinch.onPress(finger(2))
  assert.equal(tool.pinch.isForCamera(finger(2)), false)
  assert.equal(tool.pinch.allowsDrag(finger(1, 1, 1)), true)

  const handle = rig({ held: false, gizmo: true })
  handle.pinch.onPress(finger(1))
  handle.pinch.onPress(finger(2))

  const mouse = new PointerEvent('pointermove', { pointerId: 9, pointerType: 'mouse', isPrimary: true })
  assert.equal(handle.pinch.allowsDrag(mouse), true)
  assert.deepEqual([...tool.calls, ...handle.calls], [])
})
