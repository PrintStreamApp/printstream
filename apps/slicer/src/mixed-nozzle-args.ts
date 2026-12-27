/**
 * The engine arguments for a project that gives its filaments different nozzle sizes.
 *
 * All three are needed, as slices with BambuStudio 2.9.2.65 showed:
 * - `--filament-diameter-map`: without it the engine replaces the sizes stored in the project with
 *   the printer preset's own. Sizes are separated by semicolons; a comma reads as one value.
 * - `--extruder-nozzle-diameter`: without it every nozzle is taken to be the preset's size, and the
 *   whole print silently uses that one.
 * - `--load-filaments`: the engine refuses the sizes unless each filament has a preset that names a
 *   compatible printer with that size. When the slice loads none, because the project's own values
 *   are authoritative, it gets presets that say only that and leave every value alone.
 *
 * When the printer's real hotends are known, `installed-nozzle-args.ts` passes their sizes instead,
 * and this module leaves `--extruder-nozzle-diameter` to it: the flag must never appear twice.
 */
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { text } from '@printstream/shared'
import {
  assumedInstalledNozzleSizes,
  extrudersWithTooManyNozzleSizes,
  projectMixedNozzleMinEngine,
  readProjectNozzleSizes
} from '@printstream/shared/three-mf'
import { compareVersions } from './engines/manifest.js'
import { SliceFailure } from './slice-failure.js'

export interface MixedNozzleArgsInput {
  /** The project exactly as the engine will read it. */
  projectSettings: Record<string, unknown> | null
  engineVersion: string
  /** Whether the slice already loads a filament preset per slot. */
  loadsFilamentPresets: boolean
  workDir: string
  /** The printer's real nozzle sizes, when another module already tells the engine about them. */
  installedSizes?: readonly string[] | null
}

/**
 * The nozzle size a request names per filament slot, for `applyNozzleSizesToProjectSettings`, or null
 * when it names none. A project the browser prepared already records them; any other one gets them
 * from here, because the engine is told its sizes from the project (`prepareMixedNozzleArgs`).
 */
export function requestedNozzleSizes(
  mappings: ReadonlyArray<{ projectFilamentId: number; nozzleDiameter?: number | null }> | undefined
): Array<number | null> | null {
  const sized = mappings?.filter((mapping) => typeof mapping.nozzleDiameter === 'number') ?? []
  if (sized.length === 0) return null
  const slots = new Array<number | null>(Math.max(...sized.map((mapping) => mapping.projectFilamentId))).fill(null)
  for (const mapping of sized) slots[mapping.projectFilamentId - 1] = mapping.nozzleDiameter ?? null
  return slots
}

/** Return the extra arguments, or none for an ordinary project. Throws when the engine is too old for the sizes, or a size has no nozzle to print it. */
export async function prepareMixedNozzleArgs(input: MixedNozzleArgsInput): Promise<string[]> {
  const settings = input.projectSettings
  const sizes = settings ? readProjectNozzleSizes(settings) : null
  const minEngine = settings ? projectMixedNozzleMinEngine(settings) : null
  if (!settings || !sizes || !minEngine) return []
  if (compareVersions(input.engineVersion, minEngine) < 0) {
    throw new SliceFailure(text('slicer.error.mixed-nozzles-need-engine', { version: minEngine }))
  }

  const installed = input.installedSizes ?? assumedInstalledNozzleSizes(settings, sizes)
  if (sizes.some((size) => !installed.includes(size))) {
    throw new SliceFailure(text('slicer.error.more-sizes-than-nozzles'))
  }
  // A hand-made grouping can put two sizes on an extruder with one nozzle. The engine would print
  // one of them with the other's nozzle and report success.
  if (extrudersWithTooManyNozzleSizes(settings, sizes).length > 0) {
    throw new SliceFailure(text('slicer.error.more-sizes-than-nozzles'))
  }

  const args = ['--filament-diameter-map', sizes.join(';')]
  if (!input.installedSizes) args.push('--extruder-nozzle-diameter', installed.join(','))
  if (!input.loadsFilamentPresets) {
    args.push('--load-filaments', (await writeSizeOnlyPresets(settings, sizes, input.workDir)).join(';'))
  }
  return args
}

/** Write one preset per slot that names the filament and its nozzle size, and nothing else. */
async function writeSizeOnlyPresets(settings: Record<string, unknown>, sizes: string[], workDir: string): Promise<string[]> {
  const names = Array.isArray(settings.filament_settings_id) ? settings.filament_settings_id.map(String) : []
  const ids = Array.isArray(settings.filament_ids) ? settings.filament_ids.map(String) : []
  const model = [settings.printer_model].flat().map(String)[0]
  return Promise.all(sizes.map(async (size, slot) => {
    const filePath = path.join(workDir, `filament-nozzle-size-${slot + 1}.json`)
    await writeFile(filePath, JSON.stringify({
      type: 'filament',
      from: 'system',
      name: names[slot] || `Filament ${slot + 1}`,
      filament_id: ids[slot] ?? '',
      compatible_printers: [`${model} ${size} nozzle`]
    }))
    return filePath
  }))
}
