import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import type { ComponentProps } from 'react'
import { installJsdomGlobals } from '../../test-utils/jsdom'

const dom = installJsdomGlobals()

const React = (await import('react')).default
const { cleanup, fireEvent, render, screen } = await import('@testing-library/react')
const { parseGcodeLayers } = await import('./lib/gcodePreview')
const { GcodeToolpathPanel } = await import('./GcodeToolpathPanel')

afterEach(() => { cleanup() })
after(() => { dom.window.close() })

/** A two-filament print with a start routine, a purge and a filament change. */
const PURGING_PRINT = [
  '; model printing time: 10m 0s; total estimated time: 12m 0s',
  '; total filament length [mm] : 1000.00,2000.00',
  '; total filament weight [g] : 3.00,6.00',
  '; filament: 1,2',
  '; machine_load_filament_time = 30',
  '; machine_unload_filament_time = 30',
  'M83', 'T0', '; CHANGE_LAYER', '; FEATURE: Outer wall',
  'G1 X0 Y0 Z0.2 F6000', 'G1 X100 Y0 E5 F600',
  'M620 S1A', 'T1', '; VFLUSH_START', ';VG1 E50 F300', '; VFLUSH_END', 'M621 S1A',
  'G1 X0 Y0 E5 F600'
].join('\n')

function renderPanel(overrides: Partial<ComponentProps<typeof GcodeToolpathPanel>> = {}) {
  const { stats, ranges, layerCount } = parseGcodeLayers(PURGING_PRINT)
  const ignore = () => undefined
  render(React.createElement(GcodeToolpathPanel, {
    stats, ranges, plate: null, layerCount, open: true, onToggle: ignore, viewMode: 'feature', onViewModeChange: ignore,
    showTravel: false, onShowTravelChange: ignore, markers: {}, onMarkersChange: ignore,
    hidden: { features: new Set<number>(), filaments: new Set<number>() }, onHiddenChange: ignore,
    ...overrides
  }))
}

test('purging, filament changes and prepare are listed in the details and not in the short view', () => {
  renderPanel()
  assert.ok(screen.getByText('Outer wall'))
  for (const label of ['Purged', 'Filament changes', 'Prepare time']) assert.equal(screen.queryByText(label), null, label)

  fireEvent.click(screen.getByRole('button', { name: 'Details' }))
  for (const label of ['Purged', 'Filament changes', 'Prepare time']) assert.ok(screen.getByText(label), label)
  // 3 m used, 10 mm of it in the lines; one change of 60 s; 2 minutes of prepare.
  assert.ok(screen.getByText('2.99 m'))
})

test('a line type row switches its lines off, and "Show all lines" brings everything back', () => {
  const changes: Array<{ features: ReadonlySet<number>; filaments: ReadonlySet<number> }> = []
  const onHiddenChange = (hidden: typeof changes[number]) => { changes.push(hidden) }
  renderPanel({ onHiddenChange })
  assert.equal(screen.queryByRole('button', { name: 'Show all lines' }), null)

  const wall = screen.getByRole('button', { name: /^Outer wall/ })
  assert.equal(wall.getAttribute('aria-pressed'), 'true')
  fireEvent.click(wall)
  assert.equal(changes[0]!.features.size, 1)
  cleanup()

  renderPanel({ hidden: changes[0]!, onHiddenChange })
  assert.equal(screen.getByRole('button', { name: /^Outer wall/ }).getAttribute('aria-pressed'), 'false')
  fireEvent.click(screen.getByRole('button', { name: 'Show all lines' }))
  assert.equal(changes[1]!.features.size, 0)
})
