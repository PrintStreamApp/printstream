import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import type { MaintenanceCustomTaskRequest, MaintenanceTaskDto, MaintenanceTaskPatchRequest } from '@printstream/shared'
import { installJsdomGlobals } from '../../test-utils/jsdom'

const dom = installJsdomGlobals()

// ScrollableDialogBody measures overflow via rAF, which jsdom does not provide.
const animationFrameWindow = dom.window as unknown as {
  requestAnimationFrame: (callback: () => void) => number
  cancelAnimationFrame: (handle: number) => void
}
animationFrameWindow.requestAnimationFrame = (callback) => dom.window.setTimeout(callback, 0) as unknown as number
animationFrameWindow.cancelAnimationFrame = (handle) => dom.window.clearTimeout(handle)

// Joy's Modal does SSR detection at import time, so load it only after the jsdom globals exist.
const React = (await import('react')).default
const { CssVarsProvider } = await import('@mui/joy/styles')
const { cleanup, fireEvent, render } = await import('@testing-library/react')
const { AddMaintenanceTaskDialog } = await import('./AddMaintenanceTaskDialog')
const { MaintenanceTaskDialog } = await import('./MaintenanceTaskDialog')

const ERROR = 'Days and print hours must be whole numbers.'

afterEach(() => { cleanup() })
after(() => { dom.window.close() })

/** The dialog's days, print-hours and kilograms inputs, in that order. */
function intervalInputs(): HTMLInputElement[] {
  return [...document.querySelectorAll<HTMLInputElement>('input[type="number"]')]
}

/** Types a value into one interval input. */
function type(index: number, value: string): void {
  fireEvent.change(intervalInputs()[index]!, { target: { value } })
}

test('adding a task refuses fractional days or print hours beside the field, and keeps empty, 0 and kilograms as they were', () => {
  const created: MaintenanceCustomTaskRequest[] = []
  const view = render(
    <CssVarsProvider>
      <AddMaintenanceTaskDialog busy={false} error={null} onClose={() => {}} onCreate={(request) => created.push(request)} />
    </CssVarsProvider>
  )
  const submit = view.getByRole('button', { name: 'Add task' }) as HTMLButtonElement
  fireEvent.change(view.getByPlaceholderText('Clean the chamber fan'), { target: { value: 'Clean the fan' } })
  assert.deepEqual(intervalInputs().map((input) => input.step), ['1', '1', 'any'])

  type(0, '1.5')
  type(1, '0.5')
  assert.equal(view.getAllByText(ERROR).length, 2)
  assert.ok(intervalInputs()[0]!.closest('.MuiFormControl-root')?.textContent?.includes(ERROR))
  assert.equal(submit.disabled, true)

  type(0, '0')
  type(1, '')
  type(2, '1.5')
  assert.equal(view.queryByText(ERROR), null)
  fireEvent.click(submit)
  assert.deepEqual(
    created.map(({ intervalDays, intervalPrintHours, intervalFilamentKilograms }) => [intervalDays, intervalPrintHours, intervalFilamentKilograms]),
    [[null, null, 1.5]]
  )
})

test('editing a task shows the same error, which goes away when the measure is switched off', () => {
  const task: MaintenanceTaskDto = {
    key: 'z-lead-screw', title: 'Z lead screw', summary: '', lubricant: 'grease', source: 'catalog', intervalNote: null,
    intervals: { days: 90, printHours: null, filamentKilograms: 3 },
    catalogIntervals: { days: 90, printHours: null, filamentKilograms: 3 },
    customized: false, disabled: false, status: 'ok', progress: null, triggers: [], dueAt: null, lastCompletedAt: null, printerRequested: false
  }
  const saved: MaintenanceTaskPatchRequest[] = []
  const view = render(
    <CssVarsProvider>
      <MaintenanceTaskDialog task={task} busy={false} error={null} onClose={() => {}} onSave={(patch) => saved.push(patch)} onReset={() => {}} onDelete={() => {}} />
    </CssVarsProvider>
  )
  const save = view.getByRole('button', { name: 'Save' }) as HTMLButtonElement
  assert.deepEqual(intervalInputs().map((input) => input.step), ['1', '1', 'any'])

  type(0, '1.5')
  type(2, '2.5')
  assert.equal(view.getAllByText(ERROR).length, 1)
  assert.equal(save.disabled, true)

  fireEvent.click(view.getAllByRole('switch')[0]!)
  assert.equal(view.queryByText(ERROR), null)
  fireEvent.click(save)
  assert.equal(saved[0]?.intervalDays, null)
  assert.equal(saved[0]?.intervalFilamentKilograms, 2.5)
})
