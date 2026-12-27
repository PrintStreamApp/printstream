/**
 * Bambu's measured filament mixes, fetched from the installed slicer.
 *
 * Without them (no slicer, an older engine, a failed request) colours are still predicted, so this
 * never surfaces an error: the hook returns null and callers carry on.
 */
import { useQuery } from '@tanstack/react-query'
import { parseMeasuredMixTable, type MeasuredMixTable } from '@printstream/shared'
import { apiFetch } from './apiClient'

/** The table cannot change while a slicer image runs. */
const STALE_TIME_MS = 60 * 60_000

/** @param basePath The anonymous route, for the public editor. Defaults to the workspace's own. */
export function useMeasuredMixes(
  targetId: string | null | undefined,
  enabled: boolean,
  basePath = '/api/slicing/measured-mixes'
): MeasuredMixTable | null {
  const query = useQuery({
    queryKey: ['measured-mixes', basePath, targetId ?? ''],
    enabled: enabled && Boolean(targetId),
    staleTime: STALE_TIME_MS,
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams({ targetId: targetId ?? '' })
      const body = await apiFetch<{ recipes?: string | null }>(`${basePath}?${params.toString()}`, { signal })
      return parseMeasuredMixTable(body.recipes)
    }
  })
  return query.data?.mixes.length ? query.data : null
}
