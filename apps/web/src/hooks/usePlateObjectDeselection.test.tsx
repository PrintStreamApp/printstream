import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { PlatePrintUnit } from '@printstream/shared'
import { installJsdomGlobals } from '../test-utils/jsdom'

installJsdomGlobals()

const React = await import('react')
const { act } = await import('react')
const { createRoot } = await import('react-dom/client')
const { usePlateObjectDeselection } = await import('./usePlateObjectDeselection')

type HookInput = Parameters<typeof usePlateObjectDeselection>[0]
type HookResult = ReturnType<typeof usePlateObjectDeselection>

const UNITS: PlatePrintUnit[] = [
  { key: 'instance:41', objectId: 1, identifyId: 41, label: 'Gear', skippable: true },
  { key: 'instance:42', objectId: 2, identifyId: 42, label: 'Knob', skippable: true },
  { key: 'instance:43', objectId: 2, identifyId: 43, label: 'Knob #2', skippable: true }
]

/** Mount the hook and hand back what it exposed on the last render, plus a way to re-render it. */
function renderHook(initial: HookInput) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const seen: { result: HookResult | null } = { result: null }
  function Probe({ input }: { input: HookInput }) {
    seen.result = usePlateObjectDeselection(input)
    return null
  }
  const root = createRoot(container)
  const render = (input: HookInput) => act(() => { root.render(React.createElement(Probe, { input })) })
  render(initial)
  return { seen, render, unmount: () => act(() => { root.unmount() }) }
}

// The reported bug: a re-print opened with every object ticked, so it printed the whole plate.
test('a seed survives the plate objects loading after the dialog opens', () => {
  const seed = { plateKey: '3', skipInstances: [42, 43] }
  const { seen, render, unmount } = renderHook({ units: [], plateKey: null, seed })
  assert.deepEqual([...seen.result!.deselectedKeys], [])

  render({ units: UNITS, plateKey: '3', seed })

  assert.deepEqual([...seen.result!.deselectedKeys].sort(), ['instance:42', 'instance:43'])
  assert.deepEqual(seen.result!.skipSelection, { skipInstances: [42, 43] })
  unmount()
})

test('a seed made on another plate leaves every object ticked', () => {
  const { seen, unmount } = renderHook({ units: UNITS, plateKey: '2', seed: { plateKey: '3', skipInstances: [42] } })

  assert.deepEqual([...seen.result!.deselectedKeys], [])
  assert.deepEqual(seen.result!.skipSelection, { skipInstances: [] })
  unmount()
})

test('ticking a seeded object back prints it', () => {
  const seed = { plateKey: '3', skipInstances: [42, 43] }
  const { seen, unmount } = renderHook({ units: UNITS, plateKey: '3', seed })

  act(() => { seen.result!.toggle('instance:42', true) })

  assert.deepEqual(seen.result!.skipSelection, { skipInstances: [43] })
  unmount()
})

test('a legacy whole-object seed unticks every copy, and each can be ticked back', () => {
  const seed = { plateKey: '3', skipObjects: [2] }
  const { seen, unmount } = renderHook({ units: UNITS, plateKey: '3', seed })
  assert.deepEqual([...seen.result!.deselectedKeys].sort(), ['instance:42', 'instance:43'])

  act(() => { seen.result!.toggle('instance:43', true) })

  assert.deepEqual(seen.result!.skipSelection, { skipInstances: [42] })
  unmount()
})

test('an edit belongs to its plate, so switching plate starts that plate fresh', () => {
  const { seen, render, unmount } = renderHook({ units: UNITS, plateKey: '1' })
  act(() => { seen.result!.toggle('instance:41', false) })
  assert.deepEqual(seen.result!.skipSelection, { skipInstances: [41] })

  render({ units: UNITS, plateKey: '2' })

  assert.deepEqual(seen.result!.skipSelection, { skipInstances: [] })
  unmount()
})

test('returning to a plate starts it fresh rather than restoring the old edit', () => {
  const { seen, render, unmount } = renderHook({ units: UNITS, plateKey: '1' })
  act(() => { seen.result!.toggle('instance:41', false) })

  render({ units: UNITS, plateKey: '2' })
  render({ units: UNITS, plateKey: '1' })

  assert.deepEqual(seen.result!.skipSelection, { skipInstances: [] })
  unmount()
})

test('returning to the seeded plate shows the seed again, not an abandoned edit', () => {
  const seed = { plateKey: '3', skipInstances: [42] }
  const { seen, render, unmount } = renderHook({ units: UNITS, plateKey: '3', seed })
  act(() => { seen.result!.toggle('instance:42', true) })
  assert.deepEqual(seen.result!.skipSelection, { skipInstances: [] })

  render({ units: UNITS, plateKey: '2', seed })
  render({ units: UNITS, plateKey: '3', seed })

  assert.deepEqual(seen.result!.skipSelection, { skipInstances: [42] })
  unmount()
})
