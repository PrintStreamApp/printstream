/**
 * Translation of high-level printer commands into Bambu MQTT payloads.
 *
 * `commandToMqttPayloads` is the single place that maps a validated
 * `printerCommandSchema` command into the concrete `print`/`system`/`xcam`
 * MQTT messages a Bambu printer understands, branching on printer model and
 * the live status' reported command transport (new vs. legacy gcode paths).
 * The `POST /api/printers/:id/command` route validates and gates the command,
 * then publishes whatever payloads this returns.
 *
 * The new-vs-legacy branch is per-printer, not per-model: each control reads a
 * `status.commandTransport.*` capability flag (derived from what the live
 * status reports the firmware supports) and emits the structured native `print`
 * command when available, else falls back to a raw `gcode_line`. So the same
 * model can take either path depending on its firmware. Where the legacy
 * fallback moves an axis, motion direction depends on the motion system (see
 * `legacyMotionDistance`).
 *
 * `resolvePressureAdvanceCommandContext` is also consumed by the
 * pressure-advance-profiles route, so it is exported alongside the translator.
 */
import {
  addAmsBackupPayload,
  moveAmsBackupPayload,
  changeAmsSpoolsPayload,
  moveNozzleRackHotendPayload,
  rereadNozzleRackHotendPayload,
  removeAmsBackupPayload,
  resetAmsBackupsPayload,
  setFilamentWeightPayload
} from './ams-spool-command-payloads.js'
import {
  feedsHotendsDirectly,
  isExternalTrayIndex,
  isRackAmsUnitId,
  rackHotendFedByTray,
  AMS_HT_TRAY_INDEX_MIN,
  amsDryingTarget,
  amsTrayIndex,
  amsUnitRotatesSpoolsWhileDrying,
  getPrinterControlCapabilities,
  printerCommandSchema,
  printerModelSchema,
  supportsPrinterSecondaryChamberLight,
  usesCoreXyMotionSystem,
  type Printer,
  type PrinterNozzleDiameterSelection,
  type PrinterNozzleFlow,
  text
} from '@printstream/shared'
import { badRequest } from './http-error.js'
import { pressureAdvanceNozzleId } from './nozzle-type-code.js'
import { printerManager } from './printer-manager.js'
import { calibrationOption } from './printer-calibration.js'

/** The coefficient of a K value typed by hand. Only an automatic calibration measures one. */
const DEFAULT_PRESSURE_ADVANCE_N_COEF = 1.4
const VIRTUAL_TRAY_SETTING_ID = 254

/**
 * The `tray_id` of a filament-setting command for an external spool. BambuStudio sends 254 for both
 * classic holders and the slot (0) for a nozzle rack's other ones; `ams_id` names the spool.
 */
function externalSpoolSettingTrayId(amsId: number): number {
  return amsId >= VIRTUAL_TRAY_SETTING_ID ? VIRTUAL_TRAY_SETTING_ID : 0
}
const VIRTUAL_TRAY_UNLOAD_TARGET = 255

type LiveStatus = ReturnType<typeof printerManager.getStatus>

/** Whether the command goes to a printer with a hotend per slot (H3C, P3C). */
function isOnDirectRack(status: LiveStatus): boolean {
  return status !== undefined && feedsHotendsDirectly(status)
}

/**
 * The `slot_id` of a single unload. 255 asks for whatever sits in the toolhead.
 *
 * On a direct-feed rack every hotend keeps its own filament, so the slot has to be named, as
 * `255 - slot`. That is what BambuStudio sends from the two places its user can unload one slot there,
 * for the built-in AMS and an attached one alike (`s_command_unload_filament` in `PageFilament.cpp`,
 * `command_unload_slot` in `ConnectedSlots/ViewModelActions.cpp`). Its classic AMS panel still sends
 * 255, and is hidden whenever the rack feeds directly (`StatusPanel`, `IsDirectConnectedRack`).
 */
function unloadSlotId(status: LiveStatus, slotId: number): number {
  return isOnDirectRack(status) ? VIRTUAL_TRAY_UNLOAD_TARGET - slotId : VIRTUAL_TRAY_UNLOAD_TARGET
}

/**
 * The `extruder_id` of a load or unload. A direct-feed rack has one extruder, which BambuStudio always
 * names; elsewhere it goes out only when the command carries one.
 */
function spoolChangeExtruder(status: LiveStatus, extruderId: number | undefined): { extruder_id?: number } {
  if (isOnDirectRack(status)) return { extruder_id: 0 }
  return extruderId != null ? { extruder_id: extruderId } : {}
}

/**
 * The `slot_id` of a slot's filament setting, only where a nozzle rack may need it. BambuStudio sends
 * it beside `tray_id` to every printer; older ones have always been sent `tray_id` alone and keep that.
 */
function rackSlotSettingId(status: LiveStatus, amsId: number, slotId: number): { slot_id?: number } {
  return isRackAmsUnitId(amsId) || isOnDirectRack(status) ? { slot_id: slotId } : {}
}

function resolveAmsChangeFilamentTarget(amsId: number, slotId: number): number {
  if (amsId < 16) {
    const trayId = amsId * 4 + slotId
    return trayId === 0 ? amsId : trayId
  }
  return amsId
}

/**
 * Global `tray_id` for an AMS slot in a `print` command, resolving the unit's
 * AMS generation from live status so AMS HT (N3S, ids 128-152) units get their
 * id-as-tray-index numbering instead of `amsId * 4 + slotId`. Falls back to the
 * id band when the unit isn't in status yet. See `amsTrayIndex` for the rules.
 */
function resolveCommandTrayId(
  status: ReturnType<typeof printerManager.getStatus>,
  amsId: number,
  slotId: number
): number {
  const unitType = status?.ams.find((unit) => unit.unitId === amsId)?.type
    ?? (amsId >= AMS_HT_TRAY_INDEX_MIN ? 'ams-ht' : 'ams')
  return amsTrayIndex(unitType, amsId, slotId)
}

/**
 * The MQTT payloads for one validated command.
 *
 * @param savedNozzleDiameters The sizes saved on the printer, used for a pressure-advance profile when
 *   the live status names none.
 */
export function commandToMqttPayloads(
  model: string,
  command: ReturnType<typeof printerCommandSchema.parse>,
  status: ReturnType<typeof printerManager.getStatus>,
  savedNozzleDiameters: readonly PrinterNozzleDiameterSelection[] = []
): Record<string, unknown>[] {
  const normalizedModel = printerModelSchema.safeParse(model).success ? printerModelSchema.parse(model) : 'unknown'

  switch (command.type) {
    case 'pause':
      return [{ print: { command: 'pause' } }]
    case 'resume':
      if (status?.deviceError != null) {
        const parsedError = Number.parseInt(status.deviceError.code, 16)
        if (status.jobId && Number.isFinite(parsedError)) {
          return [{
            print: {
              command: 'resume',
              err: String(parsedError),
              param: 'reserve',
              job_id: status.jobId
            }
          }]
        }
        return [
          { print: { command: 'clean_print_error' } },
          { print: { command: 'resume' } }
        ]
      }
      return [{ print: { command: 'resume' } }]
    case 'ignoreHmsError': {
      const parsedError = status?.deviceError ? Number.parseInt(status.deviceError.code, 16) : Number.NaN
      if (status?.jobId && Number.isFinite(parsedError)) {
        return [{
          print: {
            command: 'ignore',
            err: String(parsedError),
            param: 'reserve',
            job_id: status.jobId
          }
        }]
      }
      throw badRequest(text('error.printer-commands.printer-warning-could-not-ignored'))
    }
    case 'retryAmsFilamentChange':
      return [{ print: { command: 'ams_control', param: 'resume' } }]
    case 'confirmAmsFilamentExtruded':
      return [{ print: { command: 'ams_control', param: 'done' } }]
    case 'stopAmsFilamentChange':
      return [{ print: { command: 'ams_control', param: 'abort' } }]
    case 'stop':
      return [{ print: { command: 'stop' } }]
    case 'light':
      return buildLightCommandPayloads(normalizedModel, command)
    case 'setAirductMode':
      return [{
        print: {
          command: 'set_airduct',
          modeId: command.mode === 'cooling' ? 0 : 1,
          submode: -1
        }
      }]
    case 'setPrintOption':
      return [printOptionToMqttPayload(command)]
    case 'setPurifyAirAtPrintEnd':
      return [{
        print: {
          command: 'print_option',
          air_purification: command.mode === 'internal' ? 1 : command.mode === 'exhaust' ? 2 : 0
        }
      }]
    case 'setOpenDoorDetection':
      return [{
        system: {
          command: 'set_door_stat',
          config: DOOR_DETECTION_WIRE_VALUE[command.mode]
        }
      }]
    case 'setSmartNozzleBlobDetection':
      return [{
        print: {
          command: 'print_option',
          nozzle_blob_detect_v2: command.mode === 'on' ? 1 : command.mode === 'auto' ? 2 : 0
        }
      }]
    case 'setCameraResolution':
      return [{ camera: { command: 'ipcam_resolution_set', resolution: command.resolution } }]
    case 'controlNozzleRack':
      return [nozzleRackControlPayload(command.action)]
    case 'moveNozzleRackHotend':
      return [moveNozzleRackHotendPayload(command.action, command.address)]
    case 'rereadNozzleRackHotend':
      return [rereadNozzleRackHotendPayload(command.address)]
    case 'setFilamentWeight':
      return [setFilamentWeightPayload(command)]
    case 'refresh':
      return [
        { info: { command: 'get_version' } },
        { pushing: { command: 'pushall' } }
      ]
    case 'setNozzleTemperature':
      return getPrinterControlCapabilities(normalizedModel).dualNozzles
        ? [{
            print: {
              command: 'set_nozzle_temp',
              extruder_index: command.extruderId,
              target_temp: command.target
            }
          }]
        : [{
            print: {
              command: 'gcode_line',
              param: `M104 S${command.target}\n`
            }
          }]
    case 'setBedTemperature':
      return [bedTemperaturePayload(command.target, status)]
    case 'setChamberTemperature':
      return [{
        print: {
          command: 'set_ctt',
          ctt_val: command.target
        }
      }]
    case 'setFanSpeed':
      return [fanSpeedPayload(command.fan, command.percent, status)]
    case 'setPrintSpeed':
      return [{
        print: {
          command: 'print_speed',
          param: String(command.level)
        }
      }]
    case 'moveAxis':
      return [motionPayload(command.axis, command.distanceMm, normalizedModel, status)]
    case 'homeAxes':
      return [homingPayload(status)]
    case 'extrudeFilament':
      return [{
        print: {
          command: 'set_extrusion_length',
          extruder_index: command.extruderId,
          length: command.distanceMm
        }
      }]
    case 'setAmsUserSettings':
      return [{
        print: {
          command: 'ams_user_setting',
          ams_id: -1,
          startup_read_option: command.startupReadOption,
          tray_read_option: command.trayReadOption,
          calibrate_remain_flag: command.calibrateRemainFlag
        }
      }]
    case 'setAmsFilamentBackup':
      return [{
        print: {
          command: 'print_option',
          auto_switch_filament: command.enabled
        }
      }]
    case 'addAmsBackup':
      return [addAmsBackupPayload(status, command.main, command.backup)]
    case 'removeAmsBackup':
      return [removeAmsBackupPayload(command.spool)]
    case 'moveAmsBackup':
      return [moveAmsBackupPayload(command.spool, command.member, command.asFirst)]
    case 'resetAmsBackups':
      return [resetAmsBackupsPayload(command.groupId)]
    case 'changeAmsSpools': {
      const [only, ...others] = command.slots
      if (!only || others.length > 0) return [changeAmsSpoolsPayload(command.action, command.slots)]
      if (isExternalTrayIndex(only.amsId)) {
        const type = command.action === 'load' ? 'loadExternalSpool' as const : 'unloadExternalSpool' as const
        return commandToMqttPayloads(model, { type, amsId: only.amsId, nozzleTemp: 210 }, status)
      }
      // BambuStudio sends a lone slot with the ordinary command too, at this temperature. Its batch list
      // then unloads with slot id 255; we name the slot, as its per-slot buttons do (`unloadSlotId`).
      const type = command.action === 'load' ? 'loadAmsFilament' as const : 'unloadAmsFilament' as const
      return commandToMqttPayloads(model, { type, ...only, nozzleTemp: 210 }, status)
    }
    // The one payload here under a top-level key other than `print`. `stampSequenceId` walks every
    // top-level object, so this is stamped like any other; do not "normalize" it under `print`,
    // where the firmware does not look for it.
    case 'switchAmsFirmware':
      return [{
        upgrade: {
          command: 'mc_for_ams_firmware_upgrade',
          // BambuStudio hardcodes 1 to mean "Studio asked for this"; the firmware uses it to tell
          // an app-initiated switch from a screen-initiated one.
          src_id: 1,
          id: command.firmwareId
        }
      }]
    case 'resetAmsOrder':
      return [{
        print: {
          command: 'ams_reset'
        }
      }]
    case 'startAmsDrying': {
      const unit = status?.ams.find((entry) => entry.unitId === command.amsId)
      return [{
        print: {
          command: 'ams_filament_drying',
          ams_id: command.amsId,
          ...amsDryingStartTarget(unit),
          mode: 1,
          filament: command.filamentType,
          temp: command.temperature,
          duration: command.durationHours,
          humidity: 0,
          // Decided from the live unit, never the request: a unit that cannot pull filament back
          // must not be asked to turn its spools, whatever a client sends.
          rotate_tray: command.rotateTray && (unit ? amsUnitRotatesSpoolsWhileDrying(unit.type) : true),
          cooling_temp: command.coolingTemp,
          close_power_conflict: command.closePowerConflict
        }
      }]
    }
    case 'stopAmsDrying':
      return [{
        print: {
          command: 'ams_filament_drying',
          ams_id: command.amsId,
          ...(isDriedByModule(status, command.amsId) ? { is_ht: 1 } : {}),
          mode: 0,
          filament: '',
          temp: 0,
          duration: 0,
          humidity: 0,
          rotate_tray: false,
          cooling_temp: 0,
          close_power_conflict: false
        }
      }]
    case 'rescanAmsSlot':
      return [{
        print: {
          command: 'ams_get_rfid',
          ams_id: command.amsId,
          slot_id: command.slotId
        }
      }]
    case 'calibrate': {
      const option = calibrationOption(command)
      if (option === 0) throw badRequest(text('error.printer-commands.at-least-one-calibration-option'))
      return []
    }
    case 'clearHmsErrors':
      // Bambu firmware acknowledges HMS popups via `clean_print_error`.
      // The numeric `print_error` field, when present, scopes the clear
      // to a single code; without it the firmware clears whichever
      // error is currently displayed. We pass the dotted HMS code as
      // text since firmwares vary and unknown fields are ignored.
      return command.code
        ? [{ print: { command: 'clean_print_error', print_error: command.code } }]
        : [{ print: { command: 'clean_print_error' } }]
    case 'skipObjects':
      return [{ print: { command: 'skip_objects', obj_list: command.objectIds } }]
    case 'setAmsSlot':
      return [{
        print: {
          command: 'ams_filament_setting',
          ams_id: command.amsId,
          ...rackSlotSettingId(status, command.amsId, command.slotId),
          tray_id: command.slotId,
          tray_info_idx: command.trayInfoIdx,
          tray_color: command.trayColor.toUpperCase(),
          tray_type: command.trayType,
          nozzle_temp_min: command.nozzleTempMin,
          nozzle_temp_max: command.nozzleTempMax,
          setting_id: ''
        }
      }]
    case 'resetAmsSlot':
      return [{
        print: {
          command: 'ams_filament_setting',
          ams_id: command.amsId,
          ...rackSlotSettingId(status, command.amsId, command.slotId),
          tray_id: command.slotId,
          tray_info_idx: '',
          tray_type: '',
          tray_sub_brands: '',
          tray_color: '00000000',
          nozzle_temp_min: 0,
          nozzle_temp_max: 0,
          setting_id: ''
        }
      }]
    case 'loadAmsFilament':
      return [{
        print: {
          command: 'ams_change_filament',
          curr_temp: command.currentNozzleTemp ?? command.nozzleTemp,
          tar_temp: command.nozzleTemp,
          ams_id: command.amsId,
          target: resolveAmsChangeFilamentTarget(command.amsId, command.slotId),
          slot_id: command.slotId,
          ...spoolChangeExtruder(status, command.extruderId)
        }
      }]
    case 'unloadAmsFilament':
      return [{
        print: {
          command: 'ams_change_filament',
          curr_temp: command.nozzleTemp,
          tar_temp: command.nozzleTemp,
          ams_id: command.amsId,
          target: VIRTUAL_TRAY_UNLOAD_TARGET,
          slot_id: unloadSlotId(status, command.slotId),
          ...spoolChangeExtruder(status, command.extruderId)
        }
      }]
    case 'setExternalSpool':
      return [{
        print: {
          command: 'ams_filament_setting',
          ams_id: command.amsId,
          // Virtual spools still use slot 0. `tray_id` remains the firmware's shared
          // virtual-tray marker, rather than identifying which of the two spools this is.
          slot_id: 0,
          tray_id: externalSpoolSettingTrayId(command.amsId),
          tray_info_idx: command.trayInfoIdx,
          tray_color: command.trayColor.toUpperCase(),
          tray_type: command.trayType,
          nozzle_temp_min: command.nozzleTempMin,
          nozzle_temp_max: command.nozzleTempMax,
          setting_id: ''
        }
      }]
    case 'resetExternalSpool':
      return [{
        print: {
          command: 'ams_filament_setting',
          ams_id: command.amsId,
          slot_id: 0,
          tray_id: externalSpoolSettingTrayId(command.amsId),
          tray_info_idx: '',
          tray_type: '',
          tray_sub_brands: '',
          tray_color: '00000000',
          nozzle_temp_min: 0,
          nozzle_temp_max: 0,
          setting_id: ''
        }
      }]
    case 'loadExternalSpool':
      return [{
        print: {
          command: 'ams_change_filament',
          curr_temp: command.currentNozzleTemp ?? command.nozzleTemp,
          tar_temp: command.nozzleTemp,
          ams_id: command.amsId,
          target: command.amsId,
          slot_id: 0,
          ...spoolChangeExtruder(status, command.extruderId)
        }
      }]
    case 'unloadExternalSpool':
      return [{
        print: {
          command: 'ams_change_filament',
          curr_temp: command.nozzleTemp,
          tar_temp: command.nozzleTemp,
          ams_id: command.amsId,
          target: VIRTUAL_TRAY_UNLOAD_TARGET,
          slot_id: VIRTUAL_TRAY_UNLOAD_TARGET,
          ...spoolChangeExtruder(status, command.extruderId)
        }
      }]
    case 'selectAmsPressureAdvanceProfile': {
      const context = resolvePressureAdvanceCommandContext(status, command.amsId, command.slotId, { savedNozzleDiameters, requestedDiameter: command.nozzleDiameter })
      return [{
        print: {
          command: 'extrusion_cali_sel',
          tray_id: resolveCommandTrayId(status, command.amsId, command.slotId),
          ams_id: command.amsId,
          slot_id: command.slotId,
          cali_idx: command.caliIdx,
          filament_id: command.filamentId,
          extruder_id: context.extruderId,
          nozzle_id: pressureAdvanceNozzleId(context.nozzleFlow, context.nozzleDiameter),
          ...context.hotendPosition,
          nozzle_diameter: context.nozzleDiameter
        }
      }]
    }
    case 'createAmsPressureAdvanceProfile': {
      const context = resolvePressureAdvanceCommandContext(status, command.amsId, command.slotId, { savedNozzleDiameters, requestedDiameter: command.nozzleDiameter })
      // The slot's own nozzle, whatever the command names: the profile is looked up there afterwards,
      // and BambuStudio's new-profile dialog starts on the fitted size too (`CaliHistoryDialog.cpp`). A client that
      // names 0.4 mm by default would otherwise file it where it is neither found nor used.
      const { extruderId, nozzleDiameter } = context
      return [{
        print: {
          command: 'extrusion_cali_set',
          nozzle_diameter: nozzleDiameter,
          filaments: [
            {
              tray_id: resolveCommandTrayId(status, command.amsId, command.slotId),
              ams_id: command.amsId,
              slot_id: command.slotId,
              // Naming a stored profile overwrites it in place, as Bambu Studio's Edit does.
              ...(command.replaces ? { cali_idx: command.replaces.caliIdx } : {}),
              extruder_id: extruderId,
              filament_id: command.filamentId,
              setting_id: command.settingId,
              name: command.profileName,
              k_value: command.kValue.toFixed(6),
              n_coef: (command.replaces?.nCoef ?? DEFAULT_PRESSURE_ADVANCE_N_COEF).toFixed(6),
              nozzle_id: command.replaces?.nozzleId ?? pressureAdvanceNozzleId(context.nozzleFlow, nozzleDiameter),
              nozzle_diameter: nozzleDiameter,
              ...context.hotendPosition
            }
          ]
        }
      }]
    }
    case 'deleteAmsPressureAdvanceProfile': {
      const context = resolvePressureAdvanceCommandContext(status, command.amsId, command.slotId, { savedNozzleDiameters, requestedDiameter: command.nozzleDiameter })
      return [{
        print: {
          command: 'extrusion_cali_del',
          extruder_id: context.extruderId,
          // The profile's own id, as BambuStudio sends: earlier versions filed some under another name.
          nozzle_id: command.nozzleId ?? pressureAdvanceNozzleId(context.nozzleFlow, context.nozzleDiameter),
          filament_id: command.filamentId,
          cali_idx: command.caliIdx,
          ...context.hotendPosition,
          nozzle_diameter: context.nozzleDiameter
        }
      }]
    }
    case 'setAmsKValue': {
      // BambuStudio saves manual PA entries with a direct `tray_id`/`k_value`
      // payload rather than the `filaments[]` structure.
      return [{
        print: {
          command: 'extrusion_cali_set',
          tray_id: resolveCommandTrayId(status, command.amsId, command.slotId),
          k_value: command.kValue.toFixed(6),
          n_coef: DEFAULT_PRESSURE_ADVANCE_N_COEF.toFixed(6)
        }
      }]
    }
    default:
      return []
  }
}

function printOptionToMqttPayload(
  command: Extract<ReturnType<typeof printerCommandSchema.parse>, { type: 'setPrintOption' }>
): Record<string, unknown> {
  switch (command.option) {
    case 'aiMonitoring':
      return xcamPrintOptionPayload('printing_monitor', command.enabled, command.sensitivity ?? 'medium')
    case 'spaghettiDetection':
      return xcamPrintOptionPayload('spaghetti_detector', command.enabled, requireDetectionSensitivity(command))
    case 'purgeChutePileupDetection':
      return xcamPrintOptionPayload('pileup_detector', command.enabled, requireDetectionSensitivity(command))
    case 'nozzleClumpingDetection':
      return xcamPrintOptionPayload('clump_detector', command.enabled, requireDetectionSensitivity(command))
    case 'airPrintingDetection':
      return xcamPrintOptionPayload('airprint_detector', command.enabled, requireDetectionSensitivity(command))
    case 'firstLayerInspection':
      return xcamPrintOptionPayload('first_layer_inspector', command.enabled)
    case 'autoRecovery':
      return {
        print: {
          command: 'print_option',
          option: command.enabled ? 1 : 0,
          auto_recovery: command.enabled
        }
      }
    case 'promptSound':
      return {
        print: {
          command: 'print_option',
          sound_enable: command.enabled
        }
      }
    case 'filamentTangleDetection':
      return {
        print: {
          command: 'print_option',
          filament_tangle_detect: command.enabled
        }
      }
    case 'foreignObjectDetection':
      return xcamPrintOptionPayload('fod_check', command.enabled)
    case 'printedPartDisplacementDetection':
      return xcamPrintOptionPayload('model_movement_check', command.enabled)
    case 'buildPlateTypeDetection':
      return xcamPrintOptionPayload('buildplate_marker_detector', command.enabled)
    case 'buildPlateAlignmentDetection':
      return xcamPrintOptionPayload('plate_offset_switch', command.enabled)
    case 'idleHeatingProtection':
      return { print: { command: 'set_against_continued_heating_mode', enable: command.enabled } }
    case 'printStatusSnapshot':
      return { camera: { command: 'ipcam_cap_pic_set', control: command.enabled ? 'enable' : 'disable' } }
    case 'storeSentFilesOnExternalStorage':
      return { system: { command: 'print_cache_set', config: command.enabled } }
    case 'cameraAutoRecord':
      return { camera: { command: 'ipcam_record_set', control: command.enabled ? 'enable' : 'disable' } }
    case 'sensorAirPrintingDetection':
      // Not `air_print_detect`, the older AMS-side switch BambuStudio sends from a neighbouring
      // checkbox: this is the option reported in `fun2` bit 32 and `cfg` bit 41.
      return { print: { command: 'print_option', air_printing_detection: command.enabled } }
  }
}

const DOOR_DETECTION_WIRE_VALUE = { off: 0, notify: 1, pause: 2, slow: 3 } as const

type CommandAmsUnit = NonNullable<ReturnType<typeof printerManager.getStatus>>['ams'][number]

/**
 * The part of a start-drying command that says WHAT to dry, beyond the unit id.
 *
 * BambuStudio 2.9 sends `zone_id` on every start, 0 for a unit that reports no zones
 * (`DevDryer::CtrlStartDrying`). We send it only for a unit that reports zones, or for the P3C's
 * drying module: nobody has seen what AMS 2 Pro or AMS HT firmware from before zones existed does
 * with the extra field, and those units dry correctly without it today. The module is always zone 0
 * and is marked with `is_ht` (`DevDryer::FillCommandTarget`).
 */
function amsDryingStartTarget(unit: CommandAmsUnit | undefined): Record<string, number> {
  const target = unit ? amsDryingTarget(unit) : null
  if (target?.kind === 'module') return { zone_id: 0, is_ht: 1 }
  if (target?.kind === 'zone' && target.zoneId != null) return { zone_id: target.zoneId }
  return {}
}

/** Whether the P3C's drying module, rather than the AMS itself, dries this unit. */
function isDriedByModule(status: ReturnType<typeof printerManager.getStatus>, amsId: number): boolean {
  const unit = status?.ams.find((entry) => entry.unitId === amsId)
  return unit?.dryingModule != null
}

/**
 * A rack maintenance command. The H2C's "raise row A/B" and a direct-feed rack's "raise/lower" are
 * the same two wire actions, meaning different movements. The re-read carries the mode BambuStudio
 * 2.9 sends to every rack, whatever its model or firmware (`DevNozzleRack::CtrlRackReadAll`).
 */
function nozzleRackControlPayload(
  action: 'home' | 'raiseA' | 'raiseB' | 'raise' | 'lower' | 'refreshAll'
): Record<string, unknown> {
  if (action === 'refreshAll') {
    return { print: { command: 'holder_nozzle_refresh', id: 0xff, mode: 1 } }
  }
  const wireAction = { home: 0, raiseA: 1, raise: 1, raiseB: 2, lower: 2 }[action]
  return {
    print: {
      command: 'nozzle_holder_ctrl',
      action: wireAction
    }
  }
}

function xcamPrintOptionPayload(
  moduleName: string,
  enabled: boolean,
  sensitivity?: 'never_halt' | 'low' | 'medium' | 'high'
): Record<string, unknown> {
  return {
    xcam: {
      command: 'xcam_control_set',
      module_name: moduleName,
      control: enabled,
      enable: enabled,
      print_halt: sensitivity === 'never_halt' ? false : true,
      ...(sensitivity ? { halt_print_sensitivity: sensitivity } : {})
    }
  }
}

function requireDetectionSensitivity(
  command: Extract<ReturnType<typeof printerCommandSchema.parse>, { type: 'setPrintOption' }>
): 'low' | 'medium' | 'high' {
  if (!command.sensitivity || command.sensitivity === 'never_halt') {
    throw badRequest(text('error.printer-commands.requires-sensitivity-low-medium-high', { option: command.option }))
  }
  return command.sensitivity
}

/** The nozzle a slot's pressure-advance profiles belong to. */
export interface PressureAdvanceCommandContext {
  extruderId: number
  nozzleDiameter: string
  /** Null when the printer does not say. */
  nozzleFlow: PrinterNozzleFlow | null
  /** Only on a direct-feed rack, when the hotend's position is known. */
  hotendPosition?: PressureAdvanceHotendPosition
  /** Only on a direct-feed rack: whether that hotend is on the toolhead right now. */
  hotendMounted?: boolean
}

/** Where a nozzle's size comes from when the live status does not name it. */
interface NozzleSizeFallbacks {
  /** The sizes saved on the printer. */
  savedNozzleDiameters?: readonly PrinterNozzleDiameterSelection[]
  /** The size the command itself carries. */
  requestedDiameter?: string
}

/**
 * Resolves the extruder/nozzle context for a pressure-advance command from live status. Shared by
 * `commandToMqttPayloads` and the pressure-advance profiles route.
 *
 * A size the status leaves out (seen on an H2D) comes from the printer's saved one, then from the
 * request, and is never made up: a profile filed under another size is neither found nor used.
 *
 * Throws when a rack printer does not say which hotend the slot feeds, or when no size is known.
 */
export function resolvePressureAdvanceCommandContext(
  status: ReturnType<typeof printerManager.getStatus>,
  amsId: number,
  slotId = 0,
  fallbacks: NozzleSizeFallbacks = {}
): PressureAdvanceCommandContext {
  if (isOnDirectRack(status)) {
    // One extruder, and the slot's own hotend rather than whichever is mounted.
    const trayIndex = isExternalTrayIndex(amsId) ? amsId : resolveCommandTrayId(status, amsId, slotId)
    const hotend = rackHotendFedByTray(status, trayIndex)
    // A guess would file the profile under another nozzle, where it is neither used nor found.
    if (!hotend?.diameter || !hotend.typeCode) throw badRequest(text('error.printer-commands.slot-hotend-unknown'))
    return {
      extruderId: 0,
      nozzleDiameter: hotend.diameter,
      nozzleFlow: hotend.flow,
      hotendMounted: !hotend.onRack,
      ...pressureAdvanceHotendPosition(hotend)
    }
  }

  const extruderId = amsId === 254
    ? 1
    : amsId === 255
      ? 0
      : status?.ams.find((unit) => unit.unitId === amsId)?.nozzleId ?? 0

  const nozzle = status?.nozzles.find((entry) => entry.extruderId === extruderId)
  const savedDiameter = fallbacks.savedNozzleDiameters?.find((entry) => entry.extruderId === extruderId)?.diameter
  const nozzleDiameter = nozzle?.diameter ?? savedDiameter ?? fallbacks.requestedDiameter
  if (!nozzleDiameter) throw badRequest(text('error.printer-commands.slot-nozzle-size-unknown'))
  return {
    extruderId,
    nozzleDiameter,
    nozzleFlow: nozzle?.flow ?? null
  }
}

/** The two fields that tie a pressure-advance profile to one hotend of a direct-feed rack. */
export interface PressureAdvanceHotendPosition {
  nozzle_pos: number
  nozzle_sn: string
}

/** BambuStudio's `DevNozzle::GetNozzlePosId`: a rack position is its address plus 16. */
const RACK_NOZZLE_POS_OFFSET = 0x10

/**
 * Where a profile's hotend sits, as BambuStudio sends it on every pressure-advance command for a
 * rack hotend (`MachineObject::command_set_pa_calibration`): the position whenever it is known, with
 * whatever serial the hotend reports, an empty one included. Without the position the printer is left
 * to file the value under the hotend it has mounted.
 */
function pressureAdvanceHotendPosition(
  hotend: { address?: number | null; onRack: boolean; nozzleId: number; serialNumber?: string | null }
): { hotendPosition?: PressureAdvanceHotendPosition } {
  const address = hotend.address ?? (hotend.onRack ? hotend.nozzleId : null)
  if (address == null) return {}
  return { hotendPosition: { nozzle_pos: address + RACK_NOZZLE_POS_OFFSET, nozzle_sn: hotend.serialNumber ?? '' } }
}

function lightNodeToMqttNode(node: Extract<ReturnType<typeof printerCommandSchema.parse>, { type: 'light' }>['node']): string {
  switch (node) {
    case 'chamber':
      return 'chamber_light'
    case 'heatbed':
      return 'heatbed_light'
  }
}

function buildLightCommandPayloads(
  model: Printer['model'],
  command: Extract<ReturnType<typeof printerCommandSchema.parse>, { type: 'light' }>,
): Array<{ system: { command: 'ledctrl'; led_node: string; led_mode: 'on' | 'off'; led_on_time: number; led_off_time: number; loop_times: 0; interval_time: 0 } }> {
  const nodes: Array<'chamber_light' | 'chamber_light2' | 'heatbed_light'> = command.node === 'chamber' && supportsPrinterSecondaryChamberLight(model)
    ? ['chamber_light', 'chamber_light2'] as const
    : [lightNodeToMqttNode(command.node) as 'chamber_light' | 'heatbed_light']

  return nodes.map((node) => ({
    system: {
      command: 'ledctrl',
      led_node: node,
      led_mode: command.on ? 'on' : 'off',
      led_on_time: node === 'heatbed_light' ? 0 : 500,
      led_off_time: node === 'heatbed_light' ? 0 : 500,
      loop_times: 0,
      interval_time: 0
    }
  }))
}

function fanGcodeSelector(fan: Extract<ReturnType<typeof printerCommandSchema.parse>, { type: 'setFanSpeed' }>['fan']): string {
  switch (fan) {
    case 'part':
      return 'P1'
    case 'aux':
      return 'P2'
    case 'chamber':
      return 'P3'
  }
}

function fanIndexSelector(fan: Extract<ReturnType<typeof printerCommandSchema.parse>, { type: 'setFanSpeed' }>['fan']): number {
  switch (fan) {
    case 'part':
      return 1
    case 'aux':
      return 2
    case 'chamber':
      return 3
  }
}

function fanSpeedPayload(
  fan: Extract<ReturnType<typeof printerCommandSchema.parse>, { type: 'setFanSpeed' }>['fan'],
  percent: number,
  status: ReturnType<typeof printerManager.getStatus>
): Record<string, unknown> {
  return status?.commandTransport.newFanControl === true
    ? { print: { command: 'set_fan', fan_index: fanIndexSelector(fan), speed: Math.round(percent * 10) } }
    : { print: { command: 'gcode_line', param: `M106 ${fanGcodeSelector(fan)} S${Math.round((255 * percent) / 100)}\n` } }
}

function bedTemperaturePayload(
  target: number,
  status: ReturnType<typeof printerManager.getStatus>
): Record<string, unknown> {
  return status?.commandTransport.mqttBedTemperature === true
    ? { print: { command: 'set_bed_temp', temp: target } }
    : { print: { command: 'gcode_line', param: `M140 S${target}\n` } }
}

function motionPayload(
  axis: 'X' | 'Y' | 'Z',
  distanceMm: -10 | -1 | 1 | 10,
  model: ReturnType<typeof printerModelSchema.parse>,
  status: ReturnType<typeof printerManager.getStatus>
): Record<string, unknown> {
  return status?.commandTransport.mqttAxisControl === true
    ? {
        print: {
          command: 'xyz_ctrl',
          axis,
          dir: distanceMm > 0 ? 1 : -1,
          mode: Math.abs(distanceMm) >= 10 ? 1 : 0
        }
      }
    : {
        print: {
          command: 'gcode_line',
          param: legacyMotionGcode(axis, distanceMm, model)
        }
      }
}

function homingPayload(status: ReturnType<typeof printerManager.getStatus>): Record<string, unknown> {
  return status?.commandTransport.mqttHoming === true
    ? { print: { command: 'back_to_center' } }
    : { print: { command: 'gcode_line', param: 'G28\n' } }
}

function legacyMotionGcode(
  axis: 'X' | 'Y' | 'Z',
  distanceMm: -10 | -1 | 1 | 10,
  model: ReturnType<typeof printerModelSchema.parse>
): string {
  const adjustedDistance = legacyMotionDistance(axis, distanceMm, model)
  const feedrate = axis === 'Z' ? 900 : 3000
  return `M211 S \nM211 X1 Y1 Z1\nM1002 push_ref_mode\nG91 \nG1 ${axis}${adjustedDistance.toFixed(1)} F${feedrate}\nM1002 pop_ref_mode\nM211 R\n`
}

function legacyMotionDistance(
  axis: 'X' | 'Y' | 'Z',
  distanceMm: number,
  model: ReturnType<typeof printerModelSchema.parse>
): number {
  // On a bed-slinger (non-CoreXY, e.g. A1) the bed moves for Y and the nozzle
  // for Z, so a "move +" jog in the UI is a negative G-code delta on those axes;
  // CoreXY machines move the toolhead directly and need no inversion.
  if (usesCoreXyMotionSystem(model)) return distanceMm
  if (axis === 'Y' || axis === 'Z') return -distanceMm
  return distanceMm
}
