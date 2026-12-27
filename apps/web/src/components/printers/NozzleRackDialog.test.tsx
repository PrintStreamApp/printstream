import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import type { NozzleRack, NozzleRackSlot, PrinterCommand, PrinterStatus } from '@printstream/shared'
import { installJsdomGlobals } from '../../test-utils/jsdom'

const dom = installJsdomGlobals()

// Joy's Modal determines its host at import time, after jsdom is installed.
const React = (await import('react')).default
const { CssVarsProvider } = await import('@mui/joy/styles')
const { cleanup, fireEvent, render } = await import('@testing-library/react')
const { PromptDialogProvider } = await import('../PromptDialogProvider')
const { NozzleRackDialog } = await import('./NozzleRackDialog')

afterEach(() => cleanup())
after(() => dom.window.close())

function hotend(over: Partial<NozzleRackSlot>): NozzleRackSlot {
  return { nozzleId: 0, onRack: true, address: null, present: true, diameter: '0.4', typeCode: 'HS01', material: 'hardened-steel',
    flow: 'standard', wear: null, loadedFilamentColor: null, ...over }
}

function show(layout: NozzleRack['layout'], nozzles: NozzleRackSlot[], rackOver: Partial<NozzleRack> = {}, printerModel = 'H3C', canChangeSpools = true) {
  const rack: NozzleRack = { layout, status: 'idle', job: 0, readingCount: 0, position: 'unknown', replacingFromNozzleId: null, replacingToNozzleId: null, nozzles, ...rackOver }
  const sent: PrinterCommand[] = []
  const status = { online: true, stage: 'idle', filamentChange: { currentStepIndex: null, currentStepLabel: null, steps: [] }, nozzleRack: rack } as unknown as PrinterStatus
  const view = render(
    <CssVarsProvider>
      <PromptDialogProvider>
        <NozzleRackDialog rack={rack} status={status} printerModel={printerModel} canChangeSpools={canChangeSpools} submitting={false} onClose={() => {}} onSubmit={(command) => sent.push(command)} />
      </PromptDialogProvider>
    </CssVarsProvider>
  )
  return { view, sent }
}

test('an H3C rack starts on the mounted hotend and shows another one when chosen', () => {
  const { view } = show('direct', [
    hotend({ nozzleId: 0, onRack: false, address: 1 }),
    hotend({ nozzleId: 0, address: 0, material: 'stainless-steel', diameter: '0.6' }),
    hotend({ nozzleId: 2, address: 2, present: false })
  ])
  assert.ok(view.getByText('On toolhead'))
  assert.ok(view.getByText('Hotend 2'))

  fireEvent.click(view.getByRole('button', { name: /^Hotend 1, 0\.6 mm/ }))
  assert.ok(view.getByText('Stainless steel'))
  assert.equal(view.queryByText('On toolhead'), null)
  assert.equal((view.getByRole('button', { name: 'Hotend 3, Empty' }) as HTMLButtonElement).disabled, true)
})

test('moving an H3C rack is confirmed first and offers raise and lower, not two rows', async () => {
  const { view, sent } = show('direct', [hotend({ address: 0, onRack: false })])
  fireEvent.click(view.getByRole('button', { name: 'Rack actions' }))
  assert.equal(view.queryByText('Raise row A'), null)
  fireEvent.click(await view.findByText('Raise'))
  assert.deepEqual(sent, [], 'nothing is sent before the confirmation')
  const confirm = (await view.findAllByRole('button', { name: 'Move rack' })).at(-1)!
  fireEvent.click(confirm)
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(sent, [{ type: 'controlNozzleRack', action: 'raise' }])
})

test('re-reading the hotends moves the rack, so it is confirmed first too', async () => {
  const { view, sent } = show('direct', [hotend({ address: 0, onRack: false })])
  fireEvent.click(view.getByRole('button', { name: 'Rack actions' }))
  fireEvent.click(await view.findByText('Re-read hotends'))
  assert.ok(await view.findByText('Move the hotend rack?'))
  assert.deepEqual(sent, [], 'nothing is sent before the confirmation')
  fireEvent.click((await view.findAllByRole('button', { name: 'Re-read hotends' })).at(-1)!)
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(sent, [{ type: 'controlNozzleRack', action: 'refreshAll' }])
})

test('one hotend is re-read without a question, and a re-read of all says how far it is', () => {
  const nozzles = [vouched({ nozzleId: 0, onRack: false, address: 0 }), vouched({ nozzleId: 1, address: 1 })]
  const { view, sent } = show('direct', nozzles)
  fireEvent.click(view.getByRole('button', { name: /^Hotend 2,/ }))
  fireEvent.click(view.getByRole('button', { name: 'Re-read' }))
  assert.deepEqual(sent, [{ type: 'rereadNozzleRackHotend', address: 1 }])
  cleanup()
  assert.ok(show('direct', nozzles, { status: 'refreshHotendInfo', readingCount: 9, readingIndex: 3 }).view.getByText('Reading hotend 3 of 9'))
})

test('a hotend change lists the steps the printer announced', () => {
  const { view } = show('direct', [vouched({ nozzleId: 0, onRack: false, address: 0 })], { status: 'pickHotend', job: 1, steps: ['toolheadCentre', 'pickHotend', 'lockHotend'] })
  assert.ok(view.getByText('Positioning toolhead'))
  assert.ok(view.getByText('Locking hotend'))
})

test('the raised row of an H2C is named and cannot be raised again', () => {
  const { view } = show('ab', [hotend({ nozzleId: 1, onRack: false }), hotend({ nozzleId: 2 })], { position: 'aTop' }, 'H2C')
  assert.ok(view.getByText('Row A raised'))
  fireEvent.click(view.getByRole('button', { name: 'Rack actions' }))
  assert.equal(view.getByRole('menuitem', { name: 'Raise row A' }).getAttribute('aria-disabled'), 'true')
  assert.notEqual(view.getByRole('menuitem', { name: 'Raise row B' }).getAttribute('aria-disabled'), 'true')
})

test('an H2C keeps its toolhead nozzles apart from the spares', () => {
  const { view } = show('ab', [hotend({ nozzleId: 0, onRack: false }), hotend({ nozzleId: 1, onRack: false }), hotend({ nozzleId: 0 })])
  assert.ok(view.getByText('In rack'))
  assert.ok(view.getByRole('button', { name: /^Right nozzle/ }))
  assert.ok(view.getByRole('button', { name: /^Left nozzle/ }))
  assert.ok(view.getByRole('button', { name: /^Hotend 1/ }))
  // Left before right, each with its side, as Bambu Studio draws them.
  const tiles = view.getAllByRole('button', { name: /mm/ }).map((tile) => tile.textContent ?? '')
  assert.deepEqual(tiles.map((tile) => tile[0]), ['L', 'R', '1'])

  // One toolhead has no sides, also when its hotend reports no position.
  cleanup()
  const h3c = show('direct', [hotend({ nozzleId: 0, onRack: false, address: null })]).view
  assert.match(h3c.getByRole('button', { name: /0\.4 mm/ }).textContent ?? '', /^0\.4 mm/)
})

/** A hotend the printer fully vouches for, as the move rule requires. */
function vouched(over: Partial<NozzleRackSlot>): NozzleRackSlot {
  return hotend({ presenceReported: true, toolConnected: true, health: 'normal', ...over })
}

test('a parked H3C hotend shows what the printer reports and is picked up after a confirmation', async () => {
  const { view, sent } = show('direct', [
    vouched({ nozzleId: 0, onRack: false, address: 0 }),
    vouched({ nozzleId: 1, address: 1, printSeconds: 7200, switchCount: 4, serialNumber: 'SN-9', loadedFilamentId: 'GFA00', boundAmsIds: [0] })
  ], { readingCount: 0, job: 0 })
  fireEvent.click(view.getByRole('button', { name: /^Hotend 2,/ }))
  assert.ok(view.getByText('Serial number SN-9'))
  assert.ok(view.getByText('Pick-ups: 4'))
  assert.ok(view.getByText(/^Printed for /))
  assert.ok(view.getByText(/^Last filament: /))
  assert.ok(view.getByText('Attached: AMS A'))

  fireEvent.click(view.getByRole('button', { name: 'Pick up' }))
  assert.deepEqual(sent, [], 'nothing is sent before the confirmation')
  fireEvent.click((await view.findAllByRole('button', { name: 'Pick up' })).at(-1)!)
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(sent, [{ type: 'moveNozzleRackHotend', action: 'pick', address: 1 }])
})

test('a hotend the printer has not vouched for cannot be moved, and an H2C offers no such action', () => {
  const unknown = show('direct', [hotend({ nozzleId: 0, onRack: false, address: 0 }), hotend({ nozzleId: 1, address: 1 })], { readingCount: 0, job: 0 })
  fireEvent.click(unknown.view.getByRole('button', { name: /^Hotend 2,/ }))
  assert.equal((unknown.view.getByRole('button', { name: 'Pick up' }) as HTMLButtonElement).disabled, true)
  cleanup()

  const h2c = show('ab', [hotend({ nozzleId: 1, onRack: false }), hotend({ nozzleId: 2 })])
  assert.equal(h2c.view.queryByRole('button', { name: 'Pick up' }), null)
  assert.equal(h2c.view.queryByRole('button', { name: 'Put back' }), null)
})

test('a hotend change the rack reports can be stopped from the dialog, after a confirmation', async () => {
  const { view, sent } = show('direct', [vouched({ nozzleId: 0, onRack: false, address: 0 })], { status: 'pickHotend', job: 1 })
  // In the footer: on a phone the message about the change lies over the header while it runs.
  const footer = view.getByRole('button', { name: 'Rack actions' }).parentElement!
  assert.ok(footer.contains(view.getByRole('button', { name: 'Stop' })))
  fireEvent.click(view.getByRole('button', { name: 'Stop' }))
  assert.ok(await view.findByText('Stop the hotend change?'))
  assert.deepEqual(sent, [])
  fireEvent.click((await view.findAllByRole('button', { name: 'Stop' })).at(-1)!)
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(sent, [{ type: 'stopAmsFilamentChange' }])
})

test('an idle rack and an H2C offer no Stop', () => {
  const idle = show('direct', [vouched({ nozzleId: 0, onRack: false, address: 0 })], { job: 0 })
  assert.equal(idle.view.queryByRole('button', { name: 'Stop' }), null)
  cleanup()
  const h2c = show('ab', [hotend({ nozzleId: 1, onRack: false })], { status: 'pickHotend' }, 'H2C')
  assert.equal(h2c.view.queryByRole('button', { name: 'Stop' }), null)
})

test('a tool that is not a hotend is named for what it is', () => {
  const { view } = show('direct', [
    vouched({ nozzleId: 0, onRack: false, address: 0 }),
    vouched({ nozzleId: 1, address: 1, tool: 'cutter', diameter: null, typeCode: 'CA01', material: null, flow: null }),
    vouched({ nozzleId: 2, address: 2, tool: 'pen', typeCode: 'CE00', material: null, flow: null })
  ])
  assert.ok(view.getByRole('button', { name: /^Hotend 1, 0\.4 mm/ }))
  assert.ok(view.getByRole('button', { name: 'Cutter \u00b7 2' }))
  // The pen reports a size, which would make it look like a hotend.
  const pen = view.getByRole('button', { name: 'Pen \u00b7 3' })
  assert.equal(/mm/.test(pen.textContent ?? ''), false)
  fireEvent.click(pen)
  assert.ok(view.getByText('Pen \u00b7 3'))
})

test('loading spools is offered only to someone who may, and Stop to everyone here', () => {
  const { view } = show('direct', [vouched({ nozzleId: 0, onRack: false, address: 0 })], {}, 'H3C', false)
  fireEvent.click(view.getByRole('button', { name: 'Rack actions' }))
  assert.ok(view.getByText('Raise'))
  assert.equal(view.queryByText('Load spools'), null)
  assert.equal(view.queryByText('Unload spools'), null)
  cleanup()
  const moving = show('direct', [vouched({ nozzleId: 0, onRack: false, address: 0 })], { status: 'pickHotend', job: 1 }, 'H3C', false)
  assert.ok(moving.view.getByRole('button', { name: 'Stop' }))
})

test('an H3C rack that has not said it is at rest offers no movement', () => {
  const { view } = show('direct', [vouched({ nozzleId: 0, onRack: false, address: 0 })], { job: null })
  assert.equal((view.getByRole('button', { name: 'Rack actions' }) as HTMLButtonElement).disabled, true)
  assert.ok(view.getAllByText('Wait for the hotend rack to finish its current operation').length > 0)
})
