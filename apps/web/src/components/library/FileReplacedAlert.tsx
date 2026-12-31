import { Alert, Typography } from '@mui/joy'
import WarningAmberIcon from '@mui/icons-material/WarningAmber'
import { useTr } from '../../localization/i18n'

/**
 * Says why an open dialog went back to its starting values: its library file was replaced by an
 * upload, a restore or a version delete. Shown until the dialog closes, because the change can land
 * while nobody is looking at it.
 */
export function FileReplacedAlert(): JSX.Element {
  const { tr } = useTr()
  return (
    <Alert role="alert" variant="soft" color="warning" startDecorator={<WarningAmberIcon />} sx={{ alignItems: 'flex-start' }}>
      <div>
        <Typography level="title-sm">{tr('library.slice.file-replaced-title')}</Typography>
        <Typography level="body-sm">{tr('library.slice.file-replaced-detail')}</Typography>
      </div>
    </Alert>
  )
}
