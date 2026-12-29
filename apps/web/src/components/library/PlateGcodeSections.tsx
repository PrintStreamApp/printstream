/**
 * Per-plate layer G-code sections, "Filament changes" (whole-plate material swaps at a
 * print height) and "Pauses" (stop-and-resume at a print height), plus the material
 * option row + `FilamentOption` shape their pickers share.
 *
 * Core-owned (not model-studio) because BOTH surfaces render them: the 3D editor's
 * sidebar (edits bake into the saved 3MF via `SceneEdit`) and the prepare-print dialog
 * (edits ride the slice request's `filamentChanges`/`pauses` and apply to that slice
 * only). Entries are keyed by print height in mm, not layer index, so they survive
 * layer-height changes (BambuStudio semantics; the slicer snaps to the nearest layer).
 */
import { memo, type ReactNode } from 'react'
import {
  Box,
  Button,
  Dropdown,
  IconButton,
  Input,
  Menu,
  MenuButton,
  Option,
  Select,
  Sheet,
  Stack,
  Typography
} from '@mui/joy'
import AddRoundedIcon from '@mui/icons-material/AddRounded'
import CloseRoundedIcon from '@mui/icons-material/CloseRounded'
import HelpOutlineRoundedIcon from '@mui/icons-material/HelpOutlineRounded'
import { HelperText } from '../HelperText'
import { StickySectionHeader } from './StickySectionHeader'
import { useTr } from '../../localization/i18n'
import { filamentColorDisplayName } from '../../lib/filamentColor'

/**
 * A selectable project material with its live colour + display labels. `id` is the 1-based
 * project filament id (what paint codes and `extruder` metadata reference); `number` is the
 * 1-based DISPLAY position in the sidebar's current order. They diverge after a mid-session
 * material remove or reorder (ids stay stable until the save renumbers the slots), and every
 * number a user sees must come from `number` so the badges and the Materials rows always agree.
 */
export type FilamentOption = { id: number; number: number; color: string | null; label: string | null; colorName: string | null }

/** One layer-based filament change: swap to `filamentId` at print height `z` (mm). */
export interface PlateFilamentChange {
  z: number
  filamentId: number
}

/** One layer pause: printing stops just before the layer whose top is `z` (mm). */
export interface PlatePause {
  z: number
}

/** Material number + swatch + label + colour name for filament pickers (options AND value). */
export function FilamentOptionContent({ option }: { option: FilamentOption }) {
  return (
    <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75, minWidth: 0 }}>
      <Typography level="body-xs" textColor="text.tertiary" sx={{ flexShrink: 0, minWidth: '1.1em', textAlign: 'right' }}>
        {option.number}
      </Typography>
      <Box sx={{ width: 12, height: 12, borderRadius: '3px', flexShrink: 0, bgcolor: option.color || 'neutral.softBg', border: '1px solid rgba(255,255,255,0.18)' }} />
      <Typography level="body-sm" noWrap>{option.label}</Typography>
      {option.colorName || option.color ? (
        <Typography level="body-xs" textColor="text.tertiary" noWrap sx={{ flexShrink: 1, minWidth: 0 }}>
          {filamentColorDisplayName(option.colorName) ?? option.color}
        </Typography>
      ) : null}
    </Box>
  )
}

/**
 * Click-driven help popup for a section heading (not a hover Tooltip, so it also opens
 * on touch devices). Carries the section's explanatory copy so the heading row itself
 * stays compact.
 */
function SectionHelpPopup({ ariaLabel, title, children }: {
  ariaLabel: string
  title: string
  children: ReactNode
}) {
  return (
    <Dropdown>
      <MenuButton
        slots={{ root: IconButton }}
        slotProps={{ root: { size: 'sm', variant: 'plain', color: 'neutral', 'aria-label': ariaLabel } }}
      >
        <HelpOutlineRoundedIcon fontSize="small" />
      </MenuButton>
      <Menu placement="bottom-start" sx={{ zIndex: (theme) => theme.zIndex.tooltip, p: 1.25, maxWidth: 300 }}>
        <Typography level="title-sm" sx={{ mb: 0.75 }}>{title}</Typography>
        <Stack spacing={0.75}>{children}</Stack>
      </Menu>
    </Dropdown>
  )
}

/**
 * The per-plate "Pauses" section: layer pauses entered by print height (mm), mirroring
 * the filament-change rows. Renders like the settings sidebar's other sections (title
 * row + outlined container) with the Add action anchored right, below
 * {@link PlateFilamentChangesSection}.
 *
 * Returns the header and body as SIBLINGS, not a wrapper: the header sticks while the section
 * scrolls, and a wrapper would become its containing block and evict it (see
 * `StickySectionHeader`). Callers must render it into a column that supplies the row spacing.
 */
export const PlatePausesSection = memo(function PlatePausesSection({ pauses, onChange }: {
  pauses: readonly PlatePause[]
  onChange: (pauses: PlatePause[]) => void
}) {
  const { tr } = useTr()
  return (
    <>
      <StickySectionHeader spacing={0.25}>
        <Typography level="title-sm">{tr('library.plates.pauses')}</Typography>
        <SectionHelpPopup ariaLabel={tr('library.plates.pauses-about')} title={tr('library.plates.pauses')}>
          <Typography level="body-xs">
            {tr('library.plates.pauses-help-1')}
          </Typography>
          <Typography level="body-xs">
            {tr('library.plates.pauses-help-2')}
          </Typography>
          <Typography level="body-xs">
            {tr('library.plates.pauses-help-3')}
          </Typography>
          <Typography level="body-xs">
            {tr('library.plates.exact-layer-help')}
          </Typography>
        </SectionHelpPopup>
        <Button
          size="sm"
          variant="soft"
          startDecorator={<AddRoundedIcon />}
          onClick={() => {
            const lastZ = pauses[pauses.length - 1]?.z ?? 0
            onChange([...pauses, { z: Math.round((lastZ + 1) * 10) / 10 }])
          }}
          sx={{ ml: 'auto' }}
          // The section heading beside it already says "Pauses", so the label is just the verb, as
          // on the Materials section. The aria-label keeps what it adds, or the panel reads out
          // several identically-named "Add" buttons.
          aria-label={tr('library.plates.add-pause')}
        >
          {tr('common.add')}
        </Button>
      </StickySectionHeader>
      <Sheet variant="outlined" sx={{ p: 1, borderRadius: 'sm', minWidth: 0 }}>
        <Stack spacing={0.75}>
          {pauses.length === 0 && (
            <Typography level="body-sm" textColor="text.tertiary">{tr('library.plates.no-pauses')}</Typography>
          )}
          {pauses.map((pause, index) => (
            <Stack key={index} direction="row" spacing={0.75} alignItems="center">
              <Input
                size="sm"
                type="number"
                value={pause.z}
                endDecorator="mm"
                slotProps={{ input: { min: 0.2, step: 0.2, 'aria-label': tr('library.plates.pause-height') } }}
                onChange={(event) => {
                  const next = Number.parseFloat(event.target.value)
                  if (!Number.isFinite(next) || next <= 0) return
                  onChange(pauses.map((entry, i) => (i === index ? { z: next } : entry)))
                }}
                sx={{ flex: 1, minWidth: 84 }}
              />
              <IconButton
                size="sm"
                variant="plain"
                color="neutral"
                aria-label={tr('library.plates.remove-pause')}
                onClick={() => onChange(pauses.filter((_, i) => i !== index))}
              >
                <CloseRoundedIcon />
              </IconButton>
            </Stack>
          ))}
        </Stack>
      </Sheet>
    </>
  )
})

/**
 * The per-plate "Filament changes" section: layer-based whole-plate material swaps
 * entered by print height (mm). Renders like the settings sidebar's other sections
 * (title row + outlined container, above {@link PlatePausesSection}) with the Add
 * action anchored right and a compact swatch+id material select: the open listbox
 * still shows the full material names.
 *
 * Header and body are siblings for the same sticky reason as {@link PlatePausesSection}.
 */
export const PlateFilamentChangesSection = memo(function PlateFilamentChangesSection({ changes, filamentOptions, isIgnored = false, onChange }: {
  changes: readonly PlateFilamentChange[]
  /** The slicer leaves these out while a print mixes nozzle sizes. They stay in the project. */
  isIgnored?: boolean
  filamentOptions: FilamentOption[]
  onChange: (changes: PlateFilamentChange[]) => void
}) {
  const { tr } = useTr()
  return (
    <>
      <StickySectionHeader spacing={0.25}>
        <Typography level="title-sm">{tr('library.plates.filament-changes')}</Typography>
        <SectionHelpPopup ariaLabel={tr('library.plates.filament-changes-about')} title={tr('library.plates.filament-changes')}>
          <Typography level="body-xs">
            {tr('library.plates.filament-changes-help')}
          </Typography>
          <Typography level="body-xs">
            {tr('library.plates.exact-layer-help')}
          </Typography>
        </SectionHelpPopup>
        <Button
          size="sm"
          variant="soft"
          disabled={isIgnored}
          startDecorator={<AddRoundedIcon />}
          onClick={() => {
            const lastZ = changes[changes.length - 1]?.z ?? 0
            const lastFilament = changes[changes.length - 1]?.filamentId
            const nextOption = filamentOptions.find((option) => option.id !== (lastFilament ?? filamentOptions[0]?.id))
            onChange([
              ...changes,
              { z: Math.round((lastZ + 1) * 10) / 10, filamentId: nextOption?.id ?? filamentOptions[0]?.id ?? 1 }
            ])
          }}
          sx={{ ml: 'auto' }}
          aria-label={tr('library.plates.add-filament-change')}
        >
          {tr('common.add')}
        </Button>
      </StickySectionHeader>
      <Sheet variant="outlined" sx={{ p: 1, borderRadius: 'sm', minWidth: 0 }}>
        <Stack spacing={0.75}>
          {isIgnored ? (
            <HelperText>{tr('library.plates.filament-changes-ignored')}</HelperText>
          ) : changes.length === 0 && (
            <Typography level="body-sm" textColor="text.tertiary">{tr('library.plates.no-filament-changes')}</Typography>
          )}
          {changes.map((change, index) => (
            // Still editable and removable while ignored: it is only the print that skips it.
            <Stack key={index} direction="row" spacing={0.75} alignItems="center" sx={isIgnored ? { opacity: 0.5 } : undefined}>
              <Input
                size="sm"
                type="number"
                value={change.z}
                endDecorator="mm"
                slotProps={{ input: { min: 0.2, step: 0.2, 'aria-label': tr('library.plates.change-height') } }}
                onChange={(event) => {
                  const next = Number.parseFloat(event.target.value)
                  if (!Number.isFinite(next) || next <= 0) return
                  onChange(changes.map((entry, i) => (i === index ? { ...entry, z: next } : entry)))
                }}
                sx={{ flex: 1, minWidth: 84 }}
              />
              <Select<number>
                size="sm"
                value={change.filamentId}
                onChange={(_event, value) => {
                  if (value == null) return
                  onChange(changes.map((entry, i) => (i === index ? { ...entry, filamentId: value } : entry)))
                }}
                renderValue={(selected) => {
                  const option = filamentOptions.find((entry) => entry.id === selected?.value)
                  if (!option) return null
                  return (
                    <Stack direction="row" spacing={0.5} alignItems="center">
                      <Box sx={{ width: 12, height: 12, borderRadius: '3px', flexShrink: 0, bgcolor: option.color || 'neutral.softBg', border: '1px solid rgba(255,255,255,0.18)' }} />
                      <span>{option.number}</span>
                    </Stack>
                  )
                }}
                slotProps={{ button: { 'aria-label': tr('library.plates.change-to-material') } }}
                sx={{ minWidth: 64, flexShrink: 0 }}
              >
                {filamentOptions.map((option) => (
                  <Option key={option.id} value={option.id}>
                    <FilamentOptionContent option={option} />
                  </Option>
                ))}
              </Select>
              <IconButton
                size="sm"
                variant="plain"
                color="neutral"
                aria-label={tr('library.plates.remove-filament-change')}
                onClick={() => onChange(changes.filter((_, i) => i !== index))}
              >
                <CloseRoundedIcon />
              </IconButton>
            </Stack>
          ))}
        </Stack>
      </Sheet>
    </>
  )
})
