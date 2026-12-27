import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import { installJsdomGlobals } from '../test-utils/jsdom'

const dom = installJsdomGlobals()
const React = (await import('react')).default
// Node's test transpiler uses classic JSX; Vite supplies the runtime in the app.
Object.assign(globalThis, { React })
const { CssVarsProvider } = await import('@mui/joy/styles')
const { cleanup, fireEvent, render, screen } = await import('@testing-library/react')
const { ClampedNumberField } = await import('./ClampedNumberField')

afterEach(cleanup)
after(() => dom.window.close())

test('typing waits for Enter or for leaving the field, an arrow step does not, and both are clamped', () => {
  const changes: number[] = []
  render(
    <CssVarsProvider>
      <ClampedNumberField label="Depth" value={5} limits={{ min: 1, max: 10 }} onChange={(next) => changes.push(next)} />
    </CssVarsProvider>
  )
  const depth = screen.getByLabelText('Depth') as HTMLInputElement
  fireEvent.input(depth, { target: { value: '70' }, inputType: 'insertText' })
  assert.deepEqual(changes, [])
  fireEvent.keyDown(depth, { key: 'Enter' })
  assert.deepEqual([changes, depth.value], [[10], '10'])
  fireEvent.input(depth, { target: { value: '5.1' } })
  assert.deepEqual(changes, [10, 5.1])
})
