/**
 * Shared helpers for inferring and formatting plate hints from printer-facing
 * file paths and job names.
 */

function parsePositiveInteger(value: string | null | undefined): number | null {
  const parsed = Number.parseInt(value ?? '', 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

function basename(value: string): string {
  const normalized = value.replace(/\\/g, '/')
  let end = normalized.length
  while (end > 0 && normalized[end - 1] === '/') end -= 1
  const slashIndex = normalized.lastIndexOf('/', end - 1)
  return normalized.slice(slashIndex + 1, end)
}

function stripObservedPrintExtension(value: string): string {
  return basename(value.trim().replace(/^file:\/\//i, ''))
    .replace(/\.(gcode(?:\.3mf)?|3mf)$/i, '')
}

function parseExplicitObservedPrintPlateIndex(value: string | null | undefined): number | null {
  if (typeof value !== 'string' || value.trim().length === 0) return null

  const metadataMatch = value.match(/(?:^|\/)Metadata\/plate_(\d+)\.gcode$/i)
  if (metadataMatch) return parsePositiveInteger(metadataMatch[1])

  const explicitPlateMatch = stripObservedPrintExtension(value).match(/(?:^|[ _-])plate[_ -]?(\d+)(?:$|[ _.-])/i)
  if (explicitPlateMatch) return parsePositiveInteger(explicitPlateMatch[1])

  return null
}

function parseDelimitedObservedPlateIndex(value: string | null | undefined): number | null {
  if (typeof value !== 'string' || value.trim().length === 0) return null

  const segments = stripObservedPrintExtension(value)
    .split(' - ')
    .map((segment) => segment.trim())
    .filter(Boolean)

  if (segments.length < 3) return null

  const numericSegments = segments
    .map((segment, index) => ({ segment, index }))
    .filter(({ segment, index }) => index > 0 && index < segments.length - 1 && /^\d+$/.test(segment))

  if (numericSegments.length !== 1) return null
  return parsePositiveInteger(numericSegments[0]?.segment)
}

export function buildPlateGcodeFileHint(plate: number | null | undefined): string | null {
  return plate != null && Number.isFinite(plate) && plate > 0
    ? `Metadata/plate_${Math.floor(plate)}.gcode`
    : null
}

export function extractObservedPrintPlateIndex(value: string | null | undefined): number | null {
  return parseExplicitObservedPrintPlateIndex(value) ?? parseDelimitedObservedPlateIndex(value)
}

export function inferObservedPrintPlateIndex(input: {
  jobName?: string | null
  gcodeFile?: string | null
}): number | null {
  const explicitJobPlate = parseExplicitObservedPrintPlateIndex(input.jobName)
  const explicitFilePlate = parseExplicitObservedPrintPlateIndex(input.gcodeFile)
  if (explicitFilePlate != null) return explicitFilePlate
  if (explicitJobPlate != null) return explicitJobPlate

  const delimitedJobPlate = parseDelimitedObservedPlateIndex(input.jobName)
  const delimitedFilePlate = parseDelimitedObservedPlateIndex(input.gcodeFile)
  if (delimitedJobPlate != null && delimitedFilePlate != null) {
    return delimitedJobPlate === delimitedFilePlate ? delimitedJobPlate : null
  }

  return delimitedJobPlate ?? delimitedFilePlate
}

/**
 * The plate number in a generic plate label: Bambu Studio's name for an unnamed plate (`plate_4`),
 * or the same written as "Plate 4". Null for a name the user gave the plate ("Front Nine"), which is
 * shown as written. A caller shows the number through its own numbered label, so the web says
 * "Platte 4" in German instead of passing an English "Plate 4" through.
 *
 * The English spelling counts as generic too: it is what an English reader's sliced file carries
 * and what older builds showed, so a job named "Model - Plate 4" is treated like "Model - plate_4".
 * A translated spelling ("Platte 4") is not recognized and stays a custom name.
 */
export function fallbackPlateNumber(value: string): number | null {
  const match = value.match(/^plate[_ -]?(\d+)$/i)
  if (!match) return null

  return parsePositiveInteger(match[1])
}

/** The English numbered plate label, for a caller with no catalog: the Home Assistant card. */
function englishPlateLabel(plate: number): string {
  return `Plate ${plate}`
}

/**
 * Show a printer job's friendly plate suffix while preserving custom plate names.
 * The raw job name remains available for printer-file lookups; this is display only.
 *
 * @param plateLabel words a generic plate suffix (`plate_4`) by its number. The web passes its
 *   translated label; the default is English, for the Home Assistant card, which stays English.
 */
export function formatPrinterJobDisplayName(input: {
  jobName: string | null | undefined
  gcodeFile?: string | null | undefined
  plate?: number | null | undefined
}, plateLabel: (plate: number) => string = englishPlateLabel): string {
  const normalizedJobName = input.jobName?.trim()
  if (!normalizedJobName) return ''

  const splitIndex = normalizedJobName.lastIndexOf(' - ')
  if (splitIndex <= 0) return normalizedJobName

  const title = normalizedJobName.slice(0, splitIndex).trim()
  const rawPlateLabel = normalizedJobName.slice(splitIndex + 3).trim()
  if (!title || !rawPlateLabel) return normalizedJobName

  const inferredPlate = input.plate ?? inferObservedPrintPlateIndex({ gcodeFile: input.gcodeFile })
  const genericPlate = fallbackPlateNumber(rawPlateLabel)
  if (genericPlate == null && inferredPlate == null) {
    return normalizedJobName
  }

  // A custom plate name is kept as written; only a generic one is reworded.
  const shownPlateLabel = genericPlate == null ? rawPlateLabel : plateLabel(genericPlate)
  return `${title} - ${shownPlateLabel}`
}
