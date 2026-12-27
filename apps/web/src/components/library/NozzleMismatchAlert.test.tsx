import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import type { NozzleDiameterCompatibilityIssue, Printer } from '@printstream/shared'
import { installJsdomGlobals } from '../../test-utils/jsdom'

const dom = installJsdomGlobals()

const React = (await import('react')).default
const { CssVarsProvider } = await import('@mui/joy/styles')
const { cleanup, render } = await import('@testing-library/react')
const { NozzleMismatchAlert } = await import('./NozzleMismatchAlert')

afterEach(() => cleanup())
after(() => dom.window.close())

const printer = { id: 'p', name: 'Lab H3C', model: 'H3C', currentNozzleDiameters: [] } as unknown as Printer
const size: NozzleDiameterCompatibilityIssue = { extruderId: 0, hotendAddress: 2, requiredDiameter: '0.4', selectedDiameter: '0.6' }
const flow: NozzleDiameterCompatibilityIssue = { extruderId: 0, hotendAddress: 3, requiredDiameter: '0.4', selectedDiameter: '0.4', requiredFlow: 'standard', selectedFlow: 'high' }
const saved: NozzleDiameterCompatibilityIssue = { extruderId: 0, requiredDiameter: '0.4', selectedDiameter: '0.6' }

function textFor(...issues: NozzleDiameterCompatibilityIssue[]): string {
  const view = render(
    <CssVarsProvider><NozzleMismatchAlert entries={issues.length > 0 ? [['p', issues]] : []} printers={[printer]} statuses={{}} /></CssVarsProvider>
  )
  const text = view.container.textContent ?? ''
  cleanup()
  return text
}

test('each cause of a nozzle mismatch gets its own way forward', () => {
  assert.match(textFor(size), /Choose a slot that feeds the size/)
  assert.match(textFor(size), /Hotend 3: sliced for 0\.4 mm, fitted with 0\.6 mm/)
  assert.match(textFor(flow), /Choose a slot that feeds the flow type/)
  assert.match(textFor({ ...flow, hotendAddress: undefined }), /Fit a matching hotend, or slice the file again/, 'no slot chooses the hotend here')
  assert.doesNotMatch(textFor(size, flow), /Printers page/, 'there is no saved size to correct for a hotend')
  assert.match(textFor(saved), /Update the printer on the Printers page/)
  assert.match(textFor(saved), /Printer hardware must be fixed/)
  const rack = textFor({ ...saved, rackDiameters: ['0.6', '0.8'] })
  assert.match(rack, /sliced for 0\.4 mm, printer has 0\.6 mm, 0\.8 mm/)
  assert.match(rack, /Fit one, or slice the file again/)
  assert.doesNotMatch(rack, /Printers page/, 'the rack reports its hotends, so no saved size is wrong')
})

test('several mismatched hotends are each listed, and none shows nothing', () => {
  const both = textFor(size, flow)
  assert.match(both, /Hotend 3/)
  assert.match(both, /Hotend 4/)
  assert.equal(textFor(), '')
})
