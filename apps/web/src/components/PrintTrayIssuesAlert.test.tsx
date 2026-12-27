import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import type { PrinterStatus } from '@printstream/shared'
import { installJsdomGlobals } from '../test-utils/jsdom'

const dom = installJsdomGlobals()

const React = (await import('react')).default
const { CssVarsProvider } = await import('@mui/joy/styles')
const { cleanup, render } = await import('@testing-library/react')
const { PrintTrayIssuesAlert } = await import('./PrintTrayIssuesAlert')
const { RackPrintIssuesNote } = await import('./RackPrintIssuesNote')
const { hasPrintTrayIssues, printTrayIssueEntry } = await import('../lib/printTrayIssues')

afterEach(() => cleanup())
after(() => dom.window.close())

const printer = { id: 'p', model: 'H3C' }
const status = {
  online: true, externalSpools: [], ams: [{ unitId: 32, type: 'ams-3h', slots: [{ slot: 0 }, { slot: 1 }] }],
  nozzleRack: { layout: 'direct', nozzles: [0, 1].map((address) => ({ nozzleId: address, onRack: true, address, present: address === 0, presenceReported: true })) }
} as unknown as PrinterStatus

test('the dialog shows the sentence the server refuses with, and keeps the print from starting', () => {
  const entry = printTrayIssueEntry({ printer, status, plateFilaments: [{ id: 1 }, { id: 2 }], amsMapping: [29, -1] })
  assert.equal(hasPrintTrayIssues([entry]), true)
  const view = render(<CssVarsProvider><PrintTrayIssuesAlert entries={[entry]} /></CssVarsProvider>)
  assert.ok(view.getByText('Hotend 2 is not in the printer. Fit it, or choose another slot.'))
  assert.ok(view.getByText(/^Filament 2 has no slot/))
})

test('nothing is said about a good choice, or before the plate is read', () => {
  const good = printTrayIssueEntry({ printer, status, plateFilaments: [{ id: 1 }], amsMapping: [28] })
  const unread = printTrayIssueEntry({ printer, status, plateFilaments: undefined, amsMapping: undefined })
  assert.equal(hasPrintTrayIssues([good, unread]), false)
  const view = render(<CssVarsProvider><PrintTrayIssuesAlert entries={[good, unread]} /></CssVarsProvider>)
  assert.equal(view.container.textContent, '')
})

test('a rack that prints nothing says so on the printer itself, and one calibrated position is enough', () => {
  const said = (dockingCalibratedPositions: number[], online = true) => {
    const shown = { ...status, online, nozzleRack: { ...status.nozzleRack, dockingCalibratedPositions } } as PrinterStatus
    const { container } = render(<CssVarsProvider><RackPrintIssuesNote status={shown} /></CssVarsProvider>)
    return container.textContent
  }
  assert.match(said([])!, /^No tool in the rack has completed docking calibration/)
  assert.equal(said([1]), '')
  assert.equal(said([], false), '', 'an offline printer says only that it is offline')
})
