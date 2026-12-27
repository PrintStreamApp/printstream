/**
 * Add or edit a mixed material: a virtual slot printed as alternating layers of two or three
 * physical ones.
 *
 * A new mix is made by hand, or matched: the user names the material whose colour they want, and
 * the closest mix of the others is found. A matched recipe stays the matcher's answer until it is
 * edited, so it keeps following the target and Bambu's measurements as they load.
 *
 * The rules live in `lib/mixedFilamentDraft.ts`; applying hands one complete choice to the material
 * list.
 */
import { useMemo, useState } from 'react'
import { Alert, Box, Button, Checkbox, DialogActions, FormControl, FormHelperText, FormLabel, Link,
  ModalClose, Option, Select, Slider, Stack, Tab, TabList, Tabs, ToggleButtonGroup, Tooltip, Typography } from '@mui/joy'
import SwapVertRoundedIcon from '@mui/icons-material/SwapVertRounded'
import { mixFilamentColors, sampleMixedFilamentGradientCurve, type MeasuredMixTable, type MixedFilamentConfig } from '@printstream/shared'
import { BackAwareModal } from '../BackAwareModal'
import { ClampedNumberField } from '../ClampedNumberField'
import { ScrollableDialogBody, ScrollableModalDialog } from '../ScrollableDialog'
import type { AddedMaterialChoice, MixedMaterialChoice } from './useMaterialSlots'
import { findPaletteKit, planPaletteKitAddition, type PaletteKitAddition, type PaletteKitState } from '../../lib/paletteKit'
import type { SliceMaterialOption } from '../../lib/slicingPresetMatching'
import { useMeasuredMixes } from '../../lib/measuredMixes'
import { areTypesCompatible, balanceShares, describeMixProblem, draftMaterials, evenShares, findMixDraftProblem, matchMaterialColor, MIN_MIX_SHARE, mixMaterialType,
  sharesFromRatios, startingMix, suggestedMixes, type MixDraft, type MixedFilamentComponentOption } from '../../lib/mixedFilamentDraft'
import { tr, useTr } from '../../localization/i18n'

type MixMode = 'manual' | 'match'

interface MixedFilamentDialogProps {
  open: boolean
  components: MixedFilamentComponentOption[]
  editing: MixedMaterialChoice | null
  slicerTargetId: string | null
  measuredMixesPath?: string
  /**
   * What offering Bambu's PLA Palette kit needs: its preset for the selected printer (null when
   * that printer has none) and how full the material list is. Absent where materials cannot be added.
   */
  paletteKit?: { preset: SliceMaterialOption | null; physicalCount: number; mixCount: number }
  /** Add several materials in one step. */
  onAddMaterials?: (choices: AddedMaterialChoice[]) => void
  onClose: () => void
  /** `replacedMaterialId` names a material the mix takes the place of, if the user asked for that. */
  onApply: (choice: MixedMaterialChoice, replacedMaterialId: number | null) => void
}

export function MixedFilamentDialog({
  open, components, editing, slicerTargetId, measuredMixesPath, paletteKit, onAddMaterials, onClose, onApply
}: MixedFilamentDialogProps): JSX.Element {
  const { tr } = useTr()
  const measured = useMeasuredMixes(slicerTargetId, open, measuredMixesPath)
  const [mode, setMode] = useState<MixMode>('manual')
  const [manualDraft, setManualDraft] = useState<MixDraft>(() => editing
    ? {
        componentIds: editing.mixedFilament.componentIds,
        shares: sharesFromRatios(editing.mixedFilament.ratios, editing.mixedFilament.componentIds.length)
      }
    : startingMix(components))
  const [targetId, setTargetId] = useState<number | null>(null)
  const [matchEdit, setMatchEdit] = useState<MixDraft | null>(null)
  const [replacesTarget, setReplacesTarget] = useState(false)
  const [gradient, setGradient] = useState<GradientDraft>(() => initialGradient(editing?.mixedFilament ?? null))

  const matched = useMemo(
    () => mode === 'match' && targetId !== null ? matchMaterialColor(targetId, components, measured) : null,
    [components, measured, mode, targetId]
  )
  const kit = useMemo(() => findPaletteKit(components, measured), [components, measured])
  const kitAddition = paletteKit && onAddMaterials ? planPaletteKitAddition({ kit, ...paletteKit }) : null
  const draft = mode === 'match' ? matchEdit ?? matched : manualDraft
  const setDraft = mode === 'match' ? setMatchEdit : setManualDraft
  const selected = draft ? draftMaterials(draft, components) : []
  const problem = draft ? findMixDraftProblem(draft, components) : null
  const color = draft ? mixFilamentColors(selected.map((material) => material.color), draft.shares, measured) : null
  const hasGradient = gradient.enabled && draft?.componentIds.length === 2
  const target = components.find((material) => material.id === targetId) ?? null
  // A mix made with the material cannot take its place.
  const canReplaceTarget = mode === 'match' && target !== null && draft !== null && !draft.componentIds.includes(target.id)

  const applyDraft = () => {
    if (!draft || problem || !color) return
    onApply({
      projectFilamentId: editing?.projectFilamentId ?? null,
      color,
      type: mixMaterialType(selected)!,
      mixedFilament: buildMixConfig(draft, gradient, editing?.mixedFilament.gradientCurve ?? null)
    }, canReplaceTarget && replacesTarget ? target.id : null)
  }

  return (
    <BackAwareModal open={open} onClose={onClose}>
      <ScrollableModalDialog sx={{ width: '100%', maxWidth: 560 }}>
        <ModalClose />
        <Typography level="h4">{editing ? tr('library.materials.edit-mixed') : tr('library.materials.add-mixed')}</Typography>
        {!editing && (components.length > 2 || kitAddition !== null) && (
          <Tabs value={mode} onChange={(_event, value) => setMode(value as MixMode)} sx={{ mt: 1 }}>
            <TabList size="sm">
              <Tab value="manual">{tr('library.materials.mixed-tab-manual')}</Tab>
              <Tab value="match">{tr('library.materials.mixed-tab-match')}</Tab>
            </TabList>
          </Tabs>
        )}
        <ScrollableDialogBody sx={{ mt: 1.5, px: 0 }}>
          <Stack spacing={1.5}>
            {mode === 'match' ? (
              <FormControl>
                <FormLabel>{tr('library.materials.mixed-target')}</FormLabel>
                <MaterialSelect
                  materials={components.filter((material) => material.matchBlock !== 'support')}
                  describeBlock={describeColorMatchBlock}
                  value={targetId}
                  placeholder={tr('library.materials.mixed-target-placeholder')}
                  onChange={(id) => { setTargetId(id); setMatchEdit(null) }}
                />
                <FormHelperText>{tr('library.materials.mixed-target-help')}</FormHelperText>
              </FormControl>
            ) : (
              <Typography level="body-sm" textColor="text.tertiary">{tr('library.materials.mixed-description')}</Typography>
            )}

            {mode === 'match' && (
              <PaletteKitNotice
                kit={kit}
                addition={kitAddition}
                isUsed={matchEdit === null && matched?.isKitRecipe === true}
                onAdd={(choices) => { onAddMaterials?.(choices); setMatchEdit(null) }}
              />
            )}

            {mode === 'match' && target && !draft && (
              <Alert color="neutral" variant="soft">{tr('library.materials.mixed-no-match')}</Alert>
            )}

            {draft && color && (
              <>
                <Stack direction="row" spacing={2} alignItems="center" flexWrap="wrap" useFlexGap>
                  {mode === 'match' && target && <NamedSwatch color={target.color} label={tr('library.materials.mixed-wanted')} />}
                  <NamedSwatch
                    color={hasGradient ? gradientBackground(gradient, selected, measured) : color}
                    label={tr('library.materials.mixed-result')}
                  />
                  {mode === 'match' && matchEdit && (
                    <Link component="button" type="button" level="body-sm" onClick={() => setMatchEdit(null)}>
                      {tr('library.materials.mixed-match-again')}
                    </Link>
                  )}
                </Stack>
                <MixRecipe draft={draft} materials={components} hasGradient={hasGradient} onChange={setDraft} />
                {problem && <Alert color="danger" variant="soft">{describeMixProblem(problem)}</Alert>}
              </>
            )}

            {mode === 'manual' && (
              <MixSuggestions materials={components} draft={manualDraft} measured={measured} onPick={setManualDraft} />
            )}

            {draft?.componentIds.length === 2 && (
              <GradientSettings value={gradient} firstMaterial={selected[0]?.label ?? ''} onChange={setGradient} />
            )}

            {canReplaceTarget && (
              <Checkbox
                checked={replacesTarget}
                onChange={(event) => setReplacesTarget(event.target.checked)}
                label={tr('library.materials.mixed-replace', { material: target.label })}
              />
            )}
          </Stack>
        </ScrollableDialogBody>
        <DialogActions>
          <Button type="button" variant="plain" color="neutral" onClick={onClose}>{tr('common.cancel')}</Button>
          <Button type="button" disabled={!draft || problem !== null} onClick={applyDraft}>
            {editing ? tr('common.save') : tr('common.add')}
          </Button>
        </DialogActions>
      </ScrollableModalDialog>
    </BackAwareModal>
  )
}

interface PaletteKitNoticeProps {
  kit: PaletteKitState | null
  addition: PaletteKitAddition | null
  /** Whether the match shown came from the kit's measured recipes. */
  isUsed: boolean
  onAdd: (choices: AddedMaterialChoice[]) => void
}

/**
 * Where the project stands with Bambu's PLA Palette kit: an offer to add the colours it lacks, why
 * that cannot be done, or that the kit's measured recipes are in use. Nothing when the kit does not
 * apply, so a project without it sees no extra control.
 */
function PaletteKitNotice({ kit, addition, isUsed, onAdd }: PaletteKitNoticeProps) {
  const { tr } = useTr()
  if (addition?.kind === 'add') {
    return (
      <Alert
        color="neutral"
        variant="soft"
        sx={{ alignItems: 'flex-start', flexWrap: 'wrap' }}
        endDecorator={
          <Button type="button" size="sm" variant="soft" color="primary" onClick={() => onAdd(addition.choices)}>
            {tr('library.materials.mixed-kit-add', { count: addition.choices.length })}
          </Button>
        }
      >
        <Stack spacing={0.75}>
          <Typography level="body-sm">{tr('library.materials.mixed-kit-offer')}</Typography>
          <Stack direction="row" spacing={0.5}>
            {addition.choices.map((choice) => <ColorDot key={choice.color} color={choice.color} size={16} />)}
          </Stack>
        </Stack>
      </Alert>
    )
  }
  if (addition?.kind === 'no-room') {
    return <Alert color="neutral" variant="soft">{tr('library.materials.mixed-kit-no-room', { count: addition.needed })}</Alert>
  }
  if (isUsed) {
    return <Typography level="body-xs" textColor="text.tertiary">{tr('library.materials.mixed-kit-used')}</Typography>
  }
  // All five colours are in the project, but not together on one nozzle size.
  if (kit && kit.slots === null && kit.missingColors.length === 0) {
    return <Alert color="neutral" variant="soft">{tr('library.materials.mixed-kit-split')}</Alert>
  }
  return null
}

/** The dot that stands for a material's colour. `color` is any CSS background, so also a gradient. */
function ColorDot({ color, size }: { color: string; size: number }) {
  return (
    <Box
      component="span"
      sx={{ display: 'inline-block', flexShrink: 0, width: size, height: size, borderRadius: '50%', background: color, border: '1px solid', borderColor: 'divider' }}
    />
  )
}

function NamedSwatch({ color, label }: { color: string; label: string }) {
  return (
    <Stack direction="row" spacing={1} alignItems="center">
      <ColorDot color={color} size={32} />
      <Typography level="body-sm">{label}</Typography>
    </Stack>
  )
}

interface MaterialSelectProps {
  materials: readonly MixedFilamentComponentOption[]
  value: number | null
  placeholder?: string
  /** Names the list for a screen reader where no label of its own is shown. */
  ariaLabel?: string
  /** Materials that cannot be picked here because the mix already has them. */
  takenIds?: readonly number[]
  /** Why a material cannot be picked here, or null when it can. Blocked ones are shown with the reason. */
  describeBlock?: (material: MixedFilamentComponentOption) => string | null
  onChange: (id: number) => void
}

/** Why a material cannot be the colour to match. */
function describeColorMatchBlock(material: MixedFilamentComponentOption): string | null {
  if (material.matchBlock === 'transparent') return tr('library.materials.mixed-target-transparent')
  if (material.matchBlock === 'multicolor') return tr('library.materials.mixed-target-multicolor')
  return null
}

/** A material as the lists name it: its number and its name. */
function materialListName(material: MixedFilamentComponentOption): string {
  return `${material.number}. ${material.name}`
}

function MaterialSelect({ materials, value, placeholder, ariaLabel, takenIds = [], describeBlock, onChange }: MaterialSelectProps) {
  const chosen = materials.find((material) => material.id === value)
  return (
    <Select<number>
      value={chosen ? value : null}
      placeholder={placeholder}
      startDecorator={chosen && <ColorDot color={chosen.color} size={14} />}
      slotProps={ariaLabel ? { button: { 'aria-label': ariaLabel } } : undefined}
      onChange={(_event, next) => { if (next !== null) onChange(next) }}
    >
      {materials.map((material) => {
        const block = describeBlock?.(material) ?? null
        return (
          <Option key={material.id} value={material.id} label={materialListName(material)} disabled={block !== null || takenIds.includes(material.id)}>
            <ColorDot color={material.color} size={14} />
            <Box sx={{ minWidth: 0 }}>
              {materialListName(material)}
              {block && <Box component="span" sx={{ display: 'block', fontSize: 'xs', '&&': { whiteSpace: 'normal' } }}>{block}</Box>}
            </Box>
          </Option>
        )
      })}
    </Select>
  )
}

/** Wide enough for two digits, the unit and the field's arrows. */
const SHARE_COLUMN_WIDTH = 96

interface MixRecipeProps {
  draft: MixDraft
  materials: readonly MixedFilamentComponentOption[]
  /** A gradient sets the shares by height, so there is no single ratio to choose. */
  hasGradient: boolean
  onChange: (draft: MixDraft) => void
}

/** Which materials are mixed and how much of each. */
function MixRecipe({ draft, materials, hasGradient, onChange }: MixRecipeProps) {
  const { tr } = useTr()
  const { componentIds, shares } = draft
  const isPair = componentIds.length === 2

  const setCount = (count: number) => {
    if (count === componentIds.length) return
    const first = materials.find((material) => material.id === componentIds[0])
    const unused = materials.filter((material) => !componentIds.includes(material.id))
    const added = unused.find((material) => first && areTypesCompatible(first, material)) ?? unused[0]
    // Fewer drops from the end, which also repairs a mix left with too many parts.
    const nextIds = count < componentIds.length ? componentIds.slice(0, count) : added ? [...componentIds, added.id] : componentIds
    onChange({ componentIds: nextIds, shares: evenShares(nextIds.length) })
  }

  return (
    <Stack spacing={1.25}>
      {materials.length > 2 && (
        <ToggleButtonGroup
          size="sm"
          // As text: Joy compares the values of its buttons as strings.
          value={String(componentIds.length)}
          // Joy reports null when the chosen button is pressed again; one is always chosen.
          onChange={(_event, count) => { if (count) setCount(Number(count)) }}
        >
          {[2, 3].map((count) => (
            <Button key={count} type="button" value={String(count)}>{tr('library.materials.mixed-component-count', { count })}</Button>
          ))}
        </ToggleButtonGroup>
      )}
      {/* The columns are named once: "Material 2" above a list holding material 3 reads as a mistake. */}
      <Stack direction="row" spacing={1}>
        <Typography level="title-sm" sx={{ flex: 1 }}>{tr('library.materials.section')}</Typography>
        {!hasGradient && (
          <Typography level="title-sm" sx={{ width: SHARE_COLUMN_WIDTH, flexShrink: 0 }}>{tr('library.materials.mixed-ratio')}</Typography>
        )}
      </Stack>
      {componentIds.map((componentId, index) => (
        <Stack key={index} direction="row" spacing={1} alignItems="center">
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <MaterialSelect
              materials={materials}
              value={componentId}
              ariaLabel={tr('library.materials.material-numbered', { number: index + 1 })}
              takenIds={componentIds.filter((id) => id !== componentId)}
              onChange={(id) => onChange({ ...draft, componentIds: componentIds.map((entry, at) => at === index ? id : entry) })}
            />
          </Box>
          {!hasGradient && (
            <Box sx={{ width: SHARE_COLUMN_WIDTH, flexShrink: 0 }}>
              <ClampedNumberField
                label={`${tr('library.materials.mixed-ratio')} ${index + 1}`}
                isLabelHidden
                size="md"
                step={1}
                isInteger
                endDecorator="%"
                value={shares[index] ?? 0}
                limits={{ min: MIN_MIX_SHARE, max: 100 - MIN_MIX_SHARE * (componentIds.length - 1) }}
                onChange={(share) => onChange({ ...draft, shares: balanceShares(shares, index, share) })}
              />
            </Box>
          )}
        </Stack>
      ))}
      {isPair && !hasGradient && (
        <Box sx={{ px: 1 }}>
          <Slider
            size="sm"
            min={MIN_MIX_SHARE}
            max={100 - MIN_MIX_SHARE}
            value={shares[0] ?? 50}
            aria-label={tr('library.materials.mixed-ratio')}
            onChange={(_event, value) => onChange({ ...draft, shares: balanceShares(shares, 0, value as number) })}
          />
        </Box>
      )}
    </Stack>
  )
}

interface MixSuggestionsProps {
  materials: readonly MixedFilamentComponentOption[]
  draft: MixDraft
  measured: Parameters<typeof suggestedMixes>[2]
  onPick: (draft: MixDraft) => void
}

/** Colours the loaded materials can make, to pick a mix by its result. */
function MixSuggestions({ materials, draft, measured, onPick }: MixSuggestionsProps) {
  const { tr } = useTr()
  const count = draft.componentIds.length
  const mixes = useMemo(() => suggestedMixes(materials, count, measured), [count, materials, measured])
  if (mixes.length < 2) return null

  return (
    <FormControl>
      <FormLabel>{tr('library.materials.mixed-suggestions')}</FormLabel>
      <Stack direction="row" flexWrap="wrap" useFlexGap spacing={0.75} sx={{ maxHeight: 112, overflowY: 'auto' }}>
        {mixes.map((mix) => {
          const recipe = draftMaterials(mix, materials).map((material, index) => `${material.label} ${mix.shares[index]}%`).join(' + ')
          return (
            <Tooltip key={mix.color} title={recipe}>
              <Box
                component="button"
                type="button"
                aria-label={recipe}
                onClick={() => onPick({ componentIds: mix.componentIds, shares: mix.shares })}
                sx={{ width: 32, height: 32, p: 0, borderRadius: 'sm', border: '1px solid', borderColor: 'divider', bgcolor: mix.color, cursor: 'pointer', '&:hover': { borderColor: 'primary.outlinedHoverBorder', boxShadow: '0 0 0 1px var(--joy-palette-primary-500)' } }}
              />
            </Tooltip>
          )
        })}
      </Stack>
    </FormControl>
  )
}

/** A gradient as its first material's share at the bottom, middle and top, in percent. */
interface GradientDraft {
  enabled: boolean
  perPart: boolean
  shares: [number, number, number]
  /** Whether the shares were edited. An untouched curve from the project is kept point for point. */
  touched: boolean
}

function initialGradient(mix: MixedFilamentConfig | null): GradientDraft {
  const curve = mix?.gradientCurve
  const range = mix?.gradientRange ?? [0.1, 0.9]
  const percent = (ratio: number) => Math.round(ratio * 100)
  return {
    enabled: mix?.gradient ?? false,
    perPart: mix?.gradientPerPart ?? false,
    shares: curve
      ? [percent(curve[0]?.y ?? 0.1), percent(sampleMixedFilamentGradientCurve(curve, 0.5)), percent(curve.at(-1)?.y ?? 0.9)]
      : [percent(range[0]), percent((range[0] + range[1]) / 2), percent(range[1])],
    touched: false
  }
}

/** A gradient mix as a CSS background, from the bottom of the print to its top. */
function gradientBackground(
  gradient: GradientDraft,
  [first, second]: readonly MixedFilamentComponentOption[],
  measured: MeasuredMixTable | null
): string {
  const colors = gradient.shares.map((share) => mixFilamentColors([first!.color, second!.color], [share, 100 - share], measured))
  return `linear-gradient(to top, ${colors.join(', ')})`
}

interface GradientSettingsProps {
  value: GradientDraft
  /** Names the material the shares are of. */
  firstMaterial: string
  onChange: (value: GradientDraft) => void
}

function GradientSettings({ value, firstMaterial, onChange }: GradientSettingsProps) {
  const { tr } = useTr()
  const labels = [tr('library.materials.mixed-gradient-bottom'), tr('library.materials.mixed-gradient-middle'), tr('library.materials.mixed-gradient-top')]
  return (
    <Stack spacing={1}>
      <Checkbox
        checked={value.enabled}
        onChange={(event) => onChange({ ...value, enabled: event.target.checked })}
        label={tr('library.materials.mixed-gradient')}
      />
      {value.enabled && (
        <>
          <Typography level="body-xs" textColor="text.tertiary">{tr('library.materials.mixed-gradient-help', { material: firstMaterial })}</Typography>
          <Stack direction="row" spacing={1}>
            {labels.map((label, index) => (
              <Box key={label} sx={{ flex: 1, minWidth: 0 }}>
                <ClampedNumberField
                  label={label}
                  size="md"
                  step={1}
                  isInteger
                  endDecorator="%"
                  value={value.shares[index]!}
                  limits={{ min: 10, max: 90 }}
                  onChange={(share) => {
                    const shares = value.shares.map((entry, at) => at === index ? share : entry) as GradientDraft['shares']
                    onChange({ ...value, shares, touched: true })
                  }}
                />
              </Box>
            ))}
          </Stack>
          <Button
            type="button"
            size="sm"
            variant="plain"
            color="neutral"
            startDecorator={<SwapVertRoundedIcon />}
            sx={{ alignSelf: 'flex-start' }}
            onClick={() => onChange({ ...value, shares: [value.shares[2], value.shares[1], value.shares[0]], touched: true })}
          >
            {tr('library.materials.mixed-gradient-reverse')}
          </Button>
          <Checkbox
            checked={value.perPart}
            onChange={(event) => onChange({ ...value, perPart: event.target.checked })}
            label={tr('library.materials.mixed-gradient-per-part')}
          />
        </>
      )}
    </Stack>
  )
}

/** Turn the draft into what the project stores, which uses fractions and a curve of anchors. */
function buildMixConfig(
  draft: MixDraft,
  gradient: GradientDraft,
  storedCurve: MixedFilamentConfig['gradientCurve']
): MixedFilamentConfig {
  const hasGradient = gradient.enabled && draft.componentIds.length === 2
  const [bottom, middle, top] = gradient.shares.map((share) => share / 100) as [number, number, number]
  const anchors = [{ x: 0, y: bottom }, { x: 0.5, y: middle }, { x: 1, y: top }].map((anchor) => ({ ...anchor, mIn: null, mOut: null }))
  return {
    componentIds: [...draft.componentIds],
    ratios: draft.shares.map((share) => share / 100),
    gradient: hasGradient,
    gradientRange: hasGradient ? [bottom, top] : [0.1, 0.9],
    gradientCurve: !hasGradient ? null : !gradient.touched && storedCurve ? storedCurve.map((anchor) => ({ ...anchor })) : anchors,
    gradientPerPart: hasGradient && gradient.perPart,
    issues: []
  }
}
