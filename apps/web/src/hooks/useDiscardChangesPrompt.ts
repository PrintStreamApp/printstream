/**
 * The question a dialog asks before it throws away what the user changed in it.
 *
 * A dialog that holds edits runs every way out (the X, Cancel, Escape, browser Back, and any other
 * action that closes it) through this, so they all ask the same thing in the same words.
 */
import { useCallback, useRef } from 'react'
import { usePromptDialog } from '../components/PromptDialogProvider'
import { useTr } from '../localization/i18n'

/**
 * Returns a function that asks whether to discard, and resolves true when the user agrees. Call it
 * only when there is something to lose. `description` replaces the general text with a specific one.
 *
 * A second request while the question is on screen resolves false: prompts queue rather than merge,
 * so asking again would repeat the question the moment the first one is answered.
 */
export function useDiscardChangesPrompt(): (description?: string) => Promise<boolean> {
  const { tr } = useTr()
  const { confirm } = usePromptDialog()
  const asking = useRef(false)

  return useCallback(async (description?: string) => {
    if (asking.current) return false
    asking.current = true
    try {
      return await confirm({
        title: tr('dialogs.unsaved.title'),
        description: description ?? tr('dialogs.unsaved.description'),
        confirmLabel: tr('dialogs.unsaved.discard'),
        cancelLabel: tr('dialogs.unsaved.keep-editing'),
        color: 'danger'
      })
    } finally {
      asking.current = false
    }
  }, [confirm, tr])
}
