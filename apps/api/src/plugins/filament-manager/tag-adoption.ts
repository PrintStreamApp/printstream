/**
 * Matching a Bambu spool the AMS has just read to a spool the user already entered by hand.
 *
 * Without this, a spool the user entered by hand and assigned to a slot gets a second row the
 * moment the printer reads its tag. BambuStudio's filament manager asks the user when a detected
 * spool resembles existing ones. We have no such question yet, so the tag goes only onto the row
 * the user already assigned to that slot; any other look-alike is left alone and a new row is made
 * as before. Offering "this is the same spool" in the library is the follow-up.
 */
import { rootPrisma } from '../../lib/prisma.js'

/** What a spool must share with the tray to be the same spool: Bambu's preset id and the colour. */
export interface DetectedSpool {
  trayUuid: string
  trayInfoIdx: string | null
  /** `#RRGGBB` as the printer reports it. */
  color: string | null
  printerId: string
  amsId: number
  slotId: number | null
}

/** The fields of a library spool the choice reads. */
export interface UntaggedSpoolCandidate {
  id: string
  bambuUuid: string | null
  colorHex: string | null
  loadedPrinterId: string | null
  loadedAmsId: number | null
  loadedSlotId: number | null
}

/** Colours compare by their six hex digits, whatever the case or a trailing alpha pair. */
function colorKey(value: string | null): string | null {
  const digits = value?.replace('#', '').slice(0, 6).toUpperCase() ?? ''
  return digits.length === 6 ? digits : null
}

/**
 * The hand-entered spool this tag belongs to: the one the user assigned to this very slot, with the
 * same preset and colour. Null when there is none, or more than one.
 *
 * Nothing else is matched. One unloaded row of the same kind says nothing about how many physical
 * spools the user owns, and a tag put on the wrong row cannot be taken off again.
 */
export function chooseSpoolToAdoptTag(
  candidates: readonly UntaggedSpoolCandidate[],
  detected: DetectedSpool
): UntaggedSpoolCandidate | null {
  const color = colorKey(detected.color)
  if (!color) return null

  // A spool that already carries a tag is some other physical spool, whatever the query returned.
  const sameColor = candidates.filter((spool) => !spool.bambuUuid && colorKey(spool.colorHex) === color)
  const loadedHere = sameColor.filter((spool) =>
    spool.loadedPrinterId === detected.printerId && spool.loadedAmsId === detected.amsId && spool.loadedSlotId === detected.slotId)
  return loadedHere.length === 1 ? loadedHere[0]! : null
}

/**
 * Puts the detected tag on the matching hand-entered spool and returns that spool, or null when
 * nothing was matched. The write only lands on a row that is still untagged.
 */
export async function adoptTagOntoLibrarySpool(workspaceId: string, detected: DetectedSpool) {
  if (!detected.trayInfoIdx) return null

  const candidates = await rootPrisma.filamentSpool.findMany({
    where: { workspaceId, bambuUuid: null, trayInfoIdx: detected.trayInfoIdx, deletedAt: null, archivedAt: null }
  })
  const match = chooseSpoolToAdoptTag(candidates, detected)
  if (!match) return null

  const result = await rootPrisma.filamentSpool.updateMany({
    where: { id: match.id, workspaceId, bambuUuid: null },
    data: { bambuUuid: detected.trayUuid }
  })
  if (result.count === 0) return null
  return rootPrisma.filamentSpool.findFirst({ where: { id: match.id, workspaceId, deletedAt: null } })
}
