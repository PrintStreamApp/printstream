import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CssVarsProvider, FormControl, FormLabel, Input } from '@mui/joy'
import { renderToStaticMarkup } from 'react-dom/server'
import { FieldHelperText, HelperText } from './HelperText'

// Rendered inside the Joy theme on purpose: `sx` on the Material info icon typechecks, but throws there.
test('both notes render under the Joy theme with an info icon', () => {
  const loose = renderToStaticMarkup(<CssVarsProvider><HelperText>Loose note</HelperText></CssVarsProvider>)
  const field = renderToStaticMarkup(<CssVarsProvider><FieldHelperText>Field note</FieldHelperText></CssVarsProvider>)

  for (const [markup, text] of [[loose, 'Loose note'], [field, 'Field note']] as const) {
    assert.match(markup, /<svg[^>]*aria-hidden/)
    assert.ok(markup.includes(text))
  }
})

test('a field note is a form helper text, so it can be read with its field', () => {
  const markup = renderToStaticMarkup(
    <CssVarsProvider>
      <FormControl>
        <FormLabel>LAN access code</FormLabel>
        <Input />
        <FieldHelperText>Shown on the printer screen.</FieldHelperText>
      </FormControl>
    </CssVarsProvider>
  )

  assert.match(markup, /MuiFormHelperText-root/)
})
