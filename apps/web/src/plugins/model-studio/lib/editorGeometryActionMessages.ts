/** Feedback shared by geometry actions that discard helper volumes from the source models. */
import { tr } from '../../../localization/i18n'

/**
 * Explain the loss after a successful action and point to Undo as the recovery path. A whole
 * sentence, or '' when nothing was discarded; callers add it to their own with `joinSentences`.
 */
export function discardedHelperVolumeNotice(count: number): string {
  if (count === 0) return ''
  return tr('editor.geometry.helpers-discarded', { count })
}
