/**
 * A nozzle rack has one external spool holder per hotend and may report only some of them. Two
 * reported holders (hotends 1 and 9) used to be numbered 1 and 2 like a dual-nozzle printer's pair.
 */
import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import type { ExternalSpool } from '@printstream/shared'
import { installJsdomGlobals } from '../../test-utils/jsdom'

const dom = installJsdomGlobals()

const React = (await import('react')).default
const { CssVarsProvider } = await import('@mui/joy/styles')
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query')
const { cleanup, render } = await import('@testing-library/react')
const { PrinterCardAmsGrid } = await import('./PrinterCardAmsGrid')

afterEach(() => cleanup())
after(() => dom.window.close())

const holder = (amsId: number) => ({
  amsId, nozzleId: null, trayName: null, filamentType: null, color: null, colors: [], remainPercent: null, active: false,
  trayInfoIdx: null, caliIdx: null, trayUuid: null, k: null
}) as unknown as ExternalSpool

function showHolders(printerModel: string) {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <CssVarsProvider>
        <PrinterCardAmsGrid
          amsUnits={[]}
          amsGridColumns={4}
          externalSpools={[holder(255), holder(247)]}
          showExternalSpools
          cardsPerRow={1}
          submitting={false}
          printerId="printer-1"
          printerModel={printerModel}
        />
      </CssVarsProvider>
    </QueryClientProvider>
  )
}

test('two holders reported by a rack carry their hotend numbers', () => {
  const view = showHolders('H3C')
  assert.ok(view.getByText('1'))
  assert.ok(view.getByText('9'))
  assert.equal(view.queryByText('2'), null)
})

test('two holders on a dual-nozzle printer stay left and right', () => {
  const view = showHolders('H2D')
  assert.equal(view.queryByText('9'), null)
})
