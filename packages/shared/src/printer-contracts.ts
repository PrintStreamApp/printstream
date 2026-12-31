/**
 * Printer wire/DTO contracts: the Zod schemas and inferred types that define the
 * normalized printer snapshot, commands, library/3MF, dispatch, and storage shapes
 * shared between the API and web client.
 *
 * Bambu printers expose state via MQTT. The API normalizes that into a
 * stable, web-friendly snapshot defined here so the UI never has to know
 * about the raw MQTT payload shape.
 *
 * This is the base layer of the printer contract: it depends only on `zod` and
 * lightweight shared schemas, never on capability tables or action-availability logic.
 */
import { z } from 'zod'
import { printerFaultSchema } from './printer-faults.js'
import { slotMaterialIdentitySchema } from './slot-material.js'
import { auditLogEntrySchema } from './logs.js'
import { preservedSliceSettingsSchema, sceneEditBambuShapeSchema, sceneEditMeshSourceSchema, sceneEditSvgPartSchema, sceneEditTextInfoSchema } from './slicing.js'
import {
  AMS_TRAY_UNMAPPED,
  AMS_UNIT_TYPES,
  VIRTUAL_TRAY_MAIN_ID,
  VIRTUAL_TRAY_MIN_ID,
  isPhysicalAmsTrayIndex,
  type AmsUnitType
} from './ams-tray-index.js'
import { printPauseScheduleSchema } from './print-pause-schedule.js'
import { mixedFilamentConfigSchema } from './mixed-filament.js'
import { plateLayerFilamentSequenceSchema } from './plate-filament-sequence.js'
import { validationMessage } from './messages/validation.js'
import { partialWithoutDefaults } from './partial-without-defaults.js'
import { isPressureAdvanceProfileKValue, MAX_PA_K_VALUE, PRESSURE_ADVANCE_PROFILE_NAME_MAX_LENGTH } from './pressure-advance-limits.js'

/**
 * AMS generation for a unit. Derived by the status parser from the MQTT
 * `ams[].info` DevAmsType code; drives the global tray-index math in
 * `ams-tray-index.ts`. See {@link AmsUnitType} for the value meanings.
 */
export const amsUnitTypeSchema: z.ZodType<AmsUnitType> = z.enum(
  AMS_UNIT_TYPES as unknown as [AmsUnitType, ...AmsUnitType[]]
)

export const printerModelSchema = z.enum([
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
  'P3C',
  'unknown'
])
export type PrinterModel = z.infer<typeof printerModelSchema>

export const printerAirductModeSchema = z.enum([
  'cooling',
  'heating',
  'laser'
])
export type PrinterAirductMode = z.infer<typeof printerAirductModeSchema>

export const printerSelectableAirductModeSchema = z.enum([
  'cooling',
  'heating'
])
export type PrinterSelectableAirductMode = z.infer<typeof printerSelectableAirductModeSchema>

export const printerLightModeSchema = z.enum([
  'on',
  'off',
  'flashing',
  'unknown'
])
export type PrinterLightMode = z.infer<typeof printerLightModeSchema>

export const printerLightNodeSchema = z.enum([
  'chamber',
  'heatbed',
  'work'
])
export type PrinterLightNode = z.infer<typeof printerLightNodeSchema>

export const printerControllableLightNodeSchema = z.enum([
  'chamber',
  'heatbed'
])
export type PrinterControllableLightNode = z.infer<typeof printerControllableLightNodeSchema>

export const printerLightModesSchema = z.object({
  chamber: printerLightModeSchema.nullable(),
  heatbed: printerLightModeSchema.nullable(),
  work: printerLightModeSchema.nullable()
})
export type PrinterLightModes = z.infer<typeof printerLightModesSchema>

export const printerLightCapabilitiesSchema = z.object({
  chamber: z.boolean(),
  heatbed: z.boolean(),
  work: z.boolean()
})
export type PrinterLightCapabilities = z.infer<typeof printerLightCapabilitiesSchema>

export const printerPrintOptionSensitivitySchema = z.enum([
  'never_halt',
  'low',
  'medium',
  'high'
])
export type PrinterPrintOptionSensitivity = z.infer<typeof printerPrintOptionSensitivitySchema>

export const printerPrintOptionStateSchema = z.object({
  supported: z.boolean(),
  enabled: z.boolean().nullable()
})
export type PrinterPrintOptionState = z.infer<typeof printerPrintOptionStateSchema>

export const printerDetectionOptionStateSchema = printerPrintOptionStateSchema.extend({
  sensitivity: printerPrintOptionSensitivitySchema.nullable()
})
export type PrinterDetectionOptionState = z.infer<typeof printerDetectionOptionStateSchema>

export const printerPurifyAirModeSchema = z.enum(['off', 'internal', 'exhaust'])
export type PrinterPurifyAirMode = z.infer<typeof printerPurifyAirModeSchema>

/**
 * What the printer does when its door opens during a print. `slow` keeps printing at reduced speed;
 * only firmware that reports the capability (`fun2` bit 27) accepts it.
 */
export const printerDoorDetectionModeSchema = z.enum(['off', 'notify', 'pause', 'slow'])
export type PrinterDoorDetectionMode = z.infer<typeof printerDoorDetectionModeSchema>

export const printerSmartNozzleBlobModeSchema = z.enum(['off', 'on', 'auto'])
export type PrinterSmartNozzleBlobMode = z.infer<typeof printerSmartNozzleBlobModeSchema>

export const printerCameraResolutionSchema = z.enum(['720p', '1080p'])
export type PrinterCameraResolution = z.infer<typeof printerCameraResolutionSchema>

export const printerPurifyAirOptionStateSchema = z.object({
  supported: z.boolean(),
  current: printerPurifyAirModeSchema.nullable()
})

export const printerDoorDetectionOptionStateSchema = z.object({
  supported: z.boolean(),
  current: printerDoorDetectionModeSchema.nullable(),
  /** Whether the printer accepts the `slow` mode. Absent on status from before the mode existed. */
  slowDownSupported: z.boolean().optional()
})

export const printerSmartNozzleBlobOptionStateSchema = z.object({
  supported: z.boolean(),
  current: printerSmartNozzleBlobModeSchema.nullable()
})

export const printerCameraResolutionOptionStateSchema = z.object({
  supported: z.boolean(),
  current: printerCameraResolutionSchema.nullable(),
  available: z.array(printerCameraResolutionSchema)
})

export const printerPrintOptionKeySchema = z.enum([
  'aiMonitoring',
  'spaghettiDetection',
  'purgeChutePileupDetection',
  'nozzleClumpingDetection',
  'airPrintingDetection',
  'sensorAirPrintingDetection',
  'firstLayerInspection',
  'autoRecovery',
  'promptSound',
  'filamentTangleDetection',
  'foreignObjectDetection',
  'printedPartDisplacementDetection',
  'buildPlateTypeDetection',
  'buildPlateAlignmentDetection',
  'idleHeatingProtection',
  'printStatusSnapshot',
  'storeSentFilesOnExternalStorage',
  'cameraAutoRecord'
])
export type PrinterPrintOptionKey = z.infer<typeof printerPrintOptionKeySchema>

export const printerPrintOptionsSchema = z.object({
  aiMonitoring: printerDetectionOptionStateSchema,
  spaghettiDetection: printerDetectionOptionStateSchema,
  purgeChutePileupDetection: printerDetectionOptionStateSchema,
  nozzleClumpingDetection: printerDetectionOptionStateSchema,
  airPrintingDetection: printerDetectionOptionStateSchema,
  firstLayerInspection: printerPrintOptionStateSchema,
  autoRecovery: printerPrintOptionStateSchema,
  promptSound: printerPrintOptionStateSchema,
  filamentTangleDetection: printerPrintOptionStateSchema,
  foreignObjectDetection: printerPrintOptionStateSchema.default({ supported: false, enabled: null }),
  printedPartDisplacementDetection: printerPrintOptionStateSchema.default({ supported: false, enabled: null }),
  buildPlateTypeDetection: printerPrintOptionStateSchema.default({ supported: false, enabled: null }),
  buildPlateAlignmentDetection: printerPrintOptionStateSchema.default({ supported: false, enabled: null }),
  idleHeatingProtection: printerPrintOptionStateSchema.default({ supported: false, enabled: null }),
  printStatusSnapshot: printerPrintOptionStateSchema.default({ supported: false, enabled: null }),
  storeSentFilesOnExternalStorage: printerPrintOptionStateSchema.default({ supported: false, enabled: null }),
  cameraAutoRecord: printerPrintOptionStateSchema.default({ supported: false, enabled: null }),
  /** Air-printing detection that works without the camera (`fun2` bit 32, state in `cfg` bit 41). */
  sensorAirPrintingDetection: printerPrintOptionStateSchema.default({ supported: false, enabled: null }),
  purifyAirAtPrintEnd: printerPurifyAirOptionStateSchema.default({ supported: false, current: null }),
  openDoorDetection: printerDoorDetectionOptionStateSchema.default({ supported: false, current: null }),
  smartNozzleBlobDetection: printerSmartNozzleBlobOptionStateSchema.default({ supported: false, current: null }),
  cameraResolution: printerCameraResolutionOptionStateSchema.default({
    supported: false,
    current: null,
    available: []
  })
})
export type PrinterPrintOptions = z.infer<typeof printerPrintOptionsSchema>

/**
 * Builds the neutral state used before a printer reports its runtime print
 * option capabilities. Every call returns fresh nested objects and arrays.
 */
export function createUnsupportedPrinterPrintOptions(): PrinterPrintOptions {
  return {
    aiMonitoring: { supported: false, enabled: null, sensitivity: null },
    spaghettiDetection: { supported: false, enabled: null, sensitivity: null },
    purgeChutePileupDetection: { supported: false, enabled: null, sensitivity: null },
    nozzleClumpingDetection: { supported: false, enabled: null, sensitivity: null },
    airPrintingDetection: { supported: false, enabled: null, sensitivity: null },
    firstLayerInspection: { supported: false, enabled: null },
    autoRecovery: { supported: false, enabled: null },
    promptSound: { supported: false, enabled: null },
    filamentTangleDetection: { supported: false, enabled: null },
    foreignObjectDetection: { supported: false, enabled: null },
    printedPartDisplacementDetection: { supported: false, enabled: null },
    buildPlateTypeDetection: { supported: false, enabled: null },
    buildPlateAlignmentDetection: { supported: false, enabled: null },
    idleHeatingProtection: { supported: false, enabled: null },
    printStatusSnapshot: { supported: false, enabled: null },
    storeSentFilesOnExternalStorage: { supported: false, enabled: null },
    cameraAutoRecord: { supported: false, enabled: null },
    sensorAirPrintingDetection: { supported: false, enabled: null },
    purifyAirAtPrintEnd: { supported: false, current: null },
    openDoorDetection: { supported: false, current: null },
    smartNozzleBlobDetection: { supported: false, current: null },
    cameraResolution: { supported: false, current: null, available: [] }
  }
}

export const printerCommandTransportSchema = z.object({
  mqttBedTemperature: z.boolean().nullable(),
  mqttAxisControl: z.boolean().nullable(),
  mqttHoming: z.boolean().nullable(),
  newFanControl: z.boolean().nullable()
})
export type PrinterCommandTransport = z.infer<typeof printerCommandTransportSchema>

export const printerNozzleMaterialSchema = z.enum([
  'stainless-steel',
  'hardened-steel',
  'tungsten-carbide'
])
export type PrinterNozzleMaterial = z.infer<typeof printerNozzleMaterialSchema>

export const printerNozzleFlowSchema = z.enum([
  'standard',
  'high',
  'tpu-high',
  'e3d-high',
  'tpu-285'
])
export type PrinterNozzleFlow = z.infer<typeof printerNozzleFlowSchema>

const printerBaseSchema = z.object({
  name: z.string().trim().min(1).max(64),
  host: z.string().trim().min(1),
  serial: z.string().trim().min(1),
  accessCode: z.string().trim().min(1),
  model: printerModelSchema.default('unknown'),
  currentPlateType: z.string().trim().min(1).nullable().default(null),
  currentNozzleDiameters: z.array(z.object({
    extruderId: z.number().int().min(0),
    diameter: z.string().regex(/^\d+(?:\.\d+)?$/).nullable()
  })).default([])
})

/** A control character, which no printer setting contains and the printer protocols cannot carry. */
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/

/**
 * Bounds on the connection details a person enters, each well past anything a real printer uses: a
 * DNS name is at most 253 characters, a serial number is 15, and an access code is 8.
 *
 * They apply to input only. `printerSchema` stays unbounded, so a printer saved before these
 * existed still loads, reaches its bridge, and can be corrected.
 */
const printerConnectionInputShape = {
  host: printerBaseSchema.shape.host.pipe(z.string().max(253).regex(/^\S+$/)),
  serial: printerBaseSchema.shape.serial.pipe(
    z.string().max(64).refine((value) => !CONTROL_CHARACTER_PATTERN.test(value))
  ),
  accessCode: printerBaseSchema.shape.accessCode.pipe(
    z.string().max(64).refine((value) => !CONTROL_CHARACTER_PATTERN.test(value))
  )
}

export const printerInputSchema = printerBaseSchema.extend(printerConnectionInputShape)
export type PrinterInput = z.infer<typeof printerInputSchema>

export const printerMutationInputSchema = printerInputSchema.extend({
  bridgeId: z.string().trim().min(1),
  /**
   * Manual lifetime-stats adjustments (usage from outside PrintStream's tracking,
   * e.g. hours printed before the printer was added). Absolute values, not deltas;
   * omitted fields leave the stored adjustment untouched. Hours are capped so the
   * stored seconds stay well inside a 32-bit integer column.
   */
  manualPrints: z.number().int().nonnegative().max(1_000_000).optional(),
  manualPrintHours: z.number().nonnegative().max(500_000).optional()
})
export type PrinterMutationInput = z.infer<typeof printerMutationInputSchema>

export const printerSchema = printerBaseSchema.extend({
  bridgeId: z.string().trim().min(1).nullable().optional(),
  id: z.string(),
  position: z.number().int().nonnegative(),
  createdAt: z.string(),
  updatedAt: z.string(),
  /**
   * Whether a LAN access code is stored. Browser-facing responses populate this
   * and **blank the `accessCode` field itself**: the access code is the printer's
   * MQTT/FTPS/RTSP credential and must never reach the browser (the see development notes and
   * `toPublicPrinterDto`). Server-internal/transport DTOs leave it unset and carry
   * the real `accessCode`. Optional so internal builders need not set it.
   */
  accessCodeConfigured: z.boolean().optional()
})
export type Printer = z.infer<typeof printerSchema>

export const printerListSchema = z.object({
  printers: z.array(printerSchema)
})
export type PrinterList = z.infer<typeof printerListSchema>

export const printerStageSchema = z.enum([
  'idle',
  'preparing',
  'heating',
  'printing',
  'paused',
  'finished',
  'failed',
  'unknown'
])
export type PrinterStage = z.infer<typeof printerStageSchema>

export const amsSlotSchema = z.object({
  /** PS identity; MQTT type/preset fields remain the hardware compatibility settings. */
  materialIdentity: slotMaterialIdentitySchema.nullable().optional(),
  slot: z.number().int().min(0),
  trayName: z.string().nullable(),
  filamentType: z.string().nullable(),
  color: z.string().nullable(),
  /** Full normalized tray palette (`#RRGGBB`), including Bambu multi-color spools. */
  colors: z.array(z.string()),
  /** How solid a translucent filament's colour is, 0 to 1. Absent for an opaque one. Only for drawing it. */
  opacity: z.number().min(0).max(1).optional(),
  remainPercent: z.number().min(0).max(100).nullable(),
  /** Whether this slot is currently routed to an active extruder. */
  active: z.boolean(),
  /** Whether the printer currently reports this slot as being read/scanned. */
  isReading: z.boolean(),
  /**
   * Whether the AMS reports physical filament/spool presence in this slot, from
   * the printer's `tray_exist_bits`.
   *
   * **Absent means the report did not say, never that the slot is empty.** Read it
   * as `slot.occupied ?? <your own fallback>`; treating a missing value as `false`
   * empties slots that are physically loaded.
   *
   * Present does not mean the bits were sent, though: when they are absent the parser
   * still derives this from whether anything identifies the slot. Only the sweep that
   * CLEARS a slot is gated on the bits actually arriving.
   */
  occupied: z.boolean().optional(),
  /** Whether the running job draws from this slot. Meaningful only during a print; absent when the printer does not say. */
  usedByPrint: z.boolean().optional(),
  /** Bambu filament preset id reported by the printer, e.g. `GFA00`. */
  trayInfoIdx: z.string().nullable(),
  /** Selected pressure-advance calibration index; `-1` means printer default. */
  caliIdx: z.number().int().nullable(),
  /**
   * Pressure-advance K value the printer is currently using for this slot
   * (reported via MQTT `tray.k`). `null` when the printer has not reported
   * one yet or when no filament is loaded.
   */
  k: z.number().nullable(),
  /**
   * Non-empty when an RFID-tagged Bambu spool is loaded in this slot.
   * Used by the UI to lock down editable fields (filament type, color,
   * temps come from the spool itself).
   */
  trayUuid: z.string().nullable(),
  /** The spool's full weight in grams as the printer knows it (`tray_weight`); absent when not reported. */
  totalWeightGrams: z.number().nullable().optional()
})
export type AmsSlot = z.infer<typeof amsSlotSchema>

export const printerAmsDryingPhaseSchema = z.enum([
  'idle',
  'starting',
  'drying',
  'cooling',
  'finishing',
  'unknown'
])
export type PrinterAmsDryingPhase = z.infer<typeof printerAmsDryingPhaseSchema>

/**
 * What is wrong with a running drying cycle. A field of its own rather than two more phases: a client
 * older than the server rejects a status with a phase it does not know, and ignores a field it does not.
 */
export const printerAmsDryingFaultSchema = z.enum(['error', 'heatOutOfControl'])
export type PrinterAmsDryingFault = z.infer<typeof printerAmsDryingFaultSchema>

/**
 * Why the printer will not start a drying cycle now, from `dry_sf_reason` (an AMS or one of its
 * zones) or the drying module's `forbid_reason`. Mirrors BambuStudio's `DevAms::CannotDryReason`;
 * a code this list does not know reads as `busy`, the text Studio shows for one.
 */
export const printerAmsDryingBlockedReasonSchema = z.enum([
  'taskOccupied',
  'insufficientPower',
  'amsBusy',
  'filamentAtOutlet',
  'starting',
  'unsupportedIn2dMode',
  'dryingInProgress',
  'upgrading',
  'powerNotConnected',
  'stopping',
  'filamentAtOutletManualUnload',
  'busy'
])
export type PrinterAmsDryingBlockedReason = z.infer<typeof printerAmsDryingBlockedReasonSchema>

/** A reading taken inside the part of a unit that is heated for drying. */
export const amsDryingChamberSchema = z.object({
  temperature: z.number().nullable(),
  humidityPercent: z.number().min(0).max(100).nullable()
})

/**
 * The P3C's optional drying module (`print.device.ht`), which heats two slots of the AMS-3P. It is
 * not an AMS: its cycle is reported through the unit's ordinary drying fields, and this adds what
 * only the module has.
 */
export const amsDryingModuleSchema = z.object({
  /** Whether the module's own power adapter is plugged in; null when the printer does not say. */
  powerConnected: z.boolean().nullable(),
  /** Target temperature of the running cycle, in C. */
  targetTemperature: z.number().nullable()
})
export type AmsDryingModule = z.infer<typeof amsDryingModuleSchema>

export const amsUnitSchema = z.object({
  unitId: z.number().int().min(0),
  /**
   * AMS generation (classic AMS, AMS 2 Pro, AMS HT, ...). Determines how a slot
   * maps to a global tray index for `ams_mapping`; use `amsTrayIndex()` from
   * `ams-tray-index.ts` rather than recomputing `unitId * 4 + slotId`, which is
   * wrong for AMS HT (N3S) units whose ids run 128-152.
   */
  type: amsUnitTypeSchema,
  /** Physical extruder/nozzle this AMS unit feeds on dual-nozzle machines, when known. */
  nozzleId: z.number().int().min(0).nullable(),
  /**
   * Filament Track Switch input this unit is connected through (`'A'` / `'B'`),
   * from `info` bits 24-27 when the extruder nibble reads `0xE`. A unit routed
   * through the switch is reachable by both extruders, so `nozzleId` stays
   * `null`. Absent/null on printers without an FTS.
   */
  switchInput: z.enum(['A', 'B']).nullable().optional(),
  /** AMS 2 Pro / AMS HT units expose remote drying controls. */
  supportDrying: z.boolean(),
  /** Remaining drying time, in minutes, when the unit reports it. */
  dryTimeRemainingMinutes: z.number().int().nonnegative().nullable(),
  /** Whether the unit currently appears to be in a drying cycle. */
  dryingActive: z.boolean(),
  /** Best-effort phase label derived from the AMS drying status bits. */
  dryingPhase: printerAmsDryingPhaseSchema.optional(),
  /** Set while the unit reports that its drying cycle went wrong. A value from a newer server reads as none. */
  dryingFault: printerAmsDryingFaultSchema.nullable().optional().catch(null),
  /** Current/last reported drying filament profile identifier. */
  dryFilament: z.string().nullable(),
  /** Current/last reported drying target temperature, in C. */
  dryTemperature: z.number().nullable(),
  /** Current/last reported drying duration, in hours. */
  dryDurationHours: z.number().int().nonnegative().nullable(),
  /**
   * Relative humidity as an actual percentage (0-100). Only newer AMS units
   * (AMS 2 Pro, AMS HT) report this via MQTT `humidity_raw`. `null` when the
   * unit only exposes a coarse 1-5 level (see `humidityLevel`).
   */
  humidityPercent: z.number().min(0).max(100).nullable(),
  /**
   * Coarse humidity level reported by older AMS units via MQTT `humidity`,
   * where 1 means "very dry" and 5 means "wet". Always present on real AMS
   * hardware; prefer `humidityPercent` for display when available.
   */
  humidityLevel: z.number().int().min(1).max(5).nullable(),
  temperature: z.number().nullable(),
  /**
   * Zone the start-drying command names, on a unit that reports drying zones (`zone_info`). Absent
   * on a unit that dries as a whole, which is every AMS 2 Pro and AMS HT seen so far.
   */
  dryingZoneId: z.number().int().min(0).optional(),
  /** Zero-based slots a drying cycle heats, when that is not every slot of the unit. */
  dryingSlots: z.array(z.number().int().min(0)).optional(),
  /** Readings inside the heated zone or module, when the unit's own readings are of the rest. */
  dryingChamber: amsDryingChamberSchema.optional(),
  /** Why the printer refuses to start drying now; absent when it reports nothing. */
  dryingBlockedReasons: z.array(printerAmsDryingBlockedReasonSchema).optional(),
  /** Present when the P3C's drying module is what dries this unit. */
  dryingModule: amsDryingModuleSchema.optional(),
  slots: z.array(amsSlotSchema)
})
export type AmsUnit = z.infer<typeof amsUnitSchema>

/** One AMS slot, or an external spool by its virtual tray id with slot 0. */
export const amsSlotAddressSchema = z.object({
  amsId: z.number().int().min(0).max(255),
  slotId: z.number().int().min(0).max(15)
})
export type AmsSlotAddress = z.infer<typeof amsSlotAddressSchema>

export const printerAmsSettingsSchema = z.object({
  detectOnInsert: z.boolean().nullable(),
  detectOnPowerup: z.boolean().nullable(),
  remainEnabled: z.boolean().nullable(),
  autoRefill: z.boolean().nullable(),
  supportFilamentBackup: z.boolean().nullable(),
  /** Whether the user may choose backup spools by hand; absent when the printer does not say. */
  canChooseBackups: z.boolean().optional(),
  /** Groups of spools that take over from each other, first used first; absent when not reported. */
  backupGroups: z.array(z.object({
    /** The printer's own name for the group, which resetting it needs. */
    id: z.string().min(1).optional(),
    slots: z.array(amsSlotAddressSchema.extend({
      /** Added by hand (true) or grouped by the printer itself (false); absent when it does not say. */
      manual: z.boolean().optional()
    }))
  })).optional()
})
export type PrinterAmsSettings = z.infer<typeof printerAmsSettingsSchema>

export const printerFilamentChangeSchema = z.object({
  currentStepIndex: z.number().int().min(0).nullable(),
  currentStepLabel: z.string().nullable(),
  steps: z.array(z.string()),
  /** The slots this change covers, in order; absent when the printer does not name them. */
  slots: z.array(amsSlotAddressSchema).optional(),
  /** Which of `slots` is under way; null while none is, as when several are pulled out together. */
  currentSlotIndex: z.number().int().min(0).nullable().optional(),
  /** The steps of each slot, kept so a report that only moves on to the next one can use them. */
  slotSteps: z.array(z.array(z.string())).optional(),
  direction: z.enum(['load', 'unload']).optional(),
  /** The change stopped on a problem and can be retried (`print.ams.stat`). */
  failed: z.boolean().optional(),
  /**
   * Older protocol only: the printer's own stage (`stg_cur`) says it is loading or unloading, and
   * `finishing` once its last step ended while that stage did not. Absent in any other stage.
   */
  printerStage: z.enum(['changing', 'finishing']).optional()
})
export type PrinterFilamentChange = z.infer<typeof printerFilamentChangeSchema>

/**
 * Bambu models the built-in manual spool holder as a virtual tray rather than
 * as part of an AMS. `255` is the main/right extruder's external spool and
 * `254` is the deputy/left extruder's external spool on dual-nozzle machines. A printer whose rack
 * feeds each hotend directly (H3C, P3C) reports one per hotend, counting down from `255`.
 */
export const virtualTrayAmsIdSchema = z.number().int().min(VIRTUAL_TRAY_MIN_ID).max(VIRTUAL_TRAY_MAIN_ID)
export type VirtualTrayAmsId = z.infer<typeof virtualTrayAmsIdSchema>

export const externalSpoolSchema = z.object({
  /** PS identity; MQTT type/preset fields remain the hardware compatibility settings. */
  materialIdentity: slotMaterialIdentitySchema.nullable().optional(),
  /** Virtual tray id: `255` main/right, `254` deputy/left, or `255 - n` for racked hotend `n`. */
  amsId: virtualTrayAmsIdSchema,
  /** Physical extruder/nozzle this external spool feeds, when known. */
  nozzleId: z.number().int().min(0).nullable(),
  trayName: z.string().nullable(),
  filamentType: z.string().nullable(),
  color: z.string().nullable(),
  /** Full normalized tray palette (`#RRGGBB`), including Bambu multi-color spools. */
  colors: z.array(z.string()),
  /** How solid a translucent filament's colour is, 0 to 1. Absent for an opaque one. Only for drawing it. */
  opacity: z.number().min(0).max(1).optional(),
  remainPercent: z.number().min(0).max(100).nullable(),
  /** Whether this manual spool is currently routed to an active extruder. */
  active: z.boolean(),
  /** Bambu filament preset id reported by the printer, e.g. `GFA00`. */
  trayInfoIdx: z.string().nullable(),
  /** Selected pressure-advance calibration index; `-1` means printer default. */
  caliIdx: z.number().int().nullable(),
  /** Reported pressure-advance K value, when present. */
  k: z.number().nullable(),
  /** RFID/Bambu tray UUID. Usually null for manual external spools. */
  trayUuid: z.string().nullable(),
  /** The spool's full weight in grams as the printer knows it (`tray_weight`); absent when not reported. */
  totalWeightGrams: z.number().nullable().optional()
})
export type ExternalSpool = z.infer<typeof externalSpoolSchema>

export const printerPressureAdvanceProfileSchema = z.object({
  caliIdx: z.number().int().min(0),
  filamentId: z.string(),
  settingId: z.string(),
  name: z.string().nullable(),
  kValue: z.number(),
  nCoef: z.number().nullable(),
  nozzleDiameter: z.string().nullable(),
  confidence: z.number().int().nullable(),
  /** The nozzle the printer filed it under, such as `HH00-0.4`; what a delete has to name. */
  nozzleId: z.string().nullable().optional()
})
export type PrinterPressureAdvanceProfile = z.infer<typeof printerPressureAdvanceProfileSchema>

/** A listed profile's own `nozzleId`, as a command names it back to the printer. */
const pressureAdvanceNozzleIdSchema = z.string().regex(/^[\w.-]{1,40}$/).nullable().optional()

export const printerPressureAdvanceProfilesResponseSchema = z.object({
  profiles: z.array(printerPressureAdvanceProfileSchema)
})
export type PrinterPressureAdvanceProfilesResponse = z.infer<typeof printerPressureAdvanceProfilesResponseSchema>

/**
 * Print-dispatch tray mapping values. Standard AMS trays use the global tray
 * index computed by `amsTrayIndex()` (classic `ams_id * 4 + slot_id` = 0-15, but
 * AMS HT / N3S units run 128-152), while external spools use Bambu's virtual
 * tray ids (`255` main/right, `254` deputy/left). Validation defers to
 * `isPhysicalAmsTrayIndex` so the accepted ranges stay in one place, an old flat
 * `max(15)` cap silently rejected every H2/H2D print that touched an AMS HT slot.
 */
export const printerTrayMappingSchema = z.union([
  z.number().int().refine(isPhysicalAmsTrayIndex, { message: validationMessage('validation.printers.tray-index') }),
  virtualTrayAmsIdSchema
])
export type PrinterTrayMapping = z.infer<typeof printerTrayMappingSchema>

/**
 * One entry of an `ams_mapping` ARRAY: a tray, or {@link AMS_TRAY_UNMAPPED} for a filament
 * index with no tray.
 *
 * Separate from {@link printerTrayMappingSchema} because they answer different questions.
 * That one is "is this a tray?", and -1 is not one; this one is "may this appear at
 * position `i` of a positional mapping?", and -1 must, because the array is indexed by
 * project filament and a plate rarely uses every filament. BambuStudio writes -1 in exactly
 * those positions (see {@link AMS_TRAY_UNMAPPED}), the dispatcher's own plate pruning
 * writes it, the queue's matcher writes it for a slot it could not fill, and every guard
 * that walks a mapping skips entries below zero.
 *
 * It was the missing half of this pair that made an override-less re-print of any
 * multi-filament plate fail validation before it could dispatch.
 */
export const amsMappingEntrySchema = z.union([
  printerTrayMappingSchema,
  z.literal(AMS_TRAY_UNMAPPED)
])
export type AmsMappingEntry = z.infer<typeof amsMappingEntrySchema>

export const printerNozzleSchema = z.object({
  /** 0 = right/default, 1 = left/deputy on dual-nozzle machines. */
  extruderId: z.number().int().min(0),
  diameter: z.string().regex(/^\d+(?:\.\d+)?$/).nullable(),
  /** Raw Bambu nozzle type code such as `HS00`, `HS01`, `HH01`. */
  typeCode: z.string().nullable(),
  /** Human-friendly material family derived from the type code suffix. */
  material: printerNozzleMaterialSchema.nullable(),
  /** Human-friendly flow family derived from the type code. */
  flow: printerNozzleFlowSchema.nullable(),
  currentTemp: z.number().nullable(),
  targetTemp: z.number().nullable()
})
export type PrinterNozzle = z.infer<typeof printerNozzleSchema>

/**
 * H2C nozzle-changer (rack/magazine) support. The H2C has one static left nozzle
 * and a swappable right-side nozzle system: a rack holding spare hotends the
 * printer auto-swaps mid-print. Bambu reports this under `device.nozzle` (the
 * nozzle list, each flagged mounted-vs-in-rack) plus `device.holder` (rack
 * motion state). Only H2C-class machines report a rack; on everything else
 * `PrinterStatus.nozzleRack` stays `null` and no rack UI renders.
 *
 * On the H2C swaps are automatic during prints, and `controlNozzleRack` only homes or raises the
 * rack and re-reads the parked hotend metadata. A direct-feed rack (H3C, P3C) can also be asked to
 * pick one hotend up or put it back (`moveNozzleRackHotend`).
 *
 * NOTE: the wire shapes here mirror BambuStudio's `DevNozzleSystemParser`
 * (`DevNozzleSystem.cpp`) but have NOT yet been verified against a live H2C
 * report. Keep the parser defensive.
 */
export const nozzleRackStatusSchema = z.enum([
  'idle',
  'hotendCentre',
  'toolheadCentre',
  'calibrateHotendRack',
  'waitHotendHeating',
  'cutMaterial',
  'unlockHotend',
  'liftHotendRack',
  'placeHotend',
  'pickHotend',
  'lockHotend',
  'move',
  'refreshHotendInfo',
  'unknown'
])
export type NozzleRackStatus = z.infer<typeof nozzleRackStatusSchema>

export const nozzleRackPositionSchema = z.enum(['unknown', 'aTop', 'bTop', 'centre'])
export type NozzleRackPosition = z.infer<typeof nozzleRackPositionSchema>

/**
 * How the rack is built. `ab` is the H2C's: two rows of spares beside a fixed left nozzle, fed
 * through the toolhead. `direct` is the H3C's and P3C's: one row where every hotend keeps its own
 * filament path, so a filament source decides which hotend prints it.
 */
export const nozzleRackLayoutSchema = z.enum(['ab', 'direct'])
export type NozzleRackLayout = z.infer<typeof nozzleRackLayoutSchema>

/** What a hotend says about itself. `unknown` is the printer's own word: it could not identify it. */
export const nozzleRackHotendHealthSchema = z.enum(['normal', 'abnormal', 'unknown'])
export type NozzleRackHotendHealth = z.infer<typeof nozzleRackHotendHealthSchema>

export const nozzleRackFilamentEngagementSchema = z.enum(['none', 'suspect', 'engaged'])
export type NozzleRackFilamentEngagement = z.infer<typeof nozzleRackFilamentEngagementSchema>

/**
 * What a rack position holds, from the first letter of its type code. Only a `nozzle` is a hotend: a
 * cutter, pen, laser or fan takes no filament. `other` is a code BambuStudio reads as no tool at all.
 */
export const rackToolKindSchema = z.enum(['nozzle', 'cutter', 'pen', 'laser', 'fan', 'other'])
export type RackToolKind = z.infer<typeof rackToolKindSchema>

/** A single hotend, whether currently mounted on a toolhead or parked in the rack. */
export const nozzleRackSlotSchema = z.object({
  /** Physical nozzle id (`device.nozzle.info[].id` low nibble). */
  nozzleId: z.number().int().min(0),
  /** True when parked in the rack (a spare); false when mounted on a toolhead. */
  onRack: z.boolean(),
  /**
   * Zero-based rack position this hotend belongs to, which it keeps while mounted. Null on a rack
   * that does not report one (H2C), where `nozzleId` is the position of a parked hotend.
   */
  address: z.number().int().min(0).nullable().default(null),
  /** False when the printer reports the position as empty. */
  present: z.boolean().default(true),
  /** What sits here. Absent reads as a nozzle (see `isRackHotend`): the printer named no type. */
  tool: rackToolKindSchema.optional(),
  /** Nozzle diameter in mm as a string, e.g. `0.4`. */
  diameter: z.string().nullable(),
  /** Raw Bambu nozzle type token/code when present (e.g. `hardened_steel` or `HH01`). */
  typeCode: z.string().nullable(),
  material: printerNozzleMaterialSchema.nullable(),
  flow: printerNozzleFlowSchema.nullable(),
  /** Raw wear metric the printer reports for the nozzle, if any (units unverified). */
  wear: z.number().nullable(),
  /** Normalized `#RRGGBB` of the filament last associated with this nozzle, if reported. */
  loadedFilamentColor: z.string().nullable(),
  /** Bambu preset id (`GFA00`) of the filament last used in this nozzle (`fila_id`), if reported. */
  loadedFilamentId: z.string().nullable().optional(),
  /**
   * True only when the printer's `exist` bitmap covered this hotend. `present` reads true when the
   * bitmap is missing, so a rule that must KNOW the hotend is there asks for both.
   */
  presenceReported: z.boolean().optional(),
  /** Whether the hotend's electronics answer (`device.nozzle.hc`, by position); null when not reported. */
  toolConnected: z.boolean().nullable().optional(),
  /** Health from `stat` bits 1-2; null when the printer sent no `stat`, which is not "normal". */
  health: nozzleRackHotendHealthSchema.nullable().optional(),
  /** `stat` bit 0 clear: the printer vouches for the size and type it reports. Null when not reported. */
  infoReliable: z.boolean().nullable().optional(),
  /** Filament sits at this hotend's inlet (`stat` bit 5, or any engagement). Direct-feed racks only. */
  filamentAtInlet: z.boolean().nullable().optional(),
  /** How well that filament is seated (`stat` bits 6-8). `suspect` means it may not be fully loaded. */
  filamentEngagement: nozzleRackFilamentEngagementSchema.nullable().optional(),
  /** The slot or external spool feeding this hotend now (`snow`); null when none or not reported. */
  feedingSlot: amsSlotAddressSchema.nullable().optional(),
  /** Ids of the AMS units plugged into this hotend beside the rack (`bind_ams`). */
  boundAmsIds: z.array(z.number().int().min(0)).optional(),
  /** Seconds this hotend has printed (`p_t`), if reported. */
  printSeconds: z.number().nullable().optional(),
  /** How often this hotend has been picked up (`c_t`), if reported. */
  switchCount: z.number().nullable().optional(),
  /** The hotend's serial number (`sn`), if reported. */
  serialNumber: z.string().nullable().optional()
})
export type NozzleRackSlot = z.infer<typeof nozzleRackSlotSchema>

export const nozzleRackSchema = z.object({
  layout: nozzleRackLayoutSchema.default('ab'),
  /** Current rack motion state. */
  status: nozzleRackStatusSchema,
  /** Reported rack carriage position. */
  position: nozzleRackPositionSchema,
  /** Nozzle id being swapped out during an in-progress change, when reported. */
  replacingFromNozzleId: z.number().int().min(0).nullable(),
  /** Nozzle id being swapped in during an in-progress change, when reported. */
  replacingToNozzleId: z.number().int().min(0).nullable(),
  /** Every known hotend, mounted and parked, sorted by nozzle id. */
  nozzles: z.array(nozzleRackSlotSchema),
  /** How many hotends this re-read covers (`device.nozzle.state` bits 4-7), 0 when none runs; null when not reported. */
  readingCount: z.number().int().min(0).nullable().optional(),
  /** Which of those hotends is being read now, counted from 1 (`device.nozzle.state` bits 8-11). */
  readingIndex: z.number().int().min(0).nullable().optional(),
  /** The motions of the rack change now running, in order (`device.holder.step`); empty or absent when it lists none. */
  steps: z.array(nozzleRackStatusSchema).optional(),
  /**
   * The job the rack is running (`device.holder.job`): 0 none, 1 picking, 2 placing, 3 changing.
   * Null or absent when the printer has not said, which is not the same as none.
   */
  job: z.number().int().nullable().optional(),
  /**
   * The zero-based positions that have completed docking calibration (`device.holder.info2` bits 5-20),
   * empty when none has. Null or absent when the printer has not said. Direct-feed racks only.
   */
  dockingCalibratedPositions: z.array(z.number().int().min(0)).nullable().optional()
})
export type NozzleRack = z.infer<typeof nozzleRackSchema>

/**
 * Bambu Filament Track Switch (FTS) state, reported by FTS-capable firmware
 * via `print.aux` bit 29 (installed) and `print.device.fila_switch`. The
 * switch has two AMS-side inputs (A/B) and two extruder-side outputs; AMS
 * units connected through it are reachable by BOTH extruders (their `info`
 * extruder nibble reads `0xE` and `AmsUnit.switchInput` names the input).
 * `null` on printers that never report the module. Mirrors BambuStudio's
 * `DevFilaSwitch::ParseFilaSwitchInfo`.
 */
export const filamentTrackSwitchSchema = z.object({
  installed: z.boolean(),
  /** AMS slot connected to switch input A, when detected. */
  inputA: z.object({ amsId: z.number().int(), slotId: z.number().int() }).nullable(),
  /** AMS slot connected to switch input B, when detected. */
  inputB: z.object({ amsId: z.number().int(), slotId: z.number().int() }).nullable(),
  /** Extruder id switch output A feeds (0 = right/main, 1 = left/deputy). */
  outputAExtruderId: z.number().int().nullable(),
  /** Extruder id switch output B feeds (0 = right/main, 1 = left/deputy). */
  outputBExtruderId: z.number().int().nullable(),
  /** True while the switch's calibration routine is stepping. */
  calibrating: z.boolean(),
  /** Filament presence at the switch, when reported (`fila_switch.info` bit 0). */
  filamentPresent: z.boolean().nullable()
})
export type FilamentTrackSwitch = z.infer<typeof filamentTrackSwitchSchema>

/**
 * One firmware the AMS chain can be switched to, from
 * `print.upgrade_state.mc_for_ams_firmware.firmware[]`.
 *
 * The `id` is BambuStudio's `DevAmsSystemIdx`: `0` is the AMS Lite chain, `1` the AMS / AMS 2 Pro /
 * AMS HT chain. It is also what the switch COMMAND carries, so it is a wire value, not an index
 * into our array: never renumber it or infer it from position.
 */
export const amsFirmwareOptionSchema = z.object({
  id: z.number().int(),
  /** Display name as the printer words it, e.g. "AMS Lite". Null when it reports none. */
  name: z.string().nullable(),
  version: z.string().nullable()
})
export type AmsFirmwareOption = z.infer<typeof amsFirmwareOptionSchema>

/**
 * Which firmware the AMS chain is running, and which others it could run.
 *
 * `null` on every printer that does not report `mc_for_ams_firmware`, which today is all of them
 * except the A2L. Mirrors BambuStudio's `DevAmsSystemFirmwareSwitch`, including its capability
 * rule: an EMPTY `options` list means the machine cannot switch (Studio's `SupportSwitchFirmware`
 * is literally "the firmware list is not empty"), so this is a runtime capability and not a
 * per-model table. A1 and A1 mini report none because their AMS Lite hardware is fixed.
 *
 * `currentId` is the selection and `runningId` what is actually loaded; they differ mid-switch,
 * which is exactly when `switching` is true and the UI must not offer another change.
 */
export const amsFirmwareSwitchSchema = z.object({
  options: z.array(amsFirmwareOptionSchema),
  currentId: z.number().int().nullable(),
  runningId: z.number().int().nullable(),
  /** True while the chain is flashing (`status` reads `SWITCHING`). */
  switching: z.boolean()
})
export type AmsFirmwareSwitch = z.infer<typeof amsFirmwareSwitchSchema>

/**
 * Whether this printer can switch its AMS chain firmware at all.
 *
 * BambuStudio's own capability test (`DevAmsSystemFirmwareSwitch::SupportSwitchFirmware`) is
 * literally "the firmware list is not empty", so A1 and A1 mini, whose AMS Lite hardware is fixed,
 * report none. Shared because the API validator refuses on it and the web hides the control on it,
 * and a capability the two disagreed about would offer a control that always 400s.
 */
export function canSwitchAmsType(firmwareSwitch: AmsFirmwareSwitch | null | undefined): boolean {
  return (firmwareSwitch?.options.length ?? 0) > 0
}

export const printerConnectionWarningCodeSchema = z.enum([
  'localConnectionFailed',
  'developerModeDisabled'
])
export type PrinterConnectionWarningCode = z.infer<typeof printerConnectionWarningCodeSchema>

export const printerConnectionWarningSchema = z.object({
  code: printerConnectionWarningCodeSchema,
  message: z.string()
})
export type PrinterConnectionWarning = z.infer<typeof printerConnectionWarningSchema>

/** Recovery controls the vendor HMS action table can map onto PrintStream. */
export const printerHmsActionSchema = z.enum([
  'resume',
  'ignoreHmsError',
  'retryAmsFilamentChange',
  'confirmAmsFilamentExtruded',
  'loadFilament',
  'checkAssistant',
  'jumpToLiveView',
  'stop'
])
export type PrinterHmsAction = z.infer<typeof printerHmsActionSchema>

/** A printer error: an HMS/device error code, message, and vendor-directed actions. */
export const printerErrorSchema = z.object({
  code: z.string(),
  message: z.string().nullable(),
  /** Absent when no per-device vendor table is cached; empty when the table names no supported action. */
  actions: z.array(printerHmsActionSchema).optional()
})
export type PrinterError = z.infer<typeof printerErrorSchema>

/**
 * One firmware module reported in the printer's `info.command=get_version`
 * reply. Bambu firmware is delivered as a single OTA package, but the printer
 * reports each sub-module's installed version separately: the main board
 * (`ota`), each AMS unit (`ams/0`, `ams/1`, ...), and assorted controllers
 * (`mc`, `th`, `esp32`, ...). `ota` is also surfaced as
 * {@link PrinterStatus.firmwareVersion}; the rest let the UI show whether,
 * e.g., an AMS unit is lagging the main firmware.
 */
export const printerFirmwareModuleSchema = z.object({
  /** Module identifier as reported by the printer, e.g. `ota`, `ams/0`, `mc`. */
  name: z.string(),
  /** Installed software version for this module (e.g. `00.00.06.49`). */
  version: z.string(),
  /** Hardware revision string for the module, when the printer reports one. */
  hardwareVersion: z.string().nullable()
})
export type PrinterFirmwareModule = z.infer<typeof printerFirmwareModuleSchema>

export const printerStatusSchema = z.object({
  printerId: z.string(),
  online: z.boolean(),
  stage: printerStageSchema,
  subStage: z.string().nullable(),
  filamentChange: printerFilamentChangeSchema,
  progressPercent: z.number().min(0).max(100).nullable(),
  currentLayer: z.number().int().nonnegative().nullable(),
  totalLayers: z.number().int().nonnegative().nullable(),
  remainingMinutes: z.number().int().nonnegative().nullable(),
  /**
   * The running print's baked pause points as the PRINTER reports them (`print.p_list`), or null
   * when it reports none, which includes firmware too old to know the field, so null means
   * "unknown", never "this print has no pauses". Job-scoped: cleared when the printer moves to a
   * different task. See `@printstream/shared`'s `print-pause-schedule.ts`, and note the fallback
   * for silent firmware rides `PrintJob.pauseSchedule` instead.
   */
  pauseSchedule: printPauseScheduleSchema.nullable().default(null),
  /** Active printer-reported job id (`print.job_id`) when available. */
  jobId: z.string().nullable(),
  /** Active printer-reported task id (`print.task_id`) when available. */
  taskId: z.string().nullable().default(null),
  jobName: z.string().nullable(),
  lastJobName: z.string().nullable(),
  /** Raw MQTT `print.gcode_file`, used to locate externally-started job files on printer storage. */
  gcodeFile: z.string().nullable(),
  /**
   * The firmware says a spool load or unload can be stopped (`flag3` bit 13). Absent when it has not
   * said; some models can by design (`printerModelSupportsFilamentChangeAbort`).
   */
  filamentChangeAbortSupported: z.boolean().optional(),
  bedTemp: z.number().nullable(),
  bedTarget: z.number().nullable(),
  /** Legacy primary/right nozzle temperature fields kept for compatibility. */
  nozzleTemp: z.number().nullable(),
  nozzleTarget: z.number().nullable(),
  /** Per-extruder nozzle temperatures when the printer reports them. */
  nozzles: z.array(printerNozzleSchema),
  /**
   * H2C nozzle-changer state (rack of swappable hotends). `null` on machines
   * without a nozzle rack, which is every model except the H2C. See
   * {@link nozzleRackSchema}.
   */
  nozzleRack: nozzleRackSchema.nullable(),
  filamentTrackSwitch: filamentTrackSwitchSchema.nullable().optional(),
  /** AMS chain firmware selection; null unless the printer reports `mc_for_ams_firmware`. */
  amsFirmwareSwitch: amsFirmwareSwitchSchema.nullable().optional(),
  chamberTemp: z.number().nullable(),
  chamberTarget: z.number().nullable(),
  fanGearSpeed: z.number().nullable(),
  partFanPercent: z.number().nullable(),
  auxFanPercent: z.number().nullable(),
  chamberFanPercent: z.number().nullable(),
  /** Reported Wi-Fi RSSI in dBm, for example `-44`. */
  wifiSignalDbm: z.number().nullable(),
  /** Live IPv4 address reported by the printer over MQTT. */
  ipAddress: z.string().nullable(),
  /** Enclosure door state when the printer family reports one. */
  doorOpen: z.boolean().nullable(),
  /** Mode reported by H2/X2 airduct-capable printers. */
  ductMode: printerAirductModeSchema.nullable(),
  /** Selectable air-management modes reported live by the printer. */
  ductAvailableModes: z.array(printerSelectableAirductModeSchema),
  /** Per-light-node state reported by the printer. `null` means not applicable. */
  lightModes: printerLightModesSchema,
  /** Which light nodes are actually available on this printer. */
  lightCapabilities: printerLightCapabilitiesSchema,
  /** Printer-provided warning bit for turning off the chamber light mid-task. */
  chamberLightOffRequiresConfirm: z.boolean(),
  /** Legacy primary chamber-light state kept for quick-toggle compatibility. */
  lightOn: z.boolean().nullable(),
  speedLevel: z.number().int().nullable(),
  /** Which report-driven command transports the firmware currently advertises. */
  commandTransport: printerCommandTransportSchema,
  /** Resolved send-dialog options, including any live defaults reported by the printer. */
  printStartOptions: z.lazy(() => printerPrintStartOptionsSchema).optional(),
  printOptions: printerPrintOptionsSchema,
  deviceError: printerErrorSchema.nullable(),
  hmsErrors: z.array(printerErrorSchema),
  amsSettings: printerAmsSettingsSchema,
  ams: z.array(amsUnitSchema),
  externalSpools: z.array(externalSpoolSchema),
  /**
   * Currently-installed firmware version (e.g. `01.08.05.00`) reported by the
   * printer's `info.command=get_version` response for the `ota` module. Null
   * until the printer has answered the version request after a fresh connect.
   */
  firmwareVersion: z.string().nullable(),
  /**
   * Per-module firmware versions from the same `get_version` reply (main
   * board, each AMS unit, controllers). Empty until the printer answers the
   * version request, or on firmware that does not report a module list.
   */
  firmwareModules: z.array(printerFirmwareModuleSchema).default([]),
  /**
   * Whether the printer reports an SD card inserted. Null when the printer
   * has not yet sent a state-bearing report (no information either way).
   */
  sdCardPresent: z.boolean().nullable(),
  /**
   * Instance `identify_id`s the firmware reports as skipped for the current print
   * (`print.s_obj`). Null until the printer has sent a state-bearing report: older
   * firmware never does. Defaulted so payloads produced before this field existed
   * still parse.
   */
  skippedObjectIds: z.array(z.number().int()).nullable().default(null),
  /**
   * LAN connection-mode warnings from the bridge's periodic connection probe
   * (e.g. the printer is reachable but rejected the LAN connection because
   * LAN-only / developer mode is off). Empty when the connection looks healthy
   * or has not been probed yet.
   */
  connectionWarnings: z.array(printerConnectionWarningSchema).default([]),
  observedAt: z.string()
})
export type PrinterStatus = z.infer<typeof printerStatusSchema>

export const printerFanIdSchema = z.enum(['part', 'aux', 'chamber'])
export type PrinterFanId = z.infer<typeof printerFanIdSchema>

export const printerSpeedLevelSchema = z.number().int().min(1).max(4)
export type PrinterSpeedLevel = z.infer<typeof printerSpeedLevelSchema>

/** Limits of a spool weight the printer accepts, from BambuStudio's `DevFilamentWeight`. */
export const FILAMENT_WEIGHT_MIN_GRAMS = 1
export const FILAMENT_WEIGHT_MAX_GRAMS = 10000
/** A Bambu-tagged spool may not be said to hold more than this. */
export const FILAMENT_WEIGHT_RFID_MAX_REMAIN_GRAMS = 1000

export const printerCommandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('pause') }),
  z.object({ type: z.literal('resume') }),
  z.object({ type: z.literal('ignoreHmsError') }),
  z.object({ type: z.literal('retryAmsFilamentChange') }),
  z.object({ type: z.literal('confirmAmsFilamentExtruded') }),
  /** Stop a spool load or unload that is running outside a print. */
  z.object({ type: z.literal('stopAmsFilamentChange') }),
  z.object({ type: z.literal('stop') }),
  z.object({ type: z.literal('light'), node: printerControllableLightNodeSchema, on: z.boolean() }),
  z.object({ type: z.literal('setAirductMode'), mode: printerSelectableAirductModeSchema }),
  z.object({
    type: z.literal('setPrintOption'),
    option: printerPrintOptionKeySchema,
    enabled: z.boolean(),
    sensitivity: printerPrintOptionSensitivitySchema.optional()
  }),
  z.object({ type: z.literal('setPurifyAirAtPrintEnd'), mode: printerPurifyAirModeSchema }),
  z.object({ type: z.literal('setOpenDoorDetection'), mode: printerDoorDetectionModeSchema }),
  z.object({ type: z.literal('setSmartNozzleBlobDetection'), mode: printerSmartNozzleBlobModeSchema }),
  z.object({ type: z.literal('setCameraResolution'), resolution: printerCameraResolutionSchema }),
  z.object({
    type: z.literal('controlNozzleRack'),
    /** `raiseA`/`raiseB` move the H2C's two rows; `raise`/`lower` move a direct-feed rack's one row. */
    action: z.enum(['home', 'raiseA', 'raiseB', 'raise', 'lower', 'refreshAll'])
  }),
  /**
   * Pick a hotend up from a direct-feed rack, or put the mounted one back. `address` is the
   * zero-based rack position; for `place` it must be the mounted hotend's own position.
   */
  z.object({
    type: z.literal('moveNozzleRackHotend'),
    action: z.enum(['pick', 'place']),
    address: z.number().int().min(0).max(15)
  }),
  /** Read one hotend's details again. `address` is its zero-based rack position, on either rack layout. */
  z.object({ type: z.literal('rereadNozzleRackHotend'), address: z.number().int().min(0).max(15) }),
  z.object({ type: z.literal('refresh') }),
  z.object({
    type: z.literal('setNozzleTemperature'),
    extruderId: z.number().int().min(0).max(1).default(0),
    target: z.number().int().min(0).max(320)
  }),
  z.object({
    type: z.literal('setBedTemperature'),
    target: z.number().int().min(0).max(120)
  }),
  z.object({
    type: z.literal('setChamberTemperature'),
    target: z.number().int().min(0).max(65)
  }),
  z.object({
    type: z.literal('setFanSpeed'),
    fan: printerFanIdSchema,
    percent: z.number().int().min(0).max(100)
  }),
  z.object({
    type: z.literal('setPrintSpeed'),
    level: printerSpeedLevelSchema
  }),
  z.object({
    type: z.literal('moveAxis'),
    axis: z.enum(['X', 'Y', 'Z']),
    distanceMm: z.union([z.literal(-10), z.literal(-1), z.literal(1), z.literal(10)])
  }),
  z.object({ type: z.literal('homeAxes') }),
  z.object({
    type: z.literal('extrudeFilament'),
    extruderId: z.number().int().min(0).max(1).default(0),
    distanceMm: z.union([z.literal(-10), z.literal(-1), z.literal(1), z.literal(10)])
  }),
  z.object({
    type: z.literal('setAmsUserSettings'),
    startupReadOption: z.boolean(),
    trayReadOption: z.boolean(),
    calibrateRemainFlag: z.boolean()
  }),
  z.object({
    type: z.literal('setAmsFilamentBackup'),
    enabled: z.boolean()
  }),
  /** Make `backup` take over when `main`, or the last spool already behind it, runs out. */
  z.object({ type: z.literal('addAmsBackup'), main: amsSlotAddressSchema, backup: amsSlotAddressSchema }),
  z.object({ type: z.literal('removeAmsBackup'), spool: amsSlotAddressSchema }),
  /** Move `spool` within its group: right behind `member`, or in front of it to be used first. */
  z.object({
    type: z.literal('moveAmsBackup'),
    spool: amsSlotAddressSchema,
    member: amsSlotAddressSchema,
    asFirst: z.boolean()
  }),
  /** Take every spool added by hand out of a group again. `groupId` is the printer's name for it. */
  z.object({ type: z.literal('resetAmsBackups'), groupId: z.string().min(1).max(200) }),
  /** Load or unload several slots at once, on a printer with a hotend per slot. */
  z.object({
    type: z.literal('changeAmsSpools'),
    action: z.enum(['load', 'unload']),
    slots: z.array(amsSlotAddressSchema).min(1).max(16)
  }),
  /**
   * Flash the AMS chain onto a different firmware (AMS Lite vs AMS/AMS 2 Pro/AMS HT).
   *
   * `firmwareId` is the wire id from {@link amsFirmwareOptionSchema}, NOT an index into the
   * reported options. Unbounded on purpose: today only 0 and 1 exist, but the value is Bambu's to
   * extend and a `max()` here would reject a new chain type as malformed rather than pass it on.
   */
  z.object({
    type: z.literal('switchAmsFirmware'),
    firmwareId: z.number().int().min(0)
  }),
  /**
   * Reset the AMS chain's id sequence ("Arrange AMS order"). Takes no parameters: it disconnects
   * every unit at once, and the user reconnects them in the order they want.
   */
  z.object({
    type: z.literal('resetAmsOrder')
  }),
  z.object({
    type: z.literal('startAmsDrying'),
    amsId: z.number().int().min(0),
    filamentType: z.string().trim().min(1).max(64),
    temperature: z.number().int().min(30).max(90),
    // BambuStudio 2.9 raised its own limit from 24 to 72 hours (`AMS_DRY_MAX_HOUR`).
    durationHours: z.number().int().min(1).max(72),
    rotateTray: z.boolean().default(false),
    // Up to 165: a nozzle rack's AMS is sent the material's softening point, which is 150 for nylon.
    coolingTemp: z.number().int().min(0).max(165).default(50),
    closePowerConflict: z.boolean().default(false),
    /**
     * Caller has seen the heat-distortion warnings for the filament loaded in
     * the unit (see `assessAmsDryingRisk`) and chose to proceed anyway. The
     * API rejects a risky temperature without this flag.
     */
    acknowledgeRisks: z.boolean().default(false)
  }),
  z.object({
    type: z.literal('stopAmsDrying'),
    amsId: z.number().int().min(0)
  }),
  z.object({
    type: z.literal('rescanAmsSlot'),
    amsId: z.number().int().min(0),
    slotId: z.number().int().min(0).max(15)
  }),
  /**
   * Tell the printer how much a spool weighs in grams, on models that keep the figure (H3C, P3C).
   * An external spool is addressed by its virtual tray id with slot 0.
   */
  z.object({
    type: z.literal('setFilamentWeight'),
    amsId: z.number().int().min(0).max(255),
    slotId: z.number().int().min(0).max(15),
    totalGrams: z.number().int().min(FILAMENT_WEIGHT_MIN_GRAMS).max(FILAMENT_WEIGHT_MAX_GRAMS),
    remainGrams: z.number().int().min(FILAMENT_WEIGHT_MIN_GRAMS).max(FILAMENT_WEIGHT_MAX_GRAMS)
  }),
  /**
   * Start the printer's built-in calibration routine. Firmware expects a
   * bitmask assembled from the selected routines, carried by
   * `print.command=calibration`.
   */
  z.object({
    type: z.literal('calibrate'),
    xcam: z.boolean().default(false),
    bedLeveling: z.boolean().default(false),
    vibration: z.boolean().default(false),
    motorNoise: z.boolean().default(false),
    nozzleOffset: z.boolean().default(false),
    highTempHeatbed: z.boolean().default(false),
    nozzleClumping: z.boolean().default(false)
  }),
  z.object({
    type: z.literal('clearHmsErrors'),
    /**
     * If provided, only this HMS code is acknowledged. Omit to clear all
     * currently reported errors. Codes are the dotted/underscored
     * 32-character strings reported in `print.hms[].code`.
     */
    code: z.string().min(1).max(64).optional()
  }),
  z.object({ type: z.literal('skipObjects'), objectIds: z.array(z.number().int()) }),
  z.object({
    type: z.literal('setAmsSlot'),
    /** Local identity only, never serialized into MQTT. Null clears a manual assignment. */
    materialIdentity: slotMaterialIdentitySchema.nullable().optional(),
    /** 0-based AMS unit id (`A` = 0, `B` = 1, ...). */
    amsId: z.number().int().min(0),
    /** 0-based slot index within the unit (0..3 for a standard AMS). */
    slotId: z.number().int().min(0).max(15),
    /** Bambu filament preset id (e.g. `GFA00` for Bambu PLA Basic). Empty for custom. */
    trayInfoIdx: z.string().max(32).default(''),
    /** Tray color as 8-character hex with alpha (`RRGGBBAA`), no leading `#`. */
    trayColor: z
      .string()
      .regex(/^[0-9A-Fa-f]{6,8}$/, validationMessage('validation.printers.color-hex')),
    /** Filament type label, e.g. `PLA`, `PETG`. */
    trayType: z.string().min(1).max(32),
    nozzleTempMin: z.number().int().min(0).max(500),
    nozzleTempMax: z.number().int().min(0).max(500)
  }),
  /**
   * Reset an AMS slot to empty/unconfigured. Mirrors BambuStudio's
   * "reset" flow: an `ams_filament_setting` with all fields blanked.
   */
  z.object({
    type: z.literal('resetAmsSlot'),
    amsId: z.number().int().min(0),
    slotId: z.number().int().min(0).max(15)
  }),
  z.object({
    type: z.literal('loadAmsFilament'),
    amsId: z.number().int().min(0),
    slotId: z.number().int().min(0).max(15),
    extruderId: z.number().int().min(0).max(1).optional(),
    nozzleTemp: z.number().int().min(0).max(500).default(220),
    /** What the filament now in the nozzle is cut and pulled back at; left out when nothing is loaded. */
    currentNozzleTemp: z.number().int().min(0).max(500).optional()
  }),
  z.object({
    type: z.literal('unloadAmsFilament'),
    amsId: z.number().int().min(0),
    slotId: z.number().int().min(0).max(15),
    extruderId: z.number().int().min(0).max(1).optional(),
    nozzleTemp: z.number().int().min(0).max(500).default(220)
  }),
  z.object({
    type: z.literal('setExternalSpool'),
    /** Local identity only, never serialized into MQTT. Null clears a manual assignment. */
    materialIdentity: slotMaterialIdentitySchema.nullable().optional(),
    amsId: virtualTrayAmsIdSchema,
    /** Bambu filament preset id (e.g. `GFA00` for Bambu PLA Basic). Empty for custom. */
    trayInfoIdx: z.string().max(32).default(''),
    /** Tray color as 8-character hex with alpha (`RRGGBBAA`), no leading `#`. */
    trayColor: z
      .string()
      .regex(/^[0-9A-Fa-f]{6,8}$/, validationMessage('validation.printers.color-hex')),
    /** Filament type label, e.g. `PLA`, `PETG`. */
    trayType: z.string().min(1).max(32),
    nozzleTempMin: z.number().int().min(0).max(500),
    nozzleTempMax: z.number().int().min(0).max(500)
  }),
  z.object({
    type: z.literal('resetExternalSpool'),
    amsId: virtualTrayAmsIdSchema
  }),
  z.object({
    type: z.literal('loadExternalSpool'),
    amsId: virtualTrayAmsIdSchema,
    extruderId: z.number().int().min(0).max(1).optional(),
    nozzleTemp: z.number().int().min(0).max(500).default(220),
    /** What the filament now in the nozzle is cut and pulled back at; left out when nothing is loaded. */
    currentNozzleTemp: z.number().int().min(0).max(500).optional()
  }),
  z.object({
    type: z.literal('unloadExternalSpool'),
    amsId: virtualTrayAmsIdSchema,
    extruderId: z.number().int().min(0).max(1).optional(),
    nozzleTemp: z.number().int().min(0).max(500).default(220)
  }),
  z.object({
    type: z.literal('selectAmsPressureAdvanceProfile'),
    amsId: z.number().int().min(0),
    slotId: z.number().int().min(0).max(15),
    caliIdx: z.number().int().min(-1),
    filamentId: z.string().max(32).default(''),
    nozzleDiameter: z.string().max(8).default('0.4'),
    extruderId: z.number().int().min(0).max(1).default(0)
  }),
  z.object({
    type: z.literal('createAmsPressureAdvanceProfile'),
    amsId: z.number().int().min(0),
    slotId: z.number().int().min(0).max(15),
    kValue: z.number().refine(isPressureAdvanceProfileKValue),
    filamentId: z.string().max(32).default(''),
    settingId: z.string().max(64).default(''),
    profileName: z.string().trim().min(1).max(PRESSURE_ADVANCE_PROFILE_NAME_MAX_LENGTH),
    nozzleDiameter: z.string().max(8).default('0.4'),
    extruderId: z.number().int().min(0).max(1).default(0),
    /**
     * The stored profile to overwrite, as Bambu Studio's Edit does. It keeps its index, so other slots
     * that use it keep working, and nothing is lost if the printer refuses. Absent for a new profile.
     */
    replaces: z.object({
      caliIdx: z.number().int().min(0),
      nozzleId: pressureAdvanceNozzleIdSchema,
      nCoef: z.number().nullable().optional()
    }).optional()
  }),
  z.object({
    type: z.literal('deleteAmsPressureAdvanceProfile'),
    amsId: z.number().int().min(0),
    slotId: z.number().int().min(0).max(15),
    caliIdx: z.number().int().min(0),
    filamentId: z.string().max(32).default(''),
    nozzleDiameter: z.string().max(8).default('0.4'),
    extruderId: z.number().int().min(0).max(1).default(0),
    /** The listed profile's own `nozzleId`. Without it the slot's nozzle is named. */
    nozzleId: pressureAdvanceNozzleIdSchema
  }),
  /**
   * Directly set the pressure-advance K value for an AMS slot. Sends
   * `extrusion_cali_set` with a flat `tray_id`/`k_value` payload, NOT the
   * `filaments[]` structure the profile commands use, mirroring how BambuStudio
   * saves a manual PA entry.
   *
   * **API-only: nothing in the web app calls this.** The AMS slot editor manages K
   * through the profile commands (`createAmsPressureAdvanceProfile` then
   * `selectAmsPressureAdvanceProfile`, in that order: creating a profile without
   * selecting it does not apply it). This variant stays for direct API consumers and
   * for firmware that has no profile support; do not wire it into the slot editor as
   * a shortcut, or a slot ends up with a K value no profile accounts for.
   */
  z.object({
    type: z.literal('setAmsKValue'),
    amsId: z.number().int().min(0),
    slotId: z.number().int().min(0).max(15),
    /** Pressure-advance K value, typical range 0..0.3. */
    kValue: z.number().min(0).max(MAX_PA_K_VALUE),
    /** Filament preset id to associate with the K profile. Optional. */
    filamentId: z.string().max(32).default(''),
    /** Optional nozzle diameter string (e.g. `0.4`). */
    nozzleDiameter: z.string().max(8).default('0.4'),
    /** Optional nozzle temperature reference (deg C). */
    nozzleTemp: z.number().int().min(0).max(500).default(220)
  })
])
export type PrinterCommand = z.infer<typeof printerCommandSchema>

export const printerReorderSchema = z.object({
  orderedIds: z.array(z.string()).min(1)
})
export type PrinterReorder = z.infer<typeof printerReorderSchema>

/**
 * A Bambu printer the API has heard from over its LAN broadcast
 * channel but the user has not yet adopted. The host already knows
 * the IP, serial, model code and friendly name; the LAN access code
 * still has to come from the printer's screen, so it is collected in
 * the Add Printer dialog.
 */
export const discoveredPrinterSchema = z.object({
  bridgeId: z.string().optional(),
  serial: z.string(),
  host: z.string(),
  /** Bambu device-model code (e.g. `BL-P002` for X1C). Best-effort. */
  modelCode: z.string().nullable(),
  /** Resolved short model label (e.g. `X1C`) when we can map the code. */
  model: printerModelSchema,
  /** Friendly name the printer reports for itself, when available. */
  name: z.string().nullable(),
  /** Reported firmware version, when available. */
  firmware: z.string().nullable(),
  /** ISO timestamp of the most recent broadcast received. */
  lastSeenAt: z.string()
})
export type DiscoveredPrinter = z.infer<typeof discoveredPrinterSchema>

export const discoveredPrintersSchema = z.object({
  printers: z.array(discoveredPrinterSchema)
})
export type DiscoveredPrinters = z.infer<typeof discoveredPrintersSchema>

export const printerConnectionValidationInputSchema = printerInputSchema.pick({
  host: true,
  serial: true,
  accessCode: true
})
export type PrinterConnectionValidationInput = z.infer<typeof printerConnectionValidationInputSchema>

export const printerConnectionValidationSchema = z.object({
  ok: z.boolean(),
  mqttReachable: z.boolean(),
  developerModeEnabled: z.boolean().nullable(),
  warnings: z.array(printerConnectionWarningSchema)
})
export type PrinterConnectionValidation = z.infer<typeof printerConnectionValidationSchema>

export const printOnOffAutoModeSchema = z.preprocess((value) => {
  if (value === true) return 'on'
  if (value === false) return 'off'
  return value
}, z.enum(['off', 'on', 'auto']))
export type PrintOnOffAutoMode = z.infer<typeof printOnOffAutoModeSchema>

export const printNozzleOffsetCalibrationModeSchema = z.preprocess((value) => {
  if (value === true) return 'auto'
  if (value === false) return 'off'
  return value
}, z.enum(['off', 'on', 'auto']))
export type PrintNozzleOffsetCalibrationMode = z.infer<typeof printNozzleOffsetCalibrationModeSchema>

export const printTimelapseStorageSchema = z.enum(['external', 'internal'])
export type PrintTimelapseStorage = z.infer<typeof printTimelapseStorageSchema>

/**
 * The print-start knobs a user chooses in the send dialog: the settings that are a
 * PROPERTY OF THE PRINT and so should come back when that print is repeated.
 *
 * This is the BASE that {@link printFromLibrarySchema} spreads, rather than a `.pick()` off
 * it, only because it has to be defined before `printJobSchema` below. Same guarantee
 * either way: there is one declaration of these nine, so a knob cannot be added to the
 * dispatch payload and silently left out of what gets recorded.
 *
 * Recorded per print job (`PrintJob.printOptionsJson`) and replayed by re-print; see
 * `apps/api/src/lib/print-job-options.ts`, which owns both directions.
 *
 * Deliberately EXCLUDES the five `allow*` flags. Those are per-dispatch consent ("I accept
 * this risk right now"), not settings, so replaying one would re-grant a safety bypass the
 * dialog is not showing; they are recorded in the audit log instead, where a consent
 * belongs. Also excludes `plate`/`useAms`/`amsMapping` (their own `PrintJob` columns) and
 * the live hardware facts (`currentPlateType`, `currentNozzleDiameters`), which are read
 * fresh at dispatch and are not a choice at all.
 */
export const printStartOptionSelectionSchema = z.object({
  bedLevel: printOnOffAutoModeSchema.default('on'),
  vibrationCompensation: z.boolean().default(false),
  flowCalibration: printOnOffAutoModeSchema.default('off'),
  firstLayerInspection: z.boolean().default(true),
  timelapse: z.boolean().default(false),
  timelapseStorage: printTimelapseStorageSchema.default('external'),
  externalFilamentChangeAssist: z.boolean().default(false),
  filamentDynamicsCalibration: z.boolean().default(false),
  nozzleOffsetCalibration: printNozzleOffsetCalibrationModeSchema.default('auto')
})
export type PrintStartOptionSelection = z.infer<typeof printStartOptionSelectionSchema>

export const projectFilamentChipSchema = z.object({
  label: z.string(),
  color: z.string().nullable()
})

/** Frozen print setup from the selected plate. Null means this job had no inspectable source. */
export const printJobSetupSchema = z.object({
  printerModel: z.string().nullable(),
  slicedPlateType: z.string().nullable(),
  materialTypes: z.array(z.string()),
  materialPresets: z.array(z.object({ materialType: z.string().nullable(), presetName: z.string() })),
  printerProfileName: z.string().nullable(),
  processProfileName: z.string().nullable(),
  nozzleSizes: z.array(z.string()),
  printSequence: z.enum(['by layer', 'by object']).nullable(),
  slicerName: z.string().nullable(),
  slicerVersion: z.string().nullable(),
  projectVersion: z.string().nullable()
})
export type PrintJobSetup = z.infer<typeof printJobSetupSchema>

export const printJobSchema = z.object({
  faults: z.array(printerFaultSchema).optional(),
  id: z.string(),
  printerId: z.string(),
  printerName: z.string(),
  jobName: z.string(),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  progressPercent: z.number().int().min(0).max(100).nullable(),
  durationSeconds: z.number().int().nullable(),
  result: z.enum(['success', 'failed', 'cancelled', 'unknown']),
  jobKind: z.enum(['file', 'calibration', 'external']),
  calibrationOption: z.number().int().nullable(),
  fileId: z.string().nullable(),
  fileName: z.string().nullable(),
  fileSizeBytes: z.number().int().nonnegative().nullable(),
  /**
   * The project 3MF this print was sliced from, preserved exactly as it was handed to
   * the slicer, plus the settings that produced it. Present only for prints of something
   * this workspace sliced (never for direct uploads or externally started jobs), and
   * cleared once the project is deleted, so a null here means "slice again is not
   * offered", never "look it up somewhere else".
   */
  sourceProjectFileId: z.string().nullable().default(null),
  sourceProjectFileName: z.string().nullable().default(null),
  sliceSettings: preservedSliceSettingsSchema.nullable().default(null),
  projectFilamentChips: z.array(projectFilamentChipSchema),
  plate: z.number().int().positive().nullable(),
  printSetup: printJobSetupSchema.nullable().default(null),
  useAms: z.boolean().nullable(),
  /**
   * Lossy legacy record of the bed-leveling choice, kept for rows written before
   * `printOptions` existed. `true` covers both `'on'` and `'auto'`, which is exactly why
   * it is not the re-print source of truth. Read `printOptions` instead.
   */
  bedLevel: z.boolean().nullable(),
  amsMapping: z.array(amsMappingEntrySchema).nullable(),
  /**
   * The print-start options this print was actually started with, so repeating it repeats
   * those choices rather than the schema defaults or whatever this browser last used.
   *
   * PARTIAL by design, and null when nothing at all was recorded: a field is absent when
   * the job never captured it, which a client must not confuse with a field captured at its
   * default value. Absent means "fall back" to the schema default on either re-print path.
   * Jobs recorded before the
   * options were persisted carry at most `bedLevel`, and externally started prints carry
   * nothing, since their options were never ours to see.
   */
  printOptions: partialWithoutDefaults(printStartOptionSelectionSchema).nullable().default(null),
  /**
   * Instance `identify_id`s this print left out at start (the print dialog's object
   * deselection), so a re-print can start from the same selection. They name placements in this
   * job's file and plate only. Null when every object printed or nothing was recorded.
   */
  skippedInstanceIds: z.array(z.number().int().positive()).nullable().default(null),
  /**
   * Baked pauses scanned out of the G-code this job DISPATCHED, for marking them on the live
   * progress bar. The FALLBACK producer only: a printer reporting `print.p_list` outranks this
   * (see `PrinterStatus.pauseSchedule`), and the browser chooses between them with
   * `resolvePrintPauseSchedule`. Null means nothing was scanned, never that the print has no
   * pauses.
   */
  pauseSchedule: printPauseScheduleSchema.nullable().default(null),
  activity: z.array(auditLogEntrySchema),
  thumbnailPath: z.string().nullable(),
  snapshotPath: z.string().nullable()
})
export type PrintJob = z.infer<typeof printJobSchema>

/**
 * Repairable `project_settings.config` defects. The MEMBERS live here as one list so a new defect
 * cannot be added to the type and forgotten in a schema, every wire schema derives from this.
 * The checks themselves live in `repairs/` (see `collectSettingsRepairReasons`).
 */
export const threeMfSettingsRepairReasons = ['flushMatrix', 'variantIndex', 'filamentIds', 'filamentPhysics', 'inheritsGroup', 'objectExtruder'] as const
export const threeMfSettingsRepairReasonSchema = z.enum(threeMfSettingsRepairReasons)
export type ThreeMfSettingsRepairReason = z.infer<typeof threeMfSettingsRepairReasonSchema>

/**
 * What a stored library file IS. The MEMBERS live here as one list so every schema deriving from
 * them (the file DTO, the remote-import candidate type) cannot name a different set.
 *
 * A PERSISTED value (`LibraryFile.kind`, a plain TEXT column with no DB constraint), so members may
 * be ADDED but never renamed or removed: rows written by an older build keep whatever they were
 * classified as. Files uploaded before a kind existed stay `'other'` and are NOT reclassified at
 * rest -- surfaces that care fall back on the file's extension, as the editor's library picker
 * already does for STEP files predating the `step` kind.
 */
export const LIBRARY_FILE_KINDS = ['3mf', 'gcode', 'stl', 'step', 'obj', 'gltf', 'amf', 'fbx', 'other'] as const

export const libraryFileSchema = z.object({
  id: z.string(),
  name: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  uploadedAt: z.string(),
  kind: z.enum(LIBRARY_FILE_KINDS),
  thumbnailPath: z.string().nullable(),
  folderId: z.string().nullable(),
  compatiblePrinterModels: z.array(printerModelSchema),
  plateTypeChips: z.array(z.string()),
  nozzleSizeChips: z.array(z.string()),
  projectFilamentChips: z.array(projectFilamentChipSchema),
  /** Plates in the 3MF project index; absent or 0 when unknown or not a 3MF. */
  plateCount: z.number().int().nonnegative().optional(),
  /**
   * The derived 3MF metadata (chips, plate count, geometry-only/object-export flags) has not
   * been computed for this file version yet: the API is deriving it in the background and
   * broadcasts a library change when it lands, so a listing showing "processing" self-heals.
   * While true, the metadata fields above are EMPTY, not "known to be absent": the web renders
   * a processing indicator instead of a bare card, and must not latch decisions that depend on
   * them (e.g. `geometryOnly` routing). Only ever set for kinds that carry derived metadata
   * (3mf/gcode); absent means the metadata is settled. Counterpart: `toDto` in the API's
   * library routes + `warmLibraryFileDerivedChips`.
   */
  metadataPending: z.boolean().optional(),
  /**
   * A 3MF with no Bambu project metadata (a vanilla/CAD mesh container). Such a file is
   * not an openable project: the web treats it like STL/STEP (preview-only card, mesh
   * thumbnail, importable into projects). Absent for other kinds and for real projects.
   */
  geometryOnly: z.boolean().optional(),
  /**
   * A single-object 3MF produced by the editor's "Export object as 3MF" (marker-stamped).
   * A full project internally (parts/materials/paint preserved), but its default library
   * treatment is model-like: clicking opens the 3D preview; slicing/editing stays
   * available from explicit menu actions.
   */
  objectExport: z.boolean().optional(),
  /**
   * The project's embedded settings contradict its own machine topology, today a
   * `flush_volumes_matrix` that is not `filaments^2 x extruders`, which a machine retarget to a
   * dual-nozzle printer leaves behind and which BambuStudio reads out of bounds, killing the
   * slice. Advisory: nothing is repaired automatically: the user repairs IN THE EDITOR, where
   * Repair stages the fix as an undoable edit (`SceneEdit.repairSettings`) that a save persists;
   * the print-prep dialog blocks printing a flagged file and points there.
   */
  needsSettingsRepair: z.boolean().optional(),
  /**
   * WHICH invariants the project breaks, so a repair prompt can describe the user's actual problem
   * rather than the first cause we happened to implement:
   * - `flushMatrix`: `flush_volumes_matrix` is sized for a different machine topology; BambuStudio
   *   reads it out of bounds and the SLICE dies (exit 139).
   * - `variantIndex`: `filament_self_index` does not match the variant rows; Bambu Studio refuses
   *   to OPEN the project ("Invalid configuration file"), while our own slices work fine.
   * - `inheritsGroup`: `inherits_group` is not `filaments + 2` long, left behind by a save that
   *   changed the filament count. The CLI sizes its filament-name vector from that array and then
   *   indexes `filament_settings_id` with it unguarded, so it reads past the end and SIGSEGVs while
   *   LOADING the project: exit 139 before slicing starts.
   * Absent/empty on a healthy project. `needsSettingsRepair` stays the gate.
   */
  settingsRepairReasons: z.array(threeMfSettingsRepairReasonSchema).optional(),
  /**
   * The subset of {@link settingsRepairReasons} whose repair would DECLINE: the value cannot be
   * derived with certainty, so the never-guess rule leaves it alone. A surface offering a Repair
   * action withholds it for these and names the manual remedy, instead of writing a new version
   * that changes nothing and brings the banner straight back. Absent from an older parser or
   * bridge, which must read as "unknown", i.e. behave as before and assume repairable.
   */
  unrepairableSettingsRepairReasons: z.array(threeMfSettingsRepairReasonSchema).optional(),
  /**
   * The Bambu Studio version that saved this project (e.g. `"02.08.00.50"`). Absent for non-3MFs
   * and for projects that carry no version. BambuStudio REFUSES a project newer than the engine
   * slicing it (major.minor only), so the slice dialog warns before the job is queued.
   */
  projectVersion: z.string().nullable().optional(),
  /**
   * Sliced for a machine with a Filament Track Switch (`has_filament_switcher` in the project's
   * settings). Absent/false for every project saved without one, which is also how BambuStudio
   * reads an absent key. The print dialogs compare it against the target printer, because a file
   * groups its filaments across the extruders differently in the two cases and the printer refuses
   * the mismatch.
   */
  slicedWithFilamentTrackSwitch: z.boolean().optional(),
  /**
   * How many times this file's content has been replaced (1 for a file never overwritten).
   *
   * Exposed so a long-lived editor session can tell whether the file moved under it: the editor
   * records this at open and re-reads it at save, and warns when they differ. Saving anyway is
   * allowed and is the documented behaviour: the session authors from the bytes it opened, so
   * the other save stays in history but is not an ancestor of ours.
   */
  currentVersionNumber: z.number().int().positive().optional(),
  /** Display name of whoever added/replaced/restored the current content. */
  createdByName: z.string().nullable().optional(),
  /** Set when the content was produced by restoring this older version number. */
  restoredFromVersionNumber: z.number().int().positive().nullable().optional(),
  /** Whether the requesting user has starred this file (personal, per-user). */
  favorite: z.boolean().default(false),
  /** Times this file has been printed (drives the "most printed" sort). */
  printCount: z.number().int().nonnegative().default(0),
  /** ISO timestamp of the most recent print, or null if never printed. */
  lastPrintedAt: z.string().nullable().default(null)
})
export type LibraryFile = z.infer<typeof libraryFileSchema>

/** Lightweight concurrency check used before replacing a library file's current version. */
export const libraryCurrentVersionResponseSchema = z.object({
  currentVersionNumber: z.number().int().positive()
})
export type LibraryCurrentVersionResponse = z.infer<typeof libraryCurrentVersionResponseSchema>

/**
 * Sort keys for the library file listing. `mostPrinted`/`lastPrinted` are backed by
 * the denormalized `printCount`/`lastPrintedAt` rollup so they order correctly on the
 * server before the recency cap. Shared so the API and web agree on the param values.
 */
export const LIBRARY_SORT_KEYS = ['name', 'date', 'size', 'mostPrinted', 'lastPrinted'] as const
export const librarySortKeySchema = z.enum(LIBRARY_SORT_KEYS)
export type LibrarySortKey = z.infer<typeof librarySortKeySchema>
export const librarySortDirectionSchema = z.enum(['asc', 'desc'])
export type LibrarySortDirection = z.infer<typeof librarySortDirectionSchema>

export const libraryFileVersionSchema = libraryFileSchema.extend({
  libraryFileId: z.string(),
  versionId: z.string().nullable(),
  versionNumber: z.number().int().positive(),
  isCurrent: z.boolean()
})
export type LibraryFileVersion = z.infer<typeof libraryFileVersionSchema>

export const libraryFileVersionsResponseSchema = z.object({
  currentFileId: z.string(),
  versions: z.array(libraryFileVersionSchema)
})

export const libraryRecycleBinEntrySchema = libraryFileSchema.extend({
  deletedAt: z.string()
})
export type LibraryRecycleBinEntry = z.infer<typeof libraryRecycleBinEntrySchema>

export const libraryRecycleBinResponseSchema = z.object({
  files: z.array(libraryRecycleBinEntrySchema)
})
export type LibraryRecycleBinResponse = z.infer<typeof libraryRecycleBinResponseSchema>
export type LibraryFileVersionsResponse = z.infer<typeof libraryFileVersionsResponseSchema>

export const libraryThreeMfPreviewAssetSchema = z.object({
  kind: z.enum(['stl', 'step', 'stp']),
  entryPath: z.string().min(1)
})
export type LibraryThreeMfPreviewAsset = z.infer<typeof libraryThreeMfPreviewAssetSchema>

export const libraryThreeMfSceneBedSchema = z.object({
  minX: z.number(),
  maxX: z.number(),
  minY: z.number(),
  maxY: z.number(),
  /**
   * The machine's usable height in mm (`printable_height`), or null when nothing states one.
   *
   * Null means UNKNOWN, never unlimited: a consumer asking "does this fit the printer?" must
   * decline to answer rather than pass. Defaulted so a scene from an older server still parses --
   * Zod strips what the schema omits, so a field absent here never reaches the browser at all.
   */
  maxZ: z.number().nullable().default(null),
  plateType: z.string().nullable(),
  /**
   * The printer whose bed this placement describes: the slice dialog's target when one is
   * chosen, else the model resolved from the file's own project settings. Null when neither is
   * known (the generic 256mm fallback bed).
   *
   * Surfaced so viewers can fetch that printer's modelled 3D plate mesh
   * (`GET /api/slicing/bed-model`); the editor knows its target printer independently, but the
   * read-only previews only ever see this scene.
   */
  printerModel: printerModelSchema.nullable().default(null),
  /** Unprintable / single-nozzle zones (bed coords) as labeled closed polygons. */
  excludeAreas: z.array(z.object({
    polygon: z.array(z.object({ x: z.number(), y: z.number() })),
    label: z.string().nullable().default(null)
  })).default([])
})
export type LibraryThreeMfSceneBed = z.infer<typeof libraryThreeMfSceneBedSchema>

export const libraryThreeMfScenePartSchema = z.object({
  entryPath: z.string().min(1),
  objectId: z.number().int().positive(),
  transform: z.array(z.number()).length(12),
  name: z.string().nullable(),
  sourceFile: z.string().nullable(),
  filamentId: z.number().int().positive().nullable(),
  filamentName: z.string().nullable(),
  color: z.string().nullable(),
  /** Raw `subtype` (e.g. support_blocker/support_enforcer/modifier_part) or null for a normal part. */
  subtype: z.string().nullable().default(null)
})
export type LibraryThreeMfScenePart = z.infer<typeof libraryThreeMfScenePartSchema>

/** Geometry belonging to one placed instance, with its transform relative to the instance frame. */
export const libraryThreeMfSceneInstancePartSchema = z.object({
  entryPath: z.string().min(1),
  /** Component (mesh) object id within `entryPath`. */
  componentObjectId: z.number().int().positive(),
  /** Component-local transform (12-element), applied under the instance placement. */
  transform: z.array(z.number()).length(12),
  /** Raw `subtype` (support_blocker/support_enforcer/modifier_part/...) or null for a normal part. */
  subtype: z.string().nullable().default(null),
  /** Per-part PROCESS overrides saved in the 3MF; the editor re-seeds its per-part gear from these. */
  processOverrides: z.record(z.string(), z.string()).optional(),
  /**
   * What a TEXT part was typed from. Declared HERE and not only on the parser's own type: Zod
   * strips fields a schema does not name, so a scene field missing from this DTO reaches the
   * server and silently never reaches the browser, and the text would reopen as plain geometry.
   */
  textInfo: sceneEditTextInfoSchema.optional(),
  /** What an SVG part was extruded from. Declared here for the same reason `textInfo` is. */
  svgPart: sceneEditSvgPartSchema.optional(),
  /** BambuStudio's own record of the same artwork, written back when the part is created again. */
  bambuShape: sceneEditBambuShapeSchema.optional(),
  /** Which file the mesh came from. Declared here for the same reason `textInfo` is. */
  meshSource: sceneEditMeshSourceSchema.optional(),
  /**
   * True when `cut_information.xml` names this volume a cut connector. Declared here for the same
   * reason the two above are: without it a SAVED cut reopens with its connectors as ordinary
   * volumes, which is the whole point of writing the record.
   */
  cutConnector: z.boolean().optional()
})
export type LibraryThreeMfSceneInstancePart = z.infer<typeof libraryThreeMfSceneInstancePartSchema>

/**
 * One placed model instance on the plate, grouped for the interactive editor. `objectId` is the
 * root Bambu `object_id`; `instanceId` distinguishes copies of the same object. `transform` is the
 * plate-local placement (12-element, plate origin removed) the editor manipulates with its gizmos;
 * each part is rendered as `transform ∘ part.transform`.
 */
export const libraryThreeMfSceneInstanceSchema = z.object({
  objectId: z.number().int().positive(),
  instanceId: z.number().int().nonnegative(),
  name: z.string().nullable(),
  transform: z.array(z.number()).length(12),
  filamentId: z.number().int().positive().nullable(),
  filamentName: z.string().nullable(),
  color: z.string().nullable(),
  /**
   * Whether this instance prints (BambuStudio's "Printable" toggle, parsed from the build
   * `<item printable="0|1">` attribute). Omitted means printable; the editor seeds its
   * per-instance state from this so a reopened project keeps non-printable objects greyed.
   */
  printable: z.boolean().optional(),
  /**
   * Manual brim ears parsed from `Metadata/brim_ear_points.txt` (object-level, so
   * identical across copies of the same object). Object-local mm + ear radius.
   */
  brimEars: z.array(z.object({
    x: z.number(),
    y: z.number(),
    z: z.number(),
    radius: z.number()
  })).optional(),
  /**
   * The cut group this object belongs to, from `Metadata/cut_information.xml`, or absent when it is
   * not part of a cut. Two objects sharing a value are halves of one cut.
   */
  cutId: z.number().int().positive().optional(),
  /**
   * Height range modifiers parsed from `Metadata/layer_config_ranges.xml` (object-level, so
   * identical across copies). Z bands in OBJECT space, `[minZ, maxZ)`, plus the process settings
   * each band overrides. The editor re-seeds its bands from these on reopen; omitted when none.
   */
  heightRanges: z.array(z.object({
    minZ: z.number(),
    maxZ: z.number(),
    settings: z.record(z.string(), z.string())
  })).optional(),
  /**
   * Variable layer height profile (alternating z/height, mm, object space) parsed from
   * `Metadata/layer_heights_profile.txt`. OVERRIDES `heightRanges`' layer heights at slice time,
   * which is why every surface offering both has to say so.
   */
  layerHeightProfile: z.array(z.number()).optional(),
  /**
   * Per-object PROCESS overrides saved in the 3MF (object-level `<metadata>` in
   * model_settings.config), keyed by setting key. The editor re-seeds its per-object gear
   * from these on reopen so saved overrides aren't invisible. Omitted when the object has none.
   */
  processOverrides: z.record(z.string(), z.string()).optional(),
  parts: z.array(libraryThreeMfSceneInstancePartSchema)
})
export type LibraryThreeMfSceneInstance = z.infer<typeof libraryThreeMfSceneInstanceSchema>

/**
 * Inputs to BambuStudio's prepare-mode wipe-tower footprint estimate
 * (`PartPlate::estimate_wipe_tower_size`). The rendered footprint is NOT
 * `prime_tower_width` squared, it grows with the purge volume, layer height and
 * filament count and depends on the plate's tallest object, so the final size is
 * derived client-side once the scene (filament count + heights) is known.
 */
export const libraryThreeMfPrimeTowerSizingSchema = z.object({
  /** Max per-filament prime volume in mm^3 (BambuStudio's `wipe_volume`). */
  wipeVolume: z.number(),
  layerHeight: z.number(),
  /** `prime_tower_infill_gap` as a ratio (percent / 100). */
  infillGap: z.number(),
  ribWall: z.boolean(),
  ribWidth: z.number(),
  extraRibLength: z.number(),
  /** Printer nozzle count; 2 (dual-nozzle) changes the purge-volume formula. */
  extruderCount: z.number().int(),
  /** A wipe tower is forced even for a single filament (timelapse / wrapping). */
  needWipeTower: z.boolean(),
  /**
   * Vase mode, which suppresses the tower against the filament-count term (never against the
   * forcing conditions above: BambuStudio returns early for those). Defaulted so a scene produced
   * before this field existed still parses as "not vase mode", which is the common case.
   */
  spiralMode: z.boolean().default(false),
  /** `prime_tower_brim_width` in mm; negative leaves it to the tower's height. Absent from an older server. */
  brimWidth: z.number().optional(),
  /** The four below are absent from an older server, which sizes the tower as it always did. */
  changeVolume: z.number().nonnegative().optional(),
  changesHotends: z.boolean().optional(),
  hasWrappingDetection: z.boolean().optional(),
  hasSmoothTimelapse: z.boolean().optional()
})
export type LibraryThreeMfPrimeTowerSizing = z.infer<typeof libraryThreeMfPrimeTowerSizingSchema>

/** Prime/wipe tower footprint (plate-local bed coords) when the plate prints one. */
export const libraryThreeMfPrimeTowerSchema = z.object({
  x: z.number(),
  y: z.number(),
  /** `prime_tower_width` config value (the footprint X extent when rib walls are off). */
  width: z.number(),
  sizing: libraryThreeMfPrimeTowerSizingSchema
})
export type LibraryThreeMfPrimeTower = z.infer<typeof libraryThreeMfPrimeTowerSchema>

export const libraryThreeMfSceneSchema = z.object({
  plateIndex: z.number().int().positive(),
  plateName: z.string().nullable(),
  bed: libraryThreeMfSceneBedSchema,
  parts: z.array(libraryThreeMfScenePartSchema),
  /** Per-instance grouping with editable plate-local placements (used by the 3D editor). */
  instances: z.array(libraryThreeMfSceneInstanceSchema).default([]),
  /**
   * The machine's layer-height band (mm) from the project. Null = not stated, which the editor
   * must treat as "use BambuStudio's default rule", never as unlimited: a layer outside the real
   * band makes the engine DISCARD an entire variable-layer-height profile rather than clamp it.
   */
  layerHeightLimits: z.object({ min: z.number(), max: z.number() }).nullable().default(null),
  /** Prime tower for this plate, or null when disabled. */
  primeTower: libraryThreeMfPrimeTowerSchema.nullable().default(null),
  /** Project filament palette (1-based ids), for rendering colour paint in previews. */
  projectFilaments: z.array(z.object({
    id: z.number().int().positive(),
    color: z.string().nullable().default(null)
  })).optional(),
  /**
   * Layer-based filament changes for this plate (ToolChange entries parsed from
   * `Metadata/custom_gcode_per_layer.xml`): swap to `filamentId` at height `z` mm.
   */
  filamentChanges: z.array(z.object({
    z: z.number(),
    filamentId: z.number().int().positive(),
    color: z.string().nullable().default(null)
  })).optional(),
  /**
   * Layer pauses for this plate (PausePrint entries parsed from
   * `Metadata/custom_gcode_per_layer.xml`): pause just before the layer topping out at `z` mm.
   */
  pauses: z.array(z.object({
    z: z.number()
  })).optional()
})
export type LibraryThreeMfScene = z.infer<typeof libraryThreeMfSceneSchema>

export function isDirectPrintableFileName(name: string): boolean {
  const lower = name.toLowerCase()
  return lower.endsWith('.gcode') || lower.endsWith('.gcode.3mf')
}

/**
 * What a stored library file IS, from its name.
 *
 * Deliberately its own list rather than `detectImportFormat`'s: this axis includes G-code (which
 * nothing imports) and answers for every file in the library, where the import catalogue answers
 * only "can the editor stage this as geometry". They overlap on the mesh formats and are checked
 * against each other by `library-file-kinds.test.ts`, so a format cannot be importable and
 * unclassifiable at the same time -- which is what leaves a file showing as "Other" in the library
 * while the editor happily opens it.
 *
 * Order matters: `.gcode.3mf` must be claimed by the direct-printable test before the `.3mf` one.
 */
export function classifyLibraryFileKind(name: string): LibraryFile['kind'] {
  const lower = name.toLowerCase()
  if (isDirectPrintableFileName(lower)) return 'gcode'
  if (lower.endsWith('.3mf')) return '3mf'
  if (lower.endsWith('.stl')) return 'stl'
  if (lower.endsWith('.step') || lower.endsWith('.stp')) return 'step'
  if (lower.endsWith('.obj')) return 'obj'
  if (lower.endsWith('.gltf') || lower.endsWith('.glb')) return 'gltf'
  if (lower.endsWith('.amf')) return 'amf'
  if (lower.endsWith('.fbx')) return 'fbx'
  return 'other'
}

/**
 * Kinds that are a bare MESH: geometry with no project, no plates and no embedded preview image.
 *
 * THE ONE PREDICATE for that question. Every surface that asks it -- the `/mesh` route, the
 * thumbnail upload gate, the thumbnail reader, the library card's preview-only treatment, the
 * previewer's mode resolution -- used to spell it `kind === 'stl' || kind === 'step'` inline. Five
 * copies of a list that had to grow by three, where forgetting one does not fail a build: it shows
 * the user a file with no thumbnail, or a preview action that 404s.
 *
 * A geometry-only 3MF belongs to this set too but cannot be decided from the KIND alone (a `.3mf`
 * is usually a project), so callers that can see the parsed index add it via `geometryOnly`; the
 * web's `isPreviewOnlyLibraryFile` is where those two halves are combined.
 */
export const MESH_LIBRARY_FILE_KINDS = ['stl', 'step', 'obj', 'gltf', 'amf', 'fbx'] as const

export type MeshLibraryFileKind = (typeof MESH_LIBRARY_FILE_KINDS)[number]

const MESH_LIBRARY_FILE_KIND_SET: ReadonlySet<string> = new Set(MESH_LIBRARY_FILE_KINDS)

/**
 * Whether this kind is a bare mesh. See {@link MESH_LIBRARY_FILE_KINDS}.
 *
 * Takes a `string`, not `LibraryFile['kind']`, because the column is plain TEXT: every api caller
 * holds a raw Prisma row, and making each one cast first is how a cast ends up somewhere it narrows
 * a value that was never checked. Narrowing here instead means the check IS the cast.
 */
export function isMeshLibraryFileKind(kind: string): kind is MeshLibraryFileKind {
  return MESH_LIBRARY_FILE_KIND_SET.has(kind)
}

export const libraryFolderSchema = z.object({
  id: z.string(),
  name: z.string(),
  parentId: z.string().nullable()
})
export type LibraryFolder = z.infer<typeof libraryFolderSchema>

/**
 * Response from minting a short-lived, unauthenticated download link for a
 * library file (e.g. the "Open in Bambu Studio" desktop deep link). `url` is
 * absolute and self-contained so an external client with no browser session
 * can fetch the file until `expiresAt`.
 */
export const libraryDownloadLinkResponseSchema = z.object({
  url: z.string().url(),
  expiresAt: z.string()
})
export type LibraryDownloadLinkResponse = z.infer<typeof libraryDownloadLinkResponseSchema>

export const bridgeLibraryEntrySchema = z.object({
  id: z.string(),
  name: z.string(),
  connected: z.boolean()
})
export type BridgeLibraryEntry = z.infer<typeof bridgeLibraryEntrySchema>

export const libraryBrowseModeSchema = z.enum([
  'flat',
  'bridge-root',
  'bridge-subtree'
])
export type LibraryBrowseMode = z.infer<typeof libraryBrowseModeSchema>

export const libraryBrowseResponseSchema = z.object({
  mode: libraryBrowseModeSchema,
  readOnly: z.boolean(),
  activeBridgeId: z.string().nullable(),
  bridgeEntries: z.array(bridgeLibraryEntrySchema),
  folders: z.array(libraryFolderSchema),
  files: z.array(libraryFileSchema),
  /**
   * The `files` list was capped at the server's per-listing limit ({@link fileLimit});
   * this folder/search holds more files than were returned. The UI surfaces a
   * "narrow your search / open a subfolder" notice so the cap is never silent.
   * Folders are not capped (they are few). Defaults keep older payloads valid.
   */
  truncated: z.boolean().default(false),
  /** The cap applied to `files` when `truncated` is true (so the UI can say "first N"). */
  fileLimit: z.number().int().positive().nullable().default(null)
})
export type LibraryBrowseResponse = z.infer<typeof libraryBrowseResponseSchema>

/** Exact save-name conflict lookup, independent of the capped directory listing. */
export const librarySaveConflictQuerySchema = z.object({
  bridgeId: z.string().trim().min(1).max(200),
  folderId: z.string().trim().min(1).max(200).optional(),
  fileName: z.string().trim().min(1).max(255)
})
export const librarySaveConflictResponseSchema = z.object({
  file: z.object({ id: z.string(), name: z.string() }).nullable()
})
export type LibrarySaveConflictResponse = z.infer<typeof librarySaveConflictResponseSchema>

export const printerPrintStartBooleanStateSchema = z.object({
  supported: z.boolean(),
  current: z.boolean().nullable()
})
export type PrinterPrintStartBooleanState = z.infer<typeof printerPrintStartBooleanStateSchema>

export const printerPrintStartModeStateSchema = z.object({
  supported: z.boolean(),
  autoSupported: z.boolean(),
  current: printOnOffAutoModeSchema.nullable()
})
export type PrinterPrintStartModeState = z.infer<typeof printerPrintStartModeStateSchema>

export const printerPrintStartNozzleOffsetStateSchema = z.object({
  supported: z.boolean(),
  current: printNozzleOffsetCalibrationModeSchema.nullable()
})
export type PrinterPrintStartNozzleOffsetState = z.infer<typeof printerPrintStartNozzleOffsetStateSchema>

export const printerPrintStartOptionsSchema = z.object({
  bedLevel: printerPrintStartModeStateSchema,
  vibrationCompensation: printerPrintStartBooleanStateSchema,
  flowCalibration: printerPrintStartModeStateSchema,
  firstLayerInspection: printerPrintStartBooleanStateSchema,
  timelapse: printerPrintStartBooleanStateSchema,
  internalTimelapseStorage: printerPrintStartBooleanStateSchema.default({
    supported: false,
    current: null
  }),
  externalFilamentChangeAssist: printerPrintStartBooleanStateSchema.default({
    supported: false,
    current: null
  }),
  filamentDynamicsCalibration: printerPrintStartBooleanStateSchema,
  nozzleOffsetCalibration: printerPrintStartNozzleOffsetStateSchema
})
export type PrinterPrintStartOptions = z.infer<typeof printerPrintStartOptionsSchema>

export const printFromLibrarySchema = z.object({
  fileId: z.string(),
  printerId: z.string(),
  useAms: z.boolean().default(true),
  // The nine recorded/replayable print-start knobs, declared once in
  // `printStartOptionSelectionSchema` so this payload and the print history cannot drift.
  ...printStartOptionSelectionSchema.shape,
  allowIncompatibleFilament: z.boolean().default(false),
  allowPlateTypeMismatch: z.boolean().default(false),
  /** Consent to print on a model outside the file's declared compatible family. */
  allowPrinterModelMismatch: z.boolean().default(false),
  /**
   * Consent to print a file sliced for a different class of machine than the target, one with a
   * Filament Track Switch, or one without. Deliberately SEPARATE from
   * `allowIncompatibleFilament`: that flag means "the tray assignments I chose are right", which is
   * a different judgement from "this file was sliced for a different machine and I accept that".
   * Following `allowPlateTypeMismatch`, which is separate for the same reason.
   */
  allowFilamentTrackSwitchMismatch: z.boolean().default(false),
  /**
   * Consent to start a print whose mapped slots will run out (see
   * `print-filament-sufficiency.ts`). Its own flag, again: `allowIncompatibleFilament` means
   * "these are the right materials", which says nothing about whether enough of them is left,
   * and one checkbox must never grant two unrelated permissions.
   *
   * The queue's unattended dispatch sets this true. A queue that stalls on an ESTIMATE, the
   * printer only reports a percent, and only for tagged spools, would be worse than a print
   * that pauses when it runs dry, which is what the printer does anyway.
   */
  allowInsufficientFilament: z.boolean().default(false),
  /**
   * Consent to print a material Bambu forbids on this hardware (see `filament-blacklist.ts`):
   * TPU through an AMS, an abrasive through an E3D high-flow nozzle, and so on.
   *
   * Its own flag rather than `allowIncompatibleFilament` for the usual reason: that one means "the
   * trays I picked hold the materials this file wants", which is a statement about the FILE, while
   * this one accepts a risk to the PRINTER that holds however the file was sliced. One checkbox
   * must not grant both.
   *
   * Overridable at all, where BambuStudio hard-blocks, because the rules key on nozzle flow and
   * diameter that we PARSE (`parseNozzleTypeInfo`), and that parse is unverified against some live
   * hardware. A misread nozzle would otherwise make a correct setup un-printable with no way out.
   * Only prohibitions consult it; warnings never block and so never need consent.
   */
  allowBlacklistedFilament: z.boolean().default(false),
  currentPlateType: z.string().trim().min(1).nullable().optional(),
  currentNozzleDiameters: printerBaseSchema.shape.currentNozzleDiameters.unwrap().optional(),
  /** 1-based plate index inside a multi-plate 3MF. Defaults to 1. */
  plate: z.number().int().positive().default(1),
  /**
   * Optional tray mapping. The array is indexed by the file's filament id
   * (0-based after subtracting 1). Each value is either a global AMS tray
   * index or one of the external-spool virtual tray ids. Missing entries
   * fall back to the printer's default behavior.
   */
  amsMapping: z.array(amsMappingEntrySchema).optional(),
  /**
   * Objects on the selected pre-sliced plate to EXCLUDE from the print, as the
   * plate's `objects[].id` values (Bambu model `object_id`s from the plates
   * index). Dispatch maps these to the plate instances' `identify_id`s and puts
   * them in the start command's `skip_objects` field (what Bambu Handy sends);
   * because older firmware ignores that field, it also arms a one-shot mid-print
   * `skip_objects` fallback that fires once the job is confirmed running unless
   * the status already reports the ids skipped (`s_obj`).
   */
  skipObjects: z.array(z.number().int().positive()).max(64).optional(),
  /**
   * Individual PLACEMENTS on the selected plate to exclude, as instance `identify_id`s. Kept as
   * its own field rather than widening `skipObjects`, because `object_id` and `identify_id` are
   * different id spaces over the same file and a merged list could not say which one a number
   * came from. `skipObjects` still means "every copy of these objects"; this means "these copies",
   * which is what lets a user skip one of eight identical parts. Resolved against the same plates
   * index the picker rendered (`plateSkipIdentifyIdsFromIndex`), and unioned with `skipObjects`.
   * Larger cap than `skipObjects` because it counts copies, not models.
   */
  skipInstances: z.array(z.number().int().positive()).max(256).optional()
})
export type PrintFromLibrary = z.infer<typeof printFromLibrarySchema>

/**
 * A dispatch's lifecycle. `starting` sits between the start command leaving the API and the
 * printer confirming it: handing the command to the bridge proves nothing about the printer,
 * and P1-series firmware can even acknowledge `project_file` and then never start. So `sent`
 * means "the printer started (or could not be checked)", and a start the printer visibly
 * ignored ends `failed`, which offers Retry. `starting` is still in flight (it blocks another
 * dispatch to the printer) but can no longer be cancelled: the command is already out.
 */
export const printDispatchStatusSchema = z.enum([
  'queued',
  'uploading',
  'starting',
  'sent',
  'cancelled',
  'failed'
])
export type PrintDispatchStatus = z.infer<typeof printDispatchStatusSchema>

export const printDispatchJobSchema = z.object({
  id: z.string(),
  /** Durable tracked print-job id. Matches the unfinished/history `PrintJob.id`. */
  printJobId: z.string(),
  printerId: z.string(),
  printerName: z.string(),
  fileId: z.string(),
  fileName: z.string(),
  /** Final printer-visible job name (`subtask_name`), including plate label when applicable. */
  jobName: z.string(),
  fileSizeBytes: z.number().int().nonnegative(),
  sourceKind: z.enum(['3mf', 'gcode']),
  projectFilamentChips: z.array(projectFilamentChipSchema),
  plate: z.number().int().positive(),
  plateName: z.string().nullable(),
  useAms: z.boolean(),
  bedLevel: printOnOffAutoModeSchema,
  amsMapping: z.array(amsMappingEntrySchema).nullable(),
  status: printDispatchStatusSchema,
  progressMessage: z.string(),
  uploadAttempt: z.number().int().nonnegative(),
  uploadMaxAttempts: z.number().int().positive(),
  uploadBytesSent: z.number().int().nonnegative(),
  uploadTotalBytes: z.number().int().nonnegative().nullable(),
  uploadPercent: z.number().min(0).max(100).nullable(),
  error: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  cancelRequested: z.boolean()
})
export type PrintDispatchJob = z.infer<typeof printDispatchJobSchema>

export const threeMfFilamentSchema = z.object({
  id: z.number().int().positive(),
  filamentType: z.string().nullable(),
  filamentName: z.string().nullable(),
  color: z.string().nullable(),
  nozzleId: z.number().int().min(0).nullable(),
  nozzleDiameter: z.string().nullable(),
  chamberTemperature: z.number().nullable(),
  usedGrams: z.number().nullable(),
  usedMeters: z.number().nullable(),
  /**
   * Seconds the slice spends loading and unloading this filament. Absent when the file does not say:
   * it was never sliced, or an engine before 2.9 sliced it.
   */
  changeSeconds: z.number().nonnegative().nullable().optional(),
  /** Flow of the nozzle the slice prints this filament with. Absent when the file does not say. */
  nozzleFlow: printerNozzleFlowSchema.optional(),
  /** False when the plate uses this filament only as part of a mixed one. Absent means it is used directly. */
  directlyUsed: z.boolean().optional()
})
export type ThreeMfFilament = z.infer<typeof threeMfFilamentSchema>

export const threeMfPlateObjectSchema = z.object({
  id: z.number().int().nonnegative(),
  name: z.string(),
  /**
   * Instance `identify_id`s of this object on the plate: the per-instance handles Bambu
   * firmware keys `skip_objects` on (from `model_settings.config` model_instances, or the
   * slice_info entry's own identify_id). Empty when the file carries none. Defaulted so
   * payloads produced before this field existed still parse.
   */
  identifyIds: z.array(z.number().int()).default([]),
  /**
   * This object's per-object PROCESS overrides from `model_settings.config`. Carried to the browser
   * so the prepare-print dialog, which never loads the scene, can show them and re-send them
   * WHOLE: the slice-time transform is authoritative per object, so a partial map drops whatever it
   * omits. Defaulted so payloads produced before this field existed still parse.
   */
  processOverrides: z.record(z.string().min(1), z.string()).default({})
})
export type ThreeMfPlateObject = z.infer<typeof threeMfPlateObjectSchema>

export const printerActivePrintObjectPreviewBoundsSchema = z.object({
  minX: z.number(),
  minY: z.number(),
  maxX: z.number(),
  maxY: z.number()
})
export type PrinterActivePrintObjectPreviewBounds = z.infer<typeof printerActivePrintObjectPreviewBoundsSchema>

export const printerActivePrintObjectSchema = z.object({
  id: z.number().int().nonnegative(),
  name: z.string(),
  previewPath: z.string().nullable(),
  previewBounds: printerActivePrintObjectPreviewBoundsSchema.nullable()
})
export type PrinterActivePrintObject = z.infer<typeof printerActivePrintObjectSchema>

/**
 * What a sliced plate says about recording a timelapse. `surfaceMarks`: instant mode can mark the
 * surface. `noVideo...`: the printer records nothing, with the reason where the engine names one.
 * `smoothNeedsTower`: smooth mode was sliced without a prime tower.
 */
export const slicedTimelapseIssueSchema = z.enum(['surfaceMarks', 'noVideoSpiralVase', 'noVideoByObject', 'noVideo', 'smoothNeedsTower'])
export type SlicedTimelapseIssue = z.infer<typeof slicedTimelapseIssueSchema>

export const threeMfPlateSchema = z.object({
  index: z.number().int().positive(),
  name: z.string().nullable(),
  hasThumbnail: z.boolean(),
  /**
   * The plate's EFFECTIVE bed type (its own where it states one, else the project-global). What a
   * chip should show; {@link bedTypeOverride} is what an editor must seed from.
   */
  plateType: z.string().nullable(),
  /** The plate's OWN bed type, null when it inherits the global. Absent on payloads from older servers. */
  bedTypeOverride: z.string().nullable().optional(),
  /** The plate's own print sequence, null when it inherits the global. Absent from older servers. */
  printSequence: z.enum(['by layer', 'by object']).nullable().optional(),
  firstLayerFilamentSequence: z.array(z.number().int().positive()).nullable().optional(),
  otherLayerFilamentSequences: z.array(plateLayerFilamentSequenceSchema).nullable().optional(),
  /** The plate's own vase mode, null when it inherits the global. Absent from older servers. */
  spiralMode: z.boolean().nullable().optional(),
  /** Locked against arrange; absent means unlocked (there is no global to inherit). */
  locked: z.boolean().optional(),
  nozzleSizes: z.array(z.string()),
  filaments: z.array(threeMfFilamentSchema),
  objects: z.array(threeMfPlateObjectSchema),
  /** Slicer-estimated print time (seconds) from slice_info's `prediction`, when sliced. */
  prediction: z.number().nullable().optional(),
  /** Slicer-estimated total filament weight (grams) from slice_info's `weight`. */
  weight: z.number().nullable().optional(),
  /**
   * Layer-based filament changes baked in `custom_gcode_per_layer.xml` (by print height in
   * mm): the prepare-print dialog seeds its editable list from these. Absent on payloads
   * from older servers.
   */
  filamentChanges: z.array(z.object({ z: z.number(), filamentId: z.number().int().positive() })).optional(),
  /** Layer pauses baked in `custom_gcode_per_layer.xml`, by print height (mm). */
  pauses: z.array(z.object({ z: z.number() })).optional(),
  /**
   * The slicer's two-group partition of this plate's filaments, positional over them. Only a
   * Filament Track Switch machine's slice produces one; absent everywhere else, and on payloads
   * from an older server. See `bridgeLibraryThreeMfPlateSchema`.
   */
  optimalAssignment: z.array(z.number().int()).optional(),
  /** What the slice says about recording a timelapse. Absent when nothing, and on older servers. */
  timelapseIssues: z.array(slicedTimelapseIssueSchema).optional()
})
export type ThreeMfPlate = z.infer<typeof threeMfPlateSchema>

export const threeMfProjectFilamentSchema = z.object({
  id: z.number().int().positive(),
  filamentType: z.string().nullable(),
  filamentName: z.string().nullable(),
  /**
   * The slot's raw `filament_settings_id`, for BINDING the slot to a preset; `filamentName` above
   * is the display form and is lossy (it strips the `@BBL…` machine suffix, which is what
   * distinguishes a built-in from a workspace preset that inherits it). Optional: absent from an
   * older server or bridge.
   */
  filamentPresetName: z.string().nullable().optional(),
  /**
   * The slot's `filament_vendor`, verbatim. Carried because a preset's BRAND is not derivable from
   * its name: a Polymaker preset is called "PolyLite PLA", so a project preset minted without this
   * brands itself "PolyLite PLA" while the installed preset of the same name brands "Polymaker
   * PolyLite PLA", and any comparison between them fails to match a preset against itself.
   * Optional: absent from an older server or bridge, which reads as "vendor unknown".
   */
  filamentVendor: z.string().nullable().optional(),
  color: z.string().nullable(),
  /** How solid the colour is, 0 to 1, for a see-through filament. Absent for an opaque one. */
  opacity: z.number().min(0).max(1).optional(),
  nozzleId: z.number().int().min(0).nullable(),
  /** The slot's nozzle size in a project that mixes sizes; absent when it uses one throughout. */
  nozzleDiameter: z.string().nullable().optional(),
  chamberTemperature: z.number().nullable(),
  /**
   * The project's `filament_is_support` / `filament_soluble` flags for this slot. Null when the
   * 3MF (or an older server/bridge) carried neither: "unknown", not false. The support-interface
   * recommendation prompt classifies materials from these, falling back to naming when null.
   */
  isSupport: z.boolean().nullable().optional(),
  isSoluble: z.boolean().nullable().optional(),
  /**
   * The slot's `filament_cost`: price per KILOGRAM, with no currency attached.
   *
   * BambuStudio labels it "money/kg" and stores no currency anywhere, so a consumer that shows it
   * supplies its own symbol. Optional so an older server/bridge still validates.
   */
  costPerKg: z.number().nullable().optional(),
  /** Virtual mixed-filament recipe. Null is a physical slot; absent means an older parser. */
  mixedFilament: mixedFilamentConfigSchema.nullable().optional()
})
export type ThreeMfProjectFilament = z.infer<typeof threeMfProjectFilamentSchema>

export const threeMfIndexSchema = z.object({
  plates: z.array(threeMfPlateSchema),
  projectFilaments: z.array(threeMfProjectFilamentSchema),
  /** Whether the file's nozzle grouping was made by hand; see the bridge index schema. */
  filamentGroupingByHand: z.boolean().optional(),
  /**
   * The project-global `curr_bed_type`, or null when the project states none. Read THIS for "what
   * is the project set to"; a plate's `plateType` resolves its own override ahead of the global,
   * so the first plate's value is not the project's whenever that plate overrides it.
   */
  projectPlateType: z.string().nullable().optional(),
  compatiblePrinterModels: z.array(printerModelSchema),
  /** Project filaments designated as support material; used as "in use" for the remove-guard even when no object references them directly. */
  supportFilamentIds: z.array(z.number().int().positive()).default([]),
  /** Materials the whole project prints its walls or infill with; absent when it names none. */
  featureFilamentIds: z.array(z.number().int().positive()).optional(),
  printerProfileName: z.string().nullable().default(null),
  /**
   * The CUSTOM printer preset's own parent (the machine slot of `inherits_group`). Counterpart of the
   * bridge index's field of the same name. Null for a system printer, and on an index from an older
   * server, which reads as "no parent" and never as a guess.
   */
  printerProfileInherits: z.string().nullable().default(null),
  processProfileName: z.string().nullable().default(null),
  /**
   * The system process preset the project's own process was derived from (`inherits_group[0]`), the
   * name the engine judges process-vs-printer compatibility by. Counterpart of the bridge index's
   * field of the same name; see it for why the leaf's name is not a substitute. Null when the
   * project's process is itself a system preset, and on an index from an older server.
   */
  processProfileInherits: z.string().nullable().default(null),
  /**
   * Repair flags for the VERSION whose bytes this index was parsed from (same semantics as the
   * `LibraryFile` DTO's, which describe the file's HEAD). This is how an editor opened on an
   * archived version learns that the version on screen is defective even when the head has
   * already been repaired. Optional: absent from an older server.
   */
  needsSettingsRepair: z.boolean().optional(),
  settingsRepairReasons: z.array(threeMfSettingsRepairReasonSchema).optional(),
  /**
   * The subset of {@link settingsRepairReasons} whose repair would DECLINE: the value cannot be
   * derived with certainty, so the never-guess rule leaves it alone. A surface offering a Repair
   * action withholds it for these and names the manual remedy, instead of writing a new version
   * that changes nothing and brings the banner straight back. Absent from an older parser or
   * bridge, which must read as "unknown", i.e. behave as before and assume repairable.
   */
  unrepairableSettingsRepairReasons: z.array(threeMfSettingsRepairReasonSchema).optional(),
  /**
   * Sliced for a machine with a Filament Track Switch. Optional for the same reason as the repair
   * flags above: absent from an older server, where it must read as "unknown" rather than `false`,
   * so a dialog does not warn about a mismatch it cannot actually see.
   */
  slicedWithFilamentTrackSwitch: z.boolean().optional(),
  /**
   * Extruders in the project's printer preset. Null when the file does not say; absent from an
   * older server. Both read as "unknown" (`fileNozzleLayout` then falls back to the model list).
   */
  projectExtruderCount: z.number().int().positive().nullable().optional(),
  /**
   * The nozzle flow each printer extruder (0 right or only, 1 left) is set to in the project. Absent
   * when it states none, or when its printer has a nozzle rack.
   */
  projectNozzleFlows: z.array(z.object({ extruderId: z.number().int().min(0).max(1), flow: printerNozzleFlowSchema })).optional(),
  /**
   * `uploadedAt` of the library file VERSION this index was read from. The file's id does not say:
   * replacing a file keeps it. Lookups derived from the file key on this, so they cannot mix two
   * versions. Absent for a file outside the library, for a stored snapshot (its content never changes),
   * and from an older server.
   */
  sourceFileUploadedAt: z.string().optional()
})
export type ThreeMfIndex = z.infer<typeof threeMfIndexSchema>

export const printerActivePrintObjectsUnavailableReasonSchema = z.enum([
  'internalStorageUnsupported'
])
export type PrinterActivePrintObjectsUnavailableReason = z.infer<typeof printerActivePrintObjectsUnavailableReasonSchema>

export const printerActivePrintObjectsSchema = z.object({
  objects: z.array(printerActivePrintObjectSchema),
  loading: z.boolean().default(false),
  unavailableReason: printerActivePrintObjectsUnavailableReasonSchema.nullable().default(null),
  unavailableMessage: z.string().nullable().default(null)
})
export type PrinterActivePrintObjects = z.infer<typeof printerActivePrintObjectsSchema>

export const printerFsEntrySchema = z.object({
  name: z.string(),
  /**
   * Absolute printer-side path of the entry. Only set on entries
   * returned by recursive listings, where the parent directory isn't
   * implicit from the request.
   */
  path: z.string().optional(),
  type: z.enum(['file', 'directory']),
  sizeBytes: z.number().int().nonnegative(),
  modifiedAt: z.string().nullable()
})
export type PrinterFsEntry = z.infer<typeof printerFsEntrySchema>

export const printerStorageListSchema = z.object({
  path: z.string(),
  entries: z.array(printerFsEntrySchema)
})
export type PrinterStorageList = z.infer<typeof printerStorageListSchema>

export const printerStoragePrintSchema = z.object({
  path: z.string().min(1),
  plate: z.number().int().positive().default(1),
  useAms: z.boolean().default(true),
  // Same seven knobs as a library print, from the same declaration; printing off the
  // printer's own storage is the same start command with a different source.
  ...printStartOptionSelectionSchema.shape,
  amsMapping: z.array(amsMappingEntrySchema).optional(),
  allowIncompatibleFilament: z.boolean().default(false),
  /** See {@link printFromLibrarySchema}.allowPrinterModelMismatch. */
  allowPrinterModelMismatch: z.boolean().default(false),
  /** See {@link printFromLibrarySchema}.allowFilamentTrackSwitchMismatch. */
  allowFilamentTrackSwitchMismatch: z.boolean().default(false),
  /** See {@link printFromLibrarySchema}.allowInsufficientFilament. */
  allowInsufficientFilament: z.boolean().default(false),
  /** See {@link printFromLibrarySchema}.allowBlacklistedFilament. */
  allowBlacklistedFilament: z.boolean().default(false),
  /**
   * Objects on the selected pre-sliced plate to EXCLUDE from the print, as the storage
   * plates index's `objects[].id` values (same wire semantics as
   * {@link printFromLibrarySchema}.skipObjects). The route maps them to instance
   * `identify_id`s through that same index and sends them in the start command, with the
   * mid-print fallback for firmware that ignores the start-command field.
   */
  skipObjects: z.array(z.number().int().positive()).max(64).optional(),
  /** See {@link printFromLibrarySchema}.skipInstances. */
  skipInstances: z.array(z.number().int().positive()).max(256).optional()
})
export type PrinterStoragePrintInput = z.infer<typeof printerStoragePrintSchema>
