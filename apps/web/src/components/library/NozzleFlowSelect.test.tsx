import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import type { ComponentProps } from 'react'
import { installJsdomGlobals } from '../../test-utils/jsdom'

const dom = installJsdomGlobals()

const React = (await import('react')).default
const { CssVarsProvider } = await import('@mui/joy/styles')
const { cleanup, render } = await import('@testing-library/react')
const { NozzleFlowSelect } = await import('./NozzleFlowSelect')

afterEach(() => cleanup())
after(() => dom.window.close())

function show(props: Partial<ComponentProps<typeof NozzleFlowSelect>>) {
  const view = render(
    <CssVarsProvider>
      <NozzleFlowSelect flows={['standard']} options={['standard', 'high']} hotendsDecide={false} fixed={false} onPick={() => undefined} {...props} />
    </CssVarsProvider>
  )
  const shown = { text: view.container.textContent ?? '', canPick: view.queryByRole('combobox') !== null }
  cleanup()
  return shown
}

test('a flow can be picked only where there is more than one to pick from', () => {
  assert.deepEqual(show({}), { text: 'Nozzle flowStandard', canPick: true })
  assert.deepEqual(show({ options: ['standard'] }), { text: 'Nozzle flowStandard', canPick: false })
  assert.deepEqual(show({ flows: ['standard', 'high'], fixed: true }), { text: 'Nozzle flowStandard / High Flow', canPick: false })
  assert.deepEqual(show({ hotendsDecide: true }), { text: 'Nozzle flowSet by each hotend', canPick: false })
  // A project can state a flow this slicer no longer offers: it has to stay possible to leave it.
  assert.equal(show({ flows: ['high'], options: ['standard'] }).canPick, true)
})

test('a nozzle with a choice of its own is named, and two that agree are said once', () => {
  assert.deepEqual(show({ nozzleLabel: 'Left nozzle', flows: ['high'] }), { text: 'Left nozzleHigh Flow', canPick: true })
  assert.deepEqual(show({ flows: ['standard', 'standard'], fixed: true }), { text: 'Nozzle flowStandard', canPick: false })
})
