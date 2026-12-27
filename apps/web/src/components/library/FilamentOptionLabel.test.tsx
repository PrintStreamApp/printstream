import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import { installJsdomGlobals } from '../../test-utils/jsdom'

const dom = installJsdomGlobals()

const React = (await import('react')).default
const { CssVarsProvider } = await import('@mui/joy/styles')
const { cleanup, render } = await import('@testing-library/react')
const { FilamentOptionLabel } = await import('./FilamentOptionLabel')

afterEach(cleanup)
after(() => dom.window.close())

test('the plain grade a sliced file names is not repeated after the preset that carries it', () => {
  const view = render(<CssVarsProvider><FilamentOptionLabel color="#FFFFFF" filamentType="PLA-BASIC" filamentName="Bambu PLA Basic" /></CssVarsProvider>)
  assert.match(view.container.textContent ?? '', /PLA Basic/)
  assert.doesNotMatch(view.container.textContent ?? '', /PLA-BASIC/)
})
