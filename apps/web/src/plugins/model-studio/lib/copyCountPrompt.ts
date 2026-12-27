/** The "how many copies" question shared by cloning objects and cloning parts. */
import type { usePromptDialog } from '../../../components/PromptDialogProvider'
import { tr } from '../../../localization/i18n'

/** BambuStudio's own upper limit for its number-of-copies prompt. */
const MAX_CLONE_COPIES = 1000

/** Ask for a number of copies, or return null when the user cancels. */
export async function promptForCopyCount(promptText: ReturnType<typeof usePromptDialog>['promptText']): Promise<number | null> {
  const problemWith = (value: string): string | null => {
    const count = Number(value.trim())
    if (!Number.isInteger(count) || count < 1) return tr('editor.clone.whole-number')
    return count > MAX_CLONE_COPIES ? tr('editor.clone.too-many', { max: MAX_CLONE_COPIES }) : null
  }
  const answer = await promptText({
    title: tr('editor.clone.title'),
    label: tr('editor.clone.count-label'),
    initialValue: '1',
    confirmLabel: tr('editor.clone.title'),
    validateValue: problemWith
  })
  return answer === null || problemWith(answer) ? null : Number(answer.trim())
}
