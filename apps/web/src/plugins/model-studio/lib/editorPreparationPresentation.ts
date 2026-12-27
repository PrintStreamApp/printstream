/**
 * Chooses the editor preparation dialog's copy and progress from save/slice state.
 * A completed browser upload becomes a server wait during commit or reconciliation;
 * leaving its progress at 100% would suggest the visible file was already saved.
 */
import { formatBytes } from '@printstream/shared'
import type { ChunkedLibraryUploadProgress } from '../../../lib/chunkedLibraryUpload'
import type {
  EditorPreparationAction,
  SavePreparationPhase,
  SlicePreparationPhase
} from '../EditorPreparationDialog'
import { tr } from '../../../localization/i18n'

const SLICE_TITLES: Record<SlicePreparationPhase, () => string> = {
  collecting: () => tr('editor.preparation.slice-collecting'),
  applying: () => tr('editor.preparation.slice-applying'),
  uploading: () => tr('editor.preparation.slice-uploading'),
  finalizing: () => tr('editor.preparation.slice-finalizing'),
  reconciling: () => tr('editor.preparation.slice-reconciling'),
  'recovery-required': () => tr('editor.preparation.slice-recovery-required')
}

interface PreparationPresentationOptions {
  action: EditorPreparationAction
  savePhase: SavePreparationPhase
  slicePhase: SlicePreparationPhase
  finalizing: boolean
  transferProgress?: ChunkedLibraryUploadProgress | null
  /** The host is creating the slicing job from the staged snapshot; upload progress is over. */
  handingOff?: boolean
}

interface PreparationDialogStateOptions {
  slicePreparationError: string | null
  preparingSlice: boolean
  savePreparationError: string | null
  preparingSave: boolean
  recoveryMessage: string | null
  savePreparationReconciling: boolean
  slicePreparationPhase: SlicePreparationPhase
  /** The host holds the staged snapshot and is creating its job. */
  sliceHandingOff?: boolean
}

/**
 * Choose which preparation operation owns the blocking dialog and its phase.
 * A slice stays visible until the host's `onSlice` settles, including while the host creates its
 * job, so the dialog hands straight over to the host's result dialog instead of uncovering the
 * editor in between. The host's own busy flag (`slicing`) does not decide this: the public editor
 * raises it before the bake has even started.
 */
export function editorPreparationDialogState(options: PreparationDialogStateOptions): {
  action: EditorPreparationAction | null
  slicePhase: SlicePreparationPhase
  handingOff: boolean
} {
  let action: EditorPreparationAction | null = null
  if (options.slicePreparationError || options.preparingSlice) {
    action = 'slice'
  } else if (options.savePreparationError || options.preparingSave) {
    action = 'save'
  }

  let slicePhase = options.slicePreparationPhase
  if (options.recoveryMessage) {
    slicePhase = 'recovery-required'
  } else if (options.preparingSave && options.savePreparationReconciling) {
    slicePhase = 'reconciling'
  }
  const handingOff = action === 'slice' && !options.slicePreparationError && options.sliceHandingOff === true
  return { action, slicePhase, handingOff }
}

/** Return visible status and cancellation policy for one preparation state. */
export function editorPreparationPresentation(options: PreparationPresentationOptions) {
  const { action, savePhase, slicePhase, finalizing, transferProgress, handingOff = false } = options
  const reconciling = slicePhase === 'reconciling'
  const recoveryRequired = slicePhase === 'recovery-required'
  const committing = finalizing || slicePhase === 'finalizing'
  // A hidden slice snapshot can be abandoned, even while the host creates its job (the host then
  // cancels that job, see `sliceJobSubmission`); a visible save may already have committed.
  const cancellationLocked = action === 'save' && (committing || reconciling || recoveryRequired)
  // The upload's last progress report goes stale once the host takes over (it often still read
  // "0 B of ... transferred"), so the hand-off step shows only its own title.
  const startingSlice = action === 'slice' && handingOff && !reconciling && !recoveryRequired
  const browserUploadComplete = transferProgress?.phase === 'uploading-to-server' &&
    transferProgress.totalBytes > 0 && transferProgress.uploadedBytes >= transferProgress.totalBytes
  const waitingAfterUpload = browserUploadComplete && (committing || reconciling || recoveryRequired)
  const effectiveTransferPhase = waitingAfterUpload ? 'waiting-for-server' : transferProgress?.phase
  const waitingWithCompleteUpload = effectiveTransferPhase === 'waiting-for-server' && Boolean(
    transferProgress && transferProgress.totalBytes > 0 &&
    transferProgress.uploadedBytes >= transferProgress.totalBytes
  )

  let transferTitle: string | null = null
  switch (effectiveTransferPhase) {
    case 'uploading-to-server':
      transferTitle = action === 'save' ? tr('editor.preparation.uploading') : tr('editor.preparation.slice-uploading')
      break
    case 'sending-to-bridge':
      transferTitle = action === 'save' ? tr('editor.preparation.saving-to-library') : tr('editor.preparation.making-available')
      break
    case 'waiting-for-server':
      if (waitingWithCompleteUpload) {
        transferTitle = action === 'save' ? tr('editor.preparation.saving-to-library') : tr('editor.preparation.upload-complete')
      } else {
        transferTitle = action === 'save' ? tr('editor.preparation.uploading') : tr('editor.preparation.slice-uploading')
      }
      break
    case 'finalizing':
      transferTitle = action === 'save' ? tr('editor.preparation.adding-to-library') : tr('editor.preparation.slice-finalizing')
      break
  }

  let title: string
  if (recoveryRequired) {
    title = action === 'save' ? tr('editor.preparation.save-not-confirmed') : SLICE_TITLES['recovery-required']()
  } else if (reconciling) {
    title = action === 'save' ? tr('editor.preparation.checking-save') : tr('editor.preparation.checking-ready')
  } else if (startingSlice) {
    title = tr('editor.preparation.slice-starting')
  } else if (transferTitle) {
    title = transferTitle
  } else if (action === 'slice') {
    title = SLICE_TITLES[slicePhase]()
  } else if (cancellationLocked) {
    title = tr('editor.preparation.adding-to-library')
  } else {
    title = savePhase === 'checking' ? tr('editor.preparation.checking-newer') : tr('editor.preparation.creating-file')
  }

  let transferPercent: number | null = null
  if (!startingSlice && !reconciling && !waitingWithCompleteUpload && transferProgress && transferProgress.totalBytes > 0) {
    const phase = transferProgress.phase
    if (phase === 'uploading-to-server' || phase === 'waiting-for-server' ||
      (phase === 'sending-to-bridge' && transferProgress.uploadedBytes > 0)) {
      transferPercent = Math.min(100, Math.round(
        (transferProgress.uploadedBytes / transferProgress.totalBytes) * 100
      ))
    }
  }

  let transferDescription: string | null = null
  if (!startingSlice && !reconciling && !recoveryRequired) {
    if (waitingWithCompleteUpload) {
      transferDescription = action === 'save'
        ? tr('editor.preparation.upload-complete-waiting')
        : tr('editor.preparation.waiting-check')
    } else if (transferProgress?.phase === 'uploading-to-server') {
      transferDescription = tr('editor.preparation.uploaded-of', { uploaded: formatBytes(transferProgress.uploadedBytes), total: formatBytes(transferProgress.totalBytes) })
    } else if (transferProgress?.phase === 'sending-to-bridge') {
      const values = { uploaded: formatBytes(transferProgress.uploadedBytes), total: formatBytes(transferProgress.totalBytes) }
      transferDescription = action === 'save'
        ? tr('editor.preparation.transferred-to-library', values)
        : tr('editor.preparation.transferred-for-slicing', values)
    } else if (transferProgress?.phase === 'waiting-for-server') {
      transferDescription = transferProgress.uploadedBytes > 0
        ? tr('editor.preparation.uploaded-waiting', { uploaded: formatBytes(transferProgress.uploadedBytes), total: formatBytes(transferProgress.totalBytes) })
        : tr('editor.preparation.waiting-start')
    } else if (transferProgress?.phase === 'finalizing') {
      transferDescription = action === 'save'
        ? tr('editor.preparation.creating-version')
        : tr('editor.preparation.making-sure-ready')
    }
  }

  let localDescription: string | null = null
  if (!startingSlice && !transferDescription && !transferProgress) {
    if (action === 'save') {
      localDescription = savePhase === 'checking'
        ? tr('editor.preparation.checking-elsewhere')
        : tr('editor.preparation.writing-file')
    } else if (slicePhase === 'collecting') {
      localDescription = tr('editor.preparation.gathering')
    } else if (slicePhase === 'applying') {
      localDescription = tr('editor.preparation.creating-slicer-file')
    }
  }

  return {
    reconciling,
    recoveryRequired,
    cancellationLocked,
    title,
    transferPercent,
    transferDescription,
    localDescription
  }
}
