/**
 * Project-wide wall and infill materials that the Bambu Studio which saved the project ignored.
 *
 * `wall_filament`, `sparse_infill_filament` and `solid_infill_filament` defaulted to 1 before 2.4.0,
 * and every engine before 2.9.1 ignored the project-wide value because each object names its own
 * material. From 2.9.1 the value wins over the object's, and 0 means none. Studio's command line does
 * not convert older files (its window does, by dropping every value a file does not record as changed),
 * so the new engine prints a multi-colour project from 2.3 or earlier entirely in
 * material 1 without a word (confirmed by slicing: `auto_pa_line_dual.3mf` used 8 materials on
 * 2.8.2.61 and 1 on 2.9.2.65). This module reads that old default as what it meant: no choice.
 */
import { compareBambuVersions } from '../bambu-file-version.js'
import { extractProcessOverriddenKeys } from '../three-mf-project-config.js'

/** The three settings, which name a material for a kind of line instead of for an object. */
export const FEATURE_MATERIAL_KEYS = ['wall_filament', 'sparse_infill_filament', 'solid_infill_filament'] as const

/** First published version whose default for these settings is 0. Checked against all 90 release tags. */
const DEFAULT_IS_NONE_SINCE = '2.4.0.70'

const IGNORED_DEFAULT = '1'

/** The first engine that obeys the project-wide value, so a 1 marked with it is a choice. */
const OBEYED_SINCE = '02.09.01.70'

/**
 * The settings in `project` that only hold the old default. A value the project records as changed
 * is a choice someone made, here or in Studio, and is never listed. Neither is any other number.
 */
export function ignoredFeatureMaterialKeys(project: Record<string, unknown>): string[] {
  // A project without a version counts as old: the recorded changes still protect a real choice.
  const version = typeof project.version === 'string' ? project.version.trim() : ''
  if (version && compareBambuVersions(version, DEFAULT_IS_NONE_SINCE) >= 0) return []

  const chosen = new Set(extractProcessOverriddenKeys(project.different_settings_to_system))
  return FEATURE_MATERIAL_KEYS.filter((key) => String(project[key] ?? '').trim() === IGNORED_DEFAULT && !chosen.has(key))
}

/** The project with those settings at 0, or the very same object when it has none. */
export function withoutIgnoredFeatureMaterials<T extends Record<string, unknown>>(project: T): T {
  const ignored = ignoredFeatureMaterialKeys(project)
  if (ignored.length === 0) return project
  return { ...project, ...Object.fromEntries(ignored.map((key) => [key, '0'])) }
}

/** The same for a stored `project_settings.config`. Text that needs no change, or is not JSON, is returned as it is. */
export function dropIgnoredFeatureMaterials(projectSettingsJson: string): string {
  let parsed: unknown
  try {
    parsed = JSON.parse(projectSettingsJson)
  } catch {
    return projectSettingsJson
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return projectSettingsJson
  const project = parsed as Record<string, unknown>
  const next = withoutIgnoredFeatureMaterials(project)
  return next === project ? projectSettingsJson : JSON.stringify(next)
}

/**
 * A process preset about to be saved, marked when it picks material 1 for walls or infill. Presets
 * saved before this setting did anything hold the same 1 without meaning it, and carry no version.
 */
export function withChosenFeatureMaterials<T extends Record<string, unknown>>(preset: T): T & { version?: string } {
  return ignoredFeatureMaterialKeys(preset).length === 0 ? preset : { ...preset, version: OBEYED_SINCE }
}
