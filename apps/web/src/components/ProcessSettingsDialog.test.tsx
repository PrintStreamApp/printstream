/** How an edit in the process settings dialog turns into the settings it applies. */
import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import type { ComponentProps } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { applyProcessConfigDefaults, PER_OBJECT_PROCESS_KEYS, type ProcessConfig } from '@printstream/shared'
import { installJsdomGlobals } from '../test-utils/jsdom'

const dom = installJsdomGlobals()
const { cleanup, fireEvent, render, waitFor } = await import('@testing-library/react')
const { CssVarsProvider } = await import('@mui/joy/styles')
const { PromptDialogProvider } = await import('./PromptDialogProvider')
const { default: ProcessSettingsDialog } = await import('./ProcessSettingsDialog')

afterEach(cleanup)
after(() => dom.window.close())

type DialogProps = ComponentProps<typeof ProcessSettingsDialog>

function openDialog(props: Partial<DialogProps>, project: ProcessConfig = {}) {
  const config = applyProcessConfigDefaults(project)
  const resolveConfig = (async () => ({ config, baseConfig: config, overriddenKeys: [] })) as unknown as DialogProps['resolveConfig']
  const applied: Array<Record<string, unknown>> = []
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } })
  render(
    <CssVarsProvider><QueryClientProvider client={client}><PromptDialogProvider>
      <ProcessSettingsDialog
        open onClose={() => undefined} slicerTargetId="t" processProfileId="p" processProfileName="P"
        initialOverrides={{}} applyScope="project" resolveConfig={resolveConfig}
        onApply={(overrides) => { applied.push(overrides) }} {...props}
      />
    </PromptDialogProvider></QueryClientProvider></CssVarsProvider>
  )
  return applied
}

const onObject = (project: ProcessConfig, own: Record<string, string>): Partial<DialogProps> =>
  ({ baseOverlay: project, allowedKeys: PER_OBJECT_PROCESS_KEYS, initialOverrides: own })

/** The last button whose text starts like this: a question's buttons come after the dialog's own. */
function button(text: string): HTMLButtonElement {
  const found = [...document.querySelectorAll('button')].filter((entry) => entry.textContent?.trim().startsWith(text)).at(-1)
  assert.ok(found, `no button ${text}`)
  return found
}

/** The one input in the row with this label. */
function field(label: string): HTMLInputElement {
  for (const element of [...document.querySelectorAll('*')].reverse()) {
    if (element.textContent?.trim().toLowerCase() !== label.toLowerCase()) continue
    for (let row = element.parentElement; row; row = row.parentElement) {
      const inputs = row.querySelectorAll('input')
      if (inputs.length === 1) return inputs[0]!
      if (inputs.length > 1) break
    }
  }
  throw new Error(`no field ${label}`)
}

function type(label: string, value: string): void {
  fireEvent.focus(field(label))
  fireEvent.change(field(label), { target: { value } })
  fireEvent.blur(field(label))
}

test('a speed typed on an object leaves the nozzles it does not set to the project', async () => {
  const project = { outer_wall_speed: ['200', '250', '200', '250'] }
  const applied = openDialog({ initialQuery: 'outer wall', ...onObject(project, { outer_wall_speed: 'nil,50,80,nil' }) }, project)
  await waitFor(() => button('Speed'))
  fireEvent.click(button('Speed'))
  await waitFor(() => assert.equal(field('Outer wall').value, '50', 'the first nozzle that has a value'))

  type('Outer wall', '60')
  fireEvent.click(button('Apply'))
  await waitFor(() => assert.deepEqual(applied[0]?.outer_wall_speed, ['nil', '60', '60', 'nil']))
})

test('resetting the infill density takes the densities that followed it along', async () => {
  const applied = openDialog({ initialQuery: 'Sparse infill density' }, {
    sparse_infill_density: '15%', skin_infill_density: '15%', skeleton_infill_density: '15%', seam_slope_start_height: '10%'
  })
  await waitFor(() => field('Sparse infill density'))
  const before = field('Sparse infill density').value
  type('Sparse infill density', '40')

  const reset = document.querySelector<HTMLButtonElement>('button[aria-label^="Reset Sparse infill density" i]')
  assert.ok(reset)
  fireEvent.click(reset)
  await waitFor(() => assert.equal(field('Sparse infill density').value, before))
  fireEvent.click(button('Apply'))
  await waitFor(() => assert.deepEqual(applied[0], {}))
})

test('an object in a spiral vase project is asked about its walls, and may keep them', async () => {
  const vase = { spiral_mode: '1', top_shell_layers: '0', sparse_infill_density: '0%', wall_loops: '1', detect_thin_wall: '0' }
  const applied = openDialog({ initialQuery: 'wall loops', ...onObject(vase, {}) }, vase)
  await waitFor(() => field('Wall loops'))
  type('Wall loops', '3')
  await waitFor(() => button('Change settings'))
  fireEvent.click(button('Keep mine'))
  await waitFor(() => assert.equal([...document.querySelectorAll('button')].some((entry) => entry.textContent === 'Keep mine'), false))
  fireEvent.click(button('Apply'))
  await waitFor(() => assert.equal(applied[0]?.wall_loops, '3'))
  assert.equal('spiral_mode' in applied[0]!, false)
})

test('resetting a setting that conflicts again asks again', async () => {
  const applied = openDialog({ initialQuery: 'wall loops', initialOverrides: { spiral_mode: '1', wall_loops: '1' } },
    { spiral_mode: '0', wall_loops: '2', top_shell_layers: '0', sparse_infill_density: '0%', detect_thin_wall: '0' })
  await waitFor(() => assert.equal(field('Wall loops').value, '1'))
  const reset = document.querySelector<HTMLButtonElement>('button[aria-label^="Reset Wall loops" i]')
  assert.ok(reset)
  fireEvent.click(reset)
  await waitFor(() => button('Change settings'))
  fireEvent.click(button('Change settings'))
  await waitFor(() => assert.equal(field('Wall loops').value, '1'))
  fireEvent.click(button('Apply'))
  await waitFor(() => assert.equal(applied[0]?.spiral_mode, '1'))
})
