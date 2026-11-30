/**
 * Validates the committed product changelog consumed by the web footer. Ordinary validation permits
 * the initial empty catalogue; release validation additionally requires notes for the product
 * version being published.
 *
 * The change shape (plain or channel-scoped changes, `localizedChanges`) is shared with the
 * companion changelog and documented in `release-changes.mjs`. The hosted product publishes to the
 * GitHub Release and the in-app changelog only, so its changes may name only those channels.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { readProductVersion } from './product-version.mjs'
import { compareSemver, validateReleaseChanges } from './release-changes.mjs'

/** The channels the hosted product's notes reach. */
export const PRODUCT_CHANNELS = ['github', 'in-app']

/**
 * The last product release written in English only. Every newer release must carry
 * `localizedChanges`; this one and older ones stay valid without it.
 */
export const PRODUCT_LAST_ENGLISH_ONLY_VERSION = '1.3.25'

const NUMERIC_IDENTIFIER = '(?:0|[1-9][0-9]*)'
const PRERELEASE_IDENTIFIER = `(?:${NUMERIC_IDENTIFIER}|[0-9]*[A-Za-z-][0-9A-Za-z-]*)`
const SEMVER_PATTERN = new RegExp(
  `^${NUMERIC_IDENTIFIER}\\.${NUMERIC_IDENTIFIER}\\.${NUMERIC_IDENTIFIER}`
  + `(?:-${PRERELEASE_IDENTIFIER}(?:\\.${PRERELEASE_IDENTIFIER})*)?$`
)
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

/** Returns the validated release list, failing with an actionable catalogue error. */
export function readProductChangelog(root = process.cwd(), { requireCurrent = false } = {}) {
  const changelogPath = path.join(root, 'apps', 'web', 'src', 'product-changelog.json')
  const parsed = JSON.parse(readFileSync(changelogPath, 'utf8'))
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.releases)) {
    throw new Error('Product changelog must contain a releases array.')
  }

  const versions = new Set()
  for (const [index, release] of parsed.releases.entries()) {
    const label = `Product changelog release ${index + 1}`
    if (!release || typeof release !== 'object') throw new Error(`${label} must be an object.`)
    if (typeof release.version !== 'string' || !SEMVER_PATTERN.test(release.version)) {
      throw new Error(`${label} has an invalid SemVer.`)
    }
    if (versions.has(release.version)) throw new Error(`Product changelog repeats version ${release.version}.`)
    versions.add(release.version)
    const previousRelease = parsed.releases[index - 1]
    if (previousRelease && compareSemver(previousRelease.version, release.version) <= 0) {
      throw new Error('Product changelog releases must be ordered newest first.')
    }
    if (typeof release.releasedOn !== 'string' || !isCalendarDate(release.releasedOn)) {
      throw new Error(`${label} has an invalid releasedOn date; use YYYY-MM-DD.`)
    }
    validateReleaseChanges(release, label, {
      channels: PRODUCT_CHANNELS,
      requireLocalized: compareSemver(release.version, PRODUCT_LAST_ENGLISH_ONLY_VERSION) > 0
    })
  }

  if (requireCurrent) {
    const currentVersion = readProductVersion(root)
    if (parsed.releases[0]?.version !== currentVersion) {
      throw new Error(`Product changelog must start with the release being published, ${currentVersion}.`)
    }
  }
  return parsed.releases
}

function isCalendarDate(value) {
  if (!DATE_PATTERN.test(value)) return false
  const date = new Date(`${value}T12:00:00Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

const invokedPath = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : null
if (invokedPath === import.meta.url) {
  const releases = readProductChangelog(process.cwd(), {
    requireCurrent: process.argv.includes('--require-current')
  })
  console.log(`Validated ${releases.length} product changelog release${releases.length === 1 ? '' : 's'}.`)
}
