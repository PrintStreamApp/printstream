/**
 * Resolves the effective filament profile of each material that can be grouped onto a nozzle.
 *
 * The grouping dialog and the check before slicing both need to know what a material's profile
 * allows, and must agree. Profiles are fetched once per material and preset; the per-material
 * overrides are laid over them here, so tuning a material does not ask the server again.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ProcessConfig } from '@printstream/shared'
import type { FilamentConfigResolver } from './FilamentSettingsDialog'
import { i18n } from '../../localization/i18n'

export interface GroupingFilament {
  id: number
  label: string
  color: string
  profileId: string | null
  projectFilamentId: number
  loadedToolheadId: string | null
  /** The nozzle the chosen spool sits on, when the material is tied to a loaded spool. */
  spoolToolheadId: string | null
  supportOnly: boolean
  overrides: Record<string, string | string[]>
}

export interface GroupingFilamentConfigs {
  /** By material id. Null is a material without a resolvable profile, which no rule judges. */
  configs: Record<number, ProcessConfig | null>
  loading: boolean
  error: string | null
}

const NOTHING_RESOLVED: Record<number, ProcessConfig | null> = {}

export function useGroupingFilamentConfigs(input: {
  /** False skips every request: nothing is grouped, so nothing needs judging. */
  enabled: boolean
  filaments: ReadonlyArray<Pick<GroupingFilament, 'id' | 'profileId' | 'projectFilamentId' | 'overrides'>>
  resolveConfig: FilamentConfigResolver | undefined
  slicerTargetId: string
  sourceFileId: string
}): GroupingFilamentConfigs {
  const { enabled, filaments, resolveConfig, slicerTargetId, sourceFileId } = input
  const [resolved, setResolved] = useState<{ key: string; configs: Record<number, ProcessConfig | null> } | null>(null)
  const [error, setError] = useState<string | null>(null)

  // The list is rebuilt on every edit of a colour or a tuning value. Only the presets decide what
  // is fetched, so the request follows their signature and reads the list through a ref.
  const presetKey = filaments.map((filament) => `${filament.projectFilamentId}:${filament.profileId ?? ''}`).join('|')
  const requestKey = enabled && resolveConfig ? `${slicerTargetId}|${sourceFileId}|${presetKey}` : null
  const filamentsRef = useRef(filaments)
  filamentsRef.current = filaments

  useEffect(() => {
    if (requestKey === null || !resolveConfig) return
    let cancelled = false

    /** Resolve every profile as one operation, so loading, failure and cancellation stay atomic. */
    const load = async () => {
      setError(null)
      try {
        const entries = await Promise.all(filamentsRef.current.map(async (filament) => {
          if (!filament.profileId) return [filament.id, null] as const
          const response = await resolveConfig({
            filamentProfileId: filament.profileId,
            targetId: slicerTargetId || null,
            sourceFileId,
            projectFilamentId: filament.projectFilamentId
          })
          return [filament.id, response.config] as const
        }))
        if (!cancelled) setResolved({ key: requestKey, configs: Object.fromEntries(entries) })
      } catch (cause: unknown) {
        if (!cancelled) setError(cause instanceof Error ? cause.message : i18n.t('library.materials.grouping-resolve-failed'))
      }
    }

    void load()
    return () => {
      cancelled = true
    }
  }, [requestKey, resolveConfig, slicerTargetId, sourceFileId])

  const current = resolved && resolved.key === requestKey ? resolved.configs : null
  const configs = useMemo(() => {
    if (!current) return NOTHING_RESOLVED
    return Object.fromEntries(filaments.map((filament) => {
      const base = current[filament.id]
      return [filament.id, base ? { ...base, ...filament.overrides } : null]
    }))
  }, [current, filaments])

  return {
    configs,
    loading: requestKey !== null && current === null && error === null,
    error: requestKey === null ? null : error
  }
}
