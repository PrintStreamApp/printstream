/**
 * Per-copy object deselection for a print dialog's active plate.
 *
 * Shared by every dialog that offers the object checklist (`PrintObjectsSection`): the library
 * print dialog, the printer-storage print dialog and the print queue's item dialog. They each
 * used to hold this state their own way, which is how a re-print came to open with every object
 * ticked although the original print had left some out.
 *
 * The selection is held in the WIRE shape (`skipObjects` + `skipInstances`), not as row keys,
 * because a stored selection (a queued item's options, a history job's recorded skips) has to
 * seed itself before the plate's objects have loaded. Row keys are derived from it once the
 * units are known, so a seed survives the plate list resolving.
 */
import { useMemo, useState } from 'react'
import { platePrintDeselectedKeys, platePrintSkipSelection } from '@printstream/shared'
import type { PlatePrintSkipSelection, PlatePrintUnit } from '@printstream/shared'

/** A deselection in either id space the print request accepts. */
export interface StoredPlateSkipSelection {
  /** Whole models by the plates index's `objects[].id` (selections saved by older clients). */
  skipObjects?: number[]
  /** Individual placements by `identify_id`. */
  skipInstances?: number[]
}

/** A stored selection and the plate it was made on. */
export interface PlateObjectDeselectionSeed extends StoredPlateSkipSelection {
  /** Same form as the hook's `plateKey`; the seed applies only while they are equal. */
  plateKey: string
}

export interface PlateObjectDeselection {
  /** Row keys (`PlatePrintUnit.key`) currently unticked. */
  deselectedKeys: ReadonlySet<string>
  /** Tick or untick one row. */
  toggle: (key: string, selected: boolean) => void
  /** The current selection resolved against the units on screen, ready for the request. */
  skipSelection: PlatePrintSkipSelection
}

/**
 * Track which copies on the active plate the user left out.
 *
 * @param units The active plate's rows (`platePrintUnits`), empty while the plate loads.
 * @param plateKey Identifies the plate the rows belong to (include the file or version when the
 *   dialog can switch those). Switching plate discards the user's edits, so every plate, including
 *   one switched back to, starts from its seed or with everything ticked.
 * @param seed A stored selection to open with, such as the objects a history job skipped. It
 *   applies only to the plate it was made on and until the user edits that plate.
 */
export function usePlateObjectDeselection(input: {
  units: ReadonlyArray<PlatePrintUnit>
  plateKey: string | null
  seed?: PlateObjectDeselectionSeed | null
}): PlateObjectDeselection {
  const { units, plateKey, seed } = input
  const [edit, setEdit] = useState<{ plateKey: string | null; selection: StoredPlateSkipSelection } | null>(null)
  // Drop an edit as soon as its plate is no longer active (React's adjust-state-during-render
  // pattern), so returning to that plate does not bring back unticks the user left behind.
  if (edit && edit.plateKey !== plateKey) setEdit(null)

  // The user's own edit wins on its plate; otherwise a seed made on this plate; otherwise none.
  const editSelection = edit && edit.plateKey === plateKey ? edit.selection : null
  const seedApplies = seed != null && seed.plateKey === plateKey
  const seedObjects = seedApplies ? seed.skipObjects : undefined
  const seedInstances = seedApplies ? seed.skipInstances : undefined

  const deselectedKeys = useMemo(
    () => platePrintDeselectedKeys(units, editSelection ?? { skipObjects: seedObjects, skipInstances: seedInstances }),
    [units, editSelection, seedObjects, seedInstances]
  )
  const skipSelection = useMemo(() => platePrintSkipSelection(units, deselectedKeys), [units, deselectedKeys])

  const toggle = (key: string, selected: boolean) => {
    const next = new Set(deselectedKeys)
    if (selected) next.delete(key)
    else next.add(key)
    // Stored as instances only: the rows on screen resolve any legacy whole-object selection to
    // concrete copies, and keeping both would describe one exclusion in two id spaces.
    setEdit({ plateKey, selection: platePrintSkipSelection(units, next) })
  }

  return { deselectedKeys, toggle, skipSelection }
}
