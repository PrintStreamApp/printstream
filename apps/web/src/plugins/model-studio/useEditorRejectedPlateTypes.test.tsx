import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import { useState } from 'react'
import { installJsdomGlobals } from '../../test-utils/jsdom'
import { seedEmptyEditorState, type EditorState } from './lib/editorModel'

const dom = installJsdomGlobals()
const { act, cleanup, renderHook, waitFor } = await import('@testing-library/react')
const { useEditorRejectedPlateTypes, withoutRejectedPlateTypes } = await import('./useEditorRejectedPlateTypes')

afterEach(cleanup)
after(() => dom.window.close())

test('a plate type the new printer does not take goes back to the project\'s, and others stay', () => {
  const state = seedEmptyEditorState()
  const plate = state.plates[0]!
  state.plates = [{ ...plate, plateTypeOverride: 'Cool Plate' }, { ...plate, index: 2, plateTypeOverride: 'textured_pei_plate' }]
  assert.deepEqual(withoutRejectedPlateTypes(state, 'H2D').plates.map((entry) => entry.plateTypeOverride), [null, 'textured_pei_plate'])
  assert.equal(withoutRejectedPlateTypes(state, 'X1C'), state)
})

test('undo cannot bring a refused plate type back once the printer has changed', async () => {
  const seed = seedEmptyEditorState()
  const withCoolPlate: EditorState = { ...seed, plates: [{ ...seed.plates[0]!, plateTypeOverride: 'Cool Plate' }] }
  const view = renderHook(({ model }) => {
    const [state, setState] = useState<EditorState | null>(withCoolPlate)
    useEditorRejectedPlateTypes(state, setState, model)
    return { plateType: state?.plates[0]?.plateTypeOverride, setState }
  }, { initialProps: { model: 'X1C' } })
  assert.equal(view.result.current.plateType, 'Cool Plate')

  view.rerender({ model: 'H2D' })
  await waitFor(() => assert.equal(view.result.current.plateType, null))
  act(() => view.result.current.setState(withCoolPlate))
  await waitFor(() => assert.equal(view.result.current.plateType, null))
})
