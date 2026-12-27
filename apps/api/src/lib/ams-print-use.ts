/**
 * Which AMS slots the running print draws from, for `bambu-report-parser.ts`. Mirrors BambuStudio's
 * `DevDryer::IsInPrintUse`: a tray's own `print_status` when the firmware sends one, otherwise
 * `print.mapping`, which lists the slot of each filament in the job as `(unit << 8) | slot`.
 */
import type { PrinterStatus } from '@printstream/shared'

type AmsUnits = PrinterStatus['ams']

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null
const records = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter(isRecord) : [])
const slotCode = (unitId: number, slotId: number): number => (unitId << 8) | slotId

/** What each tray says about itself, by slot code. A spool waiting as a refill counts as used. */
function trayPrintUse(print: Record<string, unknown>): Map<number, boolean> {
  const uses = new Map<number, boolean>()
  const units = isRecord(print.ams) ? records(print.ams.ams) : []
  for (const unit of units) {
    for (const tray of records(unit.tray)) {
      const code = slotCode(Number(unit.id), Number(tray.id))
      if (typeof tray.print_status === 'number') uses.set(code, tray.print_status !== 0)
    }
  }
  return uses
}

/**
 * Notes on every slot whether the running print uses it. A report that says nothing keeps what was
 * known, and an empty mapping makes it unknown again, because no job is then described.
 *
 * @param units The units as this report leaves them.
 * @param previous The units before it, for what a rebuilt slot no longer carries.
 * @returns The units, or `units` itself when no slot changes.
 */
export function applyPrintUse(units: AmsUnits, print: Record<string, unknown>, previous: AmsUnits): AmsUnits {
  const reported = trayPrintUse(print)
  const mapping = Array.isArray(print.mapping) ? print.mapping.map(Number) : null
  const known = new Map(previous.flatMap((unit) => unit.slots.map((slot) => [slotCode(unit.unitId, slot.slot), slot.usedByPrint] as const)))

  const useOf = (code: number): boolean | undefined => {
    if (reported.has(code)) return reported.get(code)
    if (!mapping) return known.get(code)
    return mapping.length > 0 ? mapping.includes(code) : undefined
  }

  let hasChanged = false
  const next = units.map((unit) => ({
    ...unit,
    slots: unit.slots.map((slot) => {
      const usedByPrint = useOf(slotCode(unit.unitId, slot.slot))
      if (usedByPrint === slot.usedByPrint) return slot
      hasChanged = true
      const { usedByPrint: _previous, ...rest } = slot
      return usedByPrint === undefined ? rest : { ...rest, usedByPrint }
    })
  }))
  return hasChanged ? next : units
}
