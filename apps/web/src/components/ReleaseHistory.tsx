/**
 * The release list both changelog dialogs show (the hosted product's and the installed apps'):
 * newest first, the running version marked, and each release's in-app changes in the language the
 * app is showing, or English when the release has no translation (`inAppChanges`).
 */
import { Chip, Divider, Stack, Typography } from '@mui/joy'
import { currentDisplayLocale, useTr } from '../localization/i18n'
import { formatDateOnly } from '../lib/dateOnly'
import { inAppChanges, type ReleaseEntry } from '../lib/releaseChanges'

/**
 * @param releases the changelog's releases, newest first
 * @param currentVersion the running version, marked "Current"
 * @param emptyText shown when the changelog has no release to show
 */
export function ReleaseHistory({
  releases,
  currentVersion,
  emptyText
}: {
  releases: readonly ReleaseEntry[]
  currentVersion: string
  emptyText: string
}) {
  // `useTr` re-renders this list when the shown language changes, so the changes follow it.
  const { tr } = useTr()
  const locale = currentDisplayLocale()

  // The release checks require an in-app change in every release, so none is left empty here.
  const shown = releases.map((release) => ({ release, changes: inAppChanges(release, locale) }))

  if (shown.length === 0) {
    return (
      <Typography level="body-sm" textColor="text.tertiary">
        {emptyText}
      </Typography>
    )
  }

  return (
    <Stack spacing={2} divider={<Divider />}>
      {shown.map(({ release, changes }) => (
        <Stack key={release.version} spacing={1}>
          <Stack direction="row" spacing={1} alignItems="center" useFlexGap sx={{ flexWrap: 'wrap' }}>
            <Typography level="title-md" sx={{ fontFamily: 'code' }}>
              v{release.version}
            </Typography>
            {release.version === currentVersion && (
              <Chip size="sm" variant="soft" color="primary">{tr('changelog.current')}</Chip>
            )}
            <Typography level="body-xs" textColor="text.tertiary">
              {formatDateOnly(release.releasedOn)}
            </Typography>
          </Stack>
          <Stack component="ul" spacing={0.75} sx={{ m: 0, pl: 2.5 }}>
            {changes.map((change, index) => (
              <Typography key={`${release.version}-${index}`} component="li" level="body-sm">
                {change}
              </Typography>
            ))}
          </Stack>
        </Stack>
      ))}
    </Stack>
  )
}
