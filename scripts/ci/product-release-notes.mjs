/**
 * Renders the approved product changelog entry as Markdown for the public GitHub Release.
 * The publishing workflow adds image instructions, GitHub's technical change list, and the
 * outward-facing disclosure around this canonical user-facing section.
 */
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { readProductChangelog } from './product-changelog.mjs'
import { renderChannelNotes } from './release-changes.mjs'

/**
 * Returns the approved English changes for one product version that name the `github` channel
 * (or no channel), as GitHub-flavoured Markdown.
 *
 * @param {string} version the product SemVer being released
 * @param {string} [root] the repository root
 * @throws when the version has no entry, or none of its changes reaches GitHub
 */
export function renderProductReleaseNotes(version, root = process.cwd()) {
  const release = readProductChangelog(root).find((candidate) => candidate.version === version)
  if (!release) {
    throw new Error(`Product changelog has no approved entry for ${version}.`)
  }

  const notes = renderChannelNotes(release, 'github')
  if (!notes) {
    throw new Error(`Product changelog entry ${version} has no change for the github channel, so its GitHub Release would have no notes.`)
  }
  return notes
}

const invokedPath = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : null
if (invokedPath === import.meta.url) {
  const version = process.argv[2]
  if (!version) throw new Error('Usage: node scripts/ci/product-release-notes.mjs <version>')
  process.stdout.write(renderProductReleaseNotes(version))
}
