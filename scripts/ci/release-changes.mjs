/**
 * The shared shape of a release's user-facing changes, for both changelogs (the hosted product's
 * and the installed companion apps'), and the one place that renders what each channel publishes
 * (app-standards REL-6, LIST-10).
 *
 * A release lists its English `changes`, newest release first in its changelog. Each change is a
 * plain string, which goes to every channel the changelog publishes to, or
 * `{ "text": "…", "channels": [...] }`, which goes only to the channels it names. A localized
 * release adds `localizedChanges`: one list per translated wording catalog (de-DE, es-ES, fr-FR,
 * ja-JP, pt-BR, zh-CN), in the same order as `changes` and inheriting each English change's
 * channels. The Canadian identities read en-US and fr-FR through the aliases.
 *
 * The checker measures exactly the text each store publisher sends, because the publishers send
 * `renderChannelNotes` unchanged. A publisher never truncates or drops a change to fit: the
 * check fails instead, before anything is published.
 *
 * No dependencies: the store publishers run from a bare checkout in CI, with no `npm ci`.
 */
import { DEFAULT_LOCALE, TRANSLATED_CATALOGS, catalogFor } from './locales.mjs'

/** Every channel a change can name: the GitHub Release, the in-app changelog, and each store. */
export const RELEASE_CHANNELS = ['github', 'in-app', 'microsoft', 'play']

/**
 * Each limited channel's "What's new" limit, in characters (Unicode code points). The GitHub
 * Release and the in-app changelog have none.
 */
export const CHANNEL_LIMITS = { microsoft: 1_500, play: 500 }

const CHANNEL_NAMES = { github: 'GitHub', 'in-app': 'in-app', microsoft: 'Microsoft Store', play: 'Google Play' }

/** The length a store counts: Unicode code points, so a CJK or accented character counts once. */
export function notesLength(text) {
  return [...String(text)].length
}

/** The English text of one change. */
export function changeText(change) {
  return typeof change === 'string' ? change : change.text
}

/**
 * Whether a change goes to a channel. A plain string goes to every channel.
 *
 * @param change one entry of a release's `changes`
 * @param {string} channel one of `RELEASE_CHANNELS`
 */
export function changeReachesChannel(change, channel) {
  return typeof change === 'string' || change.channels.includes(channel)
}

/**
 * The changes one channel shows in one language, in order.
 *
 * A release without `localizedChanges` (one from before localized releases) shows its English to
 * every language. That is right for the in-app changelog's history and for English channels, but a
 * store would publish it under every listing language, so `storeNotes` refuses it instead.
 *
 * @param release a validated changelog release
 * @param {string} channel one of `RELEASE_CHANNELS`
 * @param {string} locale one of the nine identities; an alias reads its target's wording
 * @returns {string[]} possibly empty when no change names the channel
 */
export function channelChanges(release, channel, locale = DEFAULT_LOCALE) {
  const catalog = catalogFor(locale)
  const translated = catalog === DEFAULT_LOCALE ? undefined : release.localizedChanges?.[catalog]
  return release.changes.flatMap((change, index) =>
    changeReachesChannel(change, channel) ? [translated?.[index] ?? changeText(change)] : [],
  )
}

/**
 * The exact text a channel publishes for one language.
 *
 * - `github`: the GitHub Release section, a "What's new" heading over one bullet per change.
 * - `play`: one `- ` bullet per line, the "What's new" text Google Play shows.
 * - `microsoft`: one change per line, the Partner Center `ReleaseNotes` field.
 *
 * @param release a validated changelog release
 * @param {'github' | 'play' | 'microsoft'} channel
 * @param {string} locale one of the nine identities
 * @returns {string} empty when no change names the channel
 */
export function renderChannelNotes(release, channel, locale = DEFAULT_LOCALE) {
  const changes = channelChanges(release, channel, locale)
  if (channel === 'github') {
    return changes.length ? ['## What\'s new', '', ...changes.map((change) => `- ${change}`), ''].join('\n') : ''
  }
  if (channel === 'play') return changes.map((change) => `- ${change}`).join('\n')
  if (channel === 'microsoft') return changes.join('\n')
  throw new Error(`No published notes format for the ${channel} channel.`)
}

/**
 * The notes one store publishes in one language, checked the way the publisher needs them.
 *
 * @param release a validated changelog release
 * @param {'play' | 'microsoft'} channel
 * @param {string} locale one of the nine identities
 * @returns {string} the text to send, unchanged
 * @throws when no change names the channel (a store release with no "What's new" is a missing
 *   note, REL-6), or the text is longer than the channel's limit
 */
export function storeNotes(release, channel, locale) {
  assertTranslated(release, channel, locale)
  const text = renderChannelNotes(release, channel, locale)
  if (!text) {
    throw new Error(
      `Release ${release.version} has no change for the ${channel} channel, so ${CHANNEL_NAMES[channel]} has no "What's new" text. `
      + `Add a change that names ${channel} (or names no channels), or do not publish this release there.`,
    )
  }
  assertWithinLimit(text, channel, locale, `Release ${release.version}`)
  return text
}

/**
 * Fails when a store would publish English under a translated listing language: the release has
 * no translation of every change for that language's wording catalog (REL-6). Validation already
 * requires `localizedChanges` on every release after a changelog's English-only cut-off, so this
 * catches the releases before it, and hand-built ones, the moment they meet a translated listing.
 */
function assertTranslated(release, channel, locale) {
  const catalog = catalogFor(locale)
  if (catalog === DEFAULT_LOCALE) return
  const translated = release.localizedChanges?.[catalog]
  if (Array.isArray(translated) && translated.length === release.changes.length) return
  throw new Error(
    `Release ${release.version} has no ${catalog} translation of its changes, so ${CHANNEL_NAMES[channel]} would show English in ${locale}. `
    + 'Add localizedChanges for every wording catalog, or publish this release to English listings only.',
  )
}

/** Fails when one channel's text in one language is over that channel's limit. */
function assertWithinLimit(text, channel, locale, label) {
  const limit = CHANNEL_LIMITS[channel]
  if (limit === undefined || notesLength(text) <= limit) return
  throw new Error(
    `${label}: the ${channel} notes in ${locale} are ${notesLength(text)} characters; ${CHANNEL_NAMES[channel]} allows ${limit}. `
    + 'Shorten the changes or narrow their channels; publishers never truncate.',
  )
}

/**
 * The channels every release must reach: each changelog has a GitHub Release and the in-app
 * dialog, and an entry with nothing for either would leave an empty Release body, or an unread
 * badge whose release the dialog cannot show.
 */
const REQUIRED_CHANNELS = ['github', 'in-app']

/**
 * Validates one release's `changes` and `localizedChanges`.
 *
 * @param release one parsed changelog release (its `version` is already validated)
 * @param {string} label names the release in errors, for example `Product changelog release 1`
 * @param {object} catalogue the changelog's rules
 * @param {readonly string[]} catalogue.channels the channels this changelog publishes to; a change
 *   may name only these, and the limited ones among them are checked in every language
 * @param {boolean} catalogue.requireLocalized whether this release must carry `localizedChanges`
 * @throws with an actionable message on the first problem found
 */
export function validateReleaseChanges(release, label, { channels, requireLocalized }) {
  const { changes } = release
  if (!Array.isArray(changes) || changes.length === 0) {
    throw new Error(`${label} must contain at least one non-empty change.`)
  }
  changes.forEach((change, index) => validateChange(change, `${label} change ${index + 1}`, channels))
  for (const channel of REQUIRED_CHANNELS) {
    if (!changes.some((change) => changeReachesChannel(change, channel))) {
      throw new Error(`${label} needs at least one change for the ${channel} channel (a plain string, or one that names ${channel}).`)
    }
  }

  // Translations: either none (a release from before localized releases) or all six.
  const { localizedChanges } = release
  if (localizedChanges === undefined) {
    if (requireLocalized) {
      throw new Error(`${label} must carry localizedChanges for ${TRANSLATED_CATALOGS.join(', ')}.`)
    }
  } else {
    validateLocalizedChanges(localizedChanges, changes.length, label)
  }

  // Each limited channel, in each language the release has.
  const languages = localizedChanges === undefined ? [DEFAULT_LOCALE] : [DEFAULT_LOCALE, ...TRANSLATED_CATALOGS]
  for (const channel of channels.filter((candidate) => CHANNEL_LIMITS[candidate] !== undefined)) {
    for (const locale of languages) assertWithinLimit(renderChannelNotes(release, channel, locale), channel, locale, label)
  }
}

/** Checks one English change: a non-empty single line, with an optional list of known channels. */
function validateChange(change, label, channels) {
  let text = change
  if (typeof change !== 'string') {
    if (!change || typeof change !== 'object' || Array.isArray(change)) {
      throw new Error(`${label} must be a string or { "text", "channels" }.`)
    }
    const extra = Object.keys(change).filter((key) => key !== 'text' && key !== 'channels')
    if (extra.length) throw new Error(`${label} has unknown fields: ${extra.join(', ')}.`)
    text = change.text
    validateChannels(change.channels, label, channels)
  }
  validateLine(text, label)
}

/** Checks a change's channel list: non-empty, no repeats, and only channels this changelog has. */
function validateChannels(value, label, channels) {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`${label} channels must be a non-empty list; leave a change as a plain string to send it everywhere.`)
  }
  for (const channel of value) {
    if (!channels.includes(channel)) {
      throw new Error(`${label} names channel ${JSON.stringify(channel)}; this changelog publishes to ${channels.join(', ')}.`)
    }
  }
  if (new Set(value).size !== value.length) throw new Error(`${label} repeats a channel.`)
}

/** Checks `localizedChanges`: exactly the six catalogs, each the same length as the English. */
function validateLocalizedChanges(localizedChanges, count, label) {
  if (!localizedChanges || typeof localizedChanges !== 'object' || Array.isArray(localizedChanges)) {
    throw new Error(`${label} localizedChanges must be an object keyed by wording catalog.`)
  }
  const keys = Object.keys(localizedChanges)
  const missing = TRANSLATED_CATALOGS.filter((catalog) => !keys.includes(catalog))
  const unknown = keys.filter((key) => !TRANSLATED_CATALOGS.includes(key))
  if (missing.length || unknown.length) {
    throw new Error(
      `${label} localizedChanges must hold exactly ${TRANSLATED_CATALOGS.join(', ')}`
      + `${missing.length ? `; missing ${missing.join(', ')}` : ''}`
      + `${unknown.length ? `; unexpected ${unknown.join(', ')} (en-US is "changes", and en-CA and fr-CA read en-US and fr-FR)` : ''}.`,
    )
  }
  for (const catalog of TRANSLATED_CATALOGS) {
    const lines = localizedChanges[catalog]
    if (!Array.isArray(lines) || lines.length !== count) {
      throw new Error(`${label} localizedChanges.${catalog} must list ${count} changes, one per English change in the same order.`)
    }
    lines.forEach((line, index) => {
      if (typeof line !== 'string') {
        throw new Error(`${label} localizedChanges.${catalog} change ${index + 1} must be a string; it inherits the English change's channels.`)
      }
      validateLine(line, `${label} localizedChanges.${catalog} change ${index + 1}`)
    })
  }
}

/** Checks that one change is a non-empty single line. */
function validateLine(text, label) {
  if (typeof text !== 'string' || text.trim() === '') throw new Error(`${label} must be a non-empty change.`)
  if (/[\r\n]/.test(text)) throw new Error(`${label} must fit on one line.`)
}

/**
 * Orders two SemVer strings: negative when `left` is older, zero when equal, positive when newer.
 * Build metadata is not used; prerelease identifiers follow SemVer's precedence rules.
 */
export function compareSemver(left, right) {
  const [leftCore, leftPrerelease] = splitSemver(left)
  const [rightCore, rightPrerelease] = splitSemver(right)
  const leftParts = leftCore.split('.').map(Number)
  const rightParts = rightCore.split('.').map(Number)
  for (let index = 0; index < 3; index += 1) {
    const difference = leftParts[index] - rightParts[index]
    if (difference !== 0) return difference
  }
  if (leftPrerelease == null) return rightPrerelease == null ? 0 : 1
  if (rightPrerelease == null) return -1

  const leftIds = leftPrerelease.split('.')
  const rightIds = rightPrerelease.split('.')
  for (let index = 0; index < Math.max(leftIds.length, rightIds.length); index += 1) {
    const leftId = leftIds[index]
    const rightId = rightIds[index]
    if (leftId == null) return -1
    if (rightId == null) return 1
    if (leftId === rightId) continue
    const leftNumeric = /^\d+$/.test(leftId)
    const rightNumeric = /^\d+$/.test(rightId)
    if (leftNumeric && rightNumeric) return Number(leftId) - Number(rightId)
    if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1
    return leftId.localeCompare(rightId)
  }
  return 0
}

function splitSemver(version) {
  const prereleaseIndex = version.indexOf('-')
  return prereleaseIndex < 0
    ? [version, undefined]
    : [version.slice(0, prereleaseIndex), version.slice(prereleaseIndex + 1)]
}
