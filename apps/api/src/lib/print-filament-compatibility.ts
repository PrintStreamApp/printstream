/**
 * Library-print compatibility guard.
 *
 * Compares the sliced filament requirements for a selected 3MF plate with
 * the trays the user mapped in the print dialog. The API uses this as a
 * final safety net so stale browser state or third-party clients cannot
 * silently dispatch obvious material mismatches.
 */
import {
  amsSlotLabelText,
  amsTrayIndex,
  printerExternalSpoolLabelText,
  blacklistProhibitions,
  checkPrinterFilamentBlacklist,
  effectiveAmsNozzleId,
  filamentBlacklistRefusalMessage,
  fileNozzleLayout,
  findFilamentCompatibilityIssues,
  filamentTrackSwitchMismatch,
  filamentTrackSwitchMismatchMessage,
  findLowFilamentSlots,
  formatNozzleLabel,
  loadedSlotsFromStatus,
  trayIndexToAmsSlot,
  lowFilamentIssueSentence,
  queueRequiredFilamentFromPlate,
  isPlateTypeCompatible,
  isPrinterModelCompatible,
  printsOnRightNozzleOnly,
  resolveFilamentPrintNozzleId,
  singleNozzleFileRightNozzleMessage,
  trayBreaksRightNozzleRule,
  trayCanSatisfyRequirement,
  type FilamentCompatibilityIssue,
  type PrinterNozzleDiameterSelection,
  type PrinterModel,
  type SlotMaterialIdentity,
  type PrinterStatus,
  text,
  type LocalizedText,
  chainTexts
} from '@printstream/shared'
import { conflict, HttpError } from './http-error.js'
import { printNozzleRefusal, printStartNeeds, printTrayRefusal, type PrintStartNeeds } from './print-start-checks.js'
import { slotFilamentResolvers } from './slot-filament-registry.js'
import type { ThreeMfIndex } from './three-mf.js'

/**
 * The low-filament refusal, as its own type.
 *
 * Named so a caller that is REPORTING rather than starting (the queue's "Check" dry run) can tell
 * this apart from a genuine blocker and downgrade it to an advisory. It is the one guard here that
 * a person is routinely offered as a confirmation, so "would fail" is the wrong word for it, while
 * saying nothing makes the check silent about the thing it was pressed for.
 *
 * Same status and message as any other conflict; only the name is new.
 */
export class InsufficientFilamentError extends HttpError {
  constructor(message: string | LocalizedText) {
    super(409, message)
    this.name = 'InsufficientFilamentError'
  }
}

interface LibraryPrintCompatibilityIndexInput {
  /** Required so the low-filament guard can read the same tracked grams the dialog graded with. */
  workspaceId: string
  printerId: string
  plate: number
  printerModel: PrinterModel
  printerStatus: PrinterStatus | undefined
  amsMapping?: number[]
  allowIncompatibleFilament?: boolean
  allowPlateTypeMismatch?: boolean
  allowPrinterModelMismatch?: boolean
  allowFilamentTrackSwitchMismatch?: boolean
  allowInsufficientFilament?: boolean
  allowBlacklistedFilament?: boolean
  currentPlateType?: string | null
  currentNozzleDiameters?: PrinterNozzleDiameterSelection[]
}

interface AutomaticPrintCompatibilityInput {
  /** Required so the low-filament guard can read the same tracked grams the dialog graded with. */
  workspaceId: string
  printerId: string
  index: ThreeMfIndex | null
  plate: number
  printerModel: PrinterModel
  printerStatus: PrinterStatus | undefined
  useAms: boolean
  amsMapping?: number[]
  allowIncompatibleFilament?: boolean
  allowPrinterModelMismatch?: boolean
  allowFilamentTrackSwitchMismatch?: boolean
  allowInsufficientFilament?: boolean
  allowBlacklistedFilament?: boolean
}

interface AutomaticCompatibilityIssue {
  filamentId: number
  filamentType: string | null
  filamentName: string | null
  nozzleId: number | null
}

export async function assertLibraryPrintCompatibilityForIndex(
  index: ThreeMfIndex,
  input: LibraryPrintCompatibilityIndexInput
): Promise<void> {
  assertCompatiblePrinterModel(index.compatiblePrinterModels, input.printerModel, input.allowPrinterModelMismatch)
  assertPrintTraysUsable(index, { ...input, isProject: true })
  assertSingleNozzleFileUsesRightNozzle(index, input)
  assertPrinterHardwareCompatibility(index, input)
  // Before the `allowIncompatibleFilament` early return, for the same reason the Track Switch
  // check is: that flag consents to WHICH materials the trays hold, and "enough of it is left"
  // is a separate judgement the dialog asks separately.
  await assertSufficientFilament(index, input)
  await assertFilamentBlacklist(index, input)
  const issues = getLibraryPrintCompatibilityIssues(index, input)
  // Nozzle-mismatch issues are overridable too: the tray→nozzle binding comes
  // from status parsing that can be wrong (H2D AMS/nozzle parsing is unverified
  // against live hardware), so a confirmed `allowIncompatibleFilament` must be
  // able to dispatch a physically-correct setup the parser misreads.
  if (input.allowIncompatibleFilament || issues.length === 0) return
  throw conflict(formatCompatibilityMessage(issues))
}

export async function assertAutomaticPrintCompatibility(
  input: AutomaticPrintCompatibilityInput
): Promise<void> {
  assertCompatiblePrinterModel(
    input.index?.compatiblePrinterModels ?? [],
    input.printerModel,
    input.allowPrinterModelMismatch
  )
  // Every caller prints a project: a .3mf on the printer's storage, or the X1's own calibration.
  assertPrintTraysUsable(input.index, { ...input, isProject: true })
  // Printing a .3mf already sitting on the printer's storage still has to agree with the machine
  // about the switch: BambuStudio checks its SD-card path the same way (`slicing_with_fila_switch`
  // reads the plate data under `FROM_SDCARD_VIEW`). Skipped when there is no index to read it from.
  //
  // BEFORE the `allowIncompatibleFilament` early return, not after: that flag consents to the TRAY
  // assignments, and letting it also wave through "sliced for a different class of machine" would
  // make one checkbox grant two unrelated permissions.
  if (input.index) assertSingleNozzleFileUsesRightNozzle(input.index, input)
  if (input.index) assertFilamentTrackSwitchMatch(input.index, input)
  if (input.index) await assertSufficientFilament(input.index, input)
  // Runs with or without an index: the rules grade the MATERIAL IN THE TRAY against the machine,
  // so they have something to say even when we cannot read what the file wants.
  await assertFilamentBlacklist(input.index, input)
  if (input.allowIncompatibleFilament) return
  const issues = getAutomaticPrintCompatibilityIssues(input)
  if (issues.length === 0) return
  throw conflict(formatAutomaticCompatibilityMessage(issues))
}

function getLibraryPrintCompatibilityIssues(
  index: ThreeMfIndex,
  input: LibraryPrintCompatibilityIndexInput
): FilamentCompatibilityIssue[] {
  if (!input.printerStatus || !input.amsMapping || input.amsMapping.length === 0) return []

  const plate = index.plates.find((entry) => entry.index === input.plate) ?? index.plates[0]
  if (!plate) return []

  const trayByMappingValue = buildTrayLookup(input.printerStatus)
  const selectedTrays = new Map<number, LookupTray>()
  for (const filament of plate.filaments) {
    const mappingValue = input.amsMapping[filament.id - 1]
    if (typeof mappingValue !== 'number' || !Number.isInteger(mappingValue) || mappingValue < 0) continue
    const tray = trayByMappingValue.get(mappingValue)
    if (!tray) continue
    selectedTrays.set(filament.id, tray)
  }

  return findFilamentCompatibilityIssues(
    plate.filaments.map((filament) => ({
      filamentId: filament.id,
      filamentType: filament.filamentType,
      filamentName: filament.filamentName,
      nozzleId: filament.nozzleId
    })),
    selectedTrays
  )
}

function assertPrinterHardwareCompatibility(
  index: ThreeMfIndex,
  input: LibraryPrintCompatibilityIndexInput
): void {
  const plate = index.plates.find((entry) => entry.index === input.plate) ?? index.plates[0]
  if (!plate) return

  assertFilamentTrackSwitchMatch(index, input)

  if (plate.plateType && !input.allowPlateTypeMismatch) {
    if (!input.currentPlateType) {
      throw conflict(text('error.print.plate-was-sliced-choose-printer', { plateType: plate.plateType }))
    }
    if (!isPlateTypeCompatible(plate.plateType, input.currentPlateType)) {
      throw conflict(text('error.print.plate-was-sliced-but-current', { plateType: plate.plateType, currentPlateType: input.currentPlateType }))
    }
  }

  const nozzleRefusal = printNozzleRefusal(libraryStartNeeds(index, input), input.printerStatus)
  if (nozzleRefusal) throw conflict(nozzleRefusal)
}

/** What this library print needs of the printer, in the shape the start checks share. */
function libraryStartNeeds(index: ThreeMfIndex, input: LibraryPrintCompatibilityIndexInput): PrintStartNeeds {
  return printStartNeeds({
    printerModel: input.printerModel,
    index,
    plate: input.plate,
    amsMapping: input.amsMapping,
    isProject: true,
    savedNozzleDiameters: input.currentNozzleDiameters
  })
}

/**
 * Refuses a print whose chosen slots the printer does not have, or on a nozzle rack a used filament
 * with no slot or a slot with no hotend. NOT OVERRIDABLE, and the only check a plain G-code file gets:
 * it names no filaments, but the slots sent with it must still exist.
 *
 * @param index The parsed project, or null when the file is not one or could not be read.
 */
export function assertPrintTraysUsable(
  index: ThreeMfIndex | null,
  input: Pick<LibraryPrintCompatibilityIndexInput, 'plate' | 'printerModel' | 'printerStatus' | 'amsMapping'> & { isProject: boolean }
): void {
  const refusal = printTrayRefusal(printStartNeeds({ ...input, index, gradeNozzles: false }), input.printerStatus)
  if (refusal) throw conflict(refusal)
}

/**
 * A file sliced for a Filament Track Switch machine should print on one, and vice versa: the two
 * cases group filaments across the extruders differently and the baked tool changes assume one.
 *
 * OVERRIDABLE via `allowFilamentTrackSwitchMismatch`, which is a deliberate divergence from
 * BambuStudio. Studio refuses this outright, but only when the printer sets
 * `is_support_check_track_switch_match_slice_printer`, a capability flag we do not parse and
 * cannot verify without FTS firmware. Without it, a hard block would make every file sliced before
 * a switch was fitted un-printable on that machine, all at once, with re-slicing the only way out.
 * So we surface it and let the user proceed, the same posture as the tray/nozzle checks.
 *
 * The override is its OWN flag rather than `allowIncompatibleFilament`: that one means "the trays I
 * picked are right", which is not the same judgement as "this file was sliced for a different
 * machine and I accept that". The dialogs ask the two questions separately.
 *
 * What counts as a mismatch is decided by the shared `filamentTrackSwitchMismatch`, the same
 * function the print dialogs warn from, so a dispatch can never be refused by a check the dialog
 * never showed.
 */
function assertFilamentTrackSwitchMatch(
  index: ThreeMfIndex,
  input: Pick<LibraryPrintCompatibilityIndexInput, 'printerStatus' | 'allowFilamentTrackSwitchMismatch'>
): void {
  if (input.allowFilamentTrackSwitchMismatch) return
  const mismatch = filamentTrackSwitchMismatch(index.slicedWithFilamentTrackSwitch, input.printerStatus)
  if (!mismatch) return
  throw conflict(filamentTrackSwitchMismatchMessage(mismatch.printerHasSwitch))
}

/**
 * A file sliced for a single-nozzle printer prints on the RIGHT nozzle of a dual-nozzle printer,
 * whatever tray it is mapped to (see `filament-print-nozzle.ts`), so a tray feeding the left nozzle
 * would leave the print running with no filament. NOT OVERRIDABLE: neither
 * `allowIncompatibleFilament` (which is about the material in a tray, and also covers bindings the
 * status parser may misread) nor `allowPrinterModelMismatch` makes that pairing print. That is why
 * it runs before every consent-gated check and is called by both guards.
 *
 * Only a tray whose nozzle is KNOWN to be the left one is refused; an unbound tray (a Track Switch
 * unit, wiring not yet reported) stays allowed, as it does in the picker. A file whose layout is
 * unknown (no project settings, no model list) is not restricted.
 */
function assertSingleNozzleFileUsesRightNozzle(
  index: ThreeMfIndex,
  input: Pick<LibraryPrintCompatibilityIndexInput, 'plate' | 'printerModel' | 'printerStatus' | 'amsMapping'>
): void {
  if (!input.printerStatus || !input.amsMapping || input.amsMapping.length === 0) return
  if (!printsOnRightNozzleOnly(fileNozzleLayout(index), input.printerModel)) return

  const plate = index.plates.find((entry) => entry.index === input.plate) ?? index.plates[0]
  if (!plate) return

  const trays = buildTrayLookup(input.printerStatus)
  const breaksRule = plate.filaments.some((filament) => {
    const mappingValue = input.amsMapping?.[filament.id - 1]
    if (typeof mappingValue !== 'number' || mappingValue < 0) return false
    return trayBreaksRightNozzleRule(trays.get(mappingValue)?.nozzleId)
  })
  if (breaksRule) throw conflict(singleNozzleFileRightNozzleMessage())
}

/**
 * A material Bambu forbids on this hardware. OVERRIDABLE via `allowBlacklistedFilament`.
 *
 * These are the rules BambuStudio keeps in `filaments_blacklist.json` and runs both on AMS slot
 * confirm and in its pre-print gauntlet: TPU through an AMS, abrasives through an E3D high-flow
 * nozzle, Bambu PET-CF in an AMS, and so on. They protect the PRINTER rather than the print, which
 * is why they are checked separately from everything above and consented to separately.
 *
 * Only PROHIBITIONS reach here. The rule set is two-severity and its warnings ("cold pull before
 * printing TPU") are advice with nothing to refuse: the dialog shows them, dispatch ignores them.
 * Refusing on a warning would ground a large fraction of ordinary TPU and CF prints.
 *
 * BambuStudio blocks a prohibition outright with no override. We diverge, deliberately, for the
 * reason recorded on the flag: half the rules key on nozzle flow and diameter that we decode from
 * a type code, and that decode is unverified against some live hardware. A misread nozzle would
 * make a physically-correct setup un-printable with re-slicing no help at all. Same posture as the
 * tray, plate and Track Switch checks above.
 *
 * What counts as prohibited comes from the shared `checkPrinterFilamentBlacklist`, and each
 * sentence from the shared rule text, the same two the print dialogs warn from, so a dispatch can
 * never be refused by a check the dialog never showed.
 */
async function assertFilamentBlacklist(
  index: ThreeMfIndex | null,
  input: Pick<
    LibraryPrintCompatibilityIndexInput,
    'plate' | 'printerModel' | 'printerStatus' | 'amsMapping' | 'allowBlacklistedFilament' | 'workspaceId' | 'printerId'
  >
): Promise<void> {
  if (input.allowBlacklistedFilament || !input.printerStatus) return
  // No mapping means nothing to grade. The dialogs grade the trays they mapped, so an unmapped
  // dispatch (an override-less history re-print, a calibration pinned to the external spool) must
  // not be refused over whatever else happens to be loaded.
  if (!input.amsMapping || input.amsMapping.length === 0) return
  const plate = index?.plates.find((entry) => entry.index === input.plate)
  const inventoryIdentities = new Map<number, SlotMaterialIdentity>()
  const usedIds = plate ? new Set(plate.filaments.map((filament) => filament.id)) : null
  for (const [index, trayIndex] of input.amsMapping.entries()) {
    if (usedIds && !usedIds.has(index + 1)) continue
    if (inventoryIdentities.has(trayIndex)) continue
    const ref = trayIndexToAmsSlot(trayIndex)
    if (!ref) continue
    // A failed inventory read must not silently remove a hardware prohibition.
    const identity = await slotFilamentResolvers.resolveInventory({
      workspaceId: input.workspaceId, printerId: input.printerId, ...ref
    }, true)
    if (identity?.filamentType) inventoryIdentities.set(trayIndex, { ...identity, filamentType: identity.filamentType })
  }
  const entries = checkPrinterFilamentBlacklist({
    inventoryIdentities,
    printerModel: input.printerModel,
    status: input.printerStatus,
    amsMapping: input.amsMapping,
    plateFilamentIds: plate?.filaments.map((filament) => filament.id),
    supportFilamentIds: index?.supportFilamentIds
  }).filter((entry) => blacklistProhibitions(entry.findings).length > 0)
  if (entries.length === 0) return

  const trays = buildTrayLookup(input.printerStatus)
  throw conflict(filamentBlacklistRefusalMessage(entries.map((entry) => ({
    slotLabel: trays.get(entry.trayIndex)?.label ?? entry.fallbackLabel,
    findings: entry.findings
  }))))
}

/**
 * A print whose mapped slots run out mid-job. OVERRIDABLE via `allowInsufficientFilament`.
 *
 * Overridable and not a hard block because every input is an estimate: the printer reports a
 * percent, only for RFID spools, against an assumed 1kg reel. Refusing outright would ground
 * prints that are perfectly fine, to prevent something the printer already handles by pausing.
 *
 * What counts as too little comes from the shared `findLowFilamentSlots`, and each sentence from
 * the shared `lowFilamentIssueSentence`, the same two the print dialog warns from, so a dispatch
 * can never be refused by a check the dialog never showed.
 *
 * Holding that promise means grading the SAME NUMBERS, not merely running the same function. The
 * browser attaches filament-manager's tracked grams to each slot before grading, and
 * `knownRemainGrams` REPLACES the printer's percent estimate with them rather than taking the
 * lower of the two, so a tray the printer calls half empty can genuinely hold plenty (a 5kg
 * spool, or a hand-weighed figure on a manually tracked one). Grading without those grams was
 * therefore not a subset of the dialog's signals but a different, sometimes STRICTER answer, and
 * it refused prints whose dialog raised no warning and offered no confirmation to tick.
 *
 * So the tracked figure is read back through the plugin seam before refusing. Only for trays this
 * is about to reject: the resolver is a per-slot database read, and a print with nothing flagged
 * must not pay for it.
 */
async function assertSufficientFilament(
  index: ThreeMfIndex,
  input: Pick<
    LibraryPrintCompatibilityIndexInput,
    'plate' | 'printerStatus' | 'amsMapping' | 'allowInsufficientFilament' | 'workspaceId' | 'printerId'
  >
): Promise<void> {
  if (input.allowInsufficientFilament || !input.printerStatus) return
  // No fallback to plate 1: grading a plate the caller did not ask about refuses the
  // print over filament the dialog never showed.
  const plate = index.plates.find((entry) => entry.index === input.plate)
  if (!plate) return

  const required = plate.filaments.map(queueRequiredFilamentFromPlate)
  const autoRefillEnabled = input.printerStatus.amsSettings?.autoRefill === true
  const slots = loadedSlotsFromStatus(input.printerStatus)
  const issues = findLowFilamentSlots({ required, slots, amsMapping: input.amsMapping, autoRefillEnabled })
  if (issues.length === 0) return

  const tracked = await loadTrackedSlotGrams(input.workspaceId, input.printerId, issues.map((issue) => issue.trayIndex))
  if (tracked.size > 0) {
    const regraded = findLowFilamentSlots({
      required,
      slots: slots.map((slot) => tracked.has(slot.trayIndex)
        ? { ...slot, remainingGrams: tracked.get(slot.trayIndex) }
        : slot),
      amsMapping: input.amsMapping,
      autoRefillEnabled
    })
    if (regraded.length === 0) return
    issues.splice(0, issues.length, ...regraded)
  }

  const trays = buildTrayLookup(input.printerStatus)
  const details = issues.map((issue) =>
    lowFilamentIssueSentence(issue, trays.get(issue.trayIndex)?.label ?? text('filament.low-slot.selected-tray')))
  throw new InsufficientFilamentError(chainTexts('common.join.sentence', [
    text('error.print.insufficient-filament.intro'),
    ...details,
    text('error.print.insufficient-filament.advice')
  ]))
}

/**
 * Tracked grams for the given tray indexes, from whichever plugin owns spool inventory.
 *
 * Best-effort by design: with no resolver registered (filament-manager absent or disabled)
 * the map is empty and grading falls back to the printer's percent, which is exactly what
 * the browser does in the same situation.
 */
async function loadTrackedSlotGrams(
  workspaceId: string,
  printerId: string,
  trayIndexes: readonly number[]
): Promise<Map<number, number>> {
  const tracked = new Map<number, number>()
  if (slotFilamentResolvers.size() === 0) return tracked

  for (const trayIndex of new Set(trayIndexes)) {
    const ref = trayIndexToAmsSlot(trayIndex)
    if (!ref) continue
    const identity = await slotFilamentResolvers.resolve({ workspaceId, printerId, amsId: ref.amsId, slotId: ref.slotId })
    if (identity?.remainingGrams != null) tracked.set(trayIndex, identity.remainingGrams)
  }
  return tracked
}

/**
 * One tray the printer reports, as the guard names it in refusals. `external` marks the
 * external spool holders, so a non-AMS print can be checked against them without reading the label.
 */
interface LookupTray {
  filamentType: string | null
  label: LocalizedText
  nozzleId: number | null
  external: boolean
}

/**
 * Every tray the printer reports, by its mapping value. An AMS unit's nozzle is its EFFECTIVE
 * binding (`effectiveAmsNozzleId`), the one the pickers and the queue matcher use: a unit behind a
 * Filament Track Switch feeds either nozzle, even when the status still carries the left binding
 * it reported before the switch was fitted, so no check here can refuse a tray the picker offered.
 */
function buildTrayLookup(status: PrinterStatus): Map<number, LookupTray> {
  const trays = new Map<number, LookupTray>()

  for (const spool of status.externalSpools) {
    trays.set(spool.amsId, {
      filamentType: spool.filamentType,
      label: printerExternalSpoolLabelText(status, spool.amsId),
      nozzleId: spool.nozzleId,
      external: true
    })
  }

  for (const unit of status.ams) {
    for (const slot of unit.slots) {
      trays.set(amsTrayIndex(unit.type, unit.unitId, slot.slot), {
        filamentType: slot.filamentType,
        label: amsSlotLabelText(unit.unitId, slot.slot),
        nozzleId: effectiveAmsNozzleId(unit),
        external: false
      })
    }
  }

  return trays
}

function getAutomaticPrintCompatibilityIssues(
  input: AutomaticPrintCompatibilityInput
): AutomaticCompatibilityIssue[] {
  if (!input.index || !input.printerStatus) return []
  const plate = input.index.plates.find((entry) => entry.index === input.plate) ?? input.index.plates[0]
  if (!plate) return []

  const trayLookup = buildTrayLookup(input.printerStatus)
  const selectedTrays = new Map<number, LookupTray>()

  if (input.amsMapping && input.amsMapping.length > 0) {
    for (const filament of plate.filaments) {
      const mappingValue = input.amsMapping[filament.id - 1]
      if (typeof mappingValue !== 'number' || !Number.isInteger(mappingValue) || mappingValue < 0) continue
      const tray = trayLookup.get(mappingValue)
      if (!tray) continue
      selectedTrays.set(filament.id, tray)
    }

    return findFilamentCompatibilityIssues(
      plate.filaments.map((filament) => ({
        filamentId: filament.id,
        filamentType: filament.filamentType,
        filamentName: filament.filamentName,
        nozzleId: filament.nozzleId
      })),
      selectedTrays
    ).map((issue) => ({
      filamentId: issue.filamentId,
      filamentType: issue.requiredFilamentType,
      filamentName: issue.requiredFilamentName,
      nozzleId: issue.nozzleId
    }))
  }

  const trays = Array.from(trayLookup.values()).filter((tray) =>
    input.useAms ? true : tray.external
  )

  // With no mapping the printer picks the tray itself, so a single-nozzle file on a dual-nozzle
  // printer needs a matching tray on the RIGHT side; a left-side match would not feed it.
  const layout = fileNozzleLayout(input.index)
  return plate.filaments
    .map((filament) => ({
      filamentId: filament.id,
      filamentType: filament.filamentType,
      filamentName: filament.filamentName,
      nozzleId: resolveFilamentPrintNozzleId(filament.nozzleId, layout, input.printerModel)
    }))
    .filter((requirement) => !trays.some((tray) => trayCanSatisfyRequirement(requirement, tray)))
}

/** What the refusal calls a filament: its name, else its type, else its number in the file. */
function filamentSubject(name: string | null | undefined, type: string | null | undefined, filamentId: number | string): string | LocalizedText {
  return name ?? type ?? text('error.print.filament-number', { id: filamentId })
}

function formatCompatibilityMessage(issues: FilamentCompatibilityIssue[]): LocalizedText {
  const details = issues.map((issue) => {
    const subject = filamentSubject(issue.requiredFilamentName, issue.requiredFilamentType, issue.filamentId)
    const trayLabel = issue.trayLabel ?? text('error.print.selected-tray')
    const typePart = issue.typeMismatch
      ? text('error.print.issue-type-mismatch', {
          required: issue.requiredFilamentType ?? text('error.print.sliced-material'),
          tray: trayLabel,
          loaded: issue.selectedFilamentType ?? text('error.print.unknown-material')
        })
      : null
    const nozzlePart = issue.nozzleMismatch
      ? text('error.print.issue-nozzle-mismatch', {
          tray: trayLabel,
          trayNozzle: formatNozzleLabel(issue.trayNozzleId, 'long') ?? text('error.print.wrong-nozzle'),
          nozzle: formatNozzleLabel(issue.nozzleId, 'long') ?? text('error.print.other-nozzle')
        })
      : null

    // One sentence shape per case, so a translation can order the parts its own way.
    if (typePart && nozzlePart) return text('error.print.issue-two-problems', { subject, first: typePart, second: nozzlePart })
    if (typePart ?? nozzlePart) return text('error.print.issue-one-problem', { subject, problem: (typePart ?? nozzlePart)! })
    return text('error.print.issue-no-problem', { subject })
  })

  return text('error.print.tray-assignments-incompatible', { details: chainTexts('common.join.bar', details as [LocalizedText, ...LocalizedText[]]) })
}

function formatAutomaticCompatibilityMessage(issues: AutomaticCompatibilityIssue[]): LocalizedText {
  const details = issues.map((issue) => {
    const subject = filamentSubject(issue.filamentName, issue.filamentType, issue.filamentId)
    const nozzle = formatNozzleLabel(issue.nozzleId, 'long')
    return nozzle
      ? text('error.print.no-compatible-tray-for-nozzle', { subject, nozzle })
      : text('error.print.no-compatible-tray', { subject })
  })
  return text('error.print.no-compatible-loaded-trays', { details: chainTexts('common.join.bar', details as [LocalizedText, ...LocalizedText[]]) })
}

function assertCompatiblePrinterModel(
  compatibleModels: readonly PrinterModel[],
  printerModel: PrinterModel,
  allowPrinterModelMismatch = false
): void {
  if (allowPrinterModelMismatch || isPrinterModelCompatible(compatibleModels, printerModel)) return
  if (compatibleModels.length === 0) return
  throw conflict(
    text('error.print.file-only-compatible-was-not', { compatibleModels: compatibleModels.join(', '), printerModel })
  )
}
