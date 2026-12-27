/**
 * Status observer: keeps the spool library in sync with what the AMS reports.
 *
 * On each changed printer status it:
 * - auto-adds RFID-tagged Bambu spools not yet in the library (when the
 *   per-workspace `autoAddBambuSpools` setting is on), unless the user assigned a matching
 *   hand-entered spool to that very slot, which then takes the tag (`tag-adoption.ts`); a tag whose
 *   first read is unfinished is left for a later frame (`FIRST_READ_GRACE_MS`),
 * - re-associates a known spool (matched by `bambuUuid`) with its current slot,
 * - syncs `remainingGrams` from the printer's reported remain% for
 *   printer-tracked spools (the Bambu half of the hybrid tracking model),
 * - clears the slot association of RFID spools that are no longer present, and
 *   manual spools displaced by an observed RFID spool at the same location.
 *
 * Manual, non-RFID assignments survive empty/unreadable trays: the AMS cannot
 * identify those spools. A readable RFID tag at their location proves replacement,
 * even when auto-add is off. Otherwise duplicate loaded rows let the web's
 * location lookup keep returning the old custom identity and colour.
 * Cleanup uses the status receipt time, not its eventual processing time, so
 * queued RFID evidence cannot detach a newer manual assignment. The database
 * checks that boundary atomically with the clear; equal milliseconds defer too.
 *
 * Runs outside any request context, so it uses `rootPrisma` with an explicit
 * workspace filter on every query. A per-printer signature skips DB work when the
 * relevant slot state has not changed since the last frame.
 *
 * Three rules keep the association honest, and each one is a bug this had:
 * - **Only a status carrying AMS UNITS is evidence.** A report with no units at all is
 *   a printer that has not told us about its trays, the placeholder a fresh
 *   `ManagedPrinter` starts from, and letting it reach the unassign loop wipes every
 *   association on the printer. `online` is not the test: several paths publish that
 *   placeholder with `online: true`.
 * - **The signature records SUCCESS, not attendance.** Recording it before the DB work
 *   meant one failed pass left a removed spool associated until the slots changed again.
 * - **One pass per printer at a time.** These frames arrive faster than the writes they
 *   trigger, and two overlapping passes resolve each other's stale reads backwards.
 */
import { hasBambuRfidTag, resolveFilamentIdentity, type PrinterStatus } from '@printstream/shared'
import type { ApiPluginContext } from '../../plugin/types.js'
import { printerManager } from '../../lib/printer-manager.js'
import { rootPrisma } from '../../lib/prisma.js'
import { serializeColors } from './dto.js'
import { broadcastSpoolsChanged } from './events.js'
import { loadAutoAddBambuSpools } from './settings.js'
import { adoptTagOntoLibrarySpool } from './tag-adoption.js'

type SlotPresence = {
  amsId: number
  slotId: number | null
  trayUuid: string
  remainPercent: number | null
  filamentType: string | null
  color: string | null
  colors: string[]
  trayInfoIdx: string | null
  /** The slot's tag read is still running, so its colour may be a placeholder. */
  reading?: boolean
}

function hasUuid(value: string | null): value is string {
  return value != null && hasBambuRfidTag(value)
}

export function collectPresences(status: PrinterStatus): SlotPresence[] {
  const out: SlotPresence[] = []
  for (const unit of status.ams) {
    for (const slot of unit.slots) {
      if (!hasUuid(slot.trayUuid)) continue
      out.push({
        amsId: unit.unitId,
        slotId: slot.slot,
        trayUuid: slot.trayUuid,
        remainPercent: slot.remainPercent,
        filamentType: slot.filamentType,
        color: slot.color,
        colors: slot.colors,
        trayInfoIdx: slot.trayInfoIdx,
        ...(slot.isReading ? { reading: true } : {})
      })
    }
  }
  for (const ext of status.externalSpools) {
    if (!hasUuid(ext.trayUuid)) continue
    out.push({
      amsId: ext.amsId,
      slotId: null,
      trayUuid: ext.trayUuid,
      remainPercent: ext.remainPercent,
      filamentType: ext.filamentType,
      color: ext.color,
      colors: ext.colors,
      trayInfoIdx: ext.trayInfoIdx
    })
  }
  return out
}

export function signature(presences: SlotPresence[]): string {
  // Colour + preset id are part of the signature so a corrected late RFID read
  // (e.g. colour arriving after a placeholder #000000) re-triggers the sync.
  return presences
    // The reading flag is part of it too: the frame that ends a read may differ in nothing else.
    .map((p) => `${p.amsId}:${p.slotId ?? 'x'}:${p.trayUuid}:${p.remainPercent ?? 'x'}:${p.color ?? 'x'}:${p.trayInfoIdx ?? 'x'}:${p.reading ? 'r' : ''}`)
    .sort()
    .join('|')
}

function remainGramsFromPercent(remainPercent: number | null, netWeightGrams: number): number | null {
  if (remainPercent == null) return null
  return Math.round((remainPercent / 100) * netWeightGrams)
}

/**
 * How long a tag seen for the first time may stay incomplete before it is handled anyway. A spool
 * that never reports a preset id or a colour is then added exactly as it always was, only later.
 */
export const FIRST_READ_GRACE_MS = 30_000

/**
 * Whether a tray's first read may not be finished: the slot says it is reading, or the preset id or
 * colour is missing. Black alone says nothing: it is the placeholder of an unfinished read, but also
 * what every genuinely black spool reports, and those must not wait.
 * Acting on such a frame matched the wrong library spool, or made a second row for a spool the
 * next frame would have matched.
 */
export function isFirstReadIncomplete(presence: Pick<SlotPresence, 'reading' | 'trayInfoIdx' | 'color'>): boolean {
  return presence.reading || !presence.trayInfoIdx || !presence.color
}

export function createStatusObserver(
  context: ApiPluginContext,
  /** The clock, replaceable in tests. */
  now: () => number = Date.now
): (status: PrinterStatus) => void {
  // When each not-yet-complete new tag was first seen, per printer and tag; see `FIRST_READ_GRACE_MS`.
  const firstSeenIncomplete = new Map<string, number>()

  /** Whether a new tag's incomplete read should be waited for, rather than acted on now. */
  function shouldAwaitFirstRead(printerId: string, presence: SlotPresence): boolean {
    const key = `${printerId}:${presence.trayUuid}`
    if (!isFirstReadIncomplete(presence)) {
      firstSeenIncomplete.delete(key)
      return false
    }
    const firstSeen = firstSeenIncomplete.get(key) ?? now()
    firstSeenIncomplete.set(key, firstSeen)
    if (now() - firstSeen < FIRST_READ_GRACE_MS) return true
    firstSeenIncomplete.delete(key)
    return false
  }

  // Last SUCCESSFULLY processed slot signature per printer; skips redundant DB work.
  // Recorded only once a pass completes, so a pass that throws part-way is retried by
  // the next frame instead of being remembered as handled. The pass is idempotent
  // (identity-keyed writes plus a re-query before the unassign loop), so a partial
  // failure costs a repeat, never a wrong result.
  const lastSignature = new Map<string, string>()
  // Tail of the pass chain per printer. Frames arrive faster than the DB work, and two
  // overlapping passes for one printer interleave destructively: the older frame's
  // presences would be compared against rows the newer frame had already moved, so it
  // re-assigns the spool that was removed and unassigns the one that is really there.
  // Nothing after that corrects it, because the next identical frame short-circuits.
  const chains = new Map<string, Promise<void>>()

  return (status: PrinterStatus): void => {
    const printerId = status.printerId
    const observedAt = new Date()
    const chained = (chains.get(printerId) ?? Promise.resolve())
      .then(() => handle(status, observedAt))
      .catch((error) => {
        context.logger.error('Failed to sync filament spools from printer status', { printerId, error })
      })
      .finally(() => {
        // Only the tail clears the entry; an earlier link settling must not drop a
        // successor that is still queued behind it.
        if (chains.get(printerId) === chained) chains.delete(printerId)
      })
    chains.set(printerId, chained)
  }

  async function handle(status: PrinterStatus, observedAt: Date): Promise<void> {
    const workspaceId = printerManager.getWorkspaceId(status.printerId)
    if (!workspaceId || !(context.isEnabledForWorkspace?.(workspaceId) ?? true)) return

    // Reporting NO AMS units is not the same as reporting empty ones, and only the
    // second is evidence. A fresh `ManagedPrinter` starts from `makeOfflineStatus`,
    // whose `ams` is `[]`, and several paths publish that placeholder before the
    // printer's first real report: `hintOnline` on an SSDP sighting, an unparseable
    // bridge frame, any partial delta with no `ams` key. Reaching the unassign loop it
    // reads as "every slot is empty" and clears every RFID association on the printer.
    //
    // Note `online` does NOT distinguish these: `hintOnline` merges `{ online: true }`
    // onto the untouched placeholder, so an online status can still carry no AMS at all.
    // A real removal always arrives as a unit WITH empty slots, which passes here.
    //
    // Tested as "no SLOTS anywhere" rather than "no units", because both shapes mean the
    // same thing, a unit cloned forward from a previous status with no `tray` array
    // parsed yet has told us nothing about its trays either.
    //
    // The trade-off, stated: a printer that genuinely has no AMS never runs the
    // unassign loop, so a stale association from a previous AMS-equipped state would
    // need clearing by hand. Wiping on a placeholder is the worse failure.
    //
    // Deliberately does NOT record the signature, so the first real frame is processed
    // normally rather than short-circuiting against the placeholder's.
    if (status.ams.every((unit) => unit.slots.length === 0)) return

    const presences = collectPresences(status)
    const sig = signature(presences)
    if (lastSignature.get(status.printerId) === sig) return

    const autoAdd = await loadAutoAddBambuSpools(context.settings, workspaceId)
    // Forget the wait for a tag that left before its read finished.
    for (const key of firstSeenIncomplete.keys()) {
      const stillThere = presences.some((presence) => key === `${status.printerId}:${presence.trayUuid}`)
      if (key.startsWith(`${status.printerId}:`) && !stillThere) firstSeenIncomplete.delete(key)
    }
    let mutated = false
    let deferredAssignment = false
    /** New tags whose first read is still running: left untouched until a later frame. */
    const awaitingRead = new Set<SlotPresence>()

    for (const presence of presences) {
      const known = await rootPrisma.filamentSpool.findFirst({
        where: { workspaceId, bambuUuid: presence.trayUuid, deletedAt: null }
      })
      // A new tag is neither matched nor added while its read is unfinished. Only where the
      // workspace adds spools at all: with that off nothing is matched or added either way.
      if (!known && autoAdd && shouldAwaitFirstRead(status.printerId, presence)) {
        awaitingRead.add(presence)
        continue
      }
      // A tag seen for the first time may belong to the spool the user assigned to this very slot.
      // Only tried where the workspace lets the printer add spools, since it changes the library too.
      const adopted = !known && autoAdd
        ? await adoptTagOntoLibrarySpool(workspaceId, { ...presence, printerId: status.printerId })
        : null
      if (adopted) mutated = true
      const existing = known ?? adopted

      if (existing) {
        const data: Record<string, unknown> = { lastSeenAt: new Date() }
        let meaningful = false
        let locationChanged = false
        if (
          existing.loadedPrinterId !== status.printerId ||
          existing.loadedAmsId !== presence.amsId ||
          existing.loadedSlotId !== presence.slotId
        ) {
          data.loadedPrinterId = status.printerId
          data.loadedAmsId = presence.amsId
          data.loadedSlotId = presence.slotId
          data.loadedAt = new Date()
          meaningful = true
          locationChanged = true
        }
        if (existing.archivedAt) {
          data.archivedAt = null
          meaningful = true
        }
        // An RFID tray is always a genuine Bambu spool; backfill brand for rows
        // auto-added before brand was recorded so they show + filter correctly.
        if (!existing.brand) {
          data.brand = 'Bambu'
          meaningful = true
        }
        // Printer-observed facts are refreshed on every sighting: the first
        // capture can be wrong (colour reads as #000000 while the RFID scan is
        // still in flight) and used to be frozen forever. User-editable
        // identity (colorName/materialSubtype/filamentType) is only BACKFILLED
        // when missing, never overwritten.
        const identity = resolveFilamentIdentity({
          color: presence.color,
          colors: presence.colors,
          trayName: null,
          trayInfoIdx: presence.trayInfoIdx,
          filamentType: presence.filamentType,
          trayUuid: presence.trayUuid
        })
        if (presence.color && identity.colorHex && existing.colorHex !== identity.colorHex) {
          data.colorHex = identity.colorHex
          data.colorsJson = serializeColors(presence.colors)
          // The stored colour name described the OLD colour; re-derive it unless
          // the user typed their own (conservative check: replace only when the
          // stored name is empty or equals what we would have derived before).
          const previousDerivedName = resolveFilamentIdentity({
            color: existing.colorHex,
            colors: [],
            trayName: null,
            trayInfoIdx: existing.trayInfoIdx,
            filamentType: existing.filamentType,
            trayUuid: presence.trayUuid
          }).colorName
          if (!existing.colorName || existing.colorName === previousDerivedName) {
            data.colorName = identity.colorName
          }
          meaningful = true
        }
        if (presence.trayInfoIdx && existing.trayInfoIdx !== presence.trayInfoIdx) {
          data.trayInfoIdx = presence.trayInfoIdx
          meaningful = true
        }
        if (!existing.materialSubtype && identity.subtype) {
          data.materialSubtype = identity.subtype
          meaningful = true
        }
        if (!existing.colorName && identity.colorName && data.colorName === undefined) {
          data.colorName = identity.colorName
          meaningful = true
        }
        if (existing.filamentType === 'Unknown' && presence.filamentType) {
          data.filamentType = presence.filamentType
          meaningful = true
        }
        if (existing.remainSource === 'printer') {
          const target = remainGramsFromPercent(presence.remainPercent, existing.netWeightGrams)
          if (target != null && Math.round(existing.remainingGrams) !== target) {
            data.remainingGrams = target
            meaningful = true
          }
        }
        await rootPrisma.filamentSpool.updateMany({ where: { id: existing.id, workspaceId }, data })
        if (meaningful) mutated = true
        if (locationChanged && presence.slotId != null) {
          context.printerEvents.emit('ams-slot.filament-loaded', {
            workspaceId,
            printerId: status.printerId,
            amsId: presence.amsId,
            slotId: presence.slotId,
            spoolId: existing.id,
            brand: (data.brand as string | undefined) ?? existing.brand,
            filamentType: (data.filamentType as string | undefined) ?? existing.filamentType,
            materialSubtype: (data.materialSubtype as string | undefined) ?? existing.materialSubtype,
            colorName: (data.colorName as string | undefined) ?? existing.colorName
          })
        }
        continue
      }

      if (autoAdd) {
        const netWeightGrams = 1000
        // Canonical identity fills the human-facing fields the tray encodes,
        // materialSubtype from the preset id ("PLA Basic") and the marketing
        // colour name ("Jade White"), so calibration/queue matching and every
        // display surface see the same identity this spool was born with.
        const identity = resolveFilamentIdentity({
          color: presence.color,
          colors: presence.colors,
          trayName: null,
          trayInfoIdx: presence.trayInfoIdx,
          filamentType: presence.filamentType,
          trayUuid: presence.trayUuid
        })
        await rootPrisma.filamentSpool.create({
          data: {
            workspaceId,
            brand: 'Bambu',
            filamentType: presence.filamentType ?? 'Unknown',
            materialSubtype: identity.subtype,
            colorName: identity.colorName,
            colorHex: identity.colorHex ?? presence.color,
            colorsJson: serializeColors(presence.colors),
            trayInfoIdx: presence.trayInfoIdx,
            bambuUuid: presence.trayUuid,
            netWeightGrams,
            remainingGrams: remainGramsFromPercent(presence.remainPercent, netWeightGrams) ?? netWeightGrams,
            remainSource: 'printer',
            loadedPrinterId: status.printerId,
            loadedAmsId: presence.amsId,
            loadedSlotId: presence.slotId,
            loadedAt: new Date(),
            lastSeenAt: new Date()
          }
        })
        mutated = true
      }
    }

    // RFID is positive evidence of replacement for a manual assignment; an
    // empty/unreadable slot is not. This also repairs duplicates left by older
    // versions without depending on auto-add or on which row a lookup returns.
    const loadedHere = await rootPrisma.filamentSpool.findMany({
      where: { workspaceId, loadedPrinterId: status.printerId, deletedAt: null }
    })
    for (const spool of loadedHere) {
      const tagged = hasBambuRfidTag(spool.bambuUuid)
      const stillPresent = presences.some((p) => p.trayUuid === spool.bambuUuid && p.amsId === spool.loadedAmsId && p.slotId === spool.loadedSlotId)
      // A tag still being read has replaced nothing yet: the row here may be the one it belongs to.
      const replaced = presences.some((p) => !awaitingRead.has(p) && p.amsId === spool.loadedAmsId && p.slotId === spool.loadedSlotId)
      if (tagged ? !stillPresent : replaced) {
        const result = await rootPrisma.filamentSpool.updateMany({
          // The location and time checks must be part of the write: a user can
          // reassign this same slot after either the status or the DB read.
          where: {
            id: spool.id, workspaceId, loadedPrinterId: status.printerId, loadedAmsId: spool.loadedAmsId, loadedSlotId: spool.loadedSlotId,
            ...(!tagged ? { OR: [{ loadedAt: null }, { loadedAt: { lt: observedAt } }] } : {})
          },
          data: { loadedPrinterId: null, loadedAmsId: null, loadedSlotId: null, loadedAt: null }
        })
        if (result.count > 0) mutated = true
        else if (!tagged) deferredAssignment = true
      }
    }

    // A newer assignment needs a later observation, even when RFID is unchanged.
    // Remembering this signature would suppress that later evidence indefinitely.
    // The same goes for a tag whose read is unfinished: the frame that completes it must be handled.
    if (deferredAssignment || awaitingRead.size > 0) lastSignature.delete(status.printerId)
    else lastSignature.set(status.printerId, sig)
    if (mutated) broadcastSpoolsChanged(context, workspaceId)
  }
}
