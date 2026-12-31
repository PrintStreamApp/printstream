/**
 * The workspace preset resolvers, bound to the version of the file a dialog has open.
 *
 * A project's own process and material values live inside its 3MF, and the resolve routes answer from
 * the file's CURRENT version unless told otherwise. Opened on an archived version, the slice dialog
 * was therefore shown, and carried onto a slice, values the current version had.
 *
 * Only an archived version is pinned. The current one keeps the routes' default, because an editor
 * that has saved is showing what it saved, not the version it opened.
 *
 * The functions change identity with the file version. That is what keeps cached answers apart:
 * `useBakedPresetChanges` scopes its cache to the resolver it was given.
 */
import { useMemo } from 'react'
import { resolveWorkspaceProcessConfig } from '../workspaceProcessResolver'
import type { ProcessConfigResolver } from '../ProcessSettingsDialog'
import type { FilamentConfigResolver } from './FilamentSettingsDialog'
import { resolveWorkspaceFilamentConfig } from './workspaceFilamentResolver'

/**
 * @param source.versionId the archived version that is open, or null for the current one
 * @param source.fileRevision `uploadedAt` of the version on screen; null until it has been read
 */
export function useWorkspacePresetResolvers({ fileId, versionId, fileRevision }: {
  fileId: string
  versionId: string | null
  fileRevision: string | null
}): { resolveFileProcessConfig: ProcessConfigResolver; resolveFileFilamentConfig: FilamentConfigResolver } {
  return useMemo(() => {
    const version = versionId && fileRevision ? { sourceFileUploadedAt: fileRevision } : {}
    return {
      resolveFileProcessConfig: (request) => resolveWorkspaceProcessConfig({ ...request, ...version }),
      resolveFileFilamentConfig: (request, options) => resolveWorkspaceFilamentConfig({ ...request, ...version }, options)
    }
    // `fileId` is not read, but another file's answers must not share this identity's cache.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileId, versionId, fileRevision])
}
