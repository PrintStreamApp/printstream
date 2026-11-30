import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { PRODUCT_LAST_ENGLISH_ONLY_VERSION, readProductChangelog } from './product-changelog.mjs'

function fixture(version, releases) {
  const root = mkdtempSync(path.join(tmpdir(), 'printstream-changelog-'))
  mkdirSync(path.join(root, 'apps', 'web', 'src'), { recursive: true })
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version }))
  writeFileSync(path.join(root, 'apps', 'web', 'package.json'), JSON.stringify({ version }))
  writeFileSync(path.join(root, 'apps', 'web', 'src', 'product-changelog.json'), JSON.stringify({ releases }))
  return root
}

const RELEASE = {
  version: '1.2.3',
  releasedOn: '2026-09-13',
  changes: ['Added release notes.']
}

test('accepts a current release entry in release mode', () => {
  assert.deepEqual(readProductChangelog(fixture('1.2.3', [RELEASE]), { requireCurrent: true }), [RELEASE])
})

test('permits the initial empty catalogue outside a release', () => {
  assert.deepEqual(readProductChangelog(fixture('1.2.3', [])), [])
})

test('release mode requires the newest entry to match the product version', () => {
  assert.throws(
    () => readProductChangelog(fixture('1.2.4', [RELEASE]), { requireCurrent: true }),
    /must start with the release being published, 1\.2\.4/
  )
})

test('rejects malformed entries', () => {
  assert.throws(() => readProductChangelog(fixture('1.2.3', [{ ...RELEASE, releasedOn: '2026-02-30' }])), /invalid releasedOn/)
  assert.throws(() => readProductChangelog(fixture('1.2.3', [{ ...RELEASE, changes: [] }])), /at least one/)
  assert.throws(() => readProductChangelog(fixture('1.2.3', [RELEASE, RELEASE])), /repeats version/)
  assert.throws(
    () => readProductChangelog(fixture('1.2.3', [
      { ...RELEASE, version: '1.2.2' },
      RELEASE
    ])),
    /newest first/
  )
  assert.throws(
    () => readProductChangelog(fixture('1.2.3', [{ ...RELEASE, version: '1.2.3-01' }])),
    /invalid SemVer/
  )
  assert.throws(
    () => readProductChangelog(fixture('1.2.3', [{ ...RELEASE, changes: ['First line\nsecond line'] }])),
    /fit on one line/
  )
})

const CATALOGS = ['es-ES', 'fr-FR', 'de-DE', 'zh-CN', 'pt-BR', 'ja-JP']

test('releases after the last English-only one must carry all six translations', () => {
  const localized = {
    version: '9.0.0',
    releasedOn: '2026-12-01',
    changes: ['Everywhere.', { text: 'Release page only.', channels: ['github'] }],
    localizedChanges: Object.fromEntries(CATALOGS.map((catalog) => [catalog, [`${catalog} 1.`, `${catalog} 2.`]]))
  }
  assert.deepEqual(readProductChangelog(fixture('9.0.0', [localized]), { requireCurrent: true }), [localized])

  const { localizedChanges, ...english } = localized
  assert.ok(localizedChanges)
  assert.throws(() => readProductChangelog(fixture('9.0.0', [english])), /release 1 must carry localizedChanges/)
  // The last English-only release, and everything older, stays valid.
  const last = { ...english, version: PRODUCT_LAST_ENGLISH_ONLY_VERSION }
  assert.doesNotThrow(() => readProductChangelog(fixture(last.version, [last])))
})

test('product changes may name only the channels the product publishes to', () => {
  const storeScoped = { ...RELEASE, changes: [{ text: 'Phone only.', channels: ['play'] }] }
  assert.throws(() => readProductChangelog(fixture('1.2.3', [storeScoped])), /names channel "play"; this changelog publishes to github, in-app/)
  const scoped = { ...RELEASE, changes: ['Everywhere.', { text: 'In the app only.', channels: ['in-app'] }] }
  assert.deepEqual(readProductChangelog(fixture('1.2.3', [scoped])), [scoped])
})
