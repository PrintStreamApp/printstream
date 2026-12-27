import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import type { CalibrationResult, PrinterNozzleFlow } from '@printstream/shared'
import { installJsdomGlobals } from '../../test-utils/jsdom'

const dom = installJsdomGlobals()

const React = (await import('react')).default
const { CssVarsProvider } = await import('@mui/joy/styles')
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query')
const { cleanup, fireEvent, render } = await import('@testing-library/react')
const { CalibratedFlowChip } = await import('./CalibratedFlowChip')
const { calibrationKeys } = await import('./api')

afterEach(() => cleanup())
after(() => dom.window.close())

const saved = (nozzleFlow: PrinterNozzleFlow | null, over: object = {}) => ({
  id: `r-${nozzleFlow}`, kind: 'pressureAdvance', value: 0.021, scope: 'identity', spoolId: null, brand: 'Bambu', filamentType: 'PLA',
  materialSubtype: null, colorName: null, printerModel: 'H3C', nozzleDiameter: '0.4', nozzleFlow, runId: null,
  createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', ...over
}) as CalibrationResult

/** Renders the chip for one material; `applied` is the last settings it contributed. */
function show(results: CalibrationResult[], nozzleFlow: PrinterNozzleFlow | null, nozzleDiameter = '0.4') {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false, staleTime: Infinity } } })
  client.setQueryData(calibrationKeys.results, results)
  const applied: Array<Record<string, unknown> | null> = []
  const onSettingsChange = (_id: number, _source: string, overrides: Record<string, unknown> | null) => applied.push(overrides)
  const filament = { spoolId: null, brand: 'Bambu', filamentType: 'PLA', materialSubtype: null, colorName: null }
  const view = render(
    <QueryClientProvider client={client}>
      <CssVarsProvider>
        <CalibratedFlowChip projectFilamentId={1} printerModel="H3C" printerId={null} nozzleDiameter={nozzleDiameter} nozzleFlow={nozzleFlow}
          filament={filament} explicitSettings={{}} onSettingsChange={onSettingsChange} />
      </CssVarsProvider>
    </QueryClientProvider>
  )
  return { view, applied: () => applied.at(-1) ?? null }
}

test('a value for one flow type applies when that type prints the material', () => {
  const { view, applied } = show([saved('standard')], 'standard')
  assert.equal(applied()?.pressure_advance, '0.021')
  assert.ok(view.getByRole('button', { name: /Saved calibrations for material 1: 1 of 1/ }))
})

test('when the flow type is uncertain the value is not applied, and the chip says why', () => {
  const { view, applied } = show([saved('standard')], null)
  assert.equal(applied(), null)
  fireEvent.click(view.getByRole('button', { name: 'Saved calibration not used' }))
  assert.ok(view.getByText(/not certain which one will print this material/))
  assert.equal(view.queryAllByRole('menuitemradio').length, 0, 'it cannot be picked either')
})

test('a value for any flow type still applies beside one that has to wait', () => {
  const { applied } = show([saved('standard'), saved(null, { value: 0.03 })], null)
  assert.equal(applied()?.pressure_advance, '0.03')
})

test('a value for another size, or a known other flow type, leaves no chip', () => {
  assert.equal(show([saved('standard')], null, '0.6').view.queryByRole('button'), null)
  cleanup()
  assert.equal(show([saved('standard')], 'high').view.queryByRole('button'), null)
})
