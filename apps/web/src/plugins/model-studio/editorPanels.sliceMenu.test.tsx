import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import { installJsdomGlobals } from '../../test-utils/jsdom'

const dom = installJsdomGlobals()

const React = (await import('react')).default
const { CssVarsProvider } = await import('@mui/joy/styles')
const { cleanup, fireEvent, render, screen } = await import('@testing-library/react')
const { SliceMenuButton } = await import('./editorPanels')

afterEach(() => cleanup())
after(() => dom.window.close())

test('a problem on another plate closes "all plates" and leaves this plate open', () => {
  const sliced: string[] = []
  render(
    <CssVarsProvider>
      <SliceMenuButton
        slicing={false}
        disabled={false}
        allPlatesDisabledReason="Material 5 mixes two types"
        plateCount={2}
        onSliceAll={() => { sliced.push('all') }}
        onSlicePlate={() => { sliced.push('plate') }}
      />
    </CssVarsProvider>
  )
  fireEvent.click(screen.getByRole('button'))
  const [thisPlate, allPlates] = screen.getAllByRole('menuitem')
  assert.equal(allPlates?.getAttribute('aria-disabled'), 'true')
  assert.match(allPlates?.textContent ?? '', /Material 5 mixes two types/, 'the row says why')
  fireEvent.click(thisPlate!)
  assert.deepEqual(sliced, ['plate'])
})
