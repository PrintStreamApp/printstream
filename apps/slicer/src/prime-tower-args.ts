/**
 * The engine arguments that keep the prime tower of a print whose filaments all use one preset.
 *
 * Read from BambuStudio 2.9.2.65 (`BambuStudio.cpp`, `disable_wipe_tower_after_mapping`): when every
 * preset in `--load-filaments` has the same name, the engine takes the print for a single material
 * and turns the tower off, also for four colours of one PLA. The Studio app keeps it, and so does the
 * engine when it is given colours that differ:
 * - `--filament-colour`: colours are compared as text, so two slots that really share a colour are
 *   told apart by writing that colour in another way.
 * - `--flush-volumes-matrix`: given colours, the engine also works the purge volumes out again, over
 *   the ones the project carries. Passed on the command line, the project's own are put back.
 *
 * A plate that prints one material still gets no tower: the engine decides that later, per plate.
 */
import { readFile } from 'node:fs/promises'
import { engineFilamentColours } from './engine-filament-colours.js'

/**
 * The extra arguments for a slice, or none when the engine keeps the tower by itself.
 *
 * @param args Everything else the engine is given; `--load-filaments` must already be in it.
 * @param projectSettings The project exactly as the engine will read it.
 */
export async function preparePrimeTowerArgs(
  args: readonly string[],
  projectSettings: Record<string, unknown> | null
): Promise<string[]> {
  const presetPaths = pathsAfter(args, '--load-filaments')
  if (!projectSettings || presetPaths.length < 2 || args.includes('--filament-colour')) return []

  const presets = await Promise.all(presetPaths.map(readSettingsFile))
  const names = new Set(presets.map((preset) => preset?.name))
  if (names.size !== 1) return []

  const colours = withTwoSpellings(engineFilamentColours(projectSettings, presetPaths.length))
  const result = ['--filament-colour', colours.join(';')]

  const volumes = await purgeVolumesToKeep(args, projectSettings, presetPaths.length)
  if (volumes) result.push('--flush-volumes-matrix', volumes.join(','))
  return result
}

/**
 * The project's purge volumes, or null when the engine has to work them out: the project has none, or
 * they are for another number of filaments or extruders than this slice (one table per extruder).
 */
async function purgeVolumesToKeep(
  args: readonly string[],
  projectSettings: Record<string, unknown>,
  filamentCount: number
): Promise<string[] | null> {
  const volumes = projectSettings.flush_volumes_matrix
  if (!Array.isArray(volumes) || volumes.length === 0) return null
  if (volumes.some((volume) => String(volume).trim() === '' || !Number.isFinite(Number(volume)))) return null

  const loaded = await Promise.all(pathsAfter(args, '--load-settings').map(readSettingsFile))
  const machine = loaded.find((settings) => Array.isArray(settings?.nozzle_diameter))
  const nozzles = machine?.nozzle_diameter ?? projectSettings.nozzle_diameter
  const extruderCount = Array.isArray(nozzles) ? nozzles.length : 1

  return volumes.length === filamentCount * filamentCount * extruderCount ? volumes.map(String) : null
}

/** The same colours, with the last one written differently when all of them read the same. */
function withTwoSpellings(colours: string[]): string[] {
  if (new Set(colours).size > 1) return colours
  return colours.map((colour, index) => (index === colours.length - 1 ? respelled(colour) : colour))
}

/** `colour` as other text: fully opaque with or without its alpha, else one step of alpha away. */
function respelled(colour: string): string {
  if (colour.length === 7) return `${colour}FF`

  const opaque = colour.slice(0, 7)
  const alpha = Number.parseInt(colour.slice(7), 16)
  if (alpha === 255) return opaque
  return `${opaque}${(alpha + 1).toString(16).toUpperCase().padStart(2, '0')}`
}

/** The paths of a `;`-joined flag value; none when the flag is absent. */
function pathsAfter(args: readonly string[], flag: string): string[] {
  const index = args.indexOf(flag)
  return index < 0 ? [] : (args[index + 1] ?? '').split(';').filter(Boolean)
}

/** A preset file's content, or null when it cannot be read: the engine reports that itself. */
async function readSettingsFile(filePath: string): Promise<Record<string, unknown> | null> {
  try {
    return JSON.parse(await readFile(filePath, 'utf8')) as Record<string, unknown>
  } catch {
    return null
  }
}
