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
const { slicedNozzlesByFilament } = await import('../../lib/slicedNozzles')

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

test('on a rack that feeds its hotends directly, a slot names the hotend it feeds', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } })
  const hotend = (address: number, over: object = {}) => ({ nozzleId: address, onRack: true, address, present: true, diameter: '0.4', flow: 'standard', health: 'normal', infoReliable: true, ...over })
  const rack = (layout: string) => ({
    ...statusWithSlotA1(false),
    nozzleRack: { layout, nozzles: [hotend(0), hotend(1, { diameter: '0.6', flow: 'high' }), hotend(2, { infoReliable: false })] },
    ams: [{ unitId: 32, type: 'ams-3h', nozzleId: 0, slots: [slot(0, false), slot(1, false), slot(2, false)] }]
  }) as unknown as PrinterStatus
  const options = async (layout: string) => {
    const view = render(<QueryClientProvider client={client}>{picker(rack(layout))}</QueryClientProvider>)
    fireEvent.click(view.getByRole('combobox'))
    const texts = (await view.findAllByRole('option')).map((option) => option.textContent ?? '')
    cleanup()
    return texts
  }

  const [first, second, unsure] = await options('direct')
  assert.match(first!, /0\.4 mm Standard/)
  assert.match(second!, /0\.6 mm High Flow/)
  assert.doesNotMatch(unsure!, / mm /, 'a hotend the printer does not vouch for is not described')
  // An H2C shares one path into its rack, so there a slot says nothing about the hotend.
  assert.ok((await options('ab')).every((text) => !/ mm /.test(text)))
})

test('a print of several sizes names each material its size and marks a slot that feeds another', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } })
  const hotend = (address: number, diameter: string) => ({ nozzleId: address, onRack: true, address, present: true, diameter, flow: 'standard', health: 'normal', infoReliable: true })
  const status = {
    ...statusWithSlotA1(false),
    nozzleRack: { layout: 'direct', nozzles: [hotend(0, '0.4'), hotend(1, '0.2')] },
    ams: [{ unitId: 32, type: 'ams-3h', nozzleId: 0, slots: [slot(0, false), slot(1, false)] }]
  } as unknown as PrinterStatus
  const slicedNozzles = slicedNozzlesByFilament([{ id: 1, nozzleDiameter: '0.2' }, { id: 2, nozzleDiameter: '0.4' }], ['0.2', '0.4'])
  const row = (tray: number) => (
    <QueryClientProvider client={client}><CssVarsProvider>
      <PrinterMapping printer={printer} status={status} filaments={[filament]} usedGramsById={new Map()} mapping={[tray]} issues={[]} slicedNozzles={slicedNozzles} onChange={() => {}} />
    </CssVarsProvider></QueryClientProvider>
  )

  // Slot 1 feeds the 0.4 mm hotend: the row says what is wrong without opening the list.
  const view = render(row(28))
  assert.ok(view.getByText(/sliced for 0\.2 mm, fitted with 0\.4 mm/))
  fireEvent.click(view.getByRole('combobox'))
  const [wrong, right] = await view.findAllByRole('option')
  assert.ok(within(wrong!).queryByLabelText(/sliced for 0\.2 mm/), 'the slot that feeds another size is marked')
  assert.equal(within(right!).queryByLabelText(/sliced for/), null, 'the slot that fits is not')

  view.rerender(row(29))
  assert.equal(view.queryByText(/sliced for/), null)
  assert.ok(view.getByText('0.2 mm'), 'the row names the size the material needs')
})

test('a slot whose hotend is not in the printer says so, whatever the file was sliced for', () => {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } })
  const position = (address: number, present: boolean) => ({ nozzleId: address, onRack: true, address, present, presenceReported: true, diameter: present ? '0.4' : null, flow: null })
  const status = {
    ...statusWithSlotA1(false),
    nozzleRack: { layout: 'direct', nozzles: [position(0, false), position(1, true)] },
    ams: [{ unitId: 32, type: 'ams-3h', nozzleId: 0, slots: [slot(0, false), slot(1, false)] }]
  } as unknown as PrinterStatus
  const row = (tray: number) => (
    <QueryClientProvider client={client}><CssVarsProvider>
      <PrinterMapping printer={printer} status={status} filaments={[filament]} usedGramsById={new Map()} mapping={[tray]} issues={[]} onChange={() => {}} />
    </CssVarsProvider></QueryClientProvider>
  )
  const view = render(row(28))
  assert.ok(view.getByText(/Hotend 1 is not in the printer/))
  view.rerender(row(29))
  assert.equal(view.queryByText(/is not in the printer/), null)
})

test('the AMS slots are listed before the external spools', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } })
  const spool = (amsId: number) => ({ amsId, nozzleId: 0, color: null, colors: [], filamentType: null, trayName: null, trayInfoIdx: null, remainPercent: null, trayUuid: null })
  const status = { ...statusWithSlotA1(false), externalSpools: [spool(255), spool(254)] } as unknown as PrinterStatus
  const view = render(<QueryClientProvider client={client}>{picker(status)}</QueryClientProvider>)
  fireEvent.click(view.getByRole('combobox'))
  const texts = (await view.findAllByRole('option')).map((option) => option.textContent ?? '')
  assert.deepEqual(texts.map((text) => /PLA/.test(text)), [true, true, false, false])
})

test('a slot is known by its badge, so the open list keeps its place and typing finds the slot', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } })
  const view = render(<QueryClientProvider client={client}>{picker(statusWithSlotA1(false))}</QueryClientProvider>)
  const combobox = view.getByRole('combobox')
  fireEvent.click(combobox)
  const [first, second] = await view.findAllByRole('option')
  assert.ok(first && second)

  // Joy finds typed text by the label an option is registered under, whatever the option draws.
  fireEvent.keyDown(first, { key: 'A' })
  fireEvent.keyDown(first, { key: '2' })
  assert.equal(second.tabIndex, 0, 'A2 is highlighted')
})
