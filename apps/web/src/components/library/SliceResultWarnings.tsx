import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined'
import WarningAmberRoundedIcon from '@mui/icons-material/WarningAmberRounded'
import { Alert, Stack, Typography } from '@mui/joy'
import type { SliceEngineWarning, SlicingMetadata } from '@printstream/shared'
import { SlicePlateFailures } from './SlicePlateFailures'
import { formatList, trTextOr, useTr } from '../../localization/i18n'
import { findSliceTemperatureClashes, type SliceTemperatureClash } from '../../lib/sliceTemperatureClashes'
import {
  groupSliceEngineWarnings,
  sliceEngineWarningGroupsNeedHeadings,
  type SliceEngineWarningScope
} from '../../lib/sliceEngineWarnings'

/**
 * Everything a finished slice warns about before anyone prints it. Nothing here failed the slice.
 *
 * Leads with the plates that are missing from the result ({@link SlicePlateFailures}). Then four
 * kinds, kept apart because they ask different things of the reader:
 * - Problems PrintStream predicts in the output (today: linked copies the engine mishandles when
 *   printing by object, printed together or left out of the G-code). Danger, because a missing part
 *   is a print that comes out wrong, with the way to fix it.
 * - Materials that should not share a plate ({@link TemperatureClashes}). Worked out here from the
 *   result's own materials.
 * - What to know about how it was sliced (`notices`), such as hotends that could not be read.
 * - What the slicing engine itself warned about ({@link EngineWarnings}).
 *
 * Counterparts: the API computes the predictions from the exact engine input
 * (`apps/api/src/lib/slice-input-warnings.ts`) and the slicer service collects the engine's
 * (`apps/slicer/src/engine-warnings.ts`), both onto `SlicingMetadata`, so for those this only renders.
 * Renders nothing when there are none, so callers can drop it in unconditionally.
 */
export function SliceResultWarnings({ metadata }: { metadata: SlicingMetadata }) {
  const { tr } = useTr()
  const warnings = metadata?.warnings ?? []
  const notices = metadata?.notices ?? []
  const engineWarnings = metadata?.engineWarnings ?? []
  const failedPlates = metadata?.failedPlates ?? []
  const temperatureClashes = findSliceTemperatureClashes(metadata)
  // Warnings the slicer had no room to send are still worth saying exist.
  const engineWarningsOmitted = metadata?.engineWarningsOmitted ?? 0
  const hasEngineWarnings = engineWarnings.length > 0 || engineWarningsOmitted > 0
  const hasOwnMessages = warnings.length > 0 || notices.length > 0 || failedPlates.length > 0 || temperatureClashes.length > 0
  if (!hasOwnMessages && !hasEngineWarnings) return null

  return (
    <Stack spacing={1}>
      <SlicePlateFailures failures={failedPlates} outcome="partial" />
      {warnings.length > 0 && (
        <Alert variant="soft" color="danger" startDecorator={<WarningAmberRoundedIcon />} sx={{ alignItems: 'flex-start' }}>
          <Stack spacing={0.5}>
            <Typography level="title-sm">{tr('library.slice.warnings-title')}</Typography>
            {warnings.map((warning) => (
              <Typography key={warning} level="body-sm">{warning}</Typography>
            ))}
            <Typography level="body-xs">
              {tr('library.slice.warnings-fix')}
            </Typography>
          </Stack>
        </Alert>
      )}
      {temperatureClashes.length > 0 && <TemperatureClashes clashes={temperatureClashes} />}
      {notices.length > 0 && (
        <Alert variant="soft" color="neutral" startDecorator={<InfoOutlinedIcon />} sx={{ alignItems: 'flex-start' }}>
          <Stack spacing={0.5} sx={{ minWidth: 0 }}>
            {notices.map((notice) => (
              <Typography key={notice.text} level="body-sm" sx={{ overflowWrap: 'anywhere' }}>{trTextOr(notice.message, notice.text)}</Typography>
            ))}
          </Stack>
        </Alert>
      )}
      {hasEngineWarnings && (
        <EngineWarnings
          warnings={engineWarnings}
          omitted={engineWarningsOmitted}
          slicedPlates={(metadata?.plates ?? []).map((plate) => plate.index)}
        />
      )}
    </Stack>
  )
}

/**
 * Plates that print hot and cool materials together. A warning only: the person may have meant it,
 * so it says the print can still go ahead.
 */
function TemperatureClashes({ clashes }: { clashes: SliceTemperatureClash[] }) {
  const { tr } = useTr()
  return (
    <Alert variant="soft" color="warning" startDecorator={<WarningAmberRoundedIcon />} sx={{ alignItems: 'flex-start' }}>
      <Stack spacing={0.5}>
        <Typography level="title-sm">{tr('library.slice.mixed-temperatures-title')}</Typography>
        {clashes.map(({ plates, materials }) => (
          <Typography key={materials.join()} level="body-sm">
            {tr('library.slice.mixed-temperatures', {
              count: plates.length,
              plates: formatList(plates.map(String)),
              materials: formatList(materials)
            })}
          </Typography>
        ))}
        <Typography level="body-xs">{tr('library.slice.mixed-temperatures-fix')}</Typography>
      </Stack>
    </Alert>
  )
}

/**
 * The slicing engine's own warnings, grouped per plate when the result has several plates.
 *
 * A warning PrintStream recognises arrives as catalog text; any other arrives in the engine's own
 * words. That text is untrusted engine output, so it is only ever rendered as text.
 */
function EngineWarnings({
  warnings,
  omitted,
  slicedPlates
}: {
  warnings: SliceEngineWarning[]
  /** Further warnings the slicer could not fit in the result. */
  omitted: number
  /** 1-based plates the result covers, for telling "every plate" from "this plate". */
  slicedPlates: number[]
}) {
  const { tr } = useTr()
  const groups = groupSliceEngineWarnings(warnings, slicedPlates)
  const showHeadings = sliceEngineWarningGroupsNeedHeadings(groups, slicedPlates.length)

  const scopeLabel = (scope: SliceEngineWarningScope): string | null => {
    if (scope.kind === 'plate') return tr('library.slice.plate-numbered', { number: scope.plate })
    if (scope.kind === 'all-plates') return tr('library.slice.engine-warnings-all-plates')
    return null
  }

  return (
    <Alert variant="soft" color="warning" startDecorator={<WarningAmberRoundedIcon />} sx={{ alignItems: 'flex-start' }}>
      <Stack spacing={0.75} sx={{ minWidth: 0 }}>
        <Typography level="title-sm">{tr('library.slice.engine-warnings-title')}</Typography>
        {groups.map((group) => {
          const label = showHeadings ? scopeLabel(group.scope) : null
          return (
            <Stack key={group.scope.kind === 'plate' ? `plate-${group.scope.plate}` : group.scope.kind} spacing={0.5}>
              {label && <Typography level="body-xs" fontWeight="lg">{label}</Typography>}
              {group.warnings.map((warning, index) => {
                // Our catalog text in the shown language when this build has it; otherwise the
                // English that always travels with the warning.
                const sentence = trTextOr(warning.message, warning.text ?? null)
                if (!sentence) return null
                return (
                  // Long engine wording (a file or object name) must wrap inside a 375px dialog.
                  <Typography key={`${index}-${sentence}`} level="body-sm" sx={{ overflowWrap: 'anywhere' }}>
                    {sentence}
                  </Typography>
                )
              })}
            </Stack>
          )
        })}
        {omitted > 0 && (
          <Typography level="body-xs">{tr('library.slice.engine-warnings-more', { count: omitted })}</Typography>
        )}
      </Stack>
    </Alert>
  )
}
