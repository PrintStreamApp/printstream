import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { LibraryFile, Printer, PrinterStatus } from '@printstream/shared'
import { installJsdomGlobals } from '../../test-utils/jsdom'

const dom = installJsdomGlobals()

// ScrollableDialogBody measures overflow via rAF, which jsdom does not provide.
const animationFrameWindow = dom.window as unknown as {
  requestAnimationFrame: (callback: () => void) => number
  cancelAnimationFrame: (handle: number) => void
}
animationFrameWindow.requestAnimationFrame = (callback) => dom.window.setTimeout(callback, 0) as unknown as number
animationFrameWindow.cancelAnimationFrame = (handle) => dom.window.clearTimeout(handle)

const React = (await import('react')).default
const { cleanup, render, screen } = await import('@testing-library/react')
const { PromptDialogProvider } = await import('../PromptDialogProvider')
const { readCurrentWorkspaceScopeKey, workspaceQueryKeys } = await import('../../lib/workspaceScope')
const { PrintModal } = await import('./PrintModal')

afterEach(() => { cleanup() })
after(() => { dom.window.close() })

/** Open the dialog the way a re-print from history does, on a printer of the given model. */
function openReprint(model: Printer['model'], bedLevel: 'on' | 'off' | 'auto') {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, enabled: false } }
  })
  // The dialog only keeps a printer selected while it is online and free.
  queryClient.setQueryData(workspaceQueryKeys.printerStatus(readCurrentWorkspaceScopeKey()), {
    'printer-1': {
      printerId: 'printer-1', online: true, stage: 'idle', ams: [], externalSpools: [], nozzles: [], hmsErrors: [],
      filamentChange: { currentStepLabel: null, currentStepIndex: null },
      amsSettings: { autoRefill: null }, printOptions: { firstLayerInspection: { supported: false, enabled: null } }
    } as unknown as PrinterStatus
  })
  render(
    <QueryClientProvider client={queryClient}>
      <PromptDialogProvider>
        <PrintModal
          file={{ id: 'file-1', name: 'tag.gcode.3mf', compatiblePrinterModels: [model] } as unknown as LibraryFile}
          printers={[{ id: 'printer-1', name: 'Workshop', model, currentNozzleDiameters: [] } as unknown as Printer]}
          defaultPrinterId="printer-1"
          lockPrinterSelection
          defaultPrintOptions={{ bedLevel }}
          onClose={() => undefined}
        />
      </PromptDialogProvider>
    </QueryClientProvider>
  )
  return screen.getAllByRole('combobox').map((control) => control.textContent)
}

// A P1S has no Auto levelling, so the dialog replaces its initial Auto with On while it restores the
// job's own choice. The two ran in one commit and the replacement won.
test('a re-print keeps bed leveling off on a printer without auto leveling', () => {
  // Timelapse, then bed leveling.
  assert.deepEqual(openReprint('P1S', 'off'), ['Off', 'Off'])
})

test('a re-print that recorded auto shows on where the printer has no auto leveling', () => {
  assert.deepEqual(openReprint('P1S', 'auto'), ['Off', 'On'])
})
