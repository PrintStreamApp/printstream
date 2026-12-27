/**
 * The two settings BambuStudio's Auto-orient reads from the project, as {@link AutoOrientOptions}.
 *
 * OWNS where each comes from, following `OrientJob::get_orient_mesh`:
 *
 * - the overhang threshold is `support_threshold_angle`, from the object's own process override
 *   when it has one and otherwise from the project's process;
 * - the fan turn needs a printer whose `auxiliary_fan` is on and whose `fan_direction` is stated.
 *   "left" and "both" turn overhangs to -X, "right" to +X.
 *
 * Pure reads over already-loaded values. A value that is missing or unreadable is left out, and
 * the scoring then uses Studio's own default for it.
 */
import { firstProfileString, type ProcessConfig, type ProfileRecord } from '@printstream/shared'
import type { AutoOrientOptions } from './autoOrient'

type Overrides = Record<string, string | string[]> | null | undefined

/** `support_threshold_angle` from one settings layer, or undefined when it does not state one. */
function overhangAngleIn(layer: Overrides | ProcessConfig): number | undefined {
  const raw = firstProfileString(layer?.support_threshold_angle)
  if (raw == null) return undefined
  // Studio reads it with `opt_int`.
  const angle = Number.parseInt(raw, 10)
  return Number.isFinite(angle) ? angle : undefined
}

/** Where the auxiliary fan blows from as a sign on X, or 0 when the printer has none. */
export function coolingDirectionOf(machine: ProfileRecord | null | undefined): -1 | 0 | 1 {
  if (!machine) return 0
  const hasFan = firstProfileString(machine.auxiliary_fan) === '1' || machine.auxiliary_fan === true
  if (!hasFan) return 0
  const direction = firstProfileString(machine.fan_direction)
  if (direction === 'right') return 1
  return direction === 'left' || direction === 'both' ? -1 : 0
}

/** The Auto-orient options for one object. Layers are given most specific first. */
export function autoOrientOptionsFrom(input: {
  objectOverrides: Overrides
  projectOverrides: Overrides
  projectConfig: ProcessConfig | null | undefined
  machine: ProfileRecord | null | undefined
}): AutoOrientOptions {
  const overhangAngle = overhangAngleIn(input.objectOverrides)
    ?? overhangAngleIn(input.projectOverrides)
    ?? overhangAngleIn(input.projectConfig)
  return {
    ...(overhangAngle !== undefined ? { overhangAngle } : {}),
    coolingDirection: coolingDirectionOf(input.machine)
  }
}

/** A project's stored settings as a record, or null when there are none or they do not parse. */
export function parseProjectSettings(json: string | null | undefined): ProfileRecord | null {
  if (!json) return null
  try {
    const parsed: unknown = JSON.parse(json)
    return parsed && typeof parsed === 'object' ? (parsed as ProfileRecord) : null
  } catch {
    return null
  }
}
