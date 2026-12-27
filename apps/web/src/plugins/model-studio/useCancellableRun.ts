/**
 * One background run of an editor tool at a time, which the user can stop.
 *
 * Owns what Mesh boolean, Cut, Assemble and Merge into Single Part share: the busy state, the progress, refusing a second
 * start, stopping the run when its tool or the editor is left, and refusing to apply a result to a
 * project that was edited meanwhile. The tool owns the work, and its own failure messages.
 */
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react'
import { tr } from '../../localization/i18n'
import { toast } from '../../lib/toast'
import type { MeshBooleanProgress, MeshBooleanProgressListener } from './lib/meshBooleanCore'
import { MeshToolCancelledError, MeshToolProjectChangedError } from './lib/meshToolErrors'

/** What the work of one run is given. */
export interface CancellableRunContext {
  signal: AbortSignal
  onProgress: MeshBooleanProgressListener
  /**
   * Throws when the run was cancelled, or when the project is no longer the one it was started on.
   * Call it right before changing anything, after the last await.
   */
  assertCurrent: () => void
}

export interface CancellableRun {
  busy: boolean
  /** Where the run has got to, or null when none is running or its extent is not known yet. */
  progress: MeshBooleanProgress | null
  /**
   * Do `work`, unless a run is going already. Resolves when it has ended. A cancelled or outdated
   * run is reported here; any other failure goes to `onError`.
   */
  start: (work: (run: CancellableRunContext) => Promise<void>, onError: (error: unknown) => void) => Promise<void>
  /** Stop the run; nothing is changed. */
  cancel: () => void
}

/**
 * @param isOpen Whether the tool is open. Leaving it, by any route, stops its run: the Cancel button
 *   goes with the panel, so a run left going could not be stopped and would change the project later.
 * @param projectRevisionRef The editor's change counter (`useEditorHistory`).
 */
export function useCancellableRun(isOpen: boolean, projectRevisionRef: MutableRefObject<number>): CancellableRun {
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<MeshBooleanProgress | null>(null)
  /** The run in flight. Set before anything is awaited, so a second start in the same tick sees it. */
  const abortRef = useRef<AbortController | null>(null)
  const isMountedRef = useRef(true)

  const cancel = useCallback(() => { abortRef.current?.abort() }, [])

  useEffect(() => {
    if (!isOpen) cancel()
  }, [isOpen, cancel])

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
      abortRef.current?.abort()
    }
  }, [])

  const start = useCallback<CancellableRun['start']>(async (work, onError) => {
    if (abortRef.current) return
    const abort = new AbortController()
    abortRef.current = abort
    const startRevision = projectRevisionRef.current
    setBusy(true)
    try {
      await work({
        signal: abort.signal,
        onProgress: (next) => { if (!abort.signal.aborted) setProgress(next) },
        assertCurrent: () => {
          if (abort.signal.aborted) throw new MeshToolCancelledError()
          if (projectRevisionRef.current !== startRevision) throw new MeshToolProjectChangedError()
        }
      })
    } catch (error) {
      // Closing the editor is no outcome to report.
      if (!isMountedRef.current) return
      if (error instanceof MeshToolCancelledError) toast.info(tr('editor.boolean.cancelled'))
      else if (error instanceof MeshToolProjectChangedError) toast.error(tr('editor.tools.project-changed'))
      else onError(error)
    } finally {
      abortRef.current = null
      setProgress(null)
      setBusy(false)
    }
  }, [projectRevisionRef])

  return { busy, progress, start, cancel }
}
