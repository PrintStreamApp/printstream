/**
 * The checks a print has to pass at the moment it starts, not only when it is queued: an upload takes
 * minutes, and a hotend or spool can be changed at the printer meanwhile.
 *
 * Synchronous on purpose, so a caller can run them inside the very call that publishes the start
 * command with nothing able to happen in between. They read the live status and return the refusal
 * rather than throw, because a queued job fails with it while a request answers with it.
 *
 * Used by `print-filament-compatibility.ts` (before anything is uploaded), `print-dispatcher.ts` and
 * the two routes that start a file already on the printer.
 */
import {
  chainTexts,
  findPrintNozzleDiameterIssues,
  findPrintTrayIssues,
  getPrintStartAvailability,
  isPrinterActiveJobStage,
  nozzleDiameterIssueText,
  nozzleMismatchCause,
  printTrayIssueText,
  text,
  type LocalizedText,
  type NozzleDiameterCompatibilityIssue,
  type NozzleMismatchCause,
  type PrinterNozzleDiameterSelection,
  type PrinterStatus
} from '@printstream/shared'
import type { ThreeMfIndex } from './three-mf.js'

type IndexPlate = ThreeMfIndex['plates'][number]

/** What a print needs of the printer's slots and nozzles, kept from the file when the job is made. */
export interface PrintStartNeeds {
  printerModel: string
  /** Positional over the project's filaments; undefined when the request chose no slots. */
  amsMapping: readonly number[] | undefined
  /** The plate's filaments with the nozzle each was sliced for; null when the file does not say. */
  plateFilaments: IndexPlate['filaments'] | null
  /** Whether the file is a project, whose filaments each need a slot. */
  isProject: boolean
  /**
   * What to grade nozzle size and flow against, or null to leave them ungraded, as for a file started
   * from the printer's own storage.
   */
  nozzles: { plateSizes: IndexPlate['nozzleSizes'] | null; saved: PrinterNozzleDiameterSelection[] | undefined } | null
}

type LiveStatus = PrinterStatus | undefined

/** The plate a print asks for, falling back to the first as every other check does. */
function requestedPlate(index: ThreeMfIndex | null, plate: number): IndexPlate | null {
  return index?.plates.find((entry) => entry.index === plate) ?? index?.plates[0] ?? null
}

/** Reads a print's needs from its parsed file. Pass `gradeNozzles: false` to leave size and flow out. */
export function printStartNeeds(input: {
  printerModel: string
  index: ThreeMfIndex | null
  plate: number
  amsMapping?: readonly number[] | undefined
  isProject: boolean
  savedNozzleDiameters?: PrinterNozzleDiameterSelection[]
  gradeNozzles?: boolean
}): PrintStartNeeds {
  const plate = requestedPlate(input.index, input.plate)
  return {
    printerModel: input.printerModel,
    amsMapping: input.amsMapping,
    plateFilaments: plate?.filaments ?? null,
    isProject: input.isProject,
    nozzles: input.gradeNozzles === false ? null : { plateSizes: plate?.nozzleSizes ?? null, saved: input.savedNozzleDiameters }
  }
}

/** Why the chosen slots cannot be printed from, or null. Never waived: see `print-tray-checks.ts`. */
export function printTrayRefusal(needs: PrintStartNeeds, status: LiveStatus): LocalizedText | null {
  const [issue] = findPrintTrayIssues({
    printerModel: needs.printerModel,
    status,
    // A plate that lists no filaments says nothing about which slots it uses, like an unread file.
    plateFilaments: needs.plateFilaments?.length ? needs.plateFilaments : null,
    amsMapping: needs.amsMapping,
    needsMapping: needs.isProject
  })
  return issue ? printTrayIssueText(issue) : null
}

/**
 * Why the installed nozzles do not fit the sliced file, or null.
 *
 * An undetected or unset diameter is "unknown", not "incompatible": the status parser can fail to
 * populate an extruder's diameter (seen on H2D), and refusing a valid print because *we* could not
 * detect the nozzle is the wrong default. Only a positively conflicting size or flow refuses; the web
 * dialog still warns on unknowns so the user can fix the setting.
 */
export function printNozzleRefusal(needs: PrintStartNeeds, status: LiveStatus): LocalizedText | null {
  if (!needs.nozzles || !needs.plateFilaments) return null
  const issues = findPrintNozzleDiameterIssues({
    status,
    savedNozzleDiameters: needs.nozzles.saved,
    plateFilaments: needs.plateFilaments,
    plateNozzleSizes: needs.nozzles.plateSizes,
    amsMapping: needs.amsMapping
  }).filter((issue) => issue.selectedDiameter !== null)
  if (issues.length === 0) return null

  // One cause at a time: each has its own way out, and the next one shows once this is dealt with.
  const [firstIssue] = issues as [NozzleDiameterCompatibilityIssue, ...NozzleDiameterCompatibilityIssue[]]
  const cause = nozzleMismatchCause(firstIssue)
  return nozzleRefusalText(cause, issues.filter((issue) => nozzleMismatchCause(issue) === cause), needs.printerModel)
}

/** The refusal for issues that share one cause: what is wrong, where, and what to do about it. */
function nozzleRefusalText(
  cause: NozzleMismatchCause,
  issues: readonly NozzleDiameterCompatibilityIssue[],
  printerModel: string
): LocalizedText {
  const parts = issues.map((issue) => nozzleDiameterIssueText(issue, printerModel))
  const details = chainTexts('common.join.bar', parts as [LocalizedText, ...LocalizedText[]])

  switch (cause) {
    case 'slotHotendSize':
      return text('error.print.slot-feeds-other-hotend-size', { details })
    case 'slotHotendFlow':
      return text('error.print.slot-feeds-other-hotend-flow', { details })
    case 'flow':
      return text('error.print.hotend-flow-does-not-match', { details })
    case 'rackHotendSize':
      return text('error.print.rack-has-no-hotend-of-size', { details })
    case 'printerNozzleSize':
      return text('error.print.installed-nozzle-size-does-not', { details })
  }
}

/**
 * Why the printer takes no print for the moment, or null: it runs a job already, perhaps one started at
 * its own screen during our upload, it changes filament, or its nozzle rack is at work. Unlike the other
 * refusals this one ends by itself and says nothing about the file.
 */
export function printerBusyRefusal(status: LiveStatus): LocalizedText | null {
  if (status?.online && isPrinterActiveJobStage(status.stage)) return text('error.print.printer-busy-print-retry-once')
  return getPrintStartAvailability(status).reason
}

/**
 * Everything checked again right before a start command goes out; null when the print may start.
 *
 * @param needs Null when nothing is known about the file; the printer itself is still looked at.
 */
export function printStartRefusal(needs: PrintStartNeeds | null, status: LiveStatus): LocalizedText | null {
  const busy = printerBusyRefusal(status)
  if (busy || !needs) return busy
  return printTrayRefusal(needs, status) ?? printNozzleRefusal(needs, status)
}
