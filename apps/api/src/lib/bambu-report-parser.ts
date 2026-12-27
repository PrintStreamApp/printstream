/**
 * Pure Bambu MQTT report -> PrinterStatus parser.
 *
 * Owns the stateless translation from Bambu's partial `report` payloads
 * into the normalized {@link PrinterStatus} contract: {@link parseReport}
 * plus every stateless helper it calls (AMS/tray, nozzle, light, fan,
 * temperature, IP/hex/bit decoders) and the {@link makeOfflineStatus}
 * default-status builder.
 *
 * This module holds no manager/singleton state: nothing here references the
 * PrinterManager class, the live connection map, or any mutable per-printer
 * cache. The manager imports these functions; the dependency is one-way
 * (manager -> parser), so this module must never import `./printer-manager.js`.
 *
 * The parser is intentionally tolerant: unknown fields are ignored rather
 * than rejected so firmware updates do not break the connection.
 */
import {
  AMS_HT_TRAY_INDEX_MIN,
  MAX_PRINT_PAUSE_POINTS,
  amsTrayIndex,
  amsUnitTypeFromCode,
  createUnsupportedPrinterPrintOptions,
  getBambuStudioPrintOptionConfig,
  getPrinterDisplayCapabilities,
  getPrinterPrintStartOptions,
  getPrinterControlCapabilities,
  isExternalTrayIndex,
  BATCH_PULL_BACK_STEP_LABEL,
  FILAMENT_CHANGE_STEP_LABELS,
  UNNAMED_FILAMENT_STEP_LABEL,
  isKnownIdleStage,
  isRackAmsUnitId,
  isSameAmsSlot,
  normalizeNozzleDiameter,
  printerModelHasDualNozzles,
  printerModelHasMultipleExternalSpools,
  printerPressureAdvanceProfileSchema,
  supportsPrinterAirductMode,
  supportsPrinterDoorSensor,
  supportsPrinterSecondaryChamberLight,
  supportsPrinterCamera,
  trayIndexToAmsSlot,
  type AmsSlotAddress,
  type AmsUnitType,
  type Printer,
  type PrinterAmsDryingBlockedReason,
  type PrinterAirductMode,
  type PrinterFirmwareModule,
  type PrinterLightMode,
  type PrinterPressureAdvanceProfile,
  type PrinterNozzleFlow,
  type PrinterStage,
  type PrinterStatus,
  type PrintPausePoint,
  type PrintPauseSchedule,
  printerModelHasDirectRack
} from '@printstream/shared'
import {
  formatHmsCode,
  formatPrintErrorCode,
  getHmsDeviceType,
  lookupHmsActions,
  lookupHmsMessage
} from './hms-codes.js'
import { dryStatusMeaning } from './ams-dry-status.js'
import { applyPrintUse } from './ams-print-use.js'
import { currentChangingSlotIndex, decodeChangingSlots, type ChangingSlots } from './filament-changing-slots.js'
import { isExternalLoad, loadedSlot, olderChangingSlots, olderFilamentStep, olderFilamentSteps, olderPrinterStage } from './older-filament-change.js'
import { nozzleSizeInTypeCode, parseRackToolType, parseToolheadNozzleType, type NozzleTypeInfo } from './nozzle-type-code.js'
import { parseTrayColor, parseTrayColors, parseTrayOpacity } from './tray-colors.js'

const VIRTUAL_TRAY_MAIN_ID = 255
const VIRTUAL_TRAY_DEPUTY_ID = 254
const HEATBED_LIGHT_MODELS = new Set<Printer['model']>(['H2D', 'H2DPRO', 'H2C', 'H2S'])

type ActiveTraySelections = Map<number, { amsId: number; slot: number } | null>

export function makeOfflineStatus(printer: Printer): PrinterStatus {
  return {
    printerId: printer.id,
    online: false,
    stage: 'unknown',
    subStage: null,
    filamentChange: makeDefaultFilamentChange(),
    progressPercent: null,
    currentLayer: null,
    totalLayers: null,
    remainingMinutes: null,
    pauseSchedule: null,
    jobId: null,
    taskId: null,
    jobName: null,
    lastJobName: null,
    gcodeFile: null,
    bedTemp: null,
    bedTarget: null,
    nozzleTemp: null,
    nozzleTarget: null,
    nozzles: [],
    nozzleRack: null,
    filamentTrackSwitch: null,
    chamberTemp: null,
    chamberTarget: null,
    fanGearSpeed: null,
    partFanPercent: null,
    auxFanPercent: null,
    chamberFanPercent: null,
    wifiSignalDbm: null,
    ipAddress: null,
    doorOpen: null,
    ductMode: null,
    ductAvailableModes: [],
    lightModes: {
      chamber: null,
      heatbed: null,
      work: null
    },
    lightCapabilities: {
      chamber: false,
      heatbed: false,
      work: false
    },
    chamberLightOffRequiresConfirm: false,
    lightOn: null,
    speedLevel: null,
    commandTransport: makeDefaultCommandTransport(),
    printStartOptions: getPrinterPrintStartOptions(printer.model, null),
    printOptions: makeDefaultPrintOptions(),
    deviceError: null,
    hmsErrors: [],
    amsSettings: {
      detectOnInsert: null,
      detectOnPowerup: null,
      remainEnabled: null,
      autoRefill: null,
      supportFilamentBackup: null
    },
    ams: [],
    externalSpools: buildDefaultExternalSpools(printer),
    firmwareVersion: null,
    firmwareModules: [],
    sdCardPresent: null,
    skippedObjectIds: null,
    connectionWarnings: [],
    observedAt: new Date().toISOString()
  }
}

/**
 * Normalize the `module` array from a `get_version` reply into the typed
 * {@link PrinterFirmwareModule} list. Skips entries without a name or a
 * usable `sw_ver` (some controllers report an empty version).
 */
function parseFirmwareModules(rawModules: unknown[]): PrinterFirmwareModule[] {
  const modules: PrinterFirmwareModule[] = []
  for (const entry of rawModules) {
    if (!isObject(entry)) continue
    const name = typeof entry.name === 'string' ? entry.name.trim() : ''
    const version = typeof entry.sw_ver === 'string' ? entry.sw_ver.trim() : ''
    if (name === '' || version === '') continue
    const hardwareVersion = typeof entry.hw_ver === 'string' && entry.hw_ver.trim() !== ''
      ? entry.hw_ver.trim()
      : null
    modules.push({ name, version, hardwareVersion })
  }
  return modules
}

function makeDefaultFilamentChange(): PrinterStatus['filamentChange'] {
  return {
    currentStepIndex: null,
    currentStepLabel: null,
    steps: []
  }
}

function mapFilamentChangeStepLabel(stepCode: number | null, directRack: boolean): string | null {
  if (stepCode == null || stepCode <= 1) return null
  if (stepCode === 15 && directRack) return BATCH_PULL_BACK_STEP_LABEL
  return FILAMENT_CHANGE_STEP_LABELS[stepCode] ?? null
}

/** A `cfs` list as the labels of the steps it names. */
function mapFilamentChangeSteps(codes: unknown, directRack: boolean): string[] {
  if (!Array.isArray(codes)) return []
  return codes.map((code) => mapFilamentChangeStepLabel(intOrNull(code), directRack)).filter((step) => step !== null)
}

/** `ams.stat` bits 0-3 while a load or unload is stuck (`AMS_TASK_RUN_ABNORMAL`). */
const AMS_TASK_ABNORMAL = 1

/**
 * Whether a stage change means a job began or ended, which ends any filament step seen before it.
 *
 * Pausing and resuming are left out on purpose. A pause can arrive in a report of its own after the
 * step it is about, and the "did the filament come out?" prompt is read from that step
 * (`isWaitingForFilamentExtrusionConfirmation`), so clearing it there would take Retry and Continue away.
 */
function crossesJobBoundary(previousStage: PrinterStage | undefined, nextStage: PrinterStage | undefined): boolean {
  if (previousStage === undefined || nextStage === undefined) return false
  return isKnownIdleStage(previousStage) !== isKnownIdleStage(nextStage)
}

/**
 * Whether a report comes from a printer that says what it does with filament in `ams_status` and
 * `tray_tar` rather than per extruder, as an X1, P1 or A1 on older firmware does. BambuStudio reads
 * those only from a printer without the newer protocol.
 */
function reportsFilamentTheOlderWay(print: Record<string, unknown>, currentStatus: PrinterStatus | undefined): boolean {
  if (parseCommandTransport(print, currentStatus?.commandTransport).newFanControl === true) return false
  return !(isObject(print.device) && isObject(print.device.extruder))
}

/** What {@link olderChangingSlots} needs from a report: the target, and what is loaded now. */
function parseOlderChangingSlots(
  ams: Record<string, unknown>,
  currentStatus: PrinterStatus | undefined,
  previous: PrinterStatus['filamentChange']
): { changing: ChangingSlots; loaded: AmsSlotAddress | null } {
  const slotNamed = (index: number | null): AmsSlotAddress | null => {
    const selection = index === null ? null : decodeActiveTraySelection(index, false)
    return selection && { amsId: selection.amsId, slotId: selection.slot }
  }
  const target = numberOrNull(ams.tray_tar)
  const trayNow = numberOrNull(ams.tray_now)
  const loaded = trayNow === null ? loadedSlot(currentStatus) : slotNamed(trayNow)
  return { changing: olderChangingSlots(target, slotNamed(target), loaded, previous), loaded }
}

/** Whether a printer feeds from an AMS lite, which an A1 does unless its AMS says it is another kind. */
function usesAmsLite(model: Printer['model'], units: PrinterStatus['ams']): boolean {
  if (units.some((unit) => unit.type === 'ams-lite')) return true
  return (model === 'A1' || model === 'A1mini') && units.every((unit) => unit.type === 'unknown')
}

/**
 * The filament change a report describes, or null when it says nothing new about one.
 *
 * The step comes from the extruder's `stat` and is remembered until a report carries another, so a
 * report that moves the printer into or out of a job without a `stat` clears it: the change it belongs
 * to is over, and a remembered step would offer to stop it.
 *
 * @param nextStage The stage this same report moves the printer to, when it names one.
 */
function parseFilamentChange(
  print: Record<string, unknown>,
  currentStatus: PrinterStatus | undefined,
  model: Printer['model'],
  nextStage: PrinterStage | undefined
): PrinterStatus['filamentChange'] | null {
  const directRack = printerModelHasDirectRack(model)
  const previous = currentStatus?.filamentChange ?? makeDefaultFilamentChange()
  let nextSteps = previous.steps
  let changing: ChangingSlots = { slots: previous.slots, direction: previous.direction }
  let slotSteps = previous.slotSteps ?? []
  let currentSlotIndex = previous.currentSlotIndex ?? null
  let failed = previous.failed ?? false
  const isOlder = !directRack && reportsFilamentTheOlderWay(print, currentStatus)
  let loadedBefore = loadedSlot(currentStatus)
  let namesSteps = false
  const stepIsStale = previous.currentStepLabel !== null && crossesJobBoundary(currentStatus?.stage, nextStage)
  let nextCurrentStepLabel = stepIsStale ? null : previous.currentStepLabel
  let sawUpdate = stepIsStale

  const ams = isObject(print.ams) ? print.ams : null
  if (ams) {
    sawUpdate = true
    changing = decodeChangingSlots(ams.csl ?? ams.cs, currentStatus?.nozzleRack?.nozzles ?? [])
    slotSteps = Array.isArray(ams.cfs_m) ? ams.cfs_m.map((steps) => mapFilamentChangeSteps(steps, directRack)) : []
    nextSteps = mapFilamentChangeSteps(ams.cfs, directRack)
    namesSteps = nextSteps.length > 0
    failed = 'stat' in ams ? ((intOrNull(ams.stat) ?? 0) & 0xf) === AMS_TASK_ABNORMAL : failed
    if (isOlder && !changing.slots) ({ changing, loaded: loadedBefore } = parseOlderChangingSlots(ams, currentStatus, previous))
  }
  if (ams || 'mc_task' in print) {
    sawUpdate = true
    currentSlotIndex = currentChangingSlotIndex(print.mc_task)
  }
  const slotCount = changing.slots?.length ?? 0
  const isSlotListed = currentSlotIndex !== null && currentSlotIndex < slotCount
  // Each of several slots has steps of its own, in place of the one list.
  if (slotCount > 1 && slotSteps.length > 1) nextSteps = slotSteps[currentSlotIndex ?? 0] ?? nextSteps

  const device = isObject(print.device) ? print.device : null
  const extruder = device && isObject(device.extruder) ? device.extruder : null
  const extruderInfo = extruder && Array.isArray(extruder.info)
    ? extruder.info.filter(isObject)
    : null

  if (extruderInfo) {
    let nextCurrentStepCode: number | null = null
    let sawExtruderStat = false

    for (const entry of extruderInfo) {
      const stat = intOrNull(entry.stat)
      if (stat == null) continue
      sawExtruderStat = true
      const stepCode = stat & 0xff
      if (mapFilamentChangeStepLabel(stepCode, directRack) != null) {
        nextCurrentStepCode = stepCode
        break
      }
      if (stepCode <= 1) {
        nextCurrentStepCode = null
      }
    }

    if (sawExtruderStat) {
      sawUpdate = true
      nextCurrentStepLabel = mapFilamentChangeStepLabel(nextCurrentStepCode, directRack)
    }
  }

  // Read only while the printer is known to be idle: that is when a change can be stopped, and during a
  // job these printers keep the load and resume controls they always had.
  const amsStatus = isOlder && isKnownIdleStage(nextStage ?? currentStatus?.stage) ? intOrNull(print.ams_status) : null
  if (amsStatus !== null) {
    sawUpdate = true
    const olderStep = olderFilamentStep(amsStatus, isExternalLoad(changing))
    nextCurrentStepLabel = olderStep === 'wait'
      ? nextCurrentStepLabel ?? UNNAMED_FILAMENT_STEP_LABEL
      : mapFilamentChangeStepLabel(olderStep, directRack)
  }

  const stageCode = isOlder ? parseCurrentStageCode(print) : null
  if (stageCode !== null) sawUpdate = true

  if (!sawUpdate) return null

  // The last slot of an unload can say "pull back" when what it waits for is the pull by hand.
  if (nextCurrentStepLabel === FILAMENT_CHANGE_STEP_LABELS[4] && slotCount === 1 && nextSteps.at(-1) === BATCH_PULL_BACK_STEP_LABEL) {
    nextCurrentStepLabel = BATCH_PULL_BACK_STEP_LABEL
  }

  const listedStepIndex = nextCurrentStepLabel ? nextSteps.indexOf(nextCurrentStepLabel) : -1
  let currentStepIndex = listedStepIndex >= 0 ? listedStepIndex : null
  if (isOlder && !namesSteps && nextCurrentStepLabel) {
    const [target] = changing.slots ?? []
    const replacesLoaded = loadedBefore !== null && !(target && isSameAmsSlot(loadedBefore, target))
    const facts = { usesAmsLite: usesAmsLite(model, currentStatus?.ams ?? []), replacesLoaded }
    ;({ steps: nextSteps, currentStepIndex } = olderFilamentSteps(nextCurrentStepLabel, changing, facts, previous))
  }
  const printerStage = isOlder ? olderPrinterStage(stageCode, nextCurrentStepLabel !== null, previous) : undefined
  return {
    currentStepIndex,
    currentStepLabel: nextCurrentStepLabel,
    steps: nextSteps,
    ...(printerStage ? { printerStage } : {}),
    // Only a change that names its slots carries what is about them.
    ...(slotCount > 0 ? { ...changing, currentSlotIndex: isSlotListed ? currentSlotIndex : null } : {}),
    ...(slotCount > 1 && slotSteps.length > 1 ? { slotSteps } : {}),
    ...(failed ? { failed } : {})
  }
}

function buildDefaultExternalSpools(printer: Printer): PrinterStatus['externalSpools'] {
  const spools: PrinterStatus['externalSpools'] = [{
    amsId: VIRTUAL_TRAY_MAIN_ID,
    nozzleId: 0,
    trayName: null,
    filamentType: null,
    color: null,
    colors: [],
    remainPercent: null,
    active: false,
    trayInfoIdx: null,
    caliIdx: null,
    k: null,
    trayUuid: null
  }]

  if (getPrinterControlCapabilities(printer.model).dualNozzles) {
    spools.push({
      amsId: VIRTUAL_TRAY_DEPUTY_ID,
      nozzleId: 1,
      trayName: null,
      filamentType: null,
      color: null,
      colors: [],
      remainPercent: null,
      active: false,
      trayInfoIdx: null,
      caliIdx: null,
      k: null,
      trayUuid: null
    })
  }

  return spools
}

type AmsUnitNozzleMap = Map<number, number>
type InstalledNozzleSpec = NozzleTypeInfo & { diameter: string | null }

function parseCurrentStageCode(print: Record<string, unknown>): string | null {
  const rawStageCode = print.stg_cur ?? print.stage_curr

  if (typeof rawStageCode === 'string' && /^-?\d+$/.test(rawStageCode)) {
    return rawStageCode
  }

  if (typeof rawStageCode === 'number' && Number.isFinite(rawStageCode)) {
    return String(Math.trunc(rawStageCode))
  }

  return null
}

function parseSubStageCode(print: Record<string, unknown>): string | null {
  const rawSubStage = print.mc_print_sub_stage

  if (typeof rawSubStage === 'string' && /^-?\d+$/.test(rawSubStage)) {
    return rawSubStage
  }

  if (typeof rawSubStage === 'number' && Number.isFinite(rawSubStage)) {
    return String(Math.trunc(rawSubStage))
  }

  return null
}

function parsePrintState(print: Record<string, unknown>): string | null {
  if (typeof print.print_status === 'string' && print.print_status.trim() !== '') {
    return print.print_status
  }

  if (typeof print.gcode_state === 'string' && print.gcode_state.trim() !== '') {
    return print.gcode_state
  }

  return null
}

function isSentinelSubStageCode(value: string | null): boolean {
  return value === '0' || value === '-1' || value === '255'
}

export function parseReport(value: unknown, printer: Printer, currentStatus?: PrinterStatus): Partial<PrinterStatus> | null {
  if (!value || typeof value !== 'object') return null
  const root = value as Record<string, unknown>

  // `info.command = "get_version"` is the reply to our post-connect version
  // request. It carries a list of modules. `ota` is the human-facing firmware
  // version Bambu publishes on its wiki / firmware download page; the rest
  // (each AMS unit, the various controllers) are surfaced as `firmwareModules`
  // so callers can tell when, e.g., an AMS unit lags the main firmware.
  const info = isObject(root.info) ? root.info : null
  if (info && info.command === 'get_version' && Array.isArray(info.module)) {
    const modules = parseFirmwareModules(info.module)
    if (modules.length > 0) {
      const ota = modules.find((module) => module.name === 'ota')
      const delta: Partial<PrinterStatus> = { firmwareModules: modules }
      if (ota) {
        delta.firmwareVersion = ota.version
        delta.printOptions = parsePrintOptions(
          {},
          currentStatus?.printOptions,
          printer.model,
          ota.version
        )
        delta.printStartOptions = parsePrintStartOptions(
          {},
          printer.model,
          delta.printOptions,
          currentStatus?.printStartOptions
        )
      }
      return delta
    }
  }

  const system = isObject(root.system) ? root.system : null
  const systemLightDelta = system ? parseSystemLightDelta(system, printer.model, currentStatus) : null

  const print = isObject(root.print) ? root.print : null
  if (!print) return systemLightDelta

  const delta: Partial<PrinterStatus> = {}
  if (systemLightDelta) Object.assign(delta, systemLightDelta)

  if ('sdcard' in print) {
    const raw = print.sdcard
    if (typeof raw === 'boolean') {
      delta.sdCardPresent = raw
    } else if (typeof raw === 'string') {
      const upper = raw.toUpperCase()
      delta.sdCardPresent = upper.includes('HAS_SDCARD') || upper === 'TRUE' || upper === 'NORMAL' || upper === '1'
    } else if (typeof raw === 'number') {
      delta.sdCardPresent = raw !== 0
    }
  }

  // `s_obj` lists the instance identify_ids the firmware currently skips for the
  // running print (partskip-capable firmware only). An empty array is a real state
  // ("nothing skipped"), so it is applied too; a malformed value is ignored like any
  // other unknown field. The status stays null until the printer first reports it.
  if (Array.isArray(print.s_obj)) {
    delta.skippedObjectIds = print.s_obj
      .map((value) => intOrNull(value))
      .filter((value): value is number => value !== null)
  }

  const printState = parsePrintState(print)
  if (printState) {
    delta.stage = mapStage(printState)
  }
  const rawSubStageCode = parseSubStageCode(print)
  const currentStageCode = parseCurrentStageCode(print)
  if (rawSubStageCode && !isSentinelSubStageCode(rawSubStageCode)) {
    delta.subStage = rawSubStageCode
  } else if (currentStageCode) {
    delta.subStage = currentStageCode
  } else if (rawSubStageCode) {
    delta.subStage = rawSubStageCode
  }
  const filamentChange = parseFilamentChange(print, currentStatus, printer.model, delta.stage)
  if (filamentChange) {
    delta.filamentChange = filamentChange
  }
  if (typeof print.mc_percent === 'number') {
    delta.progressPercent = clampPercent(print.mc_percent)
  }
  assignLayerProgress(delta, print)
  if (typeof print.mc_remaining_time === 'number') {
    delta.remainingMinutes = Math.max(0, Math.round(print.mc_remaining_time))
  }
  if (typeof print.job_id === 'string') {
    delta.jobId = print.job_id || null
  } else if (typeof print.job_id === 'number' && Number.isFinite(print.job_id)) {
    delta.jobId = String(Math.trunc(print.job_id))
  }
  if (typeof print.task_id === 'string') {
    delta.taskId = print.task_id || null
  } else if (typeof print.task_id === 'number' && Number.isFinite(print.task_id)) {
    delta.taskId = String(Math.trunc(print.task_id))
  }
  if (typeof print.subtask_name === 'string') {
    delta.jobName = print.subtask_name || null
  }
  if (typeof print.gcode_file === 'string') {
    delta.gcodeFile = print.gcode_file || null
  }
  // `flag3` bit 13: the firmware can stop a spool load or unload (`is_support_fila_change_abort`).
  const flag3 = intOrNull(print.flag3)
  if (flag3 !== null) delta.filamentChangeAbortSupported = ((flag3 >> 13) & 1) === 1

  const pauseSchedule = parsePrintPauseSchedule(print)
  if (pauseSchedule !== undefined) {
    delta.pauseSchedule = pauseSchedule
  } else if (currentStatus?.pauseSchedule != null && startsDifferentPrint(delta, currentStatus)) {
    delta.pauseSchedule = null
  }

  assignNumber(delta, 'bedTemp', print.bed_temper)
  assignNumber(delta, 'bedTarget', print.bed_target_temper)
  assignNumber(delta, 'nozzleTemp', print.nozzle_temper)
  assignNumber(delta, 'nozzleTarget', print.nozzle_target_temper)
  const nozzleRack = parseNozzleRack(print, currentStatus?.nozzleRack ?? null, printer.model)
  if (nozzleRack !== undefined) delta.nozzleRack = nozzleRack
  const reportedNozzles = parseNozzles(print, currentStatus?.nozzles ?? [])
  const nozzles = reportedNozzles && listsHotends(print) && isDirectToolheadEmpty(nozzleRack)
    ? reportedNozzles.map(withoutHotend)
    : reportedNozzles
  if (nozzles) {
    delta.nozzles = nozzles
    const primaryNozzle = nozzles.find((nozzle) => nozzle.extruderId === 0) ?? nozzles[0]
    if (primaryNozzle) {
      delta.nozzleTemp = primaryNozzle.currentTemp
      delta.nozzleTarget = primaryNozzle.targetTemp
    }
  }

  const filamentTrackSwitch = parseFilamentTrackSwitch(print, currentStatus?.filamentTrackSwitch ?? null)
  if (filamentTrackSwitch !== undefined) delta.filamentTrackSwitch = filamentTrackSwitch

  const amsFirmwareSwitch = parseAmsFirmwareSwitch(print)
  if (amsFirmwareSwitch !== undefined) delta.amsFirmwareSwitch = amsFirmwareSwitch
  assignChamberTemperature(delta, print, printer.model)
  assignFanSpeed(delta, 'fanGearSpeed', print.fan_gear)
  assignFanSpeed(delta, 'partFanPercent', print.cooling_fan_speed)
  assignFanSpeed(delta, 'auxFanPercent', print.big_fan1_speed)
  assignFanSpeed(delta, 'chamberFanPercent', print.big_fan2_speed)

  if ('wifi_signal' in print) {
    const wifiSignalDbm = parseWifiSignalDbm(print.wifi_signal)
    if (wifiSignalDbm !== null) delta.wifiSignalDbm = wifiSignalDbm
  }

  if ('net' in print) {
    const ipAddress = parseReportedIpAddress(print.net)
    if (ipAddress !== null) delta.ipAddress = ipAddress
  }

  const doorOpen = parseDoorOpen(print, printer.model)
  if (doorOpen !== null) delta.doorOpen = doorOpen

  const ductMode = parseDuctMode(print.device, printer.model)
  if (ductMode !== null) delta.ductMode = ductMode

  const ductAvailableModes = parseDuctAvailableModes(print.device, printer.model)
  if (ductAvailableModes !== null) delta.ductAvailableModes = ductAvailableModes

  if (typeof print.spd_lvl === 'number') {
    delta.speedLevel = print.spd_lvl
  }

  const chamberLightOffRequiresConfirm = parseChamberLightOffRequiresConfirm(print.stat)
  if (chamberLightOffRequiresConfirm !== null) {
    delta.chamberLightOffRequiresConfirm = chamberLightOffRequiresConfirm
  }

  delta.commandTransport = parseCommandTransport(print, currentStatus?.commandTransport)

  const lightCapabilities = resolveLightCapabilities('lights_report' in print ? print.lights_report : null, printer.model, currentStatus?.lightCapabilities)
  if (!sameLightCapabilities(lightCapabilities, currentStatus?.lightCapabilities)) {
    delta.lightCapabilities = lightCapabilities
  }

  if ('lights_report' in print) {
    const lightModes = parseLightModes(print.lights_report, currentStatus?.lightModes)
    if (lightModes !== null) {
      delta.lightModes = lightModes
      if (lightModes.chamber === 'on' || lightModes.chamber === 'off') {
        delta.lightOn = lightModes.chamber === 'on'
      }
    }
  }

  if ('hms' in print || 'print_error' in print) {
    const deviceType = getHmsDeviceType(printer.serial)
    if ('hms' in print) {
      delta.hmsErrors = parseHmsErrors(print.hms, deviceType)
    }
    if ('print_error' in print) {
      delta.deviceError = parseDeviceError(print.print_error, deviceType)
    }
    // When only `print_error` arrives without the `hms` array, preserve
    // existing HMS entries so a partial clear doesn't wipe unrelated errors.
    if (!('hms' in print) && delta.hmsErrors?.length === 0) {
      delete delta.hmsErrors
    }
  }

  delta.printOptions = parsePrintOptions(
    print,
    currentStatus?.printOptions,
    printer.model,
    currentStatus?.firmwareVersion
  )
  delta.printStartOptions = parsePrintStartOptions(
    print,
    printer.model,
    delta.printOptions,
    currentStatus?.printStartOptions
  )

  delta.amsSettings = parseAmsSettings(print, currentStatus?.amsSettings)

  if (isObject(print.ams)) {
    const amsNozzleMap = parseAmsUnitNozzleMap(print, printerModelHasDirectRack(printer.model))
    const trackSwitch = delta.filamentTrackSwitch !== undefined ? delta.filamentTrackSwitch : currentStatus?.filamentTrackSwitch
    const ams = parseAms(print.ams, currentStatus?.ams ?? [], amsNozzleMap, {
      directRack: printerModelHasDirectRack(printer.model),
      trackSwitchInstalled: trackSwitch?.installed === true
    })
    if (ams) delta.ams = ams
  } else {
    const amsNozzleMap = parseAmsUnitNozzleMap(print, printerModelHasDirectRack(printer.model))
    if (amsNozzleMap && currentStatus?.ams.length) {
      delta.ams = applyAmsUnitNozzleMap(currentStatus.ams, amsNozzleMap)
    }
  }

  const dryingModule = parseDryingModuleReport(print, printer.model)
  if (dryingModule) {
    const withModule = applyDryingModule(delta.ams ?? currentStatus?.ams ?? [], dryingModule)
    if (withModule) delta.ams = withModule
  }

  const unitsBeforePrintUse = delta.ams ?? currentStatus?.ams ?? []
  const unitsWithPrintUse = applyPrintUse(unitsBeforePrintUse, print, currentStatus?.ams ?? [])
  if (unitsWithPrintUse !== unitsBeforePrintUse) delta.ams = unitsWithPrintUse

  const externalSpools = parseExternalSpools(print, currentStatus?.externalSpools ?? [], printer.model)
  if (externalSpools) delta.externalSpools = externalSpools

  const pressureAdvanceStateDelta = parsePressureAdvanceStateDelta(
    print,
    delta.ams ?? currentStatus?.ams ?? [],
    delta.externalSpools ?? currentStatus?.externalSpools ?? []
  )
  if (pressureAdvanceStateDelta) {
    delta.ams = pressureAdvanceStateDelta.ams
    delta.externalSpools = pressureAdvanceStateDelta.externalSpools
  }

  const activeTraySelections = parseActiveTraySelections(print)
  if (activeTraySelections) {
    const highlighted = applyActiveTraySelections(
      delta.ams ?? currentStatus?.ams ?? [],
      delta.externalSpools ?? currentStatus?.externalSpools ?? [],
      activeTraySelections
    )
    delta.ams = highlighted.ams
    delta.externalSpools = highlighted.externalSpools
  }

  return delta
}


function assignNumber(target: Partial<PrinterStatus>, key: keyof PrinterStatus, value: unknown): void {
  const n = numberOrNull(value)
  if (n !== null) {
    ;(target as Record<string, unknown>)[key as string] = n
  }
}

function assignLayerProgress(target: Partial<PrinterStatus>, print: Record<string, unknown>): void {
  const currentLayer = roundedNonNegativeInt(numberOrNull(print.layer_num))
  const totalLayers = roundedNonNegativeInt(numberOrNull(print.total_layer_num))

  if (currentLayer !== null) target.currentLayer = currentLayer
  if (totalLayers !== null) target.totalLayers = totalLayers
}

/**
 * The pause schedule the printer publishes for the file it is running (`print.p_list`), which is
 * the same field BambuStudio 2.8.2 draws its own gauge markers from
 * (`DeviceCore/DevPrintTaskInfo.cpp`). Each entry is `{ p, t, i, l }`: progress percent, minutes
 * remaining at that pause, 1-based pause index, and layer.
 *
 * Returns `undefined` for "the report said nothing about this", which is both the ordinary case
 * for a delta report and the permanent case for firmware that predates the field. That is
 * reserved for a payload with no usable SHAPE at all, mirroring Studio's "invalid updates leave
 * the last valid schedule unchanged"; an individual entry that cannot be placed is dropped on its
 * own. Rejecting a whole list over one odd entry would silently disable the preferred producer
 * for a whole print, with nothing logged and no test able to notice.
 *
 * Three details this is deliberately careful about, because no firmware has been available to
 * check any of them against and each fails silently:
 *
 * - **`i` is not copied, and the ordinal is derived from `total` instead.** Whether `i` is 0- or
 *   1-based cannot be established from Studio's source, so requiring `i >= 1` would have
 *   discarded every frame on firmware that counts from zero. But numbering purely by position in
 *   the list is wrong too, because the list may hold only the pauses still PENDING: Studio's
 *   `getPassedCount` returns the minimum `i` and is documented as "how many pause points precede
 *   the next pending pause", which only means anything if consumed pauses drop out. So the first
 *   listed pause is numbered `total - list.length + 1`, which is correct whether the list is
 *   trimmed or complete, and needs no assumption about `i` at all.
 * - **A negative `t` means "cannot say", not zero.** Studio filters on `>= 0` before drawing
 *   (`StatusPanel.cpp:1809`), so firmware does emit it; clamping would make the UI quote a
 *   duration nobody computed.
 * - **`p` is trusted as-is** rather than recomputed: it is on the same time-linear scale as
 *   `mc_percent`, which is the only scale a marker can be placed on.
 */
/**
 * Whether this report is about a DIFFERENT print than the one the status currently describes.
 *
 * Exists for the pause schedule, which is job-scoped and whose end nothing reports: firmware that
 * publishes `p_list` once at print start would otherwise leave one print's pauses on the bar of
 * the next, which reads as a promise the printer will stop when it will not.
 *
 * Tests every identity the printer reports, not just `task_id`. A print started from the SD card
 * or over LAN can carry an empty or constant task id, so keying on that alone left a stale
 * schedule standing for exactly the prints most likely to have come from elsewhere. Only a field
 * the report actually CHANGED counts: a delta that simply omits one says nothing about it.
 */
function startsDifferentPrint(delta: Partial<PrinterStatus>, currentStatus: PrinterStatus): boolean {
  const changed = <K extends 'taskId' | 'jobId' | 'gcodeFile' | 'jobName'>(key: K): boolean =>
    delta[key] !== undefined && delta[key] !== currentStatus[key]
  return changed('taskId') || changed('jobId') || changed('gcodeFile') || changed('jobName')
}

function parsePrintPauseSchedule(print: Record<string, unknown>): PrintPauseSchedule | undefined {
  const raw = print.p_list
  if (!isObject(raw)) return undefined

  const total = roundedNonNegativeInt(numberOrNull(raw.total))
  const list = raw.list
  if (total === null || !Array.isArray(list)) return undefined

  const alreadyPassed = Math.max(0, total - list.length)
  const placeable: Array<{
    index: number
    layer: number
    progressPercent: number
    remainingMinutes: number | null
  }> = []
  for (const [position, entry] of list.entries()) {
    if (!isObject(entry)) continue
    const rawPercent = numberOrNull(entry.p)
    const rawLayer = numberOrNull(entry.l)
    const rawRemaining = numberOrNull(entry.t)
    // Both of these POSITION the pause, so an entry missing either cannot be drawn at all.
    if (rawPercent === null || rawLayer === null || rawPercent < 0 || rawLayer <= 0) continue
    placeable.push({
      // Reserve the ordinal of an unplaceable entry. Compressing the filtered list would relabel
      // every later pause, while `total - list.length` still accounts for entries firmware
      // actually removed from the front after they passed.
      index: alreadyPassed + position + 1,
      layer: Math.round(rawLayer),
      progressPercent: Math.max(0, Math.min(100, Math.round(rawPercent))),
      remainingMinutes: rawRemaining === null || rawRemaining < 0 ? null : Math.round(rawRemaining)
    })
  }

  placeable.sort((a, b) => a.layer - b.layer)
  // The cap matches `printPauseScheduleSchema`'s own, because a schedule the wire schema then
  // rejects would fail validation in the browser and take the WHOLE status frame down with it,
  // freezing the card.
  const points: PrintPausePoint[] = placeable
    .slice(0, MAX_PRINT_PAUSE_POINTS)

  // `totalLayers` stays null: it exists to vet a schedule scanned from a file we dispatched, and
  // the printer's own list is by definition about the file it is running.
  return { total, points, totalLayers: null, source: 'printer' }
}

/**
 * Chamber temperature arrives in both the legacy `print.chamber_temper`
 * field and the newer V2 `print.device.ctc.info.temp` bit-packed payload.
 * Prefer the V2 reading when present so H2D/H2C chambers surface live temp.
 */
function assignChamberTemperature(
  target: Partial<PrinterStatus>,
  print: Record<string, unknown>,
  model: Printer['model']
): void {
  if (!getPrinterDisplayCapabilities(model).chamberTemperature) return

  assignNumber(target, 'chamberTemp', print.chamber_temper)
  assignNumber(target, 'chamberTarget', print.ctt)

  const device = isObject(print.device) ? print.device : null
  const ctc = device && isObject(device.ctc) ? device.ctc : null
  const info = ctc && isObject(ctc.info) ? ctc.info : null
  const packedTemp = info ? numberOrNull(info.temp) : null
  if (packedTemp === null) return

  ;(target as Record<string, unknown>).chamberTemp = packedTemp >>> 0 & 0xffff
  ;(target as Record<string, unknown>).chamberTarget = packedTemp >>> 16 & 0xffff
}

/**
 * Bambu reports fan speed as either a 0-100 percentage or a stringified
 * 0-15 gear value. Normalize both to a 0-100 percent so the UI can render
 * a single bar regardless of source.
 */
function assignFanSpeed(target: Partial<PrinterStatus>, key: keyof PrinterStatus, value: unknown): void {
  let n: number | null = null
  if (typeof value === 'number' && Number.isFinite(value)) {
    n = value
  } else if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) n = parsed
  }
  if (n === null) return
  if (n <= 15) n = Math.round((n / 15) * 100)
  ;(target as Record<string, unknown>)[key as string] = Math.max(0, Math.min(100, n))
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(100, value))
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function numberOrNull(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return null
}

function intOrNull(value: unknown): number | null {
  const numeric = numberOrNull(value)
  return numeric === null ? null : Math.round(numeric)
}

function booleanishOrNull(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value
  if (typeof value === 'number' && Number.isFinite(value)) return value !== 0
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase()
    if (normalized === 'true' || normalized === '1' || normalized === 'on') return true
    if (normalized === 'false' || normalized === '0' || normalized === 'off') return false
  }
  return null
}

function parseWifiSignalDbm(value: unknown): number | null {
  const numeric = numberOrNull(value)
  if (numeric !== null) return Math.round(numeric)
  if (typeof value !== 'string') return null

  const match = value.match(/(-?\d+)/)
  return match ? Number(match[1]) : null
}

function parseReportedIpAddress(value: unknown): string | null {
  if (!isObject(value) || !Array.isArray(value.info)) return null

  for (const entry of value.info) {
    if (!isObject(entry)) continue
    const rawIp = numberOrNull(entry.ip)
    if (rawIp == null || rawIp <= 0) continue
    return littleEndianIpv4(rawIp)
  }

  return null
}

function littleEndianIpv4(value: number): string {
  const normalized = value >>> 0
  return [
    normalized & 0xff,
    normalized >>> 8 & 0xff,
    normalized >>> 16 & 0xff,
    normalized >>> 24 & 0xff
  ].join('.')
}

function roundedNonNegativeInt(value: number | null): number | null {
  if (value === null) return null
  return Math.max(0, Math.round(value))
}

const HOME_FLAG_DOOR_OPEN_MASK = 0x00800000
const STAT_DOOR_OPEN_MASK = 0x00800000

function parseDoorOpen(print: Record<string, unknown>, model: Printer['model']): boolean | null {
  if (!supportsPrinterDoorSensor(model)) return null

  if ((model === 'X1' || model === 'X1C' || model === 'X1E') && 'home_flag' in print) {
    const homeFlag = numberOrNull(print.home_flag)
    if (homeFlag !== null) return ((homeFlag >>> 0) & HOME_FLAG_DOOR_OPEN_MASK) !== 0
  }

  if ((model === 'X2D' || model === 'P2S' || model === 'H2D' || model === 'H2DPRO' || model === 'H2C' || model === 'H2S' || model === 'H3C' || model === 'P3C') && typeof print.stat === 'string') {
    const statValue = Number.parseInt(print.stat, 16)
    if (Number.isFinite(statValue)) return (((statValue >>> 0) & STAT_DOOR_OPEN_MASK) !== 0)
  }

  return null
}

const AIRDUCT_MODE_MAP: Record<number, PrinterAirductMode> = {
  0: 'cooling',
  1: 'heating',
  2: 'laser'
}

const LIGHT_NODE_MAP = {
  chamber_light: 'chamber',
  heatbed_light: 'heatbed',
  work_light: 'work'
} as const

const SECONDARY_CHAMBER_LIGHT_NODE = 'chamber_light2'

function parseDuctMode(value: unknown, model: Printer['model']): PrinterAirductMode | null {
  if (!supportsPrinterAirductMode(model)) return null
  if (!isObject(value) || !isObject(value.airduct)) return null

  const modeId = roundedNonNegativeInt(numberOrNull(value.airduct.modeCur))
  if (modeId === null) return null
  return AIRDUCT_MODE_MAP[modeId] ?? null
}

function parseDuctAvailableModes(value: unknown, model: Printer['model']): PrinterStatus['ductAvailableModes'] | null {
  if (!supportsPrinterAirductMode(model)) return null
  if (!isObject(value) || !isObject(value.airduct) || !Array.isArray(value.airduct.modeList)) return null

  const modes: PrinterStatus['ductAvailableModes'] = []
  for (const entry of value.airduct.modeList) {
    if (!isObject(entry)) continue
    const modeId = roundedNonNegativeInt(numberOrNull(entry.modeId))
    if (modeId == null) continue
    const mode = AIRDUCT_MODE_MAP[modeId]
    if ((mode === 'cooling' || mode === 'heating') && !modes.includes(mode)) {
      modes.push(mode)
    }
  }
  return modes
}

function resolveLightCapabilities(
  value: unknown,
  model: Printer['model'],
  current: PrinterStatus['lightCapabilities'] | undefined
): PrinterStatus['lightCapabilities'] {
  const next: PrinterStatus['lightCapabilities'] = {
    chamber: true,
    heatbed: current?.heatbed ?? HEATBED_LIGHT_MODELS.has(model),
    work: current?.work ?? false
  }

  if (supportsPrinterSecondaryChamberLight(model)) {
    next.chamber = true
  }

  if (!Array.isArray(value)) return next
  for (const entry of value) {
    if (!isObject(entry) || typeof entry.node !== 'string') continue
    if (entry.node === SECONDARY_CHAMBER_LIGHT_NODE) {
      next.chamber = true
      continue
    }
    const node = LIGHT_NODE_MAP[entry.node as keyof typeof LIGHT_NODE_MAP]
    if (node) next[node] = true
  }

  return next
}

function sameLightCapabilities(
  next: PrinterStatus['lightCapabilities'],
  current: PrinterStatus['lightCapabilities'] | undefined
): boolean {
  if (!current) return false
  return next.chamber === current.chamber
    && next.heatbed === current.heatbed
    && next.work === current.work
}

function parseLightModes(
  value: unknown,
  current: PrinterStatus['lightModes'] | undefined
): PrinterStatus['lightModes'] | null {
  if (!Array.isArray(value)) return null

  const next: PrinterStatus['lightModes'] = {
    chamber: current?.chamber ?? null,
    heatbed: current?.heatbed ?? null,
    work: current?.work ?? null
  }
  let changed = false
  let chamberModeFromSecondary: PrinterLightMode | null = null
  let sawPrimaryChamber = false

  for (const entry of value) {
    if (!isObject(entry) || typeof entry.node !== 'string') continue
    if (entry.node === SECONDARY_CHAMBER_LIGHT_NODE) {
      chamberModeFromSecondary = parseLightMode(entry.mode)
      continue
    }
    const node = LIGHT_NODE_MAP[entry.node as keyof typeof LIGHT_NODE_MAP]
    const mode = parseLightMode(entry.mode)
    if (!node || mode == null || next[node] === mode) continue
    if (node === 'chamber') {
      sawPrimaryChamber = true
    }
    next[node] = mode
    changed = true
  }

  if (!sawPrimaryChamber && chamberModeFromSecondary != null && next.chamber !== chamberModeFromSecondary) {
    next.chamber = chamberModeFromSecondary
    changed = true
  }

  return changed ? next : null
}

function parseLightMode(value: unknown): PrinterLightMode | null {
  if (typeof value !== 'string') return null
  switch (value) {
    case 'on':
    case 'off':
    case 'flashing':
    case 'unknown':
      return value
    default:
      return 'unknown'
  }
}

function parseSystemLightDelta(
  value: Record<string, unknown>,
  model: Printer['model'],
  currentStatus: PrinterStatus | undefined
): Partial<PrinterStatus> | null {
  if (value.command !== 'ledctrl' || typeof value.led_node !== 'string') return null

  const mode = parseLightMode(value.led_mode)
  if (mode == null) return null

  if (value.led_node === SECONDARY_CHAMBER_LIGHT_NODE && currentStatus?.lightModes.chamber != null) {
    return null
  }

  const node = value.led_node === SECONDARY_CHAMBER_LIGHT_NODE
    ? 'chamber'
    : LIGHT_NODE_MAP[value.led_node as keyof typeof LIGHT_NODE_MAP]
  if (!node) return null

  const lightModes: PrinterStatus['lightModes'] = {
    chamber: currentStatus?.lightModes.chamber ?? null,
    heatbed: currentStatus?.lightModes.heatbed ?? null,
    work: currentStatus?.lightModes.work ?? null
  }
  lightModes[node] = mode

  const lightCapabilities = resolveLightCapabilities(null, model, currentStatus?.lightCapabilities)
  lightCapabilities[node] = true

  return {
    lightModes,
    lightCapabilities,
    ...(node === 'chamber' && (mode === 'on' || mode === 'off') ? { lightOn: mode === 'on' } : {})
  }
}

function hexBitsValue(value: string | null, startBit: number, bitCount: number): number | null {
  if (!value || startBit < 0 || bitCount <= 0) return null
  const normalized = value.trim().toLowerCase()
  if (!/^[0-9a-f]+$/.test(normalized)) return null

  let result = 0
  for (let offset = 0; offset < bitCount; offset += 1) {
    if (isHexBitSet(normalized, startBit + offset)) {
      result |= 1 << offset
    }
  }
  return result
}

function mapStage(gcodeState: string): PrinterStage {
  switch (gcodeState.toUpperCase()) {
    case 'IDLE':
      return 'idle'
    case 'FINISH':
      return 'finished'
    case 'PREPARE':
      return 'preparing'
    case 'RUNNING':
      return 'printing'
    case 'PAUSE':
      return 'paused'
    case 'FAILED':
      return 'failed'
    default:
      return 'unknown'
  }
}

/**
 * Normalize the printer's HMS array (and optional top-level `print_error`)
 * into a flat list of `{ code, message }` entries. Each entry's code is the
 * canonical Bambu identifier (16 hex chars for HMS, 8 hex chars for
 * `print_error`) so the UI can show it consistently and link to Bambu's
 * lookup page when no description is known.
 */
function parseHmsErrors(
  hms: unknown,
  deviceType: string | null
): PrinterStatus['hmsErrors'] {
  const entries: PrinterStatus['hmsErrors'] = []
  const seen = new Set<string>()

  if (Array.isArray(hms)) {
    for (const raw of hms) {
      if (!isObject(raw)) continue
      const attr = numberOrNull(raw.attr)
      const code = numberOrNull(raw.code)
      if (code === null) continue
      const canonical = formatHmsCode(attr ?? 0, code)
      if (seen.has(canonical)) continue
      seen.add(canonical)
      // Hide codes the HMS dictionary has no description for (e.g. 0500-0600-0002-0070):
      // the printer and Bambu Handy/Studio don't surface them either, so a bare code with
      // no text is noise. Dropping it here hides it everywhere (status, chips, notifications).
      const message = lookupHmsMessage(canonical, deviceType)
      if (!message) continue
      const actions = lookupHmsActions(canonical, deviceType)
      entries.push({
        code: canonical,
        message,
        ...(actions != null ? { actions } : {})
      })
    }
  }

  return entries
}

function parseDeviceError(
  printError: unknown,
  deviceType: string | null
): PrinterStatus['deviceError'] {
  const printErrorCode = numberOrNull(printError)
  if (printErrorCode === null || printErrorCode === 0) {
    return null
  }

  const canonical = formatPrintErrorCode(printErrorCode)
  const actions = lookupHmsActions(canonical, deviceType)
  return {
    code: canonical,
    message: lookupHmsMessage(canonical, deviceType),
    ...(actions != null ? { actions } : {})
  }
}

/**
 * AMS report shape: `print.ams = { ams: [{ id, humidity, humidity_raw, temp, tray: [...] }] }`.
 * Bambu sends partial deltas at the unit level too, but for the v1 dashboard
 * we just take whatever the latest message contains; the merge happens at the
 * top-level `PrinterStatus` so prior units survive.
 *
 * Two humidity fields exist on the wire:
 * - `humidity_raw` is an actual percentage (0-100) and is only emitted by
 *   newer hardware (AMS 2 Pro, AMS HT). When present we surface it as
 *   `humidityPercent`.
 * - `humidity` is a coarse 1-5 index (1 = very dry, 5 = wet) that older AMS
 *   units report instead of a percentage. Surfaced as `humidityLevel` so the
 *   UI can render it as a level rather than mistaking it for a percentage.
 */
function parseAms(
  value: Record<string, unknown>,
  existingUnits: PrinterStatus['ams'],
  amsNozzleMap: AmsUnitNozzleMap | null,
  machine: AmsMachineContext
): PrinterStatus['ams'] | null {
  const list = Array.isArray(value.ams) ? value.ams : null
  const trayExistBits = stringOrNull(value.tray_exist_bits)
  const trayReadingBits = stringOrNull(value.tray_reading_bits)
  const trayReadDoneBits = stringOrNull(value.tray_read_done_bits)
  if (!list && !trayExistBits && !trayReadingBits && !trayReadDoneBits) return null

  const unitsById = new Map<number, PrinterStatus['ams'][number]>(
    existingUnits.map((unit) => [
      unit.unitId,
      {
        ...unit,
        slots: unit.slots.map((slot) => ({ ...slot }))
      }
    ])
  )

  if (list) {
    for (const entry of list) {
      if (!isObject(entry)) continue
      const unitId = numberOrNull(entry.id) ?? 0
      const previousUnit = unitsById.get(unitId)
      const infoBits = stringOrNull(entry.info)
      const amsType = hexBitsValue(infoBits, 0, 4)
      const cycle = parseDryingCycle(entry, previousUnit)
      const ownHumidityPercent = 'humidity_raw' in entry ? parseAmsHumidityPercent(entry.humidity_raw, null) : null
      const ownTemperature = 'temp' in entry ? parseAmsTemperature(entry.temp, null) : null
      // DevAmsType code lives in `info` bits 0-3; when a delta omits `info`,
      // keep the type resolved from an earlier report. Drives the global
      // tray-index math (AMS HT / N3S units number their trays 128+).
      const unitType = amsType != null ? amsUnitTypeFromCode(amsType) : previousUnit?.type ?? 'unknown'
      const blockedReasons = 'dry_sf_reason' in entry
        ? parseDryingBlockedReasons(entry.dry_sf_reason)
        : previousUnit?.dryingBlockedReasons
      const nextUnit: PrinterStatus['ams'][number] = {
        unitId,
        type: unitType,
        nozzleId: amsNozzleMap?.get(unitId) ?? previousUnit?.nozzleId ?? null,
        switchInput: 'info' in entry
          ? parseAmsUnitSwitchInputFromInfo(entry, machine)
          : previousUnit?.switchInput ?? null,
        // An AMS built into a nozzle rack dries only through a zone or the drying module, which
        // the zone and module passes below decide. Every other unit keeps the type-based rule.
        supportDrying: isRackAmsUnitType(unitType)
          ? previousUnit != null && previousUnit.supportDrying && driesByZoneOrModule(previousUnit)
          : amsType === 3 || amsType === 4 || previousUnit?.supportDrying === true,
        ...cycle,
        humidityPercent: ownHumidityPercent ?? previousUnit?.humidityPercent ?? null,
        humidityLevel: 'humidity' in entry ? clampHumidityLevel(numberOrNull(entry.humidity)) : previousUnit?.humidityLevel ?? null,
        temperature: ownTemperature ?? previousUnit?.temperature ?? null,
        ...carriedDryingTarget(previousUnit),
        ...(blockedReasons ? { dryingBlockedReasons: blockedReasons } : {}),
        slots: previousUnit?.slots.map((slot) => ({ ...slot })) ?? []
      }

      if ('zone_info' in entry) {
        applyAmsDryingZones(nextUnit, parseAmsDryingZones(entry.zone_info), {
          previousUnit,
          reportedOwnTemperature: ownTemperature !== null,
          reportedOwnHumidity: ownHumidityPercent !== null
        })
      } else if (previousUnit?.dryingZoneId != null) {
        // The cycle of such a unit is its zone's, which this report says nothing about.
        Object.assign(nextUnit, dryingCycleOf(previousUnit))
      }
      if (previousUnit?.dryingModule) keepDryingModuleCycle(nextUnit, previousUnit)

      const trays = Array.isArray(entry.tray) ? entry.tray : []
      // Index taken BEFORE the filter: it is the fallback slot id, so it has to be the
      // slot's position on the wire. Indexing the filtered array would shift every tray
      // after a non-object entry down one, writing a slot's state onto its neighbour.
      for (const [index, tray] of trays.entries()) {
        if (!isObject(tray)) continue
        const slotId = numberOrNull(tray.id) ?? index
        const previousSlot = nextUnit.slots.find((slot) => slot.slot === slotId)
        const reportedFilamentType = 'tray_type' in tray ? stringOrNull(tray.tray_type) : undefined
        const clearsPreviousTrayIdentity = reportedFilamentType === null
        const filamentType: string | null = 'tray_type' in tray ? reportedFilamentType ?? null : previousSlot?.filamentType ?? null
        const trayInfoIdx = 'tray_info_idx' in tray
          ? stringOrNull(tray.tray_info_idx)
          : clearsPreviousTrayIdentity
            ? null
            : previousSlot?.trayInfoIdx ?? null
        const trayName = 'tray_id_name' in tray || 'tray_sub_brands' in tray
          ? stringOrNull(tray.tray_id_name) ?? stringOrNull(tray.tray_sub_brands) ?? null
          : clearsPreviousTrayIdentity
            ? null
            : previousSlot?.trayName ?? null
        const remainPercent = 'remain' in tray
          ? parseRemainPercent(numberOrNull(tray.remain))
          : clearsPreviousTrayIdentity
            ? null
            : previousSlot?.remainPercent ?? null
        const trayExists = parseAmsTrayExists(trayExistBits, unitId, slotId, unitType)
        // Third-party AMS spools may have no RFID-backed tray identity but
        // still report physical occupancy through `tray_exist_bits`.
        // BambuStudio renders `is_exists && !is_tray_info_ready()` as a
        // third-party placeholder, and only treats `!is_exists` as empty.
        const isEmpty = trayExists === false || (
          trayExists !== true
          && filamentType === null
          && trayInfoIdx === null
          && trayName === null
          && remainPercent === null
        )
        const color = 'tray_color' in tray ? parseTrayColor(tray.tray_color) : previousSlot?.color ?? null
        const opacity = 'tray_color' in tray ? parseTrayOpacity(tray.tray_color) : previousSlot?.opacity
        const colors = 'cols' in tray
          ? parseTrayColors(tray.cols, color)
          : 'tray_color' in tray
            ? (color ? [color] : [])
            : previousSlot?.colors ?? (color ? [color] : [])
        const caliIdx = 'cali_idx' in tray
          ? intOrNull(tray.cali_idx)
          : clearsPreviousTrayIdentity
            ? null
            : previousSlot?.caliIdx ?? null
        const k = 'k' in tray
          ? numberOrNull(tray.k)
          : clearsPreviousTrayIdentity
            ? null
            : previousSlot?.k ?? null
        const trayUuid = 'tray_uuid' in tray
          ? parseTrayUuid(tray.tray_uuid)
          : clearsPreviousTrayIdentity
            ? null
            : previousSlot?.trayUuid ?? null
        const nextSlot: PrinterStatus['ams'][number]['slots'][number] = {
          slot: slotId,
          trayName,
          filamentType,
          color,
          colors,
          ...(opacity === undefined ? {} : { opacity }),
          remainPercent,
          active: previousSlot?.active ?? false,
          isReading: previousSlot?.isReading ?? false,
          occupied: trayExists ?? !isEmpty,
          trayInfoIdx,
          caliIdx,
          k,
          trayUuid,
          ...carriedTotalWeight(tray, clearsPreviousTrayIdentity ? null : previousSlot)
        }
        if (isEmpty) clearSlotFilamentIdentity(nextSlot)

        const existingIndex = nextUnit.slots.findIndex((slot) => slot.slot === slotId)
        if (existingIndex >= 0) nextUnit.slots[existingIndex] = nextSlot
        else nextUnit.slots.push(nextSlot)
      }

      nextUnit.slots.sort((left, right) => left.slot - right.slot)
      unitsById.set(unitId, nextUnit)
    }
  }

  const units = Array.from(unitsById.values()).sort((left, right) => left.unitId - right.unitId)
  if (amsNozzleMap) {
    for (const unit of units) {
      unit.nozzleId = amsNozzleMap.get(unit.unitId) ?? unit.nozzleId ?? null
    }
  }
  // `tray_exist_bits` is the printer's authoritative per-slot occupancy, and it
  // describes EVERY slot, including any this report said nothing else about, which the
  // per-tray loop above cannot reach because it only visits trays the payload carried.
  //
  // A BACKSTOP, not a fix for anything observed. A bridge capture of an H2D
  // (`bambu-report-parser.capture.test.ts`) shows this firmware always sending the
  // complete four-tray list per unit and stripping a removed slot's object to
  // `{id, state}`, so the loop already reaches every slot and the sweep changes
  // nothing there. It is kept because it is idempotent when the list IS complete
  // (same bits, same answer) and costs one pass, while the alternative is trusting one
  // firmware on one model. Do not cite it as fixing a reported symptom.
  //
  // Runs only when the bits are present: absence is not emptiness. That case is real,
  // the same capture has AMS frames carrying full tray identity and no bitmap at all.
  if (trayExistBits !== null) {
    for (const unit of units) {
      for (const slot of unit.slots) {
        const exists = parseAmsTrayExists(trayExistBits, unit.unitId, slot.slot, unit.type)
        if (exists === null) continue
        slot.occupied = exists
        if (!exists) clearSlotFilamentIdentity(slot)
      }
    }
  }

  // Indexed by the SAME bands as the exist bitmap above: BambuStudio feeds one
  // `DevAms::GetTrayId` index to both fields. This used to walk a running counter over
  // the slots, which agrees only for a contiguous set of classic 4-slot units -- an
  // AMS HT unit (band 16+), an N9 (band 24+), or any gap in the unit ids made it read
  // a neighbouring unit's bit, so the rescanning indicator appeared on the wrong tray.
  if (isHexBits(trayReadingBits)) {
    for (const unit of units) {
      for (const slot of unit.slots) {
        const bitIndex = amsTrayExistBitIndex(unit.unitId, slot.slot, unit.type)
        // Unmapped band: say nothing, rather than claim this tray is not reading.
        if (bitIndex === null) continue
        slot.isReading = isHexBitSet(trayReadingBits, bitIndex)
      }
    }
  }

  return units
}

/** What the rest of the machine changes about how an AMS reports itself. */
interface AmsMachineContext {
  /** The printer has a direct-feed nozzle rack (H3C, P3C), so it has one extruder. */
  directRack: boolean
  /** A Filament Track Switch is known to be fitted. */
  trackSwitchInstalled: boolean
}

type ParsedAmsUnit = PrinterStatus['ams'][number]

/** The fields that describe a unit's current or last drying cycle. */
type DryingCycleState = Pick<
  ParsedAmsUnit,
  'dryTimeRemainingMinutes' | 'dryingActive' | 'dryingPhase' | 'dryingFault' | 'dryFilament' | 'dryTemperature' | 'dryDurationHours'
>

function isRackAmsUnitType(unitType: AmsUnitType): boolean {
  return unitType === 'ams-3h' || unitType === 'ams-3p'
}

/** Whether the unit's drying cycle is reported by one of its zones or by the drying module. */
function driesByZoneOrModule(unit: ParsedAmsUnit): boolean {
  return unit.dryingZoneId != null || unit.dryingModule != null
}

function dryingCycleOf(unit: ParsedAmsUnit): DryingCycleState {
  return {
    dryTimeRemainingMinutes: unit.dryTimeRemainingMinutes,
    dryingActive: unit.dryingActive,
    dryingPhase: unit.dryingPhase,
    dryingFault: unit.dryingFault ?? null,
    dryFilament: unit.dryFilament,
    dryTemperature: unit.dryTemperature,
    dryDurationHours: unit.dryDurationHours
  }
}

/** The optional "what dries this unit" fields, carried across a report that does not restate them. */
function carriedDryingTarget(
  previous: ParsedAmsUnit | undefined
): Pick<ParsedAmsUnit, 'dryingZoneId' | 'dryingSlots' | 'dryingChamber' | 'dryingModule'> {
  if (!previous) return {}
  return {
    ...(previous.dryingZoneId != null ? { dryingZoneId: previous.dryingZoneId } : {}),
    ...(previous.dryingSlots ? { dryingSlots: [...previous.dryingSlots] } : {}),
    ...(previous.dryingChamber ? { dryingChamber: { ...previous.dryingChamber } } : {}),
    ...(previous.dryingModule ? { dryingModule: { ...previous.dryingModule } } : {})
  }
}

/**
 * A drying cycle as an AMS entry, or one zone of it, reports it: status in `info` bits 4-7,
 * minutes left in `dry_time`, and the settings in `dry_setting`. A field the report leaves
 * out keeps its previous value.
 */
function parseDryingCycle(source: Record<string, unknown>, previous: DryingCycleState | undefined): DryingCycleState {
  const infoBits = stringOrNull(source.info)
  const dryStatus = hexBitsValue(infoBits, 4, 4)
  const dryTime = 'dry_time' in source
    ? roundedNonNegativeInt(numberOrNull(source.dry_time))
    : previous?.dryTimeRemainingMinutes ?? null
  const drySetting = isObject(source.dry_setting) ? source.dry_setting : null

  return {
    dryTimeRemainingMinutes: dryTime,
    ...(dryStatus != null ? reportedDryingState(dryStatus) : carriedDryingState(dryTime, previous)),
    dryFilament: drySetting && 'dry_filament' in drySetting
      ? stringOrNull(drySetting.dry_filament)
      : previous?.dryFilament ?? null,
    dryTemperature: drySetting && 'dry_temperature' in drySetting
      ? numberOrNull(drySetting.dry_temperature)
      : previous?.dryTemperature ?? null,
    dryDurationHours: drySetting && 'dry_duration' in drySetting
      ? roundedNonNegativeInt(numberOrNull(drySetting.dry_duration))
      : previous?.dryDurationHours ?? null
  }
}

/** `DevAms::CannotDryReason`, by wire code. */
const DRYING_BLOCKED_REASON_BY_CODE: Record<number, PrinterAmsDryingBlockedReason> = {
  0: 'taskOccupied',
  1: 'insufficientPower',
  2: 'amsBusy',
  3: 'filamentAtOutlet',
  4: 'starting',
  5: 'unsupportedIn2dMode',
  6: 'dryingInProgress',
  7: 'upgrading',
  8: 'powerNotConnected',
  9: 'stopping',
  10: 'filamentAtOutletManualUnload'
}

/**
 * Why the printer will not start drying, from `dry_sf_reason` or the module's `forbid_reason`.
 * Undefined when the value is not a list, so a malformed field reads as "not reported" rather than
 * as "nothing is in the way". A code newer than the table reads as `busy`.
 */
function parseDryingBlockedReasons(value: unknown): PrinterAmsDryingBlockedReason[] | undefined {
  if (!Array.isArray(value)) return undefined
  return value
    .map((code) => intOrNull(code))
    .filter((code): code is number => code !== null)
    .map((code) => DRYING_BLOCKED_REASON_BY_CODE[code] ?? 'busy')
}

/** One entry of an AMS's `zone_info`. */
interface AmsDryingZone {
  zoneId: number
  slots: number[]
  temperature: number | null
  humidityPercent: number | null
  /** The raw entry, for the cycle fields it shares with an AMS entry. */
  source: Record<string, unknown>
}

/**
 * The zones of an AMS (`zone_info`), lowest id first, as `DevFilaSystemParser` reads them: slot ids
 * arrive as numbers or strings, temperature and humidity as strings. An entry without a usable
 * `zone_id` is dropped.
 */
function parseAmsDryingZones(value: unknown): AmsDryingZone[] {
  if (!Array.isArray(value)) return []
  const zones: AmsDryingZone[] = []
  for (const entry of value.filter(isObject)) {
    const zoneId = intOrNull(entry.zone_id)
    if (zoneId === null || zoneId < 0) continue
    const slots = Array.isArray(entry.zone_slots)
      ? entry.zone_slots.map((slot) => intOrNull(slot)).filter((slot): slot is number => slot !== null && slot >= 0)
      : []
    zones.push({
      zoneId,
      slots: [...new Set(slots)].sort((left, right) => left - right),
      temperature: parseAmsTemperature(entry.temp, null),
      humidityPercent: parseAmsHumidityPercent(entry.humidity_raw, null),
      source: entry
    })
  }
  return zones.sort((left, right) => left.zoneId - right.zoneId)
}

/** Whether a zone entry says which slots the zone has, rather than only restating its readings. */
function statesSlots(zone: AmsDryingZone): boolean {
  return Array.isArray(zone.source.zone_slots)
}

/** The mean of the readings that exist, rounded like BambuStudio's integer average; null for none. */
function averageReading(values: Array<number | null>): number | null {
  const known = values.filter((value): value is number => value !== null)
  if (known.length === 0) return null
  return Math.trunc(known.reduce((sum, value) => sum + value, 0) / known.length)
}

/**
 * Fold a unit's zones into the unit, the way BambuStudio's drying dialog reads them.
 *
 * A zone dries when it has exactly two slots (`DevAmsZone::SupportDrying`), and the dialog works
 * the first such zone: its status, time left and settings ARE the unit's cycle (`get_dry_view`).
 * The other zones are the unit's ambient reading, used only when the unit reports none of its own
 * (`get_ambient_view`), so the unit card never shows the heated chamber as the unit's climate.
 *
 * An AMS-3H dries only if it has such a zone. An AMS-3P never does here: BambuStudio knows no
 * temperature band for it (`s_ams_dryer_specs`), so only the drying module dries one.
 *
 * Differs from BambuStudio in one way: it forgets a unit's zones whenever an AMS entry omits
 * `zone_info`, because it parses a report already merged into the full state. This parses partial
 * reports, so it keeps them like every other field. Unverified on a real printer either way.
 *
 * A zone entry can be partial too. Only a report that states slots can say which zone dries, so one
 * that states none updates the readings of the zones already known and takes nothing away.
 */
function applyAmsDryingZones(
  unit: ParsedAmsUnit,
  reportedZones: AmsDryingZone[],
  context: { previousUnit: ParsedAmsUnit | undefined; reportedOwnTemperature: boolean; reportedOwnHumidity: boolean }
): void {
  const { previousUnit } = context
  const knownZoneId = previousUnit?.dryingZoneId ?? null
  const wasZoned = knownZoneId !== null
  const zones = reportedZones.map((zone) => zone.zoneId === knownZoneId && !statesSlots(zone)
    ? { ...zone, slots: previousUnit?.dryingSlots ?? [] }
    : zone)
  const dryZone = zones.find((zone) => zone.slots.length === 2)
  const isLayoutStated = zones.some(statesSlots)

  if (!dryZone && previousUnit && wasZoned && !isLayoutStated) {
    Object.assign(unit, dryingCycleOf(previousUnit))
  } else if (!dryZone) {
    delete unit.dryingZoneId
    // A drying module owns these two on the unit it dries; zones going quiet must not clear them.
    if (!unit.dryingModule) {
      delete unit.dryingSlots
      delete unit.dryingChamber
      if (isRackAmsUnitType(unit.type)) unit.supportDrying = false
    }
  } else if (!unit.dryingModule && unit.type !== 'ams-3p') {
    unit.dryingZoneId = dryZone.zoneId
    unit.dryingSlots = dryZone.slots
    const previousChamber = statesSlots(dryZone) ? undefined : previousUnit?.dryingChamber
    unit.dryingChamber = {
      temperature: dryZone.temperature ?? previousChamber?.temperature ?? null,
      humidityPercent: dryZone.humidityPercent ?? previousChamber?.humidityPercent ?? null
    }
    unit.supportDrying = true
    // Only a unit that was already zoned has a previous cycle that belongs to this zone.
    Object.assign(unit, parseDryingCycle(dryZone.source, wasZoned ? previousUnit : undefined))
    // The zone's reasons are the unit's, and a whole zone that lists none has none: Studio rebuilds
    // its zones from every report.
    if (statesSlots(dryZone) || 'dry_sf_reason' in dryZone.source) {
      const reasons = parseDryingBlockedReasons(dryZone.source.dry_sf_reason)
      if (reasons) unit.dryingBlockedReasons = reasons
      else delete unit.dryingBlockedReasons
    }
  }

  // A unit whose every zone dries has no cooler zone to read, so the first zone stands in, as in
  // `DevAms::FindEnvZone`. A partial report cannot tell: the cooler zone may just not be in it.
  const unheatedZones = zones.filter((zone) => zone.zoneId !== (dryZone?.zoneId ?? unit.dryingZoneId))
  const ambientZones = unheatedZones.length > 0 || !isLayoutStated ? unheatedZones : zones.slice(0, 1)
  if (!context.reportedOwnTemperature) {
    unit.temperature = averageReading(ambientZones.map((zone) => zone.temperature)) ?? unit.temperature
  }
  if (!context.reportedOwnHumidity) {
    unit.humidityPercent = averageReading(ambientZones.map((zone) => zone.humidityPercent)) ?? unit.humidityPercent
  }
}

/** Zero-based AMS-3P slots the P3C's drying module heats (`s_module_profiles` in `DevDryer.cpp`). */
const P3C_DRYING_MODULE_SLOTS = [1, 3]

/** A number the drying module sends either as a number or as a string. */
function moduleNumber(module: Record<string, unknown>, key: string): number | null | undefined {
  if (!(key in module)) return undefined
  return numberOrNull(module[key])
}

/**
 * The P3C drying module's report (`print.device.ht`), or null when this report has none. Only a P3C
 * is read at all: BambuStudio knows the module for that model alone (`s_module_profiles`).
 *
 * BambuStudio drops the module as soon as `device` arrives without `ht`
 * (`DevDryerMgr::ParseV1_0`), but it parses a report it has already merged into the full state. We
 * parse the printer's partial reports as they come, where a missing `ht` only means "no news", so
 * the module stays until the printer's status is rebuilt. An unplugged module can therefore linger;
 * unverified on a real printer either way.
 */
function parseDryingModuleReport(print: Record<string, unknown>, model: Printer['model']): Record<string, unknown> | null {
  if (model !== 'P3C') return null
  const device = isObject(print.device) ? print.device : null
  return device && isObject(device.ht) ? device.ht : null
}

/**
 * Attach the drying module's state to the AMS-3P it dries. Returns null when no AMS-3P is known
 * yet, so the AMS list is left alone.
 *
 * The module is not an AMS, but its cycle is written into the unit's ordinary drying fields so the
 * one drying dialog serves it. Fields a report leaves out keep their value, as Studio keeps them.
 * `state` packs the power adapter (bits 0-1, 1 = connected) and the drying status (bits 2-5),
 * numbered like an AMS's.
 */
function applyDryingModule(units: PrinterStatus['ams'], module: Record<string, unknown>): PrinterStatus['ams'] | null {
  const hostIndex = units.findIndex((unit) => unit.type === 'ams-3p')
  const host = units[hostIndex]
  if (!host) return null

  const next: ParsedAmsUnit = { ...host, slots: host.slots.map((slot) => ({ ...slot })) }
  attachDryingModule(next, module, host)
  return units.map((unit, index) => (index === hostIndex ? next : unit))
}

/**
 * An AMS report rebuilds the unit from the AMS's own fields. On a unit the drying module dries, the
 * cycle and the refusals are the module's (`device.ht`), so they are put back as they were.
 */
function keepDryingModuleCycle(unit: ParsedAmsUnit, previous: ParsedAmsUnit): void {
  Object.assign(unit, dryingCycleOf(previous))
  if (previous.dryingBlockedReasons) unit.dryingBlockedReasons = [...previous.dryingBlockedReasons]
  else delete unit.dryingBlockedReasons
}

function attachDryingModule(unit: ParsedAmsUnit, module: Record<string, unknown>, previous: ParsedAmsUnit): void {
  const wasAttached = previous.dryingModule != null
  const state = moduleNumber(module, 'state')
  const targetTemperature = moduleNumber(module, 'temp_tar')
  const temperature = moduleNumber(module, 'temp_cur')
  const humidity = moduleNumber(module, 'humidity_raw')
  const remaining = moduleNumber(module, 'remain_time')
  const total = moduleNumber(module, 'total_time')

  unit.supportDrying = true
  unit.dryingSlots = [...P3C_DRYING_MODULE_SLOTS]
  unit.dryingModule = {
    powerConnected: typeof state === 'number' ? (Math.trunc(state) & 0x3) === 1 : previous.dryingModule?.powerConnected ?? null,
    targetTemperature: targetTemperature !== undefined ? targetTemperature : previous.dryingModule?.targetTemperature ?? null
  }
  unit.dryingChamber = {
    temperature: temperature !== undefined ? parseAmsTemperature(temperature, null) : previous.dryingChamber?.temperature ?? null,
    humidityPercent: humidity !== undefined ? parseAmsHumidityPercent(humidity, null) : previous.dryingChamber?.humidityPercent ?? null
  }

  // The unit's own cycle fields belonged to the AMS until the module took them over.
  const previousCycle = wasAttached ? dryingCycleOf(previous) : undefined
  const dryTime = remaining !== undefined ? roundedNonNegativeInt(remaining) : previousCycle?.dryTimeRemainingMinutes ?? null
  Object.assign(unit, typeof state === 'number'
    ? reportedDryingState((Math.trunc(state) >> 2) & 0xf)
    : { dryingActive: previousCycle?.dryingActive ?? false, dryingPhase: previousCycle?.dryingPhase ?? 'idle', dryingFault: previousCycle?.dryingFault ?? null })
  unit.dryTimeRemainingMinutes = dryTime
  unit.dryFilament = 'filament' in module ? stringOrNull(module.filament) : previousCycle?.dryFilament ?? null
  // Studio reads the cycle's settings back from the live target and the total time, to the hour.
  unit.dryTemperature = unit.dryingModule.targetTemperature != null && unit.dryingModule.targetTemperature >= 1
    ? Math.trunc(unit.dryingModule.targetTemperature)
    : null
  unit.dryDurationHours = total !== undefined
    ? (total != null && total > 0 ? Math.floor((total + 30) / 60) : null)
    : previousCycle?.dryDurationHours ?? null

  const reasons = 'forbid_reason' in module ? parseDryingBlockedReasons(module.forbid_reason) : undefined
  if (reasons) unit.dryingBlockedReasons = reasons
}

/** The spool-identity fields an AMS slot and an external spool have in common. */
type ClearableFilamentSlot = Pick<
  PrinterStatus['ams'][number]['slots'][number],
  'trayName' | 'filamentType' | 'color' | 'colors' | 'remainPercent' | 'trayInfoIdx' | 'caliIdx' | 'k' | 'trayUuid'
>

/**
 * Blank every spool-identity field on a slot the printer reports as empty.
 *
 * The one definition of what "empty" clears, shared by all three callers, the
 * per-tray merge, the exist-bits sweep, and the external/virtual tray, so they
 * cannot drift.
 *
 * Why every field and not just the visible ones: a removed slot's tray object arrives
 * stripped to `{id, state}` (observed, see `bambu-report-parser.capture.test.ts`), and
 * every identity field falls back to the PREVIOUS slot when absent. So without a full
 * clear the merge quietly reconstructs the spool that just left. A partial clear is
 * worse still: the external path used to blank only the colour, leaving an "empty"
 * slot advertising the removed spool's RFID tag and K profile. BambuStudio renders
 * `!is_exists` as empty regardless of any lingering RFID data; this mirrors that.
 *
 * Deliberately leaves `active` and `isReading` alone: both are owned by other
 * signals (`parseActiveTraySelections`, `tray_reading_bits`) that this must not
 * overwrite from occupancy.
 */
function clearSlotFilamentIdentity(slot: ClearableFilamentSlot): void {
  slot.trayName = null
  slot.filamentType = null
  slot.color = null
  slot.colors = []
  slot.remainPercent = null
  slot.trayInfoIdx = null
  slot.caliIdx = null
  slot.k = null
  slot.trayUuid = null
  // The weight belonged to the spool that left.
  delete (slot as { totalWeightGrams?: number | null }).totalWeightGrams
}

/** The three fields that say whether and how a unit is drying. */
type DryingState = Pick<DryingCycleState, 'dryingActive' | 'dryingPhase' | 'dryingFault'>

/** The drying state a reported status code stands for (`ams-dry-status.ts`). */
function reportedDryingState(dryStatus: number): DryingState {
  const { active, phase, fault } = dryStatusMeaning(dryStatus)
  return { dryingActive: active, dryingPhase: phase, dryingFault: fault }
}

/**
 * The drying state of a report without a status code: what was known before. An AMS that never sent
 * one is taken to be drying while it has time left.
 */
function carriedDryingState(dryTimeRemainingMinutes: number | null, previous: DryingCycleState | undefined): DryingState {
  const hasTimeLeft = (dryTimeRemainingMinutes ?? 0) > 0
  const dryingActive = previous?.dryingActive ?? hasTimeLeft
  const dryingFault = previous?.dryingFault ?? null
  if (dryingActive) return { dryingActive, dryingPhase: previous?.dryingPhase ?? 'unknown', dryingFault }
  return { dryingActive, dryingPhase: hasTimeLeft ? previous?.dryingPhase ?? 'drying' : 'idle', dryingFault }
}

/**
 * Bambu Studio derives AMS binding from each AMS unit's `info` field and
 * only uses separate transport state for active/target slots. Prefer the
 * unit-local binding bits so new H2D payloads keep working even if
 * `print.mapping` changes shape again.
 */
function parseAmsUnitNozzleMap(print: Record<string, unknown>, directRack: boolean): AmsUnitNozzleMap | null {
  const mapping = new Map<number, number>()
  const ams = isObject(print.ams) ? print.ams : null
  const units = ams && Array.isArray(ams.ams) ? ams.ams.filter(isObject) : []

  for (const unit of units) {
    const unitId = numberOrNull(unit.id)
    const nozzleId = parseAmsUnitNozzleIdFromInfo(unit)
    if (unitId === null || nozzleId === null) continue
    mapping.set(unitId, nozzleId)
  }

  if (mapping.size > 0) return mapping
  // One extruder, so there is no route to read; and on these printers `print.mapping` lists the
  // slot of each filament in the running job, which this would misread as a unit on nozzle 1.
  if (directRack) return null
  if (!Array.isArray(print.mapping)) return null

  for (const [extruderId, rawValue] of print.mapping.entries()) {
    if (extruderId > 1) break
    const route = numberOrNull(rawValue)
    if (route === null) continue
    const unitId = parseMappedAmsUnitId(route)
    if (unitId === null) continue
    mapping.set(unitId, extruderId)
  }

  return mapping.size > 0 ? mapping : null
}

function parseAmsUnitNozzleIdFromInfo(unit: Record<string, unknown>): number | null {
  const infoBits = stringOrNull(unit.info)
  const nozzleId = hexBitsValue(infoBits, 8, 4)
  return nozzleId === 0 || nozzleId === 1 ? nozzleId : null
}

/**
 * Whether an extruder nibble of `0xE` means "the machine's single extruder" rather than "through a
 * Filament Track Switch". BambuStudio 2.9 reads it that way for the AMS built into a nozzle rack
 * (types 6 and 7) and for any AMS on a printer with a direct-feed rack, unless a switch is fitted
 * (`DevFilaSystemParser::ParseAmsInfo`).
 */
function isBoundToTheOnlyExtruder(infoBits: string | null, machine: AmsMachineContext): boolean {
  const amsType = hexBitsValue(infoBits, 0, 4)
  return machine.directRack || amsType === 6 || amsType === 7
}

/**
 * Filament Track Switch input a unit is routed through: `info` bits 24-27,
 * meaningful only when the extruder nibble (bits 8-11) reads `0xE` ("via
 * switch"). BambuStudio maps 0 -> input B, 1 -> input A. Such a unit is
 * reachable by both extruders, so its `nozzleId` stays null.
 *
 * On a direct-feed rack the same nibble says nothing about a switch (see
 * {@link isBoundToTheOnlyExtruder}), and the unit gets no input. Its `nozzleId` is left alone too:
 * there a file names a hotend, not an extruder, and a binding would wrongly constrain the matcher.
 */
function parseAmsUnitSwitchInputFromInfo(unit: Record<string, unknown>, machine: AmsMachineContext): 'A' | 'B' | null {
  const infoBits = stringOrNull(unit.info)
  if (hexBitsValue(infoBits, 8, 4) !== 0xe) return null
  if (!machine.trackSwitchInstalled && isBoundToTheOnlyExtruder(infoBits, machine)) return null
  const switchInput = hexBitsValue(infoBits, 24, 4)
  if (switchInput === 0) return 'B'
  if (switchInput === 1) return 'A'
  return null
}

/**
 * Bit position of a slot within `tray_exist_bits` / `tray_reading_bits`, or null when
 * this unit type's band is not known.
 *
 * A direct port of `DevAms::GetTrayId` (`DevFilaSystem.cpp`), which is the SAME index
 * BambuStudio feeds to `get_flag_bits(tray_exist_bits, ...)`. Each unit family has its
 * own band, and getting it wrong reads a neighbouring unit's bit:
 *   AMS / AMS Lite / N3F -> unitId * 4 + slotId
 *   N3S (AMS HT)         -> 16 + (unitId - 128) + slotId
 *   AMS Lite Mixed (N9)  -> 24 + slotId
 *   AMS-3H, AMS-3P       -> 28 + slotId, 37 + slotId
 *
 * NOT the same mapping as `amsTrayIndex` in `@printstream/shared`, despite the family
 * resemblance: that one produces `ams_mapping` VALUES for a print command (where an HT
 * unit's index is its unit id). These are bitmap positions. Two different Bambu
 * numbering schemes that agree for classic AMS and diverge for HT: do not merge them.
 *
 * Returns null rather than guessing for a type whose band is unmapped, mirroring
 * `GetTrayId`'s `assert(0); return -1`. That matters because callers CLEAR a slot on
 * false: a guessed band on a future unit family would empty loaded slots.
 */
function amsTrayExistBitIndex(unitId: number, slotId: number, unitType: AmsUnitType): number | null {
  switch (unitType) {
    case 'ams':
    case 'ams-lite':
    case 'ams-2-pro':
      return unitId * 4 + slotId
    case 'ams-ht':
      // The 128-152 band is what makes this formula addressable; a unit typed HT but
      // numbered outside it is contradictory data, not a slot to empty.
      return unitId >= AMS_HT_TRAY_INDEX_MIN ? 16 + (unitId - AMS_HT_TRAY_INDEX_MIN) + slotId : null
    case 'ams-lite-mixed':
    case 'ams-3h':
    case 'ams-3p':
      // These bitmap positions happen to equal the print-mapping index.
      return amsTrayIndex(unitType, unitId, slotId)
    default:
      // 'unknown' (no `info` seen yet, or a DevAmsType we do not map) and 'ext-spool'
      // (external spools are not in this bitmap at all).
      return null
  }
}

/**
 * A tray also carries an undocumented `state` int we deliberately do NOT parse.
 *
 * Decoded from a bridge capture, since BambuStudio ignores the field (it reads `state`
 * on the extruder/chamber/nozzle objects as packed bit fields, never on a tray):
 * **bit 0 is occupancy** and **bit 1 is "identity known"**: bit 1 tracks `tray_type`
 * being populated and goes meaningless once bit 0 clears. Bits 2-4 appear only in
 * transients while a spool is being inserted and are not decoded.
 *
 * **Read the sample sizes before trusting that.** 994 of the 996 observations are bit
 * 0 SET across 32 slots on 7 printers, which is solid. The evidence that it CLEARS is
 * two samples, two seconds apart, from one slot on one printer, and clearing is the
 * direction that would do something. If bit 0 turns out to mean "ready to feed" rather
 * than "spool present" on some model, using it would blank a loaded slot's identity,
 * and the merge would keep it blank until a later report refilled it.
 *
 * So: not wired in, and the asymmetry is the reason rather than the correlation being
 * weak. It also would not pay for itself: the gap it could plausibly fill is a frame
 * with an AMS block and no bitmap, and of the 112 trays across the 19 such captured
 * frames only 68 carried `state`, every one of them reading occupied. Revisit if a
 * capture ever shows a removal announced in a frame that omits the bitmap; a
 * confirm-only use (may assert occupancy, may never clear) is the safe shape if so.
 */

/**
 * Whether the printer says this slot physically holds a spool, or null when the
 * report does not say. Never infer emptiness from a null.
 *
 * Takes the resolved unit TYPE rather than the raw DevAmsType code: the band depends on
 * it, and a delta that omits `info` carries no code while the type survives from the
 * previous report.
 *
 * A too-short bitmap reads as 0, which is correct: BambuStudio parses this field with
 * `stol(..., 16)` into a single integer and shifts, so a shorter string is just a
 * smaller number and the high bits genuinely are clear.
 */
function parseAmsTrayExists(
  trayExistBits: string | null,
  unitId: number,
  slotId: number,
  unitType: AmsUnitType
): boolean | null {
  if (trayExistBits === null) return null
  // A bitmap we cannot read is UNKNOWN, not "every tray empty". `isHexBitSet` cannot
  // tell those apart (it answers false for both), and both callers clear a slot's
  // whole spool identity on false, so one unreadable value would empty every loaded
  // slot in every unit and keep it empty until a full pushall re-described each tray.
  if (!isHexBits(trayExistBits)) return null
  const bitIndex = amsTrayExistBitIndex(unitId, slotId, unitType)
  if (bitIndex === null || bitIndex < 0) return null
  return isHexBitSet(trayExistBits, bitIndex)
}

function parseActiveTraySelections(print: Record<string, unknown>): ActiveTraySelections | null {
  const selections = new Map<number, { amsId: number; slot: number } | null>()
  const device = isObject(print.device) ? print.device : null
  const extruder = device && isObject(device.extruder) ? device.extruder : null
  const extruderInfo = extruder && Array.isArray(extruder.info)
    ? extruder.info.filter(isObject)
    : null

  if (extruderInfo && extruderInfo.length > 0) {
    for (const entry of extruderInfo) {
      const extruderId = numberOrNull(entry.id)
      if (extruderId === null || extruderId < 0) continue
      const rawRoute = numberOrNull(entry.snow)
      if (rawRoute === null) continue
      selections.set(extruderId, decodeActiveTraySelection(rawRoute, true))
    }
    return selections.size > 0 ? selections : null
  }

  const ams = isObject(print.ams) ? print.ams : null
  const trayNow = numberOrNull(ams?.tray_now)
  if (trayNow === null) return null
  selections.set(0, decodeActiveTraySelection(trayNow, false))
  return selections
}

/** The slot a global tray index names when it belongs to a rack-built AMS (AMS-3H, AMS-3P). */
function rackAmsSlot(trayIndex: number): { amsId: number; slot: number } | null {
  const ref = trayIndexToAmsSlot(trayIndex)
  return ref && ref.slotId !== null && isRackAmsUnitId(ref.amsId) ? { amsId: ref.amsId, slot: ref.slotId } : null
}

function decodeActiveTraySelection(rawRoute: number, packedByExtruder: boolean): { amsId: number; slot: number } | null {
  if (!Number.isInteger(rawRoute)) return null

  if (packedByExtruder) {
    const normalized = rawRoute & 0xffff
    if (normalized === 0xffff) return null
    const amsId = normalized >> 8
    const rawSlot = normalized & 0xff
    if (isExternalTrayIndex(amsId)) {
      // Dual-nozzle reports retain the route's full 8-bit slot. A real external
      // spool is slot 0; 0xff is the unselected sentinel. Masking to two bits
      // changed that sentinel into slot 3 and falsely highlighted Ext-L/Ext-R.
      return rawSlot === 0 ? { amsId, slot: 0 } : null
    }
    const slotCount = isRackAmsUnitId(amsId) ? 9 : 4
    return rawSlot < slotCount ? { amsId, slot: rawSlot } : null
  }

  if (rawRoute === 255) return null
  if (rawRoute === 254) return { amsId: VIRTUAL_TRAY_MAIN_ID, slot: 0 }
  if (rawRoute >= 80) return { amsId: rawRoute, slot: 0 }
  const rackSlot = rackAmsSlot(rawRoute)
  if (rackSlot) return rackSlot
  return { amsId: rawRoute >> 2, slot: rawRoute & 0x3 }
}

function applyActiveTraySelections(
  units: PrinterStatus['ams'],
  externalSpools: PrinterStatus['externalSpools'],
  selections: ActiveTraySelections
): { ams: PrinterStatus['ams']; externalSpools: PrinterStatus['externalSpools'] } {
  const activeKeys = new Set<string>()
  for (const selection of selections.values()) {
    if (!selection) continue
    activeKeys.add(`${selection.amsId}:${selection.slot}`)
  }

  return {
    ams: units.map((unit) => ({
      ...unit,
      slots: unit.slots.map((slot) => ({
        ...slot,
        active: activeKeys.has(`${unit.unitId}:${slot.slot}`)
      }))
    })),
    externalSpools: externalSpools.map((spool) => ({
      ...spool,
      active: activeKeys.has(`${spool.amsId}:0`)
    }))
  }
}

function parseAmsSettings(
  print: Record<string, unknown>,
  existing: PrinterStatus['amsSettings'] | undefined
): PrinterStatus['amsSettings'] {
  const previous = existing ?? {
    detectOnInsert: null,
    detectOnPowerup: null,
    remainEnabled: null,
    autoRefill: null,
    supportFilamentBackup: null
  }

  const ams = isObject(print.ams) ? print.ams : null
  const cfg = stringOrNull(print.cfg)
  const homeFlag = numberOrNull(print.home_flag)

  return {
    detectOnInsert: booleanishOrNull(ams?.insert_flag)
      ?? (cfg ? isHexBitSet(cfg, 0) : null)
      ?? previous.detectOnInsert,
    detectOnPowerup: booleanishOrNull(ams?.power_on_flag)
      ?? (cfg ? isHexBitSet(cfg, 1) : null)
      ?? previous.detectOnPowerup,
    remainEnabled: booleanishOrNull(ams?.calibrate_remain_flag)
      ?? (cfg ? isHexBitSet(cfg, 17) : null)
      ?? (homeFlag != null ? ((Math.trunc(homeFlag) >> 7) & 0x1) !== 0 : null)
      ?? previous.remainEnabled,
    autoRefill: (cfg ? isHexBitSet(cfg, 18) : null)
      ?? (homeFlag != null ? ((Math.trunc(homeFlag) >> 10) & 0x1) !== 0 : null)
      ?? previous.autoRefill,
    supportFilamentBackup: booleanishOrNull(print.support_filament_backup) ?? previous.supportFilamentBackup,
    ...parseAmsBackups(print, previous)
  }
}

/**
 * Backup chains and whether the user may edit them, for printers that report chains at all (`fun2`
 * bit 25; bit 26 allows editing). Keys the printer never sent stay absent.
 */
function parseAmsBackups(
  print: Record<string, unknown>,
  previous: PrinterStatus['amsSettings']
): Pick<PrinterStatus['amsSettings'], 'canChooseBackups' | 'backupGroups'> {
  const fun2 = stringOrNull(print.fun2)
  const canChooseBackups = fun2 ? isHexBitSet(fun2, 25) && isHexBitSet(fun2, 26) : previous.canChooseBackups
  const backupGroups = 'RefillInfo' in print ? parseBackupGroups(print.RefillInfo) : previous.backupGroups
  return {
    ...(canChooseBackups !== undefined ? { canChooseBackups } : {}),
    ...(backupGroups !== undefined ? { backupGroups } : {})
  }
}

/** Read `RefillInfo`, whose spools are numbered with the AMS unit in the high byte and the slot in the low one. */
function parseBackupGroups(value: unknown): NonNullable<PrinterStatus['amsSettings']['backupGroups']> {
  const entries = Array.isArray(value) ? value.filter(isObject) : []
  return entries.map((entry) => {
    const id = stringOrNull(entry.tag)
    return { ...(id ? { id } : {}), slots: parseBackupSlots(entry.spool) }
  })
}

/** The spools of one `RefillInfo` group. `ext` 1 marks one added by hand, 0 one the printer chained itself. */
function parseBackupSlots(value: unknown): NonNullable<PrinterStatus['amsSettings']['backupGroups']>[number]['slots'] {
  return (Array.isArray(value) ? value.filter(isObject) : []).flatMap((spool) => {
    const position = numberOrNull(spool.pos)
    if (position === null || !Number.isInteger(position) || position < 0 || position > 0xffff) return []
    const slotId = position & 0xff
    if (slotId > 15) return []
    const manual = spool.ext === 1 ? true : spool.ext === 0 ? false : undefined
    return [{ amsId: position >> 8, slotId, ...(manual === undefined ? {} : { manual }) }]
  })
}

function parseMappedAmsUnitId(route: number): number | null {
  if (!Number.isInteger(route)) return null
  const lowByte = route & 0xff
  const highByte = route >> 8
  if (highByte !== 0x01 || lowByte <= 0) return null
  return lowByte - 1
}

function applyAmsUnitNozzleMap(
  units: PrinterStatus['ams'],
  amsNozzleMap: AmsUnitNozzleMap
): PrinterStatus['ams'] {
  return units.map((unit) => ({
    ...unit,
    nozzleId: amsNozzleMap.get(unit.unitId) ?? unit.nozzleId ?? null,
    slots: unit.slots.map((slot) => ({ ...slot }))
  }))
}

function makeDefaultCommandTransport(): PrinterStatus['commandTransport'] {
  return {
    mqttBedTemperature: null,
    mqttAxisControl: null,
    mqttHoming: null,
    newFanControl: null
  }
}

function parseCommandTransport(
  print: Record<string, unknown>,
  existing: PrinterStatus['commandTransport'] | undefined
): PrinterStatus['commandTransport'] {
  const next = { ...(existing ?? makeDefaultCommandTransport()) }
  if (
    Object.prototype.hasOwnProperty.call(print, 'cfg')
    && Object.prototype.hasOwnProperty.call(print, 'fun')
    && Object.prototype.hasOwnProperty.call(print, 'aux')
    && Object.prototype.hasOwnProperty.call(print, 'stat')
  ) {
    next.newFanControl = true
  }

  const fun = stringOrNull(print.fun)
  if (!fun) return next

  next.mqttHoming = isHexBitSet(fun, 32)
  next.mqttAxisControl = isHexBitSet(fun, 38)
  next.mqttBedTemperature = isHexBitSet(fun, 39)
  return next
}

function parseChamberLightOffRequiresConfirm(stat: unknown): boolean | null {
  const statBits = stringOrNull(stat)
  if (!statBits) return null
  return isHexBitSet(statBits, 36)
}

function makeDefaultPrintOptions(): PrinterStatus['printOptions'] {
  return createUnsupportedPrinterPrintOptions()
}

/**
 * Combines model fallbacks with the two send-dialog capabilities that only
 * exist in live report bits. Partial reports retain the previous bit state.
 */
function parsePrintStartOptions(
  print: Record<string, unknown>,
  model: Printer['model'],
  printOptions: PrinterStatus['printOptions'],
  current: PrinterStatus['printStartOptions'] | null | undefined
): PrinterStatus['printStartOptions'] {
  const base = getPrinterPrintStartOptions(model, {
    printOptions,
    printStartOptions: current ?? undefined
  })
  const next = {
    ...base,
    internalTimelapseStorage: { ...base.internalTimelapseStorage },
    externalFilamentChangeAssist: { ...base.externalFilamentChangeAssist }
  }
  const fun = stringOrNull(print.fun)
  if (fun) {
    next.internalTimelapseStorage.supported = isHexBitSet(fun, 28)
    next.externalFilamentChangeAssist.supported = isHexBitSet(fun, 48)
  }
  const flag3 = numberOrNull(print.flag3)
  if (flag3 !== null && ((Math.trunc(flag3) >> 16) & 0x1) !== 0) {
    next.externalFilamentChangeAssist.supported = true
  }
  return next
}

function clonePrintOptions(options: PrinterStatus['printOptions']): PrinterStatus['printOptions'] {
  const fallback = makeDefaultPrintOptions()
  return {
    aiMonitoring: { ...options.aiMonitoring },
    spaghettiDetection: { ...options.spaghettiDetection },
    purgeChutePileupDetection: { ...options.purgeChutePileupDetection },
    nozzleClumpingDetection: { ...options.nozzleClumpingDetection },
    airPrintingDetection: { ...options.airPrintingDetection },
    firstLayerInspection: { ...options.firstLayerInspection },
    autoRecovery: { ...options.autoRecovery },
    promptSound: { ...options.promptSound },
    filamentTangleDetection: { ...options.filamentTangleDetection },
    foreignObjectDetection: { ...fallback.foreignObjectDetection, ...options.foreignObjectDetection },
    printedPartDisplacementDetection: {
      ...fallback.printedPartDisplacementDetection,
      ...options.printedPartDisplacementDetection
    },
    buildPlateTypeDetection: { ...fallback.buildPlateTypeDetection, ...options.buildPlateTypeDetection },
    buildPlateAlignmentDetection: {
      ...fallback.buildPlateAlignmentDetection,
      ...options.buildPlateAlignmentDetection
    },
    idleHeatingProtection: { ...fallback.idleHeatingProtection, ...options.idleHeatingProtection },
    printStatusSnapshot: { ...fallback.printStatusSnapshot, ...options.printStatusSnapshot },
    storeSentFilesOnExternalStorage: {
      ...fallback.storeSentFilesOnExternalStorage,
      ...options.storeSentFilesOnExternalStorage
    },
    cameraAutoRecord: { ...fallback.cameraAutoRecord, ...options.cameraAutoRecord },
    sensorAirPrintingDetection: { ...fallback.sensorAirPrintingDetection, ...options.sensorAirPrintingDetection },
    purifyAirAtPrintEnd: { ...fallback.purifyAirAtPrintEnd, ...options.purifyAirAtPrintEnd },
    openDoorDetection: { ...fallback.openDoorDetection, ...options.openDoorDetection },
    smartNozzleBlobDetection: {
      ...fallback.smartNozzleBlobDetection,
      ...options.smartNozzleBlobDetection
    },
    cameraResolution: {
      ...fallback.cameraResolution,
      ...options.cameraResolution,
      available: [...(options.cameraResolution?.available ?? fallback.cameraResolution.available)]
    }
  }
}

function parsePrintOptions(
  print: Record<string, unknown>,
  existing: PrinterStatus['printOptions'] | undefined,
  model: Printer['model'],
  firmwareVersion: string | null | undefined
): PrinterStatus['printOptions'] {
  const next = clonePrintOptions(existing ?? makeDefaultPrintOptions())
  const homeFlag = numberOrNull(print.home_flag)
  const cfg = stringOrNull(print.cfg)
  const fun = stringOrNull(print.fun)
  const fun2 = stringOrNull(print.fun2)
  const xcam = isObject(print.xcam) ? print.xcam : null
  const xcamCfg = xcam ? numberOrNull(xcam.cfg) : null
  const ipcam = isObject(print.ipcam) ? print.ipcam : null
  const modelConfig = getBambuStudioPrintOptionConfig(model, firmwareVersion)

  // BambuStudio overlays the matching firmware-versioned model resource onto
  // every report before parsing it. Apply those facts first, then let explicit
  // live report fields override them in the same order Studio does.
  next.firstLayerInspection.supported = modelConfig.firstLayerInspection
  next.autoRecovery.supported = modelConfig.autoRecovery
  next.promptSound.supported = modelConfig.promptSound
  next.storeSentFilesOnExternalStorage.supported = modelConfig.storeSentFilesOnExternalStorage
  next.buildPlateTypeDetection.supported = modelConfig.buildPlateDetection

  if (homeFlag !== null) {
    next.autoRecovery.enabled = ((Math.trunc(homeFlag) >> 4) & 0x1) !== 0
    next.promptSound.supported = ((Math.trunc(homeFlag) >> 18) & 0x1) !== 0
    next.promptSound.enabled = ((Math.trunc(homeFlag) >> 17) & 0x1) !== 0
    next.filamentTangleDetection.supported = ((Math.trunc(homeFlag) >> 19) & 0x1) !== 0
    next.filamentTangleDetection.enabled = ((Math.trunc(homeFlag) >> 20) & 0x1) !== 0
  }

  if (cfg) {
    next.firstLayerInspection.enabled = isHexBitSet(cfg, 12)
    next.aiMonitoring.enabled = isHexBitSet(cfg, 15)
    next.aiMonitoring.sensitivity = parseAiMonitoringSensitivity(hexBitsValue(cfg, 13, 2))
    next.autoRecovery.enabled = isHexBitSet(cfg, 16)
    next.promptSound.enabled = isHexBitSet(cfg, 22)
    next.filamentTangleDetection.enabled = isHexBitSet(cfg, 23)

    next.idleHeatingProtection.enabled = hexBitsValue(cfg, 32, 2) !== 0
    next.purifyAirAtPrintEnd.current = parsePurifyAirMode(hexBitsValue(cfg, 36, 2))
    const snapshotState = hexBitsValue(cfg, 38, 2)
    next.printStatusSnapshot.supported = snapshotState === 1 || snapshotState === 2
    next.printStatusSnapshot.enabled = snapshotState === 2
    next.smartNozzleBlobDetection.current = parseSmartNozzleBlobMode(hexBitsValue(cfg, 43, 2))
    next.storeSentFilesOnExternalStorage.enabled = isHexBitSet(cfg, 19)
    next.openDoorDetection.current = parseDoorDetectionMode(hexBitsValue(cfg, 20, 2))
    next.cameraAutoRecord.enabled = isHexBitSet(cfg, 3)
    next.sensorAirPrintingDetection.enabled = isHexBitSet(cfg, 41)
    next.cameraResolution.current = isHexBitSet(cfg, 4) ? '1080p' : '720p'
  }

  if (fun) {
    // `cfg` carries current values, while `fun` carries capabilities. Assign
    // these bits authoritatively so a later full report can also clear stale
    // support. Bambu Studio follows the same split, notably for filament
    // tangle detection, which some H2D reports include in `cfg` but not `fun`.
    next.promptSound.supported = isHexBitSet(fun, 8)
    next.filamentTangleDetection.supported = isHexBitSet(fun, 9)
    next.spaghettiDetection.supported = isHexBitSet(fun, 42)
    next.purgeChutePileupDetection.supported = isHexBitSet(fun, 43)
    next.nozzleClumpingDetection.supported = isHexBitSet(fun, 44)
    next.airPrintingDetection.supported = isHexBitSet(fun, 45)
    next.openDoorDetection.supported = isHexBitSet(fun, 12)
    next.idleHeatingProtection.supported = isHexBitSet(fun, 62)
  }

  if (fun2) {
    next.buildPlateAlignmentDetection.supported = isHexBitSet(fun2, 2)
    next.purifyAirAtPrintEnd.supported = isHexBitSet(fun2, 4)
    next.foreignObjectDetection.supported = isHexBitSet(fun2, 13)
    next.printedPartDisplacementDetection.supported = isHexBitSet(fun2, 14)
    next.smartNozzleBlobDetection.supported = isHexBitSet(fun2, 15)
    // `fun2` grows with the firmware, so a bit past its end simply reads as unsupported.
    next.openDoorDetection.slowDownSupported = isHexBitSet(fun2, 27)
    next.sensorAirPrintingDetection.supported = isHexBitSet(fun2, 32)
  }

  const reportedRemoteStorageSupport = booleanishOrNull(print.support_save_remote_print_file_to_storage)
  if (reportedRemoteStorageSupport !== null) {
    next.storeSentFilesOnExternalStorage.supported = reportedRemoteStorageSupport
  }
  next.cameraAutoRecord.supported = supportsPrinterCamera(model)

  applyPrintOptionSupport(next.firstLayerInspection, print.support_first_layer_inspect)
  applyPrintOptionSupport(next.autoRecovery, print.support_auto_recovery_step_loss)
  applyPrintOptionSupport(next.filamentTangleDetection, print.support_filament_tangle_detect)

  if (xcam) {
    if (xcamCfg !== null) {
      next.aiMonitoring.supported = true
      next.spaghettiDetection.enabled = ((Math.trunc(xcamCfg) >> 7) & 0x1) !== 0
      next.spaghettiDetection.sensitivity = parseDetectionSensitivity((Math.trunc(xcamCfg) >> 8) & 0x3)
      next.purgeChutePileupDetection.enabled = ((Math.trunc(xcamCfg) >> 10) & 0x1) !== 0
      next.purgeChutePileupDetection.sensitivity = parseDetectionSensitivity((Math.trunc(xcamCfg) >> 11) & 0x3)
      next.nozzleClumpingDetection.enabled = ((Math.trunc(xcamCfg) >> 13) & 0x1) !== 0
      next.nozzleClumpingDetection.sensitivity = parseDetectionSensitivity((Math.trunc(xcamCfg) >> 14) & 0x3)
      next.airPrintingDetection.enabled = ((Math.trunc(xcamCfg) >> 16) & 0x1) !== 0
      next.airPrintingDetection.sensitivity = parseDetectionSensitivity((Math.trunc(xcamCfg) >> 17) & 0x3)
      next.buildPlateAlignmentDetection.enabled = ((Math.trunc(xcamCfg) >> 20) & 0x1) !== 0
      next.foreignObjectDetection.enabled = ((Math.trunc(xcamCfg) >> 21) & 0x1) !== 0
      next.printedPartDisplacementDetection.enabled = ((Math.trunc(xcamCfg) >> 22) & 0x1) !== 0
    }

    applyPrintOptionEnabled(next.aiMonitoring, booleanishOrNull(xcam.printing_monitor), true)
    // H2D still reports the legacy current-value field even though Studio's
    // model resource hides the control. A value is not a capability signal.
    applyPrintOptionEnabled(next.firstLayerInspection, booleanishOrNull(xcam.first_layer_inspector), false)
    applyPrintOptionEnabled(next.spaghettiDetection, booleanishOrNull(xcam.spaghetti_detector), true)
    applyPrintOptionEnabled(next.purgeChutePileupDetection, booleanishOrNull(xcam.pileup_detector), true)
    applyPrintOptionEnabled(next.nozzleClumpingDetection, booleanishOrNull(xcam.clump_detector), true)
    applyPrintOptionEnabled(next.airPrintingDetection, booleanishOrNull(xcam.airprint_detector), true)
    applyPrintOptionEnabled(next.buildPlateTypeDetection, booleanishOrNull(xcam.buildplate_marker_detector), true)
  }

  applyPrintOptionSupport(next.buildPlateTypeDetection, print.support_build_plate_marker_detect)
  if (numberOrNull(print.support_build_plate_marker_detect_type) !== null) {
    next.buildPlateTypeDetection.supported = true
  }

  if (ipcam) {
    const autoRecord = stringOrNull(ipcam.ipcam_record)
    if (autoRecord) {
      next.cameraAutoRecord.supported = true
      next.cameraAutoRecord.enabled = autoRecord === 'enable'
    }

    const currentResolution = parseCameraResolution(ipcam.resolution)
    if (currentResolution) next.cameraResolution.current = currentResolution
    if (Array.isArray(ipcam.resolution_supported)) {
      next.cameraResolution.available = ipcam.resolution_supported
        .map(parseCameraResolution)
        .filter((value): value is '720p' | '1080p' => value !== null)
      next.cameraResolution.supported = next.cameraResolution.available.length > 1
    }
  }

  applyXcamModuleUpdate(
    next,
    stringOrNull(print.module_name),
    booleanishOrNull(print.enable) ?? booleanishOrNull(print.control),
    normalizePrintOptionSensitivity(print.halt_print_sensitivity)
  )

  // Studio exposes the legacy aggregate AI control only when the model says it
  // exists and no refined detector protocol is available. `xcam.cfg` reports
  // current values for the refined controls; it does not add another setting.
  const configuredAiMonitoring = booleanishOrNull(print.support_ai_monitoring)
    ?? modelConfig.aiMonitoring
  const hasRefinedAiDetection = xcamCfg !== null
    || next.spaghettiDetection.supported
    || next.purgeChutePileupDetection.supported
    || next.nozzleClumpingDetection.supported
    || next.airPrintingDetection.supported
    || next.foreignObjectDetection.supported
    || next.printedPartDisplacementDetection.supported
  next.aiMonitoring.supported = configuredAiMonitoring && !hasRefinedAiDetection
  next.promptSound.supported = booleanishOrNull(print.support_prompt_sound)
    ?? modelConfig.promptSound

  return next
}

function parsePurifyAirMode(value: number | null): PrinterStatus['printOptions']['purifyAirAtPrintEnd']['current'] {
  if (value === 1) return 'internal'
  if (value === 2) return 'exhaust'
  return value === 0 ? 'off' : null
}

function parseDoorDetectionMode(value: number | null): PrinterStatus['printOptions']['openDoorDetection']['current'] {
  if (value === 1) return 'notify'
  if (value === 2) return 'pause'
  // Slow down, which BambuStudio 2.9 added as the value 3 of the same two bits.
  if (value === 3) return 'slow'
  return value === 0 ? 'off' : null
}

function parseSmartNozzleBlobMode(value: number | null): PrinterStatus['printOptions']['smartNozzleBlobDetection']['current'] {
  if (value === 1) return 'on'
  if (value === 2) return 'auto'
  return value === 0 ? 'off' : null
}

function parseCameraResolution(value: unknown): '720p' | '1080p' | null {
  const normalized = stringOrNull(value)?.toLowerCase()
  return normalized === '720p' || normalized === '1080p' ? normalized : null
}

function applyPrintOptionSupport(
  option: { supported: boolean },
  value: unknown
): void {
  const supported = booleanishOrNull(value)
  if (supported !== null) option.supported = supported
}

function applyPrintOptionEnabled(
  option: { supported: boolean; enabled: boolean | null },
  enabled: boolean | null,
  markSupported: boolean
): void {
  if (enabled === null) return
  option.enabled = enabled
  if (markSupported) option.supported = true
}

function applyXcamModuleUpdate(
  options: PrinterStatus['printOptions'],
  moduleName: string | null,
  enabled: boolean | null,
  sensitivity: PrinterStatus['printOptions']['aiMonitoring']['sensitivity']
): void {
  if (!moduleName || enabled === null) return

  switch (moduleName) {
    case 'printing_monitor':
      options.aiMonitoring.supported = true
      options.aiMonitoring.enabled = enabled
      if (sensitivity !== null) options.aiMonitoring.sensitivity = sensitivity
      break
    case 'first_layer_inspector':
      options.firstLayerInspection.enabled = enabled
      break
    case 'spaghetti_detector':
      options.spaghettiDetection.supported = true
      options.spaghettiDetection.enabled = enabled
      if (sensitivity !== null) options.spaghettiDetection.sensitivity = sensitivity
      break
    case 'pileup_detector':
      options.purgeChutePileupDetection.supported = true
      options.purgeChutePileupDetection.enabled = enabled
      if (sensitivity !== null) options.purgeChutePileupDetection.sensitivity = sensitivity
      break
    case 'clump_detector':
      options.nozzleClumpingDetection.supported = true
      options.nozzleClumpingDetection.enabled = enabled
      if (sensitivity !== null) options.nozzleClumpingDetection.sensitivity = sensitivity
      break
    case 'airprint_detector':
      options.airPrintingDetection.supported = true
      options.airPrintingDetection.enabled = enabled
      if (sensitivity !== null) options.airPrintingDetection.sensitivity = sensitivity
      break
    case 'fod_check':
      options.foreignObjectDetection.supported = true
      options.foreignObjectDetection.enabled = enabled
      break
    case 'model_movement_check':
      options.printedPartDisplacementDetection.supported = true
      options.printedPartDisplacementDetection.enabled = enabled
      break
    case 'buildplate_marker_detector':
      options.buildPlateTypeDetection.supported = true
      options.buildPlateTypeDetection.enabled = enabled
      break
    case 'plate_offset_switch':
      options.buildPlateAlignmentDetection.supported = true
      options.buildPlateAlignmentDetection.enabled = enabled
      break
    default:
      break
  }
}

function parseAiMonitoringSensitivity(
  value: number | null
): PrinterStatus['printOptions']['aiMonitoring']['sensitivity'] {
  switch (value) {
    case 0:
      return 'never_halt'
    case 1:
      return 'low'
    case 2:
      return 'medium'
    case 3:
      return 'high'
    default:
      return null
  }
}

function parseDetectionSensitivity(
  value: number | null
): PrinterStatus['printOptions']['aiMonitoring']['sensitivity'] {
  switch (value) {
    case 0:
      return 'low'
    case 1:
      return 'medium'
    case 2:
      return 'high'
    default:
      return null
  }
}

function normalizePrintOptionSensitivity(
  value: unknown
): PrinterStatus['printOptions']['aiMonitoring']['sensitivity'] {
  if (typeof value !== 'string') return null
  switch (value.trim().toLowerCase()) {
    case 'never_halt':
    case 'low':
    case 'medium':
    case 'high':
      return value.trim().toLowerCase() as PrinterStatus['printOptions']['aiMonitoring']['sensitivity']
    default:
      return null
  }
}

/**
 * Normalize Bambu's virtual-tray reports (`vt_tray` / `vir_slot`) into the
 * manual external spool slots surfaced in the web UI.
 */
function parseExternalSpools(
  value: Record<string, unknown>,
  existingSpools: PrinterStatus['externalSpools'],
  model: string
): PrinterStatus['externalSpools'] | null {
  const isSpoolList = Array.isArray(value.vir_slot)
  const virtualSlots = Array.isArray(value.vir_slot)
    ? value.vir_slot.filter(isObject)
    : isObject(value.vt_tray)
      ? [value.vt_tray]
      : null
  if (!virtualSlots) return null

  const hasDualNozzles = printerModelHasDualNozzles(model)
  const spoolsById = new Map<number, PrinterStatus['externalSpools'][number]>(
    existingSpools.map((spool) => [spool.amsId, { ...spool }])
  )

  for (const slot of virtualSlots) {
    // `vt_tray` always means the main spool, whatever id it carries (`DeviceManager.cpp` overwrites
    // it). In `vir_slot` an id we cannot place must not be read that way, or it would overwrite the
    // main spool's filament.
    const reportedId = isSpoolList ? parseVirtualTrayId(slot.id) : VIRTUAL_TRAY_MAIN_ID
    if (reportedId === null && numberOrNull(slot.id) !== null) continue
    const amsId = reportedId ?? VIRTUAL_TRAY_MAIN_ID
    const previous = spoolsById.get(amsId)
    const reportedFilamentType = 'tray_type' in slot ? stringOrNull(slot.tray_type) : undefined
    const clearsPreviousTrayIdentity = reportedFilamentType === null
    const filamentType: string | null = 'tray_type' in slot ? reportedFilamentType ?? null : previous?.filamentType ?? null
    const trayInfoIdx = 'tray_info_idx' in slot
      ? stringOrNull(slot.tray_info_idx)
      : clearsPreviousTrayIdentity
        ? null
        : previous?.trayInfoIdx ?? null
    const trayName = 'tray_id_name' in slot || 'tray_sub_brands' in slot
      ? stringOrNull(slot.tray_id_name) ?? stringOrNull(slot.tray_sub_brands) ?? null
      : clearsPreviousTrayIdentity
        ? null
        : previous?.trayName ?? null
    const remainPercent = 'remain' in slot
      ? parseRemainPercent(numberOrNull(slot.remain))
      : clearsPreviousTrayIdentity
        ? null
        : previous?.remainPercent ?? null
    const trayUuid = 'tray_uuid' in slot
      ? parseTrayUuid(slot.tray_uuid)
      : clearsPreviousTrayIdentity
        ? null
        : previous?.trayUuid ?? null
    // The virtual tray has no `tray_exist_bits`, so "is anything in it" is inferred from
    // whether anything identifies it, and `trayUuid` has to be part of that test, or a
    // slot can be published as empty (colour blanked) while still carrying the tag that
    // tells `collectPresences` a spool IS loaded there.
    //
    // In practice this term is expected to be inert: no populated `tray_uuid` has been
    // observed from an external holder, and BambuStudio's `parse_vt_tray` defaults the
    // field to "0" (which `parseTrayUuid` maps to null). It is written this way because
    // the field IS in the wire format and Studio parses it, identically to an AMS tray,
    // with no model gate anywhere, so the contradiction is unreachable rather than
    // merely unlikely. Nothing here establishes whether any model reads RFID at the
    // external holder; do not cite this comment in either direction.
    const isEmpty = filamentType === null
      && trayInfoIdx === null
      && trayName === null
      && remainPercent === null
      && trayUuid === null
    const color = 'tray_color' in slot ? parseTrayColor(slot.tray_color) : previous?.color ?? null
    const opacity = 'tray_color' in slot ? parseTrayOpacity(slot.tray_color) : previous?.opacity
    const colors = 'cols' in slot
      ? parseTrayColors(slot.cols, color)
      : 'tray_color' in slot
        ? (color ? [color] : [])
        : previous?.colors ?? (color ? [color] : [])

    const nextSpool: PrinterStatus['externalSpools'][number] = {
      amsId,
      // A direct-feed rack has one extruder, so only a second nozzle makes 254 the left one.
      nozzleId: hasDualNozzles && amsId === VIRTUAL_TRAY_DEPUTY_ID ? 1 : 0,
      trayName,
      filamentType,
      color,
      colors,
      ...(opacity === undefined ? {} : { opacity }),
      remainPercent,
      active: previous?.active ?? false,
      trayInfoIdx,
      caliIdx: 'cali_idx' in slot
        ? intOrNull(slot.cali_idx)
        : clearsPreviousTrayIdentity
          ? null
          : previous?.caliIdx ?? null,
      k: 'k' in slot
        ? numberOrNull(slot.k)
        : clearsPreviousTrayIdentity
          ? null
          : previous?.k ?? null,
      trayUuid,
      ...carriedTotalWeight(slot, clearsPreviousTrayIdentity ? null : previous)
    }
    // Same one rule the AMS slots clear by, so an empty external slot cannot keep the
    // removed spool's calibration while the AMS path drops it.
    if (isEmpty) clearSlotFilamentIdentity(nextSpool)

    spoolsById.set(amsId, nextSpool)
  }

  const allowSeveralSpools = printerModelHasMultipleExternalSpools(model)

  return Array.from(spoolsById.values())
    .filter((spool) => allowSeveralSpools || spool.amsId === VIRTUAL_TRAY_MAIN_ID)
    .sort((left, right) => right.amsId - left.amsId)
}

/**
 * Normalize nozzle temperatures for both classic single-nozzle reports and
 * H2/X2 dual-nozzle `device.extruder.info[]` payloads.
 *
 * Bambu Studio's device parser and Bambuddy both treat `temp > 500` in the
 * dual-nozzle extruder info as a packed `(target << 16) | current` value.
 */
function parseNozzles(
  print: Record<string, unknown>,
  existingNozzles: PrinterStatus['nozzles']
): PrinterStatus['nozzles'] | null {
  const previousById = new Map<number, PrinterStatus['nozzles'][number]>(
    existingNozzles.map((nozzle) => [nozzle.extruderId, { ...nozzle }])
  )

  const device = isObject(print.device) ? print.device : null
  const nozzleSpecsByInstalledId = parseInstalledNozzleSpecs(device)
  const extruder = device && isObject(device.extruder) ? device.extruder : null
  // Carry each entry's ORIGINAL wire position: it is the fallback extruder id, so
  // filtering first and indexing the survivors would misattribute an extruder's
  // state to its neighbour whenever a malformed entry preceded it.
  const extruderInfo = extruder && Array.isArray(extruder.info)
    ? extruder.info.flatMap((entry, index) => isObject(entry) ? [{ entry, index }] : [])
    : null

  if (extruderInfo && extruderInfo.length > 0) {
    return extruderInfo.map(({ entry, index }) => {
      const extruderId = numberOrNull(entry.id) ?? index
      const previous = previousById.get(extruderId)
      const decoded = decodeNozzleTemperature(entry.temp, previous?.targetTemp ?? null)
      const nozzleSpec = parseExtruderNozzleSpec(entry, nozzleSpecsByInstalledId)
      return {
        extruderId,
        diameter: nozzleSpec?.diameter ?? previous?.diameter ?? null,
        typeCode: nozzleSpec?.typeCode ?? previous?.typeCode ?? null,
        material: nozzleSpec?.material ?? previous?.material ?? null,
        flow: nozzleSpec?.flow ?? previous?.flow ?? null,
        currentTemp: decoded?.currentTemp
          ?? numberOrNull(entry.current_temp)
          ?? previous?.currentTemp
          ?? null,
        targetTemp: numberOrNull(entry.target_temp)
          ?? decoded?.targetTemp
          ?? previous?.targetTemp
          ?? null
      }
    }).sort((left, right) => left.extruderId - right.extruderId)
  }

  const primaryCurrent = numberOrNull(print.nozzle_temper)
  const primaryTarget = numberOrNull(print.nozzle_target_temper)
  const secondaryCurrent = numberOrNull(print.nozzle_temper_2)
  const secondaryTarget = numberOrNull(print.nozzle_target_temper_2)
  const nozzleDevice = device && isObject(device.nozzle) ? device.nozzle : null
  const fallbackPrimarySpec = nozzleSpecsByInstalledId.get(0)
    ?? (nozzleSpecsByInstalledId.size === 1 ? Array.from(nozzleSpecsByInstalledId.values())[0] : undefined)
    ?? null
  const primaryTypeInfo = parseToolheadNozzleType(print.nozzle_type)
    ?? parseToolheadNozzleType(nozzleDevice?.type)
  const secondaryTypeInfo = parseToolheadNozzleType(print.nozzle_type_2)
  const secondarySpec = nozzleSpecsByInstalledId.get(1) ?? null
  const primaryDiameter = parseReportedNozzleDiameter(print.nozzle_diameter)
    ?? parseReportedNozzleDiameter(nozzleDevice?.diameter)
    ?? fallbackPrimarySpec?.diameter
    ?? null
  const hasDualNozzleState =
    secondaryCurrent !== null ||
    secondaryTarget !== null ||
    previousById.has(1)
  const hasPrimaryNozzleState =
    primaryCurrent !== null ||
    primaryTarget !== null ||
    primaryDiameter !== null ||
    previousById.has(0)

  if (!hasDualNozzleState && !hasPrimaryNozzleState) return null

  if (!hasDualNozzleState) {
    return [{
      extruderId: 0,
      diameter: primaryDiameter ?? previousById.get(0)?.diameter ?? null,
      typeCode: primaryTypeInfo?.typeCode ?? fallbackPrimarySpec?.typeCode ?? previousById.get(0)?.typeCode ?? null,
      material: primaryTypeInfo?.material ?? fallbackPrimarySpec?.material ?? previousById.get(0)?.material ?? null,
      flow: primaryTypeInfo?.flow ?? fallbackPrimarySpec?.flow ?? previousById.get(0)?.flow ?? null,
      currentTemp: primaryCurrent ?? previousById.get(0)?.currentTemp ?? null,
      targetTemp: primaryTarget ?? previousById.get(0)?.targetTemp ?? null
    }]
  }

  return [
    {
      extruderId: 0,
      diameter: primaryDiameter ?? previousById.get(0)?.diameter ?? null,
      typeCode: primaryTypeInfo?.typeCode ?? fallbackPrimarySpec?.typeCode ?? previousById.get(0)?.typeCode ?? null,
      material: primaryTypeInfo?.material ?? fallbackPrimarySpec?.material ?? previousById.get(0)?.material ?? null,
      flow: primaryTypeInfo?.flow ?? fallbackPrimarySpec?.flow ?? previousById.get(0)?.flow ?? null,
      currentTemp: primaryCurrent ?? previousById.get(0)?.currentTemp ?? null,
      targetTemp: primaryTarget ?? previousById.get(0)?.targetTemp ?? null
    },
    {
      extruderId: 1,
      diameter: secondarySpec?.diameter ?? previousById.get(1)?.diameter ?? null,
      typeCode: secondaryTypeInfo?.typeCode ?? secondarySpec?.typeCode ?? previousById.get(1)?.typeCode ?? null,
      material: secondaryTypeInfo?.material ?? secondarySpec?.material ?? previousById.get(1)?.material ?? null,
      flow: secondaryTypeInfo?.flow ?? secondarySpec?.flow ?? previousById.get(1)?.flow ?? null,
      currentTemp: secondaryCurrent ?? previousById.get(1)?.currentTemp ?? null,
      targetTemp: secondaryTarget ?? previousById.get(1)?.targetTemp ?? null
    }
  ]
}


/** Whether a report carries the full list of hotends, which BambuStudio replaces its own with. */
function listsHotends(print: Record<string, unknown>): boolean {
  return isObject(print.device) && isObject(print.device.nozzle) && Array.isArray(print.device.nozzle.info)
}

/**
 * Whether a rack that feeds its hotends directly has every one of them parked. The toolhead then has
 * no size, where every other printer keeps the last one it named: BambuStudio shows it as "Empty"
 * (`wgtDeviceNozzleRackToolHead::UpdateToolHeadInfo`).
 */
function isDirectToolheadEmpty(rack: PrinterStatus['nozzleRack'] | undefined): boolean {
  return rack?.layout === 'direct' && !rack.nozzles.some((slot) => slot.present && !slot.onRack)
}

/** An extruder with nothing fitted; its heater still reports. */
function withoutHotend(nozzle: PrinterStatus['nozzles'][number]): PrinterStatus['nozzles'][number] {
  return { ...nozzle, diameter: null, typeCode: null, material: null, flow: null }
}

/**
 * BambuStudio's `DevNozzleRack::RackStatus`. Its 2.9 release inserted "waiting for the hotend to
 * heat" as code 4 and moved the later codes up by one, for every printer with a rack.
 */
const RACK_STATUS_BY_CODE: Record<number, NonNullable<PrinterStatus['nozzleRack']>['status']> = {
  0: 'idle',
  1: 'hotendCentre',
  2: 'toolheadCentre',
  3: 'calibrateHotendRack',
  4: 'waitHotendHeating',
  5: 'cutMaterial',
  6: 'unlockHotend',
  7: 'liftHotendRack',
  8: 'placeHotend',
  9: 'pickHotend',
  10: 'lockHotend',
  11: 'move',
  12: 'refreshHotendInfo'
}

const RACK_POSITION_BY_CODE: Record<number, NonNullable<PrinterStatus['nozzleRack']>['position']> = {
  0: 'unknown',
  1: 'aTop',
  2: 'bTop',
  3: 'centre'
}

/**
 * The spool's full weight from `tray_weight`, kept from the previous report when this one leaves it
 * out. BambuStudio reads "0" and "-1" as "not known" (`AMSMaterialsSetting.cpp`).
 */
function carriedTotalWeight(
  tray: Record<string, unknown>,
  previous: { totalWeightGrams?: number | null } | null | undefined
): { totalWeightGrams?: number | null } {
  if (!('tray_weight' in tray)) return previous?.totalWeightGrams != null ? { totalWeightGrams: previous.totalWeightGrams } : {}
  const grams = numberOrNull(tray.tray_weight)
  return { totalWeightGrams: grams !== null && grams > 0 ? grams : null }
}

/**
 * The rack's construction, from `holder.info2` bits 1-4: 0 is the H2C's A/B rack, anything above
 * feeds its hotends directly. Older reports carry only `info`, which is always an A/B rack. Returns
 * null when the block says neither, so the caller keeps what it knew.
 */
function parseNozzleRackLayout(holder: Record<string, unknown>): NonNullable<PrinterStatus['nozzleRack']>['layout'] | null {
  const info2 = intOrNull(holder.info2)
  if (info2 !== null) return ((info2 >> 1) & 0xf) > 0 ? 'direct' : 'ab'
  return 'info' in holder ? 'ab' : null
}

/**
 * Nozzle-changer (rack) state, from `device.nozzle` (the nozzle list, each
 * entry's `id` low nibble = nozzle id, next nibble = a parked-in-rack flag) plus
 * `device.holder` (rack motion state/position). Mirrors BambuStudio's
 * `DevNozzleSystemParser`.
 *
 * Returns `undefined` when the report carries no nozzle-system data so the prior
 * rack state is preserved across partial MQTT deltas, and only yields a non-null
 * rack once the printer shows a rack marker (a `holder` block, a parked nozzle,
 * or a previously-seen rack), so machines without one never surface a rack.
 *
 * On a direct-feed rack (H3C, P3C) each hotend also reports `addr_id`, its position, which it keeps
 * while mounted; `exist` is a bitmap over the raw ids. BambuStudio ignores `pos` there.
 *
 * NOTE: `device.nozzle.info[]` is already consumed by `parseInstalledNozzleSpecs`,
 * but the rack flag, `holder` block, and swap ids have NOT been verified against
 * a live report from an H2C, H3C or P3C yet. Keep this defensive.
 */
function parseNozzleRack(
  print: Record<string, unknown>,
  previous: PrinterStatus['nozzleRack'],
  model: Printer['model']
): PrinterStatus['nozzleRack'] | undefined {
  const device = isObject(print.device) ? print.device : null
  const nozzleJson = device && isObject(device.nozzle) ? device.nozzle : null
  const holderJson = device && isObject(device.holder) ? device.holder : null
  if (!nozzleJson && !holderJson) return undefined

  // These models only exist with a direct-feed rack, so a report that leaves it out changes nothing.
  const hasDirectRack = printerModelHasDirectRack(model)
  let sawRackMarker = hasDirectRack || previous != null || holderJson != null
  const layout = hasDirectRack
    ? 'direct'
    : (holderJson ? parseNozzleRackLayout(holderJson) : null) ?? previous?.layout ?? 'ab'
  let nozzles = previous?.nozzles ?? []
  if (nozzleJson && Array.isArray(nozzleJson.info)) {
    const existBits = intOrNull(nozzleJson.exist)
    const parsed: NonNullable<PrinterStatus['nozzleRack']>['nozzles'] = []
    for (const entry of nozzleJson.info.filter(isObject)) {
      const idRaw = numberOrNull(entry.id)
      if (idRaw === null) continue
      const onRack = ((idRaw >> 4) & 0xf) === 1
      if (onRack) sawRackMarker = true
      const typeInfo = parseRackToolType(entry.type)
      parsed.push({
        nozzleId: idRaw & 0xf,
        onRack,
        address: intOrNull(entry.addr_id),
        present: existBits === null || ((existBits >> idRaw) & 1) === 1,
        // Left out when no type is reported, so an entry without one still counts as a nozzle.
        ...(typeInfo ? { tool: typeInfo.tool } : {}),
        diameter: parseReportedNozzleDiameter(entry.diameter)
          ?? parseReportedNozzleDiameter(entry.dia)
          ?? parseReportedNozzleDiameter(nozzleSizeInTypeCode(entry.type)),
        typeCode: typeInfo?.typeCode ?? null,
        material: typeInfo?.material ?? null,
        flow: typeInfo?.flow ?? null,
        wear: numberOrNull(entry.wear),
        loadedFilamentColor: 'color_m' in entry ? parseTrayColor(entry.color_m) : null,
        ...parseRackHotendState(entry, layout, existBits !== null, intOrNull(nozzleJson.hc))
      })
    }
    // Mounted nozzles first, then the rack, each in position order.
    const order = (slot: (typeof parsed)[number]) => slot.address ?? slot.nozzleId
    parsed.sort((left, right) => (left.onRack === right.onRack ? order(left) - order(right) : left.onRack ? 1 : -1))
    nozzles = parsed
  } else if (nozzleJson) {
    nozzles = applyRackPresenceBits(nozzles, intOrNull(nozzleJson.exist), intOrNull(nozzleJson.hc))
  }

  if (!sawRackMarker) return undefined

  return {
    layout,
    status: holderJson && 'stat' in holderJson
      ? RACK_STATUS_BY_CODE[numberOrNull(holderJson.stat) ?? -1] ?? 'unknown'
      : previous?.status ?? 'unknown',
    position: layout === 'direct'
      ? 'unknown'
      : holderJson && (previous === null || 'pos' in holderJson)
      ? RACK_POSITION_BY_CODE[numberOrNull(holderJson.pos) ?? 0] ?? 'unknown'
      : previous?.position ?? 'unknown',
    replacingFromNozzleId: nozzleJson && 'src_id' in nozzleJson
      ? numberOrNull(nozzleJson.src_id)
      : previous?.replacingFromNozzleId ?? null,
    replacingToNozzleId: nozzleJson && 'tar_id' in nozzleJson
      ? numberOrNull(nozzleJson.tar_id)
      : previous?.replacingToNozzleId ?? null,
    nozzles,
    // A report on the hotends that leaves `state` out keeps the count we had, as in BambuStudio, and
    // counts as none when there was none to keep (`m_reading_count` starts at 0). Left unknown, a
    // printer that never sends `state` would have every rack command refused for good.
    readingCount: !nozzleJson
      ? previous?.readingCount ?? null
      : 'state' in nozzleJson ? stateBits(nozzleJson.state, 4) : previous?.readingCount ?? 0,
    readingIndex: nozzleJson && 'state' in nozzleJson ? stateBits(nozzleJson.state, 8) : previous?.readingIndex ?? null,
    // Every report on the rack replaces the list, so one without it ends the change that had it.
    steps: holderJson ? parseRackSteps(holderJson.step) : previous?.steps ?? [],
    // A holder that states its status without a job has none, as BambuStudio reads it (`ParseVal` with 0).
    job: holderJson && 'job' in holderJson ? intOrNull(holderJson.job)
      : holderJson && 'stat' in holderJson ? 0
      : previous?.job ?? null,
    ...(layout === 'direct' ? { dockingCalibratedPositions: parseDockingCalibratedPositions(holderJson) ?? previous?.dockingCalibratedPositions ?? null } : {})
  }
}

/**
 * The rack positions that have completed docking calibration: `holder.info2` bits 5-20, one per
 * position (`DevNozzleRack::IsHotendDockingCalibrated`). Null when the report leaves it out.
 */
function parseDockingCalibratedPositions(holder: Record<string, unknown> | null): number[] | null {
  const info2 = intOrNull(holder?.info2)
  if (info2 === null) return null
  return Array.from({ length: 16 }, (_, position) => position).filter((position) => ((info2 >> (5 + position)) & 1) === 1)
}

/**
 * A report that carries the presence or connection bitmaps without the hotend list still says which
 * hotends are there, so it is applied to the list we kept: a hotend the printer now reports gone
 * must not stay "present". `exist` is indexed by the raw id (0x10 added for a parked hotend), `hc`
 * by position, as in the full parse.
 */
function applyRackPresenceBits(
  nozzles: NonNullable<PrinterStatus['nozzleRack']>['nozzles'],
  existBits: number | null,
  toolConnectedBits: number | null
): NonNullable<PrinterStatus['nozzleRack']>['nozzles'] {
  if (existBits === null && toolConnectedBits === null) return nozzles
  return nozzles.map((slot) => {
    const rawId = slot.nozzleId | (slot.onRack ? 0x10 : 0)
    return {
      ...slot,
      ...(existBits !== null ? { present: ((existBits >> rawId) & 1) === 1, presenceReported: true } : {}),
      ...(toolConnectedBits !== null && slot.address !== null ? { toolConnected: ((toolConnectedBits >> slot.address) & 1) === 1 } : {})
    }
  })
}

/** Four bits of `device.nozzle.state`: a re-read's hotend count from bit 4, the one read now from bit 8 (`DevNozzleSystemParser::ParseV2_0`). */
function stateBits(state: unknown, firstBit: number): number | null {
  const bits = intOrNull(state)
  return bits === null ? null : (bits >> firstBit) & 0xf
}

/** The motions of a running rack change (`device.holder.step`), as `stat` codes; anything else is dropped. */
function parseRackSteps(steps: unknown): NonNullable<NonNullable<PrinterStatus['nozzleRack']>['steps']> {
  if (!Array.isArray(steps)) return []
  return steps.filter((step) => Number.isInteger(step)).map((step) => RACK_STATUS_BY_CODE[step as number] ?? 'unknown')
}

const RACK_HOTEND_HEALTH_BY_CODE = ['normal', 'abnormal', 'unknown'] as const
const RACK_FILAMENT_ENGAGEMENT_BY_CODE = ['none', 'suspect', 'engaged'] as const

/**
 * What a hotend reports about itself beyond its size: health, the filament at its inlet, the slot
 * feeding it and the AMS units plugged into it. Mirrors BambuStudio's `DevNozzle` (`stat`, `snow`,
 * `bind_ams`, `hc`, `p_t`, `c_t`, `sn`, `fila_id`).
 *
 * A field the report leaves out stays null rather than reading as healthy or empty: the commands
 * that move a hotend refuse on null. The filament bits are only defined on a direct-feed rack.
 */
function parseRackHotendState(
  entry: Record<string, unknown>,
  layout: NonNullable<PrinterStatus['nozzleRack']>['layout'],
  presenceReported: boolean,
  toolConnectedBits: number | null
): Partial<NonNullable<PrinterStatus['nozzleRack']>['nozzles'][number]> {
  const stat = intOrNull(entry.stat)
  const address = intOrNull(entry.addr_id)
  const engagementCode = stat === null ? null : (stat >> 6) & 0x7
  const readsFilament = stat !== null && layout === 'direct'
  const feeding = intOrNull(entry.snow)

  return {
    presenceReported,
    toolConnected: toolConnectedBits !== null && address !== null ? ((toolConnectedBits >> address) & 1) === 1 : null,
    health: stat === null ? null : RACK_HOTEND_HEALTH_BY_CODE[(stat >> 1) & 0x3] ?? null,
    infoReliable: stat === null ? null : (stat & 1) === 0,
    filamentAtInlet: readsFilament ? ((stat >> 5) & 1) === 1 || engagementCode !== 0 : null,
    // Codes above "engaged" are not defined; BambuStudio reads them as "none".
    filamentEngagement: readsFilament ? RACK_FILAMENT_ENGAGEMENT_BY_CODE[engagementCode ?? 0] ?? 'none' : null,
    // The low byte is the slot and 0xff means nothing is feeding; the next byte is the unit.
    feedingSlot: feeding !== null && (feeding & 0xff) !== 0xff && (feeding & 0xff) <= 15
      ? { amsId: (feeding >> 8) & 0xff, slotId: feeding & 0xff }
      : null,
    boundAmsIds: Array.isArray(entry.bind_ams)
      ? entry.bind_ams.map(intOrNull).filter((id): id is number => id !== null && id >= 0)
      : [],
    printSeconds: numberOrNull(entry.p_t),
    switchCount: numberOrNull(entry.c_t),
    serialNumber: stringOrNull(entry.sn),
    loadedFilamentId: stringOrNull(entry.fila_id)
  }
}

/**
 * Filament Track Switch (FTS) state: installed flag from `print.aux` bit 29,
 * connections from `print.device.fila_switch`. Mirrors BambuStudio's
 * `DevFilaSwitch::ParseFilaSwitchInfo`, including its array ordering quirk:
 * `in[0]`/`out[0]` are the switch's B side, `in[1]`/`out[1]` the A side.
 * Returns `undefined` (leave status untouched) for the fleet-wide case of no
 * FTS signal, and clears previous state to `null` when the module disappears.
 */
function parseFilamentTrackSwitch(
  print: Record<string, unknown>,
  previous: PrinterStatus['filamentTrackSwitch'] | null
): PrinterStatus['filamentTrackSwitch'] | undefined {
  const device = isObject(print.device) ? print.device : null
  const switchJson = device && isObject(device.fila_switch) ? device.fila_switch : null

  let installed = previous?.installed ?? false
  if ('aux' in print) {
    const installedBit = hexBitsValue(stringOrNull(print.aux), 29, 1)
    if (installedBit !== null) installed = installedBit === 1
  }

  if (!installed && !switchJson) {
    // No FTS signal: stay silent for the fleet; clear state if one was removed.
    return previous ? null : undefined
  }

  const next: NonNullable<PrinterStatus['filamentTrackSwitch']> = {
    installed,
    inputA: previous?.inputA ?? null,
    inputB: previous?.inputB ?? null,
    outputAExtruderId: previous?.outputAExtruderId ?? null,
    outputBExtruderId: previous?.outputBExtruderId ?? null,
    calibrating: previous?.calibrating ?? false,
    filamentPresent: previous?.filamentPresent ?? null
  }
  if (!switchJson) return next

  if (Array.isArray(switchJson.in) && switchJson.in.length === 2) {
    next.inputB = parseSwitchInputSlot(switchJson.in[0])
    next.inputA = parseSwitchInputSlot(switchJson.in[1])
  }
  if (Array.isArray(switchJson.out) && switchJson.out.length === 2) {
    next.outputBExtruderId = parseSwitchOutputExtruder(switchJson.out[0])
    next.outputAExtruderId = parseSwitchOutputExtruder(switchJson.out[1])
  }
  const stat = numberOrNull(switchJson.stat)
  if (stat !== null) next.calibrating = stat === 1
  const infoBits = numberOrNull(switchJson.info)
  if (infoBits !== null) next.filamentPresent = (infoBits & 1) === 1
  return next
}

/**
 * AMS chain firmware selection, from `print.upgrade_state.mc_for_ams_firmware`.
 *
 * Mirrors BambuStudio's `DevAmsSystemFirmwareSwitch::ParseFirmwareSwitch`, which guards every key
 * with `contains()` and simply returns when one is absent. So absence means NO NEWS here too, and
 * this returns `undefined` (leave the previous value alone) rather than clearing.
 *
 * That is deliberately unlike `parseFilamentTrackSwitch`, which does clear: the FTS carries a
 * separate presence bit (`print.aux` bit 29) that a report can positively deny, whereas nothing
 * says "this machine no longer has switchable AMS firmware". Most frames are incremental
 * `push_status` deltas that mention neither, so clearing on absence would wipe the capability on
 * the next status tick and make the AMS Type row disappear moments after it appeared.
 *
 * The capability lives in the DATA, not in a model table: Studio's `SupportSwitchFirmware()` is
 * "the firmware list is not empty", so a machine with fixed AMS Lite hardware (A1, A1 mini) reports
 * an empty list and must not be offered the control.
 *
 * Counterpart: `commandToMqttPayloads`' `switchAmsFirmware`, which sends the `id` read here back
 * verbatim, and the web's AMS settings dialog.
 */
function parseAmsFirmwareSwitch(
  print: Record<string, unknown>
): PrinterStatus['amsFirmwareSwitch'] | undefined {
  const upgrade = isObject(print.upgrade_state) ? print.upgrade_state : null
  const firmware = upgrade && isObject(upgrade.mc_for_ams_firmware) ? upgrade.mc_for_ams_firmware : null
  if (!firmware) return undefined

  const options: NonNullable<PrinterStatus['amsFirmwareSwitch']>['options'] = []
  if (Array.isArray(firmware.firmware)) {
    for (const entry of firmware.firmware) {
      if (!isObject(entry)) continue
      const id = numberOrNull(entry.id)
      // An entry with no id cannot be selected (the id IS the command payload), so drop it rather
      // than render a row that would send `undefined`.
      if (id === null) continue
      options.push({ id, name: stringOrNull(entry.name), version: stringOrNull(entry.version) })
    }
  }

  const status = stringOrNull(firmware.status)
  return {
    options,
    currentId: numberOrNull(firmware.current_firmware_id),
    runningId: numberOrNull(firmware.current_run_firmware_id),
    switching: status?.toUpperCase() === 'SWITCHING'
  }
}

/** `fila_switch.in[]` entry: `(ams_id << 8) | slot_id`, `-1` when nothing is docked. */
function parseSwitchInputSlot(value: unknown): { amsId: number; slotId: number } | null {
  const packed = numberOrNull(value)
  if (packed === null || packed < 0) return null
  return { amsId: (packed >> 8) & 0xff, slotId: packed & 0xff }
}

/** `fila_switch.out[]` entry: extruder id, `0xE` when the output is unmapped. */
function parseSwitchOutputExtruder(value: unknown): number | null {
  const id = numberOrNull(value)
  if (id === null || id === 0xe) return null
  return id
}

function parseInstalledNozzleSpecs(device: Record<string, unknown> | null): Map<number, InstalledNozzleSpec> {
  const specs = new Map<number, InstalledNozzleSpec>()
  const nozzle = device && isObject(device.nozzle) ? device.nozzle : null
  const nozzleInfo = nozzle && Array.isArray(nozzle.info)
    ? nozzle.info.filter(isObject)
    : []

  for (const entry of nozzleInfo) {
    const nozzleId = numberOrNull(entry.id) ?? numberOrNull(entry.pos)
    const diameter = parseReportedNozzleDiameter(entry.diameter)
      ?? parseReportedNozzleDiameter(entry.dia)
      ?? parseReportedNozzleDiameter(entry.nozzle_diameter)
    if (nozzleId === null || !diameter) continue
    const typeInfo = parseToolheadNozzleType(entry.type)
      ?? parseToolheadNozzleType(entry.nozzle_type)
      ?? { typeCode: null, material: null, flow: null }
    specs.set(nozzleId, {
      diameter,
      typeCode: typeInfo.typeCode,
      material: typeInfo.material,
      flow: typeInfo.flow
    })
  }

  return specs
}

function parseExtruderNozzleSpec(
  entry: Record<string, unknown>,
  nozzleSpecsByInstalledId: ReadonlyMap<number, InstalledNozzleSpec>
): InstalledNozzleSpec | null {
  const diameter = parseReportedNozzleDiameter(entry.diameter)
    ?? parseReportedNozzleDiameter(entry.dia)
    ?? parseReportedNozzleDiameter(entry.nozzle_diameter)
  const directType = parseToolheadNozzleType(entry.type)
    ?? parseToolheadNozzleType(entry.nozzle_type)

  const installedNozzleId = numberOrNull(entry.hnow)
    ?? numberOrNull(entry.nozzle_id)
    ?? numberOrNull(entry.current_nozzle_id)
  const installedSpec = installedNozzleId === null ? null : nozzleSpecsByInstalledId.get(installedNozzleId) ?? null
  if (diameter === null && !directType && !installedSpec) return null

  return {
    diameter: diameter ?? installedSpec?.diameter ?? null,
    typeCode: directType?.typeCode ?? installedSpec?.typeCode ?? null,
    material: directType?.material ?? installedSpec?.material ?? null,
    flow: directType?.flow ?? installedSpec?.flow ?? null
  }
}

function decodeNozzleTemperature(
  value: unknown,
  _previousTargetTemp: number | null
): { currentTemp: number | null; targetTemp: number | null } | null {
  const numeric = numberOrNull(value)
  if (numeric === null) return null

  if (numeric > 500) {
    const packed = Math.trunc(numeric)
    return {
      currentTemp: packed % 65536,
      targetTemp: Math.floor(packed / 65536)
    }
  }

  return {
    currentTemp: numeric,
    targetTemp: 0
  }
}

function parseReportedNozzleDiameter(value: unknown): string | null {
  const numeric = numberOrNull(value)
  if (numeric !== null) return normalizeNozzleDiameter(String(numeric))
  return normalizeNozzleDiameter(stringOrNull(value))
}

export function stringOrNull(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}

/**
 * An external spool's id. Reported plainly (`254`), or packed as `unit << 8 | slot`, which
 * BambuStudio unpacks by adding the two. Null when it names no external spool.
 */
function parseVirtualTrayId(value: unknown): number | null {
  const parsed = intOrNull(value)
  if (parsed === null) return null
  const trayId = parsed > 0xff ? (parsed >> 8) + (parsed & 0xff) : parsed
  return isExternalTrayIndex(trayId) ? trayId : null
}

export function parsePressureAdvanceProfilesFailure(print: Record<string, unknown>): string | null {
  if (print.result === 'fail') {
    return stringOrNull(print.reason) ?? 'Pressure-advance profile request failed'
  }
  return null
}

/** The nozzle a profile list was asked for, to sort out rows of others. */
export interface PressureAdvanceNozzleFilter {
  diameter: string
  /** Which extruder, on a printer with several; null with one, where the row's own number means nothing. */
  extruderId: number | null
  /** Null when the printer does not say, which leaves rows of every flow in. */
  flow: PrinterNozzleFlow | null
  /** Which hotend it is, on a direct-feed rack; null on every other printer. */
  hotend: {
    /** Its wire position (its address plus 16) and serial, as they were requested. */
    position: { nozzle_pos: number; nozzle_sn: string }
    /** Whether it is on the toolhead, where the printer may number it 0 instead. */
    mounted: boolean
  } | null
}

/**
 * Whether a profile row belongs to this hotend of a rack, by position and serial. BambuStudio compares
 * the same two (`row_matches_cover` in `DevCalib.cpp`) and reads a position of 0 or 1 as the hotend on
 * that toolhead.
 */
function isProfileAtHotend(entry: Record<string, unknown>, hotend: NonNullable<PressureAdvanceNozzleFilter['hotend']>): boolean {
  const position = intOrNull(entry.nozzle_pos)
  if (position !== null && position >= 0) {
    const onToolhead = position < 0x10
    if (onToolhead ? !hotend.mounted : position !== hotend.position.nozzle_pos) return false
  }

  const serial = stringOrNull(entry.nozzle_sn)
  return !serial || !hotend.position.nozzle_sn || serial === hotend.position.nozzle_sn
}

/**
 * Whether a profile row belongs to the nozzle it was asked for. The reply can list other nozzles'
 * profiles, and choosing one of those would put another nozzle's value on this slot. Flow is read from
 * the row's `nozzle_id` by its letter, so a profile filed under an exact type (`HH01-0.4`) counts as
 * the same flow as one filed the way BambuStudio does (`HH00-0.4`). A field the row leaves out says
 * nothing against it.
 */
function isProfileOfNozzle(entry: Record<string, unknown>, nozzle: PressureAdvanceNozzleFilter): boolean {
  if (nozzle.hotend && !isProfileAtHotend(entry, nozzle.hotend)) return false

  const extruderId = intOrNull(entry.extruder_id)
  if (nozzle.extruderId !== null && extruderId !== null && extruderId !== nozzle.extruderId) return false

  const diameter = parseReportedNozzleDiameter(entry.nozzle_diameter) ?? parseReportedNozzleDiameter(nozzleSizeInTypeCode(entry.nozzle_id))
  if (diameter && diameter !== normalizeNozzleDiameter(nozzle.diameter)) return false

  const flow = parseToolheadNozzleType(entry.nozzle_id)?.flow ?? null
  return flow === null || nozzle.flow === null || flow === nozzle.flow
}

/**
 * The pressure-advance profiles in an `extrusion_cali_get` reply.
 *
 * @param nozzle The nozzle asked for: rows of any other are left out. Without it every row counts.
 */
export function parsePressureAdvanceProfiles(
  print: Record<string, unknown>,
  nozzle?: PressureAdvanceNozzleFilter
): PrinterPressureAdvanceProfile[] {
  const filaments = (Array.isArray(print.filaments) ? print.filaments.filter(isObject) : [])
    .filter((entry) => !nozzle || isProfileOfNozzle(entry, nozzle))
  const fallbackNozzleDiameter = stringOrNull(print.nozzle_diameter)
  const profiles = filaments.map((entry) => printerPressureAdvanceProfileSchema.parse({
    caliIdx: intOrNull(entry.cali_idx) ?? -1,
    filamentId: stringOrNull(entry.filament_id) ?? '',
    settingId: stringOrNull(entry.setting_id) ?? '',
    name: stringOrNull(entry.name),
    kValue: numberOrNull(entry.k_value) ?? 0,
    nCoef: numberOrNull(entry.n_coef),
    nozzleDiameter: stringOrNull(entry.nozzle_diameter) ?? fallbackNozzleDiameter,
    confidence: intOrNull(entry.confidence),
    nozzleId: stringOrNull(entry.nozzle_id)
  }))

  return profiles.filter((profile) => profile.caliIdx >= 0 && profile.kValue >= 0 && profile.kValue <= 10)
}

function parsePressureAdvanceStateDelta(
  print: Record<string, unknown>,
  ams: PrinterStatus['ams'],
  externalSpools: PrinterStatus['externalSpools']
): { ams: PrinterStatus['ams']; externalSpools: PrinterStatus['externalSpools'] } | null {
  if (print.command !== 'extrusion_cali_sel' && print.command !== 'extrusion_cali_set') return null

  const selection = resolvePressureAdvanceSelection(print)
  if (!selection) return null

  const kValue = print.command === 'extrusion_cali_set' ? numberOrNull(print.k_value) : null
  const caliIdx = print.command === 'extrusion_cali_sel' ? intOrNull(print.cali_idx) : null

  return {
    ams: ams.map((unit) => {
      if (unit.unitId !== selection.amsId) return unit
      return {
        ...unit,
        slots: unit.slots.map((slot) => {
          if (slot.slot !== selection.slot) return slot
          return {
            ...slot,
            ...(caliIdx !== null ? { caliIdx } : {}),
            ...(kValue !== null ? { k: kValue } : {})
          }
        })
      }
    }),
    externalSpools: externalSpools.map((spool) => {
      if (spool.amsId !== selection.amsId) return spool
      return {
        ...spool,
        ...(caliIdx !== null ? { caliIdx } : {}),
        ...(kValue !== null ? { k: kValue } : {})
      }
    })
  }
}

function resolvePressureAdvanceSelection(print: Record<string, unknown>): { amsId: number; slot: number } | null {
  const amsId = intOrNull(print.ams_id)
  const slotId = intOrNull(print.slot_id)
  if (amsId !== null && slotId !== null) return { amsId, slot: slotId }

  const trayId = intOrNull(print.tray_id)
  if (trayId === null) return null
  if (isExternalTrayIndex(trayId)) return { amsId: trayId, slot: 0 }
  if (trayId < 0) return null
  const rackSlot = rackAmsSlot(trayId)
  if (rackSlot) return rackSlot
  return { amsId: trayId >> 2, slot: trayId & 0x3 }
}

/**
 * Whether a bitmap field is a bare hex string whose bit positions can be read.
 *
 * Separate from `isHexBitSet` because the two questions have different answers for
 * junk: "is bit N set" must say false, while "what does this field tell us" must say
 * nothing at all. Callers that CLEAR on false need the second one.
 *
 * A prefixed or separated value (`0x1f`) is deliberately unreadable rather than
 * tolerated: no firmware or fixture in this repo has ever sent one, so stripping a
 * prefix would be guessing at a format we have not seen.
 */
function isHexBits(value: string | null): value is string {
  if (!value) return false
  return /^[0-9a-f]+$/.test(value.trim().toLowerCase())
}

function isHexBitSet(value: string | null, bitIndex: number): boolean {
  if (!isHexBits(value) || bitIndex < 0) return false
  const normalized = value.trim().toLowerCase()
  const nibbleIndexFromRight = Math.floor(bitIndex / 4)
  const digitIndex = normalized.length - 1 - nibbleIndexFromRight
  if (digitIndex < 0) return false
  const nibble = Number.parseInt(normalized[digitIndex] ?? '', 16)
  if (!Number.isFinite(nibble)) return false
  const mask = 1 << (bitIndex % 4)
  return (nibble & mask) !== 0
}

/**
 * A tray's `remain` reading, or null when the printer is telling us it does not know.
 *
 * Firmware reports `remain: -1` for a spool it cannot measure: anything without an
 * RFID tag, which is every third-party and manually-set spool. Clamping that to `0`
 * (as this did) is not a harmless normalization: it turns "unmeasured" into "empty",
 * which reads downstream as a spool that cannot finish anything. Consumers gate the
 * percent on `trayUuid` anyway (`knownRemainGrams`), but the honest value is null.
 */
function parseRemainPercent(value: number | null): number | null {
  if (value === null || value < 0) return null
  return Math.min(100, value)
}

function parseAmsHumidityPercent(value: unknown, fallback: number | null): number | null {
  const numeric = numberOrNull(value)
  if (numeric === null) return fallback

  const rounded = Math.round(numeric)
  if (rounded < 1 || rounded > 100) return fallback
  return rounded
}

/**
 * Older AMS units report humidity as a 1-5 index. Clamp to that range and
 * round to the nearest integer; values outside the range are treated as
 * missing so the UI does not invent a "level 0" or "level 6".
 */
function clampHumidityLevel(value: number | null): number | null {
  if (value === null || !Number.isFinite(value)) return null
  const rounded = Math.round(value)
  if (rounded < 1 || rounded > 5) return null
  return rounded
}

function parseAmsTemperature(value: unknown, fallback: number | null): number | null {
  const numeric = numberOrNull(value)
  if (numeric === null) return fallback
  if (numeric < 0 || numeric > 100) return fallback
  return numeric
}

/**
 * The `tray_uuid` field is a 32-char hex string. Bambu reports an
 * all-zero UUID for empty slots and non-RFID third-party spools, so we
 * treat that as "no Bambu spool" and return `null`.
 */
function parseTrayUuid(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (trimmed === '' || /^0+$/.test(trimmed)) return null
  return trimmed.toUpperCase()
}
