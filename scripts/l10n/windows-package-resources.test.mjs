/**
 * Tests for the desktop host's localization plumbing that `check:l10n` and packaging rely on: the
 * Windows package's language declaration (LOC-10), the `.resw` generator for its manifest strings,
 * and the key scanner seeing the host's `nativeText` and `packageResource` calls.
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import test from 'node:test'
import { supportedLocales } from '@printstream/shared'
import { keysUsedIn, windowsPackageDeclarationProblems } from './rules.mjs'

// The desktop app is closed and absent from the public snapshot; its tests skip there.
const generatorUrl = new URL('../../apps/desktop/electron/scripts/generate-package-resources.mjs', import.meta.url)
const desktop = existsSync(generatorUrl) ? {} : { skip: 'the desktop app is not in this checkout' }
const {
  buildPackageResources,
  declarationProblems,
  readManifestDeclarations,
  renderResw,
  resourceName
} = desktop.skip ? {} : await import(generatorUrl.href)

const NINE = supportedLocales.map((language) => `<Resource Language="${language}" />`).join('\n')

const manifest = (resources, description = 'ms-resource:Resources/HostWindowsPackageDescription') => `<Package>
  <Resources>${resources}</Resources>
  <uap:VisualElements DisplayName="PrintStream" Description="${description}" />
</Package>`

const catalogs = {
  'en-US': { 'host.windows-package.description': 'Your printers. One place.' },
  'fr-FR': { 'host.windows-package.description': 'Vos imprimantes. Un seul endroit.' },
  'de-DE': {}
}

test('the MSIX script declares the nine identities in the standard order', desktop, () => {
  const script = readFileSync(new URL('../../apps/desktop/electron/scripts/package-msix.ps1', import.meta.url), 'utf8')
  assert.deepEqual(windowsPackageDeclarationProblems(script, supportedLocales), [])
  assert.equal(windowsPackageDeclarationProblems('<Resource Language="en-us" />', supportedLocales).length, 1)
  const reordered = supportedLocales.slice().reverse().map((language) => `<Resource Language="${language}" />`).join('')
  assert.equal(windowsPackageDeclarationProblems(reordered, supportedLocales).length, 1)
})

test('the MSIX script keeps every language in one resources.pri and checks it', desktop, () => {
  // makepri's default configuration splits each language into resources.language-<x>.pri, which
  // only a bundle uses: a single package then showed English in every language (found on a real
  // Windows packaging run). The script must drop that packaging section and verify the index.
  const script = readFileSync(new URL('../../apps/desktop/electron/scripts/package-msix.ps1', import.meta.url), 'utf8')
  assert.match(script, /SelectNodes\('\/\/packaging'\)/)
  assert.match(script, /makepri split resources into/)
  assert.match(script, /resources\.pri has no \$language candidate/)
})

test('a dotted catalog key becomes a resw name', desktop, () => {
  assert.equal(resourceName('host.windows-package.description-staging'), 'HostWindowsPackageDescriptionStaging')
})

test('writes one resource set per declared language, aliases reading their wording and gaps falling back to English', desktop, () => {
  const resources = buildPackageResources(manifest(NINE), catalogs)
  assert.deepEqual([...resources.keys()], [...supportedLocales])
  assert.equal(resources.get('fr-CA').get('HostWindowsPackageDescription'), 'Vos imprimantes. Un seul endroit.')
  assert.equal(resources.get('de-DE').get('HostWindowsPackageDescription'), 'Your printers. One place.')
  assert.equal(resources.get('en-CA').get('HostWindowsPackageDescription'), 'Your printers. One place.')
  const resw = renderResw(resources.get('fr-FR'))
  assert.match(resw, /<data name="HostWindowsPackageDescription" xml:space="preserve">\s*<value>Vos imprimantes\. Un seul endroit\.<\/value>/)
})

test('packaging fails on a wrong declaration, an unknown reference or missing English', desktop, () => {
  assert.throws(() => buildPackageResources(manifest('<Resource Language="en-US" />'), catalogs), /must declare/)
  assert.throws(() => buildPackageResources(manifest(NINE, 'ms-resource:Resources/SomethingElse'), catalogs), /not a package resource/)
  assert.throws(() => buildPackageResources(manifest(NINE), { 'en-US': {} }), /no text for host\.windows-package\.description/)
  assert.throws(() => readManifestDeclarations(manifest(NINE, 'ms-resource:Other/Name')), /must be ms-resource:Resources/)
  assert.deepEqual(declarationProblems([...supportedLocales]), [])
})

test('the key scanner sees the desktop host calls', () => {
  const keys = keysUsedIn("nativeText('host.desktop.menu.quit'); packageResource('host.windows-package.description')")
  assert.deepEqual([...keys].sort(), ['host.desktop.menu.quit', 'host.windows-package.description'])
})
