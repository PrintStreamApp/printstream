/**
 * Command availability and model-capability checks before MQTT dispatch.
 *
 * Commands are accepted only when the live printer state supports the requested
 * action. The HTTP route applies these checks after parsing and authorization.
 */
import {
  PRINTER_EXTRUDER_CONTROL_MIN_TEMP_C,
  VIRTUAL_TRAY_DEPUTY_ID,
  getAmsLoadFilamentAvailability, getAmsRescanAvailability,
  getAmsBackupEditAvailability, getAmsSpoolsChangeAvailability, getAmsUnloadFilamentAvailability, getConfirmAmsFilamentExtrudedAvailability,
  getExternalSpoolLoadAvailability, getExternalSpoolUnloadAvailability,
  getIgnoreHmsErrorAvailability, getNozzleRackControlAvailability,
  getFilamentWeightEditAvailability, getNozzleRackHotendMoveAvailability, getNozzleRackHotendReadAvailability, getStopFilamentChangeAvailability,
  feedsHotendsDirectly, isSameAmsSlot, shareAmsBackupGroup,
  canUseExtruderControl, canUseMotionControl, canUsePrintSpeedControl,
  getPrinterCalibrationCapabilities, getPrinterChamberTemperatureMax,
  getPauseAvailability, getPrinterControlCapabilities, isPrinterActiveJobStage,
  supportsAmsSettingsReorder, getRetryAmsFilamentChangeAvailability,
  getResumeAvailability, getStopAvailability, printerCommandSchema,
  printerModelSchema, supportsPrinterAirductMode, validateAmsDryingStart,
  text,
  type LocalizedText,
  type PrinterActionAvailability,
  type PrinterCalibrationCapabilities
} from '@printstream/shared'
import { badRequest } from './http-error.js'
import { printerManager } from './printer-manager.js'

/**
 * The calibrations a calibrate command can request, each with the capability flag that allows it and
 * the catalog name the printer dialog already shows for it.
 */
const CALIBRATION_NAMES = [
  ['xcam', text('printer.dialogs.calibrate-micro-lidar')],
  ['bedLeveling', text('printer.dialogs.calibrate-bed-leveling')],
  ['vibration', text('printer.dialogs.calibrate-vibration')],
  ['motorNoise', text('printer.dialogs.calibrate-motor-noise')],
  ['nozzleOffset', text('printer.dialogs.calibrate-nozzle-offset')],
  ['highTempHeatbed', text('printer.dialogs.calibrate-high-temp-bed')],
  ['nozzleClumping', text('printer.dialogs.calibrate-nozzle-clumping')]
] as const satisfies ReadonlyArray<readonly [keyof PrinterCalibrationCapabilities, LocalizedText]>

/**
 * Refuses a calibrate command that asks for a calibration the printer model cannot run. The error
 * names every unsupported calibration as a list of catalog texts, so each reader sees the names in
 * their own language joined the way that language writes a list, with "is" or "are" by count.
 */
export function validateCalibrationCommand(
  model: string,
  command: Extract<ReturnType<typeof printerCommandSchema.parse>, { type: 'calibrate' }>
): void {
  const normalizedModel = printerModelSchema.safeParse(model).success ? printerModelSchema.parse(model) : 'unknown'
  const capabilities = getPrinterCalibrationCapabilities(normalizedModel)

  const unsupported = CALIBRATION_NAMES
    .filter(([flag]) => command[flag] && !capabilities[flag])
    .map(([, name]) => name)

  if (unsupported.length > 0) {
    throw badRequest(text('error.printer-commands.calibrations-not-supported', {
      count: unsupported.length,
      names: unsupported,
      model: normalizedModel
    }))
  }
}

export function validatePrinterControlCommand(
  model: string,
  status: ReturnType<typeof printerManager.getStatus>,
  command: ReturnType<typeof printerCommandSchema.parse>
): void {
  const normalizedModel = printerModelSchema.safeParse(model).success ? printerModelSchema.parse(model) : 'unknown'
  const capabilities = getPrinterControlCapabilities(normalizedModel)

  switch (command.type) {
    case 'pause':
      requirePrinterActionAvailability(getPauseAvailability(status))
      return
    case 'resume':
      requirePrinterActionAvailability(getResumeAvailability(status))
      return
    case 'ignoreHmsError':
      requirePrinterActionAvailability(getIgnoreHmsErrorAvailability(status))
      return
    case 'retryAmsFilamentChange':
      requirePrinterActionAvailability(getRetryAmsFilamentChangeAvailability(status))
      return
    case 'confirmAmsFilamentExtruded':
      requirePrinterActionAvailability(getConfirmAmsFilamentExtrudedAvailability(status))
      return
    case 'stopAmsFilamentChange':
      requirePrinterActionAvailability(getStopFilamentChangeAvailability(normalizedModel, status))
      return
    case 'stop':
      requirePrinterActionAvailability(getStopAvailability(status))
      return
    case 'light':
      requireLiveControlConnection(status, text('error.printer-commands.needs-connection.light-control'))
      if (command.node !== 'chamber' && status?.lightCapabilities[command.node] !== true) {
        throw badRequest(lightUnavailableText(command.node))
      }
      return
    case 'setAirductMode':
      requireLiveControlConnection(status, text('error.printer-commands.needs-connection.air-management'))
      if (!supportsPrinterAirductMode(normalizedModel)) {
        throw badRequest(text('error.printer-commands.does-not-support-air-management', { normalizedModel }))
      }
      return
    case 'setPrintOption':
      requireLiveControlConnection(status, text('error.printer-commands.needs-connection.printer-settings'))
      if (status?.printOptions[command.option]?.supported !== true) {
        throw badRequest(text('error.printer-commands.printer-has-not-reported-support'))
      }
      return
    case 'setPurifyAirAtPrintEnd':
      requireLiveControlConnection(status, text('error.printer-commands.needs-connection.printer-settings'))
      if (status?.printOptions.purifyAirAtPrintEnd?.supported !== true) {
        throw badRequest(text('error.printer-commands.printer-has-not-reported-support-2'))
      }
      return
    case 'setOpenDoorDetection':
      requireLiveControlConnection(status, text('error.printer-commands.needs-connection.printer-settings'))
      if (status?.printOptions.openDoorDetection?.supported !== true) {
        throw badRequest(text('error.printer-commands.printer-has-not-reported-support-3'))
      }
      // BambuStudio never sends slow-down to firmware that does not report it (`fun2` bit 27).
      if (command.mode === 'slow' && status.printOptions.openDoorDetection.slowDownSupported !== true) {
        throw badRequest(text('error.printer-commands.printer-has-not-reported-support-3'))
      }
      return
    case 'setSmartNozzleBlobDetection':
      requireLiveControlConnection(status, text('error.printer-commands.needs-connection.printer-settings'))
      if (status?.printOptions.smartNozzleBlobDetection?.supported !== true) {
        throw badRequest(text('error.printer-commands.printer-has-not-reported-support-4'))
      }
      return
    case 'setCameraResolution':
      requireLiveControlConnection(status, text('error.printer-commands.needs-connection.camera-settings'))
      if (
        status?.printOptions.cameraResolution?.supported !== true
        || !status.printOptions.cameraResolution.available.includes(command.resolution)
      ) {
        throw badRequest(text('error.printer-commands.printer-has-not-reported-camera'))
      }
      return
    case 'controlNozzleRack':
      requirePrinterActionAvailability(getNozzleRackControlAvailability(status, command.action))
      return
    // Moves the toolhead and the rack: refused unless the printer reports every state it relies on.
    case 'moveNozzleRackHotend':
      requirePrinterActionAvailability(getNozzleRackHotendMoveAvailability(status, command.action, command.address))
      return
    case 'rereadNozzleRackHotend':
      requirePrinterActionAvailability(getNozzleRackHotendReadAvailability(status, command.address))
      return
    case 'setFilamentWeight':
      requirePrinterActionAvailability(getFilamentWeightEditAvailability(normalizedModel, status, command))
      return
    case 'setNozzleTemperature':
      requireLiveControlConnection(status, text('error.printer-commands.needs-connection.temperature-control'))
      if (!capabilities.nozzleTemperature) throw badRequest(text('error.printer-commands.does-not-support-nozzle-temperature', { normalizedModel }))
      if (command.extruderId > 0 && !capabilities.dualNozzles) {
        throw badRequest(text('error.printer-commands.printer-only-has-one-controllable'))
      }
      return
    case 'setBedTemperature':
      requireLiveControlConnection(status, text('error.printer-commands.needs-connection.temperature-control'))
      if (!capabilities.bedTemperature) throw badRequest(text('error.printer-commands.does-not-support-bed-temperature', { normalizedModel }))
      return
    case 'setChamberTemperature': {
      requireLiveControlConnection(status, text('error.printer-commands.needs-connection.temperature-control'))
      if (!capabilities.chamberTemperature) {
        throw badRequest(text('error.printer-commands.does-not-support-chamber-temperature', { normalizedModel }))
      }
      const chamberTargetMax = getPrinterChamberTemperatureMax(normalizedModel)
      if (command.target > chamberTargetMax) {
        throw badRequest(text('error.printer-commands.chamber-temperature-must-c-lower', { normalizedModel, chamberTargetMax }))
      }
      return
    }
    case 'setFanSpeed':
      requireLiveControlConnection(status, text('error.printer-commands.needs-connection.fan-control'))
      if (command.fan === 'aux' && !capabilities.auxFan) {
        throw badRequest(text('error.printer-commands.does-not-support-auxiliary-fan', { normalizedModel }))
      }
      if (command.fan === 'chamber' && !capabilities.chamberFan) {
        throw badRequest(text('error.printer-commands.does-not-support-chamber-fan', { normalizedModel }))
      }
      if (command.fan === 'part' && !capabilities.partFan) {
        throw badRequest(text('error.printer-commands.does-not-support-part-fan', { normalizedModel }))
      }
      return
    case 'setPrintSpeed':
      requireLiveControlConnection(status, text('error.printer-commands.needs-connection.print-speed-control'))
      if (!capabilities.printSpeed) throw badRequest(text('error.printer-commands.does-not-support-print-speed', { normalizedModel }))
      if (!canUsePrintSpeedControl(status)) {
        throw badRequest(text('error.printer-commands.print-speed-can-only-changed'))
      }
      return
    case 'moveAxis':
    case 'homeAxes':
      requireLiveControlConnection(status, text('error.printer-commands.needs-connection.motion-control'))
      if (!capabilities.motion) throw badRequest(text('error.printer-commands.does-not-support-motion-control', { normalizedModel }))
      if (!canUseMotionControl(status)) {
        throw badRequest(text('error.printer-commands.motion-control-only-available-while'))
      }
      return
    case 'extrudeFilament':
      requireLiveControlConnection(status, text('error.printer-commands.needs-connection.extruder-control'))
      if (!capabilities.extruderControl) throw badRequest(text('error.printer-commands.does-not-support-extruder-control', { normalizedModel }))
      if (command.extruderId > 0 && !capabilities.dualNozzles) {
        throw badRequest(text('error.printer-commands.printer-only-has-one-controllable'))
      }
      if (!canUseExtruderControl(status, command.extruderId)) {
        throw badRequest(text('error.printer-commands.extruder-control-requires-idle-printer', { minTemperature: PRINTER_EXTRUDER_CONTROL_MIN_TEMP_C }))
      }
      return
    case 'selectAmsPressureAdvanceProfile':
    case 'createAmsPressureAdvanceProfile':
    case 'deleteAmsPressureAdvanceProfile':
    case 'setAmsKValue':
      requireLiveControlConnection(status, text('error.printer-commands.needs-connection.pressure-advance-control'))
      return
    case 'startAmsDrying': {
      requireLiveControlConnection(status, text('error.printer-commands.needs-connection.ams-drying'))
      const unit = status?.ams.find((entry) => entry.unitId === command.amsId)
      if (!unit) throw badRequest(text('error.printer-commands.ams-unit-not-found-printer'))
      const rejection = validateAmsDryingStart(unit, command)
      if (rejection) throw badRequest(rejection)
      return
    }
    case 'addAmsBackup':
      requirePrinterActionAvailability(getAmsBackupEditAvailability(status))
      // The protocol writes "behind itself" for leaving a chain, so this pair would unlink the spool.
      if (isSameAmsSlot(command.main, command.backup) || shareAmsBackupGroup(status, command.main, command.backup)) {
        throw badRequest(text('error.printer-commands.already-backup'))
      }
      return
    case 'removeAmsBackup':
      requirePrinterActionAvailability(getAmsBackupEditAvailability(status))
      return
    case 'moveAmsBackup':
      requirePrinterActionAvailability(getAmsBackupEditAvailability(status))
      // A pair from two groups would move the spool to the other one, and a spool behind itself leaves its group.
      if (isSameAmsSlot(command.spool, command.member) || !shareAmsBackupGroup(status, command.spool, command.member)) {
        throw badRequest(text('error.printer-commands.backup-groups-changed'))
      }
      return
    case 'resetAmsBackups':
      requirePrinterActionAvailability(getAmsBackupEditAvailability(status))
      if (!status?.amsSettings.backupGroups?.some((group) => group.id === command.groupId)) {
        throw badRequest(text('error.printer-commands.backup-groups-changed'))
      }
      return
    case 'changeAmsSpools':
      requirePrinterActionAvailability(getAmsSpoolsChangeAvailability(status, command.action, command.slots))
      return
    case 'rescanAmsSlot':
      requirePrinterActionAvailability(getAmsRescanAvailability(status, command.amsId, command.slotId))
      return
    case 'loadAmsFilament':
      requirePrinterActionAvailability(getAmsLoadFilamentAvailability(status, command.amsId, command.slotId))
      return
    case 'unloadAmsFilament':
      requirePrinterActionAvailability(getAmsUnloadFilamentAvailability(status, command.amsId, command.slotId))
      return
    case 'setExternalSpool':
    case 'resetExternalSpool':
      requireReportedExternalHolder(status, command.amsId)
      return
    case 'loadExternalSpool':
      requirePrinterActionAvailability(getExternalSpoolLoadAvailability(status, command.amsId))
      return
    case 'unloadExternalSpool':
      requirePrinterActionAvailability(getExternalSpoolUnloadAvailability(status, command.amsId))
      return
    case 'switchAmsFirmware':
      throw badRequest(
        text('error.printer-commands.ams-type-switching-unavailable-until')
      )
    case 'resetAmsOrder':
      requireLiveControlConnection(status, text('error.printer-commands.needs-connection.ams-order'))
      if (!supportsAmsSettingsReorder(normalizedModel)) {
        throw badRequest(text('error.printer-commands.printer-does-not-support-arranging'))
      }
      if (isPrinterActiveJobStage(status?.stage)) {
        throw badRequest(text('error.printer-commands.finish-stop-print-before-resetting'))
      }
      return
    default:
      return
  }
}

/**
 * Refuses to write to an external spool holder the printer does not have. Holders below 254 exist only
 * on a nozzle rack, and there each one belongs to a hotend, so the printer has to report it. The two
 * classic ids are accepted unchecked on every other printer, as they always were: a single-nozzle
 * printer stores its one spool as 255 and older clients still write to 254.
 */
function requireReportedExternalHolder(status: ReturnType<typeof printerManager.getStatus>, amsId: number): void {
  const isRackHolder = amsId < VIRTUAL_TRAY_DEPUTY_ID || (status !== undefined && feedsHotendsDirectly(status))
  if (!isRackHolder || status?.externalSpools.some((spool) => spool.amsId === amsId)) return
  throw badRequest(text('printer.action-blocked.selected-external-spool-unavailable'))
}

function requirePrinterActionAvailability(result: PrinterActionAvailability): void {
  if (!result.allowed) throw badRequest(result.reason ?? text('error.printer-commands.command-not-currently-available'))
}

/**
 * Refuses a control command while the printer is offline.
 *
 * @param refusal the whole sentence naming the control ("Light control is only available while the
 *   printer is connected."): one catalog key per control, because a label inserted into a shared
 *   sentence cannot be capitalized or placed the way each language needs.
 */
export function requireLiveControlConnection(status: ReturnType<typeof printerManager.getStatus>, refusal: LocalizedText): void {
  if (status?.online !== true) {
    throw badRequest(refusal)
  }
}

/** The refusal for a light this printer does not have, one sentence per light. */
function lightUnavailableText(node: Extract<ReturnType<typeof printerCommandSchema.parse>, { type: 'light' }>['node']): LocalizedText {
  switch (node) {
    case 'chamber':
      return text('error.printer-commands.light-unavailable.chamber')
    case 'heatbed':
      return text('error.printer-commands.light-unavailable.heatbed')
  }
}
