import DeleteRoundedIcon from '@mui/icons-material/DeleteRounded'
import ErrorOutlineRoundedIcon from '@mui/icons-material/ErrorOutlineRounded'
import { Alert, Button, DialogActions, DialogContent, DialogTitle, ModalClose, ModalDialog, Typography, type ColorPaletteProp } from '@mui/joy'
import type { ReactNode } from 'react'
import { BackAwareModal as Modal } from './BackAwareModal'
import { useTr } from '../localization/i18n'

export function ConfirmActionDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel,
  color = 'danger',
  confirmDecorator = <DeleteRoundedIcon />,
  pending = false,
  confirmDisabled = false,
  error = null,
  onClose,
  onConfirm
}: {
  open: boolean
  title: ReactNode
  description: ReactNode
  confirmLabel: string
  cancelLabel?: string
  color?: ColorPaletteProp
  confirmDecorator?: ReactNode
  /** Disable only confirmation while keeping Cancel available after live authority changes. */
  confirmDisabled?: boolean
  pending?: boolean
  error?: string | null
  onClose: () => void
  onConfirm: () => void
}) {
  const { tr } = useTr()
  return (
    <Modal open={open} onClose={() => { if (!pending) onClose() }}>
      <ModalDialog variant="outlined" role="alertdialog" sx={{ width: { xs: '95vw', sm: 480 }, maxWidth: '95vw' }}>
        <ModalClose disabled={pending} />
        {title ? <DialogTitle>{title}</DialogTitle> : null}
        <DialogContent>
          {typeof description === 'string' ? (
            <Typography level="body-sm">{description}</Typography>
          ) : (
            description
          )}
          {error && (
            <Alert color="danger" variant="soft" startDecorator={<ErrorOutlineRoundedIcon />} sx={{ mt: 1.5 }}>
              {error}
            </Alert>
          )}
        </DialogContent>
        <DialogActions>
          <Button variant="plain" color="neutral" onClick={onClose} disabled={pending}>
            {cancelLabel ?? tr('common.cancel')}
          </Button>
          <Button
            variant="solid"
            color={color}
            loading={pending}
            disabled={confirmDisabled}
            startDecorator={confirmDecorator}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </DialogActions>
      </ModalDialog>
    </Modal>
  )
}
