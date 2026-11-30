import assert from 'node:assert/strict'
import { test } from 'node:test'
import { inAppChanges, releaseEntrySchema, type ReleaseEntry } from './releaseChanges'

const CATALOGS = ['es-ES', 'fr-FR', 'de-DE', 'zh-CN', 'pt-BR', 'ja-JP']

const release: ReleaseEntry = {
  version: '2.0.0',
  releasedOn: '2026-12-01',
  changes: [
    'Everywhere.',
    { text: 'Phone store only.', channels: ['play'] },
    { text: 'In the app and on Windows.', channels: ['in-app', 'microsoft'] }
  ],
  localizedChanges: Object.fromEntries(CATALOGS.map((catalog) => [catalog, [`${catalog} 1`, `${catalog} 2`, `${catalog} 3`]]))
}

test('the in-app changelog shows only in-app changes, in the reader\'s catalog', () => {
  assert.deepEqual(inAppChanges(release, 'en-US'), ['Everywhere.', 'In the app and on Windows.'])
  assert.deepEqual(inAppChanges(release, 'en-CA'), ['Everywhere.', 'In the app and on Windows.'])
  assert.deepEqual(inAppChanges(release, 'de-DE'), ['de-DE 1', 'de-DE 3'])
  assert.deepEqual(inAppChanges(release, 'fr-CA'), ['fr-FR 1', 'fr-FR 3'])
})

test('a release without a usable translation shows its English', () => {
  const english = { ...release, localizedChanges: undefined }
  assert.deepEqual(inAppChanges(english, 'ja-JP'), ['Everywhere.', 'In the app and on Windows.'])
  const misaligned = { ...release, localizedChanges: { 'ja-JP': ['only one'] } }
  assert.deepEqual(inAppChanges(misaligned, 'ja-JP'), ['Everywhere.', 'In the app and on Windows.'])
})

test('the bundled schema accepts scoped changes and refuses unknown channels', () => {
  assert.equal(releaseEntrySchema.safeParse(release).success, true)
  const unknown = { ...release, changes: [{ text: 'x', channels: ['ios'] }] }
  assert.equal(releaseEntrySchema.safeParse(unknown).success, false)
})
