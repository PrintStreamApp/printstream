import assert from 'node:assert/strict'
import test from 'node:test'
import type { SceneEdit } from '@printstream/shared'
import { seedEmptyEditorState, supportPaintKey, type EditorInstance } from './editorModel'
import { partWithTooMuchPaintToSend } from './paintSendLimit'

function stateWith(paint: Record<string, Record<number, string>>) {
  const state = seedEmptyEditorState()
  state.plates[0]!.instances = [['Bracket', 1], ['Lid', 2]].map(([name, objectId]) =>
    ({ key: `${objectId}`, name, objectId, source: { kind: 'object', objectId }, parts: [] }) as unknown as EditorInstance)
  state.colorPaint = paint
  return state
}

/** An edit as large as its painting. Only its size is read. */
const editOf = (paint: unknown) => ({ colorPaint: paint }) as SceneEdit

test('painting that fits blames nobody', () => {
  const paint = { [supportPaintKey(1, 1)]: { 0: '4'.repeat(300_000) } }
  assert.equal(partWithTooMuchPaintToSend(stateWith(paint), editOf(paint)), null)
})

test('too much painting in all names the part with the most of it', () => {
  const face = '4'.repeat(900_000)
  const paint: Record<string, Record<number, string>> = { [supportPaintKey(1, 1)]: { 0: face }, [supportPaintKey(2, 1)]: { 0: face, 1: face, 2: face, 3: face } }
  assert.equal(partWithTooMuchPaintToSend(stateWith(paint), editOf(paint)), 'Lid')
})

test('one face past what a code may hold names its part, however small the rest', () => {
  const paint = { [supportPaintKey(1, 1)]: { 0: '4'.repeat(1_000_001) } }
  assert.equal(partWithTooMuchPaintToSend(stateWith(paint), editOf(paint)), 'Bracket')
})

test('an edit that is large for another reason does not blame the painting', () => {
  const paint = { [supportPaintKey(1, 1)]: { 0: '4' } }
  assert.equal(partWithTooMuchPaintToSend(stateWith(paint), { ...editOf(paint), svgSources: 'x'.repeat(5_000_000) } as never), null)
})
