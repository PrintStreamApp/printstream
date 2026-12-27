/**
 * Single-item "Start print" dialog for the print queue.
 *
 * Lets the user pick a connected, idle printer and map each required filament to an AMS slot, reusing
 * the print dialog's {@link PrinterMapping}, so a queued item can run even when no printer has the exact
 * sliced material loaded. Printers are listed most-ready-first with per-aspect match chips (model /
 * nozzle / material) so it's obvious which printer needs the least fiddling. The slot picker is pre-filled
 * from the automatic match for the chosen printer (so a fully-loaded printer is one click); the user can
 * re-pick any slot. Starting dispatches the explicit printer + mapping, which the server honours verbatim
 * (skipping the strict material match).
 */
import { useEffect, useMemo, useState } from 'react'
import { Alert, Button, Checkbox, DialogActions, DialogContent, DialogTitle, FormControl, FormLabel, ModalClose, ModalDialog, Stack, Typography } from '@mui/joy'
import {
  evaluateQueueMatch,
  mergeAmsMapping,
  findPrintNozzleDiameterIssues,
  findRackPrintAdvisories,
  printsOnRightNozzleOnly,
  queueItemNozzleLayout,
  singleNozzleFileRightNozzleMessage,
  withPrintNozzleIds,
  type Printer,
  type PrinterStatus,
  type QueueItem,
  type ThreeMfProjectFilament
} from '@printstream/shared'
import { BackAwareModal as Modal } from '../../components/BackAwareModal'
import { FilamentSpoolIcon } from '../../components/FilamentSpoolIcon'
import { PrinterMapping } from '../../components/library/PrinterMapping'
import { NozzleMismatchAlert } from '../../components/library/NozzleMismatchAlert'
import { nozzleIssueEntriesWhere } from '../../lib/nozzleMismatch'
import { slicedNozzlesByFilament } from '../../lib/slicedNozzles'
import { PrinterPickerDialog } from '../../components/PrinterPickerDialog'
import { autoSelectedFilamentIds, buildAutoMatchSlots } from '../../lib/autoTrayMatch'
import { filamentBlacklistConsentSignature, findPrinterFilamentBlacklist, hasBlacklistProhibitions } from '../../lib/filamentBlacklist'
import { findPrinterLowFilamentSlots, printerSlotLabeller } from '../../lib/lowFilament'
import { FilamentBlacklistAlert } from '../../components/FilamentBlacklistAlert'
import { LowFilamentAlert } from '../../components/LowFilamentAlert'
import { PrintStartBlockedAlert } from '../../components/PrintStartBlockedAlert'
import { PrintTrayIssuesAlert } from '../../components/PrintTrayIssuesAlert'
import { findPrintStartBlocks } from '../../lib/printStartBlocks'
import { hasPrintTrayIssues, printTrayIssueEntry } from '../../lib/printTrayIssues'
import { RackPrintAdvisoriesAlert } from '../../components/RackPrintAdvisoriesAlert'
import { useSlotFilamentIdentityLookup } from '../../lib/slotFilamentIdentity'
import { formatList, trText, useTr } from '../../localization/i18n'
import { matchPrinterAspects, type PrinterAspectMatch } from './printerAspectMatch'
import { MatchChip } from './MatchChip'
import { plateTypeDisplayLabel } from '../../lib/slicingPresetMatching'

/** Printer name + its per-aspect match chips: rendered both inside each dropdown option and as the
 *  selected value, so the chosen printer (and how ready it is) is always visible on the closed picker. */
function PrinterMatchChips({ match }: { match: PrinterAspectMatch }) {
  return (
    <Stack direction="row" spacing={0.5} flexWrap="wrap" useFlexGap sx={{ justifyContent: { xs: 'flex-start', sm: 'flex-end' } }}>
      <MatchChip label={match.modelLabel} state={match.model} />
      <MatchChip label={match.nozzleLabel} state={match.nozzle} />
      <MatchChip label={match.plateLabel} state={match.plate} />
      <MatchChip label={match.materialLabel} state={match.material} icon={<FilamentSpoolIcon />} />
    </Stack>
  )
}

function PrinterOptionRow({ name, match }: { name: string; match: PrinterAspectMatch }) {
  return (
    // Stacked on a phone, where the chips beside the name leave only a few letters of it.
    <Stack
      direction={{ xs: 'column', sm: 'row' }}
      spacing={{ xs: 0.5, sm: 1 }}
      justifyContent="space-between"
      sx={{ width: '100%', minWidth: 0, alignItems: { xs: 'flex-start', sm: 'center' } }}
    >
      <Typography level="body-sm" noWrap sx={{ minWidth: 0, maxWidth: '100%' }}>{name}</Typography>
      <PrinterMatchChips match={match} />
    </Stack>
  )
}

/** Adapt the queue item's required filaments to the shape `PrinterMapping` renders. */
function toMappingFilaments(item: QueueItem): ThreeMfProjectFilament[] {
  return item.requiredFilaments.map((filament) => ({
    id: filament.id,
    filamentType: filament.filamentType,
    filamentName: filament.filamentName ?? null,
    color: filament.color,
    // The extruder binding snapshotted at add time: lets the slot picker and the
    // auto match keep a dual-nozzle filament on its own side.
    nozzleId: filament.nozzleId ?? null,
    chamberTemperature: null
  }))
}

function baseMapping(item: QueueItem): number[] {
  const maxId = item.requiredFilaments.reduce((max, filament) => Math.max(max, filament.id), 0)
  return new Array<number>(maxId).fill(-1)
}

export function QueueStartDialog({
  item,
  printers,
  statuses,
  allowTypeOnlyMatch,
  busy,
  onStart,
  onClose
}: {
  item: QueueItem
  printers: Printer[]
  statuses: Record<string, PrinterStatus>
  allowTypeOnlyMatch: boolean
  busy: boolean
  onStart: (
    printerId: string,
    amsMapping: number[],
    consents: { allowInsufficientFilament: boolean; allowBlacklistedFilament: boolean; allowPrinterModelMismatch: boolean }
  ) => void
  onClose: () => void
}) {
  const { tr } = useTr()
  const filaments = useMemo(() => toMappingFilaments(item), [item])
  // A single-nozzle file (by its recorded extruder count, else its model list) prints on the right
  // nozzle only of a dual-nozzle printer (`filament-print-nozzle.ts`), which this dialog can reach
  // through its printer-model override. Classified exactly as the server matcher does.
  const nozzleLayout = queueItemNozzleLayout(item)

  // Grams each required filament needs (from the slice), keyed by project filament id, so the slot picker
  // can show "how much is needed" and grade each slot's remaining quantity against it.
  const usedGramsById = useMemo(() => {
    const map = new Map<number, number>()
    for (const filament of item.requiredFilaments) {
      if (filament.usedGrams != null) map.set(filament.id, filament.usedGrams)
    }
    return map
  }, [item])

  // Connected, idle printers that satisfy the item's pinned target. A model mismatch stays visible so
  // a person can explicitly accept it; automated queue dispatch remains strictly model-compatible.
  const ranked = useMemo(() => printers
    .map((printer) => ({ printer, match: matchPrinterAspects(item, printer, statuses[printer.id], allowTypeOnlyMatch) }))
    .filter(({ printer, match }) => {
      if (!match.idle) return false
      if (item.target.kind === 'printer' && item.target.printerId && printer.id !== item.target.printerId) return false
      if (item.target.kind === 'model' && item.target.model && printer.model !== item.target.model) return false
      return true
    })
    .sort((left, right) => right.match.score - left.match.score), [printers, statuses, item, allowTypeOnlyMatch])

  // Auto-match the materials so a printer that already has them pre-fills every slot (and a partial
  // match pre-fills what it can); the user only picks the slots the match left at -1. The match is
  // nozzle-, refill-, and remaining-aware (tracked spool grams via the identity lookup).
  const resolveSlotFilament = useSlotFilamentIdentityLookup()
  const autoMappingFor = useMemo(() => {
    const cache = new Map<string, number[]>()
    return (printerId: string): number[] => {
      const cached = cache.get(printerId)
      if (cached) return cached
      const status = statuses[printerId]
      const printerModel = printers.find((printer) => printer.id === printerId)?.model
      const required = withPrintNozzleIds(item.requiredFilaments, nozzleLayout, printerModel)
      const mapping = status
        ? evaluateQueueMatch(required, buildAutoMatchSlots(printerId, status, resolveSlotFilament), {
          allowTypeOnlyMatch,
          autoRefillEnabled: status.amsSettings.autoRefill === true
        }).amsMapping
        : baseMapping(item)
      cache.set(printerId, mapping)
      return mapping
    }
  }, [statuses, item, allowTypeOnlyMatch, resolveSlotFilament, printers, nozzleLayout])

  const defaultPrinterId = ranked[0]?.printer.id ?? null
  const [picked, setPicked] = useState<string | null>(null)
  /** Explicit user picks only (per printer); `-1` rows fall back to the auto match via `mergeAmsMapping`. */
  const [edits, setEdits] = useState<Record<string, number[]>>({})
  const [printerPickerOpen, setPrinterPickerOpen] = useState(false)
  const [allowInsufficientFilament, setAllowInsufficientFilament] = useState(false)
  const [allowBlacklistedFilament, setAllowBlacklistedFilament] = useState(false)
  const [allowPrinterModelMismatch, setAllowPrinterModelMismatch] = useState(false)
  const selectedPrinterId = picked && ranked.some((entry) => entry.printer.id === picked) ? picked : defaultPrinterId

  const autoMapping = selectedPrinterId ? autoMappingFor(selectedPrinterId) : baseMapping(item)
  const explicitMapping = (selectedPrinterId ? edits[selectedPrinterId] : undefined) ?? []
  const mapping = mergeAmsMapping(explicitMapping, autoMapping) ?? baseMapping(item)
  const autoSelectedIds = autoSelectedFilamentIds(filaments, autoMapping, explicitMapping)
  const selectedPrinter = printers.find((printer) => printer.id === selectedPrinterId) ?? null
  const rightNozzleOnly = printsOnRightNozzleOnly(nozzleLayout, selectedPrinter?.model)
  const printerFilaments = withPrintNozzleIds(filaments, nozzleLayout, selectedPrinter?.model)
  const selectedEntry = ranked.find((entry) => entry.printer.id === selectedPrinterId) ?? null
  const hasPrinterModelMismatch = selectedEntry?.match.model === 'mismatch'
  const allMapped = item.requiredFilaments.every((filament) => (mapping[filament.id - 1] ?? -1) >= 0)

  /**
   * Mapped slots that will run out on the chosen printer. Unlike the queue's unattended sweep,
   * which allows a shortfall outright (nobody is there to answer), a person pressing Start here
   * gets the same confirmation as every other print dialog, and their answer rides the request.
   *
   * Plain, like `mapping` and `autoSelectedIds` above: `mapping` is rebuilt on every render, so a
   * `useMemo` keyed on it would recompute every render anyway while reading as though it did not.
   */
  const lowFilamentIssues = selectedPrinterId
    ? findPrinterLowFilamentSlots(
      selectedPrinterId,
      statuses[selectedPrinterId],
      printerFilaments,
      usedGramsById,
      mapping,
      resolveSlotFilament
    )
    : []
  const lowFilamentEntries = lowFilamentIssues.length > 0
    ? [{
      printerId: selectedPrinterId ?? '',
      printerName: null,
      issues: lowFilamentIssues,
      slotLabel: printerSlotLabeller(statuses[selectedPrinterId ?? ''])
    }]
    : []

  /** Advice about the hotends the selected rack printer would print this item with. */
  const rackAdvisoryEntries = selectedPrinter
    ? [{
      printerId: selectedPrinter.id,
      advisories: findRackPrintAdvisories({
        status: statuses[selectedPrinter.id],
        printerModel: selectedPrinter.model,
        plateFilaments: filaments,
        amsMapping: mapping
      })
    }]
    : []

  /** Chosen printers busy with a filament change or their rack; nothing starts on them until they are done. */
  const startBlocks = findPrintStartBlocks(selectedPrinter ? [selectedPrinter] : [], statuses)
  /** Chosen slots the selected printer does not have, or cannot print from; these stop the print. */
  const trayIssueEntries = selectedPrinter
    ? [printTrayIssueEntry({ printer: selectedPrinter, status: statuses[selectedPrinter.id], plateFilaments: item.requiredFilaments, amsMapping: mapping })]
    : []

  /** Nozzles of the selected printer that are known not to fit the file; the API refuses such a start. */
  const nozzleIssueEntries = selectedPrinter
    ? nozzleIssueEntriesWhere([[selectedPrinter.id, findPrintNozzleDiameterIssues({
      status: statuses[selectedPrinter.id],
      savedNozzleDiameters: selectedPrinter.currentNozzleDiameters,
      plateFilaments: withPrintNozzleIds(item.requiredFilaments, nozzleLayout, selectedPrinter.model),
      plateNozzleSizes: item.nozzleDiameters,
      amsMapping: mapping
    })]], (issue) => issue.selectedDiameter !== null)
    : []

  /**
   * Materials Bambu forbids on the selected printer. Without this the queue could only ever answer
   * a prohibited material with a 409 telling the user to confirm in a dialog that had no such
   * checkbox. Plain rather than memoised, for the same reason as `lowFilamentIssues` above.
   */
  const blacklistEntries = selectedPrinterId
    ? [findPrinterFilamentBlacklist(
      selectedPrinterId,
      printers.find((entry) => entry.id === selectedPrinterId)?.model ?? 'unknown',
      statuses[selectedPrinterId],
      mapping,
      filaments.map((filament) => filament.id),
      undefined, undefined, resolveSlotFilament
    )].filter((entry): entry is NonNullable<typeof entry> => entry != null)
    : []

  // Consent belongs to the exact hardware prohibition the user saw. A printer or tray change can
  // produce a different prohibition, so it must require a fresh acknowledgement just as the
  // library and printer-storage dialogs do.
  const blacklistSignature = filamentBlacklistConsentSignature(blacklistEntries)

  useEffect(() => {
    setAllowBlacklistedFilament(false)
  }, [blacklistSignature])

  useEffect(() => {
    setAllowPrinterModelMismatch(false)
  }, [selectedPrinterId])

  const handleMappingChange = (filamentId: number, tray: number) => {
    if (!selectedPrinterId) return
    setEdits((prev) => {
      const next = [...(prev[selectedPrinterId] ?? baseMapping(item))]
      while (next.length <= filamentId - 1) next.push(-1)
      next[filamentId - 1] = tray
      return { ...prev, [selectedPrinterId]: next }
    })
  }

  const printedName = item.label ?? item.fileName.replace(/\.(gcode\.3mf|gcode|3mf)$/i, '')

  return (
    <Modal open onClose={onClose}>
      <ModalDialog sx={{ maxWidth: 520, width: '100%' }}>
        <ModalClose />
        <DialogTitle>{tr('queue.start.title', { name: printedName })}</DialogTitle>
        <DialogContent>
          <Stack spacing={1.5}>
            {ranked.length === 0 ? (
              <Alert color="warning" variant="soft">
                {tr('queue.start.no-printer')}
              </Alert>
            ) : (
              <>
                {/* Plain facts about the print; the printer dropdown above shows which printers satisfy them. */}
                {item.compatibleModels.length > 0 || item.nozzleDiameters.length > 0 || item.plateType || item.requiredFilaments.length > 0 ? (
                  <Stack direction="row" spacing={0.5} alignItems="center" flexWrap="wrap" useFlexGap>
                    {item.compatibleModels.length > 0 ? <MatchChip label={item.compatibleModels.join('/')} state="info" /> : null}
                    {item.nozzleDiameters.length > 0 ? <MatchChip label={`${item.nozzleDiameters.join('/')} mm`} state="info" /> : null}
                    {item.plateType ? <MatchChip label={plateTypeDisplayLabel(item.plateType)} state="info" /> : null}
                    {item.requiredFilaments.length > 0 ? <MatchChip label={tr('queue.start.material-count', { count: item.requiredFilaments.length })} state="info" icon={<FilamentSpoolIcon />} /> : null}
                  </Stack>
                ) : null}

                <FormControl size="sm">
                  <FormLabel>{tr('queue.start.printer-label')}</FormLabel>
                  {/* The shared picker rather than a local dropdown: a farm needs search, a model
                      filter and paging, and this is the same control the slice settings use. The
                      readiness chips ride its per-row `meta`, and the ranking its `rank`. */}
                  <Button
                    type="button"
                    variant="outlined"
                    color="neutral"
                    onClick={() => setPrinterPickerOpen(true)}
                    sx={{ justifyContent: 'flex-start', minHeight: 36, py: 0.5, fontWeight: 'normal' }}
                  >
                    {selectedEntry
                      ? <PrinterOptionRow name={selectedEntry.printer.name} match={selectedEntry.match} />
                      : tr('queue.start.choose-printer')}
                  </Button>
                </FormControl>
                {printerPickerOpen && (
                  <PrinterPickerDialog
                    open
                    title={tr('queue.start.picker-title')}
                    entries={ranked.map(({ printer, match }, index) => ({
                      printer,
                      rank: index,
                      // The picker itself renders each machine's stage + hardware chips (model,
                      // nozzle, plate), so restating them here would print every label twice per
                      // row. Meta keeps what is queue-specific: the material-readiness count,
                      // plus a match chip only for an aspect that needs attention. The collapsed
                      // button row (PrinterOptionRow) keeps the full set, no hardware chips there.
                      meta: (
                        <>
                          {match.nozzle !== 'match' && <MatchChip label={match.nozzleLabel} state={match.nozzle} />}
                          {match.plate !== 'match' && <MatchChip label={match.plateLabel} state={match.plate} />}
                          <MatchChip label={match.materialLabel} state={match.material} icon={<FilamentSpoolIcon />} />
                        </>
                      )
                    }))}
                    selectedPrinterId={selectedPrinterId}
                    onSelect={(printer) => { if (printer) setPicked(printer.id) }}
                    onClose={() => setPrinterPickerOpen(false)}
                  />
                )}

                {filaments.length > 0 && selectedPrinter ? (
                  <>
                    <Typography level="body-xs" textColor="text.tertiary">
                      {tr('queue.start.assign-slots')}
                    </Typography>
                    <PrinterMapping
                      printer={selectedPrinter}
                      status={selectedPrinterId ? statuses[selectedPrinterId] : undefined}
                      filaments={printerFilaments}
                      notice={rightNozzleOnly ? trText(singleNozzleFileRightNozzleMessage()) : null}
                      usedGramsById={usedGramsById}
                      mapping={mapping}
                      issues={EMPTY_ISSUES}
                      slicedNozzles={slicedNozzlesByFilament(item.requiredFilaments, item.nozzleDiameters)}
                      autoSelectedFilamentIds={autoSelectedIds}
                      onChange={handleMappingChange}
                    />
                    <PrintStartBlockedAlert blocks={startBlocks} />
                    <PrintTrayIssuesAlert entries={trayIssueEntries} />
                    <RackPrintAdvisoriesAlert entries={rackAdvisoryEntries} />
                    <LowFilamentAlert
                      entries={lowFilamentEntries}
                      confirmed={allowInsufficientFilament}
                      onConfirmedChange={setAllowInsufficientFilament}
                    />
                    <FilamentBlacklistAlert
                      entries={blacklistEntries}
                      confirmed={allowBlacklistedFilament}
                      onConfirmedChange={setAllowBlacklistedFilament}
                    />
                  </>
                ) : (
                  <Typography level="body-xs" textColor="text.tertiary">
                    {tr('queue.start.no-materials')}
                  </Typography>
                )}
                <NozzleMismatchAlert entries={nozzleIssueEntries} printers={printers} statuses={statuses} />
                {hasPrinterModelMismatch ? (
                  <Alert color="warning" variant="soft">
                    <Stack spacing={1}>
                      <Typography level="body-sm">
                        {tr('queue.start.model-mismatch', { models: formatList(item.compatibleModels), model: selectedPrinter?.model ?? '' })}
                      </Typography>
                      <Checkbox
                        label={tr('queue.start.print-anyway')}
                        checked={allowPrinterModelMismatch}
                        onChange={(event) => setAllowPrinterModelMismatch(event.target.checked)}
                      />
                    </Stack>
                  </Alert>
                ) : null}
              </>
            )}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button variant="plain" color="neutral" onClick={onClose}>{tr('common.cancel')}</Button>
          <Button
            color="primary"
            loading={busy}
            disabled={
              !selectedPrinterId
              || !allMapped
              || startBlocks.length > 0
              || hasPrintTrayIssues(trayIssueEntries)
              || nozzleIssueEntries.length > 0
              || busy
              || (lowFilamentEntries.length > 0 && !allowInsufficientFilament)
              || (hasBlacklistProhibitions(blacklistEntries) && !allowBlacklistedFilament)
              || (hasPrinterModelMismatch && !allowPrinterModelMismatch)
            }
            onClick={() => {
              if (selectedPrinterId) {
                onStart(selectedPrinterId, mapping, {
                  allowInsufficientFilament,
                  allowBlacklistedFilament,
                  allowPrinterModelMismatch
                })
              }
            }}
          >
            {tr('queue.start.start-print')}
          </Button>
        </DialogActions>
      </ModalDialog>
    </Modal>
  )
}

const EMPTY_ISSUES: never[] = []
