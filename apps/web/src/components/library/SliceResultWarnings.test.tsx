import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import { text, type SlicingMetadata } from '@printstream/shared'
import { installJsdomGlobals } from '../../test-utils/jsdom'

const dom = installJsdomGlobals()

// Joy does SSR detection at import time, so load @mui/joy and the component under
// test only after the jsdom globals exist.
const React = (await import('react')).default
const { CssVarsProvider } = await import('@mui/joy/styles')
const { cleanup, render } = await import('@testing-library/react')
const { SliceResultWarnings } = await import('./SliceResultWarnings')

afterEach(() => {
  cleanup()
})

after(() => {
  dom.window.close()
})

function renderWarnings(metadata: SlicingMetadata) {
  return render(
    <CssVarsProvider>
      <SliceResultWarnings metadata={metadata} />
    </CssVarsProvider>
  )
}

test('renders nothing for a result with no warnings', () => {
  const view = renderWarnings({ estimatedPrintTimeSeconds: 60 })
  assert.equal(view.container.textContent, '')
})

test('shows engine warnings in our words or the engine’s, without plate headings on one plate', () => {
  const view = renderWarnings({
    plates: [{ index: 1 }],
    engineWarnings: [
      { plate: 1, message: text('slicer.warning.prime-tower-too-close') },
      { plate: 1, text: 'A warning nobody mapped <b>yet</b>' }
    ]
  })

  assert.ok(view.getByText('The slicer finished with warnings'))
  assert.ok(view.getByText('The prime tower is very close to an object, so the nozzle may hit it. Move them further apart.'))
  // Engine wording is untrusted: it shows as text, never as markup.
  assert.ok(view.getByText('A warning nobody mapped <b>yet</b>'))
  assert.equal(view.container.querySelector('b'), null)
  assert.equal(view.queryByText('Plate 1'), null)
})

test('warns about plates that mix hot and cool materials, and says the print can go ahead', () => {
  const materials = [{ id: 1, type: 'PLA' }, { id: 2, type: 'ABS' }]
  const one = renderWarnings({ plates: [{ index: 1, materials }] })
  assert.ok(one.getByText('These materials may not print safely together'))
  assert.ok(one.getByText('Plate 1 uses PLA and ABS, which need very different temperatures. Printing them together can clog the nozzle or damage the printer.'))
  assert.ok(one.getByText(/^You can still print it\./))
  cleanup()

  const several = renderWarnings({ plates: [{ index: 1, materials }, { index: 2, materials: [materials[0]!] }, { index: 3, materials }] })
  assert.ok(several.getByText(/^Plates 1 and 3 use PLA and ABS,/))
})

test('groups engine warnings per plate when the result has several, and counts what was left out', () => {
  const view = renderWarnings({
    plates: [{ index: 1 }, { index: 2 }],
    engineWarnings: [
      { plate: 1, message: text('slicer.warning.enforcers-without-support') },
      { plate: 2, message: text('slicer.warning.enforcers-without-support') },
      { plate: 2, message: text('slicer.warning.large-overhangs', { object: 'Arch' }) }
    ],
    engineWarningsOmitted: 2
  })

  assert.ok(view.getByText('All plates'))
  assert.ok(view.getByText('Plate 2'))
  assert.equal(view.queryByText('Plate 1'), null)
  // The shared warning appears once, not once per plate.
  assert.equal(view.getAllByText(/Support was painted onto a model/).length, 1)
  assert.ok(view.getByText('2 more warnings are not shown.'))
})

test('keeps the linked-copies prediction beside the engine warnings', () => {
  const view = renderWarnings({
    warnings: ['Cube: its 3 linked copies will print together.'],
    engineWarnings: [{ plate: null, text: 'engine words' }]
  })

  assert.ok(view.getByText('This slice may not print as arranged'))
  assert.ok(view.getByText('Cube: its 3 linked copies will print together.'))
  assert.ok(view.getByText('engine words'))
})

test('says warnings exist even when the slicer had no room to send any', () => {
  const view = renderWarnings({ estimatedPrintTimeSeconds: 60, engineWarningsOmitted: 3 })

  assert.ok(view.getByText('The slicer finished with warnings'))
  assert.ok(view.getByText('3 more warnings are not shown.'))
})

test('says how the slice was made, as its own note', () => {
  const view = renderWarnings({
    notices: [{ text: 'English', message: text('slicing.progress.printer-hotends-not-used') }]
  })

  assert.ok(view.getByText(/installed hotends could not be read just now/))
  assert.equal(view.queryByText('The slicer finished with warnings'), null)
})

test('names each plate that could not be sliced, with its reason when there is one', () => {
  const view = renderWarnings({
    plates: [{ index: 2 }],
    failedPlates: [{ plate: 1, text: 'English', message: text('slicer.cli-exit.code-102') }, { plate: 3 }]
  })

  assert.ok(view.getByText('2 plates could not be sliced'))
  assert.ok(view.getByText('Plate 1'))
  assert.ok(view.getByText('Toolpaths ended up in an area this multi-extruder printer cannot reach.', { exact: false }))
  assert.ok(view.getByText('Plate 3'))
  assert.ok(view.getByText('The sliced file has only the other plates.'))
})
