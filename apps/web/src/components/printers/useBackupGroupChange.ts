/**
 * Follows a change to the backup groups until the printer reports it. Commands are sent without
 * waiting for an answer, so a refused one would otherwise look as if nothing had been pressed.
 */
import { useEffect, useState } from 'react'
import type { PrinterStatus } from '@printstream/shared'

/** How long the printer gets to report a change before we say it has not. */
export const BACKUP_CHANGE_TIMEOUT_MS = 10_000

export interface BackupGroupChange {
  /** `waiting` until the groups change, `unconfirmed` when they did not in time. */
  state: 'none' | 'waiting' | 'unconfirmed'
  /** Call as a change is sent. */
  begin: () => void
}

export function useBackupGroupChange(status: Pick<PrinterStatus, 'amsSettings'>): BackupGroupChange {
  const reported = JSON.stringify(status.amsSettings.backupGroups ?? null)
  /** The groups as they were when the change was sent, and whether the wait for it is over. */
  const [sent, setSent] = useState<{ groups: string; late: boolean } | null>(null)
  const pending = sent !== null && sent.groups === reported ? sent : null
  const isWaiting = pending !== null && !pending.late

  useEffect(() => {
    if (!isWaiting) return
    const timer = window.setTimeout(() => setSent((current) => current && { ...current, late: true }), BACKUP_CHANGE_TIMEOUT_MS)
    return () => window.clearTimeout(timer)
  }, [isWaiting])

  return {
    state: pending === null ? 'none' : pending.late ? 'unconfirmed' : 'waiting',
    begin: () => setSent({ groups: reported, late: false })
  }
}
