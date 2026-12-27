/** How far a tool's background run has got: the line and the bar Mesh boolean and Cut show in their panels. */
import { Stack, Typography } from '@mui/joy'
import { ProgressBar } from '../../components/ProgressBar'
import { useTr, tr } from '../../localization/i18n'
import type { MeshBooleanProgress } from './lib/meshBooleanCore'

/** What the run is doing, in Studio's own stages. */
function stageLabel(progress: MeshBooleanProgress): string {
  if (progress.stage === 'preparing') return tr('editor.boolean.progress-preparing')
  if (progress.stage === 'painting') return tr('editor.boolean.progress-painting')
  return tr('editor.boolean.progress-computing')
}

export function ToolRunProgress({ progress }: { progress: MeshBooleanProgress }) {
  // Re-renders this when the shown language changes; `stageLabel` reads it.
  useTr()
  return (
    <Stack spacing={0.5}>
      <Typography level="body-xs" textColor="text.tertiary">{stageLabel(progress)}</Typography>
      <ProgressBar value={progress.fraction == null ? null : Math.round(progress.fraction * 100)} />
    </Stack>
  )
}
