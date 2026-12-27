/**
 * Copying the settings of one object, or one part, onto others (BambuStudio's "Copy Process Settings"
 * and "Paste Process Settings").
 *
 * Pasting REPLACES what the target had, so afterwards it prints like the source. Objects and parts are
 * kept apart because the engine reads different settings from each. A part also prints by its object's
 * settings, so those travel with it.
 */
import {
  parseStoredProcessSettings, PER_PART_PROCESS_KEYS, processConfigValuesEqual, processSettingsCatalog,
  type ProcessConfigValue, type ProcessSettingOverrides
} from '@printstream/shared'

export interface SettingsClipboard {
  kind: 'object' | 'part'
  settings: ProcessSettingOverrides
}

/** The only member's settings, when there is one member and it has any; otherwise null. */
export function copyableSettings(members: readonly ProcessSettingOverrides[]): ProcessSettingOverrides | null {
  const [only, ...others] = members
  return only && others.length === 0 && Object.keys(only).length > 0 ? { ...only } : null
}

/** The settings a paste has to remove first: everything a target has that the source does not. */
export function settingsClearedByPaste(
  members: readonly ProcessSettingOverrides[],
  pasted: ProcessSettingOverrides
): string[] {
  return [...new Set(members.flatMap((member) => Object.keys(member)))].filter((key) => !(key in pasted))
}

const PART_KEYS: ReadonlySet<string> = new Set(PER_PART_PROCESS_KEYS)

function partSettingsOnly(settings: ProcessSettingOverrides): ProcessSettingOverrides {
  return Object.fromEntries(Object.entries(settings).filter(([key]) => PART_KEYS.has(key)))
}

/** What a part prints with beyond the project: its object's settings, then its own. Null when there is nothing. */
export function copyablePartSettings(
  members: readonly ProcessSettingOverrides[],
  object: ProcessSettingOverrides
): ProcessSettingOverrides | null {
  const [only, ...others] = members
  if (!only || others.length > 0) return null
  return copyableSettings([partSettingsOnly({ ...object, ...only })])
}

/**
 * The settings parts need of their own to print like the copied one (`paste_settings_into_list`).
 * What they already inherit is left out, so it keeps following. Where their object differs on a
 * setting the copied part took from the project, they get the project's value.
 *
 * @param object the settings of the object the parts belong to
 * @param projectValue the project's value, or undefined while its process is not loaded
 */
export function partSettingsToPaste(
  copied: ProcessSettingOverrides,
  object: ProcessSettingOverrides,
  projectValue: (key: string) => ProcessConfigValue | undefined
): ProcessSettingOverrides {
  const inherited = partSettingsOnly(parseStoredProcessSettings(object))
  const wanted = parseStoredProcessSettings(copied)
  const result: ProcessSettingOverrides = {}

  for (const key of Object.keys(inherited)) {
    const value = key in wanted ? undefined : projectValue(key)
    if (value !== undefined) result[key] = value
  }
  for (const [key, value] of Object.entries(wanted)) {
    const current = inherited[key] ?? projectValue(key)
    if (!processConfigValuesEqual(current, value, processSettingsCatalog.options[key])) result[key] = value
  }
  return result
}

/** The same as {@link settingsClearedByPaste} for parts, which keep their material and what else is not copied. */
export function partSettingsClearedByPaste(
  members: readonly ProcessSettingOverrides[],
  pasted: ProcessSettingOverrides
): string[] {
  return settingsClearedByPaste(members, pasted).filter((key) => PART_KEYS.has(key))
}
