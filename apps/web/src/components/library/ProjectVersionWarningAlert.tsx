import Alert from '@mui/joy/Alert'
import Checkbox from '@mui/joy/Checkbox'
import Typography from '@mui/joy/Typography'
import WarningAmberIcon from '@mui/icons-material/WarningAmber'
import type { SxProps } from '@mui/joy/styles/types'
import { formatBambuVersion } from '@printstream/shared'
import { useTr } from '../../localization/i18n'

/**
 * Warning + explicit opt-in for a project saved by a NEWER Bambu Studio than the selected slicer
 * engine.
 *
 * Bambu Studio refuses to open such a project outright: the CLI exits before loading anything, so
 * there is no setting or retry that gets past it. It does provide an escape hatch
 * (`--allow-newer-file`), which is what the checkbox enables, mirroring how Bambu Studio itself
 * lets you open a newer project after warning you.
 *
 * The opt-in is deliberate rather than automatic: bypassing the vendor's version gate means an
 * older engine may silently misread settings a newer one wrote, so a slice that SUCCEEDS is not
 * proof the G-code is correct. The copy says that plainly instead of implying the override is free.
 *
 * Counterpart: `allowNewerProjectFile` on the slice request (`packages/shared/src/slicing.ts`),
 * which the slicer turns into the CLI flag.
 */
export function ProjectVersionWarningAlert({ projectVersion, engineVersion, acknowledged, onAcknowledgedChange, sx }: {
  projectVersion: string | null
  engineVersion: string | null
  acknowledged: boolean
  onAcknowledgedChange: (next: boolean) => void
  sx?: SxProps
}): JSX.Element {
  const { tr } = useTr()
  const project = formatBambuVersion(projectVersion) ?? tr('library.slice.version-newer-fallback')
  const engine = formatBambuVersion(engineVersion) ?? tr('library.slice.version-this-fallback')
  return (
    <Alert variant="soft" color="warning" startDecorator={<WarningAmberIcon />} sx={[{ alignItems: 'flex-start' }, ...(Array.isArray(sx) ? sx : [sx])]}>
      <div>
        <Typography level="title-sm">{tr('library.slice.project-newer-title')}</Typography>
        <Typography level="body-sm">
          {tr('library.slice.project-newer-detail', { project, engine })}
        </Typography>
        <Checkbox
          size="sm"
          sx={{ mt: 1 }}
          checked={acknowledged}
          onChange={(event) => onAcknowledgedChange(event.target.checked)}
          label={tr('library.slice.project-newer-allow')}
        />
      </div>
    </Alert>
  )
}
