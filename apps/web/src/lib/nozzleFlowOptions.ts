/**
 * Which nozzle flows the slice dialog offers for the chosen printer preset, and which it can slice at.
 *
 * Presets say it per extruder (`SlicingPresetSummary.nozzleFlows`), so it follows the machine, the
 * nozzle size and the slicer engine, as Bambu Studio's own list does. A nozzle rack has none: there the
 * hotends decide, and the slicer is told about those.
 */
import { canonicalBambuModelKey, printerModelHasDirectRack, type PrinterNozzleFlow, type SlicingPresetSummary } from '@printstream/shared'
import { parseToolheadNozzleId } from '@printstream/shared/three-mf'

export type MachineNozzleFlowOptions = NonNullable<SlicingPresetSummary['nozzleFlows']>

/**
 * The flows per extruder for the chosen preset. A project's own preset does not list them, so another
 * one for the same printer and size answers; undefined when none does.
 */
export function machineNozzleFlowOptions(
  selected: SlicingPresetSummary | null,
  samePrinterAndSize: readonly SlicingPresetSummary[]
): MachineNozzleFlowOptions | undefined {
  return selected?.nozzleFlows ?? samePrinterAndSize.find((profile) => profile.nozzleFlows)?.nozzleFlows
}

/** The flows the user picked, by printer extruder: 0 is the right or only nozzle, 1 the left. */
export type PickedNozzleFlows = Readonly<Partial<Record<number, PrinterNozzleFlow>>>

export const NO_PICKED_NOZZLE_FLOWS: PickedNozzleFlows = {}

/** The flows one extruder can have. Only Standard while the preset does not say. */
export function offeredNozzleFlows(options: MachineNozzleFlowOptions | undefined, extruderId: number): readonly PrinterNozzleFlow[] {
  const offered = options?.find((entry) => entry.extruderId === extruderId)?.flows ?? []
  return offered.length > 0 ? offered : ['standard']
}

/** Whether an extruder can have a flow; true while nothing is known about it. */
export function extruderOffersFlow(options: MachineNozzleFlowOptions | undefined, extruderId: number, flow: PrinterNozzleFlow): boolean {
  const entry = options?.find((candidate) => candidate.extruderId === extruderId)
  return entry === undefined || entry.flows.includes(flow)
}

/** Whether a printer prints with the hotends in its rack, so no one flow can be chosen for it. */
export function hotendsDecideNozzleFlow(printerModel: string): boolean {
  return printerModelHasDirectRack(printerModel) || canonicalBambuModelKey(printerModel) === 'H2C'
}

/** The printer extruder a toolhead of the slice dialog stands for. A lone one is the only extruder. */
export function toolheadExtruderId(toolhead: { id: string }): number {
  return parseToolheadNozzleId(toolhead.id) ?? 0
}

/** One nozzle flow control of the slice dialog. */
export interface NozzleFlowField {
  extruderId: number
  /** The nozzle it is for; null when it covers the whole printer. */
  nozzleLabel: string | null
  /** What is sliced at now: one flow, or every nozzle's where there is nothing to pick. */
  flows: PrinterNozzleFlow[]
  options: readonly PrinterNozzleFlow[]
  /** The printer says which flow is fitted, so there is none to pick. */
  fixed: boolean
}

/**
 * Whether a nozzle has a flow to choose. One the slicer does not offer, which a project can state,
 * has to stay possible to leave.
 */
export function canPickNozzleFlow(nozzle: { flow: PrinterNozzleFlow; options: readonly PrinterNozzleFlow[]; fixed: boolean }): boolean {
  return !nozzle.fixed && (nozzle.options.length > 1 || !nozzle.options.includes(nozzle.flow))
}

/**
 * The flow controls to show: one per nozzle on a printer with two fixed nozzles, as in Bambu Studio,
 * and a single one everywhere else, including where neither nozzle has anything to pick.
 *
 * @param reportedExtruders The extruders whose fitted flow the printer reports.
 */
export function nozzleFlowFields(
  toolheads: ReadonlyArray<{ id: string; label: string; nozzleFlow: PrinterNozzleFlow }>,
  options: MachineNozzleFlowOptions | undefined,
  reportedExtruders: readonly number[],
  hotendsDecide: boolean
): NozzleFlowField[] {
  const fields = toolheads.map((toolhead): NozzleFlowField => {
    const extruderId = toolheadExtruderId(toolhead)
    return {
      extruderId,
      nozzleLabel: toolhead.label,
      flows: [toolhead.nozzleFlow],
      options: offeredNozzleFlows(options, extruderId),
      fixed: reportedExtruders.includes(extruderId)
    }
  })
  const hasChoice = fields.some((field) => canPickNozzleFlow({ ...field, flow: field.flows[0]! }))
  if (fields.length > 1 && hasChoice && !hotendsDecide) return fields

  const [first] = fields
  return first ? [{ ...first, nozzleLabel: null, flows: fields.flatMap((field) => field.flows) }] : []
}

/**
 * The toolheads as a save states them: with a flow only where it is the user's pick. What a printer
 * reports, or a fallback shown because the nozzle is not made in the picked flow, is not the project's,
 * and a save that changed nothing must rewrite nothing.
 */
export function toolheadsForSave<Toolhead extends { id: string; nozzleFlow: PrinterNozzleFlow }>(
  toolheads: readonly Toolhead[],
  pickedFlows: PickedNozzleFlows
): Array<Omit<Toolhead, 'nozzleFlow'> & { nozzleFlow: PrinterNozzleFlow | null }> {
  return toolheads.map((toolhead) => {
    const picked = pickedFlows[toolheadExtruderId(toolhead)]
    return { ...toolhead, nozzleFlow: picked === toolhead.nozzleFlow ? picked : null }
  })
}
