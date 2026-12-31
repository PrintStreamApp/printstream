/**
 * How the web app reads a library file it is about to show or use.
 *
 * A library file keeps its id when its content is replaced (an upload over it, a save, a version
 * restore or delete), so an answer cached under that id can describe a version that is no longer the
 * file. Versions are separate files that share an id: details of one must never stand in for another.
 *
 * Two rules follow, and both live here:
 *
 * 1. {@link useFreshOnOpenQuery}: a surface that opens a file reads it again, and shows nothing from
 *    the cache until that read has answered. Live channels are not enough on their own, because a tab
 *    that was asleep missed the event that said the file changed.
 * 2. The plates answer names the version it was read from (`ThreeMfIndex.sourceFileUploadedAt`).
 *    Lookups derived from a file key on that, never on the id alone, and never on
 *    `currentVersionNumber`, which is used again after the current version is deleted.
 *
 * An open editor is a different case: it holds the snapshot it opened (`useHeldSnapshot`,
 * `useEditorProjectSession`), and a later read here must not reach it.
 */
import { useRef, useState } from 'react'
import { hashKey, queryOptions, useQuery, type QueryFunction, type QueryKey } from '@tanstack/react-query'
import type { LibraryFile, ThreeMfIndex } from '@printstream/shared'
import { apiFetch } from './apiClient'
import { buildLibraryResourceBasePath } from './libraryViewHelpers'

/** The part of a query result these reads expose. While a read is awaited it says "loading". */
export interface OpenedFileQuery<T> {
  data: T | undefined
  error: Error | null
  isLoading: boolean
  isPending: boolean
  isSuccess: boolean
  isError: boolean
  refetch: () => Promise<unknown>
}

/**
 * `useQuery` for a surface that opens something replaceable: an answer cached before it opened is
 * withheld while it is being read again.
 *
 * After the first answer the query behaves normally, so a later refetch updates the surface in place
 * instead of putting it back into its loading state. A failed first read reports its error and still
 * withholds the cached answer, since nothing then says which version it describes.
 *
 * @param options.staleTime how long an earlier answer counts as current; 0 (always read) by default
 * @param options.isCurrent recognizes a cached answer as the wanted one, so it is used at once
 */
export function useFreshOnOpenQuery<T>(options: {
  queryKey: QueryKey
  queryFn: QueryFunction<T>
  enabled?: boolean
  retry?: number
  staleTime?: number
  isCurrent?: (data: T) => boolean
}): OpenedFileQuery<T> {
  const { queryKey, queryFn, enabled = true, retry, staleTime = 0, isCurrent } = options
  const query = useQuery<T, Error, T, QueryKey>({
    queryKey,
    queryFn,
    enabled,
    staleTime,
    ...(retry === undefined ? {} : { retry })
  })

  // The key this surface has had a current answer for. Set during render, so that answer shows on the
  // same frame. A disabled query settles nothing: its cached answer has not been checked.
  const settledKeyRef = useRef<string | null>(null)
  const key = hashKey(queryKey)
  const answered = enabled && query.fetchStatus === 'idle' && query.isSuccess
  const recognized = query.data !== undefined && isCurrent?.(query.data) === true
  if (answered || recognized) settledKeyRef.current = key

  const withheld = settledKeyRef.current !== key
  return {
    data: withheld ? undefined : query.data,
    error: query.error,
    isLoading: withheld ? enabled && !query.isError : query.isLoading,
    isPending: withheld ? !query.isError : query.isPending,
    isSuccess: !withheld && query.isSuccess,
    isError: query.isError,
    refetch: query.refetch
  }
}

/** Which content to read: a library file's current version, or one archived version of it. */
export interface LibraryFileSource {
  fileId: string | null
  versionId?: string | null
}

/**
 * The plates and project metadata of a library file.
 *
 * Every reader shares this key, and it starts with the prefix `invalidateLibraryListQueries` busts.
 * The key does not say which version answered; the answer does (`sourceFileUploadedAt`).
 */
export function libraryPlatesQueryOptions({ fileId, versionId = null }: LibraryFileSource) {
  return queryOptions({
    queryKey: ['library-plates', fileId ?? 'none', versionId ?? 'current'],
    queryFn: ({ signal }) => apiFetch<ThreeMfIndex>(`${buildLibraryResourceBasePath(fileId!, versionId)}/plates`, { signal })
  })
}

/**
 * How long a passive label may reuse plates read earlier. Labels sit many to a page and decide
 * nothing, so they rely on the library change event rather than one request per visit.
 */
export const LIBRARY_PLATE_LABEL_STALE_MS = 60_000

/**
 * {@link libraryPlatesQueryOptions} for a mounted surface, read again as it opens.
 *
 * @param options.reuseVersion `uploadedAt` of the version wanted, for a caller whose file row is known
 * to be current: cached plates that name this version are used without waiting, or when unreadable
 */
export function useLibraryPlatesQuery(
  source: LibraryFileSource,
  options: { enabled?: boolean; retry?: number; staleTime?: number; reuseVersion?: string | null } = {}
): OpenedFileQuery<ThreeMfIndex> {
  const { enabled = true, reuseVersion, ...rest } = options
  const { queryKey, queryFn } = libraryPlatesQueryOptions(source)
  return useFreshOnOpenQuery<ThreeMfIndex>({
    ...rest,
    queryKey,
    queryFn: queryFn as QueryFunction<ThreeMfIndex>,
    enabled: enabled && source.fileId !== null,
    ...(reuseVersion ? { isCurrent: (index: ThreeMfIndex) => index.sourceFileUploadedAt === reuseVersion } : {})
  })
}

/**
 * The library row behind an id, for a surface that was handed only the id. The row carries the
 * version counter, `uploadedAt` and the repair flags, so an earlier version's row must not open one.
 */
export function useOpenedLibraryFileQuery(
  fileId: string | null | undefined,
  options: { enabled?: boolean } = {}
): OpenedFileQuery<{ file: LibraryFile }> {
  return useFreshOnOpenQuery<{ file: LibraryFile }>({
    queryKey: ['library-file', fileId ?? 'missing'],
    queryFn: ({ signal }) => apiFetch<{ file: LibraryFile }>(`/api/library/${fileId}`, { signal }),
    enabled: (options.enabled ?? true) && Boolean(fileId)
  })
}

/**
 * How many times a library file has been replaced since the calling surface opened it.
 *
 * For a surface whose choices are seeded from the file and so cannot follow it to another version:
 * use the count as the `key` of the part to start over. The count changes in the same render that
 * first sees the new version, so the old choices are never drawn against the new content.
 *
 * @param options.enabled false for a surface that keeps the snapshot it opened
 * @returns 0 until the version read differs from the first one seen
 */
export function useOpenFileReplacements(source: LibraryFileSource, options: { enabled?: boolean } = {}): number {
  const version = useLibraryPlatesQuery(source, options).data?.sourceFileUploadedAt ?? null
  const [seen, setSeen] = useState<{ version: string | null; replacements: number }>({ version: null, replacements: 0 })

  if (version === null || version === seen.version) return seen.replacements

  // Set during render, React's pattern for state that follows a changed input: it renders again
  // before any child does.
  const replacements = seen.version === null ? 0 : seen.replacements + 1
  setSeen({ version, replacements })
  return replacements
}
