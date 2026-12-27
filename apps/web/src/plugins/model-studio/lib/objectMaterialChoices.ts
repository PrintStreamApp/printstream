/** The project's materials as one object sees them, for settings that depend on what it prints in. */
import type { SettingFilamentChoice } from '../../../components/settings/SettingValueField'
import type { EditorState } from './editorModel'
import { sceneObjectMaterialIds } from './materialReplacement'

/**
 * Mark the materials these objects print in. The project's own list marks every material on the
 * plate, and a support material that suits one object need not suit its neighbours.
 *
 * @param sessionIds the project's material ids, in the same order as `choices`
 * @param objectIds the ids the object settings are stored under
 */
export function materialChoicesForObjects(
  choices: readonly SettingFilamentChoice[],
  state: EditorState | null,
  sessionIds: readonly number[],
  objectIds: readonly number[]
): SettingFilamentChoice[] {
  if (!state) return [...choices]
  const isOneOfThem = (instance: EditorState['plates'][number]['instances'][number]): boolean =>
    objectIds.includes(instance.source.kind === 'object' ? instance.objectId : instance.source.replacedObjectId ?? Number.NaN)
  const used = sceneObjectMaterialIds({
    ...state,
    plates: state.plates.map((plate) => ({ ...plate, instances: plate.instances.filter(isOneOfThem) }))
  }, sessionIds)
  return choices.map((choice, index) => ({ ...choice, usedByPlateModels: used.has(sessionIds[index] ?? Number.NaN) }))
}
