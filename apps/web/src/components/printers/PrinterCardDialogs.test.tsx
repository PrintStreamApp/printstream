import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import type { Printer, PrinterStatus } from '@printstream/shared'
import { installJsdomGlobals } from '../../test-utils/jsdom'

const dom = installJsdomGlobals()

const animationFrameWindow = dom.window as unknown as {
  requestAnimationFrame: (callback: () => void) => number
  cancelAnimationFrame: (handle: number) => void
}
animationFrameWindow.requestAnimationFrame = (callback) => dom.window.setTimeout(callback, 0) as unknown as number
animationFrameWindow.cancelAnimationFrame = (handle) => dom.window.clearTimeout(handle)

// Joy's Modal determines its host at import time, after jsdom is installed.
const React = (await import('react')).default
const { CssVarsProvider } = await import('@mui/joy/styles')
const { cleanup, fireEvent, render } = await import('@testing-library/react')
const { PrinterSettingsDialog } = await import('./PrinterCardDialogs')
const { PrinterAttentionDialogs } = await import('./PrinterAttentionDialogs')

afterEach(() => cleanup())
after(() => dom.window.close())

test('printer settings opens with a cached status from before newer options existed', async () => {
  const legacySettings = {
    aiMonitoring: { supported: false, enabled: null, sensitivity: null },
    spaghettiDetection: { supported: false, enabled: null, sensitivity: null },
    purgeChutePileupDetection: { supported: false, enabled: null, sensitivity: null },
    nozzleClumpingDetection: { supported: false, enabled: null, sensitivity: null },
    airPrintingDetection: { supported: false, enabled: null, sensitivity: null },
    firstLayerInspection: { supported: false, enabled: null },
    autoRecovery: { supported: false, enabled: null },
    promptSound: { supported: false, enabled: null },
    filamentTangleDetection: { supported: true, enabled: false }
  } as PrinterStatus['printOptions']

  const view = render(
    <CssVarsProvider>
      <PrinterSettingsDialog
        printerModel="H2D"
        printerName="Home"
        ductMode="cooling"
        ductAvailableModes={['cooling', 'heating']}
        settings={legacySettings}
        submitting={false}
        onClose={() => {}}
        onSubmit={() => {}}
      />
    </CssVarsProvider>
  )

  assert.ok(await view.findByText('Printer settings for Home'))
  assert.ok(view.getByText('Filament tangle detection'))
})

test('the assistant that says to select Resume has the button, and only while the print can resume', () => {
  const done: string[] = []
  const assistant = (canResume: boolean) => (
    <CssVarsProvider>
      <PrinterAttentionDialogs
        printer={{ name: 'H3C', model: 'H3C', serial: '31B' } as Printer}
        status={{ stage: 'paused', subStage: '6', online: true, deviceError: null, hmsErrors: [], ams: [], externalSpools: [], nozzles: [] } as unknown as PrinterStatus}
        submitting={false}
        onCommand={() => {}}
        filamentRecoveryOpen={false}
        filamentRecoverySources={[]}
        onCloseFilamentRecovery={() => {}}
        onOpenFilamentRecovery={() => {}}
        assistantOpen
        assistantCanOpenLiveView={false}
        assistantCanLoadFilament={false}
        assistantCanResume={canResume}
        onCloseAssistant={() => done.push('close')}
        onRequestLiveView={() => {}}
        onResume={() => done.push('resume')}
      />
    </CssVarsProvider>
  )
  const view = render(assistant(false))
  assert.equal(view.queryByRole('button', { name: 'Resume' }), null)

  view.rerender(assistant(true))
  fireEvent.click(view.getByRole('button', { name: 'Resume' }))
  assert.deepEqual(done, ['close', 'resume'])
})
