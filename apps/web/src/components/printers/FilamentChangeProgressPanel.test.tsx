/**
 * Stop is shown only where the printer can stop a spool change: BambuStudio hides it on models
 * whose config does not allow it unless the firmware says otherwise.
 */
import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import type { PrinterStatus } from '@printstream/shared'
import { installJsdomGlobals } from '../../test-utils/jsdom'

const dom = installJsdomGlobals()

const React = (await import('react')).default
const { CssVarsProvider } = await import('@mui/joy/styles')
const { cleanup, render } = await import('@testing-library/react')
const { PromptDialogProvider } = await import('../PromptDialogProvider')
const { FilamentChangeProgressPanel } = await import('./FilamentChangeProgressPanel')

afterEach(() => cleanup())
after(() => dom.window.close())

function showLoading(printerModel: string, over: Record<string, unknown> = {}) {
  const status = {
    online: true, stage: 'idle', filamentChange: { currentStepIndex: 0, currentStepLabel: 'Heating', steps: ['Heating'] }, ...over
  } as unknown as PrinterStatus
  return render(
    <CssVarsProvider>
      <PromptDialogProvider>
        <FilamentChangeProgressPanel status={status} printerModel={printerModel} pendingActionLabel={null} onStop={() => {}} />
      </PromptDialogProvider>
    </CssVarsProvider>
  )
}

test('a load on an X1C can be stopped; on a P1S only once its firmware says so', () => {
  assert.ok(showLoading('X1C').getByRole('button', { name: 'Stop' }))
  cleanup()
  assert.equal(showLoading('P1S').queryByRole('button', { name: 'Stop' }), null)
  cleanup()
  assert.ok(showLoading('P1S', { filamentChangeAbortSupported: true }).getByRole('button', { name: 'Stop' }))
})

test('no Stop during a print or a calibration', () => {
  assert.equal(showLoading('X1C', { stage: 'printing' }).queryByRole('button', { name: 'Stop' }), null)
  cleanup()
  const calibration = { gcodeFile: 'auto_cali_for_user.gcode', subStage: '13' }
  assert.equal(showLoading('X1C', { ...calibration, stage: 'printing' }).queryByRole('button', { name: 'Stop' }), null)
  cleanup()
  // Once it ended the file name stays behind, which is no calibration any more.
  assert.ok(showLoading('X1C', { ...calibration, stage: 'finished', subStage: '-1' }).getByRole('button', { name: 'Stop' }))
})

test('the steps a printer keeps of its last change are not shown once it ended', () => {
  const ended = { currentStepIndex: null, currentStepLabel: null, steps: ['Heat the nozzle', 'Cut filament', 'Pull back current filament'] }
  assert.equal(showLoading('H2D', { stage: 'finished', filamentChange: ended }).queryByText('Cut filament'), null)
  cleanup()
  // A change that got stuck may name no step, and its list is then all there is to go by.
  assert.ok(showLoading('H2D', { filamentChange: { ...ended, failed: true } }).getByText('Cut filament'))
})

test('after Stop the panel says the printer is still finishing, and offers no second Stop', () => {
  const stopped = (printerStage?: string) => ({ filamentChangeAbortSupported: true, filamentChange: { currentStepIndex: null, currentStepLabel: null, steps: ['Heating'], printerStage } })
  const view = showLoading('P1S', stopped('finishing'))
  assert.ok(view.getByText(/still finishing up/))
  assert.equal(view.queryByRole('button', { name: 'Stop' }), null)
  cleanup()
  assert.equal(showLoading('P1S', stopped()).queryByText(/still finishing up/), null)
})
