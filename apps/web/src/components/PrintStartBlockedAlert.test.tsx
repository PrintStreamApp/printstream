import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import type { PrinterStatus } from '@printstream/shared'
import { installJsdomGlobals } from '../test-utils/jsdom'

const dom = installJsdomGlobals()

const React = (await import('react')).default
const { CssVarsProvider } = await import('@mui/joy/styles')
const { cleanup, render } = await import('@testing-library/react')
const { PrintStartBlockedAlert } = await import('./PrintStartBlockedAlert')
const { findPrintStartBlocks } = await import('../lib/printStartBlocks')

afterEach(() => cleanup())
after(() => dom.window.close())

const status = (currentStepIndex: number | null) =>
  ({ nozzleRack: null, filamentChange: { currentStepIndex, currentStepLabel: null, steps: [] } }) as unknown as PrinterStatus

test('only the printer that changes filament is named, with the sentence the server refuses with', () => {
  const blocks = findPrintStartBlocks(
    [{ id: 'a', name: 'Left P1S' }, { id: 'b', name: 'Right P1S' }, { id: 'c', name: 'Offline' }],
    { a: status(0), b: status(null) }
  )
  const view = render(<CssVarsProvider><PrintStartBlockedAlert blocks={blocks} /></CssVarsProvider>)
  assert.equal(view.container.textContent, 'Left P1SCurrent extruder is busy changing filament')
  cleanup()
  assert.equal(render(<CssVarsProvider><PrintStartBlockedAlert blocks={[]} /></CssVarsProvider>).container.textContent, '')
})
