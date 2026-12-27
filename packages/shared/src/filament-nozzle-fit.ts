/**
 * Whether a nozzle may print a filament: the one rule behind the grouping dialog, the server's
 * check of a hand-made grouping, and the slicer service's check of an automatic one.
 *
 * Ported from BambuStudio 2.9.2.65 (`is_nozzle_printable_for_filament` in `PrintConfig.cpp`, and
 * `PartPlate::check_filament_printable`, which the desktop app runs before slicing and its command
 * line never does). The engine itself only tests the `filament_printable` bits, and in an automatic
 * mode it invents a hotend for a material that fits none, then reports success.
 */
import { filamentPrintableOnExtruder } from './filament-grouping.js'
import { readFilamentVariantRows } from './filament-variant-rows.js'
import type { PrinterNozzleFlow } from './printer-contracts.js'

/** What a filament preset says about the nozzles it can use. */
export interface FilamentNozzleProfile {
  /** `filament_printable`: a bit per slicer extruder. */
  printable: unknown
  /** `filament_extruder_variant` entries, such as "Direct Drive High Flow". */
  variants: readonly string[]
  /**
   * Whether the variant list is complete: a Bambu filament built on a system preset. Any other
   * preset may list only some of the nozzles it prints with.
   */
  variantsComplete: boolean
}

/** The flow each nozzle variant name stands for, once the extruder type is taken off it. */
const VARIANT_FLOWS: Record<string, PrinterNozzleFlow> = {
  'standard': 'standard',
  'high flow': 'high',
  'tpu high flow': 'tpu-high',
  'tpu285': 'tpu-285',
  'e3d high flow': 'e3d-high'
}

/** BambuStudio's own names for a nozzle's flow (`s_keys_map_NozzleVolumeType`). */
export const ENGINE_FLOW_NAMES: Record<PrinterNozzleFlow, string> = {
  'standard': 'Standard',
  'high': 'High Flow',
  'tpu-high': 'TPU High Flow',
  'tpu-285': 'TPU285',
  'e3d-high': 'E3D High Flow'
}

/** {@link ENGINE_FLOW_NAMES}, back to ours. */
const ENGINE_FLOWS = Object.fromEntries(
  Object.entries(ENGINE_FLOW_NAMES).map(([flow, name]) => [name, flow])
) as Record<string, PrinterNozzleFlow>

/** A nozzle flow from the engine's spelling ("High Flow"); null for `Hybrid` and anything unknown. */
export function nozzleFlowFromEngineName(name: unknown): PrinterNozzleFlow | null {
  return typeof name === 'string' ? ENGINE_FLOWS[name.trim()] ?? null : null
}

/** The nozzle flow a variant entry ("Bowden High Flow") names, or null for a name this code does not know. */
export function variantFlow(variant: string): PrinterNozzleFlow | null {
  const flowName = variant.toLowerCase().replace('direct drive', '').replace('bowden', '').trim()
  return VARIANT_FLOWS[flowName] ?? null
}

/**
 * Whether a nozzle of this flow may print the filament.
 *
 * A preset with no variant list counts as "Direct Drive Standard", as it does in BambuStudio. With
 * a complete list the flow must be on it. Otherwise every ordinary nozzle is allowed, and the
 * 2.85 mm TPU nozzle is exclusive both ways: a filament that names it prints only there, and no
 * other filament may use it.
 */
export function nozzleFlowPrintsFilament(flow: PrinterNozzleFlow, profile: Pick<FilamentNozzleProfile, 'variants' | 'variantsComplete'>): boolean {
  const variants = profile.variants.length > 0 ? profile.variants : ['Direct Drive Standard']
  const flows = variants.map(variantFlow)
  // A list made only of names this code does not know says nothing we can hold a print to.
  // BambuStudio reads such a name as no flow at all; refusing on our own ignorance would be worse.
  if (flows.every((entry) => entry === null)) return true
  if (!profile.variantsComplete) return flows.includes('tpu-285') === (flow === 'tpu-285')
  return flows.includes(flow)
}

/** Whether the nozzle on one slicer extruder may print the filament: the printable bit, then the flow. */
export function extruderNozzlePrintsFilament(
  profile: FilamentNozzleProfile,
  nozzle: { extruderIndex: number; flow: PrinterNozzleFlow }
): boolean {
  return filamentPrintableOnExtruder(profile.printable, nozzle.extruderIndex) && nozzleFlowPrintsFilament(nozzle.flow, profile)
}

/**
 * The profile of a resolved filament preset.
 *
 * BambuStudio calls a variant list complete when the preset's base is a system preset whose vendor
 * is Bambu Lab (`PresetCollection::is_bbl_brand_filament`). A preset that is itself a system one,
 * or that inherits from one, has such a base; a user preset with no parent does not.
 */
export function filamentNozzleProfileFromPreset(config: Record<string, unknown>): FilamentNozzleProfile {
  const first = (value: unknown) => [value].flat()[0]
  const parent = first(config.inherits)
  const systemBased = first(config.from) === 'system' || (typeof parent === 'string' && parent !== '')
  return {
    printable: config.filament_printable,
    variants: [config.filament_extruder_variant].flat().filter((entry): entry is string => typeof entry === 'string'),
    variantsComplete: systemBased && first(config.filament_vendor) === 'Bambu Lab'
  }
}

/**
 * The profile of every filament slot of a project, in slot order. Null when the variant rows cannot
 * be attributed to slots, where nothing may be judged.
 *
 * A project records no "system" flag per slot, so the base is read from its lineage: a slot whose
 * `inherits_group` entry names a parent, or whose own name is a Bambu system name ("... @BBL ...").
 */
export function projectFilamentNozzleProfiles(settings: Record<string, unknown>): FilamentNozzleProfile[] | null {
  const strings = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : [])
  const names = strings(settings.filament_settings_id)
  const slotCount = Math.max(names.length, strings(settings.filament_colour).length, strings(settings.filament_type).length)
  const rows = readFilamentVariantRows(settings, slotCount)
  if (!rows) return null

  const printable = strings(settings.filament_printable)
  const vendors = strings(settings.filament_vendor)
  // `inherits_group` holds the process first, then one entry per filament, then the machine.
  const parents = strings(settings.inherits_group)
  return Array.from({ length: slotCount }, (_unused, slot) => {
    const systemBased = (parents[slot + 1] ?? '') !== '' || (names[slot] ?? '').includes('@BBL')
    return {
      printable: printable[slot],
      variants: rows.filter((row) => row.slot === slot).flatMap((row) => (row.variant === null ? [] : [row.variant])),
      variantsComplete: systemBased && vendors[slot] === 'Bambu Lab'
    }
  })
}

/** Nozzle profiles read from the presets themselves, by 1-based filament slot. */
export type FilamentPresetProfiles = ReadonlyMap<number, FilamentNozzleProfile>

/**
 * Prefer what the presets say over the project's own rows, as BambuStudio judges. A project moved to
 * another machine lists every variant of that machine for each filament, so its rows no longer say
 * which nozzles the filament is made for. The printable bits stay the project's, where it has them.
 */
export function withPresetProfiles(profiles: FilamentNozzleProfile[] | null, presets?: FilamentPresetProfiles): FilamentNozzleProfile[] | null {
  return profiles?.map((profile, slot) => {
    const preset = presets?.get(slot + 1)
    return preset ? { ...preset, printable: profile.printable ?? preset.printable } : profile
  }) ?? null
}

/**
 * The 1-based filament slots a hand-made grouping puts on a nozzle that cannot print them. The
 * nozzle of each slicer extruder is the project's `nozzle_volume_type` entry. Empty for an
 * automatic grouping and wherever the project leaves a doubt.
 *
 * @param filamentMap The 1-based slicer extruder per slot, as authored for a Manual grouping.
 * @param presets The presets' own profiles by slot; see {@link withPresetProfiles}.
 */
export function findUnprintableManualGrouping(
  settings: Record<string, unknown>,
  filamentMap: readonly string[] | null,
  presets?: FilamentPresetProfiles
): number[] {
  const profiles = filamentMap ? withPresetProfiles(projectFilamentNozzleProfiles(settings), presets) : null
  if (!filamentMap || !profiles) return []

  const flows = (Array.isArray(settings.nozzle_volume_type) ? settings.nozzle_volume_type : []).map(nozzleFlowFromEngineName)
  return profiles.flatMap((profile, slot) => {
    const extruderIndex = Number.parseInt(filamentMap[slot] ?? '', 10) - 1
    const flow = flows[extruderIndex]
    // `Hybrid` and an extruder the project does not describe name no single flow to judge.
    if (!Number.isInteger(extruderIndex) || extruderIndex < 0 || !flow) return []
    return extruderNozzlePrintsFilament(profile, { extruderIndex, flow }) ? [] : [slot + 1]
  })
}

/**
 * The 1-based filament slots that none of the printer's nozzles can print, by flow. This is
 * BambuStudio's check for an automatic grouping: each used filament must suit at least one flow the
 * machine has. It applies to every printer, with a nozzle rack or without. A rack that fits more filaments than it has hotends is not judged here, because the
 * engine shares hotends between them.
 *
 * @param usedSlots The 1-based slots the slice prints; every slot when not known.
 * @param options.skipUnstatedVariants Leave a filament alone when the project does not list its
 *   variants. BambuStudio reads them from the preset, which an older project does not repeat.
 * @param options.presets The presets' own profiles by slot; see {@link withPresetProfiles}.
 */
export function findFilamentsNoNozzlePrints(
  settings: Record<string, unknown>,
  installedFlows: readonly PrinterNozzleFlow[],
  usedSlots?: ReadonlySet<number> | null,
  options: { skipUnstatedVariants?: boolean; presets?: FilamentPresetProfiles } = {}
): number[] {
  const profiles = withPresetProfiles(projectFilamentNozzleProfiles(settings), options.presets)
  const flows = [...new Set(installedFlows)]
  if (!profiles || flows.length === 0) return []
  return profiles.flatMap((profile, slot) => {
    if (usedSlots && !usedSlots.has(slot + 1)) return []
    if (options.skipUnstatedVariants && profile.variants.length === 0) return []
    return flows.some((flow) => nozzleFlowPrintsFilament(flow, profile)) ? [] : [slot + 1]
  })
}
