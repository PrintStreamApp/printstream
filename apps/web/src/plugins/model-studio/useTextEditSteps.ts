/**
 * The Text tool's settings, with every setting an edit of its own.
 *
 * The text on the model is rebuilt a moment after its settings change, and each rebuild is one undo
 * step. Two settings can change in the same instant: pressing the angle slider while a number is
 * still being typed applies the number and turns the text together. So a change always starts from
 * the newest settings, never from the ones last drawn, and a second setting waits until the first has
 * landed, which keeps both and lets undo take them back one at a time. More changes to the setting
 * that is still on its way, such as a slider drag or typing, stay one step.
 *
 * Closing the tool does not drop an edit: Done can follow a typed number at once. So the tool's
 * session stays until `isUnfinished` says that nothing is on its way any more.
 */
import { useCallback, useRef, useState } from 'react'
import type { TextToolValue } from './lib/textToolValue'

/** Computes the next settings from the newest ones. */
export type TextToolUpdate = (current: TextToolValue) => TextToolValue

export interface TextEditSteps {
  /** The settings to build the text from. */
  applied: TextToolValue
  /** The settings the panel shows, with the edits that still wait for their turn. */
  shown: TextToolValue
  /** Whether an edit has not been built yet. */
  isUnfinished: boolean
  /** Change settings as an edit. */
  edit: (update: TextToolUpdate) => void
  /** Put other settings in place, such as another text's or an undone one's. Drops what still waits. */
  replace: (value: TextToolValue) => void
  /** Say that these settings have been built, or could not be, so the next edit may follow. */
  settle: (value: TextToolValue) => void
  /** Drop every edit that has not been built yet, for a scene that undo or redo put in place. */
  drop: () => void
}

/** Which settings differ, as one key. */
function changedSettings(from: TextToolValue, to: TextToolValue): string {
  const keys = new Set([...Object.keys(from), ...Object.keys(to)]) as Set<keyof TextToolValue>
  return [...keys].filter((key) => from[key] !== to[key]).sort().join()
}

interface Steps {
  applied: TextToolValue
  /** The settings that changed in `applied` and are not built yet; null when it is settled. */
  building: string | null
  waiting: ReadonlyArray<{ value: TextToolValue; changed: string }>
}

export function useTextEditSteps(initial: TextToolValue): TextEditSteps {
  const [steps, setSteps] = useState<Steps>({ applied: initial, building: null, waiting: [] })
  // Read and written at once, because two edits can arrive before the next render.
  const stepsRef = useRef(steps)
  const update = useCallback((next: Steps): void => {
    stepsRef.current = next
    setSteps(next)
  }, [])

  const edit = useCallback((change: TextToolUpdate): void => {
    const { applied, building, waiting } = stepsRef.current
    const newest = waiting.at(-1)?.value ?? applied
    const value = change(newest)
    const changed = changedSettings(newest, value)
    if (!changed) return

    const last = waiting.at(-1)
    if (last?.changed === changed) {
      update({ applied, building, waiting: [...waiting.slice(0, -1), { value, changed }] })
    } else if (last || (building !== null && building !== changed)) {
      update({ applied, building, waiting: [...waiting, { value, changed }] })
    } else {
      update({ applied: value, building: changed, waiting })
    }
  }, [update])

  const replace = useCallback((value: TextToolValue): void => {
    update({ applied: value, building: null, waiting: [] })
  }, [update])

  const settle = useCallback((value: TextToolValue): void => {
    const { applied, waiting } = stepsRef.current
    // An older rebuild may end after a newer one began.
    if (applied !== value) return
    const [next, ...rest] = waiting
    if (next) update({ applied: next.value, building: next.changed, waiting: rest })
    else if (stepsRef.current.building !== null) update({ applied, building: null, waiting: [] })
  }, [update])

  const drop = useCallback((): void => {
    const { applied, building } = stepsRef.current
    if (building !== null) update({ applied, building: null, waiting: [] })
  }, [update])

  return {
    applied: steps.applied,
    shown: steps.waiting.at(-1)?.value ?? steps.applied,
    isUnfinished: steps.building !== null,
    edit, replace, settle, drop
  }
}
