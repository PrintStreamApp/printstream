/**
 * The engine arguments that describe a nozzle-rack printer's installed hotends.
 *
 * Without them the engine assumes a full rack of standard hotends at the project's nozzle size, and
 * groups materials onto hotends the printer may not have. Read from BambuStudio 2.9.2.65
 * (`BambuStudio.cpp`, "explicit CLI nozzle arguments have the highest priority"):
 * - `--extruder-nozzle-count` and `--extruder-nozzle-volume-type` only take effect together. The
 *   first has one entry per extruder, the second one per hotend.
 * - Given both, the engine numbers the hotends 0..n-1 in the order listed and forgets rack
 *   positions, so a `group_id` in the result counts installed hotends, not positions.
 * - Without `--ams-nozzle-idx` it then takes no hotend to be fed by an AMS. With it, it assumes one
 *   four-slot AMS on that hotend.
 * - An extruder listed with no hotend gets an invented one, so such a layout is never passed.
 *
 * Engines before 2.9.1.70 know only the first two, and are left with what they did before.
 */
import {
  INSTALLED_NOZZLES_MIN_ENGINE,
  installedNozzleLayout,
  type InstalledNozzleLayout
} from '@printstream/shared/three-mf'
import { ENGINE_FLOW_NAMES, type SlicingNozzleInventory } from '@printstream/shared'
import { compareVersions } from './engines/manifest.js'

export interface InstalledNozzleArgsInput {
  /** The project exactly as the engine will read it. */
  projectSettings: Record<string, unknown> | null
  /** The target printer's hotends, when the API could read them. */
  inventory: SlicingNozzleInventory | null | undefined
  engineVersion: string
}

/** The layout to tell the engine about, or null to leave it with its own assumptions. */
export function resolveInstalledNozzleLayout(input: InstalledNozzleArgsInput): InstalledNozzleLayout | null {
  if (!input.projectSettings || compareVersions(input.engineVersion, INSTALLED_NOZZLES_MIN_ENGINE) < 0) return null
  return installedNozzleLayout(input.projectSettings, input.inventory)
}

/**
 * The arguments for a layout; none when the printer's hotends are not known.
 *
 * @param options.withSizes False for an engine that does not know a size per hotend (before 2.9.1.70).
 */
export function buildInstalledNozzleArgs(layout: InstalledNozzleLayout | null, options: { withSizes: boolean } = { withSizes: true }): string[] {
  if (!layout) return []
  return [
    '--extruder-nozzle-count', layout.counts.join(','),
    '--extruder-nozzle-volume-type', layout.flows.map((flow) => ENGINE_FLOW_NAMES[flow]).join(','),
    ...(options.withSizes ? ['--extruder-nozzle-diameter', layout.sizes.join(',')] : []),
    ...(layout.amsNozzleIndex === null ? [] : ['--ams-nozzle-idx', String(layout.amsNozzleIndex)])
  ]
}
