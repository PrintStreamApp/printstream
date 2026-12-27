/**
 * The checks that keep a slice honest about the nozzles it prints with.
 *
 * Telling the engine what is installed (`installed-nozzle-args.ts`) is not enough. Its command line
 * never refuses a material the installed hotends cannot print: it adds hotends of its own
 * ("virtual nozzles", `ToolOrdering.cpp`) and reports success. BambuStudio stops that in its window
 * before slicing (`PartPlate::check_filament_printable`), which the command line skips. So:
 *
 * - before slicing, a material that suits none of the printer's nozzle flows is refused, by the rule the
 *   desktop app applies to an automatic grouping. It applies to every printer: on one without a rack the
 *   flows are the project's `nozzle_volume_type`;
 * - after slicing, a result that prints with a kind of hotend the printer does not have is failed
 *   rather than handed back looking like any other.
 *
 * More materials than hotends is NOT refused. The engine then adds hotends of a kind that IS
 * installed, and the printer shares the real ones between those materials when the print starts.
 * The second check runs only when the installed list was known and passed to the engine.
 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import {
  ENGINE_FLOW_NAMES,
  filamentNozzleProfileFromPreset,
  findFilamentsNoNozzlePrints,
  nozzleFlowFromEngineName,
  nozzleIssueSpecLabel,
  text,
  type FilamentNozzleProfile,
  type FilamentPresetProfiles,
  type PrinterNozzleFlow,
  type SlicingPresetFile
} from '@printstream/shared'
import { parseModelSettingsPlates, stringArray, type InstalledNozzleLayout } from '@printstream/shared/three-mf'
import { sanitizeProfileFileName } from './profile-file-name.js'
import { SliceFailure } from './slice-failure.js'

/**
 * Refuse a slice whose materials include one that none of the printer's nozzles can print.
 *
 * As in BambuStudio, the flows are the installed hotends' when they are known, else the ones the
 * project is sliced at.
 *
 * @param input.modelSettingsXml Used to tell which materials the sliced plates print. Without it
 *   nothing is refused here, because an unused material must not block a slice.
 * @param input.groupedByHand A grouping made by hand is checked per nozzle elsewhere.
 * @param input.presets What the presets say, from {@link readFilamentPresetProfiles}.
 * @param input.plate The 1-based plate being sliced; 0 for all of them.
 */
export function assertNozzlesPrintMaterials(input: {
  projectSettings: Record<string, unknown> | null
  modelSettingsXml: string | null
  layout: InstalledNozzleLayout | null
  groupedByHand?: boolean
  presets?: FilamentPresetProfiles
  plate: number
}): void {
  const { projectSettings, modelSettingsXml, layout } = input
  if (!projectSettings || !modelSettingsXml) return
  const flows = layout?.flows ?? (input.groupedByHand ? [] : projectFlows(projectSettings))
  const usedSlots = flows.length > 0 ? usedFilamentSlots(modelSettingsXml, projectSettings, input.plate) : new Set<number>()
  if (usedSlots.size === 0) return

  const [slot] = findFilamentsNoNozzlePrints(projectSettings, flows, usedSlots, { skipUnstatedVariants: !layout, presets: input.presets })
  if (slot === undefined) return
  const material = { number: slot, material: materialName(projectSettings, slot) }
  throw new SliceFailure(layout
    ? text('slicer.error.no-installed-nozzle-prints', material)
    : text('slicer.error.no-nozzle-flow-prints', material), { isPlateFailure: true })
}

/**
 * The nozzle flows a project without a rack is sliced at; none for a rack, whose hotends it cannot
 * name. An extruder with no flow of its own is sliced at Standard, as the engine fills it in: its
 * exported settings can list one flow for two extruders. `Hybrid` and unknown names are not judged.
 */
function projectFlows(settings: Record<string, unknown>): PrinterNozzleFlow[] {
  if ([settings.extruder_max_nozzle_count].flat().some((count) => Number(count) > 1)) return []
  const stated = stringArray(settings.nozzle_volume_type)
  return stringArray(settings.nozzle_diameter).flatMap((_size, extruder) => nozzleFlowFromEngineName(stated[extruder] ?? ENGINE_FLOW_NAMES.standard) ?? [])
}

/**
 * Whether the sliced plates print more than one material, as far as the project's objects say.
 *
 * @param plate The 1-based plate being sliced; 0 for all of them.
 */
export function printsSeveralMaterials(modelSettingsXml: string | null, projectSettings: Record<string, unknown>, plate: number): boolean {
  return modelSettingsXml !== null && usedFilamentSlots(modelSettingsXml, projectSettings, plate).size > 1
}

/**
 * Fail a finished slice that prints with a hotend of a size and flow the printer has none of.
 * `slice_info.config` lists the hotends each plate uses; one the engine added is fine as long as
 * the printer has a real hotend of that kind on the same extruder to print it with.
 */
export function assertResultUsesInstalledNozzles(sliceInfoXml: string | null, layout: InstalledNozzleLayout | null): void {
  if (!layout || !sliceInfoXml) return

  const installedByExtruder = installedKindsByExtruder(layout)
  for (const match of sliceInfoXml.matchAll(/<nozzle\b([^>]*?)\/?>/g)) {
    const attributes = Object.fromEntries([...(match[1] ?? '').matchAll(/([\w:]+)="([^"]*)"/g)].map((entry) => [entry[1]!, entry[2]!]))
    const flow = nozzleFlowFromEngineName(attributes.volume_type)
    const size = Number(attributes.nozzle_diameter)
    const installed = installedByExtruder[Number(attributes.extruder_id) - 1]
    // A record this code cannot read says nothing, and must not fail a slice that worked.
    if (!flow || !Number.isFinite(size) || size <= 0 || !installed) continue

    if (!installed.has(nozzleKind(String(size), flow))) {
      throw new SliceFailure(text('slicer.error.result-uses-missing-nozzle', { nozzle: nozzleIssueSpecLabel(String(size), flow) }), { isPlateFailure: true })
    }
  }
}

/** The size and flow of every installed hotend, per slicer extruder. */
function installedKindsByExtruder(layout: InstalledNozzleLayout): Array<Set<string>> {
  let next = 0
  return layout.counts.map((count) => {
    const kinds = new Set<string>()
    for (let index = next; index < next + count; index++) kinds.add(nozzleKind(layout.sizes[index]!, layout.flows[index]!))
    next += count
    return kinds
  })
}

function nozzleKind(size: string, flow: string): string {
  return `${Number(size)} ${flow}`
}

/** The 1-based filament slots the sliced plates print, as far as the project's objects say. */
function usedFilamentSlots(modelSettingsXml: string, projectSettings: Record<string, unknown>, plate: number): Set<number> {
  const plates = parseModelSettingsPlates(modelSettingsXml, JSON.stringify(projectSettings))
  const sliced = plate > 0 ? plates.filter((entry) => entry.index === plate) : plates
  return new Set(sliced.flatMap((entry) => entry.usedFilamentIds))
}

/** The preset name of a filament slot, for a message. */
export function materialName(projectSettings: Record<string, unknown>, slot: number): string {
  const names = Array.isArray(projectSettings.filament_settings_id) ? projectSettings.filament_settings_id : []
  return String(names[slot - 1] ?? '')
}

/**
 * What each material's own system preset says about the nozzles it prints with, from the engine's
 * bundled presets. The project cannot be asked: see `FilamentPresetProfiles`. A slot on a user's own
 * preset, or on one this engine does not have, is left out and judged by the project's rows.
 *
 * @param input.profileFiles The presets sent with the request.
 * @param input.filaments Which preset the request picked for which slot. A server-prepared project
 *   shortens its preset names ("Bambu PLA Basic" for "Bambu PLA Basic @BBL H2D"), so the request's win.
 */
export async function readFilamentPresetProfiles(input: {
  settings: Record<string, unknown>
  profileDir: string
  profileFiles: readonly SlicingPresetFile[]
  filaments: ReadonlyArray<{ projectFilamentId: number; profileId?: string | null }>
}): Promise<FilamentPresetProfiles> {
  const profiles = new Map<number, FilamentNozzleProfile>()
  await Promise.all(stringArray(input.settings.filament_settings_id).map(async (projectName, index) => {
    const slot = index + 1
    const requested = input.filaments.find((filament) => filament.projectFilamentId === slot)?.profileId
    const file = input.profileFiles.find((candidate) => candidate.kind === 'filament' && candidate.id === requested)
    if (file && file.source !== 'builtin') return

    const config = await readBundledFilament(input.profileDir, file?.name ?? projectName)
    if (config) profiles.set(slot, filamentNozzleProfileFromPreset({ from: 'system', ...config }))
  }))
  return profiles
}

/** One bundled filament preset, or null when the engine has none of that name. */
async function readBundledFilament(profileDir: string, name: string): Promise<Record<string, unknown> | null> {
  if (!name) return null
  try {
    return JSON.parse(await readFile(path.join(profileDir, 'filament_full', `${sanitizeProfileFileName(name)}.json`), 'utf8')) as Record<string, unknown>
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}
