import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seedEmptyEditorState, type EditorInstance } from './editorModel'
import { materialChoicesForObjects } from './objectMaterialChoices'

test('an object is judged by its own materials, not by everything on the plate', () => {
  const state = seedEmptyEditorState()
  const object = (objectId: number, filamentId: number) =>
    ({ key: `${objectId}`, source: { kind: 'object' }, objectId, filamentId, parts: [] }) as unknown as EditorInstance
  state.plates[0]!.instances.push(object(5, 11), object(6, 12))
  const choices = [11, 12, 13].map((_id, index) => ({ id: index + 1, label: `M${index}`, color: null, usedByPlateModels: true }))

  const used = (ids: number[]) => materialChoicesForObjects(choices, state, [11, 12, 13], ids).map((choice) => choice.usedByPlateModels)
  assert.deepEqual(used([5]), [true, false, false])
  assert.deepEqual(used([5, 6]), [true, true, false])
})
