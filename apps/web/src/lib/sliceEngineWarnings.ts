/**
 * Arranges a slice result's engine warnings for display: one group per plate when the result has
 * several plates, and a warning every plate raised shown once instead of once per plate.
 *
 * Counterpart: the slicer service collects and de-duplicates them
 * (`apps/slicer/src/engine-warnings.ts`) onto `SlicingMetadata.engineWarnings`; this only groups.
 */
import type { SliceEngineWarning } from '@printstream/shared'

/** Where a group of warnings applies: one plate, every sliced plate, or nowhere the engine named. */
export type SliceEngineWarningScope =
  | { kind: 'unplaced' }
  | { kind: 'all-plates' }
  | { kind: 'plate'; plate: number }

export interface SliceEngineWarningGroup {
  scope: SliceEngineWarningScope
  warnings: SliceEngineWarning[]
}

/** What makes two warnings the same sentence, whichever plate each is on. */
function warningIdentity(warning: SliceEngineWarning): string {
  return JSON.stringify([warning.message?.key ?? null, warning.message?.params ?? null, warning.text ?? null])
}

/**
 * Group warnings by where they apply, in reading order: unplaced, every plate, then plate by plate.
 *
 * @param slicedPlates The 1-based plates the result covers. A warning found on each of them (when
 *   there are at least two) moves to the single "all plates" group.
 */
export function groupSliceEngineWarnings(
  warnings: readonly SliceEngineWarning[],
  slicedPlates: readonly number[]
): SliceEngineWarningGroup[] {
  const sharedByEveryPlate = identitiesOnEveryPlate(warnings, slicedPlates)
  const unplaced: SliceEngineWarning[] = []
  const allPlates = new Map<string, SliceEngineWarning>()
  const byPlate = new Map<number, SliceEngineWarning[]>()

  for (const warning of warnings) {
    const identity = warningIdentity(warning)
    if (warning.plate == null) {
      unplaced.push(warning)
    } else if (sharedByEveryPlate.has(identity)) {
      if (!allPlates.has(identity)) allPlates.set(identity, warning)
    } else {
      byPlate.set(warning.plate, [...(byPlate.get(warning.plate) ?? []), warning])
    }
  }

  const groups: SliceEngineWarningGroup[] = []
  if (unplaced.length > 0) groups.push({ scope: { kind: 'unplaced' }, warnings: unplaced })
  if (allPlates.size > 0) groups.push({ scope: { kind: 'all-plates' }, warnings: [...allPlates.values()] })
  for (const plate of [...byPlate.keys()].sort((a, b) => a - b)) {
    groups.push({ scope: { kind: 'plate', plate }, warnings: byPlate.get(plate) ?? [] })
  }
  return groups
}

/** The warnings raised on every one of the sliced plates; empty unless there are several plates. */
function identitiesOnEveryPlate(warnings: readonly SliceEngineWarning[], slicedPlates: readonly number[]): Set<string> {
  const shared = new Set<string>()
  if (slicedPlates.length < 2) return shared

  const platesByIdentity = new Map<string, Set<number>>()
  for (const warning of warnings) {
    if (warning.plate == null) continue
    const identity = warningIdentity(warning)
    platesByIdentity.set(identity, (platesByIdentity.get(identity) ?? new Set<number>()).add(warning.plate))
  }
  for (const [identity, plates] of platesByIdentity) {
    if (slicedPlates.every((plate) => plates.has(plate))) shared.add(identity)
  }
  return shared
}

/**
 * Whether the groups need headings. A single-plate result has one place a warning can be about, so
 * a heading would only be clutter; several plates always get one, even when only one plate warned,
 * because the reader has to know which.
 */
export function sliceEngineWarningGroupsNeedHeadings(groups: readonly SliceEngineWarningGroup[], slicedPlateCount: number): boolean {
  if (slicedPlateCount > 1) return groups.some((group) => group.scope.kind !== 'unplaced')
  return groups.filter((group) => group.scope.kind === 'plate').length > 1
}
