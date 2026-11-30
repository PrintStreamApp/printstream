import assert from 'node:assert/strict'
import test from 'node:test'

import { androidHostLocaleProblems, catalogProblems, isStaffOnlyFile, keysUsedIn, literalErrorCount, literalZodMessages, nameableKeys, placeholders, pluralBase, wordingProblems } from './rules.mjs'
import { isPlaceholderData, uiTextLiterals } from './ui-text.mjs'

const english = {
  'ams.drying.risk-label': '{{slot}} {{filamentType}}: safe up to {{maxTemperature}}°C',
  'ams.drying.too-hot-title': 'Too hot for loaded filament'
}

test('placeholders are compared by name, in any order', () => {
  assert.deepEqual(placeholders('{{b}} then {{ a }}'), ['a', 'b'])
})

test('a translation may reorder placeholders but not rename, drop or add one', () => {
  const french = {
    'ams.drying.risk-label': '{{slot}} {{filamentType}} : sans risque jusqu’à {{maxTemperature}} °C',
    'ams.drying.too-hot-title': 'Trop chaud pour le filament chargé'
  }
  assert.deepEqual(catalogProblems('fr-FR', english, french, { requireComplete: true }), [])
  const renamed = { ...french, 'ams.drying.risk-label': '{{slot}} {{type}} : {{maxTemperature}} °C' }
  assert.match(catalogProblems('fr-FR', english, renamed, { requireComplete: true }).join(), /has placeholders \{maxTemperature, slot, type\}/)
})

test('missing keys fail only once catalogs must be complete; extra and empty keys always fail', () => {
  const partial = { 'ams.drying.too-hot-title': 'Zu heiß' }
  assert.deepEqual(catalogProblems('de-DE', english, partial, { requireComplete: false }), [])
  assert.match(catalogProblems('de-DE', english, partial, { requireComplete: true }).join(), /"ams.drying.risk-label" is missing/)
  assert.match(catalogProblems('de-DE', english, { 'no.such.key': 'x' }, { requireComplete: false }).join(), /not an en-US key/)
  assert.match(catalogProblems('de-DE', english, { 'ams.drying.too-hot-title': '  ' }, { requireComplete: false }).join(), /is empty/)
})

test('wording rules: dotted kebab keys, no em dash, no empty value', () => {
  assert.deepEqual(wordingProblems('en-US', english), [])
  const problems = wordingProblems('en-US', { 'Too hot': 'x', 'ams.title': 'One \u2014 two', 'ams.empty': '' }).join('\n')
  assert.match(problems, /"Too hot" is not a dotted/)
  assert.match(problems, /em dash/)
  assert.match(problems, /"ams.empty" is empty/)
})

test('keys are read from translation calls only, so ordinary strings are never keys', () => {
  const source = `
    tr('ams.drying.too-hot-title')
    trText(text("ams.drying.risk-label", { slot }))
    message(locale, 'error.ams.drying-unsupported')
    chainTexts('common.join.bar', parts)
    z.string().min(1, validationMessage('validation.support.message-required'))
    <Trans i18nKey="ams.drying.too-hot-advice" />
    <RichText i18nKey={hot ? 'ams.drying.hot-advice' : 'ams.drying.cold-advice'} />
    const path = 'apps.web.src'
    console.log('Too hot. Unload it.')
    tr(variableKey)
  `
  assert.deepEqual([...keysUsedIn(source)].sort(), [
    'ams.drying.cold-advice',
    'ams.drying.hot-advice',
    'ams.drying.risk-label',
    'ams.drying.too-hot-advice',
    'ams.drying.too-hot-title',
    'common.join.bar',
    'error.ams.drying-unsupported',
    'validation.support.message-required'
  ])
})

test('a deliberately broken key in code is caught as unknown', () => {
  const used = keysUsedIn("tr('ams.drying.too-hot-titel')")
  const unknown = [...used].filter((key) => !Object.hasOwn(english, key))
  assert.deepEqual(unknown, ['ams.drying.too-hot-titel'])
})

test('English-literal API errors are counted for the ratchet; catalog errors are not', () => {
  const source = `
    throw badRequest('Printer not found')
    throw notFound(\`Job \${id} not found\`)
    throw new HttpError(422, "Bad file")
    throw badRequest(text('error.ams.drying-unsupported'))
    throw conflict(message)
  `
  assert.equal(literalErrorCount(source), 3)
})

test('a plural group is named by its base key, and each language supplies its own forms', () => {
  const plural = { 'printer.count.one': '{{count}} printer', 'printer.count.other': '{{count}} printers' }
  assert.equal(pluralBase('printer.count.one'), 'printer.count')
  assert.equal(pluralBase('printer.count'), null)
  assert.deepEqual([...nameableKeys({ ...plural, 'printer.open': 'Open' })].sort(), ['printer.count', 'printer.open'])

  const japanese = { 'printer.count.other': '{{count}} 台のプリンター' }
  assert.deepEqual(catalogProblems('ja-JP', plural, japanese, { requireComplete: true }), [])
  const french = { 'printer.count.one': '{{count}} imprimante', 'printer.count.other': '{{count}} imprimantes' }
  assert.match(catalogProblems('fr-FR', plural, french, { requireComplete: true }).join(), /"printer.count.many" is missing/)
  const frenchMany = { ...french, 'printer.count.many': '{{count}} d’imprimantes' }
  assert.deepEqual(catalogProblems('fr-FR', plural, frenchMany, { requireComplete: true }), [])
  assert.match(catalogProblems('fr-FR', plural, { 'printer.count.many': 'beaucoup' }, { requireComplete: false }).join(), /has placeholders \{\}/)
})

test('JSX text and user-facing attributes are counted; keys, class names and code are not', () => {
  const source = `
    export function Card({ busy, name }) {
      return (
        <Box className="printer-card" level="title-md" aria-label={\`Open \${name} printer view\`}>
          <Typography>Open printer</Typography>
          <Button title={busy ? 'Saving' : 'Save'}>{tr('printer.open')}</Button>
          {'Literal child'}
          {count > 1 ? <b>Many</b> : null}
          <Input placeholder={tr('printer.name-placeholder')} />
          <Icon /> 3 °C {name}
        </Box>
      )
    }`
  const texts = uiTextLiterals(source).map((entry) => entry.text)
  assert.deepEqual(texts, ['Open printer view', 'Open printer', 'Saving', 'Save', 'Literal child', 'Many'])
})

test('a translation keeps the inline markup tags of a rich sentence', () => {
  const rich = { 'plugins.uninstall.confirm-body': 'Uninstalling <strong>{{name}}</strong> removes it.' }
  assert.deepEqual(catalogProblems('de-DE', rich, { 'plugins.uninstall.confirm-body': '<strong>{{name}}</strong> wird entfernt.' }, { requireComplete: true }), [])
  assert.match(catalogProblems('de-DE', rich, { 'plugins.uninstall.confirm-body': '{{name}} wird entfernt.' }, { requireComplete: true }).join(), /has markup/)
})

test('the operator console is staff-only and skipped by the JSX ratchet; customer screens are not', () => {
  assert.equal(isStaffOnlyFile('apps/web/src/private/cloud/PlatformPricingView.tsx'), true)
  assert.equal(isStaffOnlyFile('apps/web/src/private/cloud/support/PlatformMessagesView.tsx'), true)
  assert.equal(isStaffOnlyFile('apps/web/src/private/cloud/WorkspaceManagementSection.tsx'), true)
  assert.equal(isStaffOnlyFile('apps/web/src/private/cloud/CheckoutPage.tsx'), false)
  assert.equal(isStaffOnlyFile('apps/web/src/pages/PlatformView.tsx'), false)
})

test('the development-only sign-in form is skipped like the operator console', () => {
  assert.equal(isStaffOnlyFile('apps/web/src/plugins/auth-local/AuthLocalDevelopmentSignIn.tsx'), true)
  assert.equal(isStaffOnlyFile('apps/web/src/plugins/auth-local/AuthLocalSignInSection.tsx'), false)
})

test('units, entities, lone product names and data-format placeholders are not counted as English', () => {
  const source = `
    function Panel() {
      return (
        <Box>
          <Input endDecorator="mm" />
          <Typography>mm</Typography>
          <Typography>&deg;</Typography>
          <Typography>PrintStream</Typography>
          <Input placeholder="you@example.com" />
          <Input placeholder="https://ntfy.sh/your-topic" />
          <Input placeholder="smtp.example.com" />
          <Input placeholder="#RRGGBB" />
          <Input placeholder="XXXX-XXXX" />
          <Input placeholder="Your name" />
          <Input title="you@example.com" />
          <Typography>mm per layer</Typography>
        </Box>
      )
    }`
  const texts = uiTextLiterals(source).map((entry) => entry.text)
  assert.deepEqual(texts, ['Your name', 'you@example.com', 'mm per layer'])
})

test('placeholder data formats are recognized, words are not', () => {
  for (const data of ['admin@example.com', 'https://…', 'accounts.example.com', 'smtp.example.com', '#RRGGBB', '#ff8800', 'ABCD-EFGH', 'XXXX-XXXX', 'PSL1....', 'openid\nprofile\nemail']) {
    assert.equal(isPlaceholderData(data), true, data)
  }
  for (const words of ['Your name', 'Search printers…', 'e.g. Benchy', 'Bambu, Polymaker…', 'SEARCH', 'OPTIONAL', 'REQUIRED', 'TBD', 'Name.Surname', 'first.last', 'No.5']) {
    assert.equal(isPlaceholderData(words), false, words)
  }
})

test('keys named by the local shell, the Android host and the recovery page are seen', () => {
  const source = `
    hostText('host.shell.welcome.title')
    hostHtml("host.shell.connect.submit", { name })
    NativeText.text("host.android.reset.title", activity)
    throw HostTextException.text("host.android.discovery.redirected");
    <h1 data-host-text="host.shell.recovery.title">Server unavailable</h1>
    hostText(variableKey)
    String label = "host.android.not.a.call";
  `
  assert.deepEqual([...keysUsedIn(source)].sort(), [
    'host.android.discovery.redirected',
    'host.android.reset.title',
    'host.shell.connect.submit',
    'host.shell.recovery.title',
    'host.shell.welcome.title'
  ])
})

test('the Android host lists exactly the supported identities, in order', () => {
  const supported = ['en-US', 'en-CA', 'es-ES']
  const java = 'static final List<String> SUPPORTED_LOCALES = Collections.unmodifiableList(Arrays.asList(\n        "en-US", "en-CA", "es-ES"));'
  assert.deepEqual(androidHostLocaleProblems(java, supported), [])
  assert.equal(androidHostLocaleProblems(java.replace('"en-CA", ', ''), supported).length, 1)
  assert.equal(androidHostLocaleProblems(java.replace('"en-US", "en-CA"', '"en-CA", "en-US"'), supported).length, 1)
})

test('Zod messages written as English literals are found, and catalog keys are not', () => {
  const source = `
    import { z } from 'zod'
    const a = z.string().min(1, 'Name is required')
    const b = z.string()
      .max(10, \`At most \${10}\`)
    const c = z.string().email('Bad email')
    const d = z.string().refine((value) => value.length > 2, 'Too short')
    const e = z.string().refine((value) => value.length > 2, { message: 'Too short', params: {} })
    const f = z.object({}).superRefine((value, ctx) => { ctx.addIssue({ code: 'custom', message: 'Nope' }) })
    const g = z.string({ required_error: 'Required' })
    const ok1 = z.string().min(1, validationMessage('validation.name-required'))
    const ok2 = z.string().refine((value) => value.length > 2, { message: validationMessage('validation.too-short'), params: { min: 2 } })
    const ok3 = z.string().regex(/^[a-z,]+$/, validationMessage('validation.lower'))
    const ok4 = z.number().int().min(0).max(5)
    const config = { int: (key) => key }
    const ok5 = config.int('wall_loops')
  `
  const found = literalZodMessages(source)
  assert.equal(found.length, 7, found.join('\n'))
  assert.ok(found.some((snippet) => snippet.includes("'Name is required'")))
  assert.ok(found.some((snippet) => snippet.startsWith('addIssue(')))
  assert.ok(found.some((snippet) => snippet.startsWith('required_error')))
  assert.deepEqual(literalZodMessages("const x = foo.min(1, 'not zod')"), [], 'a file that does not import Zod is not scanned')
})
