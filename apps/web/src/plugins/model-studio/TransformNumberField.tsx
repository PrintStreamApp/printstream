/**
 * One number field of the transform panel.
 *
 * Typing changes nothing until Enter or until the field is left, so a whole number is one edit and
 * one undo step, as in BambuStudio. Escape puts the field back. The field's arrows apply at once, and
 * all steps made before the field is left are one undo step. While nothing is being typed the field
 * follows the live value, also during a drag of the gizmo.
 */
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Input, Typography } from '@mui/joy'
import { isNumberFieldStep } from '../../lib/numberFieldStep'

/** Floor for one axis field: fits a signed two-decimal value plus its axis letter. */
const AXIS_FIELD_MIN_WIDTH = 74

function roundForDisplay(value: number): string {
  return (Math.round(value * 100) / 100).toString()
}

export function TransformNumberField({ axis, label, value, step, onCommit, applyInRun }: {
  axis: 'x' | 'y' | 'z'
  /** What the row holds, for a screen reader: "Size (mm)". */
  label: string
  value: number
  step: number
  onCommit: (value: number) => void
  /** Make an edit that shares one undo step with the others of the same run. */
  applyInRun: (run: symbol, edit: () => void) => void
}) {
  const inputRef = useRef<HTMLInputElement | null>(null)
  /** What has been typed and not applied yet. Null while the field follows the value. */
  const [draft, setDraft] = useState<string | null>(null)
  const draftRef = useRef<string | null>(null)
  const onCommitRef = useRef(onCommit)
  onCommitRef.current = onCommit
  /** The steps made since the field was entered. Null before the first one. */
  const [stepRun, setStepRun] = useState<symbol | null>(null)

  const changeDraft = (next: string | null): void => {
    draftRef.current = next
    setDraft(next)
  }

  /** Apply what was typed, once. What is not a number is dropped. */
  const commit = (): void => {
    const typed = draftRef.current
    if (typed === null) return
    changeDraft(null)
    const parsed = Number.parseFloat(typed)
    if (Number.isFinite(parsed)) onCommitRef.current(parsed)
  }
  /** Apply one press of an arrow at once. */
  const commitStep = (stepped: string): void => {
    const run = stepRun ?? Symbol('steps')
    setStepRun(run)
    changeDraft(stepped)
    applyInRun(run, commit)
  }
  const leave = (): void => {
    commit()
    setStepRun(null)
  }
  const commitRef = useRef(commit)
  commitRef.current = commit

  // A press elsewhere leaves the field, but the browser only says so after the press has been
  // handled, and by then another object may be selected. So apply it before anything else sees the
  // press, while the object it was typed for is still the selected one.
  const isEditing = draft !== null || stepRun !== null
  useEffect(() => {
    if (!isEditing) return undefined
    const onPointerDown = (event: PointerEvent) => {
      if (event.target === inputRef.current) return
      commitRef.current()
      setStepRun(null)
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    return () => window.removeEventListener('pointerdown', onPointerDown, true)
  }, [isEditing])

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter') commit()
    if (event.key !== 'Escape') return
    // The dialog around the editor would leave the tool for this Escape.
    event.stopPropagation()
    changeDraft(null)
    event.currentTarget.blur()
  }

  return (
    <Input
      size="sm"
      type="number"
      slotProps={{ input: { ref: inputRef, step, 'aria-label': `${label} ${axis.toUpperCase()}` } }}
      value={draft ?? roundForDisplay(value)}
      onFocus={(event) => event.target.select()}
      onChange={(event) => (isNumberFieldStep(event) ? commitStep : changeDraft)(event.target.value)}
      onKeyDown={onKeyDown}
      onBlur={leave}
      startDecorator={<Typography level="body-xs" textColor="text.tertiary">{axis.toUpperCase()}</Typography>}
      sx={{
        // Room for a signed two-decimal value ("-152.57") plus the axis letter. Without a
        // floor the flex row squeezed these until every value was cut off.
        flex: 1,
        minWidth: AXIS_FIELD_MIN_WIDTH,
        '--Input-decoratorChildHeight': '1rem',
        '--Input-paddingInline': '0.375rem',
        '--Input-gap': '0.25rem',
        // An <input> should scroll its value, never ellipsise it.
        '& input': { minWidth: 0, textOverflow: 'clip' }
      }}
    />
  )
}
