import ErrorOutlineRoundedIcon from '@mui/icons-material/ErrorOutlineRounded'
import { Alert, Stack, Typography } from '@mui/joy'
import type { SlicePlateFailure } from '@printstream/shared'
import { trTextOr, useTr } from '../../localization/i18n'

/**
 * The plates of an all-plates slice that could not be sliced, each with its reason. Renders nothing
 * when there are none.
 *
 * @param outcome What it means for the rest: `running` while other plates are still being sliced,
 *   `partial` when the result holds only those, `failed` when no plate succeeded.
 */
export function SlicePlateFailures({ failures, outcome }: {
  failures: readonly SlicePlateFailure[]
  outcome: 'running' | 'partial' | 'failed'
}) {
  const { tr } = useTr()
  if (failures.length === 0) return null

  return (
    <Alert variant="soft" color="danger" startDecorator={<ErrorOutlineRoundedIcon />} sx={{ alignItems: 'flex-start' }}>
      <Stack spacing={0.75} sx={{ minWidth: 0 }}>
        <Typography level="title-sm">{tr('library.slice.plate-failures-title', { count: failures.length })}</Typography>
        {failures.map((failure) => {
          const reason = trTextOr(failure.message, failure.text ?? null)
          return (
            // The engine's own words (an object name) can be long, and must wrap in a 375px dialog.
            <Typography key={failure.plate} level="body-sm" sx={{ overflowWrap: 'anywhere' }}>
              <Typography fontWeight="lg">{tr('library.slice.plate-numbered', { number: failure.plate })}</Typography>
              {reason ? <><br />{reason}</> : null}
            </Typography>
          )
        })}
        {outcome === 'running' && <Typography level="body-xs">{tr('library.slice.plate-failures-running')}</Typography>}
        {outcome === 'partial' && <Typography level="body-xs">{tr('library.slice.plate-failures-result')}</Typography>}
      </Stack>
    </Alert>
  )
}
