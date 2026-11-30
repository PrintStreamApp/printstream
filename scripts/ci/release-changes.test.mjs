import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  CHANNEL_LIMITS,
  RELEASE_CHANNELS,
  channelChanges,
  compareSemver,
  renderChannelNotes,
  storeNotes,
  validateReleaseChanges
} from './release-changes.mjs'

const CATALOGS = ['es-ES', 'fr-FR', 'de-DE', 'zh-CN', 'pt-BR', 'ja-JP']

/** A localized release: one change everywhere, one for Play only, one for GitHub and Windows. */
function release(overrides = {}) {
  return {
    version: '2.0.0',
    releasedOn: '2026-12-01',
    changes: [
      'Everywhere.',
      { text: 'Phone only.', channels: ['play'] },
      { text: 'Windows only.', channels: ['github', 'microsoft'] }
    ],
    localizedChanges: Object.fromEntries(
      CATALOGS.map((catalog) => [catalog, [`${catalog} everywhere.`, `${catalog} phone only.`, `${catalog} Windows only.`]])
    ),
    ...overrides
  }
}

const ALL = { channels: RELEASE_CHANNELS, requireLocalized: true }

test('each channel gets only its changes, in the English order', () => {
  assert.deepEqual(channelChanges(release(), 'in-app'), ['Everywhere.'])
  assert.deepEqual(channelChanges(release(), 'play'), ['Everywhere.', 'Phone only.'])
  assert.deepEqual(channelChanges(release(), 'microsoft'), ['Everywhere.', 'Windows only.'])
  assert.deepEqual(channelChanges(release(), 'github'), ['Everywhere.', 'Windows only.'])
})

test('translations inherit the English channels, and aliases read their target', () => {
  assert.deepEqual(channelChanges(release(), 'play', 'ja-JP'), ['ja-JP everywhere.', 'ja-JP phone only.'])
  assert.deepEqual(channelChanges(release(), 'play', 'fr-CA'), ['fr-FR everywhere.', 'fr-FR phone only.'])
  assert.deepEqual(channelChanges(release(), 'play', 'en-CA'), ['Everywhere.', 'Phone only.'])
  // A release from before translations shows its English in every language (the in-app history).
  const english = release({ localizedChanges: undefined })
  assert.deepEqual(channelChanges(english, 'microsoft', 'de-DE'), ['Everywhere.', 'Windows only.'])
})

test('a store never publishes English under a translated language', () => {
  const english = release({ localizedChanges: undefined })
  assert.equal(storeNotes(english, 'microsoft', 'en-US'), 'Everywhere.\nWindows only.')
  assert.equal(storeNotes(english, 'play', 'en-CA'), '- Everywhere.\n- Phone only.')
  assert.throws(() => storeNotes(english, 'microsoft', 'de-DE'), /Release 2\.0\.0 has no de-DE translation of its changes, so Microsoft Store would show English in de-DE/)
  assert.throws(() => storeNotes(english, 'play', 'fr-CA'), /no fr-FR translation/)
  // A hand-built release missing one catalog, or one change, is refused the same way.
  const partial = release()
  delete partial.localizedChanges['ja-JP']
  partial.localizedChanges['pt-BR'] = partial.localizedChanges['pt-BR'].slice(1)
  assert.throws(() => storeNotes(partial, 'play', 'ja-JP'), /no ja-JP translation/)
  assert.throws(() => storeNotes(partial, 'play', 'pt-BR'), /no pt-BR translation/)
  assert.equal(storeNotes(partial, 'play', 'de-DE'), '- de-DE everywhere.\n- de-DE phone only.')
})

test('renders exactly what each publisher sends', () => {
  assert.equal(renderChannelNotes(release(), 'github'), "## What's new\n\n- Everywhere.\n- Windows only.\n")
  assert.equal(renderChannelNotes(release(), 'play', 'de-DE'), '- de-DE everywhere.\n- de-DE phone only.')
  assert.equal(renderChannelNotes(release(), 'microsoft', 'zh-CN'), 'zh-CN everywhere.\nzh-CN Windows only.')
  assert.equal(renderChannelNotes(release({ changes: [{ text: 'Phone only.', channels: ['play'] }], localizedChanges: undefined }), 'github'), '')
})

test('store notes fail when empty for Play or over a limit, and never truncate', () => {
  const playless = release({ changes: [{ text: 'Windows only.', channels: ['microsoft'] }], localizedChanges: undefined })
  assert.throws(() => storeNotes(playless, 'play', 'en-US'), /no change for the play channel/)
  assert.equal(storeNotes(playless, 'microsoft', 'en-US'), 'Windows only.')
  assert.throws(() => storeNotes(release({ changes: [{ text: 'Phone only.', channels: ['play'] }], localizedChanges: undefined }), 'microsoft', 'en-US'), /no change for the microsoft channel/)

  const long = release()
  long.localizedChanges['pt-BR'][1] = 'x'.repeat(CHANNEL_LIMITS.play)
  assert.throws(() => storeNotes(long, 'play', 'pt-BR'), /play notes in pt-BR are 522 characters; Google Play allows 500/)
  assert.doesNotThrow(() => storeNotes(long, 'play', 'en-US'))
  // The change is Play-only, so the long text does not count against the Microsoft limit.
  assert.doesNotThrow(() => storeNotes(long, 'microsoft', 'pt-BR'))
})

test('validation accepts plain and channel-scoped changes with all six translations', () => {
  assert.doesNotThrow(() => validateReleaseChanges(release(), 'Release', ALL))
  assert.doesNotThrow(() => validateReleaseChanges(release({ localizedChanges: undefined }), 'Release', { ...ALL, requireLocalized: false }))
})

test('validation rejects malformed changes and channels', () => {
  const check = (overrides, options = ALL) => () => validateReleaseChanges(release(overrides), 'Release', options)
  assert.throws(check({ changes: [] }), /at least one non-empty change/)
  assert.throws(check({ changes: ['Line\nbreak'], localizedChanges: undefined }, { ...ALL, requireLocalized: false }), /fit on one line/)
  assert.throws(check({ changes: [{ text: ' ', channels: ['play'] }], localizedChanges: undefined }, { ...ALL, requireLocalized: false }), /non-empty change/)
  assert.throws(check({ changes: [{ text: 'A.', channels: [] }], localizedChanges: undefined }, { ...ALL, requireLocalized: false }), /non-empty list/)
  assert.throws(check({ changes: [{ text: 'A.', channels: ['ios'] }], localizedChanges: undefined }, { ...ALL, requireLocalized: false }), /names channel "ios"/)
  assert.throws(check({ changes: [{ text: 'A.', channels: ['play', 'play'] }], localizedChanges: undefined }, { ...ALL, requireLocalized: false }), /repeats a channel/)
  assert.throws(check({ changes: [{ text: 'A.', channel: 'play' }], localizedChanges: undefined }, { ...ALL, requireLocalized: false }), /unknown fields: channel/)
  // Every release reaches the GitHub Release and the in-app dialog.
  assert.throws(check({ changes: [{ text: 'A.', channels: ['play', 'in-app'] }], localizedChanges: undefined }, { ...ALL, requireLocalized: false }), /at least one change for the github channel/)
  assert.throws(check({ changes: [{ text: 'A.', channels: ['github'] }], localizedChanges: undefined }, { ...ALL, requireLocalized: false }), /at least one change for the in-app channel/)
  // A changelog limited to github and in-app refuses a store channel.
  assert.throws(check({}, { channels: ['github', 'in-app'], requireLocalized: true }), /names channel "play"; this changelog publishes to github, in-app/)
})

test('validation requires matching translations when the release is localized', () => {
  const check = (edit) => () => {
    const candidate = release()
    edit(candidate)
    validateReleaseChanges(candidate, 'Release', ALL)
  }
  assert.throws(check((candidate) => { delete candidate.localizedChanges }), /must carry localizedChanges/)
  assert.throws(check((candidate) => { delete candidate.localizedChanges['ja-JP'] }), /missing ja-JP/)
  assert.throws(check((candidate) => { candidate.localizedChanges['fr-CA'] = [] }), /unexpected fr-CA/)
  assert.throws(check((candidate) => { candidate.localizedChanges['en-US'] = [] }), /unexpected en-US/)
  assert.throws(check((candidate) => { candidate.localizedChanges['de-DE'].pop() }), /de-DE must list 3 changes/)
  assert.throws(check((candidate) => { candidate.localizedChanges['zh-CN'][0] = '' }), /zh-CN change 1 must be a non-empty change/)
  assert.throws(check((candidate) => { candidate.localizedChanges['es-ES'][2] = 'Dos\nlíneas' }), /es-ES change 3 must fit on one line/)
  assert.throws(check((candidate) => { candidate.localizedChanges['pt-BR'][1] = { text: 'x', channels: ['play'] } }), /must be a string; it inherits/)
})

test('validation checks every limited channel in every language, counting characters', () => {
  const candidate = release()
  candidate.localizedChanges['ja-JP'][2] = '日'.repeat(CHANNEL_LIMITS.microsoft)
  assert.throws(() => validateReleaseChanges(candidate, 'Release', ALL), /Release: the microsoft notes in ja-JP are 1518 characters; Microsoft Store allows 1500/)
  // The same text is fine for a changelog that does not publish to the Microsoft Store.
  candidate.changes[1] = 'Phone only, now everywhere.'
  candidate.changes[2] = 'Windows only, now everywhere.'
  assert.doesNotThrow(() => validateReleaseChanges(candidate, 'Release', { channels: ['github', 'in-app'], requireLocalized: true }))
})

test('compareSemver orders releases and prereleases', () => {
  assert.ok(compareSemver('1.3.26', '1.3.25') > 0)
  assert.ok(compareSemver('1.10.0', '1.9.9') > 0)
  assert.equal(compareSemver('1.3.25', '1.3.25'), 0)
  assert.ok(compareSemver('1.4.0-rc.1', '1.4.0') < 0)
})
