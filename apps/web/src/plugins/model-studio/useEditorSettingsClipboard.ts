/** Owns the copied object or part settings of one editor session, and pastes them as one undo step. */
import { useCallback, useState, type Dispatch, type SetStateAction } from 'react'
import type { SliceSettingsController } from '../../components/library/SliceSettingsPanel'
import {
  applyEditorObjectProcessOverrides,
  readEditorObjectProcessOverrides,
  type EditorObjectProcessSettingsTarget
} from './lib/editorObjectProcessSettings'
import {
  applyEditorPartProcessOverrides,
  readEditorPartProcessOverrides,
  type EditorPartProcessSettingsTarget
} from './lib/editorPartProcessSettings'
import type { EditorState } from './lib/editorModel'
import {
  copyablePartSettings, copyableSettings, partSettingsClearedByPaste, partSettingsToPaste, settingsClearedByPaste,
  type SettingsClipboard
} from './lib/settingsClipboard'

interface SettingsClipboardOptions {
  state: EditorState | null
  setState: Dispatch<SetStateAction<EditorState | null>>
  perObject: SliceSettingsController['perObjectSettings']
  recordHistory: () => void
  recordSliceConfigHistory: () => void
}

/** The two menu actions for a target; each is absent when it has nothing to do. */
export interface SettingsClipboardActions {
  onCopySettings?: () => void
  onPasteSettings?: () => void
}

export function useEditorSettingsClipboard(options: SettingsClipboardOptions) {
  const { state, setState, perObject, recordHistory, recordSliceConfigHistory } = options
  const [clipboard, setClipboard] = useState<SettingsClipboard | null>(null)

  const objectSettingsActions = useCallback((target: EditorObjectProcessSettingsTarget | null): SettingsClipboardActions => {
    if (!target || !perObject) return {}
    const members = readEditorObjectProcessOverrides(perObject.value, target)
    const copied = copyableSettings(members)
    const pasted = clipboard?.kind === 'object' ? clipboard.settings : null
    return {
      ...(copied ? { onCopySettings: () => setClipboard({ kind: 'object', settings: copied }) } : {}),
      ...(pasted ? {
        onPasteSettings: () => {
          recordSliceConfigHistory()
          perObject.onChange(applyEditorObjectProcessOverrides(
            perObject.value, target, pasted, settingsClearedByPaste(members, pasted)
          ))
        }
      } : {})
    }
  }, [clipboard, perObject, recordSliceConfigHistory])

  const partSettingsActions = useCallback((target: EditorPartProcessSettingsTarget | null): SettingsClipboardActions => {
    if (!target || !perObject) return {}
    const members = readEditorPartProcessOverrides(state, target)
    const object = perObject.value[String(target.objectId)] ?? {}
    const copied = copyablePartSettings(members, object)
    const source = clipboard?.kind === 'part' ? clipboard.settings : null
    return {
      ...(copied ? { onCopySettings: () => setClipboard({ kind: 'part', settings: copied }) } : {}),
      ...(source ? {
        onPasteSettings: () => {
          const project = perObject.readProjectConfig?.()
          const pasted = partSettingsToPaste(source, object, (key) => perObject.globalOverrides[key] ?? project?.[key])
          recordHistory()
          setState((current) => current
            ? applyEditorPartProcessOverrides(current, target, pasted, partSettingsClearedByPaste(members, pasted))
            : current)
        }
      } : {})
    }
  }, [clipboard, perObject, recordHistory, setState, state])

  return { objectSettingsActions, partSettingsActions }
}
