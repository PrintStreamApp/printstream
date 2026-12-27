/**
 * A filament change as a printer on the older protocol reports it (X1, P1 and A1 firmware without the
 * per-extruder blocks): the step in `ams_status`, and what is loaded or unloaded in `ams.tray_tar`.
 *
 * Such a printer names neither the steps of the change nor its slots, so both are worked out here. The
 * step lists are BambuStudio's own (`FilamentLoad::SetupSteps`), and so is the reading of `tray_tar`
 * (`ExtderSystemParser::ParseV1_0`), where 255 asks to unload.
 */
import { FILAMENT_CHANGE_STEP_LABELS, isExternalTrayIndex, type AmsSlotAddress, type PrinterFilamentChange, type PrinterStatus } from '@printstream/shared'
import type { ChangingSlots } from './filament-changing-slots.js'

/** `ams_status` bits 8-15 while the AMS changes filament (`AMS_STATUS_MAIN_FILAMENT_CHANGE`, `DevDefs.h`). */
const AMS_STATUS_FILAMENT_CHANGE = 1

/** `ams.tray_tar` while the printer unloads, and also while it does nothing. */
const UNLOAD_TARGET = 255

const HEAT = 2
const CUT = 3
const PULL_BACK = 4
const PUSH = 5
const GRAB = 6
const PURGE = 7
const CHECK = 8

/** The filament step each `ams_status` low byte means (`StatusPanel::update_filament_loading_panel`). */
const STEP_BY_SUB_STATUS: Readonly<Record<number, number>> = { 2: HEAT, 3: CUT, 4: PULL_BACK, 5: PUSH, 6: PUSH, 7: PURGE, 8: CHECK, 11: CHECK }

/** The steps of each kind of change, with an AMS lite and with any other AMS. */
const STEP_LISTS = {
  lite: {
    load: [HEAT, CHECK, CUT, PULL_BACK, PUSH, PURGE],
    replace: [HEAT, CHECK, CUT, PULL_BACK, PUSH, PURGE],
    loadExternal: [HEAT, CHECK, CUT, PULL_BACK, PUSH, PURGE],
    unload: [HEAT, CHECK, CUT, PULL_BACK]
  },
  standard: {
    load: [HEAT, PUSH, PURGE],
    replace: [HEAT, CUT, PULL_BACK, PUSH, PURGE],
    loadExternal: [HEAT, PUSH, GRAB, PURGE],
    unload: [HEAT, CUT, PULL_BACK]
  }
} as const

/**
 * The step an `ams_status` names.
 *
 * @param isExternalLoad Whether an external spool is being loaded: its third step is the extruder
 *   taking hold of the filament, which an AMS load counts as part of the push.
 * @returns The step code, null when no change runs, and `wait` while one runs without naming a step
 *   we know.
 */
export function olderFilamentStep(amsStatus: number, isExternalLoad: boolean): number | null | 'wait' {
  if (((amsStatus >> 8) & 0xff) !== AMS_STATUS_FILAMENT_CHANGE) return null
  const subStatus = amsStatus & 0xff
  if (subStatus === GRAB && isExternalLoad) return GRAB
  return STEP_BY_SUB_STATUS[subStatus] ?? 'wait'
}

/** Whether these slots are an external spool being loaded. */
export function isExternalLoad({ slots, direction }: ChangingSlots): boolean {
  return direction === 'load' && slots?.[0] !== undefined && isExternalTrayIndex(slots[0].amsId)
}

/**
 * What `tray_tar` says is being loaded or unloaded.
 *
 * @param target The raw `tray_tar`, or null when the report leaves it out, which changes nothing.
 * @param targetSlot The slot `target` names; null for one that names none.
 * @param loaded The slot whose filament is in the extruder now, which is the one an unload is about.
 */
export function olderChangingSlots(
  target: number | null,
  targetSlot: AmsSlotAddress | null,
  loaded: AmsSlotAddress | null,
  previous: PrinterFilamentChange
): ChangingSlots {
  const known: ChangingSlots = previous.slots ? { slots: previous.slots, direction: previous.direction } : {}
  if (target === null) return known
  if (target !== UNLOAD_TARGET) return targetSlot ? { slots: [targetSlot], direction: 'load' } : {}
  if (loaded) return { slots: [loaded], direction: 'unload' }

  // The filament leaves the extruder before the unload is over, so a running one keeps its slot.
  return previous.currentStepLabel !== null && previous.direction === 'unload' ? known : {}
}

function stepLabels(codes: readonly number[]): string[] {
  return codes.flatMap((code) => FILAMENT_CHANGE_STEP_LABELS[code] ?? [])
}

/**
 * The steps of the running change, and which of them it is at.
 *
 * The list is settled when the change starts, because what is loaded changes on the way. A step that
 * is not in the list leaves the change at the one before.
 *
 * @param label The current step's label.
 * @param usesAmsLite Whether the printer feeds from an AMS lite, which has steps of its own.
 * @param replacesLoaded Whether a load first has to pull out another filament.
 */
export function olderFilamentSteps(
  label: string,
  changing: ChangingSlots,
  { usesAmsLite, replacesLoaded }: { usesAmsLite: boolean; replacesLoaded: boolean },
  previous: PrinterFilamentChange
): { steps: string[]; currentStepIndex: number | null } {
  const lists = usesAmsLite ? STEP_LISTS.lite : STEP_LISTS.standard
  const replaceSteps = stepLabels(lists.replace)
  const isContinuing = previous.currentStepLabel !== null && previous.direction === changing.direction && previous.steps.length > 0
  if (!changing.direction && !isContinuing) return { steps: [], currentStepIndex: null }

  const kind = changing.direction === 'unload' ? 'unload' : isExternalLoad(changing) ? 'loadExternal' : replacesLoaded ? 'replace' : 'load'

  let steps = isContinuing ? previous.steps : stepLabels(lists[kind])
  // A load that turns out to cut a filament was replacing one after all.
  if (kind !== 'unload' && !steps.includes(label) && replaceSteps.includes(label)) steps = replaceSteps

  const index = steps.indexOf(label)
  return { steps, currentStepIndex: index >= 0 ? index : isContinuing ? previous.currentStepIndex : null }
}

/** The slot whose filament the status says is in the extruder, or null for none. */
export function loadedSlot(status: Pick<PrinterStatus, 'ams' | 'externalSpools'> | undefined): AmsSlotAddress | null {
  for (const unit of status?.ams ?? []) {
    const slot = unit.slots.find((candidate) => candidate.active)
    if (slot) return { amsId: unit.unitId, slotId: slot.slot }
  }
  const external = status?.externalSpools?.find((spool) => spool.active)
  return external ? { amsId: external.amsId, slotId: 0 } : null
}

/** `stg_cur` while filament is unloaded or loaded (`get_stage_string`, `DeviceManager.cpp`). */
const FILAMENT_STAGE_CODES: readonly string[] = ['22', '24']

/**
 * Where the printer's own stage is with a load or unload. The stage starts seconds before the first
 * step is reported, and after a Stop it outlasts the last one by about a minute: only that is finishing.
 *
 * @param stageCode What this report says, or null when it leaves the stage out.
 * @param isStepping Whether a step is under way after this report.
 */
export function olderPrinterStage(
  stageCode: string | null,
  isStepping: boolean,
  previous: PrinterStatus['filamentChange']
): PrinterStatus['filamentChange']['printerStage'] {
  const isInStage = stageCode === null ? previous.printerStage !== undefined : FILAMENT_STAGE_CODES.includes(stageCode)
  if (!isInStage) return undefined
  const hadStep = previous.currentStepLabel !== null || previous.printerStage === 'finishing'
  return !isStepping && hadStep ? 'finishing' : 'changing'
}
