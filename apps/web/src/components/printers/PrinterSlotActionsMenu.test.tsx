/**
 * The slot menu must open above the print dialog. A Joy `Menu` is portalled to the body, outside the
 * dialog, so it does not inherit the raised layer a dialog gives its own popups and by default lands
 * on the lower popup layer: open in the page, but hidden behind the dialog.
 */
import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import type { AmsSlot, AmsUnit, PrinterStatus } from '@printstream/shared'
import { installJsdomGlobals } from '../../test-utils/jsdom'

const dom = installJsdomGlobals()

// Joy's Modal determines its host at import time, after jsdom is installed.
const React = (await import('react')).default
const { Modal, ModalDialog } = await import('@mui/joy')
const { CssVarsProvider } = await import('@mui/joy/styles')
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query')
const { cleanup, fireEvent, render } = await import('@testing-library/react')
const { PrinterSlotActionsMenu } = await import('./PrinterSlotActionsMenu')

afterEach(() => cleanup())
after(() => dom.window.close())

/**
 * An element's stacking layer as a number. jsdom leaves `var(--x, fallback)` unresolved, so this
 * looks the variable up on the element and its ancestors, as a browser does, then uses the fallback.
 */
function stackingLayer(element: Element): number {
  let value = dom.window.getComputedStyle(element).zIndex.trim()

  for (let match = /^var\((--[\w-]+)\s*(?:,\s*(.*))?\)$/.exec(value); match; match = /^var\((--[\w-]+)\s*(?:,\s*(.*))?\)$/.exec(value)) {
    const [, name = '', fallback = ''] = match
    let inherited = ''
    for (let node: Element | null = element; node && !inherited; node = node.parentElement) {
      inherited = dom.window.getComputedStyle(node).getPropertyValue(name).trim()
    }
    value = (inherited || fallback).trim()
  }

  assert.match(value, /^\d+$/, `z-index resolves to a number, got "${value}"`)
  return Number(value)
}

test('the slot menu opens above the dialog that holds it', async () => {
  const slot = { slot: 0, filamentType: 'PLA', color: '#FFFFFF', colors: [] } as unknown as AmsSlot
  const unit = { unitId: 0, slots: [slot] } as unknown as AmsUnit
  const status = { ams: [unit], externalSpools: [], nozzles: [] } as unknown as PrinterStatus

  // No garbage-collection timers: a pending one would keep the test process alive.
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity }, mutations: { gcTime: Infinity } } })

  const view = render(
    <QueryClientProvider client={client}>
      <CssVarsProvider>
        <Modal open data-testid="dialog-layer">
          <ModalDialog>
            <PrinterSlotActionsMenu
              printer={{ id: 'printer-1', model: 'X1C' }}
              status={status}
              target={{ kind: 'ams', unit, slot }}
              onEdit={() => {}}
            />
          </ModalDialog>
        </Modal>
      </CssVarsProvider>
    </QueryClientProvider>
  )

  fireEvent.click(view.getByRole('button', { name: 'Slot actions' }))
  const menu = await view.findByRole('menu')
  const dialogLayer = view.getByTestId('dialog-layer')

  // The portal is what makes the explicit layer necessary; without it the menu would inherit one.
  assert.equal(dialogLayer.contains(menu), false)
  assert.ok(stackingLayer(menu) > stackingLayer(dialogLayer), `expected the menu (${stackingLayer(menu)}) above the dialog (${stackingLayer(dialogLayer)})`)
})
