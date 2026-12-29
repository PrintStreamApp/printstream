/**
 * Floating control panel for the editor's cut tool: the cut mode (a plain plane, or BambuStudio's
 * interlocking dovetail), axis (X/Y/Z), plane position (numeric + slider, clamped to the object's
 * range), which halves to keep, what each kept half's orientation becomes, and Cut/Cancel.
 *
 * Pure presentational surface: the cut state, the live cut-plane preview mesh, and the actual
 * mesh-cut execution all live in EditorView; this only renders the controls and calls back.
 *
 * Angles are DEGREES on this surface and radians in `GrooveCut`, matching Studio, whose sliders do
 * the same conversion; the boundary is here so nothing downstream has to ask which unit it holds.
 */
import { Alert, Box, Button, ButtonGroup, Checkbox, Input, Slider, Stack, Typography } from '@mui/joy'
import ContentCutRoundedIcon from '@mui/icons-material/ContentCutRounded'
import WarningRoundedIcon from '@mui/icons-material/WarningRounded'
import { HelperText } from '../../components/HelperText'
import { EditorToolPanelFrame } from './EditorToolPanelFrame'
import { ClampedNumberField } from '../../components/ClampedNumberField'
import { ToolRunProgress } from './ToolRunProgress'
import { GROOVE_CUT_LIMITS, isGrooveShapeValid } from './lib/meshCut'
import type { CutAxis, CutHalfOrientation, CutMode, GrooveCut } from './lib/meshCut'
import type { MeshBooleanProgress } from './lib/meshBooleanCore'
import type {
  ConnectorSettings,
  CutConnectorShape,
  CutConnectorStyle,
  CutConnectorType
} from './lib/cutConnectors'
import { tr, useTr } from '../../localization/i18n'

/** Studio's own order and labels (`GLGizmoAdvancedCut.cpp:3002`), less the unfinished Thread. */
function connectorTypeChoices(): ReadonlyArray<{ value: CutConnectorType; label: string; hint: string }> {
  return [
    { value: 'plug', label: tr('editor.cut.connector-plug'), hint: tr('editor.cut.connector-plug-hint') },
    { value: 'dowel', label: tr('editor.cut.connector-dowel'), hint: tr('editor.cut.connector-dowel-hint') },
    { value: 'snap', label: tr('editor.cut.connector-snap'), hint: tr('editor.cut.connector-snap-hint') }
  ]
}

function connectorStyleChoices(): ReadonlyArray<{ value: CutConnectorStyle; label: string; hint: string }> {
  return [
    { value: 'prism', label: tr('editor.cut.style-straight'), hint: tr('editor.cut.style-straight-hint') },
    { value: 'frustum', label: tr('editor.cut.style-tapered'), hint: tr('editor.cut.style-tapered-hint') }
  ]
}

function connectorShapeChoices(): ReadonlyArray<{ value: CutConnectorShape; label: string }> {
  return [
    { value: 'circle', label: tr('editor.cut.shape-circle') },
    { value: 'hexagon', label: tr('editor.cut.shape-hex') },
    { value: 'square', label: tr('editor.cut.shape-square') },
    { value: 'triangle', label: tr('editor.cut.shape-triangle') }
  ]
}

/** Studio's connector tolerance bounds, in millimetres (`render_slider_double_input`, 0 to 2). */
const CONNECTOR_TOLERANCE_LIMITS = { min: 0, max: 2 }

const DEGREES_PER_RADIAN = 180 / Math.PI

/**
 * A segmented single-choice row: every option a peer button, the chosen one solid.
 *
 * File-local because this panel is its only caller, but extracted because it is the panel's THIRD
 * such row (cut mode, axis, and each kept half's orientation) and the three had already begun to
 * drift apart on `aria-pressed` and button padding.
 */
function SegmentedChoice<T extends string>({ label, value, options, onChange, fullWidth = false }: {
  label: string
  value: T
  options: ReadonlyArray<{ value: T; label: string; hint?: string; ariaLabel?: string }>
  onChange: (value: T) => void
  /** Fill the row. Off for a group sharing its row with another control, which sizes to content. */
  fullWidth?: boolean
}) {
  return (
    <ButtonGroup size="sm" variant="soft" aria-label={label} sx={fullWidth ? { width: '100%' } : undefined}>
      {options.map((option) => (
        <Button
          key={option.value}
          title={option.hint}
          aria-label={option.ariaLabel}
          aria-pressed={value === option.value}
          variant={value === option.value ? 'solid' : 'soft'}
          color={value === option.value ? 'primary' : 'neutral'}
          onClick={() => onChange(option.value)}
          sx={fullWidth ? { flex: 1, minWidth: 0, px: 0.5 } : undefined}
        >
          {option.label}
        </Button>
      ))}
    </ButtonGroup>
  )
}

/** BambuStudio's per-half after-cut choices, in its own order. */
function orientationChoices(): ReadonlyArray<{ value: CutHalfOrientation; label: string; hint: string }> {
  return [
    { value: 'keep', label: tr('editor.cut.orient-keep'), hint: tr('editor.cut.orient-keep-hint') },
    { value: 'placeOnCut', label: tr('editor.cut.orient-on-cut'), hint: tr('editor.cut.orient-on-cut-hint') },
    { value: 'flip', label: tr('editor.cut.orient-flip'), hint: tr('editor.cut.orient-flip-hint') }
  ]
}

/** The two shapes the tool can cut. Studio's `CutMode` also has `cutByLine`, which we do not offer. */
function cutModeChoices(): ReadonlyArray<{ value: CutMode; label: string; hint: string }> {
  return [
    { value: 'plane', label: tr('editor.cut.mode-plane'), hint: tr('editor.cut.mode-plane-hint') },
    { value: 'dovetail', label: tr('editor.cut.mode-dovetail'), hint: tr('editor.cut.mode-dovetail-hint') }
  ]
}

/** What the panel says about one half: its name and the sentences that name it. */
interface CutSideText {
  name: () => string
  show: () => string
  showHint: () => string
  keep: () => string
  orientationGroup: () => string
}

/**
 * The panel's wording for each half, per axis, one sentence per side. `CUT_AXIS_SIDES` keeps the
 * English side names because they become part of the new objects' names.
 */
const CUT_SIDE_TEXT: Record<CutAxis, { lower: CutSideText; upper: CutSideText }> = {
  x: {
    lower: {
      name: () => tr('editor.cut.side-left'),
      show: () => tr('editor.cut.show-left'),
      showHint: () => tr('editor.cut.show-left-hint'),
      keep: () => tr('editor.cut.keep-left'),
      orientationGroup: () => tr('editor.cut.orientation-left')
    },
    upper: {
      name: () => tr('editor.cut.side-right'),
      show: () => tr('editor.cut.show-right'),
      showHint: () => tr('editor.cut.show-right-hint'),
      keep: () => tr('editor.cut.keep-right'),
      orientationGroup: () => tr('editor.cut.orientation-right')
    }
  },
  y: {
    lower: {
      name: () => tr('editor.cut.side-front'),
      show: () => tr('editor.cut.show-front'),
      showHint: () => tr('editor.cut.show-front-hint'),
      keep: () => tr('editor.cut.keep-front'),
      orientationGroup: () => tr('editor.cut.orientation-front')
    },
    upper: {
      name: () => tr('editor.cut.side-rear'),
      show: () => tr('editor.cut.show-rear'),
      showHint: () => tr('editor.cut.show-rear-hint'),
      keep: () => tr('editor.cut.keep-rear'),
      orientationGroup: () => tr('editor.cut.orientation-rear')
    }
  },
  z: {
    lower: {
      name: () => tr('editor.cut.side-lower'),
      show: () => tr('editor.cut.show-lower'),
      showHint: () => tr('editor.cut.show-lower-hint'),
      keep: () => tr('editor.cut.keep-lower'),
      orientationGroup: () => tr('editor.cut.orientation-lower')
    },
    upper: {
      name: () => tr('editor.cut.side-upper'),
      show: () => tr('editor.cut.show-upper'),
      showHint: () => tr('editor.cut.show-upper-hint'),
      keep: () => tr('editor.cut.keep-upper'),
      orientationGroup: () => tr('editor.cut.orientation-upper')
    }
  }
}

const CUT_AXIS_CHOICES: ReadonlyArray<{ value: CutAxis; label: string }> = [
  { value: 'x', label: 'X' },
  { value: 'y', label: 'Y' },
  { value: 'z', label: 'Z' }
]

export interface CutToolPanelProps {
  cutMode: CutMode
  setCutMode: (mode: CutMode) => void
  /** Dovetail geometry, in the units {@link GrooveCut} documents (radians for the angles). */
  groove: GrooveCut
  /** Takes a function of the newest groove: two fields can change before the next render. */
  setGroove: (update: (current: GrooveCut) => GrooveCut) => void
  /** What depth and width may be, derived from the model by `grooveSizeLimitsForSize`. */
  grooveSizeLimits: { min: number; max: number }
  /**
   * Connector settings, shared by every connector on this cut rather than held per connector.
   * Studio edits its SELECTION instead and blanks fields where the selection disagrees; uniform
   * settings need no selection model and match what a joint wants, which is matching pegs.
   */
  connectorSettings: ConnectorSettings
  /** Takes a function of the newest settings, like `setGroove`. */
  setConnectorSettings: (update: (current: ConnectorSettings) => ConnectorSettings) => void
  /** How many connectors are placed, and whether clicking the cut plane places more. */
  connectorCount: number
  connectorMode: boolean
  setConnectorMode: (on: boolean) => void
  /**
   * Which half stays visible while placing, so a face that is awkward from one side can be reached
   * from the other. Studio flips its own clipped side as the camera moves; this is the explicit
   * version of the same choice.
   */
  connectorFace: 'lower' | 'upper'
  setConnectorFace: (face: 'lower' | 'upper') => void
  clearConnectors: () => void
  /** Studio's warning text when any connector cannot be cut; null when all are fine. */
  connectorWarning: string | null
  /**
   * Bounds for the Size (a DIAMETER) and Depth fields, derived from the model exactly as the
   * groove's are: 1mm up to the bounding box's summed dimensions halved.
   */
  connectorSizeLimits: { min: number; max: number }
  cutAxis: CutAxis
  setCutAxis: (axis: CutAxis) => void
  cutOffset: number
  setCutOffset: (value: number) => void
  /** The selected object's extent along the cut axis (panel only renders when this is known). */
  cutRange: { min: number; max: number }
  /** `cutOffset` clamped into `cutRange`: what the slider/preview actually use. */
  clampedCutOffset: number
  cutKeepLower: boolean
  setCutKeepLower: (value: boolean) => void
  cutKeepUpper: boolean
  setCutKeepUpper: (value: boolean) => void
  /** What each kept half's orientation becomes after the cut. */
  cutOrientLower: CutHalfOrientation
  setCutOrientLower: (value: CutHalfOrientation) => void
  cutOrientUpper: CutHalfOrientation
  setCutOrientUpper: (value: CutHalfOrientation) => void
  /** A cut is running (disables inputs, shows the spinner). */
  cutting: boolean
  /** Where a running cut has got to, or null when its extent is not known. */
  cutProgress: MeshBooleanProgress | null
  /** Stop the running cut. While one runs, Cancel does this instead of closing the tool. */
  onCancelRun: () => void
  onCut: () => void
  onCancel: () => void
}

export function CutToolPanel({
  cutMode, setCutMode, groove, setGroove, grooveSizeLimits,
  connectorSettings, setConnectorSettings, connectorCount, connectorMode, setConnectorMode,
  connectorFace, setConnectorFace,
  clearConnectors, connectorWarning, connectorSizeLimits,
  cutAxis, setCutAxis, cutOffset, setCutOffset, cutRange, clampedCutOffset,
  cutKeepLower, setCutKeepLower, cutKeepUpper, setCutKeepUpper,
  cutOrientLower, setCutOrientLower, cutOrientUpper, setCutOrientUpper,
  cutting, cutProgress, onCancelRun, onCut, onCancel
}: CutToolPanelProps) {
  const { tr } = useTr()
  const sides = CUT_SIDE_TEXT[cutAxis]
  const dovetail = cutMode === 'dovetail'
  // Studio's own gate (`has_valid_groove`): past a right angle the flanks can close on each other
  // before reaching the mouth, leaving no groove to cut.
  const grooveValid = !dovetail || isGrooveShapeValid(groove)
  const grooveField = (
    label: string,
    value: number,
    limits: { min: number; max: number },
    apply: (next: number) => Partial<GrooveCut>
  ) => (
    <ClampedNumberField label={label} value={value} limits={limits} onChange={(next) => setGroove((current) => ({ ...current, ...apply(next) }))} />
  )
  /** One kept half's orientation row; hidden entirely when that half is being discarded. */
  const orientationRow = (
    kept: boolean,
    side: CutSideText,
    value: CutHalfOrientation,
    onChange: (next: CutHalfOrientation) => void
  ) => kept && (
    <Stack key={side.name()} direction="row" spacing={0.75} alignItems="center">
      <Typography level="body-xs" textColor="text.tertiary" sx={{ width: 40, flexShrink: 0, textTransform: 'capitalize' }}>
        {side.name()}
      </Typography>
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <SegmentedChoice
          fullWidth
          label={side.orientationGroup()}
          value={value}
          onChange={onChange}
          options={orientationChoices().map((choice) => ({
            value: choice.value,
            label: choice.label,
            hint: choice.hint,
            ariaLabel: tr('editor.cut.side-choice-aria', { side: side.name(), hint: choice.hint })
          }))}
        />
      </Box>
    </Stack>
  )

  return (
    <EditorToolPanelFrame
      title={tr('editor.tools.cut')}
      width={260}
      gap={0.75}
    >
      <SegmentedChoice
        fullWidth
        label={tr('editor.cut.mode')}
        value={cutMode}
        onChange={setCutMode}
        options={cutModeChoices()}
      />
      <Stack direction="row" spacing={0.75} alignItems="center">
        <SegmentedChoice label={tr('editor.cut.plane-axis')} value={cutAxis} onChange={setCutAxis} options={CUT_AXIS_CHOICES} />
        <Input
          size="sm"
          type="number"
          value={Math.round(cutOffset * 100) / 100}
          onChange={(event) => {
            const next = Number.parseFloat(event.target.value)
            if (Number.isFinite(next)) setCutOffset(next)
          }}
          endDecorator="mm"
          slotProps={{ input: { step: 0.1, min: Math.round(cutRange.min * 10) / 10, max: Math.round(cutRange.max * 10) / 10, 'aria-label': tr('editor.cut.plane-position') } }}
          sx={{ flex: 1, minWidth: 0 }}
        />
      </Stack>
      <Slider
        size="sm"
        min={Math.round(cutRange.min * 10) / 10}
        max={Math.round(cutRange.max * 10) / 10}
        step={0.1}
        value={clampedCutOffset}
        onChange={(_event, value) => setCutOffset(value as number)}
        aria-label={tr('editor.cut.plane-position')}
      />
      {dovetail && (
        <>
          <Typography level="body-xs" textColor="text.tertiary">{tr('editor.cut.joint')}</Typography>
          <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 0.75 }}>
            {grooveField(tr('editor.cut.depth'), groove.depth, grooveSizeLimits, (depth) => ({ depth }))}
            {grooveField(tr('editor.cut.width'), groove.width, grooveSizeLimits, (width) => ({ width }))}
            {grooveField(tr('editor.cut.depth-play'), groove.depthTolerance, GROOVE_CUT_LIMITS.tolerance,
              (depthTolerance) => ({ depthTolerance }))}
            {grooveField(tr('editor.cut.width-play'), groove.widthTolerance, GROOVE_CUT_LIMITS.tolerance,
              (widthTolerance) => ({ widthTolerance }))}
            {grooveField(tr('editor.cut.flank-angle'), Math.round(groove.flapsAngle * DEGREES_PER_RADIAN),
              GROOVE_CUT_LIMITS.flapsAngleDegrees,
              (degrees) => ({ flapsAngle: degrees / DEGREES_PER_RADIAN }))}
            {grooveField(tr('editor.cut.taper'), Math.round(groove.grooveAngle * DEGREES_PER_RADIAN),
              GROOVE_CUT_LIMITS.grooveAngleDegrees,
              (degrees) => ({ grooveAngle: degrees / DEGREES_PER_RADIAN }))}
          </Box>
          {!grooveValid && (
            <Alert size="sm" color="warning" variant="soft" startDecorator={<WarningRoundedIcon />}>
              <Typography level="body-xs">
                {tr('editor.cut.flanks-close')}
              </Typography>
            </Alert>
          )}
        </>
      )}
      {!dovetail && (
        <>
          <Stack direction="row" spacing={0.75} alignItems="center" justifyContent="space-between">
            <Typography level="body-xs" textColor="text.tertiary">
              {connectorCount === 0 ? tr('editor.cut.connectors') : tr('editor.cut.connectors-count', { count: connectorCount })}
            </Typography>
            {connectorCount > 0 && (
              <Button size="sm" variant="plain" color="neutral" onClick={clearConnectors} sx={{ minHeight: 0, py: 0.25 }}>
                {tr('editor.cut.remove-all')}
              </Button>
            )}
          </Stack>
          <Button
            size="sm"
            variant={connectorMode ? 'solid' : 'soft'}
            color={connectorMode ? 'primary' : 'neutral'}
            onClick={() => setConnectorMode(!connectorMode)}
          >
            {connectorMode ? tr('editor.cut.done-placing') : tr('editor.cut.place-connectors')}
          </Button>
          {connectorMode && (
            <>
              <SegmentedChoice
                fullWidth
                label={tr('editor.cut.show-half')}
                value={connectorFace}
                onChange={setConnectorFace}
                options={[
                  { value: 'lower', label: sides.lower.show(), hint: sides.lower.showHint() },
                  { value: 'upper', label: sides.upper.show(), hint: sides.upper.showHint() }
                ]}
              />
              <HelperText>
                {tr('editor.cut.place-hint')}
              </HelperText>
            </>
          )}
          {(connectorMode || connectorCount > 0) && (
            <>
              <SegmentedChoice
                fullWidth
                label={tr('editor.cut.connector-type')}
                value={connectorSettings.type}
                onChange={(type) => setConnectorSettings((current) => ({
                  ...current,
                  type,
                  // Studio forces a dowel to the straight style and disables the control
                  // (`GLGizmoAdvancedCut.cpp:2861`), because its tapered form is a different solid.
                  style: type === 'dowel' ? 'prism' : current.style
                }))}
                options={connectorTypeChoices()}
              />
              {connectorSettings.type !== 'snap' && connectorSettings.type !== 'dowel' && (
                <SegmentedChoice
                  fullWidth
                  label={tr('editor.cut.connector-style')}
                  value={connectorSettings.style}
                  onChange={(style) => setConnectorSettings((current) => ({ ...current, style }))}
                  options={connectorStyleChoices()}
                />
              )}
              {connectorSettings.type !== 'snap' && (
                <SegmentedChoice
                  fullWidth
                  label={tr('editor.cut.connector-shape')}
                  value={connectorSettings.shape}
                  onChange={(shape) => setConnectorSettings((current) => ({ ...current, shape }))}
                  options={connectorShapeChoices()}
                />
              )}
              <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 0.75 }}>
                <ClampedNumberField
                  label={tr('editor.cut.size')}
                  value={Math.round(connectorSettings.radius * 200) / 100}
                  limits={connectorSizeLimits}
                  onChange={(size) => setConnectorSettings((current) => ({ ...current, radius: size / 2 }))}
                />
                <ClampedNumberField
                  label={tr('editor.cut.depth')}
                  value={connectorSettings.height}
                  limits={connectorSizeLimits}
                  onChange={(height) => setConnectorSettings((current) => ({ ...current, height }))}
                />
                <ClampedNumberField
                  label={tr('editor.cut.size-play')}
                  value={connectorSettings.radiusTolerance}
                  limits={CONNECTOR_TOLERANCE_LIMITS}
                  onChange={(radiusTolerance) => setConnectorSettings((current) => ({ ...current, radiusTolerance }))}
                />
                <ClampedNumberField
                  label={tr('editor.cut.depth-play')}
                  value={connectorSettings.heightTolerance}
                  limits={CONNECTOR_TOLERANCE_LIMITS}
                  onChange={(heightTolerance) => setConnectorSettings((current) => ({ ...current, heightTolerance }))}
                />
              </Box>
            </>
          )}
          {connectorWarning && (
            <Alert size="sm" color="warning" variant="soft" startDecorator={<WarningRoundedIcon />}>
              <Typography level="body-xs">{tr('editor.cut.invalid-connectors', { problems: connectorWarning })}</Typography>
            </Alert>
          )}
        </>
      )}
      <Stack direction="row" spacing={1.5}>
        <Checkbox
          size="sm"
          label={sides.lower.keep()}
          checked={cutKeepLower}
          onChange={(event) => setCutKeepLower(event.target.checked)}
        />
        <Checkbox
          size="sm"
          label={sides.upper.keep()}
          checked={cutKeepUpper}
          onChange={(event) => setCutKeepUpper(event.target.checked)}
        />
      </Stack>
      {(cutKeepLower || cutKeepUpper) && (
        <>
          <Typography level="body-xs" textColor="text.tertiary">{tr('editor.cut.after-cut')}</Typography>
          {orientationRow(cutKeepLower, sides.lower, cutOrientLower, setCutOrientLower)}
          {orientationRow(cutKeepUpper, sides.upper, cutOrientUpper, setCutOrientUpper)}
        </>
      )}
      {cutting && cutProgress && <ToolRunProgress progress={cutProgress} />}
      <Stack direction="row" spacing={0.75} justifyContent="flex-end">
        <Button size="sm" variant="plain" color="neutral" onClick={cutting ? onCancelRun : onCancel}>
          {tr('common.cancel')}
        </Button>
        <Button
          size="sm"
          startDecorator={<ContentCutRoundedIcon />}
          loading={cutting}
          disabled={(!cutKeepLower && !cutKeepUpper) || !grooveValid || connectorWarning !== null}
          onClick={onCut}
        >
          {tr('editor.tools.cut')}
        </Button>
      </Stack>
    </EditorToolPanelFrame>
  )
}
