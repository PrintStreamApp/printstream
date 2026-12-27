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
const { PromptDialogProvider } = await import('../PromptDialogProvider')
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
        <PromptDialogProvider>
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
        </PromptDialogProvider>
      </CssVarsProvider>
    </QueryClientProvider>
  )

  fireEvent.click(view.getByRole('button', { name: 'Save' }))
  await waitFor(() => assert.equal(closed, 1))

  assert.ok(commands.includes('setAmsSlot'), `commands sent: ${commands.join(', ')}`)
  assert.deepEqual(client.getQueryData(statusKey), statuses)
  client.clear()
})

test('an H3C slot whose hotend the printer has not named asks for no pressure advance profiles', async () => {
  const slot = { slot: 1, filamentType: 'PLA', trayInfoIdx: 'GFL99', color: '#112233', colors: [], occupied: true } as unknown as AmsSlot
  // An ordinary AMS beside the rack: no hotend lists it, so there is no nozzle to file a profile under.
  const attached = { unitId: 0, type: 'ams', slots: [slot] } as unknown as AmsUnit
  // The built-in AMS: slot 2 feeds hotend 2, which is known.
  const builtIn = { unitId: 32, type: 'ams-3h', slots: [slot] } as unknown as AmsUnit
  const hotend = { nozzleId: 1, onRack: true, address: 1, present: true, diameter: '0.4', typeCode: 'HS01' }
  const status = {
    printerId: 'printer-1', online: true, stage: 'idle', filamentChange: { currentStepLabel: null, currentStepIndex: null },
    hmsErrors: [], ams: [attached, builtIn], externalSpools: [], nozzles: [], nozzleRack: { layout: 'direct', nozzles: [hotend] }
  } as unknown as PrinterStatus

  const profileRequests: string[] = []
  globalThis.fetch = async (url) => {
    const { pathname, searchParams } = new URL(String(url), 'http://localhost')
    if (pathname.endsWith('/pressure-advance-profiles')) {
      profileRequests.push(searchParams.get('amsId') ?? '')
      return Response.json({ profiles: [] })
    }
    return Response.json({ error: 'Not found' }, { status: 404 })
  }

  for (const unit of [attached, builtIn]) {
    const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false }, mutations: { gcTime: Infinity } } })
    render(
      <QueryClientProvider client={client}>
        <CssVarsProvider>
          <PromptDialogProvider>
            <AmsSlotEditModal printerId="printer-1" printerModel="H3C" status={status} unit={unit} slot={slot} defaultNozzleTemp={220} rescanActive={false} onClose={() => {}} />
          </PromptDialogProvider>
        </CssVarsProvider>
      </QueryClientProvider>
    )
  }

  await waitFor(() => assert.deepEqual(profileRequests, ['32']))
})

test('a new pressure advance profile has a labelled field for its name and one for its K value', async () => {
  const slot = { slot: 0, filamentType: 'PLA', trayInfoIdx: 'GFA00', color: '#112233', colors: [], occupied: true } as unknown as AmsSlot
  const unit = { unitId: 0, slots: [slot] } as unknown as AmsUnit
  const status = { printerId: 'printer-1', online: true, stage: 'idle', filamentChange: { currentStepLabel: null, currentStepIndex: null }, hmsErrors: [], ams: [unit], externalSpools: [], nozzles: [] } as unknown as PrinterStatus
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false }, mutations: { gcTime: Infinity } } })
  globalThis.fetch = async (url) => String(url).includes('/pressure-advance-profiles')
    ? Response.json({ profiles: [] })
    : Response.json({ error: 'Not found' }, { status: 404 })

  const view = render(
    <QueryClientProvider client={client}>
      <CssVarsProvider>
        <PromptDialogProvider>
          <AmsSlotEditModal printerId="printer-1" printerModel="X1C" status={status} unit={unit} slot={slot} defaultNozzleTemp={220} rescanActive={false} onClose={() => {}} />
        </PromptDialogProvider>
      </CssVarsProvider>
    </QueryClientProvider>
  )
  fireEvent.click(view.getByRole('button', { name: 'Pressure advance & calibration\u2026' }))
  fireEvent.click(await view.findByRole('button', { name: 'New' }))

  assert.equal(view.getByLabelText('Profile name').getAttribute('placeholder'), 'Custom profile name')
  assert.equal(view.getByLabelText('K value').getAttribute('type'), 'number')
  // This dialog has no Save of its own, so it names the one that stores the profile.
  assert.ok(view.getByText('Use Save in the filament dialog to create this profile and apply it.'))
  client.clear()
})

test('a slot whose profile the printer does not list says so, and can still be saved without changing it', async () => {
  const slot = { slot: 3, filamentType: 'PLA', trayInfoIdx: 'GFL99', color: '#112233', colors: [], occupied: true, caliIdx: 77 } as unknown as AmsSlot
  const unit = { unitId: 0, slots: [slot] } as unknown as AmsUnit
  const status = {
    printerId: 'printer-1', online: true, stage: 'idle', filamentChange: { currentStepLabel: null, currentStepIndex: null },
    hmsErrors: [], ams: [unit], externalSpools: [], nozzles: []
  } as unknown as PrinterStatus
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false }, mutations: { gcTime: Infinity } } })

  const commands: string[] = []
  globalThis.fetch = async (url, options) => {
    const { pathname } = new URL(String(url), 'http://localhost')
    if (options?.method === 'POST' && pathname === '/api/printers/printer-1/command') {
      commands.push((JSON.parse(String(options.body)) as { type: string }).type)
      return new Response(null, { status: 202 })
    }
    if (pathname.endsWith('/pressure-advance-profiles')) return Response.json({ profiles: [] })
    return Response.json({ error: 'Not found' }, { status: 404 })
  }

  let closed = 0
  const view = render(
    <QueryClientProvider client={client}>
      <CssVarsProvider>
        <PromptDialogProvider>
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
        </PromptDialogProvider>
      </CssVarsProvider>
    </QueryClientProvider>
  )

  fireEvent.click(view.getByRole('button', { name: /Pressure advance/ }))
  await view.findByText('Profile 77 (not in the list)')

  fireEvent.click(view.getByRole('button', { name: 'Save', hidden: true }))
  await waitFor(() => assert.equal(closed, 1))
  assert.deepEqual(commands, ['setAmsSlot'])
  client.clear()
})

/**
 * The slot dialog on a pretend printer that stores profiles: it opens on profile 5 of two, and the
 * commands it is sent change the list the way a printer would.
 */
function renderProfileDialog() {
  const slot = { slot: 0, filamentType: 'PLA', trayInfoIdx: 'GFA00', color: '#112233', colors: [], occupied: true, caliIdx: 5, k: 0.03 } as unknown as AmsSlot
  const unit = { unitId: 0, slots: [slot] } as unknown as AmsUnit
  const status = {
    printerId: 'printer-1', online: true, stage: 'idle', filamentChange: { currentStepLabel: null, currentStepIndex: null },
    hmsErrors: [], ams: [unit], externalSpools: [], nozzles: []
  } as unknown as PrinterStatus
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false }, mutations: { gcTime: Infinity } } })
  const stored = (caliIdx: number, name: string, kValue: number) => ({
    caliIdx, name, kValue, filamentId: 'GFA00', settingId: '', nCoef: 1, nozzleDiameter: '0.4', confidence: 0, nozzleId: 'HH00-0.4'
  })
  let profiles = [stored(3, 'Old one', 0.02), stored(5, 'Mine', 0.03)]
  const commands: Array<Record<string, unknown>> = []
  globalThis.fetch = async (url, options) => {
    const { pathname } = new URL(String(url), 'http://localhost')
    if (options?.method === 'POST' && pathname === '/api/printers/printer-1/command') {
      const command = JSON.parse(String(options.body)) as { type: string; caliIdx: number; profileName: string; kValue: number; replaces?: { caliIdx: number } }
      if (command.type !== 'setAmsSlot') commands.push(command)
      if (command.type === 'createAmsPressureAdvanceProfile') {
        const caliIdx = command.replaces?.caliIdx ?? 6
        profiles = [...profiles.filter((profile) => profile.caliIdx !== caliIdx), stored(caliIdx, command.profileName, command.kValue)]
      }
      if (command.type === 'deleteAmsPressureAdvanceProfile') profiles = profiles.filter((profile) => profile.caliIdx !== command.caliIdx)
      return new Response(null, { status: 202 })
    }
    if (pathname.endsWith('/pressure-advance-profiles')) return Response.json({ profiles })
    return Response.json({ error: 'Not found' }, { status: 404 })
  }

  let closed = 0
  const view = render(
    <QueryClientProvider client={client}>
      <CssVarsProvider>
        <PromptDialogProvider>
          <AmsSlotEditModal printerId="printer-1" printerModel="X1C" status={status} unit={unit} slot={slot} defaultNozzleTemp={220} rescanActive={false} onClose={() => { closed += 1 }} />
        </PromptDialogProvider>
      </CssVarsProvider>
    </QueryClientProvider>
  )
  const press = (name: string | RegExp) => fireEvent.click(view.getByRole('button', { name, hidden: true }))
  const type = (label: string, value: string) => fireEvent.change(view.getByLabelText(label), { target: { value } })
  /** Answer the question on screen, once it is up. */
  const answer = async (name: 'Discard changes' | 'Keep editing') => {
    await view.findByText('Discard unsaved changes?')
    press(name)
    await waitFor(() => assert.equal(view.queryByText('Discard unsaved changes?'), null))
  }
  return { view, commands, press, type, answer, client, closed: () => closed }
}

test('editing a profile changes it in place, so other slots that use it keep it', async () => {
  const { view, commands, press, type, client, closed } = renderProfileDialog()
  press(/Pressure advance/)
  await view.findByText('Mine \u00b7 K 0.030')
  press('Edit')

  type('Profile name', 'Old one')
  assert.ok(view.getByText('Another profile already has this name.'))
  assert.equal(view.getByRole('button', { name: 'Save', hidden: true }).hasAttribute('disabled'), true)

  type('Profile name', 'Mine')
  type('K value', '0.035')
  press('Save')
  await waitFor(() => assert.equal(closed(), 1))
  assert.deepEqual(commands.map((command) => command.type), ['createAmsPressureAdvanceProfile', 'selectAmsPressureAdvanceProfile'])
  assert.deepEqual(commands[0]!.replaces, { caliIdx: 5, nozzleId: 'HH00-0.4', nCoef: 1 })
  assert.equal(commands[1]!.caliIdx, 5)
  client.clear()
})

test('deleting a profile asks first', async () => {
  const { view, commands, press, client } = renderProfileDialog()
  press(/Pressure advance/)
  await view.findByText('Mine \u00b7 K 0.030')

  press('Delete')
  await view.findByText('Delete this profile?')
  assert.equal(commands.length, 0)
  press('Delete profile')
  await waitFor(() => assert.equal(commands.length, 1))
  assert.deepEqual([commands[0]!.type, commands[0]!.caliIdx], ['deleteAmsPressureAdvanceProfile', 5])
  client.clear()
})

test('a new profile is stored and used, and replaces one of the same name only after a question', async () => {
  const { view, commands, press, type, client, closed } = renderProfileDialog()
  press(/Pressure advance/)
  await view.findByText('Mine \u00b7 K 0.030')
  press('New')
  type('K value', '')
  assert.ok(view.getByText('The pressure advance profile needs a valid name and K value before you can save.'))
  assert.equal(view.getByRole('button', { name: 'Done' }).hasAttribute('disabled'), true)

  type('Profile name', 'Old one')
  type('K value', '0.025')
  press('Save')
  await view.findByText('Replace the stored profile?')
  assert.equal(commands.length, 0)
  press('Replace profile')
  await waitFor(() => assert.equal(closed(), 1))
  assert.equal((commands[0]!.replaces as { caliIdx: number }).caliIdx, 3)
  assert.equal(commands[1]!.caliIdx, 3)
  client.clear()
})

test('the slot dialog asks before it throws away a change, and not when there is none', async () => {
  const { view, press, answer, client, closed } = renderProfileDialog()
  press('Cancel')
  await waitFor(() => assert.equal(closed(), 1))

  fireEvent.change(view.getByLabelText('Color hex'), { target: { value: '#445566' } })
  press('Cancel')
  await answer('Keep editing')
  assert.equal(closed(), 1)

  // Rescanning closes the dialog too, so it asks as well.
  press('Rescan')
  await answer('Keep editing')
  assert.equal(closed(), 1)

  // Typing the old value back leaves nothing to lose.
  fireEvent.change(view.getByLabelText('Color hex'), { target: { value: '#112233' } })
  press('Cancel')
  await waitFor(() => assert.equal(closed(), 2))

  fireEvent.change(view.getByLabelText('Color hex'), { target: { value: '#445566' } })
  press('Cancel')
  await answer('Discard changes')
  await waitFor(() => assert.equal(closed(), 3))
  client.clear()
})

test('leaving the pressure advance window asks before dropping a typed profile, and Done keeps it', async () => {
  const { view, commands, press, type, answer, client, closed } = renderProfileDialog()
  const profileWindow = () => view.queryByText('Selected profile')
  press(/Pressure advance/)
  await view.findByText('Mine \u00b7 K 0.030')

  // An editor nothing was typed in is not a change.
  press('New')
  assert.equal(view.queryByRole('button', { name: 'Done' }), null)
  fireEvent.keyDown(view.getByLabelText('Profile name'), { key: 'Escape' })
  await waitFor(() => assert.equal(profileWindow(), null))

  press(/Pressure advance/)
  press('New')
  type('Profile name', 'Throwaway')
  type('K value', '0.025')
  fireEvent.keyDown(view.getByLabelText('Profile name'), { key: 'Escape' })
  await answer('Keep editing')
  assert.equal((view.getByLabelText('Profile name') as HTMLInputElement).value, 'Throwaway')
  fireEvent.keyDown(view.getByLabelText('Profile name'), { key: 'Escape' })
  await answer('Discard changes')
  await waitFor(() => assert.equal(profileWindow(), null))
  assert.equal(view.queryByText(/Save also stores/), null)

  press(/Pressure advance/)
  press('New')
  type('Profile name', 'Throwaway')
  type('K value', '0.025')
  press('Done')
  await waitFor(() => assert.equal(profileWindow(), null))
  assert.ok(view.getByText(/Save also stores the profile "Throwaway"/))

  // The kept profile is still unsaved, so the slot dialog asks too.
  press('Cancel')
  await answer('Keep editing')
  assert.equal(closed(), 0)
  assert.equal(commands.length, 0)
  client.clear()
})
