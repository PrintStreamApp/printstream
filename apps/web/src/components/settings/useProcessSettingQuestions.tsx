/**
 * Asks about a process setting that conflicts with another one, and hands back the changes the user
 * chose. Which edits conflict, and what each answer changes, is `process-setting-questions.ts` in
 * `@printstream/shared`.
 */
import { Stack, Typography } from '@mui/joy'
import { processSettingQuestion, type ProcessConfig, type ProcessSettingEdit } from '@printstream/shared'
import { tr, trText } from '../../localization/i18n'
import { usePromptDialog } from '../PromptDialogProvider'
import { SettingChangeList } from './SettingChangeList'

export interface ProcessSettingQuestionRequest {
  edit: ProcessSettingEdit
  /** Whether the dialog can store a setting; an object only holds some of them. */
  isKeyAllowed: (key: string) => boolean
  /** Receives the changes of the chosen answer. Not called when that answer changes nothing. */
  onAnswer: (changes: ProcessConfig) => void
}

/** Returns a function that asks about an edit, or returns null straight away when there is nothing to ask. */
export function useProcessSettingQuestions(): (request: ProcessSettingQuestionRequest) => Promise<void> | null {
  const { confirm } = usePromptDialog()

  return ({ edit, isKeyAllowed, onAnswer }) => {
    const question = processSettingQuestion(edit)
    if (!question) return null
    // An answer that could only be half applied would leave the conflict in place.
    if (!Object.keys(question.acceptChanges).every(isKeyAllowed)) return null
    // An object cannot turn off a setting of the whole project, such as spiral vase, so its other
    // answer is to keep what was entered.
    const canDecline = Object.keys(question.declineChanges).every(isKeyAllowed)

    return confirm({
      title: tr('slicing.process-settings.suggestion-title'),
      description: (
        <Stack spacing={1}>
          <Typography level="body-sm">{trText(question.message)}</Typography>
          {question.listsChanges && <SettingChangeList changes={question.acceptChanges} />}
        </Stack>
      ),
      confirmLabel: trText(question.acceptLabel),
      cancelLabel: canDecline ? trText(question.declineLabel) : tr('process.question.keep-settings')
    }).then((accepted) => {
      const changes = accepted ? question.acceptChanges : canDecline ? question.declineChanges : {}
      if (Object.keys(changes).length > 0) onAnswer(changes)
    })
  }
}
