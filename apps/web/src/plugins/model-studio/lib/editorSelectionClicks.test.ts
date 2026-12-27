import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { PartRef } from './selectionModel'
import { createEditorSelectionClicks } from './editorSelectionClicks'

const pointerAt = (x: number, y: number) => ({ clientX: x, clientY: y }) as PointerEvent

test('empty clicks clear selection but orbit drags keep it', () => {
  const selected: Array<string | null> = []
  const clicks = createEditorSelectionClicks({
    selectExclusive: (key) => { selected.push(key) },
    selectBakedPart: () => undefined,
    toggleAdditiveSelection: () => undefined
  })

  clicks.beginEmpty(pointerAt(10, 20))
  clicks.finish(pointerAt(12, 22))
  clicks.beginEmpty(pointerAt(10, 20))
  clicks.finish(pointerAt(16, 20))
  assert.deepEqual(selected, [null])
})

test('a multi-selection click collapses it, but a body drag keeps it even if returned', () => {
  const selected: Array<string | null> = []
  const clicks = createEditorSelectionClicks({
    selectExclusive: (key) => { selected.push(key) },
    selectBakedPart: () => undefined,
    toggleAdditiveSelection: () => undefined
  })

  clicks.beginCollapse('part-a', pointerAt(10, 20))
  clicks.finish(pointerAt(12, 22))
  clicks.beginCollapse('part-b', pointerAt(10, 20))
  clicks.onBodyDragMove(pointerAt(16, 20))
  clicks.finish(pointerAt(10, 20))
  assert.deepEqual(selected, ['part-a'])
})

test('a still click drills into a baked part, while movement leaves object selection', () => {
  const picked: PartRef[] = []
  const clicks = createEditorSelectionClicks({
    selectExclusive: () => undefined,
    selectBakedPart: (part) => { picked.push(part) },
    toggleAdditiveSelection: () => undefined
  })
  const part: PartRef = { objectId: 42, member: { kind: 'baked', partIndex: 2 } }

  clicks.beginBakedPart(part, pointerAt(30, 40))
  clicks.finish(pointerAt(34, 40))
  clicks.beginBakedPart(part, pointerAt(30, 40))
  clicks.finish(pointerAt(35, 40))
  assert.deepEqual(picked, [part])
})

test('a tap toggles a model, while an orbit, a pinch and an interrupted touch leave the selection', () => {
  const toggled: string[] = []
  const clicks = createEditorSelectionClicks({
    selectExclusive: () => undefined, selectBakedPart: () => undefined, toggleAdditiveSelection: (key) => { toggled.push(key) }
  })
  const touch = (type: string, x: number, pointerId = 1) =>
    ({ type, clientX: x, clientY: 20, pointerId, isPrimary: pointerId === 1 }) as PointerEvent
  const press = (key: string, event: PointerEvent) => { clicks.onPress(event); clicks.beginToggle(key, event) }

  press('tap', touch('pointerdown', 10))
  clicks.finish(touch('pointerup', 12))
  press('orbit', touch('pointerdown', 10))
  clicks.finish(touch('pointerup', 40))
  press('interrupted', touch('pointerdown', 10))
  clicks.finish(touch('pointercancel', 10))
  // A pinch whose first finger stays still, the second landing beside the model or on another one.
  for (const landing of [null, 'other']) {
    press('pinch', touch('pointerdown', 10))
    const second = touch('pointerdown', 80, 2)
    if (landing) press(landing, second); else clicks.onPress(second)
    clicks.finish(touch('pointerup', 80, 2))
    clicks.finish(touch('pointerup', 10))
  }
  assert.deepEqual(toggled, ['tap'])
})
