/**
 * "Remind me later" and "Ignore" for the app-wide reconnect banner.
 *
 * A dismissal covers one notice about one sign-in. A new sign-in starts fresh, and so does a
 * change of notice: ignoring "expires soon" must not also hide "has stopped working".
 *
 * Stored per device and workspace, like the app's other dismissals, so one person's choice does
 * not hide the notice from everyone else who could reconnect.
 */
import { useEffect, useState } from 'react'
import { z } from 'zod'
import type { BambuCloudSignIn, BambuCloudSignInNotice } from '@printstream/shared'
import { readStoredValue, writeStoredValue } from '../../lib/browserStorageKeys'
import { readCurrentWorkspaceScopeKey } from '../../lib/workspaceScope'
import { signInNoticeDismissalKeys } from './storageKeys'

/** How long "Remind me later" hides the banner. Short, because the first warning is a week ahead. */
export const REMIND_LATER_MS = 24 * 60 * 60_000

const signInNoticeDismissalSchema = z.object({
  /** The notice and sign-in that were dismissed, from `describeNotice`. */
  subject: z.string(),
  /** When the banner returns, in epoch milliseconds. Null when it was ignored. */
  untilMs: z.number().nullable()
})

export type SignInNoticeDismissal = z.infer<typeof signInNoticeDismissalSchema>

/** Identifies one notice about one sign-in. A reconnect or a renewal changes it. */
export function describeNotice(signIn: BambuCloudSignIn, notice: BambuCloudSignInNotice): string {
  return [notice, signIn.connectedAt ?? '', signIn.expiresAt ?? ''].join('|')
}

/** Whether `dismissal` still hides the notice identified by `subject`. */
export function isNoticeDismissed(dismissal: SignInNoticeDismissal | null, subject: string, nowMs: number): boolean {
  if (dismissal?.subject !== subject) return false
  return dismissal.untilMs === null || nowMs < dismissal.untilMs
}

/** The stored dismissal for the current workspace, or null when there is none or it is unreadable. */
function readDismissal(): SignInNoticeDismissal | null {
  try {
    const raw = readStoredValue(signInNoticeDismissalKeys.at(readCurrentWorkspaceScopeKey()))
    return signInNoticeDismissalSchema.parse(JSON.parse(raw ?? 'null'))
  } catch {
    return null
  }
}

/** Covers a timer that fires a moment early, which would find that nothing has changed yet. */
const RENDER_MARGIN_MS = 1_000

/**
 * Renders the calling component again just after `atMs`, for a screen left open where nothing
 * else would. Null schedules nothing. Meant for times days away at most: `setTimeout` cannot
 * wait longer than about 24 days.
 */
export function useRenderAt(atMs: number | null): void {
  const [, setRenderedAt] = useState(0)

  useEffect(() => {
    if (atMs === null) return undefined
    const timer = setTimeout(() => setRenderedAt(Date.now()), Math.max(0, atMs - Date.now()) + RENDER_MARGIN_MS)
    return () => clearTimeout(timer)
  }, [atMs])
}

/**
 * Whether the current notice is hidden on this device, and the two ways to hide it.
 *
 * @param subject The notice on show, from `describeNotice`, or null when there is none.
 */
export function useSignInNoticeDismissal(subject: string | null) {
  // Kept in memory too, so the buttons still work for this visit when storage is unavailable.
  const [latest, setLatest] = useState<SignInNoticeDismissal | null>(null)

  const dismissal = latest && latest.subject === subject ? latest : readDismissal()
  const dismissed = subject !== null && isNoticeDismissed(dismissal, subject, Date.now())
  const wakeAtMs = dismissed ? dismissal?.untilMs ?? null : null

  useRenderAt(wakeAtMs)

  const dismissUntil = (untilMs: number | null) => {
    if (subject === null) return
    const next = { subject, untilMs }
    writeStoredValue(signInNoticeDismissalKeys.at(readCurrentWorkspaceScopeKey()), JSON.stringify(next))
    setLatest(next)
  }

  return {
    dismissed,
    remindLater: () => dismissUntil(Date.now() + REMIND_LATER_MS),
    ignore: () => dismissUntil(null)
  }
}
