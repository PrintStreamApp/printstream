/** The reason a size is marked has to be readable without hovering, which a phone cannot do. */
import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import type { MaterialNozzleSizes } from '../../lib/mixedNozzleSizes'
import { installJsdomGlobals } from '../../test-utils/jsdom'

const dom = installJsdomGlobals()

const React = (await import('react')).default
const { CssVarsProvider } = await import('@mui/joy/styles')
const { cleanup, render } = await import('@testing-library/react')
const { MaterialNozzleSizeSelect } = await import('./MaterialNozzleSizeSelect')

afterEach(() => cleanup())
after(() => dom.window.close())

/** What the select says about one material printing at 0.6 mm, given what is wrong with that size. */
function reasonFor(over: Partial<MaterialNozzleSizes>): { shown: string | null; described: string | null } {
  const nozzleSizes = {
    sizes: ['0.4', '0.6'], byId: { 1: '0.6' }, isMixed: true, setMixed: () => undefined, setSize: () => undefined,
    exceedsNozzles: () => false, hasPreset: () => true, isInstalled: () => true, sizedOption: (_id: number, option: unknown) => option,
    ...over
  } as MaterialNozzleSizes
  const view = render(
    <CssVarsProvider><MaterialNozzleSizeSelect filamentIndex={0} projectFilamentId={1} option={null} nozzleSizes={nozzleSizes} /></CssVarsProvider>
  )
  const describedBy = view.getByRole('combobox').getAttribute('aria-describedby')
  return {
    shown: view.container.querySelector('.MuiTypography-root')?.textContent ?? null,
    described: describedBy ? view.container.ownerDocument.getElementById(describedBy)?.textContent ?? null : null
  }
}

test('a marked size says why in the row, and the select points at it', () => {
  const cases: Array<[Partial<MaterialNozzleSizes>, RegExp]> = [
    [{ hasPreset: () => false }, /no preset for a 0\.6 mm nozzle/],
    [{ exceedsNozzles: () => true }, /two sizes at most/],
    [{ isInstalled: () => false }, /no 0\.6 mm hotend installed/]
  ]
  for (const [over, expected] of cases) {
    const { shown, described } = reasonFor(over)
    assert.match(shown ?? '', expected)
    assert.equal(described, shown)
    cleanup()
  }
  assert.deepEqual(reasonFor({}), { shown: null, described: null })
})
