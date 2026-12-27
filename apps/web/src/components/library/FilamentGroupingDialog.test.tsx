import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import { installJsdomGlobals } from '../../test-utils/jsdom'

const dom = installJsdomGlobals()
const animationFrameWindow = dom.window as unknown as {
  requestAnimationFrame: (callback: () => void) => number
  cancelAnimationFrame: (handle: number) => void
}
animationFrameWindow.requestAnimationFrame = (callback) => dom.window.setTimeout(callback, 0) as unknown as number
animationFrameWindow.cancelAnimationFrame = (handle) => dom.window.clearTimeout(handle)

afterEach(async () => {
  const { cleanup } = await import('@testing-library/react')
  cleanup()
})

after(() => dom.window.close())

type Applied = Record<number, string> | null

/** Render the dialog over two materials: the first prints only on the left nozzle, the second only on the right. */
async function renderDialog(overrides: { groupedByHand?: boolean; spoolToolheadId?: string | null; initialAssignments?: Record<number, string> }) {
  const React = (await import('react')).default
  const { CssVarsProvider } = await import('@mui/joy/styles')
  const { render } = await import('@testing-library/react')
  const { FilamentGroupingDialog } = await import('./FilamentGroupingDialog')

  const applied: Applied[] = []
  const material = (id: number, label: string) => ({
    id, projectFilamentId: id, label, color: '#fff', profileId: String(id), loadedToolheadId: null,
    spoolToolheadId: id === 1 ? overrides.spoolToolheadId ?? null : null, supportOnly: false, overrides: {}
  })
  const view = render(React.createElement(CssVarsProvider, null, React.createElement(FilamentGroupingDialog, {
    open: true,
    filaments: [material(1, 'Material 1: PLA'), material(2, 'Material 2: PETG')],
    toolheads: [
      { id: 'nozzle-1', label: 'Left nozzle', printableBitIndex: 0, nozzleFlow: 'standard', extruderType: 'direct', preferSupport: false },
      { id: 'nozzle-0', label: 'Right nozzle', printableBitIndex: 1, nozzleFlow: 'standard', extruderType: 'direct', preferSupport: false }
    ],
    initialAssignments: overrides.initialAssignments ?? {},
    groupedByHand: overrides.groupedByHand ?? false,
    profiles: {
      configs: { 1: { filament_printable: '1' }, 2: { filament_printable: '2' } },
      loading: false,
      error: null
    },
    flushVolumes: [[0, 100], [100, 0]],
    qualityAvailable: false,
    matchAvailable: false,
    onClose: () => {},
    onApply: (assignments: Applied) => { applied.push(assignments) }
  })))
  return { view, applied }
}

test('filament saving hands the grouping to the slicer', async () => {
  const { fireEvent } = await import('@testing-library/react')
  const { view, applied } = await renderDialog({})

  assert.ok(view.getByText(/chooses a nozzle for each material when it slices/))
  assert.equal(view.queryByText('Left nozzle'), null, 'no grouping is shown that the slicer may not follow')
  fireEvent.click(view.getByRole('button', { name: 'Apply' }))
  assert.deepEqual(applied, [null])
})

test('with a material tied to a loaded spool, saving is solved here within what the profiles allow', async () => {
  const { fireEvent } = await import('@testing-library/react')
  const { view, applied } = await renderDialog({ spoolToolheadId: 'nozzle-1' })

  assert.ok(view.getByText('All valid groupings checked.'))
  fireEvent.click(view.getByRole('button', { name: 'Apply' }))
  assert.deepEqual(applied, [{ 1: 'nozzle-1', 2: 'nozzle-0' }])
})

test('a hand-made grouping that cannot print is named and cannot be applied until it is fixed', async () => {
  const { fireEvent } = await import('@testing-library/react')
  const { view, applied } = await renderDialog({ groupedByHand: true, initialAssignments: { 1: 'nozzle-0', 2: 'nozzle-0' } })

  assert.ok(view.getByText('Right nozzle cannot print Material 1: PLA.'))
  const apply = view.getByRole('button', { name: 'Apply' }) as HTMLButtonElement
  assert.equal(apply.disabled, true)

  fireEvent.click(view.getByRole('button', { name: /Material 1: PLA/ }))
  assert.equal(view.queryByText('Right nozzle cannot print Material 1: PLA.'), null)
  fireEvent.click(view.getByRole('button', { name: 'Apply' }))
  assert.deepEqual(applied, [{ 1: 'nozzle-1', 2: 'nozzle-0' }])
})
