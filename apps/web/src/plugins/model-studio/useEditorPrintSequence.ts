/**
 * Whether a plate prints layer by layer or object by object.
 *
 * The answer lives in three places, in priority order: the plate's own override, the session's
 * project-wide process override (the Process settings dialog, where a user most often switches to "by
 * object"), and the resolved process preset. Reading the preset is a request, so `enabled` lets a
 * caller skip it where the answer cannot matter.
 */
import type { ProcessConfigValue } from '@printstream/shared'
import type { ProcessConfigResolver } from '../../components/ProcessSettingsDialog'
import type { SliceSettingsController } from '../../components/library/SliceSettingsPanel'
import type { EditorPlate } from './lib/editorModel'
import { useResolvedProcessConfig } from './lib/useResolvedProcessConfig'

export interface EditorPrintSequenceInput {
  plate: EditorPlate | null
  sliceConfig: SliceSettingsController | undefined
  /** Must be stable; see `useResolvedProcessConfig`. */
  resolveProcessConfig: ProcessConfigResolver | undefined
  /** Whether to ask the preset when neither override decides it. */
  enabled: boolean
}

/** Return the plate's effective sequence, or null while it is not known. */
export function useEditorPrintSequence(input: EditorPrintSequenceInput): string | null {
  const { plate, sliceConfig, resolveProcessConfig, enabled } = input
  const perObject = sliceConfig?.perObjectSettings ?? null
  const overrideSequence = readPrintSequence(perObject?.globalOverrides.print_sequence)

  // Only reach for the preset when neither override has already decided the sequence.
  const needsPreset = enabled && plate?.printSequence == null && overrideSequence == null
  const { config } = useResolvedProcessConfig({
    enabled: needsPreset && perObject != null,
    slicerTargetId: perObject?.slicerTargetId ?? '',
    processProfileId: perObject?.processProfileId ?? '',
    sourceFileId: perObject?.sourceFileId ?? null,
    ...(resolveProcessConfig ? { resolveConfig: resolveProcessConfig } : {})
  })
  return plate?.printSequence ?? overrideSequence ?? readPrintSequence(config?.print_sequence)
}

/** A process value as a print sequence, null when absent. Vector-shaped values carry it first. */
function readPrintSequence(value: ProcessConfigValue | undefined): string | null {
  const raw = Array.isArray(value) ? value[0] : value
  const trimmed = typeof raw === 'string' ? raw.trim() : ''
  return trimmed ? trimmed : null
}
