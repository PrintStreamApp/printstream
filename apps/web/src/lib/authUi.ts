import type { AuthActorSummary, AuthUser } from '@printstream/shared'
import { tr } from '../localization/i18n'

export type AuthProfileSnapshot = {
  email: string
  displayName: string | null
}

export type ShellIdentity = {
  primary: string
  secondary: string | null
}

export type AuthHealthSignal = {
  id: 'no-enabled-admin' | 'last-enabled-admin' | 'email-code-only-users' | 'disabled-users'
  color: 'danger' | 'warning' | 'neutral'
  title: string
  detail: string
}

export function normalizeAuthProfileDraft(input: { email: string; displayName: string }): AuthProfileSnapshot {
  return {
    email: input.email.trim(),
    displayName: input.displayName.trim() ? input.displayName.trim() : null
  }
}

export function hasAuthProfileChanges(
  current: AuthProfileSnapshot,
  draft: { email: string; displayName: string }
): boolean {
  const normalized = normalizeAuthProfileDraft(draft)
  return normalized.email !== current.email || normalized.displayName !== current.displayName
}

export function canSendAuthUserInvite(input: {
  loginDisabled: boolean
}): boolean {
  return !input.loginDisabled
}

export function deriveAuthHealthSignals(users: AuthUser[], options: { localAuthEnabled?: boolean; adminGroupKey?: string } = {}): AuthHealthSignal[] {
  const localAuthEnabled = options.localAuthEnabled ?? true
  const adminGroupKey = options.adminGroupKey ?? 'admin'
  const enabledAdminUsers = users.filter((user) => !user.loginDisabled && user.groups.some((group) => group.key === adminGroupKey))
  const enabledUsersWithoutPasskeys = users.filter((user) => !user.loginDisabled && user.passkeyCount === 0)
  const disabledUsers = users.filter((user) => user.loginDisabled)
  const signals: AuthHealthSignal[] = []

  if (enabledAdminUsers.length === 0) {
    signals.push({
      id: 'no-enabled-admin',
      color: 'danger',
      title: tr('auth.health.no-enabled-admin-title'),
      detail: tr('auth.health.no-enabled-admin-detail')
    })
  } else if (enabledAdminUsers.length === 1) {
    signals.push({
      id: 'last-enabled-admin',
      color: 'warning',
      title: tr('auth.health.last-enabled-admin-title'),
      detail: tr('auth.health.last-enabled-admin-detail')
    })
  }

  if (localAuthEnabled && enabledUsersWithoutPasskeys.length > 0) {
    signals.push({
      id: 'email-code-only-users',
      color: 'warning',
      title: tr('auth.health.users-without-passkeys-title', { count: enabledUsersWithoutPasskeys.length }),
      detail: tr('auth.health.users-without-passkeys-detail')
    })
  }

  if (disabledUsers.length > 0) {
    signals.push({
      id: 'disabled-users',
      color: 'neutral',
      title: tr('auth.health.disabled-users-title', { count: disabledUsers.length }),
      detail: tr('auth.health.disabled-users-detail')
    })
  }

  return signals
}

export function resolveShellIdentity(actor: AuthActorSummary): ShellIdentity | null {
  if (actor.type !== 'user') {
    return null
  }

  const email = actor.email?.trim() || null
  const displayName = actor.displayName?.trim() || null
  const primary = displayName ?? email
  if (!primary) {
    return null
  }

  return {
    primary,
    secondary: displayName && email && displayName !== email ? email : null
  }
}