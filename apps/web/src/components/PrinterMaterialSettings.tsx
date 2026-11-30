/** Keeps printer compatibility overrides in a secondary dialog beside inventory actions. */
import { useState, type ReactNode } from 'react'
import { Button, DialogActions, DialogContent, DialogTitle, ModalClose, ModalDialog, Stack, Typography } from '@mui/joy'
import { BackAwareModal } from './BackAwareModal'
import { useTr } from '../localization/i18n'

/** Edits the parent draft only; the slot dialog's Save sends the settings to the printer. */
export function PrinterMaterialSettings({ error, children, libraryAction }: {
  error: string | null
  children: ReactNode
  libraryAction?: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const { tr } = useTr()
  return (
    <Stack spacing={0.5}>
      <Stack direction="row" alignItems="stretch" sx={{
        gap: 1,
        width: '100%',
        display: 'grid',
        gridAutoFlow: 'column',
        gridAutoColumns: 'minmax(0, 1fr)',
        '& > *': { minWidth: 0 },
        '& > * > button': { width: '100%', height: '100%' }
      }}>
        {libraryAction}
        <Button variant="plain" size="sm" color={error ? 'danger' : 'primary'} aria-haspopup="dialog" onClick={() => setOpen(true)}>
          {tr('printer.material.advanced')}
        </Button>
      </Stack>
      {error && <Typography level="body-xs" color="danger">{tr('printer.material.choose-compatible')}</Typography>}
      <BackAwareModal open={open} onClose={() => setOpen(false)}>
        <ModalDialog variant="outlined" sx={{ width: 'min(440px, 100%)' }}>
          <ModalClose />
          <DialogTitle>{tr('printer.material.settings-title')}</DialogTitle>
          <DialogContent>
            <Stack spacing={2}>
              <Typography level="body-sm">
                {tr('printer.material.settings-explainer')}
              </Typography>
              {children}
              <Typography level="body-xs" textColor="text.tertiary">{tr('printer.material.save-hint')}</Typography>
            </Stack>
          </DialogContent>
          <DialogActions>
            <Button onClick={() => setOpen(false)}>{tr('common.done')}</Button>
          </DialogActions>
        </ModalDialog>
      </BackAwareModal>
    </Stack>
  )
}
