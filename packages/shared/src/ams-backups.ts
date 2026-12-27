/**
 * Backup spools (Auto Refill) on printers that report which spools take over from each other: what
 * the printer has against a spool joining a group, and which group a spool is in.
 *
 * The reasons are BambuStudio's block codes (`DevFilaRefillBlockCode`, `DevFilaAutoRefillEdit.h`),
 * grouped as its picker words them (`AutoRefillAddRefillFilamentsBlockCodeUtil::Create`). The API
 * reads the codes; everything after that uses these names.
 */
import { z } from 'zod'
import { amsSlotAddressSchema, type AmsSlotAddress, type PrinterStatus } from './printer-contracts.js'
import { text, type LocalizedText } from './messages/catalogs.js'

/** Reasons that keep a spool out of a group. */
const AMS_BACKUP_REFUSALS = [
  'empty-slot',
  'rack-position-not-calibrated',
  'hotend-disconnected',
  'not-a-hotend',
  'hotend-unknown',
  'hotend-mismatch',
  'material-mismatch',
  'material-unknown',
  'in-other-group',
  'not-loaded',
  /** A reason we have no words for. */
  'refused'
] as const

/** Reasons that only ask the user to think twice: the printer takes the spool all the same. */
const AMS_BACKUP_WARNINGS = ['hotend-offset-not-calibrated', 'material-subtype', 'visible-layers'] as const

const amsBackupObstacleReasonSchema = z.enum([...AMS_BACKUP_REFUSALS, ...AMS_BACKUP_WARNINGS])
export type AmsBackupObstacleReason = z.infer<typeof amsBackupObstacleReasonSchema>

/** A spool the printer has something against, and what. */
export const amsBackupObstacleSchema = amsSlotAddressSchema.extend({ reason: amsBackupObstacleReasonSchema })
export type AmsBackupObstacle = z.infer<typeof amsBackupObstacleSchema>

/** What the printer has against each spool. One that is not named is free. Null when it did not say. */
export const amsBackupObstaclesResponseSchema = z.object({ obstacles: z.array(amsBackupObstacleSchema).nullable() })

/** Whether the spool can still be chosen, once the user accepts the risk. */
export function isAmsBackupWarning(reason: AmsBackupObstacleReason): boolean {
  return (AMS_BACKUP_WARNINGS as readonly string[]).includes(reason)
}

/** The reason, in words for the user. */
export function amsBackupObstacleText(reason: AmsBackupObstacleReason): LocalizedText {
  switch (reason) {
    case 'empty-slot': return text('ams.backups.obstacle.empty-slot')
    case 'rack-position-not-calibrated': return text('ams.backups.obstacle.rack-position-not-calibrated')
    case 'hotend-disconnected': return text('ams.backups.obstacle.hotend-disconnected')
    case 'not-a-hotend': return text('ams.backups.obstacle.not-a-hotend')
    case 'hotend-unknown': return text('ams.backups.obstacle.hotend-unknown')
    case 'hotend-mismatch': return text('ams.backups.obstacle.hotend-mismatch')
    case 'material-mismatch': return text('ams.backups.obstacle.material-mismatch')
    case 'material-unknown': return text('ams.backups.obstacle.material-unknown')
    case 'in-other-group': return text('ams.backups.obstacle.in-other-group')
    case 'not-loaded': return text('ams.backups.obstacle.not-loaded')
    case 'refused': return text('ams.backups.obstacle.refused')
    case 'hotend-offset-not-calibrated': return text('ams.backups.obstacle.hotend-offset-not-calibrated')
    case 'material-subtype': return text('ams.backups.obstacle.material-subtype')
    case 'visible-layers': return text('ams.backups.obstacle.visible-layers')
  }
}

type BackupStatus = Pick<PrinterStatus, 'amsSettings'>
type AmsBackupGroup = NonNullable<PrinterStatus['amsSettings']['backupGroups']>[number]

/** Whether two addresses name one slot. */
export function isSameAmsSlot(left: AmsSlotAddress, right: AmsSlotAddress): boolean {
  return left.amsId === right.amsId && left.slotId === right.slotId
}

/** The group a spool is in; an external spool is its virtual tray id with slot 0. */
export function amsBackupGroupOf(status: BackupStatus | null | undefined, slot: AmsSlotAddress): AmsBackupGroup | undefined {
  return status?.amsSettings?.backupGroups?.find((group) => group.slots.some((member) => isSameAmsSlot(member, slot)))
}

/** Whether the printer lets these two spools take over from each other. */
export function shareAmsBackupGroup(status: BackupStatus | null | undefined, left: AmsSlotAddress, right: AmsSlotAddress): boolean {
  return amsBackupGroupOf(status, left)?.slots.some((slot) => isSameAmsSlot(slot, right)) ?? false
}

/**
 * A key two spools share when the printer says they back each other up; null when a spool is in no
 * group. Undefined when the printer does not report its groups, and they have to be guessed from what
 * the slots hold (`traysMatchForAutoRefill`).
 */
export function amsBackupGroupKey(status: BackupStatus, slot: AmsSlotAddress): string | null | undefined {
  const groups = status.amsSettings?.backupGroups
  if (!groups) return undefined
  const group = amsBackupGroupOf(status, slot)
  return group ? String(groups.indexOf(group)) : null
}
