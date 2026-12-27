/**
 * Whether the nozzles fitted to a printer have the flow a file was sliced for, per extruder.
 *
 * The flow decides a slice's speeds and limits, so BambuStudio refuses a print whose flow the fitted
 * nozzle does not have ("The nozzle type doesn't match. Please re-slice.",
 * `SelectMachineDialog::CheckErrorExtruderNozzleWithSlicing`). So do we, in the print dialog, the
 * queue and the API, through `findPrintNozzleDiameterIssues`. A printer with a nozzle rack is left to
 * `nozzle-rack.ts`. That leaves out the fixed left nozzle of an H2C, which BambuStudio does compare:
 * nothing here can slice for its flow yet, so a refusal would have no way out.
 *
 * One difference: BambuStudio also refuses when the printer does not say which flow is fitted. Here
 * anything unknown leaves the print alone.
 */
import { normalizeNozzleDiameter, type NozzleDiameterCompatibilityIssue } from './print-compatibility.js'
import type { PrinterNozzle, PrinterNozzleFlow, PrinterStatus } from './printer-contracts.js'

/** A nozzle type that carries a flow letter, such as `HS01` or `HH00-0.4`. */
const CODED_NOZZLE_TYPE = /^H[A-Z]\d{2}/i

/**
 * The flow a printer really reports for a nozzle; null when it does not. The X1, P1 and A1 send old
 * names such as `hardened_steel`, which a High Flow nozzle can carry as well, so those say nothing.
 */
export function reportedNozzleFlow(nozzle: Pick<PrinterNozzle, 'typeCode' | 'flow'> | null | undefined): PrinterNozzleFlow | null {
  const namesNoFlow = nozzle?.typeCode != null && !CODED_NOZZLE_TYPE.test(nozzle.typeCode)
  return namesNoFlow ? null : nozzle?.flow ?? null
}

/**
 * The extruders whose fitted nozzle has another flow than a used filament was sliced for. None for a
 * printer with a rack. Skips an extruder that already has a size issue, which is the first thing to fix.
 *
 * @param input.plateFilaments Filaments the plate prints; one that names no flow is not judged.
 */
export function findFittedNozzleFlowIssues(input: {
  status: Partial<Pick<PrinterStatus, 'nozzles' | 'nozzleRack'>> | null | undefined
  plateFilaments: ReadonlyArray<{ nozzleId?: number | null; nozzleDiameter?: string | null; nozzleFlow?: PrinterNozzleFlow | null }>
  sizeIssues?: readonly NozzleDiameterCompatibilityIssue[]
}): NozzleDiameterCompatibilityIssue[] {
  if (input.status?.nozzleRack) return []
  const nozzles = input.status?.nozzles ?? []
  const issues = new Map<number, NozzleDiameterCompatibilityIssue>()

  for (const filament of input.plateFilaments) {
    const extruderId = filament.nozzleId ?? (nozzles.length === 1 ? 0 : null)
    if (extruderId === null || issues.has(extruderId)) continue
    if (input.sizeIssues?.some((issue) => issue.extruderId === extruderId)) continue

    const nozzle = nozzles.find((entry) => entry.extruderId === extruderId)
    const fittedFlow = reportedNozzleFlow(nozzle)
    const size = normalizeNozzleDiameter(filament.nozzleDiameter ?? nozzle?.diameter)
    if (!filament.nozzleFlow || !fittedFlow || !size || filament.nozzleFlow === fittedFlow) continue

    issues.set(extruderId, {
      extruderId,
      requiredDiameter: size,
      selectedDiameter: size,
      requiredFlow: filament.nozzleFlow,
      selectedFlow: fittedFlow
    })
  }
  return [...issues.values()]
}
