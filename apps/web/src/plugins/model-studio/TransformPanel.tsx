/**
 * The manual transform panel: position, rotation, or scale and size of what is selected, for the
 * tool that is open. Editing a field changes the live object and gizmo; the values follow the gizmo.
 *
 * Shows the ONE group the active tool edits, not all three. BambuStudio also opens one panel per
 * tool; ours floats over the viewport, where inert readouts would cost the user real bed space.
 */
import { useEffect, useState, type MutableRefObject, type ReactNode } from 'react'
import { Button, IconButton, Sheet, Stack, ToggleButtonGroup, Tooltip, Typography } from '@mui/joy'
import LockRoundedIcon from '@mui/icons-material/LockRounded'
import LockOpenRoundedIcon from '@mui/icons-material/LockOpenRounded'
import RestartAltRoundedIcon from '@mui/icons-material/RestartAltRounded'
import { useTr } from '../../localization/i18n'
import type { SelectedTransform, TransformGizmoMode } from './editorGeometry'
import type { ScaleCoordinates } from './lib/editorObjectPose'
import { TransformNumberField } from './TransformNumberField'

/** Shared height for the group headers, so Scale's controls cannot push its fields out of line. */
const AXIS_HEADER_HEIGHT = 24

type AxisValues = { x: number; y: number; z: number }
type AxisChange = (axis: 'x' | 'y' | 'z', value: number) => void

interface TransformPanelProps {
  transform: SelectedTransform
  /** Which tool is active, and therefore which axis group this panel shows. */
  mode: TransformGizmoMode
  /**
   * Shown above the rows when the values describe something other than the selected
   * object: e.g. a selected PART's object-local placement (BambuStudio's "Volume
   * Operations" title). Omitted for the plain object transform.
   */
  heading?: string
  uniformScale: boolean
  onToggleUniformScale: (value: boolean) => void
  /** Along which axes one object is scaled. Null hides the choice: several objects, or a part. */
  scaleCoordinates: ScaleCoordinates | null
  onScaleCoordinates: (value: ScaleCoordinates) => void
  onPosition: AxisChange
  onRotation: AxisChange
  onScale: AxisChange
  onSize: AxisChange
  /** Put what is selected back at the size it was made, whatever was done to it since. */
  onResetScale: () => void
  /** Make an edit that shares one undo step with the others of the same run. */
  applyInRun: (run: symbol, edit: () => void) => void
  /**
   * Floating over the viewport (the sm+ placement, top-centre) rather than docked in the
   * sidebar: an elevated soft card with a shadow so it reads over the 3D scene, and tighter
   * gaps so it stays compact.
   */
  floating?: boolean
}

export function TransformPanel(props: TransformPanelProps) {
  const { tr } = useTr()
  const { transform, mode, heading, onPosition, onRotation, onScale, onSize, applyInRun, floating = false } = props
  return (
    <Sheet
      variant={floating ? 'soft' : 'outlined'}
      sx={{
        p: floating ? 0.75 : 1,
        borderRadius: 'sm',
        display: 'flex',
        flexDirection: 'column',
        gap: floating ? 0.5 : 1,
        ...(floating ? { boxShadow: 'md' } : {})
      }}
    >
      {heading && <Typography level="body-xs" sx={{ fontWeight: 600 }}>{heading}</Typography>}
      {mode === 'translate' && (
        <AxisGroup label={tr('editor.transform.position')} values={transform.position} onChange={onPosition} applyInRun={applyInRun} />
      )}
      {mode === 'rotate' && (
        <AxisGroup label={tr('editor.transform.rotation')} values={transform.rotationDeg} onChange={onRotation} applyInRun={applyInRun} />
      )}
      {mode === 'scale' && (
        <>
          <AxisGroup
            label={tr('editor.transform.scale')}
            values={transform.scalePct}
            onChange={onScale}
            applyInRun={applyInRun}
            action={<ScaleOptions {...props} />}
          />
          {transform.sizeMm && (
            <AxisGroup
              label={tr('editor.transform.size')}
              values={transform.sizeMm}
              onChange={onSize}
              applyInRun={applyInRun}
              isCompact
            />
          )}
        </>
      )}
    </Sheet>
  )
}

/** Which axes to scale along, whether all three scale together, and the way back to the original size. */
function ScaleOptions({
  scaleCoordinates, onScaleCoordinates, uniformScale, onToggleUniformScale, onResetScale
}: Pick<TransformPanelProps, 'scaleCoordinates' | 'onScaleCoordinates' | 'uniformScale' | 'onToggleUniformScale' | 'onResetScale'>) {
  const { tr } = useTr()
  return (
    <Stack direction="row" spacing={0.5} alignItems="center" sx={{ flexShrink: 0 }}>
      {scaleCoordinates && (
        <ToggleButtonGroup
          size="sm"
          variant="outlined"
          color="neutral"
          value={scaleCoordinates}
          // Joy answers null when the chosen one is pressed again; one is always chosen.
          onChange={(_event, value) => { if (value) onScaleCoordinates(value) }}
          aria-label={tr('editor.transform.scale-along')}
          sx={{
            '& button': { minHeight: AXIS_HEADER_HEIGHT, py: 0, px: 0.75, fontSize: 'xs', fontWeight: 'md' }
          }}
        >
          <Button value="world" title={tr('editor.transform.world-coordinates-hint')}>{tr('editor.transform.world-coordinates')}</Button>
          <Button value="object" title={tr('editor.transform.object-coordinates-hint')}>{tr('editor.transform.object-coordinates')}</Button>
        </ToggleButtonGroup>
      )}
      <Tooltip title={uniformScale ? tr('editor.transform.uniform-scale-locked') : tr('editor.transform.independent-axes')}>
        <IconButton
          size="sm"
          variant={uniformScale ? 'solid' : 'outlined'}
          color={uniformScale ? 'primary' : 'neutral'}
          onClick={() => onToggleUniformScale(!uniformScale)}
          aria-label={tr('editor.transform.toggle-uniform-scale')}
          aria-pressed={uniformScale}
          sx={{ flexShrink: 0, '--IconButton-size': `${AXIS_HEADER_HEIGHT}px` }}
        >
          {uniformScale ? <LockRoundedIcon fontSize="small" /> : <LockOpenRoundedIcon fontSize="small" />}
        </IconButton>
      </Tooltip>
      <Tooltip title={tr('editor.menu.reset-scale')}>
        <IconButton
          size="sm"
          variant="outlined"
          color="neutral"
          onClick={() => onResetScale()}
          aria-label={tr('editor.menu.reset-scale')}
          sx={{ flexShrink: 0, '--IconButton-size': `${AXIS_HEADER_HEIGHT}px` }}
        >
          <RestartAltRoundedIcon fontSize="small" />
        </IconButton>
      </Tooltip>
    </Stack>
  )
}

/**
 * Performance wrapper around {@link TransformPanel} that OWNS the live transform values.
 *
 * The readout updates at drag frequency (~30x/sec). If those values lived in EditorView's state,
 * every tick would re-render the whole editor, including the object/part sidebar, which for a
 * many-part model is hundreds of Joy rows and janks the drag. Instead this component holds the
 * value locally and exposes its setter through `setterRef`, so the render loop pushes live values
 * straight here without touching EditorView. `initial` seeds it (and re-seeds on selection change,
 * which is low-frequency); during a drag `initial` is stable, so the seed effect never fights the
 * live pushes. Returns null until a value exists (mirrors the old `selectedTransform && ...` gate).
 */
export function LiveTransformPanel({
  initial,
  setterRef,
  latestRef,
  ...panelProps
}: {
  initial: SelectedTransform | null
  /** EditorView-owned ref the render loop calls to push live values without a React re-render. */
  setterRef: MutableRefObject<((value: SelectedTransform | null) => void) | null>
  /** The newest value pushed since `seed` was the initial one, also while this panel was not shown. */
  latestRef: MutableRefObject<{ seed: SelectedTransform | null; value: SelectedTransform } | null>
} & Omit<TransformPanelProps, 'transform'>) {
  const [transform, setTransform] = useState<SelectedTransform | null>(initial)
  // Re-seed when the selection changes (new `initial`); stable during a drag so live pushes win.
  // A phone unmounts the panel for the 3D view, where the model is then dragged, so it opens on the
  // newest value rather than on the one it was seeded with.
  useEffect(() => {
    const latest = latestRef.current
    setTransform(latest && latest.seed === initial ? latest.value : initial)
  }, [initial, latestRef])
  // Publish the setter so EditorView's throttled panel sync can drive values imperatively.
  useEffect(() => {
    setterRef.current = setTransform
    return () => { if (setterRef.current === setTransform) setterRef.current = null }
  }, [setterRef])
  if (!transform) return null
  return <TransformPanel transform={transform} {...panelProps} />
}

/** One labelled row of three axis fields, with room for a control beside the label. */
function AxisGroup({ label, action, values, onChange, applyInRun, isCompact = false }: {
  label: string
  /** Optional header control; must fit AXIS_HEADER_HEIGHT. */
  action?: ReactNode
  values: AxisValues
  onChange: AxisChange
  applyInRun: TransformPanelProps['applyInRun']
  /** A second row under another: its label needs no room for a control. */
  isCompact?: boolean
}) {
  return (
    <Stack spacing={isCompact ? 0.25 : 0.5} sx={{ minWidth: 0 }}>
      <Stack
        direction="row"
        justifyContent="space-between"
        alignItems="center"
        spacing={0.5}
        sx={{ minHeight: isCompact ? undefined : AXIS_HEADER_HEIGHT }}
      >
        <Typography level="body-xs" textColor="text.tertiary" noWrap>{label}</Typography>
        {action}
      </Stack>
      <Stack direction="row" spacing={0.5}>
        {(['x', 'y', 'z'] as const).map((axis) => (
          <TransformNumberField
            key={axis}
            axis={axis}
            label={label}
            value={values[axis]}
            step={1}
            onCommit={(value) => onChange(axis, value)}
            applyInRun={applyInRun}
          />
        ))}
      </Stack>
    </Stack>
  )
}
