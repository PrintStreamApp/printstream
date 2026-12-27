/**
 * Materials BambuStudio advises against for a nozzle's size and flow, such as wood-filled PLA on a
 * 0.2 mm nozzle (`resources/info/nozzle_incompatibles.json`, 2.9.2.65).
 *
 * Advice only. Whether a nozzle can print a material at all is a separate rule, in the shared
 * filament and nozzle profile.
 */
import type { PrinterNozzleFlow } from '@printstream/shared'

const COARSE_NOZZLE = ['Bambu PLA Silk+', 'Bambu PLA Silk', 'Bambu PLA Aero', 'Bambu ASA-Aero']
const HIGH_FLOW_04 = [
  'Bambu PLA-CF', 'Bambu PETG-CF', 'Bambu ASA-CF', 'Bambu PAHT-CF', 'Bambu PET-CF', 'Bambu PA6-CF',
  'Bambu PA6-GF', 'Bambu PPA-CF', 'Bambu PPS-CF'
]

/** Preset names without their printer, by flow and then by nozzle size in mm. */
const UNSUITED: Partial<Record<PrinterNozzleFlow, Record<string, readonly string[]>>> = {
  standard: {
    '0.2': ['Bambu PLA Marble', 'Bambu PLA Sparkle', 'Bambu PLA Wood', 'Bambu PLA Galaxy', 'Bambu PETG Translucent', 'Bambu PLA Translucent'],
    '0.6': COARSE_NOZZLE,
    '0.8': COARSE_NOZZLE
  },
  high: { '0.4': HIGH_FLOW_04 },
  'e3d-high': { '0.4': HIGH_FLOW_04 }
}

/**
 * Whether BambuStudio advises against a material on a nozzle.
 *
 * @param material The preset's name without its printer ("Bambu PLA Wood").
 * @param flow Null when the slicer has yet to choose between nozzles that differ, which is not judged.
 */
export function isUnsuitedToNozzle(material: string, diameter: string, flow: PrinterNozzleFlow | null): boolean {
  if (!flow) return false
  return UNSUITED[flow]?.[Number.parseFloat(diameter).toFixed(1)]?.includes(material) ?? false
}
