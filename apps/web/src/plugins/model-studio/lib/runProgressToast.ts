/**
 * The progress of a background run that has no panel to show it in: a toast with a bar and Cancel.
 *
 * It appears only once the run has taken long enough to be noticed, so a quick one does not flash.
 */
import { tr } from '../../../localization/i18n'
import { toast } from '../../../lib/toast'

const NOTICE_DELAY_MS = 400

export interface RunProgressToast {
  /** Set the bar to a share from 0 to 1, or take it away with null while the extent is not known. */
  report: (progress: { fraction: number | null }) => void
  /** Show the toast now, also after the user dismissed it, which hides it without stopping the run. */
  reveal: () => void
  close: () => void
}

/** Show a run's progress. `onCancel` is the toast's Cancel button; dismissing the toast is not a cancel. */
export function showRunProgressToast(message: string, onCancel: () => void): RunProgressToast {
  let toastId: number | null = null
  let percent: number | null = null
  const content = () => ({ message, progress: percent, action: { label: tr('common.cancel'), onClick: onCancel } })
  const reveal = (): void => {
    toastId ??= toast.loading({ ...content(), onClose: () => { toastId = null } })
  }
  const timer = setTimeout(reveal, NOTICE_DELAY_MS)

  return {
    reveal,
    report: ({ fraction }) => {
      percent = fraction == null ? null : Math.round(fraction * 100)
      if (toastId != null) toast.update(toastId, content())
    },
    close: () => {
      clearTimeout(timer)
      if (toastId != null) toast.dismiss(toastId)
    }
  }
}
