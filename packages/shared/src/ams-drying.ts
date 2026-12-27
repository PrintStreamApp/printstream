/**
 * AMS filament-drying domain logic shared by the web drying modal and the
 * API's command validation: the filament catalogue, per-material drying
 * presets, and the safety checks that mirror the printer LCD / Bambu Studio
 * protections when mixed materials are loaded.
 *
 * Preset temperatures/durations and the per-material heat-distortion limits
 * come from Bambu's official filament profiles (BambuStudio's
 * `filament_dev_ams_drying_temperature`, `..._ams_drying_time`, and
 * `..._ams_drying_heat_distortion_temperature` keys). Two invariants worth
 * knowing:
 *
 * - A slot's `occupied` flag mirrors the AMS "tray exists" bit: filament is
 *   threaded into that slot's feed path. Threaded filament deforms when the
 *   chamber exceeds its heat-distortion point (the spool itself may stay in
 *   the AMS once unthreaded), so the risk assessment only considers occupied
 *   slots: matching Bambu Studio's pre-start check.
 * - Some of Bambu's own recommended drying temperatures exceed the same
 *   material's heat-distortion limit (TPU, PVA, support). That is intentional
 *   upstream data, not a bug here: those materials are meant to be dried
 *   unthreaded.
 *
 * The AMS built into a nozzle rack (AMS-3H, AMS-3P) has its own figures for all of these, in
 * {@link RACK_DRYING_PRESETS}, and heats only some of its slots: ask {@link amsDryingTarget} what a
 * cycle on a unit covers instead of assuming the whole unit. Nothing about those two units has been
 * compared with a real printer.
 */
import { amsSlotBadge, amsUnitCode, isAmsHtUnitId, type AmsUnitType } from './ams-tray-index.js'
import type { AmsUnit, PrinterAmsDryingBlockedReason } from './printer-contracts.js'
import { text, type LocalizedText } from './messages/catalogs.js'

export const AMS_DRYING_FILAMENT_TYPES = [
  'PLA',
  'PLA-CF',
  'PETG',
  'PETG-ESD',
  'PETG-CF',
  'ABS',
  'ABS-GF',
  'ASA',
  'ASA-CF',
  'TPU',
  'PA',
  'PA-CF',
  'PAHT-CF',
  'PA6-CF',
  'PA6-GF',
  'PA12-CF',
  'PA612-CF',
  'PPA',
  'PPA-CF',
  'PPA-GF',
  'PC',
  'PP',
  'PE',
  'PET-CF',
  'PPS',
  'PPS-CF',
  'PVA',
  'BVOH',
  'HIPS',
  'SUPPORT'
] as const

export function normalizeAmsDryingFilamentType(filamentType: string): string {
  const normalized = filamentType.trim().toUpperCase()
  const exact = AMS_DRYING_FILAMENT_TYPES.find((entry) => entry === normalized)
  if (exact) return exact

  const partial = AMS_DRYING_FILAMENT_TYPES.find((entry) => normalized.includes(entry))
  return partial ?? 'PLA'
}

export interface AmsDryingPreset {
  /** Recommended temperature with the printer IDLE. */
  temperature: number
  /**
   * Recommended temperature while a print is RUNNING, which is lower for eight of these
   * materials. See {@link recommendedAmsDryingTemperature} for why the two differ.
   */
  printingTemperature: number
  /** Recommended hours on an AMS HT (N3S). */
  durationHours: number
  /**
   * Recommended hours on an AMS 2 Pro (N3F), when Bambu specifies a different figure. Absent means
   * the two agree, which is true for all but five materials.
   */
  amsProDurationHours?: number
  coolingTemp: number
}

const PLA_DRYING_PRESET: AmsDryingPreset = {
  temperature: 45, printingTemperature: 45, durationHours: 12, coolingTemp: 45
}

/**
 * Recommended drying cycle per filament type, from Bambu's official filament profiles.
 *
 * BambuStudio stores each of these as a FOUR-element array,
 * `filament_dev_ams_drying_temperature: [N3F-idle, N3S-idle, N3F-print, N3S-print]`, i.e. one
 * value per (hardware, printer-state) pair. We carry two of the four and derive the rest:
 *
 * - The AMS HT (N3S) value is stored and {@link clampDryingTemperature} brings it into the AMS 2
 *   Pro band. That is not an approximation: Bambu's N3F value equals `min(N3S value, 65)` for
 *   every one of the 18 base materials, in both the idle and the printing column, so the clamp
 *   reproduces their table exactly. `ams-drying.test.ts` pins that.
 * - Idle and printing are stored SEPARATELY because they genuinely differ and no rule derives one
 *   from the other (TPU drops 75 -> 45, PVA 85 -> 70, BVOH 60 -> 45, PETG 65 -> 55, while ASA, PA
 *   and PC do not move at all).
 *
 * `durationHours` is the AMS HT figure and `amsProDurationHours` the AMS 2 Pro one, stored rather
 * than derived: the relationship is not monotonic. ABS, ASA and PC take LONGER on the cooler AMS 2
 * Pro (8h -> 12h), while TPU and PVA take SHORTER (18h -> 12h), because Bambu appears to cap the
 * cycle on the lower-capability hardware for the soft materials rather than extend it. Any rule
 * inferring one from the other would be wrong in one direction or the other.
 *
 * Bambu's duration array is identical between the idle and printing columns, so drying mid-print
 * changes the temperature only, never the time.
 */
const DRYING_PRESETS: Record<string, AmsDryingPreset> = {
  PLA: PLA_DRYING_PRESET,
  'PLA-CF': { temperature: 45, printingTemperature: 45, durationHours: 12, coolingTemp: 45 },
  PETG: { temperature: 65, printingTemperature: 55, durationHours: 12, coolingTemp: 50 },
  'PETG-ESD': { temperature: 65, printingTemperature: 55, durationHours: 12, coolingTemp: 50 },
  'PETG-CF': { temperature: 65, printingTemperature: 55, durationHours: 12, coolingTemp: 50 },
  ABS: { temperature: 80, printingTemperature: 75, amsProDurationHours: 12, durationHours: 8, coolingTemp: 60 },
  'ABS-GF': { temperature: 80, printingTemperature: 75, amsProDurationHours: 12, durationHours: 8, coolingTemp: 60 },
  ASA: { temperature: 80, printingTemperature: 80, amsProDurationHours: 12, durationHours: 8, coolingTemp: 60 },
  'ASA-CF': { temperature: 80, printingTemperature: 80, amsProDurationHours: 12, durationHours: 8, coolingTemp: 60 },
  TPU: { temperature: 75, printingTemperature: 45, amsProDurationHours: 12, durationHours: 18, coolingTemp: 40 },
  PA: { temperature: 85, printingTemperature: 85, durationHours: 12, coolingTemp: 65 },
  'PA-CF': { temperature: 85, printingTemperature: 85, durationHours: 12, coolingTemp: 65 },
  'PAHT-CF': { temperature: 85, printingTemperature: 85, durationHours: 12, coolingTemp: 65 },
  'PA6-CF': { temperature: 85, printingTemperature: 85, durationHours: 12, coolingTemp: 65 },
  'PA6-GF': { temperature: 85, printingTemperature: 85, durationHours: 12, coolingTemp: 65 },
  'PA12-CF': { temperature: 85, printingTemperature: 85, durationHours: 12, coolingTemp: 65 },
  'PA612-CF': { temperature: 85, printingTemperature: 85, durationHours: 12, coolingTemp: 65 },
  PPA: { temperature: 85, printingTemperature: 85, durationHours: 12, coolingTemp: 65 },
  'PPA-CF': { temperature: 85, printingTemperature: 85, durationHours: 12, coolingTemp: 65 },
  'PPA-GF': { temperature: 85, printingTemperature: 85, durationHours: 12, coolingTemp: 65 },
  PC: { temperature: 80, printingTemperature: 80, amsProDurationHours: 12, durationHours: 8, coolingTemp: 60 },
  PP: { temperature: 60, printingTemperature: 50, durationHours: 12, coolingTemp: 50 },
  PE: { temperature: 45, printingTemperature: 45, durationHours: 12, coolingTemp: 45 },
  'PET-CF': { temperature: 80, printingTemperature: 80, durationHours: 12, coolingTemp: 65 },
  PPS: { temperature: 80, printingTemperature: 80, durationHours: 12, coolingTemp: 65 },
  'PPS-CF': { temperature: 80, printingTemperature: 80, durationHours: 12, coolingTemp: 65 },
  PVA: { temperature: 85, printingTemperature: 70, amsProDurationHours: 12, durationHours: 18, coolingTemp: 40 },
  BVOH: { temperature: 60, printingTemperature: 45, durationHours: 12, coolingTemp: 40 },
  HIPS: { temperature: 80, printingTemperature: 75, durationHours: 12, coolingTemp: 60 },
  SUPPORT: { temperature: 60, printingTemperature: 50, durationHours: 12, coolingTemp: 45 }
}

export function dryingPresetForFilament(filamentType: string): AmsDryingPreset {
  return DRYING_PRESETS[normalizeAmsDryingFilamentType(filamentType)] ?? PLA_DRYING_PRESET
}

/** The longest cycle the form and the API accept, in hours. BambuStudio 2.9's `AMS_DRY_MAX_HOUR`. */
export const AMS_DRYING_MAX_HOURS = 72

/** Bambu's figures for one material in one of the nozzle-rack AMS units. */
interface RackDryingColumn {
  /** Recommended temperature with the printer idle, in C. */
  idle: number
  /** Recommended temperature while a print is running, in C. */
  printing: number
  hours: number
}

/** One material's drying figures for the two AMS units built into a nozzle rack. */
interface RackDryingPreset {
  ams3h: RackDryingColumn
  ams3p: RackDryingColumn
  /** Heat-distortion point of threaded filament in these units, in C. */
  heatDistortion: number
  /** Softening point, in C. BambuStudio sends it as the cycle's cooling target. */
  softening: number
}

const RACK_PLA: RackDryingPreset = {
  ams3h: { idle: 55, printing: 55, hours: 12 }, ams3p: { idle: 55, printing: 55, hours: 12 }, heatDistortion: 60, softening: 65
}
const RACK_PETG: RackDryingPreset = {
  ams3h: { idle: 65, printing: 65, hours: 12 }, ams3p: { idle: 65, printing: 65, hours: 12 }, heatDistortion: 70, softening: 75
}
const RACK_ABS: RackDryingPreset = {
  ams3h: { idle: 80, printing: 80, hours: 8 }, ams3p: { idle: 75, printing: 75, hours: 12 }, heatDistortion: 90, softening: 95
}
const RACK_ASA: RackDryingPreset = { ...RACK_ABS, heatDistortion: 100 }
const RACK_PA: RackDryingPreset = {
  ams3h: { idle: 85, printing: 85, hours: 12 }, ams3p: { idle: 75, printing: 75, hours: 12 }, heatDistortion: 165, softening: 150
}
const RACK_PPS: RackDryingPreset = { ...RACK_PA, ams3p: { idle: 65, printing: 65, hours: 12 } }

/**
 * Drying figures for the AMS-3H and AMS-3P, from the same Bambu filament profiles as
 * {@link DRYING_PRESETS} (BambuStudio 2.9.2.65). The profiles grew four more temperature and time
 * columns for these units, `[3H idle, 3H print, 3P idle, 3P print]`, and a softening and a
 * heat-distortion value per unit type.
 *
 * Kept apart from the AMS 2 Pro and AMS HT table because no rule derives one from the other: PLA is
 * dried 10 C hotter here and tolerates 60 C threaded where an AMS HT allows 45, while ABS runs
 * cooler and longer on the AMS-3P than on the AMS-3H. The two rack units share one heat-distortion
 * and one softening figure in every profile, so each is stored once.
 */
const RACK_DRYING_PRESETS: Record<string, RackDryingPreset> = {
  PLA: RACK_PLA,
  'PLA-CF': RACK_PLA,
  PETG: RACK_PETG,
  'PETG-ESD': RACK_PETG,
  'PETG-CF': RACK_PETG,
  ABS: RACK_ABS,
  'ABS-GF': RACK_ABS,
  ASA: RACK_ASA,
  'ASA-CF': RACK_ASA,
  TPU: { ams3h: { idle: 75, printing: 65, hours: 18 }, ams3p: { idle: 75, printing: 65, hours: 18 }, heatDistortion: 70, softening: 70 },
  PA: RACK_PA,
  'PA-CF': RACK_PA,
  'PAHT-CF': RACK_PA,
  'PA6-CF': RACK_PA,
  'PA6-GF': RACK_PA,
  'PA12-CF': RACK_PA,
  'PA612-CF': RACK_PA,
  PPA: RACK_PA,
  'PPA-CF': RACK_PA,
  'PPA-GF': RACK_PA,
  PC: { ams3h: { idle: 80, printing: 80, hours: 8 }, ams3p: { idle: 75, printing: 75, hours: 12 }, heatDistortion: 105, softening: 90 },
  PP: { ams3h: { idle: 60, printing: 50, hours: 12 }, ams3p: { idle: 60, printing: 50, hours: 12 }, heatDistortion: 60, softening: 55 },
  PE: { ams3h: { idle: 45, printing: 45, hours: 12 }, ams3p: { idle: 45, printing: 45, hours: 12 }, heatDistortion: 45, softening: 50 },
  'PET-CF': { ams3h: { idle: 80, printing: 80, hours: 12 }, ams3p: { idle: 75, printing: 75, hours: 12 }, heatDistortion: 165, softening: 150 },
  PPS: RACK_PPS,
  'PPS-CF': RACK_PPS,
  PVA: { ams3h: { idle: 85, printing: 70, hours: 18 }, ams3p: { idle: 75, printing: 70, hours: 18 }, heatDistortion: 75, softening: 75 },
  BVOH: { ams3h: { idle: 60, printing: 45, hours: 12 }, ams3p: { idle: 60, printing: 45, hours: 12 }, heatDistortion: 65, softening: 50 },
  HIPS: { ams3h: { idle: 80, printing: 75, hours: 12 }, ams3p: { idle: 75, printing: 75, hours: 12 }, heatDistortion: 90, softening: 95 },
  SUPPORT: { ams3h: { idle: 60, printing: 60, hours: 12 }, ams3p: { idle: 60, printing: 60, hours: 12 }, heatDistortion: 60, softening: 65 }
}

/** Whether this is one of the AMS units built into a nozzle rack, which have their own figures. */
function isRackAmsUnitType(unitType: AmsUnitType | undefined): unitType is 'ams-3h' | 'ams-3p' {
  return unitType === 'ams-3h' || unitType === 'ams-3p'
}

/** A material's figures on a nozzle-rack AMS, or null for every other unit type. */
function rackDryingFigures(
  filamentType: string,
  unitType: AmsUnitType | undefined
): (RackDryingColumn & Pick<RackDryingPreset, 'heatDistortion' | 'softening'>) | null {
  if (!isRackAmsUnitType(unitType)) return null
  const preset = RACK_DRYING_PRESETS[normalizeAmsDryingFilamentType(filamentType)] ?? RACK_PLA
  const column = unitType === 'ams-3h' ? preset.ams3h : preset.ams3p
  return { ...column, heatDistortion: preset.heatDistortion, softening: preset.softening }
}

/**
 * The temperature to SUGGEST for this material, given whether a print is running.
 *
 * Mirrors BambuStudio's `AMSDryCtrWin` (`AMSDryControl.cpp`), which picks the idle value when the
 * machine is idle and, while printing, takes the printing value clamped by the material's
 * softening and heat-distortion points. The clamp is kept here as the heat-distortion term only:
 * we hold that figure already ({@link maxSafeAmsDryingTemperature}) but carry no softening table,
 * and on Bambu's current data neither term ever binds, because the printing value is already the
 * lowest of the three for all 18 base materials. It is applied anyway so that a future data change
 * errs downward rather than silently suggesting something that deforms threaded filament.
 *
 * WHY the printing value is lower: the filament is being fed through the AMS while it dries, so it
 * spends the cycle threaded rather than sitting on a spool, and the chamber is already warm. Ours
 * used to suggest the idle figure in both states, which is a silent 10-15C overshoot on PETG, PP,
 * BVOH and support material -- all of them below their heat-distortion point, so the risk
 * assessment had nothing to say about it either.
 *
 * Returns the UNCLAMPED-to-hardware figure; pass it through {@link clampDryingTemperature} for the
 * unit it will run on.
 *
 * `unitType` matters only for the AMS built into a nozzle rack, which has its own columns and
 * takes BambuStudio's full rule while printing: the lowest of the printing, softening and
 * heat-distortion figures (`DevFilamentDryingInfo::GetRecommendedTemp`). Leaving it out gives the
 * AMS HT figure, as before.
 */
/**
 * The duration to SUGGEST for this material on this hardware.
 *
 * Its own function rather than a field read, because the answer depends on the unit: temperature
 * already varies by hardware here (through {@link clampDryingTemperature}) and leaving duration
 * fixed meant an AMS 2 Pro was offered Bambu's 65C paired with the 85C machine's runtime, which is
 * neither of Bambu's two recommendations.
 */
export function recommendedAmsDryingDurationHours(filamentType: string, unitType: AmsUnitType): number {
  const rack = rackDryingFigures(filamentType, unitType)
  if (rack) return rack.hours

  const preset = dryingPresetForFilament(filamentType)
  if (unitType === 'ams-ht') return preset.durationHours
  return preset.amsProDurationHours ?? preset.durationHours
}

export function recommendedAmsDryingTemperature(
  filamentType: string,
  options: { printing?: boolean; unitType?: AmsUnitType } = {}
): number {
  const rack = rackDryingFigures(filamentType, options.unitType)
  if (rack) {
    return options.printing ? Math.min(rack.printing, rack.softening, rack.heatDistortion) : rack.idle
  }

  const preset = dryingPresetForFilament(filamentType)
  if (!options.printing) return preset.temperature
  return Math.min(preset.printingTemperature, maxSafeAmsDryingTemperature(filamentType))
}

/**
 * The cooling target sent with a start command.
 *
 * A nozzle-rack AMS is sent the material's softening point, as BambuStudio sends every unit
 * (`AMSDryControl.cpp`, "cooling_temp"). An AMS 2 Pro or AMS HT keeps the profile's cooling
 * temperature it has always been sent from here, which is lower: nobody has observed what the
 * firmware does with either figure, so the units that dry correctly today are left alone.
 */
export function dryingCoolingTemperature(filamentType: string, unitType?: AmsUnitType): number {
  return rackDryingFigures(filamentType, unitType)?.softening ?? dryingPresetForFilament(filamentType).coolingTemp
}

/**
 * Highest chamber temperature a threaded filament tolerates without
 * deforming (Bambu's per-material heat-distortion point). Drying above this
 * with the filament still fed into the slot risks warping it inside the feed
 * path; unknown materials are treated as PLA, the most sensitive common case.
 */
const MAX_SAFE_DRYING_TEMPERATURES: Record<string, number> = {
  PLA: 45,
  'PLA-CF': 45,
  PETG: 75,
  'PETG-ESD': 75,
  'PETG-CF': 75,
  ABS: 90,
  'ABS-GF': 90,
  ASA: 100,
  'ASA-CF': 100,
  TPU: 45,
  PA: 90,
  'PA-CF': 90,
  'PAHT-CF': 90,
  'PA6-CF': 90,
  'PA6-GF': 90,
  'PA12-CF': 90,
  'PA612-CF': 90,
  PPA: 165,
  'PPA-CF': 165,
  'PPA-GF': 165,
  PC: 105,
  PP: 60,
  PE: 50,
  'PET-CF': 165,
  PPS: 90,
  'PPS-CF': 90,
  PVA: 75,
  BVOH: 65,
  HIPS: 90,
  SUPPORT: 50
}

/** `unitType` selects the nozzle-rack AMS figure, which is higher for PLA, TPU and support. */
export function maxSafeAmsDryingTemperature(filamentType: string, unitType?: AmsUnitType): number {
  const rack = rackDryingFigures(filamentType, unitType)
  if (rack) return rack.heatDistortion
  return MAX_SAFE_DRYING_TEMPERATURES[normalizeAmsDryingFilamentType(filamentType)] ?? 45
}

export interface AmsDryingTemperatureRange {
  min: number
  max: number
}

/**
 * The drying temperature band the unit's heater physically supports, per
 * Bambu Studio: 45-65C on an AMS 2 Pro, 45-85C on an AMS HT and an AMS-3H. An AMS-3P has no heater
 * of its own and is dried by the P3C's drying module, at 45-75C (`DevDryer.cpp`). Unknown future
 * unit types get the conservative AMS 2 Pro band.
 */
export function amsDryingTemperatureRange(unitType: AmsUnitType): AmsDryingTemperatureRange {
  if (unitType === 'ams-3p') return { min: 45, max: 75 }
  return unitType === 'ams-ht' || unitType === 'ams-3h' ? { min: 45, max: 85 } : { min: 45, max: 65 }
}

/**
 * Whether the unit can turn its spools while drying. It does so by feeding filament out and pulling
 * it back, which the AMS built into a nozzle rack cannot do (BambuStudio's
 * `devAmsTypeUtil::CanAutoRetract`), so there the option is neither offered nor sent.
 */
export function amsUnitRotatesSpoolsWhileDrying(unitType: AmsUnitType): boolean {
  return !isRackAmsUnitType(unitType)
}

/** Materials an AMS 2 Pro dries fully; its heater is too cool for every other one. */
const FULLY_DRIED_BY_AMS_2_PRO: ReadonlySet<string> = new Set(['PLA', 'PETG', 'PCTG', 'PP', 'PE', 'EVA', 'PHA', 'BVOH', 'SUPPORT'])
/** Materials no AMS dries fully. */
const FULLY_DRIED_BY_NONE: ReadonlySet<string> = new Set(['PPA', 'PPA-CF', 'PPA-GF', 'PPS', 'PPS-CF'])

/**
 * Whether this unit can dry the material completely, from the profiles'
 * `filament_dev_ams_drying_ams_limitations`. False is worth a note, not a refusal, as in BambuStudio.
 */
export function canAmsFullyDry(filamentType: string, unitType: AmsUnitType): boolean {
  const type = normalizeAmsDryingFilamentType(filamentType)
  if (FULLY_DRIED_BY_NONE.has(type)) return false
  if (unitType === 'ams-ht' || unitType === 'ams-3h') return true
  // The drying module stops at 75 C, short of what nylon and PVA need.
  if (unitType === 'ams-3p') return type !== 'PVA' && !type.startsWith('PA')
  return FULLY_DRIED_BY_AMS_2_PRO.has(type)
}

/** What a drying cycle on a unit heats, and how the printer is told to start it. */
export interface AmsDryingTarget {
  /** `unit` dries every slot, `zone` one zone of the unit, `module` the P3C's drying module. */
  kind: 'unit' | 'zone' | 'module'
  /** The zone the start command names, or null on a unit that reports no zones. */
  zoneId: number | null
  /** Zero-based slots the cycle heats, or null when it heats the whole unit. */
  slots: readonly number[] | null
}

/**
 * What dries this unit, or null when nothing can. The one answer behind the dialog, the API's check
 * and the command sent, so they cannot disagree about which slots a cycle touches.
 *
 * A module wins over a zone because BambuStudio addresses the module as zone 0 whatever the host
 * AMS reports (`DevDryer::FillCommandTarget`).
 */
export function amsDryingTarget(
  unit: Pick<AmsUnit, 'supportDrying' | 'dryingZoneId' | 'dryingSlots' | 'dryingModule'>
): AmsDryingTarget | null {
  if (!unit.supportDrying) return null
  const slots = unit.dryingSlots ?? null
  if (unit.dryingModule) return { kind: 'module', zoneId: 0, slots }
  if (unit.dryingZoneId != null) return { kind: 'zone', zoneId: unit.dryingZoneId, slots }
  return { kind: 'unit', zoneId: null, slots }
}

/** The unit's slots a drying cycle heats: all of them unless the unit dries by zone or module. */
function dryableSlots(unit: AmsUnit): AmsUnit['slots'] {
  const slots = amsDryingTarget(unit)?.slots
  return slots ? unit.slots.filter((slot) => slots.includes(slot.slot)) : unit.slots
}

/**
 * Whether the running print draws filament from the slots a cycle would heat. A printer that does not
 * say which slots it uses is taken to use these, as in BambuStudio's `DevDryer::IsInPrintUse`.
 */
export function isAmsDryingAreaInPrintUse(unit: AmsUnit, isPrinting: boolean): boolean {
  if (!isPrinting) return false
  const isKnown = unit.slots.some((slot) => slot.usedByPrint !== undefined)
  return !isKnown || dryableSlots(unit).some((slot) => slot.usedByPrint)
}

/**
 * The highest temperature that does not affect a print drawing from the heated slots: the lowest
 * printing figure among what is loaded there, or PLA's when nothing is.
 */
export function maxAmsDryingTemperatureWhilePrinting(unit: AmsUnit): number {
  const recommended = loadedDryingTypes(unit).map((type) => recommendedAmsDryingTemperature(type, { printing: true, unitType: unit.type }))
  const lowest = recommended.length > 0 ? Math.min(...recommended) : recommendedAmsDryingTemperature('PLA', { printing: true, unitType: unit.type })
  return clampDryingTemperature(lowest, amsDryingTemperatureRange(unit.type))
}

/** The materials in the slots a cycle heats. An unidentified spool counts as PLA. */
function loadedDryingTypes(unit: AmsUnit): string[] {
  return dryableSlots(unit)
    .filter((slot) => slot.occupied ?? Boolean(slot.filamentType?.trim()))
    .map((slot) => slot.filamentType?.trim() ? normalizeAmsDryingFilamentType(slot.filamentType) : 'PLA')
}

/**
 * The refusals to show for a unit, in the order BambuStudio lists them, or none when the printer
 * would accept a start.
 *
 * `dryingInProgress` alone is not a refusal: Studio shows its ordinary form then
 * (`AMSDryCtrWin::update_state`). Of the four reasons that describe what the AMS is doing, only the
 * first that applies is shown, as in `organize_cannot_reasons_text`.
 */
export function amsDryingRefusalReasons(
  unit: Pick<AmsUnit, 'dryingBlockedReasons'>
): PrinterAmsDryingBlockedReason[] {
  const reported = unit.dryingBlockedReasons ?? []
  const onlyTaskInProgress = reported.length === 1 && reported[0] === 'dryingInProgress'
  if (reported.length === 0 || onlyTaskInProgress) return []

  const shown: PrinterAmsDryingBlockedReason[] = []
  const state = (['dryingInProgress', 'amsBusy', 'filamentAtOutlet', 'filamentAtOutletManualUnload'] as const)
    .find((reason) => reported.includes(reason))
  if (state) shown.push(state)

  for (const reason of ['insufficientPower', 'powerNotConnected', 'unsupportedIn2dMode', 'starting', 'upgrading'] as const) {
    if (reported.includes(reason)) shown.push(reason)
  }

  return shown.length > 0 ? shown : ['busy']
}

/** The sentence for one refusal. Reasons Studio has no text of its own for read as "busy". */
export function amsDryingRefusalText(reason: PrinterAmsDryingBlockedReason): LocalizedText {
  switch (reason) {
    case 'insufficientPower':
      return text('ams.drying.blocked.insufficient-power')
    case 'amsBusy':
      return text('ams.drying.blocked.ams-busy')
    case 'filamentAtOutlet':
      return text('ams.drying.blocked.filament-at-outlet')
    case 'filamentAtOutletManualUnload':
      return text('ams.drying.blocked.filament-at-outlet-manual')
    case 'starting':
      return text('ams.drying.blocked.starting')
    case 'unsupportedIn2dMode':
      return text('ams.drying.blocked.2d-mode')
    case 'dryingInProgress':
      return text('ams.drying.blocked.task-in-progress')
    case 'upgrading':
      return text('ams.drying.blocked.upgrading')
    case 'powerNotConnected':
      return text('ams.drying.blocked.power-not-connected')
    case 'taskOccupied':
    case 'stopping':
    case 'busy':
      return text('ams.drying.blocked.busy')
  }
}

export function clampDryingTemperature(temperature: number, range: AmsDryingTemperatureRange): number {
  return Math.min(range.max, Math.max(range.min, Math.round(temperature)))
}

export interface AmsDryingSlotRisk {
  /** 0-based slot id within the unit. */
  slot: number
  /** Filament type as reported by the AMS; `null` when the spool is unidentified. */
  filamentType: string | null
  /** Heat-distortion limit the requested temperature exceeds, in C. */
  maxSafeTemperature: number
}

/**
 * Slots whose threaded filament would deform at the requested drying
 * temperature. Non-empty means the caller should be warned (and, on the API
 * side, must acknowledge the risk) before the cycle starts: mirroring the
 * check Bambu Studio and the printer LCD apply.
 *
 * Only the slots the cycle heats are graded: on a unit that dries by zone or module the others stay
 * at the unit's own temperature (BambuStudio checks `dryable_slots` only).
 */
export function assessAmsDryingRisk(unit: AmsUnit, temperature: number): AmsDryingSlotRisk[] {
  if (!Number.isFinite(temperature)) return []
  const risks: AmsDryingSlotRisk[] = []
  for (const slot of dryableSlots(unit)) {
    const filamentType = slot.filamentType?.trim() ? slot.filamentType.trim() : null
    const threaded = slot.occupied ?? filamentType != null
    if (!threaded) continue
    const maxSafe = maxSafeAmsDryingTemperature(filamentType ?? 'PLA', unit.type)
    if (temperature > maxSafe) {
      risks.push({ slot: slot.slot, filamentType, maxSafeTemperature: maxSafe })
    }
  }
  return risks
}

/**
 * One user-facing line per flagged slot ("Slot A2, PLA: safe up to 45 °C"). An AMS HT holds a single
 * spool, so its line names the unit instead ("HT-A, PLA: safe up to 45 °C"). Shared so the web
 * warning and the API rejection describe the same slot the same way; each renders it in its own
 * user's language.
 */
export function formatAmsDryingRiskLabel(unitId: number, risk: AmsDryingSlotRisk): LocalizedText {
  const spool = {
    filamentType: risk.filamentType ?? text('ams.drying.unidentified-filament'),
    maxTemperature: risk.maxSafeTemperature
  }
  if (isAmsHtUnitId(unitId)) return text('ams.drying.risk-label-ht', { unit: amsUnitCode(unitId), ...spool })
  return text('ams.drying.risk-label', { slot: amsSlotBadge(unitId, risk.slot), ...spool })
}

/**
 * Server-side validation for a start-drying command against the unit's live
 * state. Returns the user-facing rejection, as text to render, or `null` when the command
 * may proceed. Hardware violations always reject; heat-distortion risks
 * reject only when the caller has not acknowledged them (the web modal warns
 * the user, then sends `acknowledgeRisks`).
 */
export function validateAmsDryingStart(
  unit: AmsUnit,
  command: { temperature: number; acknowledgeRisks: boolean }
): LocalizedText | null {
  if (!amsDryingTarget(unit)) {
    return text('error.ams.drying-unsupported')
  }
  const range = amsDryingTemperatureRange(unit.type)
  if (command.temperature < range.min || command.temperature > range.max) {
    return text('error.ams.drying-temperature-range', { min: range.min, max: range.max })
  }
  const risks = assessAmsDryingRisk(unit, command.temperature)
  if (risks.length > 0 && !command.acknowledgeRisks) {
    return text('error.ams.drying-deforms-filament', {
      temperature: command.temperature,
      risks: risks.map((risk) => formatAmsDryingRiskLabel(unit.unitId, risk))
    })
  }
  return null
}

/**
 * Initial drying-form values for a unit. Mirrors the printer's LCD: the
 * default profile is the loaded material with the lowest recommended drying
 * temperature, so the suggested cycle cannot harm anything else in the unit.
 * The unit's last reported cycle settings are carried over only when they
 * belong to that same profile and are still safe for what is loaded now.
 *
 * `printing` selects the printing-state temperatures, which are lower for eight materials (see
 * {@link recommendedAmsDryingTemperature}). It has to reach the "safest loaded material" choice
 * too, not just the final number: the ranking is by recommended temperature and the printing
 * column reorders it, so grading with idle figures and then displaying a printing one could pick
 * a different material than the one being protected. BambuStudio takes the same minimum over the
 * same state-dependent value (`AMSDryControl.cpp`).
 */
export function defaultAmsDryingProfile(unit: AmsUnit, options: { printing?: boolean } = {}): {
  filamentType: string
  temperature: number
  durationHours: number
  rotateTray: boolean
} {
  const loadedTypes = loadedDryingTypes(unit)
  const recommendedFor = (type: string) => recommendedAmsDryingTemperature(type, { ...options, unitType: unit.type })
  const detectedType = loadedTypes.length > 0
    ? loadedTypes.reduce((safest, type) =>
        recommendedFor(type) < recommendedFor(safest) ? type : safest)
    : normalizeAmsDryingFilamentType(unit.dryFilament ?? 'PLA')
  const range = amsDryingTemperatureRange(unit.type)

  const reportedMatchesSelection =
    unit.dryFilament != null && normalizeAmsDryingFilamentType(unit.dryFilament) === detectedType
  const reportedTemperature =
    reportedMatchesSelection &&
    unit.dryTemperature != null &&
    unit.dryTemperature >= range.min &&
    unit.dryTemperature <= range.max &&
    assessAmsDryingRisk(unit, unit.dryTemperature).length === 0
      ? Math.round(unit.dryTemperature)
      : null
  const reportedDuration =
    reportedMatchesSelection && unit.dryDurationHours != null && unit.dryDurationHours >= 1 && unit.dryDurationHours <= AMS_DRYING_MAX_HOURS
      ? unit.dryDurationHours
      : null

  return {
    filamentType: detectedType,
    temperature: reportedTemperature ?? clampDryingTemperature(recommendedFor(detectedType), range),
    durationHours: reportedDuration ?? recommendedAmsDryingDurationHours(detectedType, unit.type),
    rotateTray: amsUnitRotatesSpoolsWhileDrying(unit.type)
  }
}
