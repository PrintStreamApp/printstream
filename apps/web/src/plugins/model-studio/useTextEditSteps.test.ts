import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import { installJsdomGlobals } from '../../test-utils/jsdom'
import type { TextToolValue } from './lib/textToolValue'

const dom = installJsdomGlobals()
const { act, cleanup, renderHook } = await import('@testing-library/react')
const { useTextEditSteps } = await import('./useTextEditSteps')

afterEach(cleanup)
after(() => dom.window.close())

const start: TextToolValue = {
  text: 'Text', family: 'DejaVu Sans', bold: true, italic: false, fontSize: 10, thickness: 2, textGap: 0,
  rotateAngle: 0, embeddedDepth: 0, surfaceMode: 'surface', operation: 'normal_part'
}
const open = () => renderHook(() => useTextEditSteps(start)).result
const pair = ({ embeddedDepth, rotateAngle }: TextToolValue) => [embeddedDepth, rotateAngle]

test('two settings changed in one instant are both kept, and built one after the other', () => {
  const steps = open()
  act(() => {
    steps.current.edit((value) => ({ ...value, embeddedDepth: 1 }))
    steps.current.edit((value) => ({ ...value, rotateAngle: 30 }))
    // The slider moves on while it waits.
    steps.current.edit((value) => ({ ...value, rotateAngle: 35 }))
  })
  assert.deepEqual([pair(steps.current.shown), pair(steps.current.applied)], [[1, 35], [1, 0]])
  act(() => steps.current.settle(steps.current.applied))
  assert.deepEqual([pair(steps.current.applied), steps.current.isUnfinished], [[1, 35], true])
  act(() => steps.current.settle(steps.current.applied))
  assert.equal(steps.current.isUnfinished, false)
})

test('a setting still on its way takes further changes in the same step', () => {
  const steps = open()
  act(() => steps.current.edit((value) => ({ ...value, rotateAngle: 10 })))
  const older = steps.current.applied
  act(() => steps.current.edit((value) => ({ ...value, rotateAngle: 20 })))
  assert.deepEqual(pair(steps.current.applied), [0, 20])
  act(() => {
    steps.current.edit((value) => ({ ...value, embeddedDepth: 1 }))
    steps.current.settle(older)
  })
  assert.deepEqual(pair(steps.current.applied), [0, 20], 'an older rebuild ending lets nothing past')
})

test('undo or another text drops what still waits', () => {
  const steps = open()
  act(() => {
    steps.current.edit((value) => ({ ...value, embeddedDepth: 1 }))
    steps.current.edit((value) => ({ ...value, rotateAngle: 30 }))
    steps.current.replace(start)
  })
  act(() => steps.current.settle(start))
  assert.deepEqual([steps.current.shown, steps.current.applied], [start, start])
})
