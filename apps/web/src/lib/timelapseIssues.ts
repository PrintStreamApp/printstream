/**
 * What a sliced plate's timelapse issues mean for a print dialog, following Bambu Studio's send
 * dialog (`SelectMachineDialog::update_option_dynamic_state` and `on_ok_btn`): a plate the printer
 * would record nothing of has the option off and locked with the reason, and one whose recording can
 * spoil the print is confirmed before it is sent. Nothing is said while timelapse stays off.
 *
 * The issues come with the file (`packages/shared/src/three-mf/timelapse-issues.ts`).
 */
import type { PrintTimelapseStorage, SlicedTimelapseIssue } from '@printstream/shared'
import type { ConfirmDialogOptions } from '../components/PromptDialogProvider'
import { tr } from '../localization/i18n'

/** Why the printer would record nothing of this plate, or null when it would. */
export function timelapseUnavailableReason(issues: readonly SlicedTimelapseIssue[] | null | undefined): string | null {
  if (issues?.includes('noVideoSpiralVase')) return tr('library.print.timelapse-no-video-spiral-vase')
  if (issues?.includes('noVideoByObject')) return tr('library.print.timelapse-no-video-by-object')
  if (issues?.includes('noVideo')) return tr('library.print.timelapse-no-video')
  return null
}

/**
 * Whether a recording needs a memory card. One saved to built-in storage does not, but only a printer
 * that has built-in storage can save there: any other uses the card whatever was chosen.
 */
export function timelapseNeedsMemoryCard(storage: PrintTimelapseStorage, hasBuiltInStorage: boolean): boolean {
  return !(hasBuiltInStorage && storage === 'internal')
}

/** What recording this plate can do to the print, one sentence each. */
function timelapsePrintRisks(issues: readonly SlicedTimelapseIssue[] | null | undefined): string[] {
  return [
    issues?.includes('surfaceMarks') ? tr('library.print.timelapse-surface-marks') : null,
    issues?.includes('smoothNeedsTower') ? tr('slicer.warning.timelapse-smooth-needs-tower') : null
  ].filter((risk): risk is string => risk !== null)
}

/**
 * Ask before a print is sent or queued with a timelapse that can spoil it. Resolves true without
 * asking when there is nothing to ask about.
 *
 * @param timelapse Whether the print goes out with timelapse on.
 */
export async function confirmTimelapseRisks(
  timelapse: boolean,
  issues: readonly SlicedTimelapseIssue[] | null | undefined,
  confirm: (options: ConfirmDialogOptions) => Promise<boolean>
): Promise<boolean> {
  const risks = timelapse ? timelapsePrintRisks(issues) : []
  if (risks.length === 0) return true
  return confirm({
    title: tr('library.print.timelapse-confirm-title'),
    description: risks.join(' '),
    confirmLabel: tr('library.print.timelapse-confirm-action'),
    color: 'warning'
  })
}
