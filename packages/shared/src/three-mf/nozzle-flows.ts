/**
 * The nozzle flow each extruder is sliced for, on a printer without a nozzle rack.
 *
 * The engine picks the machine, process and filament variant columns from the project's
 * `nozzle_volume_type`, one entry per slicer extruder, so a chosen flow only counts once it is there.
 * BambuStudio's sidebar writes the same key. Written by the slicer service for a project the server
 * prepared, and by the browser (`clientSliceSettingsPass.ts`) for one it prepared itself.
 *
 * A rack's hotends are described on the engine's command line instead (`installed-nozzles.ts`).
 */
import { ENGINE_FLOW_NAMES, nozzleFlowFromEngineName, variantFlow } from '../filament-nozzle-fit.js'
import { repairFlushSizingForTopology } from '../machine-retarget.js'
import type { PrinterNozzleFlow } from '../printer-contracts.js'
import type { SlicingToolhead } from '../slicing.js'
import { parseToolheadNozzleId } from './manual-filament-map.js'
import { clearInstalledNozzleList, readExtruderNozzleStats, setExtruderNozzleStats } from './nozzle-layout.js'

type ProjectSettings = Record<string, unknown>
type ToolheadFlow = Pick<SlicingToolhead, 'id' | 'nozzleFlow'>

const FLOWS_IN_ORDER: readonly PrinterNozzleFlow[] = ['standard', 'high', 'tpu-high', 'tpu-285', 'e3d-high']

/** One printer extruder's flow: 0 is the right or only one, 1 the left. */
export interface ProjectNozzleFlow {
  extruderId: number
  flow: PrinterNozzleFlow
}

/**
 * Where the machine preset lists a printer extruder, or -1 when it has no such extruder. Presets
 * number extruders their own way round: an H2D's first is the left one.
 */
export function slicerExtruderIndex(settings: ProjectSettings, extruderId: number): number {
  const count = strings(settings.nozzle_diameter).length
  if (count > 1) return strings(settings.physical_extruder_map).map(Number).indexOf(extruderId)
  return extruderId === 0 ? 0 : -1
}

/**
 * Whether the machine is made for a flow on one extruder; null when the project lists no variants.
 *
 * A preset still lists flows no nozzle of its size is made with (a 0.2 mm High Flow one), which
 * BambuStudio turns down as well (`nozzle_variant_exists`).
 */
export function machineHasNozzleFlow(settings: ProjectSettings, extruderIndex: number, flow: PrinterNozzleFlow): boolean | null {
  const size = Number(strings(settings.nozzle_diameter)[extruderIndex])
  if (size === 0.2 && flow !== 'standard') return false
  if (flow === 'e3d-high' && size !== 0.4 && size !== 0.6) return false

  const extruderIds = strings(settings.printer_extruder_id).map(Number)
  const variants = strings(settings.printer_extruder_variant).filter((_variant, index) => extruderIds[index] === extruderIndex + 1)
  return variants.length === 0 ? null : variants.some((variant) => variantFlow(variant) === flow)
}

/** The flow types one printer extruder can have: 0 is the right or only one, 1 the left. */
export interface MachineNozzleFlows {
  extruderId: number
  flows: PrinterNozzleFlow[]
}

/**
 * The flow types a machine preset is made for, per extruder, in BambuStudio's order. Empty when the
 * preset lists no variants, and for one with a rack, where each hotend has its own.
 */
export function machineNozzleFlows(machine: ProjectSettings): MachineNozzleFlows[] {
  if (strings(machine.extruder_max_nozzle_count).some((count) => Number(count) > 1)) return []
  return [0, 1].flatMap((extruderId) => {
    const extruder = slicerExtruderIndex(machine, extruderId)
    if (extruder < 0) return []
    const flows = FLOWS_IN_ORDER.filter((flow) => machineHasNozzleFlow(machine, extruder, flow))
    return flows.length > 0 ? [{ extruderId, flows }] : []
  })
}

/**
 * Write the flows a slice or a save was asked for into the project's settings. Returns the same object when
 * they change nothing: no flow was named, the project already says it, or the machine has a rack.
 *
 * As in BambuStudio, a flow nobody named stays what the project says, and one the machine is not made
 * for falls back to the project's own, then to Standard. A changed flow drops the purge volumes, which
 * BambuStudio works out again for the new nozzle; the engine does so when they are absent.
 */
export function applyNozzleFlowsToProjectSettings(
  settings: ProjectSettings,
  toolheads: readonly ToolheadFlow[] | null | undefined
): ProjectSettings {
  const extruderCount = strings(settings.nozzle_diameter).length
  const hasRack = strings(settings.extruder_max_nozzle_count).some((count) => Number(count) > 1)
  const asked = askedFlows(settings, toolheads ?? [])
  if (extruderCount === 0 || hasRack || asked.size === 0) return settings

  const stated = strings(settings.nozzle_volume_type)
  const current = Array.from({ length: extruderCount }, (_unused, extruder) => stated[extruder] ?? ENGINE_FLOW_NAMES.standard)
  const next = current.map((name, extruder) => {
    const own = nozzleFlowFromEngineName(name)
    const wanted = asked.get(extruder)
    if (!wanted) return name

    if (wanted === 'standard' || machineHasNozzleFlow(settings, extruder, wanted)) return ENGINE_FLOW_NAMES[wanted]
    return own && machineHasNozzleFlow(settings, extruder, own) !== false ? name : ENGINE_FLOW_NAMES.standard
  })
  if (next.every((name, extruder) => name === current[extruder])) return settings

  const record: ProjectSettings = { ...settings, nozzle_volume_type: next }
  // The project's own list of installed nozzles would outrank the flows above.
  const counts = readExtruderNozzleStats(settings).map(countNozzles)
  clearInstalledNozzleList(record)
  if (counts.length === extruderCount) setExtruderNozzleStats(record, next.map((name, extruder) => `${name}#${counts[extruder]}`))
  delete record.flush_volumes_matrix
  repairFlushSizingForTopology(record)
  return record
}

/**
 * The flows a project states, by printer extruder; empty when it states none, or has a rack, whose
 * hotends one name per extruder cannot describe.
 */
export function readProjectNozzleFlows(settings: ProjectSettings): ProjectNozzleFlow[] {
  if (strings(settings.extruder_max_nozzle_count).some((count) => Number(count) > 1)) return []
  const extruderCount = strings(settings.nozzle_diameter).length
  const stated = strings(settings.nozzle_volume_type)
  if (extruderCount === 0 || stated.length < extruderCount) return []
  return [0, 1].flatMap((extruderId) => {
    const flow = nozzleFlowFromEngineName(stated[slicerExtruderIndex(settings, extruderId)])
    return flow ? [{ extruderId, flow }] : []
  })
}

/** The named flows by slicer extruder. A lone toolhead is the only extruder, whatever its id. */
function askedFlows(settings: ProjectSettings, toolheads: readonly ToolheadFlow[]): Map<number, PrinterNozzleFlow> {
  const flows = new Map<number, PrinterNozzleFlow>()
  for (const toolhead of toolheads) {
    const extruderId = parseToolheadNozzleId(toolhead.id) ?? (toolheads.length === 1 ? 0 : -1)
    const extruder = slicerExtruderIndex(settings, extruderId)
    if (toolhead.nozzleFlow && extruder >= 0) flows.set(extruder, toolhead.nozzleFlow)
  }
  return flows
}

/**
 * What an extruder's entry such as `Standard#1|High Flow#1` adds up to. A 0 is kept: it says the
 * project prints nothing on that extruder.
 */
function countNozzles(stat: string): number {
  const counts = [...stat.matchAll(/#(\d+)/g)].map((match) => Number(match[1]))
  return counts.length === 0 ? 1 : counts.reduce((sum, count) => sum + count, 0)
}

function strings(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String)
  return value === undefined || value === null ? [] : [String(value)]
}
