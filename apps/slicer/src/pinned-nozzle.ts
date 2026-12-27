/**
 * Slice a project for exactly one nozzle of a printer that has several: a calibration test.
 *
 * Left alone, the engine groups materials by itself. One material then always lands on the first
 * (left) extruder of a two-extruder machine, and on the first suitable hotend of a rack, at standard
 * flow. BambuStudio pins all of it for a calibration (`CalibUtils.cpp`, `init_multi_extruder_params`),
 * and so does this, in the project's settings and on the command line alike, because the engine reads
 * the grouping mode from the plate, the map from `--filament-map` and the flow types from the rest:
 * - `nozzle_volume_type` picks the machine, process and filament variant the slice uses. Without it a
 *   High Flow hotend is named in the result and still sliced with Standard values.
 * - The hotend count and flow types give each extruder one hotend, so there is no other to pick.
 * - Manual grouping with a map picks the extruder.
 *
 * It runs after `ensureEmbeddedProjectSettings`: a calibration project carries no settings of its
 * own, so before that nothing says how the machine numbers its extruders. Only a request with
 * `pinnedNozzle` comes here, which the API sets for a calibration on a printer with several nozzles.
 */
import {
  ENGINE_FLOW_NAMES,
  extruderNozzlePrintsFilament,
  nozzleFlowFromEngineName,
  nozzleIssueSpecLabel,
  normalizeNozzleDiameter,
  projectFilamentNozzleProfiles,
  text,
  withPresetProfiles,
  type FilamentPresetProfiles,
  type SlicingInstalledNozzle
} from '@printstream/shared'
import {
  INSTALLED_NOZZLES_MIN_ENGINE,
  applyManualFilamentMapToModelSettings,
  machineHasNozzleFlow,
  slicerExtruderIndex,
  stringArray,
  type InstalledNozzleLayout
} from '@printstream/shared/three-mf'
import { compareVersions } from './engines/manifest.js'
import { buildInstalledNozzleArgs } from './installed-nozzle-args.js'
import { materialName, readFilamentPresetProfiles } from './installed-nozzle-checks.js'
import { SliceFailure } from './slice-failure.js'
import { rewriteThreeMfProjectSettings } from './three-mf-project-rewrite.js'
import { readThreeMfProjectSettings } from './three-mf-project-settings.js'

/** A project tied to one nozzle, and what the engine has to be told along with it. */
export interface PinnedProject {
  inputPath: string
  /** The 1-based slicer extruder per filament; null on a machine with one extruder. */
  filamentMap: string[] | null
  /** One hotend per extruder, the pinned one on its own. */
  layout: InstalledNozzleLayout
  /** Every engine argument about nozzles except the filament map. */
  nozzleArgs: string[]
}

/**
 * Write the pinned nozzle into a copy of the project and work out the matching engine arguments.
 * Fails before anything is sliced when the machine has no such nozzle, or when a filament preset is
 * not made for it.
 *
 * @param input.inputPath A project whose settings are complete.
 * @param input.outputPath Where to write the copy.
 * @param input.presets Where to read the presets the filaments are judged by: the project made for a
 *   calibration lists every variant of its machine for its filament, the 2.85 mm TPU nozzle of a rack
 *   included, which says nothing about what the filament is made for.
 */
export async function pinProjectToNozzle(input: {
  inputPath: string
  outputPath: string
  nozzle: SlicingInstalledNozzle
  engineVersion: string
  presets: Omit<Parameters<typeof readFilamentPresetProfiles>[0], 'settings'>
}): Promise<PinnedProject> {
  const { nozzle } = input
  const settings = await readThreeMfProjectSettings(input.inputPath)
  const extruderIndex = settings ? pinnedExtruderIndex(settings, nozzle) : null
  if (!settings || extruderIndex === null) {
    throw new SliceFailure(text('slicer.error.pinned-nozzle-unavailable', { nozzle: pinnedNozzleLabel(nozzle) }))
  }
  const presets = await readFilamentPresetProfiles({ settings, ...input.presets })
  assertFilamentsPrintOnNozzle(settings, extruderIndex, nozzle, presets)

  const extruderCount = stringArray(settings.nozzle_diameter).length
  const layout = oneNozzlePerExtruder(extruderCount, extruderIndex, nozzle)
  const flowNames = layout.flows.map((flow) => ENGINE_FLOW_NAMES[flow])
  const filamentMap = extruderCount > 1
    ? Array.from({ length: filamentCount(settings) }, () => String(extruderIndex + 1))
    : null

  await rewriteThreeMfProjectSettings(input.inputPath, input.outputPath, (current) => ({
    ...current,
    nozzle_volume_type: flowNames,
    ...(filamentMap ? { filament_map: filamentMap, filament_map_mode: 'Manual' } : {})
  }), {
    modelSettingsTransform: filamentMap
      ? (xml) => applyManualFilamentMapToModelSettings(xml, filamentMap.join(' '))
      : undefined
  })

  return {
    inputPath: input.outputPath,
    filamentMap,
    layout,
    nozzleArgs: [
      '--nozzle-volume-type', flowNames.join(','),
      ...buildInstalledNozzleArgs(layout, { withSizes: compareVersions(input.engineVersion, INSTALLED_NOZZLES_MIN_ENGINE) >= 0 })
    ]
  }
}

/**
 * Fail a finished slice that does not print on the pinned nozzle. The arguments above leave the
 * engine no choice, so this guards against an engine that reads them differently: a test printed on
 * another nozzle, or with another flow type's values, would save a wrong value.
 */
export function assertResultPrintsOnPinnedNozzle(
  sliceInfoXml: string | null,
  settings: Record<string, unknown> | null,
  nozzle: SlicingInstalledNozzle
): void {
  const extruderIndex = settings ? pinnedExtruderIndex(settings, nozzle) : null
  const used = [...(sliceInfoXml ?? '').matchAll(/<nozzle\b([^>]*?)\/?>/g)].map((match) => readAttributes(match[1] ?? ''))
  // An engine that lists no nozzles still says which extruder each filament printed on.
  const extrudersPrinted = /key="filament_maps"\s+value="([^"]*)"/.exec(sliceInfoXml ?? '')?.[1]?.trim().split(/\s+/) ?? []
  const printsOnNozzle = used.length > 0
    ? used.every((entry) => Number(entry.extruder_id) - 1 === extruderIndex && nozzleFlowFromEngineName(entry.volume_type) === nozzle.flow)
    : extrudersPrinted.length > 0 && extrudersPrinted.every((extruder) => Number(extruder) - 1 === extruderIndex)
  // The list above can name the pinned flow type while the values came from another: the settings the
  // engine kept say which variant it used.
  const slicedFlow = nozzleFlowFromEngineName(stringArray(settings?.nozzle_volume_type)[extruderIndex ?? -1])
  if (!printsOnNozzle || slicedFlow !== nozzle.flow) {
    throw new SliceFailure(text('slicer.error.pinned-nozzle-not-used', { nozzle: pinnedNozzleLabel(nozzle) }))
  }
}

/**
 * The machine's own index of the pinned extruder, or null when it has no such nozzle: another size,
 * or a flow type none of its variants for that extruder are made for.
 */
function pinnedExtruderIndex(settings: Record<string, unknown>, nozzle: SlicingInstalledNozzle): number | null {
  const sizes = stringArray(settings.nozzle_diameter)
  const extruderIndex = slicerExtruderIndex(settings, nozzle.extruderId)
  if (extruderIndex < 0 || normalizeNozzleDiameter(sizes[extruderIndex]) !== normalizeNozzleDiameter(nozzle.diameter)) return null

  return machineHasNozzleFlow(settings, extruderIndex, nozzle.flow) !== false ? extruderIndex : null
}

/** Refuse a filament preset the pinned nozzle cannot print; the engine would slice it regardless. */
function assertFilamentsPrintOnNozzle(
  settings: Record<string, unknown>,
  extruderIndex: number,
  nozzle: SlicingInstalledNozzle,
  presets: FilamentPresetProfiles
): void {
  const profiles = withPresetProfiles(projectFilamentNozzleProfiles(settings), presets) ?? []
  const slot = profiles.findIndex((profile) => !extruderNozzlePrintsFilament(profile, { extruderIndex, flow: nozzle.flow }))
  if (slot < 0) return
  throw new SliceFailure(text('slicer.error.pinned-nozzle-cannot-print', {
    material: materialName(settings, slot + 1),
    nozzle: pinnedNozzleLabel(nozzle)
  }))
}

/** A layout with one hotend per extruder; the ones that do not print are standard, as by default. */
function oneNozzlePerExtruder(extruderCount: number, extruderIndex: number, nozzle: SlicingInstalledNozzle): InstalledNozzleLayout {
  const extruders = Array.from({ length: extruderCount }, (_unused, index) => index)
  return {
    counts: extruders.map(() => 1),
    sizes: extruders.map(() => normalizeNozzleDiameter(nozzle.diameter) ?? nozzle.diameter),
    flows: extruders.map((index) => (index === extruderIndex ? nozzle.flow : 'standard')),
    amsNozzleIndex: null
  }
}

/** How many filaments the project has; the engine reads one map entry for each without a check. */
function filamentCount(settings: Record<string, unknown>): number {
  return Math.max(1, stringArray(settings.filament_settings_id).length, stringArray(settings.filament_colour).length, stringArray(settings.filament_type).length)
}

/** "0.6, High Flow", for a message. */
function pinnedNozzleLabel(nozzle: SlicingInstalledNozzle): ReturnType<typeof nozzleIssueSpecLabel> {
  return nozzleIssueSpecLabel(nozzle.diameter, nozzle.flow)
}

function readAttributes(source: string): Record<string, string> {
  return Object.fromEntries([...source.matchAll(/([\w:]+)="([^"]*)"/g)].map((entry) => [entry[1]!, entry[2]!]))
}
