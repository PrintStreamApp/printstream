import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import { installJsdomGlobals } from '../../test-utils/jsdom'

const dom = installJsdomGlobals()
const React = (await import('react')).default
// Node's test transpiler uses classic JSX; Vite supplies the runtime in the app.
Object.assign(globalThis, { React })
const { CssVarsProvider } = await import('@mui/joy/styles')
const { cleanup, fireEvent, render, screen } = await import('@testing-library/react')
const { EditorToolPanelFrame } = await import('./EditorToolPanelFrame')

afterEach(cleanup)
after(() => dom.window.close())

test('folding a tool panel keeps what was typed in it, and unfolding brings it back', () => {
  render(
    <CssVarsProvider>
      <EditorToolPanelFrame title="SVG" width={300}><input aria-label="Width" defaultValue="24" /></EditorToolPanelFrame>
    </CssVarsProvider>
  )
  fireEvent.change(screen.getByLabelText('Width'), { target: { value: '30' } })

  fireEvent.click(screen.getByRole('button', { name: "Hide the tool's settings" }))
  assert.ok(screen.getByText('SVG'))
  assert.equal((screen.getByLabelText('Width') as HTMLInputElement).value, '30')

  fireEvent.click(screen.getByRole('button', { name: "Show the tool's settings" }))
  assert.ok(screen.getByRole('button', { name: "Hide the tool's settings" }))
  assert.equal((screen.getByLabelText('Width') as HTMLInputElement).value, '30')
})
