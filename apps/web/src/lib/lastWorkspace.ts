/**
 * The last workspace this browser was in, so launching the installed web app can reopen it.
 *
 * The stored id is only a hint. It is matched against the workspaces the signed-in user belongs to,
 * so another account, a removed membership or a disabled workspace falls back to the chooser.
 */
import type { WorkspaceSummary } from '@printstream/shared'
import { readStoredValue, writeStoredValue } from './browserStorageKeys'
import { lastWorkspaceKey } from './storageKeys'
import { isWorkspaceLaunchSearch } from './workspaceRoute'

export function rememberLastWorkspace(workspaceId: string): void {
  writeStoredValue(lastWorkspaceKey, workspaceId)
}

/**
 * The workspace a chooser address should open by itself, or null to show the chooser.
 *
 * @param search the address's query, which says whether this is an app launch.
 * @param workspaces the signed-in user's own workspaces.
 */
export function resolveLaunchWorkspace(search: string, workspaces: ReadonlyArray<WorkspaceSummary>): WorkspaceSummary | null {
  if (!isWorkspaceLaunchSearch(search)) return null
  const lastWorkspaceId = readStoredValue(lastWorkspaceKey)
  return workspaces.find((workspace) => workspace.id === lastWorkspaceId) ?? null
}
