import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import type { AmsUnit, PrinterCommand } from '@printstream/shared'
import { installJsdomGlobals } from '../../test-utils/jsdom'

const dom = installJsdomGlobals()

// Joy's Modal determines its host at import time, after jsdom is installed.
const React = (await import('react')).default
const { CssVarsProvider } = await import('@mui/joy/styles')
const { cleanup, fireEvent, render } = await import('@testing-library/react')
const { AmsDryingModal } = await import('./AmsDryingModal')

afterEach(cleanup)
after(() => dom.window.close())

const slot = (index: number, filamentType: string, usedByPrint?: boolean) => ({ slot: index, filamentType, occupied: true, ...(usedByPrint === undefined ? {} : { usedByPrint }) })
const unit = (over: Partial<AmsUnit> = {}): AmsUnit => ({
  unitId: 32, type: 'ams-3h', nozzleId: 0, supportDrying: true, dryingZoneId: 1, dryingSlots: [7, 8], dryingActive: false, dryingPhase: 'idle',
  slots: [slot(0, 'PLA'), slot(7, 'PETG'), slot(8, 'PETG')], ...over
} as unknown as AmsUnit)

function show(dried: AmsUnit, over: { printing?: boolean; onUnload?: () => void } = {}) {
  const sent: PrinterCommand[] = []
  const view = render(
    <CssVarsProvider>
      <AmsDryingModal printerName="H3C" unit={dried} printing={false} submitting={false} onClose={() => {}} onStart={(command) => sent.push(command)} onStop={() => {}} {...over} />
    </CssVarsProvider>
  )
  return { view, sent }
}

test('the form suggests the figures of the dried slots and says to pull the filament out first', () => {
  const { view, sent } = show(unit())
  assert.ok(view.getByText(/Pull the filament end out/))
  assert.equal(view.queryByText(/spool can then also rotate/), null)
  assert.ok(view.getByText('1 to 72 hours'))
  fireEvent.click(view.getByRole('button', { name: 'Start drying' }))
  assert.deepEqual(sent.map((command) => command.type === 'startAmsDrying' && [command.filamentType, command.temperature, command.durationHours, command.rotateTray, command.acknowledgeRisks]), [['PETG', 65, 12, false, false]])
})

test('drying hotter than the running print allows is warned about, not refused', () => {
  const { view } = show(unit({ slots: [slot(7, 'PVA', true)] as AmsUnit['slots'] }), { printing: true })
  assert.equal(view.queryByText(/running print uses this AMS/), null, 'the suggestion itself is fine')
  fireEvent.change(view.getByLabelText('Temperature'), { target: { value: '75' } })
  assert.ok(view.getByText('The running print uses this AMS. Drying above 70 °C may affect print quality.'))
  assert.equal((view.getByRole('button', { name: 'Start drying' }) as HTMLButtonElement).disabled, false)
})

test('the too hot warning names what is loaded, whichever material is chosen', () => {
  const { view } = show(unit())
  fireEvent.click(view.getByRole('combobox', { name: 'Material type' }))
  fireEvent.click(view.getByRole('option', { name: 'PPA' }))
  assert.ok(view.getByText('This AMS may not dry this material completely.'))
  assert.ok(view.getByText('85 °C is too hot for the filament now in this AMS'))
  assert.ok(view.getByText('Slot 8, PETG: safe up to 70 °C'))
})

test('filament in the outlet can be unloaded from here', () => {
  let unloads = 0
  const { view } = show(unit({ dryingBlockedReasons: ['filamentAtOutlet'] }), { onUnload: () => { unloads += 1 } })
  assert.equal(view.queryByText(/ready for a new drying cycle/), null)
  fireEvent.click(view.getByRole('button', { name: 'Unload filament' }))
  assert.equal(unloads, 1)
})
