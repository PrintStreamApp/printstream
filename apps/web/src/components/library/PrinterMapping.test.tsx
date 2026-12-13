/**
 * The print dialog's slot picker shows a rescan in progress the way the printer card does: the
 * card's overlay on the slot the printer is reading, in the picked value and in the open list, and
 * nowhere once the printer reports the read finished. It follows live status, so the test rerenders
 * with the next status rather than flipping a prop the dialog never sets.
 */
import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import type { AmsSlot, Printer, PrinterStatus, ThreeMfProjectFilament } from '@printstream/shared'
import { installJsdomGlobals } from '../../test-utils/jsdom'

const dom = installJsdomGlobals()

// Joy's popups determine their host at import time, after jsdom is installed.
const React = (await import('react')).default
const { CssVarsProvider } = await import('@mui/joy/styles')
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query')
const { cleanup, fireEvent, render, within } = await import('@testing-library/react')
const { PrinterMapping } = await import('./PrinterMapping')

// The picker's auth and plugin lookups fetch on mount; leaving them pending keeps the slot
// actions hidden and the spool lookup empty, neither of which this test is about.
const realFetch = globalThis.fetch
globalThis.fetch = (() => new Promise<Response>(() => {})) as typeof fetch

afterEach(() => cleanup())
after(() => {
  globalThis.fetch = realFetch
  dom.window.close()
})

const RESCANNING = 'Rescanning'

/** One loaded PLA slot; slot 0 is what the row below has picked. */
function slot(index: number, isReading: boolean): AmsSlot {
  return {
    slot: index,
    trayName: 'PLA Basic',
    filamentType: 'PLA',
    color: '#FFFFFF',
    colors: ['#FFFFFF'],
    remainPercent: null,
    active: false,
    isReading,
    trayInfoIdx: 'GFA00',
    trayUuid: null,
    occupied: true
  } as AmsSlot
}

/** A single-AMS status whose slot A1 is (or is no longer) being read. */
function statusWithSlotA1(isReading: boolean): PrinterStatus {
  return {
    online: true,
    nozzles: [],
    externalSpools: [],
    amsSettings: { autoRefill: false },
    ams: [{ unitId: 0, type: 'ams', nozzleId: null, slots: [slot(0, isReading), slot(1, false)] }]
  } as unknown as PrinterStatus
}

const printer = { id: 'printer-1', name: 'Lab X1C', model: 'X1C', currentNozzleDiameters: [] } as unknown as Printer
const filament = { id: 1, filamentType: 'PLA', filamentName: 'PLA Basic', color: '#FFFFFF', nozzleId: null } as ThreeMfProjectFilament

function picker(status: PrinterStatus) {
  return (
    <CssVarsProvider>
      <PrinterMapping
        printer={printer}
        status={status}
        filaments={[filament]}
        usedGramsById={new Map()}
        mapping={[0]}
        issues={[]}
        onChange={() => {}}
      />
    </CssVarsProvider>
  )
}

test('the picked slot and its option carry the rescan overlay only while the printer reads it', async () => {
  // No garbage-collection timers: a pending one would keep the test process alive.
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } })
  const withClient = (status: PrinterStatus) => <QueryClientProvider client={client}>{picker(status)}</QueryClientProvider>

  // While reading: the closed picker's value shows it, and so does slot A1 in the open list,
  // with a name a screen reader announces as part of the slot.
  const view = render(withClient(statusWithSlotA1(true)))
  const combobox = view.getByRole('combobox')
  assert.ok(within(combobox).getByRole('img', { name: RESCANNING }), 'the picked slot shows the rescan overlay')

  fireEvent.click(combobox)
  const options = await view.findAllByRole('option')
  const [readingOption, idleOption] = options
  assert.ok(readingOption && idleOption, 'both slots are offered')
  assert.equal(within(readingOption).queryAllByRole('img', { name: RESCANNING }).length, 1, 'the slot being read is marked in the list')
  assert.equal(within(idleOption).queryAllByRole('img', { name: RESCANNING }).length, 0, 'a slot that is not being read is not')
  // The overlay's label joins the option's accessible name, so the state is read out with the slot.
  assert.equal(view.getAllByRole('option', { name: new RegExp(RESCANNING) }).length, 1, 'only the slot being read is named as rescanning')

  // The next status says the read finished: the overlay goes everywhere, with no reopen needed.
  view.rerender(withClient(statusWithSlotA1(false)))
  assert.equal(view.queryAllByRole('img', { name: RESCANNING }).length, 0, 'no overlay once the read finishes')
})
