/**
 * Saving a slot must not touch the printer-status cache. Live updates fill it, and most of its
 * subscribers (this dialog's own lookup included) have no request behind them, so refreshing it
 * replaced every printer's status with an empty map: the print dialog behind the editor then showed
 * the whole fleet offline and lost the tray that had just been set up.
 */
import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import type { AmsSlot, AmsUnit, PrinterStatus } from '@printstream/shared'
import { installJsdomGlobals } from '../../test-utils/jsdom'
import { readCurrentWorkspaceScopeKey, workspaceQueryKeys } from '../../lib/workspaceScope'

const dom = installJsdomGlobals({ url: 'http://localhost/workspaces/test/library' })

// Joy's Modal determines its host at import time, after jsdom is installed.
const React = (await import('react')).default
const { CssVarsProvider } = await import('@mui/joy/styles')
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query')
const { cleanup, fireEvent, render, waitFor } = await import('@testing-library/react')
const { AmsSlotEditModal } = await import('./AmsSlotEditModal')
const originalFetch = globalThis.fetch

afterEach(() => { cleanup(); globalThis.fetch = originalFetch })
after(() => dom.window.close())

test('saving a slot sends the command and keeps every printer\'s live status', async () => {
  const slot = { slot: 3, filamentType: 'PLA', trayInfoIdx: 'GFL99', color: '#112233', colors: [], occupied: true } as unknown as AmsSlot
  const unit = { unitId: 0, slots: [slot] } as unknown as AmsUnit
  const filamentChange = { currentStepLabel: null, currentStepIndex: null }
  const status = { printerId: 'printer-1', online: true, stage: 'idle', filamentChange, hmsErrors: [], ams: [unit], externalSpools: [], nozzles: [] } as unknown as PrinterStatus
  const other = { printerId: 'printer-2', online: true, stage: 'idle', filamentChange, hmsErrors: [], ams: [], externalSpools: [], nozzles: [] } as unknown as PrinterStatus
  const statuses = { 'printer-1': status, 'printer-2': other }

  // No garbage-collection timers: a pending one would keep the test process alive.
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false }, mutations: { gcTime: Infinity } } })
  const statusKey = workspaceQueryKeys.printerStatus(readCurrentWorkspaceScopeKey())
  client.setQueryData(statusKey, statuses)

  const commands: string[] = []
  globalThis.fetch = async (url, options) => {
    const { pathname } = new URL(String(url), 'http://localhost')
    if (options?.method === 'POST' && pathname === '/api/printers/printer-1/command') {
      commands.push((JSON.parse(String(options.body)) as { type: string }).type)
      return new Response(null, { status: 202 })
    }
    if (pathname.endsWith('/pressure-advance-profiles')) return Response.json({ profiles: [] })
    // Sign-in state and plugins are irrelevant here: refusing them leaves the plugin slots empty.
    return Response.json({ error: 'Not found' }, { status: 404 })
  }

  let closed = 0
  const view = render(
    <QueryClientProvider client={client}>
      <CssVarsProvider>
        <AmsSlotEditModal
          printerId="printer-1"
          printerModel="X1C"
          status={status}
          unit={unit}
          slot={slot}
          defaultNozzleTemp={220}
          rescanActive={false}
          onClose={() => { closed += 1 }}
        />
      </CssVarsProvider>
    </QueryClientProvider>
  )

  fireEvent.click(view.getByRole('button', { name: 'Save' }))
  await waitFor(() => assert.equal(closed, 1))

  assert.ok(commands.includes('setAmsSlot'), `commands sent: ${commands.join(', ')}`)
  assert.deepEqual(client.getQueryData(statusKey), statuses)
  client.clear()
})
