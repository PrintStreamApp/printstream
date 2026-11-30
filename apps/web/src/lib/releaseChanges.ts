/**
 * The shape both bundled changelogs share (the hosted product's and the installed apps'), and the
 * rule for which of a release's changes the in-app changelog shows, in which language.
 *
 * A change is a plain string, shown everywhere, or `{ text, channels }`, shown only on the channels
 * it names (app-standards REL-6). A localized release adds `localizedChanges`: one list per
 * translated wording catalog, in the English order, inheriting each change's channels. The release
 * scripts validate the files strictly before a release (`scripts/ci/release-changes.mjs`); this
 * schema only guards the shape the app reads.
 */
import { z } from 'zod'
import { DEFAULT_LOCALE, localeCatalogs, type Locale } from '@printstream/shared'

/** Every channel a change can name. */
const releaseChannelSchema = z.enum(['github', 'in-app', 'microsoft', 'play'])

const releaseChangeSchema = z.union([
  z.string().min(1),
  z.object({ text: z.string().min(1), channels: z.array(releaseChannelSchema).min(1) }).strict()
])

/** One release of a bundled changelog. */
export const releaseEntrySchema = z.object({
  version: z.string().min(1),
  releasedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  changes: z.array(releaseChangeSchema).min(1),
  localizedChanges: z.record(z.string(), z.array(z.string().min(1))).optional()
})

export type ReleaseEntry = z.infer<typeof releaseEntrySchema>

/**
 * The changes the in-app changelog shows for one release: those for the `in-app` channel, in the
 * reader's language when the release has it (en-CA reads en-US, fr-CA reads fr-FR), English
 * otherwise. A translation that does not line up with the English list is ignored in favour of
 * the English, so a malformed file never pairs a change with another change's translation.
 *
 * @param release one release of either changelog
 * @param locale the language the app is showing
 * @returns possibly empty when no change is for the in-app changelog
 */
export function inAppChanges(release: ReleaseEntry, locale: Locale): string[] {
  const catalog = localeCatalogs[locale]
  const translated = catalog === DEFAULT_LOCALE ? undefined : release.localizedChanges?.[catalog]
  const usable = translated?.length === release.changes.length ? translated : undefined

  return release.changes.flatMap((change, index) => {
    if (typeof change !== 'string' && !change.channels.includes('in-app')) return []
    return [usable?.[index] ?? (typeof change === 'string' ? change : change.text)]
  })
}
