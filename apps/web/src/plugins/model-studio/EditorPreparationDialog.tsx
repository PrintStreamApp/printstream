/**
 * Blocking feedback while the editor turns its live scene into saveable or sliceable 3MF bytes.
 *
 * Thumbnail capture and the client-side bake can take several seconds before the destination
 * surface has anything to show. The editor must stay untouched during that work because the
 * operation authors a snapshot of the state captured when the user clicked the action.
 */
import { Button, DialogActions, ModalClose, ModalDialog, Stack, Typography } from '@mui/joy'
import React from 'react'
import { BackAwareModal } from '../../components/BackAwareModal'
import { ProgressBar } from '../../components/ProgressBar'
import type { ChunkedLibraryUploadProgress } from '../../lib/chunkedLibraryUpload'
import { MODAL_CLOSE_CLEARANCE } from '../../lib/modalDialogLayout'
import { editorPreparationPresentation } from './lib/editorPreparationPresentation'
import { useTr } from '../../localization/i18n'

export type EditorPreparationAction = 'save' | 'slice'
export type SavePreparationPhase = 'checking' | 'creating'
export type SlicePreparationPhase = 'collecting' | 'applying' | 'uploading' | 'finalizing' | 'reconciling' | 'recovery-required'

export function EditorPreparationDialog({
  action,
  savePhase = 'checking',
  slicePhase = 'collecting',
  finalizing = false,
  transferProgress,
  handingOff = false,
  recoveryMessage,
  error,
  onCancel,
  onRetry,
  onRetryStatus,
  onStopWaiting
}: {
  action: EditorPreparationAction | null
  savePhase?: SavePreparationPhase
  slicePhase?: SlicePreparationPhase
  finalizing?: boolean
  transferProgress?: ChunkedLibraryUploadProgress | null
  /** The host is creating the slicing job; the dialog stays up (and cancellable) until it hands over. */
  handingOff?: boolean
  recoveryMessage?: string | null
  error?: string | null
  onCancel: () => void
  onRetry?: () => void
  onRetryStatus?: () => void
  onStopWaiting?: () => void
}) {
  const { tr } = useTr()
  if (!action) return null
  if (error) {
    const title = action === 'slice' ? tr('editor.dialogs.preparation.slice-failed-title') : tr('editor.dialogs.preparation.save-failed-title')
    return (
      <BackAwareModal open onClose={() => { onCancel() }}>
        <ModalDialog
          role="alertdialog"
          aria-modal="true"
          aria-labelledby={`editor-${action}-preparation-error-title`}
          sx={{ width: { xs: 'calc(100% - 24px)', sm: 420 } }}
        >
          <ModalClose />
          <Stack spacing={1.5}>
            <Typography id={`editor-${action}-preparation-error-title`} level="title-md" sx={{ paddingInlineEnd: MODAL_CLOSE_CLEARANCE }}>{title}</Typography>
            <Typography level="body-sm" color="danger">{error}</Typography>
          </Stack>
          <DialogActions>
            <Button variant="plain" color="neutral" onClick={onCancel}>{tr('common.close')}</Button>
            {onRetry && <Button variant="solid" onClick={onRetry}>{tr('editor.dialogs.preparation.try-again')}</Button>}
          </DialogActions>
        </ModalDialog>
      </BackAwareModal>
    )
  }
  const {
    reconciling,
    recoveryRequired,
    cancellationLocked,
    title,
    transferPercent,
    transferDescription,
    localDescription
  } = editorPreparationPresentation({ action, savePhase, slicePhase, finalizing, transferProgress, handingOff })
  const handleClose = () => {
    if (action === 'save' && (reconciling || recoveryRequired)) {
      onStopWaiting?.()
      return
    }
    if (!cancellationLocked) onCancel()
  }

  return (
    <BackAwareModal
      open
      onClose={handleClose}
    >
      <ModalDialog
        role="dialog"
        aria-modal="true"
        aria-labelledby={`editor-${action}-preparation-title`}
        sx={{ width: { xs: 'calc(100% - 24px)', sm: 420 } }}
      >
        {!cancellationLocked && <ModalClose />}
        {/* The title stays inside the live region, so it reserves the close button's room itself,
            while there is one. */}
        <Stack spacing={1.5} aria-live="polite">
          <Typography id={`editor-${action}-preparation-title`} level="title-md" sx={cancellationLocked ? undefined : { paddingInlineEnd: MODAL_CLOSE_CLEARANCE }}>{title}</Typography>
          {!recoveryRequired && <ProgressBar value={transferPercent} />}
          {transferDescription && (
            <Typography level="body-sm" textColor="text.tertiary">{transferDescription}</Typography>
          )}
          {localDescription && (
            <Typography level="body-sm" textColor="text.tertiary">{localDescription}</Typography>
          )}
          {cancellationLocked && !reconciling && !recoveryRequired && !transferDescription && (
            <Typography level="body-sm" textColor="text.tertiary">
              {tr('editor.dialogs.preparation.cannot-cancel')}
            </Typography>
          )}
          {reconciling && !transferDescription && (
            <Typography level="body-sm" textColor="text.tertiary">
              {action === 'save'
                ? tr('editor.dialogs.preparation.save-reconciling')
                : tr('editor.dialogs.preparation.slice-reconciling')}
            </Typography>
          )}
          {recoveryRequired && (
            <Stack spacing={0.75}>
              <Typography level="body-sm" textColor="text.tertiary">
                {action === 'save'
                  ? tr('editor.dialogs.preparation.save-recovery')
                  : tr('editor.dialogs.preparation.slice-recovery')}
              </Typography>
              {recoveryMessage && (
                <Typography level="body-xs" textColor="text.tertiary">{recoveryMessage}</Typography>
              )}
            </Stack>
          )}
        </Stack>
        {(reconciling || recoveryRequired) && (onRetryStatus || onStopWaiting || action === 'slice') && (
          <DialogActions>
            {action === 'save' && onStopWaiting && (
              <Button variant="plain" color="neutral" onClick={onStopWaiting}>{tr('editor.dialogs.preparation.stop-checking')}</Button>
            )}
            {action === 'slice' && (
              <Button variant="plain" color="neutral" onClick={onCancel}>{tr('common.cancel')}</Button>
            )}
            {recoveryRequired && onRetryStatus && <Button variant="solid" onClick={onRetryStatus}>{tr('editor.dialogs.preparation.retry-status')}</Button>}
          </DialogActions>
        )}
        {!cancellationLocked && !reconciling && !recoveryRequired && (
          <DialogActions>
            <Button variant="plain" color="neutral" onClick={onCancel}>{tr('common.cancel')}</Button>
          </DialogActions>
        )}
      </ModalDialog>
    </BackAwareModal>
  )
}
