/**
 * Maps retained source colours onto project filaments before a model enters the editor.
 *
 * The source stays immutable: changing the colour count or an advanced option works the palette out
 * again, in a worker so that a large model does not hold up the page (`useSourceColorPalette`),
 * while Apply returns only the palette assignment. Merging small areas reads a plan the worker
 * made once, so that slider answers at once. The caller owns material creation
 * and paint authoring so cancelling this dialog cannot partially change the project.
 *
 * Everything starts automatic: the colour count is chosen for the model, and each colour takes the
 * material that looks most like it. A colour nothing comes close to is left without a material and
 * has to be settled before applying, by one of the actions offered for all such colours at once or
 * row by row. The matching rules live in `lib/sourceColorImport.ts`.
 */
import { useEffect, useMemo, useState } from 'react'
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Alert,
  Box,
  Button,
  Checkbox,
  FormControl,
  FormLabel,
  Option,
  Select,
  Slider,
  Stack,
  Typography
} from '@mui/joy'
import {
  applyColorRegionMerges,
  countSourceColors,
  MAX_COLOR_REGION_MERGE_PERCENT,
  MAX_SOURCE_COLORS,
  type ImportedMesh,
  type QuantizedSourceColors
} from '@printstream/shared/three-mf'
import { FieldHelperText } from '../../components/HelperText'
import { FormDialog } from '../../components/FormDialog'
import { ProgressSpinner } from '../../components/ProgressSpinner'
import { usePersistentState } from '../../hooks/usePersistentState'
import { filamentColorDisplayName } from '../../lib/filamentColor'
import { useMeasuredMixes } from '../../lib/measuredMixes'
import type { MixedFilamentComponentOption } from '../../lib/mixedFilamentDraft'
import { useTr } from '../../localization/i18n'
import { SourceColorPreview } from './SourceColorPreview'
import {
  APPEND_SOURCE_COLOR,
  UNMATCHED_SOURCE_COLOR,
  closestSourceColorMaterials,
  matchSourceColorsToFilaments,
  resolveUnmatchedSourceColors,
  sanitizeObjImportGammaPreference,
  sourceColorDemand,
  sourceColorHex,
  sourceColorRoom,
  suggestSourceColorMixes,
  type SourceColorImportChoice,
  type SourceColorMapping,
  type SourceColorMaterial,
  type SourceColorMix,
  type UnmatchedResolution
} from './lib/sourceColorImport'
import { objImportGammaCorrectionKey } from './storageKeys'
import { useSourceColorPalette } from './useSourceColorPalette'

/** Colour counts offered as one tap, when the model has more colours than that. */
const COUNT_PRESETS = [4, 8, 16]

/** What is shown before the first palette arrives. */
const NO_PALETTE: QuantizedSourceColors = { clusters: [], labels: [] }

/** What a row's select holds for the choices that are not a material's id. */
const MIX_OPTION = 'mix'

type Translate = ReturnType<typeof useTr>['tr']

interface SourceColorImportDialogProps {
  name: string
  sourceColors: Float32Array
  mesh: Pick<ImportedMesh, 'positions' | 'indices'>
  sourceColorMode: 'vertex' | 'material' | 'texture'
  gammaCorrectable: boolean
  filaments: SourceColorMaterial[]
  canAppend: boolean
  /** Physical materials a mix can be made of. Fewer than two means mixes are not offered. */
  mixComponents?: readonly MixedFilamentComponentOption[]
  /** Where Bambu's measured mixes come from; without a slicer the colours are predicted. */
  slicerTargetId?: string | null
  measuredMixesPath?: string
  onCancel: () => void
  onSkip: () => void
  onApply: (choice: SourceColorImportChoice) => void
}

export function SourceColorImportDialog({
  name,
  sourceColors,
  mesh,
  sourceColorMode,
  gammaCorrectable,
  filaments,
  canAppend,
  mixComponents = [],
  slicerTargetId = null,
  measuredMixesPath,
  onCancel,
  onSkip,
  onApply
}: SourceColorImportDialogProps) {
  const { tr } = useTr()
  const canMix = mixComponents.length >= 2
  const measured = useMeasuredMixes(slicerTargetId, canMix, measuredMixesPath)
  const maxCount = useMemo(() => Math.max(1, countSourceColors(sourceColors, MAX_SOURCE_COLORS)), [sourceColors])

  // The count the slider commits; 'auto' until the user picks one.
  const [count, setCount] = useState<number | 'auto'>('auto')
  const [draftCount, setDraftCount] = useState<number | null>(null)
  const [smoothLevel, setSmoothLevel] = useState(5)
  const [mergePercent, setMergePercent] = useState(0)
  const [gammaCorrect, setGammaCorrect] = usePersistentState(
    objImportGammaCorrectionKey,
    false,
    sanitizeObjImportGammaPreference
  )

  // Flat copies of the model for the worker, made once: the palette is asked for again on every setting.
  const model = useMemo(() => ({
    positions: Float32Array.from(mesh.positions),
    indices: Uint32Array.from(mesh.indices),
    sourceColors,
    isTexture: sourceColorMode === 'texture'
  }), [mesh, sourceColorMode, sourceColors])
  const { palette, isWorking, hasFailed } = useSourceColorPalette(model, {
    count,
    gammaCorrect: gammaCorrectable && gammaCorrect,
    smoothLevel
  })
  // Fragments can only be told apart where every face has one colour, which is when there is a plan.
  const hasFaceColors = palette?.mergePlan != null
  const quantized = useMemo(
    () => palette ? applyColorRegionMerges(palette.mergePlan, palette.quantized, mergePercent) : NO_PALETTE,
    [mergePercent, palette]
  )
  const automaticCount = palette?.automaticCount ?? 0

  const matched = useMemo(() => matchSourceColorsToFilaments(quantized, filaments), [quantized, filaments])
  const closest = useMemo(() => closestSourceColorMaterials(quantized, filaments), [quantized, filaments])
  const mixes = useMemo(
    () => canMix ? suggestSourceColorMixes(quantized, filaments, mixComponents, measured) : quantized.clusters.map(() => null),
    [canMix, filaments, measured, mixComponents, quantized]
  )
  const [mappings, setMappings] = useState<SourceColorMapping[]>(matched)
  useEffect(() => { setMappings(matched) }, [matched])

  const room = useMemo(() => sourceColorRoom(filaments), [filaments])
  const demand = sourceColorDemand(mappings, filaments)
  const unmatchedCount = mappings.filter((mapping) => mapping === UNMATCHED_SOURCE_COLOR).length
  // While a chosen count is being worked out the slider stays where it was put, not where it came from.
  const shownCount = draftCount ?? (isWorking && count !== 'auto' ? count : quantized.clusters.length)

  const resolveUnmatched = (resolution: UnmatchedResolution) => {
    setMappings((current) => resolveUnmatchedSourceColors({ resolution, mappings: current, closest, mixes, materials: filaments }))
  }
  const setMapping = (index: number, value: SourceColorMapping) => {
    setMappings((current) => current.map((entry, at) => at === index ? value : entry))
  }

  /** The colour each palette entry will print in, for the preview; null while it has no material. */
  const materialColors = useMemo(() => mappings.map((mapping, index) => {
    if (mapping === UNMATCHED_SOURCE_COLOR) return null
    if (mapping === APPEND_SOURCE_COLOR) return quantized.clusters[index]?.color ?? null
    const hex = typeof mapping === 'number' ? filaments.find((filament) => filament.id === mapping)?.color : mapping.color
    return previewColor(hex)
  }), [filaments, mappings, quantized])

  return (
    <FormDialog
      title={tr('editor.dialogs.source-colors.title', { name })}
      description={tr('editor.dialogs.source-colors.description')}
      submitLabel={tr('editor.dialogs.source-colors.apply')}
      submitDisabled={filaments.length === 0 || quantized.clusters.length === 0 || isWorking
        || mappings.length !== quantized.clusters.length || unmatchedCount > 0}
      onClose={onCancel}
      onSubmit={() => onApply({ quantized, mappings })}
      secondaryActions={<Button variant="plain" color="neutral" onClick={onSkip}>{tr('editor.dialogs.source-colors.skip')}</Button>}
      width="min(900px, 100%)"
    >
      {palette && (
        <SourceColorPreview mesh={mesh} sourceColors={sourceColors} quantized={quantized} materialColors={materialColors} />
      )}
      {hasFailed && <Alert color="danger" variant="soft">{tr('editor.dialogs.source-colors.failed')}</Alert>}
      {isWorking && (
        <Stack direction="row" spacing={1} alignItems="center" role="status">
          <ProgressSpinner value={null} size="sm" />
          <Typography level="body-sm">{tr('editor.dialogs.source-colors.working')}</Typography>
        </Stack>
      )}

      {palette && <FormControl>
        <FormLabel>{tr('editor.dialogs.source-colors.count', { count: shownCount, recommended: automaticCount })}</FormLabel>
        <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap" sx={{ mb: 1 }}>
          <CountButton label={tr('editor.dialogs.source-colors.recommended')} isActive={count === 'auto'} onClick={() => setCount('auto')} />
          {COUNT_PRESETS.filter((preset) => preset < maxCount).map((preset) => (
            <CountButton key={preset} label={String(preset)} isActive={count === preset} onClick={() => setCount(preset)} />
          ))}
        </Stack>
        {maxCount > 1 && (
          <Slider
            min={1}
            max={maxCount}
            step={1}
            value={shownCount}
            valueLabelDisplay="auto"
            aria-label={tr('editor.dialogs.source-colors.count', { count: shownCount, recommended: automaticCount })}
            onChange={(_event, value) => setDraftCount(value as number)}
            onChangeCommitted={(_event, value) => {
              setDraftCount(null)
              setCount(value as number)
            }}
          />
        )}
      </FormControl>}

      {(sourceColorMode === 'texture' || hasFaceColors || gammaCorrectable) && (
        <Accordion>
          <AccordionSummary>{tr('editor.dialogs.source-colors.advanced')}</AccordionSummary>
          <AccordionDetails>
            <Stack spacing={2} sx={{ pt: 1 }}>
              {sourceColorMode === 'texture' && (
                <CommittedSlider
                  label={(level) => tr('editor.dialogs.source-colors.smooth-level', { level })}
                  help={tr('editor.dialogs.source-colors.smooth-level-description')}
                  max={10}
                  step={1}
                  value={smoothLevel}
                  onCommit={setSmoothLevel}
                />
              )}
              {hasFaceColors && (
                <CommittedSlider
                  label={(percent) => tr('editor.dialogs.source-colors.merge-small', { percent })}
                  help={tr('editor.dialogs.source-colors.merge-small-description')}
                  max={MAX_COLOR_REGION_MERGE_PERCENT}
                  step={0.25}
                  value={mergePercent}
                  onCommit={setMergePercent}
                />
              )}
              {gammaCorrectable && (
                <Checkbox
                  label={tr('editor.dialogs.source-colors.gamma-correct')}
                  checked={gammaCorrect}
                  onChange={(event) => setGammaCorrect(event.target.checked)}
                />
              )}
            </Stack>
          </AccordionDetails>
        </Accordion>
      )}

      {unmatchedCount > 0 && (
        <Alert color="warning" variant="soft" sx={{ alignItems: 'flex-start' }}>
          <Stack spacing={1}>
            <Typography level="body-sm">{tr('editor.dialogs.source-colors.unmatched', { count: unmatchedCount })}</Typography>
            <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap">
              {canAppend && room.physical > demand.physical && (
                <Button size="sm" variant="soft" color="neutral" onClick={() => resolveUnmatched('append')}>
                  {tr('editor.dialogs.source-colors.append-all')}
                </Button>
              )}
              {room.mixes > demand.mixes && mappings.some((mapping, index) => mapping === UNMATCHED_SOURCE_COLOR && mixes[index]) && (
                <Button size="sm" variant="soft" color="neutral" onClick={() => resolveUnmatched('mix')}>
                  {tr('editor.dialogs.source-colors.mix-all')}
                </Button>
              )}
              <Button size="sm" variant="soft" color="neutral" onClick={() => resolveUnmatched('closest')}>
                {tr('editor.dialogs.source-colors.color-match')}
              </Button>
            </Stack>
          </Stack>
        </Alert>
      )}

      <Stack spacing={1}>
        {quantized.clusters.map((cluster, index) => (
          <SourceColorRow
            key={`${index}-${cluster.color.join(',')}`}
            number={index + 1}
            color={sourceColorHex(cluster.color)}
            share={Math.round(cluster.count / Math.max(1, sourceColors.length / 4) * 100)}
            mapping={mappings[index] ?? UNMATCHED_SOURCE_COLOR}
            mix={mixes[index] ?? null}
            filaments={filaments}
            mixComponents={mixComponents}
            // A choice the row already holds stays selectable when the project has no more room.
            canAppend={canAppend && (room.physical > demand.physical || mappings[index] === APPEND_SOURCE_COLOR)}
            canMix={room.mixes > demand.mixes || typeof mappings[index] === 'object'}
            onChange={(value) => setMapping(index, value)}
          />
        ))}
      </Stack>
    </FormDialog>
  )
}

/** `#rrggbb` as the 0 to 1 channels the preview draws, or null when it is not a colour. */
function previewColor(hex: string | null | undefined): [number, number, number] | null {
  const match = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(hex ?? '')
  if (!match) return null
  return [Number.parseInt(match[1]!, 16) / 255, Number.parseInt(match[2]!, 16) / 255, Number.parseInt(match[3]!, 16) / 255]
}

function CountButton({ label, isActive, onClick }: { label: string; isActive: boolean; onClick: () => void }) {
  return (
    <Button
      size="sm"
      variant={isActive ? 'soft' : 'outlined'}
      color={isActive ? 'primary' : 'neutral'}
      aria-pressed={isActive}
      onClick={onClick}
    >
      {label}
    </Button>
  )
}

interface CommittedSliderProps {
  label: (value: number) => string
  help: string
  max: number
  step: number
  value: number
  onCommit: (value: number) => void
}

/** A slider that shows its value while dragged and recomputes the colours only on release. */
function CommittedSlider({ label, help, max, step, value, onCommit }: CommittedSliderProps) {
  const [draft, setDraft] = useState(value)
  return (
    <FormControl>
      <FormLabel>{label(draft)}</FormLabel>
      <Slider
        min={0}
        max={max}
        step={step}
        value={draft}
        valueLabelDisplay="auto"
        aria-label={label(draft)}
        onChange={(_event, next) => setDraft(next as number)}
        onChangeCommitted={(_event, next) => onCommit(next as number)}
      />
      <FieldHelperText>{help}</FieldHelperText>
    </FormControl>
  )
}

/** Name a mix by what goes into it: "Mix of 1 (60%) + 3 (40%)". */
function describeMix(tr: Translate, mix: SourceColorMix, components: readonly MixedFilamentComponentOption[]): string {
  const parts = mix.componentIds.map((id, index) => {
    const number = components.find((component) => component.id === id)?.number ?? id
    return `${number} (${mix.shares[index]}%)`
  })
  return tr('editor.dialogs.source-colors.mix-one', { recipe: parts.join(' + ') })
}

function Swatch({ color, size }: { color: string; size: number }) {
  return (
    <Box
      component="span"
      sx={{ display: 'inline-block', flex: '0 0 auto', width: size, height: size, borderRadius: '50%', bgcolor: color, border: '1px solid', borderColor: 'divider' }}
    />
  )
}

interface SourceColorRowProps {
  number: number
  color: string
  /** How much of the model this colour covers, in percent. */
  share: number
  mapping: SourceColorMapping
  /** The mix worth offering for this colour, if any. */
  mix: SourceColorMix | null
  filaments: readonly SourceColorMaterial[]
  mixComponents: readonly MixedFilamentComponentOption[]
  canAppend: boolean
  canMix: boolean
  onChange: (mapping: SourceColorMapping) => void
}

/** One colour of the model and what it will be printed with. */
function SourceColorRow(props: SourceColorRowProps) {
  const { number, color, share, mapping, filaments, mixComponents, canAppend, canMix, onChange } = props
  const { tr } = useTr()
  // A mix the row already holds stays listed even if a later change stops suggesting it.
  const mix = typeof mapping === 'object' ? mapping : props.mix
  const isUnmatched = mapping === UNMATCHED_SOURCE_COLOR
  const value = isUnmatched ? null : typeof mapping === 'object' ? MIX_OPTION : mapping

  return (
    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} alignItems={{ xs: 'stretch', sm: 'center' }}>
      <Stack direction="row" spacing={1} alignItems="center" sx={{ minWidth: 180 }}>
        <Box
          aria-hidden
          sx={{ width: 24, height: 24, flex: '0 0 auto', borderRadius: 'sm', border: '1px solid', borderColor: 'divider', bgcolor: color }}
        />
        <Typography level="body-sm">{tr('editor.dialogs.source-colors.source-color', { number })}</Typography>
        <Typography level="body-xs" textColor="text.tertiary">{share}%</Typography>
      </Stack>
      <Select<number | typeof APPEND_SOURCE_COLOR | typeof MIX_OPTION>
        size="sm"
        value={value}
        color={isUnmatched ? 'warning' : 'neutral'}
        placeholder={tr('editor.dialogs.source-colors.no-close-match')}
        onChange={(_event, next) => {
          if (next === null) return
          onChange(next === MIX_OPTION ? mix ?? UNMATCHED_SOURCE_COLOR : next)
        }}
        sx={{ flex: 1, minWidth: 0 }}
      >
        {filaments.map((filament) => (
          <Option key={filament.id} value={filament.id}>
            <Swatch color={filament.color ?? '#808080'} size={16} />
            {filament.number}. {filament.label}{filament.colorName ? `, ${filamentColorDisplayName(filament.colorName)}` : ''}
          </Option>
        ))}
        {canAppend && (
          <Option value={APPEND_SOURCE_COLOR}>
            <Swatch color={color} size={16} />
            {tr('editor.dialogs.source-colors.append-one')}
          </Option>
        )}
        {mix && canMix && (
          <Option value={MIX_OPTION}>
            <Swatch color={mix.color} size={16} />
            {describeMix(tr, mix, mixComponents)}
          </Option>
        )}
      </Select>
    </Stack>
  )
}
