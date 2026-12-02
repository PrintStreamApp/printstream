/**
 * The workspace currency for code that shows money (`lib/money.ts`).
 *
 * Read from the same `['general-settings']` React Query cache App.tsx owns, so it adds no fetch.
 * It follows a change on save because the settings mutation writes the response back into that
 * cache, and a change made in another tab or by another member through the `settings` resource
 * event, which invalidates it. USD until settings load, and always on a host with no workspace (the public editor),
 * matching the server's default.
 */
import { DEFAULT_CURRENCY } from '@printstream/shared'
import { useSharedGeneralSettings } from './editorViewportSettings'

/** The ISO 4217 code money is shown in for this workspace. */
export function useWorkspaceCurrency(): string {
  return useSharedGeneralSettings()?.currency ?? DEFAULT_CURRENCY
}
