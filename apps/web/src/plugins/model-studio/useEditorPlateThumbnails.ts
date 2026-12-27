/**
 * Owns the offscreen plate renderer, live thumbnail capture, and stale-thumbnail refresh queue.
 * Plate IDs identify cached images across reorders; the active plate uses its mounted scene,
 * while inactive plates are rebuilt only when queued (a material edit, an arrangement, undo, or a
 * project saved without a picture of the plate) or for
 * an explicit save/slice capture, which also draws the plates the queue has not reached.
 */
import { useCallback, useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import * as THREE from 'three'
import type { InstanceGroupBuilder } from './lib/editorInstanceGroup'
import type { EditorPlate, EditorState } from './lib/editorModel'
import { createPlateThumbnailRenderer, type PlateThumbnailRenderer } from './lib/plateThumbnail'
import { materialThumbnailsChanged, type MaterialThumbnailInputs } from './lib/materialThumbnailInvalidation'
import { captureEditorPlateThumbnails, type PlateThumbnailCaptureOptions } from './lib/editorPlateThumbnailCapture'

const THUMBNAIL_RECOLOUR_DEBOUNCE_MS = 250

interface EditorPlateThumbnailOptions {
  state: EditorState | null
  stateRef: MutableRefObject<EditorState | null>
  activePlateIndex: number
  filamentColors: Record<number, string>
  buildInstanceGroup: InstanceGroupBuilder
  sceneRef: MutableRefObject<THREE.Scene | null>
  plateRootRef: MutableRefObject<THREE.Group | null>
  pendingScenePlatesRef: MutableRefObject<Set<number>>
  plateThumbnailsRef: MutableRefObject<Record<number, string>>
  setPlateThumbnails: Dispatch<SetStateAction<Record<number, string>>>
  staleEmbeddedPlates: ReadonlySet<number>
  setStaleEmbeddedPlates: Dispatch<SetStateAction<ReadonlySet<number>>>
  regenerateActiveThumbnailRef: MutableRefObject<(() => void) | null>
  /** The picture the project was saved with for a plate, or null when it has none. */
  embeddedThumbnailUrl: (plate: EditorPlate) => string | null
  /** Whether the plate on screen has finished building, so drawing the others does not hold it up. */
  isActivePlateBuilt: boolean
  /** Makes the offscreen renderer. Injectable because a test has no WebGL. Must be stable. */
  createRenderer?: () => PlateThumbnailRenderer
}

/** Return active-plate and save/slice capture actions while managing thumbnail invalidation. */
export function useEditorPlateThumbnails(options: EditorPlateThumbnailOptions) {
  const {
    state,
    stateRef,
    activePlateIndex,
    filamentColors,
    buildInstanceGroup,
    sceneRef,
    plateRootRef,
    pendingScenePlatesRef,
    plateThumbnailsRef,
    setPlateThumbnails,
    staleEmbeddedPlates,
    setStaleEmbeddedPlates,
    regenerateActiveThumbnailRef,
    embeddedThumbnailUrl,
    isActivePlateBuilt,
    createRenderer = createPlateThumbnailRenderer
  } = options
  const thumbnailRendererRef = useRef<PlateThumbnailRenderer | null>(null)
  // Read at capture time through a ref, so a save sees the queue as it is then.
  const stalePlatesRef = useRef(staleEmbeddedPlates)
  stalePlatesRef.current = staleEmbeddedPlates

  /** Lazily create one renderer so opening the editor need not allocate another WebGL context. */
  const getThumbnailRenderer = useCallback((): PlateThumbnailRenderer => {
    let renderer = thumbnailRendererRef.current
    if (!renderer) {
      renderer = createRenderer()
      thumbnailRendererRef.current = renderer
    }
    return renderer
  }, [createRenderer])
  useEffect(() => () => {
    thumbnailRendererRef.current?.dispose()
    thumbnailRendererRef.current = null
  }, [])

  /** Snapshot the already-mounted plate, then restore its scene parent after rendering. */
  const regenerateActivePlateThumbnail = useCallback(() => {
    const plateRoot = plateRootRef.current
    const plate = stateRef.current?.plates.find((entry) => entry.index === activePlateIndex)
    if (!plateRoot || !plate) return
    try {
      const url = getThumbnailRenderer().render(plateRoot, plate.bed)
      setPlateThumbnails((current) => ({ ...current, [plate.plateId]: url }))
    } catch {
      // Thumbnail rendering is best-effort; ignore failures.
    } finally {
      // `render` re-parents the group out of the editor scene; restore it.
      const scene = sceneRef.current
      if (scene && plateRoot.parent !== scene) scene.add(plateRoot)
    }
  }, [activePlateIndex, getThumbnailRenderer, plateRootRef, sceneRef, stateRef, setPlateThumbnails])
  regenerateActiveThumbnailRef.current = regenerateActivePlateThumbnail

  /** Capture fresh thumbnail bytes for save, slice, and object export. */
  const captureAllPlateThumbnails = useCallback(
    (current: EditorState, captureOptions?: PlateThumbnailCaptureOptions) => captureEditorPlateThumbnails(
      current,
      captureOptions ?? {},
      {
        renderer: getThumbnailRenderer(),
        buildInstanceGroup,
        getLiveThumbnails: () => plateThumbnailsRef.current,
        getPendingScenePlates: () => pendingScenePlatesRef.current,
        getStalePlates: () => stalePlatesRef.current,
        setLiveThumbnail: (plateId, url) => {
          setPlateThumbnails((existing) => ({ ...existing, [plateId]: url }))
        }
      }
    ),
    [buildInstanceGroup, getThumbnailRenderer, pendingScenePlatesRef, plateThumbnailsRef, setPlateThumbnails]
  )

  const previousThumbnailMaterialsRef = useRef<MaterialThumbnailInputs | null>(null)
  useEffect(() => {
    const next = { colors: filamentColors, baseIds: state?.baseFilamentIds }
    const previous = previousThumbnailMaterialsRef.current
    previousThumbnailMaterialsRef.current = next
    if (!materialThumbnailsChanged(previous, next)) return
    const current = stateRef.current
    if (!current) return
    // The active plate follows live material edits. Every inactive plate, including one with a
    // cached live image, needs fresh capture after a colour or base-reference replacement.
    const affected = current.plates
      .filter((plate) => plate.index > 0 && plate.index !== activePlateIndex)
      .map((plate) => plate.plateId)
    setPlateThumbnails((existing) => {
      const next = { ...existing }
      for (const plateId of affected) delete next[plateId]
      return next
    })
    setStaleEmbeddedPlates(new Set(affected))
  }, [filamentColors, state?.baseFilamentIds, stateRef, activePlateIndex,
    setPlateThumbnails, setStaleEmbeddedPlates])

  /**
   * Queue the plates that have no picture at all, or their tiles would keep loading until each one
   * was opened. Not every program saves pictures. Each plate is queued once, so one that cannot be
   * drawn is not tried forever.
   */
  const queuedWithoutPictureRef = useRef<Set<number>>(new Set())
  useEffect(() => {
    if (!state || !isActivePlateBuilt) return
    const missing = state.plates.filter((plate) => (
      plate.index !== activePlateIndex
      && !pendingScenePlatesRef.current.has(plate.plateId)
      && !queuedWithoutPictureRef.current.has(plate.plateId)
      && !plateThumbnailsRef.current[plate.plateId]
      && !embeddedThumbnailUrl(plate)
    ))
    if (missing.length === 0) return
    for (const plate of missing) queuedWithoutPictureRef.current.add(plate.plateId)
    setStaleEmbeddedPlates((pending) => new Set([...pending, ...missing.map((plate) => plate.plateId)]))
  }, [state, isActivePlateBuilt, activePlateIndex, embeddedThumbnailUrl, pendingScenePlatesRef,
    plateThumbnailsRef, setStaleEmbeddedPlates])

  /** Drain invalidated inactive plates one at a time so edits remain responsive. */
  useEffect(() => {
    if (staleEmbeddedPlates.size === 0) return
    const next = [...staleEmbeddedPlates][0]
    if (next === undefined) return
    const current = stateRef.current
    if (!current) return
    let cancelled = false
    const controller = new AbortController()
    void (async () => {
      try {
        await captureAllPlateThumbnails(current, { force: true, only: new Set([next]), signal: controller.signal })
      } catch (error) {
        // A newer material edit cancels this capture before it can publish an outdated image.
        if (!controller.signal.aborted) console.warn('[editor] material thumbnail refresh failed', error)
      } finally {
        // A failed plate must not wedge the queue. Its tile keeps showing the loading state.
        if (!cancelled) setStaleEmbeddedPlates((pending) => {
          const remaining = new Set(pending)
          remaining.delete(next)
          return remaining
        })
      }
    })()
    return () => {
      cancelled = true
      controller.abort()
    }
  }, [staleEmbeddedPlates, captureAllPlateThumbnails, stateRef, setStaleEmbeddedPlates])

  // The paint hook recolours live meshes in place. A settled swatch change needs one new active
  // thumbnail, but the initial build captures its own plate after all models have arrived.
  const thumbnailColourSettledRef = useRef(false)
  useEffect(() => {
    if (!thumbnailColourSettledRef.current) {
      thumbnailColourSettledRef.current = true
      return
    }
    const timer = setTimeout(
      () => regenerateActiveThumbnailRef.current?.(),
      THUMBNAIL_RECOLOUR_DEBOUNCE_MS
    )
    return () => clearTimeout(timer)
  }, [filamentColors, regenerateActiveThumbnailRef])

  return { regenerateActivePlateThumbnail, captureAllPlateThumbnails }
}
