/**
 * What a sliced plate uses, for the preview legend: time, filament length and weight per line type,
 * per material and per nozzle.
 *
 * Pure and THREE-free. The G-code gives the SHARES (which feature, filament and nozzle each move
 * belongs to); the slicer's own figures give the TOTALS wherever the file has them (print time,
 * metres and grams per filament), so a column here adds up to the number shown elsewhere in the app.
 * Without those figures (a G-code file sliced elsewhere) lengths are the parser's own and weights
 * come from the header's densities, or are left out.
 *
 * Counterpart: `gcodePreview.ts` accumulates `GcodeStats`; `GcodeToolpathPanel.tsx` draws the rows.
 */
import { GCODE_FEATURE_ROLES, GCODE_SUPPORT_ROLES } from './gcodeFeatureRoles'
import { filamentPrintSeconds } from './filamentPrintTime'
import { gcodeNozzleCount } from './gcodeNozzles'
import type { GcodeStats } from './gcodePreview'

/** The slicer's figures for one filament of the plate, as the file index carries them. */
export interface GcodeUsagePlateFilament {
  /** 1-based project filament id. */
  id: number
  usedGrams?: number | null
  usedMeters?: number | null
  changeSeconds?: number | null
}

/** The slicer's figures for the plate. Null fields mean the file does not say. */
export interface GcodeUsagePlate {
  prediction?: number | null
  filaments: ReadonlyArray<GcodeUsagePlateFilament>
}

export interface GcodeFeatureUsage {
  role: number
  seconds: number
  mm: number
  /** Null when the weight of a filament this feature prints with is unknown. */
  grams: number | null
}

export interface GcodeFilamentUsage {
  /** 1-based project filament id. */
  id: number
  seconds: number
  /** Printed lines other than supports and the prime tower. */
  modelMm: number
  supportMm: number
  towerMm: number
  /** Pushed out without printing a line: purging and priming. */
  purgedMm: number
  totalMm: number
  /** Weight of one mm of this filament, or null when it cannot be told. */
  gramsPerMm: number | null
  /** The nozzle it prints with, or null on a printer with one nozzle or when the file does not say. */
  nozzle: number | null
}

export interface GcodeNozzleUsage {
  nozzle: number
  seconds: number
  mm: number
  grams: number | null
}

export interface GcodeUsage {
  /** The print time: the slicer's when known, else the parser's estimate. */
  totalSeconds: number
  /**
   * Line types that take half a second or more, slowest first. With travel, wipe and the four
   * figures below, their times add up to {@link totalSeconds}.
   */
  features: GcodeFeatureUsage[]
  travelSeconds: number
  wipeSeconds: number
  /** Pushing filament out in place during filament changes, and waiting for it. */
  purgeSeconds: number
  /** Retracting and feeding back in place. */
  retractSeconds: number
  /** The printer's own unloading, loading and nozzle switching at filament changes. */
  changeSeconds: number
  /** The printer's start routine. */
  prepareSeconds: number
  /** Filament purged, over every filament: with the line types' lengths it adds up to the plate's. */
  purgedMm: number
  /** Its weight, or null when the weight of a filament that purges is unknown. */
  purgedGrams: number | null
  /** Filaments the plate uses, by id. */
  filaments: GcodeFilamentUsage[]
  /** One row per nozzle that prints, by nozzle number; empty on a printer with one nozzle. */
  nozzles: GcodeNozzleUsage[]
}

/** How a plate's print time divides, in seconds that add up to `totalSeconds`. */
export interface GcodeTimeBudget {
  /** The slicer's print time when known, else the parser's own estimate. */
  totalSeconds: number
  /** The printer's start routine, before the first layer. Belongs to no layer and no line type. */
  prepareSeconds: number
  /** The printer's own unloading, loading and nozzle switching at filament changes, which no move in the file covers. */
  changeSeconds: number
  /** Multiplies a parsed move time (a line type, travel, purging, a layer's motion) into its share of the rest. */
  timeScale: number
}

/**
 * Divide the print time the way BambuStudio's processor does: prepare first, then the filament
 * changes the printer performs by itself, and only the remainder shared out over the parsed moves.
 *
 * Sharing the whole prediction over the moves, as this did, made every row too long by the same
 * factor: on a two-colour A1 print whose 9554 s hold 4050 s of loading and unloading and 376 s of
 * prepare, a 45 s outer wall read as 310 s.
 *
 * Prepare is the header's total minus its model time when it has both, else the parsed start
 * routine scaled with everything else. The changes are worked out from the G-code and the header's
 * own times (`gcodeFilamentChanges.ts`), not taken from the slice record: the record counts the
 * first load, which prepare already holds, and leaves out switching between nozzles. A change time
 * that would not fit in the total contradicts it and is dropped rather than trusted.
 */
export function gcodeTimeBudget(stats: GcodeStats, plate: GcodeUsagePlate | null): GcodeTimeBudget {
  const parsedMoves = stats.totalSeconds + stats.purgeSeconds + stats.retractSeconds
  const parsedChanges = stats.layerChangeSeconds.reduce((sum, seconds) => sum + seconds, 0)
  const slicerTotal = plate?.prediction ?? stats.headerTotalSeconds
  if (slicerTotal == null || slicerTotal <= 0) {
    // No slicer figure at all: the parser's own seconds stand as they are.
    return {
      totalSeconds: parsedMoves + stats.prepareSeconds + parsedChanges,
      prepareSeconds: stats.prepareSeconds,
      changeSeconds: parsedChanges,
      timeScale: 1
    }
  }

  const headerPrepare = stats.headerModelSeconds != null && stats.headerTotalSeconds != null
    ? Math.min(slicerTotal, Math.max(0, stats.headerTotalSeconds - stats.headerModelSeconds))
    : null

  if (headerPrepare != null) {
    const changeSeconds = parsedChanges < slicerTotal - headerPrepare ? parsedChanges : 0
    const moves = slicerTotal - headerPrepare - changeSeconds
    return { totalSeconds: slicerTotal, prepareSeconds: headerPrepare, changeSeconds, timeScale: parsedMoves > 0 ? moves / parsedMoves : 1 }
  }
  // No model time in the header: the parsed start routine is scaled along with the moves.
  const changeSeconds = parsedChanges < slicerTotal ? parsedChanges : 0
  const parsed = parsedMoves + stats.prepareSeconds
  const timeScale = parsed > 0 ? (slicerTotal - changeSeconds) / parsed : 1
  return { totalSeconds: slicerTotal, prepareSeconds: stats.prepareSeconds * timeScale, changeSeconds, timeScale }
}

/**
 * The time to show for each layer, adding up to the print time WITHOUT the prepare time.
 *
 * A layer's parsed motion takes its share of the moves, and the printer's own work at its filament
 * changes comes on top, so a layer that swaps filament reads longer than its neighbours, as it
 * prints. The Layer time scheme is painted from these same numbers.
 */
export function gcodeLayerSeconds(stats: GcodeStats, plate: GcodeUsagePlate | null): number[] {
  const budget = gcodeTimeBudget(stats, plate)
  const parsedMotion = stats.layerSeconds.reduce((sum, seconds) => sum + seconds, 0)
  const motion = budget.totalSeconds - budget.prepareSeconds - budget.changeSeconds
  const scale = parsedMotion > 0 ? motion / parsedMotion : 1
  // Zero when the budget dropped the change times, so a layer does not count what the total lacks.
  const countsChanges = budget.changeSeconds > 0
  return stats.layerSeconds.map((seconds, layer) => seconds * scale + (countsChanges ? stats.layerChangeSeconds[layer] ?? 0 : 0))
}

/** A purge shorter than this is the slicer rounding its metres to the centimetre, not a purge. */
const PURGE_ROUNDING_MM = 10

/**
 * How a filament's parsed lengths become the shown ones, and what a mm of it weighs.
 *
 * Printed lines are measured exactly (within half a percent of the slicer on real two-filament
 * slices for the H2C, H2D, X2D, H3C and P1S), while the parsed purge runs up to a tenth over,
 * because it also sees what the printer's own start routine pushes out. So the lines stand as
 * parsed, and the purge is what the slicer's metres leave after them. The slicer's figures are the
 * slice record's, or failing that the file's own header. With neither, the parsed purge stands and
 * the header's density gives the weight.
 */
function reconcileFilament(
  stats: GcodeStats,
  filament: number,
  printedMm: number,
  parsedPurgedMm: number,
  plate: GcodeUsagePlateFilament | undefined
): { lineScale: number; purgedMm: number; gramsPerMm: number | null } {
  // The slice record first, then the file's own header, which carries the same totals: without it a
  // bare G-code file fell back to the parsed purge alone.
  const usedMm = (plate?.usedMeters ?? 0) * 1000 || (stats.headerFilamentMm[filament] ?? 0)
  const usedGrams = plate?.usedGrams || (stats.headerFilamentGrams[filament] ?? 0)
  // The slicer rounds to the centimetre, so the lines can come out a touch longer than its total,
  // and a printer that purges nothing can seem to purge a few millimetres.
  const lineScale = usedMm > 0 && printedMm > usedMm ? usedMm / printedMm : 1
  const remainder = usedMm > 0 ? Math.max(0, usedMm - printedMm) : parsedPurgedMm
  const purgedMm = usedMm > 0 && remainder < PURGE_ROUNDING_MM ? 0 : remainder
  const totalMm = printedMm * lineScale + purgedMm

  if (usedGrams > 0 && totalMm > 0) return { lineScale, purgedMm, gramsPerMm: usedGrams / totalMm }
  const density = stats.filamentDensities[filament] ?? 0
  // g/cm3 times mm3 is milligrams.
  return { lineScale, purgedMm, gramsPerMm: density > 0 ? (density * stats.filamentAreaMm2) / 1000 : null }
}

/** Build every legend figure for a plate. `plate` is null for a G-code file with no slice record. */
export function gcodeUsage(stats: GcodeStats, plate: GcodeUsagePlate | null): GcodeUsage {
  const budget = gcodeTimeBudget(stats, plate)
  const { totalSeconds, timeScale } = budget
  const showsNozzles = gcodeNozzleCount(stats.nozzleLayout) > 1

  // The filaments worth a row: the ones the slicer says the plate uses, plus any the G-code prints
  // with that the slice record does not list (always the case for a file with no record).
  const ids = new Set<number>()
  for (const filament of plate?.filaments ?? []) if ((filament.usedGrams ?? 0) > 0) ids.add(filament.id)
  stats.filamentFeatureMm.forEach((row, filament) => {
    if (row.some((mm) => mm > 0) || (stats.filamentPurgedMm[filament] ?? 0) > 0) ids.add(filament + 1)
  })
  const sortedIds = [...ids].sort((left, right) => left - right)
  const seconds = filamentPrintSeconds(
    sortedIds.map((id) => ({ id, changeSeconds: plate?.filaments.find((filament) => filament.id === id)?.changeSeconds })),
    stats.filamentSeconds,
    totalSeconds
  )

  const roleCount = stats.featureSeconds.length
  const featureMm = new Array<number>(roleCount).fill(0)
  const featureGrams = new Array<number | null>(roleCount).fill(0)
  let totalPurgedMm = 0
  let totalPurgedGrams: number | null = 0
  const filaments = sortedIds.map((id): GcodeFilamentUsage => {
    const filament = id - 1
    const row = stats.filamentFeatureMm[filament] ?? []
    const printedMm = row.reduce((sum, mm) => sum + mm, 0)
    const { lineScale, purgedMm, gramsPerMm } = reconcileFilament(
      stats, filament, printedMm, stats.filamentPurgedMm[filament] ?? 0, plate?.filaments.find((entry) => entry.id === id)
    )

    // Purge the engine prints as lines of its own has a Flush row among the line types; this is
    // the rest, which no line type shows.
    totalPurgedMm += purgedMm
    if (purgedMm > 0) totalPurgedGrams = gramsPerMm == null || totalPurgedGrams == null ? null : totalPurgedGrams + purgedMm * gramsPerMm

    const usage: GcodeFilamentUsage = {
      id, seconds: seconds.get(id) ?? 0, modelMm: 0, supportMm: 0, towerMm: 0,
      purgedMm, totalMm: printedMm * lineScale + purgedMm, gramsPerMm,
      nozzle: showsNozzles ? stats.nozzleLayout.filamentNozzles[filament] ?? null : null
    }
    row.forEach((parsed, role) => {
      const mm = parsed * lineScale
      if (mm <= 0) return
      if (role === GCODE_FEATURE_ROLES.flush) usage.purgedMm += mm
      else if (role === GCODE_FEATURE_ROLES.primeTower) usage.towerMm += mm
      else if (GCODE_SUPPORT_ROLES.has(role)) usage.supportMm += mm
      else usage.modelMm += mm
      featureMm[role] = featureMm[role]! + mm
      const grams = featureGrams[role]
      featureGrams[role] = gramsPerMm == null || grams == null ? null : grams + mm * gramsPerMm
    })
    return usage
  })

  const features = stats.featureSeconds
    .map((parsed, role): GcodeFeatureUsage => ({ role, seconds: parsed * timeScale, mm: featureMm[role] ?? 0, grams: featureGrams[role] ?? null }))
    .filter((feature) => feature.seconds >= 0.5)
    .sort((left, right) => right.seconds - left.seconds)

  return {
    totalSeconds,
    features,
    travelSeconds: stats.travelSeconds * timeScale,
    wipeSeconds: stats.wipeSeconds * timeScale,
    purgeSeconds: stats.purgeSeconds * timeScale,
    retractSeconds: stats.retractSeconds * timeScale,
    changeSeconds: budget.changeSeconds,
    prepareSeconds: budget.prepareSeconds,
    purgedMm: totalPurgedMm,
    purgedGrams: totalPurgedGrams,
    filaments,
    nozzles: nozzleUsage(filaments)
  }
}

/** Add the filaments up by the nozzle they print with. */
function nozzleUsage(filaments: readonly GcodeFilamentUsage[]): GcodeNozzleUsage[] {
  const byNozzle = new Map<number, GcodeNozzleUsage>()
  for (const filament of filaments) {
    if (filament.nozzle == null) continue
    const row = byNozzle.get(filament.nozzle) ?? { nozzle: filament.nozzle, seconds: 0, mm: 0, grams: 0 }
    row.seconds += filament.seconds
    row.mm += filament.totalMm
    row.grams = row.grams == null || filament.gramsPerMm == null ? null : row.grams + filament.totalMm * filament.gramsPerMm
    byNozzle.set(filament.nozzle, row)
  }
  return [...byNozzle.values()].sort((left, right) => left.nozzle - right.nozzle)
}
