/**
 * Decodes the type a printer reports for a nozzle or another tool, in BambuStudio's order
 * (`s_parse_nozzle_type`, `DeviceCore/DevNozzleSystem.cpp`): a known legacy name is a nozzle, `N/A` is
 * a nozzle the printer could not identify, and only then does the first letter of a code say what kind
 * of tool it is. The flow letter counts for a nozzle (`H`) alone: `CE00` is a pen, not a High Flow
 * hotend.
 *
 * Used by `bambu-report-parser.ts` for the toolheads and for the rack.
 */
import type { PrinterNozzle, RackToolKind } from '@printstream/shared'

type NozzleMaterial = PrinterNozzle['material']
type NozzleFlow = PrinterNozzle['flow']

/** What a type says, beyond the size. */
export interface NozzleTypeInfo {
  /** The bare code, without a size suffix. Null when the printer says it does not know the nozzle. */
  typeCode: string | null
  material: NozzleMaterial
  flow: NozzleFlow
}

/**
 * The names printers used before type codes existed (`NozzleTypeStrToEumn`, `PrintConfig.hpp`), still
 * sent by the X1, P1 and A1. Compared without case.
 */
const LEGACY_NOZZLE_MATERIALS: Readonly<Record<string, NozzleMaterial>> = {
  undefine: null,
  hardened_steel: 'hardened-steel',
  stainless_steel: 'stainless-steel',
  tungsten_carbide: 'tungsten-carbide',
  brass: null,
  e3d: null
}

const MATERIAL_BY_CODE: Readonly<Record<string, NozzleMaterial>> = {
  '00': 'stainless-steel',
  '01': 'hardened-steel',
  '05': 'tungsten-carbide'
}

const FLOW_BY_LETTER: Readonly<Record<string, NozzleFlow>> = {
  S: 'standard',
  A: 'standard',
  X: 'standard',
  H: 'high',
  E: 'high',
  U: 'tpu-high',
  T: 'tpu-285',
  B: 'e3d-high'
}

/** The letter each flow is written with when we name a nozzle ourselves. */
const LETTER_BY_FLOW: Readonly<Record<NonNullable<NozzleFlow>, string>> = {
  standard: 'S',
  high: 'H',
  'tpu-high': 'U',
  'tpu-285': 'T',
  'e3d-high': 'B'
}

/**
 * The `nozzle_id` of a pressure-advance command, from flow and size alone, such as `HH00-0.4`.
 *
 * BambuStudio never sends the material digits a nozzle reports (`_generate_nozzle_id`,
 * `DeviceManager.cpp`), so sending `HH01` would file a profile where it does not look. A flow the
 * printer does not report is written as standard, as Studio does (`DevNozzle::ToNozzleVolumeType`).
 */
export function pressureAdvanceNozzleId(flow: NozzleFlow, diameter: string): string {
  return `H${flow ? LETTER_BY_FLOW[flow] : 'S'}00-${diameter}`
}

/** The shortest type BambuStudio reads as a code: a tool letter, a flow letter and two digits. */
const MIN_CODE_LENGTH = 4

function rawType(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

/** Looked up as an own key, so a type such as "constructor" never matches. */
function isLegacyName(name: string): boolean {
  return Object.hasOwn(LEGACY_NOZZLE_MATERIALS, name.toLowerCase())
}

/** The kind of tool a reported type names. Call with a type that is not empty. */
function toolKind(type: string): RackToolKind {
  if (isLegacyName(type) || type.toUpperCase() === 'N/A') return 'nozzle'
  if (type.length < MIN_CODE_LENGTH) return 'other'
  switch (type[0]?.toUpperCase()) {
    case 'H':
      return 'nozzle'
    case 'C':
      return type[1]?.toUpperCase() === 'E' ? 'pen' : 'cutter'
    case 'L':
      return 'laser'
    case 'F':
      return 'fan'
    default:
      return 'other'
  }
}

/** Material and flow of a coded nozzle (`HS01`, or `HS01-0.4` with its size); nothing for another tool. */
function decodeCode(type: string): Pick<NozzleTypeInfo, 'material' | 'flow'> & { typeCode: string } {
  const typeCode = type.toUpperCase().split('-')[0] ?? ''
  const isNozzleCode = typeCode.length >= MIN_CODE_LENGTH && typeCode.startsWith('H')
  return {
    typeCode,
    material: isNozzleCode ? MATERIAL_BY_CODE[typeCode.slice(2, 4)] ?? null : null,
    flow: isNozzleCode ? FLOW_BY_LETTER[typeCode[1] ?? ''] ?? null : null
  }
}

/**
 * The nozzle on a toolhead, from its type; null when none is reported.
 *
 * A legacy name is published as the code, with no material, and with a flow only for `hardened_steel`,
 * which has always read as standard. The other names say nothing about flow: older versions read the
 * second letter of `tungsten_carbide` as "TPU High Flow", which it never was. BambuStudio assumes
 * standard for all of them, but a P1 or X1 can carry a High Flow nozzle under the same name, so
 * nothing more is claimed here.
 */
export function parseToolheadNozzleType(value: unknown): NozzleTypeInfo | null {
  const type = rawType(value)
  if (!type) return null
  if (isLegacyName(type)) {
    return { typeCode: type.toUpperCase(), material: null, flow: type.toLowerCase() === 'hardened_steel' ? 'standard' : null }
  }
  return decodeCode(type)
}

/**
 * What a rack position holds, from its type; null when no type is reported. A nozzle the printer
 * calls `N/A` is still a nozzle, with nothing known about it and so no code to file a profile under.
 */
export function parseRackToolType(value: unknown): (NozzleTypeInfo & { tool: RackToolKind }) | null {
  const type = rawType(value)
  if (!type) return null

  const tool = toolKind(type)
  if (isLegacyName(type)) return { tool, typeCode: type, material: LEGACY_NOZZLE_MATERIALS[type.toLowerCase()] ?? null, flow: null }
  if (type.toUpperCase() === 'N/A') return { tool, typeCode: null, material: null, flow: null }
  return { tool, ...decodeCode(type) }
}

/** The nozzle size some type codes end with (`HS01-0.4`), as written; null for a code without one. */
export function nozzleSizeInTypeCode(value: unknown): string | null {
  return rawType(value)?.split('-')[1] ?? null
}
