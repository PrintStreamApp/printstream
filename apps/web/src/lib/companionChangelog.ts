/**
 * Owns the installed companion-app changelog and its per-device unread rule.
 * Release validation keeps its newest entry aligned with the package metadata.
 */
import { z } from 'zod'
import rawChangelog from '../companion-changelog.json'
import { getUnreadReleaseEntries } from './releaseUnread'
import { releaseEntrySchema, type ReleaseEntry } from './releaseChanges'

const companionChangelogSchema = z.object({
  releases: z.array(releaseEntrySchema)
})

export type CompanionRelease = ReleaseEntry

/** Installed-app release notes embedded in the web build, newest first. */
export const companionReleases = companionChangelogSchema.parse(rawChangelog).releases

/** Returns unread companion releases through the installed version, using its existing read marker. */
export function getUnreadCompanionReleases(currentVersion: string, lastReadVersion: string | null, releases: ReadonlyArray<CompanionRelease> = companionReleases): readonly CompanionRelease[] {
  return getUnreadReleaseEntries(currentVersion, lastReadVersion, releases)
}

/** Returns whether the installed app has release notes this device has not opened yet. */
export function hasUnreadCompanionRelease(
  currentVersion: string,
  lastReadVersion: string | null,
  releases: ReadonlyArray<CompanionRelease> = companionReleases
): boolean {
  return getUnreadCompanionReleases(currentVersion, lastReadVersion, releases).length > 0
}
