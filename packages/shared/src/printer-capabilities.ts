/**
 * Static printer model -> capability tables and the `getPrinter*Capabilities`
 * family, plus the nozzle/diameter/control-availability helpers derived from
 * them. Answers "what can this printer model do?" and "can this control be used
 * given the current status?".
 *
 * Depends only on the wire contracts in `./printer-contracts.js`; it never
 * imports the action-availability logic.
 */
import {
  printerModelSchema,
  type PrinterModel,
  type PrinterPrintStartOptions,
  type PrinterStage,
  type PrinterStatus
} from './printer-contracts.js'
import {
  BAMBU_STUDIO_PRINT_OPTION_CAPABILITIES,
  type BambuStudioPrintOptionConfig
} from './generated/printer-print-option-capabilities.generated.js'

export interface PrinterCalibrationCapabilities {
  xcam: boolean
  bedLeveling: boolean
  vibration: boolean
  motorNoise: boolean
  nozzleOffset: boolean
  highTempHeatbed: boolean
  nozzleClumping: boolean
}

/**
 * The self-calibrations a model's calibrate dialog offers. Follows BambuStudio's printer files
 * (`resources/printers/<code>.json`: `support_lidar_calibration`, `support_nozzle_offset_calibration`,
 * `support_high_tempbed_calibration`, `support_clump_position_calibration`), where a missing key
 * means no. Motor noise is a firmware bit there, so that column is ours.
 */
export function getPrinterCalibrationCapabilities(model: PrinterModel): PrinterCalibrationCapabilities {
  switch (model) {
    case 'X1':
    case 'X1C':
    case 'X1E':
      return {
        xcam: true,
        bedLeveling: true,
        vibration: true,
        motorNoise: true,
        nozzleOffset: false,
        highTempHeatbed: false,
        nozzleClumping: false
      }
    // Two nozzles and no Micro Lidar (`N6.json`).
    case 'X2D':
      return {
        xcam: false,
        bedLeveling: true,
        vibration: true,
        motorNoise: true,
        nozzleOffset: true,
        highTempHeatbed: true,
        nozzleClumping: false
      }
    case 'P1S':
    case 'P1P':
    case 'A1':
    case 'A1mini':
      return {
        xcam: false,
        bedLeveling: true,
        vibration: true,
        motorNoise: true,
        nozzleOffset: false,
        highTempHeatbed: false,
        nozzleClumping: false
      }
    case 'A2L':
      return {
        xcam: false,
        bedLeveling: true,
        vibration: true,
        motorNoise: true,
        nozzleOffset: false,
        highTempHeatbed: true,
        nozzleClumping: false
      }
    // Two nozzles to align, and no clump position calibration (`O1D.json`, `O1E.json`, `O1C.json`).
    case 'H2D':
    case 'H2DPRO':
    case 'H2C':
      return {
        xcam: false,
        bedLeveling: true,
        vibration: true,
        motorNoise: true,
        nozzleOffset: true,
        highTempHeatbed: true,
        nozzleClumping: false
      }
    // One nozzle, so nothing to align (`O1S.json`, `N7.json`).
    case 'H2S':
    case 'P2S':
      return {
        xcam: false,
        bedLeveling: true,
        vibration: true,
        motorNoise: true,
        nozzleOffset: false,
        highTempHeatbed: true,
        nozzleClumping: true
      }
    // Single-extruder machines that swap between racked nozzles. BambuStudio's `N10.json` and
    // `N11.json` turn off motor noise, high-temperature bed and clump detection for both.
    case 'H3C':
    case 'P3C':
      return {
        xcam: false,
        bedLeveling: true,
        vibration: true,
        motorNoise: false,
        nozzleOffset: true,
        highTempHeatbed: false,
        nozzleClumping: false
      }
    case 'unknown':
    default:
      return {
        xcam: false,
        bedLeveling: true,
        vibration: true,
        motorNoise: false,
        nozzleOffset: false,
        highTempHeatbed: false,
        nozzleClumping: false
      }
  }
}

/** Models BambuStudio's printer files mark `support_high_tempbed_calibration_unload_tips`. */
const UNLOAD_BEFORE_HIGH_TEMP_BED_MODELS: ReadonlySet<PrinterModel> = new Set(['P2S', 'H2S', 'H2D', 'H2DPRO', 'H2C'])

/**
 * Whether filament should be unloaded before this model's high-temperature bed leveling, where the
 * heat can soften filament left in the extruder. BambuStudio asks the same before it starts.
 */
export function shouldUnloadBeforeHighTempBedLeveling(model: PrinterModel): boolean {
  return UNLOAD_BEFORE_HIGH_TEMP_BED_MODELS.has(model)
}

export interface PrinterPrintOptionCapabilities {
  bedLevel: boolean
  bedLevelAuto: boolean
  vibrationCompensation: boolean
  flowCalibration: boolean
  flowCalibrationAuto: boolean
  firstLayerInspection: boolean
  timelapse: boolean
  internalTimelapseStorage: boolean
  externalFilamentChangeAssist: boolean
  filamentDynamicsCalibration: boolean
  nozzleOffsetCalibration: boolean
}

export interface PrinterDisplayCapabilities {
  camera: boolean
  chamberTemperature: boolean
  doorState: boolean
  airductMode: boolean
}

const CAMERA_MODELS: ReadonlySet<PrinterModel> = new Set([
  'X1',
  'X1C',
  'X1E',
  'X2D',
  'P1S',
  'P2S',
  'P1P',
  'A1',
  'A1mini',
  'A2L',
  'H2D',
  'H2DPRO',
  'H2C',
  'H2S',
  'H3C',
  'P3C'
])

const AUTO_BED_LEVELING_MODELS: ReadonlySet<PrinterModel> = new Set([
  'X2D',
  'P2S',
  'H2D',
  'H2DPRO',
  'H2C',
  'H2S',
  'H3C',
  'P3C'
])

const FLOW_CALIBRATION_MODELS: ReadonlySet<PrinterModel> = new Set([
  'X1',
  'X1C',
  'X1E',
  'X2D',
  'P2S',
  'A1',
  'A1mini',
  'A2L',
  'H2D',
  'H2DPRO',
  'H2C',
  'H2S',
  'H3C',
  'P3C'
])

const AUTO_FLOW_CALIBRATION_MODELS: ReadonlySet<PrinterModel> = new Set([
  'X2D',
  'P2S',
  'H2D',
  'H2DPRO',
  'H2C',
  'H2S',
  'H3C',
  'P3C'
])

const DOOR_SENSOR_MODELS: ReadonlySet<PrinterModel> = new Set([
  'X1',
  'X1C',
  'X1E',
  'X2D',
  'P2S',
  'H2D',
  'H2DPRO',
  'H2C',
  'H2S',
  'H3C',
  'P3C'
])

const CHAMBER_TEMP_DISPLAY_MODELS: ReadonlySet<PrinterModel> = new Set([
  'X1',
  'X1C',
  'X1E',
  'X2D',
  'P2S',
  'H2D',
  'H2DPRO',
  'H2C',
  'H2S',
  'H3C',
  'P3C'
])

const AIRDUCT_MODELS: ReadonlySet<PrinterModel> = new Set([
  'X2D',
  'P2S',
  'H2D',
  'H2DPRO',
  'H2C',
  'H2S',
  'H3C',
  'P3C'
])

const SECONDARY_CHAMBER_LIGHT_MODELS: ReadonlySet<PrinterModel> = new Set([
  'X2D',
  'H2D',
  'H2DPRO',
  'H2C',
  'H3C',
  'P3C'
])

const ACTIVE_SKIP_OBJECT_EXTERNAL_STORAGE_MODELS: ReadonlySet<PrinterModel> = new Set([
  'P2S',
  'H2D',
  'H2DPRO',
  'H2S'
])

export function getPrinterDisplayCapabilities(model: PrinterModel): PrinterDisplayCapabilities {
  return {
    camera: CAMERA_MODELS.has(model),
    chamberTemperature: CHAMBER_TEMP_DISPLAY_MODELS.has(model),
    doorState: DOOR_SENSOR_MODELS.has(model),
    airductMode: AIRDUCT_MODELS.has(model)
  }
}

export function supportsPrinterCamera(model: PrinterModel): boolean {
  return getPrinterDisplayCapabilities(model).camera
}

export function supportsPrinterDoorSensor(model: PrinterModel): boolean {
  return getPrinterDisplayCapabilities(model).doorState
}

export function supportsPrinterChamberTemperatureDisplay(model: PrinterModel): boolean {
  return getPrinterDisplayCapabilities(model).chamberTemperature
}

export function supportsPrinterAirductMode(model: PrinterModel): boolean {
  return getPrinterDisplayCapabilities(model).airductMode
}

export function supportsPrinterSecondaryChamberLight(model: PrinterModel): boolean {
  return SECONDARY_CHAMBER_LIGHT_MODELS.has(model)
}

export function mayRequireExternalStorageForActiveSkipObjects(model: PrinterModel): boolean {
  return ACTIVE_SKIP_OBJECT_EXTERNAL_STORAGE_MODELS.has(model)
}

export function supportsStoreSentFilesOnExternalStorage(
  model: PrinterModel,
  firmwareVersion?: string | null
): boolean {
  return getBambuStudioPrintOptionConfig(model, firmwareVersion).storeSentFilesOnExternalStorage
}

const CORE_XY_MOTION_MODELS: ReadonlySet<PrinterModel> = new Set([
  'X1',
  'X1C',
  'X1E',
  'X2D',
  'P1S',
  'P2S',
  'P1P',
  'H2D',
  'H2DPRO',
  'H2C',
  'H2S',
  'H3C',
  'P3C'
])

export function usesCoreXyMotionSystem(model: PrinterModel): boolean {
  return CORE_XY_MOTION_MODELS.has(model)
}

const POST_UPLOAD_START_DELAY_MS = 5_000
const POST_UPLOAD_START_DELAY_MODELS: ReadonlySet<string> = new Set<PrinterModel>(['P1P', 'P1S'])

/**
 * How long a print dispatch waits between a completed FTPS upload and publishing the
 * `project_file` start command, in milliseconds. 5s on P1-series printers, 0 elsewhere.
 *
 * P1-series firmware has been reported to reply `result: success` to a `project_file` sent
 * right after the upload and then never start the print; the reported workaround is a ~5s pause
 * after the upload (Home Assistant community, Oct 2023,
 * https://community.home-assistant.io/t/bambu-lab-x1-x1c-mqtt/489510?page=35 , where the
 * suspected cause is the P1 being slow to process the freshly written 3MF). A PrintStream
 * customer's P1S and P1P showed the same symptom intermittently, with the start command sent
 * about half a second after the upload. UNVERIFIED here: no capture has yet confirmed that the
 * pause is what prevents it. Revisit once the API's `project_file reply` log line and the
 * bridge's print-start ack lines (added alongside this) have recorded a failure, and drop or
 * widen the model list on that evidence. Only P1P/P1S are listed because that is all the
 * evidence covers.
 *
 * Applies only to a start that follows an upload (the print dispatcher); a start of a file
 * already on the printer has no fresh upload to wait for.
 */
export function postUploadStartDelayMs(model: string): number {
  return POST_UPLOAD_START_DELAY_MODELS.has(model) ? POST_UPLOAD_START_DELAY_MS : 0
}

/** Print-start options that Bambu clients expose conditionally by model. */
export function getPrinterPrintStartOptions(
  model: PrinterModel,
  status?: {
    printOptions: PrinterStatus['printOptions']
    printStartOptions?: Partial<PrinterPrintStartOptions>
  } | null
): PrinterPrintStartOptions {
  const calibration = getPrinterCalibrationCapabilities(model)
  const firstLayerInspectionSupported =
    status?.printOptions.firstLayerInspection.supported ?? supportsPrinterFirstLayerInspection(model)
  const fallback: PrinterPrintStartOptions = {
    bedLevel: {
      supported: calibration.bedLeveling,
      autoSupported: supportsPrinterAutoBedLeveling(model),
      current: null
    },
    vibrationCompensation: {
      // BambuStudio sends this as a fixed false value; it is not a print-dialog choice.
      supported: false,
      current: null
    },
    flowCalibration: {
      supported: supportsPrinterFlowCalibration(model),
      autoSupported: supportsPrinterAutoFlowCalibration(model),
      current: null
    },
    firstLayerInspection: {
      supported: firstLayerInspectionSupported,
      current: firstLayerInspectionSupported
        ? status?.printOptions.firstLayerInspection.enabled ?? null
        : null
    },
    timelapse: {
      supported: supportsPrinterCamera(model),
      current: null
    },
    internalTimelapseStorage: {
      supported: false,
      current: null
    },
    externalFilamentChangeAssist: {
      supported: false,
      current: null
    },
    filamentDynamicsCalibration: {
      supported: false,
      current: null
    },
    nozzleOffsetCalibration: {
      supported: calibration.nozzleOffset,
      current: null
    }
  }

  const reported = status?.printStartOptions
  if (!reported) return fallback

  // Older APIs and cached status snapshots can omit newly introduced fields. Merge every
  // field independently so one partial capability report cannot make print submission fail.
  return {
    bedLevel: reported.bedLevel ?? fallback.bedLevel,
    vibrationCompensation: fallback.vibrationCompensation,
    flowCalibration: reported.flowCalibration ?? fallback.flowCalibration,
    firstLayerInspection: reported.firstLayerInspection ?? fallback.firstLayerInspection,
    timelapse: reported.timelapse ?? fallback.timelapse,
    internalTimelapseStorage:
      reported.internalTimelapseStorage ?? fallback.internalTimelapseStorage,
    externalFilamentChangeAssist:
      reported.externalFilamentChangeAssist ?? fallback.externalFilamentChangeAssist,
    filamentDynamicsCalibration:
      reported.filamentDynamicsCalibration ?? fallback.filamentDynamicsCalibration,
    nozzleOffsetCalibration:
      reported.nozzleOffsetCalibration ?? fallback.nozzleOffsetCalibration
  }
}

export function getPrinterPrintOptionCapabilities(
  model: PrinterModel,
  status?: {
    printOptions: PrinterStatus['printOptions']
    printStartOptions?: Partial<PrinterPrintStartOptions>
  } | null
): PrinterPrintOptionCapabilities {
  const options = getPrinterPrintStartOptions(model, status)
  return {
    bedLevel: options.bedLevel.supported,
    bedLevelAuto: options.bedLevel.autoSupported,
    vibrationCompensation: options.vibrationCompensation.supported,
    flowCalibration: options.flowCalibration.supported,
    flowCalibrationAuto: options.flowCalibration.autoSupported,
    firstLayerInspection: options.firstLayerInspection.supported,
    timelapse: options.timelapse.supported,
    internalTimelapseStorage: options.internalTimelapseStorage.supported,
    externalFilamentChangeAssist: options.externalFilamentChangeAssist.supported,
    filamentDynamicsCalibration: options.filamentDynamicsCalibration.supported,
    nozzleOffsetCalibration: options.nozzleOffsetCalibration.supported
  }
}

export function supportsPrinterAutoBedLeveling(model: PrinterModel): boolean {
  return AUTO_BED_LEVELING_MODELS.has(model)
}

export function supportsPrinterFlowCalibration(model: PrinterModel): boolean {
  return FLOW_CALIBRATION_MODELS.has(model)
}

export function supportsPrinterAutoFlowCalibration(model: PrinterModel): boolean {
  return AUTO_FLOW_CALIBRATION_MODELS.has(model)
}

export function supportsPrinterFirstLayerInspection(
  model: PrinterModel,
  firmwareVersion?: string | null
): boolean {
  return getBambuStudioPrintOptionConfig(model, firmwareVersion).firstLayerInspection
}

export function supportsPrinterAutoRecovery(
  model: PrinterModel,
  firmwareVersion?: string | null
): boolean {
  return getBambuStudioPrintOptionConfig(model, firmwareVersion).autoRecovery
}

const UNKNOWN_BAMBU_STUDIO_PRINT_OPTION_CONFIG: BambuStudioPrintOptionConfig = Object.freeze({
  aiMonitoring: false,
  autoRecovery: false,
  buildPlateDetection: false,
  buildPlateDetectionType: null,
  firstLayerInspection: false,
  promptSound: false,
  storeSentFilesOnExternalStorage: false
})

/**
 * Resolves the same cumulative firmware-versioned printer resource BambuStudio overlays onto MQTT.
 * A missing firmware version deliberately selects the base `00.00.00.00` snapshot, matching
 * Studio before its post-connect `get_version` response arrives.
 */
export function getBambuStudioPrintOptionConfig(
  model: PrinterModel,
  firmwareVersion?: string | null
): BambuStudioPrintOptionConfig {
  const snapshots = BAMBU_STUDIO_PRINT_OPTION_CAPABILITIES[model]
  if (!snapshots || snapshots.length === 0) return UNKNOWN_BAMBU_STUDIO_PRINT_OPTION_CONFIG

  const installedVersion = firmwareVersion?.trim() || '00.00.00.00'
  let resolved = snapshots[0]!.config
  for (const snapshot of snapshots) {
    if (snapshot.minimumFirmwareVersion > installedVersion) break
    resolved = snapshot.config
  }
  return resolved
}

export interface PrinterControlCapabilities {
  dualNozzles: boolean
  nozzleTemperature: boolean
  bedTemperature: boolean
  chamberTemperature: boolean
  partFan: boolean
  auxFan: boolean
  chamberFan: boolean
  printSpeed: boolean
  motion: boolean
  extruderControl: boolean
}

const DUAL_NOZZLE_MODELS: ReadonlySet<PrinterModel> = new Set(['X2D', 'H2D', 'H2DPRO', 'H2C'])
const CHAMBER_HEATER_MODELS: ReadonlySet<PrinterModel> = new Set(['X1E', 'H2D', 'H2DPRO', 'H2C', 'H2S', 'H3C'])
const AUX_FAN_MODELS: ReadonlySet<PrinterModel> = new Set(['X1C', 'X1E', 'X2D', 'P1S', 'P2S', 'H2D', 'H2DPRO', 'H2C', 'H2S', 'H3C', 'P3C'])
const CHAMBER_FAN_MODELS: ReadonlySet<PrinterModel> = new Set(['X1C', 'X1E', 'X2D', 'P1S', 'P2S', 'H2D', 'H2DPRO', 'H2C', 'H2S', 'H3C', 'P3C'])

export function getPrinterControlCapabilities(model: PrinterModel): PrinterControlCapabilities {
  return {
    dualNozzles: DUAL_NOZZLE_MODELS.has(model),
    nozzleTemperature: true,
    bedTemperature: true,
    chamberTemperature: CHAMBER_HEATER_MODELS.has(model),
    partFan: true,
    auxFan: AUX_FAN_MODELS.has(model),
    chamberFan: CHAMBER_FAN_MODELS.has(model),
    printSpeed: true,
    motion: true,
    extruderControl: true
  }
}

/**
 * Models whose BambuStudio config says a spool load or unload can be stopped
 * (`support_ams_filament_change_abort` in `resources/printers/*.json`, 2.9.2.65). The P1P, P1S, A1
 * and A1 mini are absent: on those only the firmware's own flag (`flag3` bit 13) allows it.
 */
const FILAMENT_CHANGE_ABORT_MODELS: ReadonlySet<PrinterModel> = new Set([
  'X1', 'X1C', 'X1E', 'X2D', 'P2S', 'H2S', 'H2D', 'H2DPRO', 'H2C', 'H3C', 'P3C'
])

/** Whether a RAW stored model string names a model that can stop a spool change by design. */
export function printerModelSupportsFilamentChangeAbort(model: string | null | undefined): boolean {
  const parsed = printerModelSchema.safeParse(model)
  return parsed.success && FILAMENT_CHANGE_ABORT_MODELS.has(parsed.data)
}

/** Machines with one extruder that picks hotends from a rack, each with its own filament path. */
const DIRECT_RACK_MODELS: ReadonlySet<PrinterModel> = new Set(['H3C', 'P3C'])

/** Whether a RAW stored model string names one of those machines; unknown models say no. */
export function printerModelHasDirectRack(model: string): boolean {
  const parsed = printerModelSchema.safeParse(model)
  return parsed.success && DIRECT_RACK_MODELS.has(parsed.data)
}

/**
 * The first BambuStudio engine that prints several nozzle sizes on each machine. An older one does not
 * refuse: 2.9.1.70 slices an H2D project with one size throughout and reports success.
 */
const MIXED_NOZZLE_MIN_ENGINES: Partial<Record<PrinterModel, string>> = {
  H3C: '2.9.1.70',
  P3C: '2.9.2.62',
  H2D: '2.9.2.62',
  H2DPRO: '2.9.2.62'
}

/** That engine version for a RAW stored model string, or null when the machine cannot mix sizes. */
export function mixedNozzleMinEngineVersion(model: string): string | null {
  const parsed = printerModelSchema.safeParse(model)
  return parsed.success ? MIXED_NOZZLE_MIN_ENGINES[parsed.data] ?? null : null
}

/**
 * Whether a printer can have more than one external spool, so the chosen spool's own id must reach
 * the printer: one per nozzle on a dual-nozzle machine, one per hotend on a direct-feed rack. Takes
 * the RAW stored model string, like {@link printerModelHasDualNozzles}; unknown models say no.
 */
export function printerModelHasMultipleExternalSpools(model: string): boolean {
  const parsed = printerModelSchema.safeParse(model)
  return parsed.success && (DUAL_NOZZLE_MODELS.has(parsed.data) || printerModelHasDirectRack(model))
}

/**
 * Whether a stored printer model string names a dual-nozzle machine. Takes the
 * RAW model string (as persisted on printer rows and spool DTOs) so callers
 * need no schema parse; unknown/unparseable models resolve to single-nozzle,
 * the conservative answer for both external-tray wire encoding and labels.
 */
export function printerModelHasDualNozzles(model: string): boolean {
  const parsed = printerModelSchema.safeParse(model)
  return getPrinterControlCapabilities(parsed.success ? parsed.data : 'unknown').dualNozzles
}

export function getPrinterChamberTemperatureMax(model: PrinterModel): number {
  return model === 'X1E' ? 60 : 65
}

/**
 * Models whose AMS chain can be told to renumber itself ("Arrange AMS order").
 *
 * A STATIC table rather than a parsed wire flag, because BambuStudio's is static too: it reads
 * `support_ams_settings_reorder` out of its bundled `resources/printers/<code>.json`, and the only
 * files that set it are `N9.json`, `N10.json` and `N11.json`: the A2L, H3C and P3C. Nothing in the MQTT report carries it, so there is
 * no runtime signal to prefer over this the way `getPrinterPrintStartOptions` prefers one.
 *
 * Deliberately narrow: sending `ams_reset` to a machine that does not implement it disconnects
 * every AMS and offers nothing in return, so an unknown model must not get the affordance.
 */
const AMS_SETTINGS_REORDER_MODELS: ReadonlySet<PrinterModel> = new Set(['A2L', 'H3C', 'P3C'])

/** Whether this model offers "Arrange AMS order" (the `ams_reset` command). */
export function supportsAmsSettingsReorder(model: PrinterModel): boolean {
  return AMS_SETTINGS_REORDER_MODELS.has(model)
}

export const PRINTER_EXTRUDER_CONTROL_MIN_TEMP_C = 170

export function isPrinterActiveJobStage(stage: PrinterStage | null | undefined): boolean {
  return stage === 'printing' || stage === 'paused' || stage === 'preparing' || stage === 'heating'
}

export function isPrinterIdleCompatibleStage(stage: PrinterStage | null | undefined): boolean {
  return stage == null || stage === 'idle' || stage === 'finished' || stage === 'failed' || stage === 'unknown'
}

export function canUsePrintSpeedControl(status: Pick<PrinterStatus, 'online' | 'stage'> | null | undefined): boolean {
  return status?.online === true && isPrinterActiveJobStage(status.stage)
}

export function canUseMotionControl(status: Pick<PrinterStatus, 'online' | 'stage'> | null | undefined): boolean {
  return status?.online === true && isPrinterIdleCompatibleStage(status.stage)
}

export function canUseExtruderControl(
  status: Pick<PrinterStatus, 'online' | 'stage' | 'nozzles' | 'nozzleTemp'> | null | undefined,
  extruderId = 0
): boolean {
  if (status?.online !== true || !isPrinterIdleCompatibleStage(status.stage)) return false
  const nozzles = status.nozzles.length > 0
    ? status.nozzles
    : [{ extruderId: 0, diameter: null, typeCode: null, material: null, flow: null, currentTemp: status.nozzleTemp, targetTemp: null }]
  const nozzle = nozzles.find((entry) => entry.extruderId === extruderId) ?? nozzles[0]
  return nozzle?.currentTemp != null && nozzle.currentTemp >= PRINTER_EXTRUDER_CONTROL_MIN_TEMP_C
}
