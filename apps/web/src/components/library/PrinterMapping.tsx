/**
 * Per-printer AMS / external-spool tray mapping editor for the print dialogs.
 *
 * `PrinterMapping` renders one row per required filament with a slot picker;
 * `SlotOptionLabel` is the color-swatch + loaded-filament + remaining decorator used
 * inside the picker. Pure tray/compatibility derivations live in
 * `../../lib/libraryViewHelpers`; this module only owns the React surface. Extracted
 * verbatim from `PrintModal.tsx` so the print-queue dialog can reuse the exact mapping UI.
 */
import { useMemo, useState, type ReactNode } from 'react'
import { Alert, Box, Button, Option, Select, Stack, Tooltip, Typography } from '@mui/joy'
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined'
import {
  findFilamentCompatibilityIssues,
  findSlotHotendIssue,
  formatNozzleDiameterLabel,
  PRINTERS_MANAGE_PERMISSION,
  printTrayIssueText,
  type FilamentCompatibilityIssue,
  type Printer,
  type PrinterStatus,
  type ThreeMfProjectFilament
} from '@printstream/shared'
import { HelperText } from '../HelperText'
import { filamentBackground, filamentColorDisplayName, filamentIdentityLabel, filamentTextColor, resolveFilamentIdentity, resolveProjectFilamentColorName } from '../../lib/filamentColor'
import { useSlotFilamentIdentityLookup } from '../../lib/slotFilamentIdentity'
import { formatFilamentRemaining } from '../../lib/filamentSufficiency'
import { getSlotRemainingState } from '../../lib/slotRemaining'
import {
  buildPrinterTrayGroups,
  formatCompatibilityIssue,
  formatNozzleDiameterIssue,
  resolvePrinterNozzleCount,
  stopEventPropagation,
  trayHasLoadedFilament,
  trayHasUnknownSpool,
  type PrinterTrayOption,
  requiredMaterialLabel
} from '../../lib/libraryViewHelpers'
import { filterTrayGroupsForFilament } from '../../lib/printerTrayMapping'
import { formatSlotHotend } from '../../lib/nozzleRackHelpers'
import { mixesNozzleSizes, slotHotendIssue, type SlicedNozzles } from '../../lib/slicedNozzles'
import { OverflowTooltipText } from '../OverflowTooltipText'
import { PresetNameWithBrandMark } from '../BambuBrandMark'
import { PrinterSlotEditDialog } from '../printers/PrinterSlotEditDialog'
import { PrinterSlotActionsMenu } from '../printers/PrinterSlotActionsMenu'
import { SlotRescanOverlay } from '../printers/SlotRescanOverlay'
import { slotEditTargetForTray, type SlotEditTarget } from '../../lib/slotEditTarget'
import { useHasPermission } from '../../lib/authQuery'
import { currentDisplayLocale, useTr } from '../../localization/i18n'
import { formatGrams } from '../../lib/units'
import { localizedNozzleLabel } from '../../lib/nozzleLabel'

/** Room left between the open slot list and the edge of the screen. */
const LISTBOX_EDGE_GAP_PX = 20

/**
 * A tray option carrying the tracked spool's remaining grams, which the printer
 * itself cannot report for a non-RFID spool. Local to this editor because
 * `buildPrinterTrayGroups` derives from printer status alone and has no way to
 * reach the filament-manager lookup, which is a React hook.
 */
export type MappingTrayOption = PrinterTrayOption & { remainingGrams?: number | null }

/** AMS unit id for the tracked-spool lookup; an external spool is addressed by its mapping value. */
function trayAmsId(tray: PrinterTrayOption): number | null {
  return tray.kind === 'ams' ? tray.amsUnitId ?? null : tray.mappingValue
}

/** Slot id for the tracked-spool lookup; null for external spools, which have no slot. */
function traySlotId(tray: PrinterTrayOption): number | null {
  return tray.kind === 'ams' ? tray.amsSlotId ?? null : null
}

/**
 * Per-printer tray mapping editor. For each project filament, the user
 * picks which printer tray should feed it. Filaments not
 * actually used by the selected plate are dimmed but still configurable
 * (so the user can pre-set values when later switching plates).
 *
 * Every used filament must have an explicit tray before the print can be
 * dispatched: the printer doesn't pick slots itself. The dialogs pre-fill
 * rows from the shared matcher's exact-match suggestion (see
 * `lib/autoTrayMatch.ts`); pass those ids as `autoSelectedFilamentIds` so the
 * rows are visibly flagged as auto-selected rather than silently filled, and
 * every row stays freely editable.
 *
 * On a phone a row takes two lines: the required filament, then its slot picker and menu button.
 * Side by side, the two halves and the button leave too little room for the grams the print needs.
 */
export function PrinterMapping({
  printer,
  status,
  filaments,
  usedGramsById,
  mapping,
  issues,
  slicedNozzles,
  autoSelectedFilamentIds,
  notice,
  onChange
}: {
  printer: Printer
  status: PrinterStatus | undefined
  /** Already narrowed to the filaments to map (see {@link visibleMappingFilaments}). */
  filaments: ThreeMfProjectFilament[]
  usedGramsById: Map<number, number>
  mapping: number[]
  issues: FilamentCompatibilityIssue[]
  /** What the whole plate was sliced for, so a caller that renders one row still names its size. */
  slicedNozzles?: SlicedNozzles
  /** Filament ids whose current selection came from the auto match (marked in the row). */
  autoSelectedFilamentIds?: ReadonlySet<number>
  /**
   * A rule that narrows which trays every row offers, shown above the rows so the shorter list
   * is explained where it is seen (e.g. a single-nozzle file on a dual-nozzle printer).
   */
  notice?: string | null
  onChange: (filamentId: number, tray: number) => void
}) {
  const { tr, trText } = useTr()
  const resolveSlotFilament = useSlotFilamentIdentityLookup()
  // Tracked grams are attached to EVERY tray, not just the one being labelled: an
  // auto-refill pool is graded on its combined remaining, so a mate whose figure was
  // left off would silently count as zero and make a well-stocked pool read as short.
  const trayGroups = useMemo(
    () => buildPrinterTrayGroups(status).map((group) => ({
      ...group,
      trays: group.trays.map((tray): MappingTrayOption => {
        const spool = resolveSlotFilament(printer.id, trayAmsId(tray), traySlotId(tray))
        return spool?.remainingGrams != null ? { ...tray, remainingGrams: spool.remainingGrams } : tray
      })
    })),
    [status, printer.id, resolveSlotFilament]
  )
  const printerTrays = useMemo(() => trayGroups.flatMap((group) => group.trays), [trayGroups])
  const nozzleCount = resolvePrinterNozzleCount(printer, status)
  // The printer card's own slot editor and slot actions, offered for the slot each row picked, so a
  // spool is set up, picked from the library, rescanned or reset here exactly as on the card. Gated
  // on the permission those commands need, as the card gates them.
  const canEditSlots = useHasPermission(PRINTERS_MANAGE_PERMISSION)
  const [slotEditTarget, setSlotEditTarget] = useState<SlotEditTarget | null>(null)
  const issueByFilamentId = useMemo(
    () => new Map(issues.map((issue) => [issue.filamentId, issue] as const)),
    [issues]
  )

  const namesNozzleSize = slicedNozzles !== undefined && mixesNozzleSizes(slicedNozzles)

  if (trayGroups.length === 0) {
    return (
      <HelperText sx={{ mt: 1 }}>
        {status?.online ? tr('library.print.no-trays', { printer: printer.name }) : tr('library.print.offline-no-trays', { printer: printer.name })}
      </HelperText>
    )
  }

  return (
    // Two-line phone rows need a wider gap between filaments than between one filament's own lines,
    // or a picker reads as belonging to the filament below it.
    <Stack spacing={{ xs: 1.5, sm: 0.5 }} sx={{ mt: 1 }}>
      {notice ? <PrinterMappingNotice text={notice} /> : null}
      {filaments.map((filament) => {
        const allowedTrayGroups = filterTrayGroupsForFilament(trayGroups, filament.nozzleId ?? null)
        const slotIndex = filament.id - 1
        const value = mapping[slotIndex] ?? -1
        const selectedTray = printerTrays.find((tray) => tray.mappingValue === value)
        const selectedUnknownTray = selectedTray && trayHasUnknownSpool(selectedTray) ? selectedTray : null
        // Every picked slot gets the card's slot actions behind one menu button; an unrecognized
        // spool also gets the inline "Set up spool" prompt, which opens the same editor.
        const selectedTrayEditTarget = canEditSlots && selectedTray ? slotEditTargetForTray(status, selectedTray) : null
        const unknownTrayEditTarget = selectedUnknownTray ? selectedTrayEditTarget : null
        const grams = usedGramsById.get(filament.id)
        const colorLabel = filamentColorDisplayName(resolveProjectFilamentColorName({
          color: filament.color,
          filamentName: filament.filamentName,
          filamentType: filament.filamentType
        }))
        const issue = issueByFilamentId.get(filament.id)
        const nozzleLabel = localizedNozzleLabel(filament.nozzleId ?? null, 'short', nozzleCount)
        const filamentPrimaryLabel = requiredMaterialLabel(filament, colorLabel)
        const slicedNozzle = slicedNozzles?.get(filament.id)
        const hotendIssueFor = (trayIndex: number): string | null => {
          const unusableHotend = status ? findSlotHotendIssue(status, trayIndex) : null
          if (unusableHotend) return trText(printTrayIssueText(unusableHotend))
          const hotendIssue = slotHotendIssue(status, trayIndex, slicedNozzle)
          return hotendIssue ? formatNozzleDiameterIssue(hotendIssue, nozzleCount) : null
        }
        const pickedHotendIssue = selectedTray ? hotendIssueFor(selectedTray.mappingValue) : null
        const filamentMetaLabel = [
          nozzleLabel,
          namesNozzleSize ? formatNozzleDiameterLabel(slicedNozzle?.nozzleDiameter) : null,
          grams != null ? formatGrams(grams, currentDisplayLocale(), { fractionDigits: grams < 10 ? 1 : 0 }) : null
        ].filter(Boolean).join(' · ')
        const allowedTrayByValue = new Map(
          allowedTrayGroups.flatMap((group) => group.trays.map((tray) => [tray.mappingValue, tray] as const))
        )
        return (
          <Stack key={filament.id} spacing={0.25}>
            <Stack
              direction="row"
              spacing={1}
              useFlexGap
              alignItems="center"
              sx={{ minWidth: 0, flexWrap: { xs: 'wrap', sm: 'nowrap' }, rowGap: 0.5 }}
            >
              {/* The full-width basis is what pushes the picker and its menu onto the second line. */}
              <Stack direction="row" spacing={1} alignItems="center" sx={{ flex: { xs: '1 1 100%', sm: '1 1 0' }, minWidth: 0 }}>
                <Box
                  sx={{
                    // Sized to the text beside it: one line on a phone, two from `sm` up.
                    width: { xs: 20, sm: 32 },
                    height: { xs: 20, sm: 32 },
                    borderRadius: '50%',
                    backgroundColor: filament.color ?? 'var(--joy-palette-neutral-700)',
                    border: '1px solid var(--joy-palette-neutral-700)',
                    flexShrink: 0,
                    boxShadow: 'inset 0 0 0 1px rgba(255,255,255,0.08)'
                  }}
                />
                <Stack
                  direction={{ xs: 'row', sm: 'column' }}
                  spacing={{ xs: 1, sm: 0 }}
                  justifyContent="space-between"
                  sx={{ minWidth: 0, flex: '1 1 0' }}
                >
                  {/* The FILE's required material, which names its brand exactly as the slot
                      options do, so the two halves of a mapping row must mark it the
                      same way or the same material reads as two. The tooltip keeps the full
                      wording, "Bambu" included. */}
                  <OverflowTooltipText
                    level="body-xs"
                    sx={{ minWidth: 0 }}
                    noWrap
                    text={filamentPrimaryLabel}
                    formattedText={<PresetNameWithBrandMark name={filamentPrimaryLabel} />}
                  />
                  {filamentMetaLabel ? (
                    <OverflowTooltipText
                      level="body-xs"
                      textColor="text.tertiary"
                      // Only the name may shorten when the line is tight: the nozzle and grams are
                      // what the picked spool is checked against.
                      sx={{ minWidth: 0, flexShrink: { xs: 0, sm: 1 } }}
                      noWrap
                      text={filamentMetaLabel}
                    />
                  ) : null}
                </Stack>
              </Stack>
              <Select
                size="sm"
                value={value === -1 ? null : value}
                placeholder={tr('library.print.choose-slot')}
                color={pickedHotendIssue ? 'danger' : value === -1 || issue ? 'warning' : 'neutral'}
                onChange={(_event, next) => next != null && onChange(filament.id, next)}
                renderValue={(option) => {
                  if (!option) return <Typography level="body-xs">{tr('library.print.choose-slot')}</Typography>
                  const tray = allowedTrayByValue.get(option.value as number)
                  if (!tray) return <Typography level="body-xs">{tr('library.print.choose-slot')}</Typography>
                  return (
                    <SlotOptionLabel
                      tray={tray}
                      trays={printerTrays}
                      printerId={printer.id}
                      nozzleCount={nozzleCount}
                      hotendLabel={formatSlotHotend(status, tray.mappingValue)}
                      hotendIssueLabel={pickedHotendIssue}
                      requiredFilamentType={filament.filamentType}
                      requiredNozzleId={filament.nozzleId ?? null}
                      requiredGrams={grams ?? null}
                      autoRefillEnabled={status?.amsSettings.autoRefill === true}
                      autoSelected={autoSelectedFilamentIds?.has(filament.id) === true}
                    />
                  )
                }}
                sx={{ flex: '1 1 0', minWidth: 0 }}
                slotProps={{
                  // Joy's Select button centers its content by default;
                  // the rendered value here is a flex row that needs to
                  // hug the left edge so it visually matches the option
                  // rows in the dropdown.
                  button: {
                    onClick: stopEventPropagation,
                    onMouseDown: stopEventPropagation,
                    onPointerDown: stopEventPropagation,
                    onTouchStart: stopEventPropagation,
                    sx: { textAlign: 'left', justifyContent: 'flex-start', minHeight: 40 }
                  },
                  listbox: {
                    placement: 'bottom-end',
                    // Wider than a phone's field, so it is kept clear of the screen's edges: lined up with
                    // the field's end alone it hung out of the dialog on the left.
                    modifiers: [{ name: 'equalWidth', enabled: false }, { name: 'preventOverflow', options: { padding: LISTBOX_EDGE_GAP_PX } }],
                    sx: {
                      minWidth: { xs: `min(calc(100vw - ${2 * LISTBOX_EDGE_GAP_PX}px), 360px)`, sm: 360 },
                      maxWidth: `calc(100vw - ${2 * LISTBOX_EDGE_GAP_PX}px)`,
                      width: 'max-content'
                    }
                  }
                }}
              >
                {(() => {
                  const nodes: ReactNode[] = []
                  for (const group of allowedTrayGroups) {
                    if (allowedTrayGroups.length > 0) {
                      nodes.push(
                        <Typography
                          key={`header-${group.key}`}
                          level="body-xs"
                          textColor="text.tertiary"
                          sx={{ px: 1, pt: 0.5, pb: 0.25, fontWeight: 'lg', textTransform: 'uppercase', letterSpacing: '0.05em' }}
                        >
                          {group.label}
                        </Typography>
                      )
                    }
                    for (const tray of group.trays) {
                      nodes.push(
                        // A fixed label: without one Joy registers the option under its visible text, which is
                        // empty until the list opens. The next status then registers them all again, and the
                        // list jumps back to its top under the pointer.
                        <Option key={tray.key} value={tray.mappingValue} label={tray.badgeLabel}>
                          <SlotOptionLabel
                            tray={tray}
                            trays={printerTrays}
                            printerId={printer.id}
                            nozzleCount={nozzleCount}
                            hotendLabel={formatSlotHotend(status, tray.mappingValue)}
                            hotendIssueLabel={hotendIssueFor(tray.mappingValue)}
                            requiredFilamentType={filament.filamentType}
                            requiredNozzleId={filament.nozzleId ?? null}
                            requiredGrams={grams ?? null}
                            autoRefillEnabled={status?.amsSettings.autoRefill === true}
                          />
                        </Option>
                      )
                    }
                  }
                  return nodes
                })()}
              </Select>
              {selectedTrayEditTarget && (
                <PrinterSlotActionsMenu
                  printer={printer}
                  status={status}
                  target={selectedTrayEditTarget}
                  onEdit={setSlotEditTarget}
                />
              )}
              {/* Holds the menu button's place (a small Joy IconButton, 2rem) on a phone row whose
                  slot is not picked yet, so every full-width picker ends at the same edge. */}
              {canEditSlots && !selectedTrayEditTarget && (
                <Box aria-hidden sx={{ display: { xs: 'block', sm: 'none' }, width: '2rem', flexShrink: 0 }} />
              )}
            </Stack>
            {issue && (
              <Typography level="body-xs" color="warning" sx={{ pl: 'calc(14px + 8px)' }}>
                {formatCompatibilityIssue(issue, nozzleCount)}
              </Typography>
            )}
            {pickedHotendIssue && (
              <Typography level="body-xs" color="danger" sx={{ pl: 'calc(14px + 8px)' }}>
                {pickedHotendIssue}
              </Typography>
            )}
            {selectedUnknownTray && (
              // Wraps so a phone moves the whole button below the sentence instead of breaking its label.
              <Stack direction="row" spacing={1} useFlexGap alignItems="center" sx={{ pl: 'calc(14px + 8px)', flexWrap: 'wrap', rowGap: 0.25 }}>
                <Typography level="body-xs" color="warning">
                  {tr('library.print.unrecognized-spool')}
                </Typography>
                {unknownTrayEditTarget && (
                  <Button
                    size="sm"
                    variant="plain"
                    // Cancels the plain button's own padding, so its label lines up under the sentence.
                    sx={{ minHeight: 0, py: 0, ml: { xs: -1.5, sm: 0 } }}
                    onClick={() => setSlotEditTarget(unknownTrayEditTarget)}
                  >
                    {tr('library.print.set-up-spool')}
                  </Button>
                )}
              </Stack>
            )}
          </Stack>
        )
      })}
      {slotEditTarget && (
        <PrinterSlotEditDialog printer={printer} status={status} target={slotEditTarget} onClose={() => setSlotEditTarget(null)} />
      )}
    </Stack>
  )
}

/**
 * The note above a tray mapping that explains a rule narrowing every row's trays. Exported so a
 * caller that renders one `PrinterMapping` per row (the queue's per-filament editor) can show it
 * once, in the same shape.
 */
export function PrinterMappingNotice({ text }: { text: string }) {
  return (
    <Alert size="sm" color="neutral" variant="soft" startDecorator={<InfoOutlinedIcon fontSize="small" />}>
      {text}
    </Alert>
  )
}

/**
 * Color swatch + slot label + loaded filament type + remaining estimate, used in slot Selects. The
 * swatch carries the printer card's rescan overlay while the slot is being read.
 */
export function SlotOptionLabel({
  tray,
  trays,
  printerId,
  nozzleCount,
  hotendLabel,
  hotendIssueLabel,
  requiredFilamentType,
  requiredNozzleId,
  requiredGrams,
  autoRefillEnabled,
  autoSelected
}: {
  tray: MappingTrayOption
  trays: readonly MappingTrayOption[]
  printerId?: string | null
  nozzleCount?: number | null
  /** The hotend this slot feeds, as size and flow, on a printer where the slot decides it. */
  hotendLabel?: string | null
  /** Why that hotend cannot print the material, said on the row's warning mark. */
  hotendIssueLabel?: string | null
  requiredFilamentType?: string | null
  requiredNozzleId?: number | null
  requiredGrams?: number | null
  autoRefillEnabled?: boolean
  /** Render the auto-selected marker (the rendered value of a matcher-filled row; never dropdown options). */
  autoSelected?: boolean
}) {
  const { tr } = useTr()
  const hasFilament = trayHasLoadedFilament(tray)
  const unknownSpool = trayHasUnknownSpool(tray)
  // Canonical identity label: a tracked spool names the slot as itself
  // ("Michael's PLA · White"); otherwise "Bambu PLA Basic · Jade White" only
  // for genuine (RFID) Bambu trays; custom filament reads as its type + common
  // colour ("PLA · White"), never a fabricated "Bambu <family>" brand claim.
  const resolveSlotFilament = useSlotFilamentIdentityLookup()
  const spool = resolveSlotFilament(printerId, trayAmsId(tray), traySlotId(tray))
  const identity = resolveFilamentIdentity({ ...tray, spool })
  const filamentDetail = unknownSpool
    ? tr('library.print.unknown-spool')
    // The colour part is shown in the shown language; the identity itself stays English.
    : filamentIdentityLabel({ ...identity, colorName: filamentColorDisplayName(identity.colorName) }) ?? tr('filament.tooltip.empty')
  const remainingState = getSlotRemainingState({
    tray,
    trays,
    requiredFilamentType,
    requiredNozzleId,
    requiredGrams,
    autoRefillEnabled
  })
  // Which of a slot's remaining signals may be believed is `knownRemainGrams`' call, made
  // once inside `getSlotRemainingState`: the tracked spool's figure first (filament-manager
  // covers non-RFID custom spools), then the percent estimate for RFID trays only. Untracked
  // third-party filament grades to null and shows nothing rather than a guess. Re-deriving
  // that precedence here is how the label and the insufficiency highlight came to disagree.
  // The percent has to accompany whichever grams figure won, not merge the two sources: pairing a
  // tracked spool's weight with the printer's own percent prints two readings of one slot as if
  // they agreed.
  const remainingDetail = hasFilament && remainingState.remainGrams != null
    ? formatFilamentRemaining(
      remainingState.remainGrams,
      spool?.remainingGrams != null ? spool.remainPercent ?? null : tray.remainPercent
    )
    : null
  const typeMismatch = Boolean(
    requiredFilamentType
    && tray.filamentType
    && findFilamentCompatibilityIssues(
      [{ filamentId: 1, filamentType: requiredFilamentType, filamentName: null, nozzleId: requiredNozzleId ?? null }],
      new Map([[1, { filamentType: tray.filamentType, label: tray.label, nozzleId: tray.nozzleId }]])
    )[0]?.typeMismatch
  )
  const nozzleMismatch = Boolean(
    requiredNozzleId != null
    && (tray.nozzleId == null || requiredNozzleId !== tray.nozzleId)
  )
  const incompatibilityLabel = typeMismatch
    ? (tray.filamentType
      ? tr('library.print.incompatible-material-slot', { required: requiredFilamentType ?? tr('library.print.the-selected-material'), slot: tray.filamentType })
      : tr('library.print.incompatible-material', { required: requiredFilamentType ?? tr('library.print.the-selected-material') }))
    : nozzleMismatch
      ? (tray.nozzleId != null
        ? tr('library.print.incompatible-nozzle-slot', { required: localizedNozzleLabel(requiredNozzleId ?? null, 'short', nozzleCount) ?? tr('library.print.the-target-nozzle'), slot: localizedNozzleLabel(tray.nozzleId, 'short', nozzleCount) ?? '' })
        : tr('library.print.incompatible-nozzle', { required: localizedNozzleLabel(requiredNozzleId ?? null, 'short', nozzleCount) ?? tr('library.print.the-target-nozzle') }))
      : hotendIssueLabel ?? null
  const badgeBackground = filamentBackground(identity.colors, tray.color, 'var(--joy-palette-neutral-800)')
  const badgeForeground = filamentTextColor(identity.colors, tray.color, 'var(--joy-palette-text-primary)')
  return (
    <Stack direction="row" spacing={1} alignItems="center" sx={{ width: '100%', minWidth: 0 }}>
      <Box
        sx={{
          width: 32,
          height: 32,
          borderRadius: '50%',
          border: '1px solid var(--joy-palette-neutral-700)',
          background: badgeBackground,
          color: badgeForeground,
          flexShrink: 0,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontSize: '0.7rem',
          fontWeight: 'lg',
          lineHeight: 1,
          boxShadow: 'inset 0 0 0 1px rgba(255,255,255,0.08)',
          // Anchors the rescan overlay to the round badge.
          position: 'relative'
        }}
      >
        {tray.badgeLabel}
        {/* The card's own rescan cover, from the same live status: the label is drawn from the
            tray options, which are rebuilt from every status event, so it appears when the printer
            starts reading the spool and goes once it reports the read finished. */}
        {tray.isReading && <SlotRescanOverlay />}
      </Box>
      <Box
        sx={{
          minWidth: 0,
          flex: 1,
          display: 'grid',
          gridTemplateColumns: 'minmax(0, 1fr) auto',
          columnGap: 1,
          rowGap: 0.125
        }}
      >
        {/* A genuine Bambu tray reads "Bambu PLA Basic · Jade White", so its brand becomes the mark
            like everywhere else. "Unknown spool", "Empty", a tracked spool's own name and a custom
            filament's bare type all lack the leading token and render untouched. */}
        <Typography level="body-xs" textColor={unknownSpool ? 'warning.300' : 'text.tertiary'} noWrap sx={{ minWidth: 0, gridColumn: '1 / 2' }}>
          <PresetNameWithBrandMark name={filamentDetail} />
        </Typography>
        {incompatibilityLabel && (
          <IncompatibilityWarningGlyph label={incompatibilityLabel} />
        )}
        {!incompatibilityLabel && autoSelected && (
          <AutoSelectedGlyph />
        )}
        {/* The refill badge is NOT nested under the remaining figure. It used to be, and
            `remainingDetail` is null for any spool that is neither RFID-tagged nor tracked,
            so the badge could never appear on exactly the manually-set spools the printer
            happily chains, and auto-refill looked like a Bambu-spool-only feature. */}
        {(hotendLabel || remainingDetail || remainingState.usesAutoRefill) && (
          <Stack
            direction="row"
            spacing={0.5}
            useFlexGap
            alignItems="center"
            // A phone's picker has no room for both a hotend and a remaining figure on one line.
            sx={{ gridColumn: '1 / 2', minWidth: 0, flexWrap: hotendLabel ? 'wrap' : undefined, rowGap: 0 }}
          >
            {/* First, and wrapped rather than cut short: on these printers it is what makes a slot
                right or wrong. */}
            {hotendLabel && <Typography level="body-xs" textColor="text.secondary">{hotendLabel}</Typography>}
            {remainingDetail && (
              <Typography
                level="body-xs"
                textColor={remainingState.insufficient ? 'danger.plainColor' : 'text.tertiary'}
                noWrap
                sx={{ minWidth: 0, fontWeight: remainingState.insufficient ? 'md' : undefined }}
              >
                {remainingDetail}
              </Typography>
            )}
            {remainingState.usesAutoRefill && (
              <Tooltip title={tr('library.print.auto-refill-help')} variant="soft" size="sm">
                <Box
                  component="span"
                  aria-label={tr('library.print.auto-refill')}
                  sx={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    color: 'primary.plainColor',
                    flexShrink: 0
                  }}
                >
                  <AutoRefillGlyph />
                </Box>
              </Tooltip>
            )}
          </Stack>
        )}
      </Box>
    </Stack>
  )
}

/** Marks a row the matcher filled in: visible (never a silent pre-fill), with the "still yours to change" affordance in the tooltip. */
function AutoSelectedGlyph() {
  const { tr } = useTr()
  return (
    <Tooltip
      title={tr('library.print.auto-selected-help')}
      variant="soft"
      size="sm"
    >
      <Box
        component="span"
        aria-label={tr('library.print.auto-selected')}
        sx={{
          display: 'inline-flex',
          alignItems: 'center',
          color: 'primary.plainColor',
          flexShrink: 0,
          gridColumn: '2 / 3',
          gridRow: '1 / span 2',
          alignSelf: 'center',
          justifySelf: 'end',
          cursor: 'help'
        }}
      >
        <SparkleGlyph />
      </Box>
    </Tooltip>
  )
}

function SparkleGlyph() {
  return (
    <Box
      component="svg"
      viewBox="0 0 24 24"
      aria-hidden
      sx={{ width: 16, height: 16, display: 'block', fill: 'currentColor' }}
    >
      <path d="M19 9l1.25-2.75L23 5l-2.75-1.25L19 1l-1.25 2.75L15 5l2.75 1.25L19 9zm-7.5.5L9 4 6.5 9.5 1 12l5.5 2.5L9 20l2.5-5.5L14 12l-2.5-2.5zM19 15l-1.25 2.75L15 19l2.75 1.25L19 23l1.25-2.75L23 19l-2.75-1.25L19 15z" />
    </Box>
  )
}

function IncompatibilityWarningGlyph({ label }: { label: string }) {
  return (
    <Tooltip title={label} variant="soft" size="sm">
      <Box
        component="span"
        aria-label={label}
        sx={{
          display: 'inline-flex',
          alignItems: 'center',
          color: 'warning.plainColor',
          flexShrink: 0,
          gridColumn: '2 / 3',
          gridRow: '1 / span 2',
          alignSelf: 'center',
          justifySelf: 'end',
          cursor: 'help'
        }}
      >
        <WarningGlyph />
      </Box>
    </Tooltip>
  )
}

function AutoRefillGlyph() {
  return (
    <Box
      component="svg"
      viewBox="0 0 24 24"
      aria-hidden
      sx={{ width: 14, height: 14, display: 'block', fill: 'currentColor' }}
    >
      <path d="M12 5a7 7 0 0 1 6.42 4.22H16v2h6V5h-2v2.38A9 9 0 0 0 3 12h2a7 7 0 0 1 7-7zm7 6a7 7 0 0 1-13.42 2.78H8v-2H2v6h2v-2.38A9 9 0 0 0 21 12h-2a7 7 0 0 1-7 7z" />
    </Box>
  )
}

function WarningGlyph() {
  return (
    <Box
      component="svg"
      viewBox="0 0 24 24"
      aria-hidden
      sx={{ width: 16, height: 16, display: 'block', fill: 'currentColor' }}
    >
      <path d="M1 21h22L12 2 1 21zm12-3h-2v-2h2v2zm0-4h-2v-4h2v4z" />
    </Box>
  )
}
