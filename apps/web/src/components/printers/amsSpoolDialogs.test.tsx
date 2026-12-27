import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import type { AmsBackupObstacle, PrinterCommand, PrinterStatus } from '@printstream/shared'
import { installJsdomGlobals } from '../../test-utils/jsdom'

const dom = installJsdomGlobals()

// Joy's Modal determines its host at import time, after jsdom is installed.
const React = (await import('react')).default
const { CssVarsProvider } = await import('@mui/joy/styles')
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query')
const { cleanup, fireEvent, render, waitFor } = await import('@testing-library/react')
const { PromptDialogProvider } = await import('../PromptDialogProvider')
const { AmsBackupSpoolsDialog } = await import('./AmsBackupSpoolsDialog')
const { ChangeSpoolsDialog } = await import('./ChangeSpoolsDialog')
const { listFilledAmsSlots } = await import('./amsSpoolChoices')

const originalFetch = globalThis.fetch

afterEach(() => { cleanup(); globalThis.fetch = originalFetch })
after(() => dom.window.close())

const slot = (index: number, filamentType: string | null) => ({ slot: index, filamentType, trayName: null, trayInfoIdx: filamentType ? 'GFA00' : null, color: '#FF0000', colors: [], active: false })
const hotend = (address: number) => ({ nozzleId: address, onRack: true, address, present: true, presenceReported: true, health: 'normal', filamentAtInlet: false, feedingSlot: null, boundAmsIds: address === 2 ? [0] : [] })
const status = {
  printerId: 'printer-1', online: true, stage: 'idle', externalSpools: [], filamentChange: { currentStepIndex: null, currentStepLabel: null, steps: [] }, nozzleRack: { layout: 'direct', status: 'idle', job: 0, readingCount: 0, nozzles: [0, 1, 2, 3, 4].map(hotend) },
  ams: [{ unitId: 32, type: 'ams-3h', slots: [slot(0, 'PLA'), slot(1, 'PLA'), slot(2, 'PETG'), slot(3, null), slot(4, 'PLA'), slot(5, 'PLA')] }],
  amsSettings: { canChooseBackups: true, autoRefill: true, backupGroups: [{ slots: [{ amsId: 32, slotId: 0 }, { amsId: 32, slotId: 1 }] }] }
} as unknown as PrinterStatus

/** Answers the dialog's two questions: what stands in the way of heading a group, and of following `main`. */
function answerBackupQuestions(obstacles: (main: string | null) => AmsBackupObstacle[] | null) {
  const asked: string[] = []
  globalThis.fetch = async (url) => {
    const { pathname, searchParams } = new URL(String(url), 'http://localhost')
    assert.equal(pathname, '/api/printers/printer-1/ams-backup-obstacles')
    const main = searchParams.get('slotId')
    asked.push(main ?? 'head')
    return Response.json({ obstacles: obstacles(main) })
  }
  return asked
}

function show(dialog: (onCommand: (command: PrinterCommand) => void) => React.ReactElement) {
  const sent: PrinterCommand[] = []
  // No garbage-collection timers: a pending one would keep the test process alive.
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } })
  const view = render(<QueryClientProvider client={client}><CssVarsProvider><PromptDialogProvider>{dialog((command) => sent.push(command))}</PromptDialogProvider></CssVarsProvider></QueryClientProvider>)
  return { sent, view }
}

const showBackups = (shown: PrinterStatus = status) =>
  show((onCommand) => <AmsBackupSpoolsDialog status={shown} submitting={false} onClose={() => {}} onCommand={onCommand} />)
const at = (slotId: number) => ({ amsId: 32, slotId })
const choice = (view: ReturnType<typeof show>['view'], name: RegExp) => view.findByRole('button', { name })

test('without the printer\'s word, a backup is any free spool of the same material', async () => {
  answerBackupQuestions(() => null)
  const { view, sent } = showBackups()
  fireEvent.click(view.getByRole('button', { name: 'Add a backup' }))
  const petg = await choice(view, /slot 3 · .*Another material/)
  assert.equal(petg.getAttribute('aria-disabled') === 'true' || petg.classList.contains('Mui-disabled'), true)
  assert.equal(view.queryByRole('button', { name: /slot 2 ·/ }), null, 'it is in the group already')
  fireEvent.click(await choice(view, /slot 5 · /))
  await waitFor(() => assert.deepEqual(sent, [{ type: 'addAmsBackup', main: at(1), backup: at(4) }]))
  assert.ok(view.getByText('Waiting for the printer...'), 'the list only changes once the printer reports it')
})

test('a new group is a spool, then its backup, with the printer\'s reasons against the others', async () => {
  const asked = answerBackupQuestions((main) => main === null
    ? [{ ...at(2), reason: 'not-loaded' }]
    : [{ ...at(5), reason: 'hotend-mismatch' }])
  const { view, sent } = showBackups()
  fireEvent.click(view.getByRole('button', { name: 'New group' }))
  assert.ok(await choice(view, /slot 1 · .*Already in a group/))
  assert.ok(await choice(view, /slot 3 · .*Not loaded/))
  fireEvent.click(await choice(view, /slot 5 · /))
  assert.ok(await view.findByText('Which spool takes over from AMS-3H slot 5?'))
  assert.ok(await choice(view, /slot 6 · .*Its hotend has another size or flow/))
  // The printer raised nothing against the PETG, and it knows better than we do.
  fireEvent.click(await choice(view, /slot 3 · /))
  await waitFor(() => assert.deepEqual(sent, [{ type: 'addAmsBackup', main: at(4), backup: at(2) }]))
  assert.deepEqual(asked, ['head', '4'])
})

test('a spool the printer warns about is only taken after a yes', async () => {
  answerBackupQuestions(() => [{ ...at(4), reason: 'visible-layers' }])
  const { view, sent } = showBackups()
  fireEvent.click(view.getByRole('button', { name: 'Add a backup' }))
  fireEvent.click(await choice(view, /slot 5 · .*visible layers/))
  fireEvent.click(await view.findByRole('button', { name: 'Cancel' }))
  assert.deepEqual(sent, [])
  fireEvent.click(await choice(view, /slot 5 · /))
  fireEvent.click(await view.findByRole('button', { name: 'Use anyway' }))
  await waitFor(() => assert.equal(sent.length, 1))
})

/** The same printer with these spools, and who added them. */
const withGroup = (...manual: Array<boolean | undefined>) => ({
  ...status,
  amsSettings: { ...status.amsSettings, backupGroups: [{ id: 'g1', slots: manual.map((value, index) => ({ ...at([0, 1, 4][index]!), ...(value === undefined ? {} : { manual: value }) })) }] }
}) as PrinterStatus

test('only a spool added by hand can leave its group, after a question', async () => {
  const { view, sent } = showBackups(withGroup(false, false, true))
  const remove = view.getAllByRole('button', { name: /^Remove AMS/ })
  assert.equal(remove.length, 1)
  fireEvent.click(remove[0]!)
  fireEvent.click(await view.findByRole('button', { name: 'Remove' }))
  await waitFor(() => assert.deepEqual(sent, [{ type: 'removeAmsBackup', spool: at(4) }]))
})

test('a group is reordered and reset with the commands the printer knows', async () => {
  const moves = async (name: RegExp) => {
    const { view, sent } = showBackups(withGroup(false, true, true))
    fireEvent.click(view.getByRole('button', { name }))
    cleanup()
    return sent
  }
  assert.deepEqual(await moves(/^Use .* slot 5 earlier/), [{ type: 'moveAmsBackup', spool: at(4), member: at(0), asFirst: false }])
  assert.deepEqual(await moves(/^Use .* slot 2 earlier/), [{ type: 'moveAmsBackup', spool: at(1), member: at(0), asFirst: true }])
  assert.deepEqual(await moves(/^Use .* slot 1 later/), [{ type: 'moveAmsBackup', spool: at(0), member: at(1), asFirst: false }])

  const { view, sent } = showBackups(withGroup(false, true, true))
  fireEvent.click(view.getByRole('button', { name: 'Remove spools added by hand' }))
  fireEvent.click(await view.findByRole('button', { name: 'Remove' }))
  await waitFor(() => assert.deepEqual(sent, [{ type: 'resetAmsBackups', groupId: 'g1' }]))
})

test('a printer that decides by itself only shows its groups', () => {
  const { view } = showBackups({ ...status, amsSettings: { ...status.amsSettings, canChooseBackups: false } } as PrinterStatus)
  assert.ok(view.getByText(/AMS-3H slot 1/))
  assert.deepEqual(view.getAllByRole('button').map((button) => button.textContent).filter(Boolean), ['Close'])
})

/** The spools to tick, without the "Select all" above them. */
const spoolBoxes = (view: ReturnType<typeof show>['view']) => view.getAllByRole('checkbox', { name: / · / })

test('only loaded spools are offered to unload', () => {
  const nothing = { ...status, nozzleRack: { ...status.nozzleRack!, nozzles: status.nozzleRack!.nozzles.map((slot) => ({ ...slot, filamentAtInlet: false })) } } as PrinterStatus
  const { view } = show((onCommand) => <ChangeSpoolsDialog action="unload" status={nothing} submitting={false} onClose={() => {}} onCommand={onCommand} />)
  assert.equal(view.queryByText(/No filament is loaded in the hotend/), null)
  assert.equal(view.queryByRole('checkbox', { name: /slot 1/ }), null)
})

test('as many spools as can go together are chosen at once', () => {
  // The holder of hotend 3, which built-in slot 3 feeds as well.
  const external = { ...status, externalSpools: [{ amsId: 253, nozzleId: 0, filamentType: 'PETG', trayName: null, trayInfoIdx: null, color: null, active: false }] } as unknown as PrinterStatus
  const { view, sent } = show((onCommand) => <ChangeSpoolsDialog action="load" status={external} submitting={false} onClose={() => {}} onCommand={onCommand} />)
  assert.ok(view.getByText(/^Ext-3 · PETG$/))
  const all = view.getByRole('checkbox', { name: 'Select all' })
  fireEvent.click(all)
  assert.equal((view.getByRole('checkbox', { name: /Ext-3/ }) as HTMLInputElement).checked, false, 'two spools cannot share a hotend')
  assert.ok(spoolBoxes(view).filter((box) => (box as HTMLInputElement).checked).length > 1)
  assert.equal(view.queryByText(/feed the same hotend/), null)
  fireEvent.click(all)
  assert.equal(spoolBoxes(view).filter((box) => (box as HTMLInputElement).checked).length, 0)
  assert.deepEqual(sent, [])
})

test('the chosen slots are loaded together', () => {
  const { view, sent } = show((onCommand) => <ChangeSpoolsDialog action="load" status={status} submitting={false} onClose={() => {}} onCommand={onCommand} />)
  const boxes = spoolBoxes(view)
  assert.equal(boxes.length, 5, 'the empty slot is not offered')
  fireEvent.click(boxes[0]!)
  fireEvent.click(boxes[2]!)
  fireEvent.click(view.getByRole('button', { name: 'Load 2 spools' }))
  assert.deepEqual(sent, [{ type: 'changeAmsSpools', action: 'load', slots: [{ amsId: 32, slotId: 0 }, { amsId: 32, slotId: 2 }] }])
})

test('a slot whose hotend is missing cannot be chosen, and two slots of one hotend cannot go together', () => {
  const attached = { ...status, ams: [...status.ams, { unitId: 0, type: 'ams', slots: [slot(0, 'PLA')] }] } as unknown as PrinterStatus
  const { view, sent } = show((onCommand) => <ChangeSpoolsDialog action="load" status={attached} submitting={false} onClose={() => {}} onCommand={onCommand} />)
  const boxes = spoolBoxes(view) as HTMLInputElement[]
  // Built-in slot 6 feeds a position the rack does not list.
  assert.equal(boxes[4]!.disabled, true)
  assert.ok(view.getByText('The printer does not report a hotend in that position'))

  // Built-in slot 3 and the AMS attached to hotend 3.
  fireEvent.click(boxes[2]!)
  fireEvent.click(boxes[5]!)
  assert.ok(view.getByText(/Two of these slots feed the same hotend/))
  assert.equal((view.getByRole('button', { name: 'Load 2 spools' }) as HTMLButtonElement).disabled, true)
  assert.deepEqual(sent, [])
})

test('a lone slot is sent as its own button sends it, heated for its filament', () => {
  // The command for several slots carries no temperature, and the server's stand-in is too cold for ABS.
  const abs = { ...status, ams: [{ unitId: 32, type: 'ams-3h', slots: [{ ...slot(0, 'ABS'), trayInfoIdx: null }] }] } as unknown as PrinterStatus
  const { view, sent } = show((onCommand) => <ChangeSpoolsDialog action="load" status={abs} submitting={false} onClose={() => {}} onCommand={onCommand} />)
  fireEvent.click(spoolBoxes(view)[0]!)
  fireEvent.click(view.getByRole('button', { name: /^Load/ }))

  const [command] = sent
  assert.ok(command?.type === 'loadAmsFilament')
  assert.deepEqual([command.amsId, command.slotId], [32, 0])
  assert.ok(command.nozzleTemp >= 240, `${command.nozzleTemp}`)
})

test('slots that are already loaded are one line, not a row each', () => {
  const loadedFrom = (addresses: number[]) => ({ ...status, nozzleRack: { ...status.nozzleRack, nozzles: [0, 1, 2, 3, 4, 5].map((address) => (
    addresses.includes(address) ? { ...hotend(address), filamentAtInlet: true, feedingSlot: { amsId: 32, slotId: address } } : hotend(address)
  )) } }) as unknown as PrinterStatus
  const show1 = show((onCommand) => <ChangeSpoolsDialog action="load" status={loadedFrom([0, 1, 4])} submitting={false} onClose={() => {}} onCommand={onCommand} />).view
  assert.equal(spoolBoxes(show1).length, 2)
  assert.ok(show1.getByText('3 other slots are already loaded.'))
  assert.equal(show1.queryByText(/Selected filament source/), null)

  cleanup()
  const show2 = show((onCommand) => <ChangeSpoolsDialog action="load" status={loadedFrom([0, 1, 2, 4, 5])} submitting={false} onClose={() => {}} onCommand={onCommand} />).view
  assert.equal(show2.queryAllByRole('checkbox').length, 0)
  assert.ok(show2.getByText('Every spool is already loaded.'))
})

test('a reason that stops every slot is given once', () => {
  const moving = { ...status, nozzleRack: { ...status.nozzleRack, job: 1 } } as unknown as PrinterStatus
  const { view } = show((onCommand) => <ChangeSpoolsDialog action="load" status={moving} submitting={false} onClose={() => {}} onCommand={onCommand} />)
  assert.ok((spoolBoxes(view) as HTMLInputElement[]).every((box) => box.disabled))
  assert.equal(view.getAllByText('Wait for the hotend rack to finish its current operation').length, 1)

  // A reason about the hotend itself belongs to its slot, also when every slot has it.
  cleanup()
  const unconfirmed = { ...status, nozzleRack: { ...status.nozzleRack, nozzles: status.nozzleRack!.nozzles.map((entry) => ({ ...entry, health: 'unknown' })) } } as unknown as PrinterStatus
  const each = show((onCommand) => <ChangeSpoolsDialog action="load" status={unconfirmed} submitting={false} onClose={() => {}} onCommand={onCommand} />).view
  assert.ok(each.getAllByText(/has not confirmed that this hotend/).length > 1)
})

test('a slot set by hand is listed by its preset\'s product line, not only its type', () => {
  assert.equal(listFilledAmsSlots(status)[0]!.material, 'PLA Basic')
  const named = { ...status, ams: [{ ...status.ams[0]!, slots: [{ ...status.ams[0]!.slots[0]!, trayName: 'PLA Silk' }] }] }
  assert.equal(listFilledAmsSlots(named)[0]!.material, 'PLA Silk')
})
