/**
 * Synchronizes transform-only edits with the mounted plate and its derived warnings/thumbnail.
 */
import { useEffect, type MutableRefObject } from 'react'
import * as THREE from 'three'
import type { EditorState } from './lib/editorModel'
import { syncEditorTransformScene } from './lib/editorTransformSceneSync'

interface TransformSceneSyncOptions {
  transformSyncToken: number
  stateRef: MutableRefObject<EditorState | null>
  groupByKeyRef: MutableRefObject<Map<string, THREE.Group>>
  recomputeWarningsRef: MutableRefObject<() => void>
  regenerateActiveThumbnailRef: MutableRefObject<(() => void) | null>
}

/** Update the mounted plate after a transform-only edit. */
export function useEditorTransformSceneSync(options: TransformSceneSyncOptions): void {
  const {
    transformSyncToken,
    stateRef,
    groupByKeyRef,
    recomputeWarningsRef,
    regenerateActiveThumbnailRef
  } = options

  useEffect(() => {
    if (transformSyncToken === 0 || !stateRef.current) return

    syncEditorTransformScene(stateRef.current, groupByKeyRef.current)
    recomputeWarningsRef.current()
    regenerateActiveThumbnailRef.current?.()
    // The token drives this effect; live state and scene refs do not rebind the work on every edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [transformSyncToken])
}
