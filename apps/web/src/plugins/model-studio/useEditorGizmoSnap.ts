/**
 * Owns the steps TransformControls drags in. Rotate always goes in steps of 5 degrees, the fine ring
 * of BambuStudio's gizmo, and in steps of 45 with Shift; Scale is free and goes in steps of 5% with
 * Shift. Studio turns freely away from its rings; stepping everywhere is our own choice.
 */
import { useEffect, type MutableRefObject } from 'react'
import type { TransformControls } from 'three-stdlib'
import { ROTATE_SNAP_COARSE, ROTATE_SNAP_FINE, SCALE_SNAP, type GizmoMode } from './editorGeometry'

/**
 * three-stdlib types these setters as numbers, but their runtime accepts null
 * to disable snapping, matching upstream three.js.
 */
type TransformControlsSnap = {
  setRotationSnap: (snap: number | null) => void
  setTranslationSnap: (snap: number | null) => void
  setScaleSnap: (snap: number | null) => void
}

/** Set the steps for a tool, with or without Shift held. */
function applySnap(transform: TransformControls | null, mode: GizmoMode, isShiftHeld: boolean): void {
  const controls = transform as unknown as TransformControlsSnap | null
  if (!controls) return
  const turnStep = isShiftHeld ? ROTATE_SNAP_COARSE : ROTATE_SNAP_FINE
  controls.setTranslationSnap(null)
  controls.setRotationSnap(mode === 'rotate' ? turnStep : null)
  controls.setScaleSnap(mode === 'scale' && isShiftHeld ? SCALE_SNAP : null)
}

/** Keep the gizmo's steps right for the open tool and for Shift, also while a drag is going on. */
export function useEditorGizmoSnap(
  mode: GizmoMode,
  transformRef: MutableRefObject<TransformControls | null>
): void {
  useEffect(() => {
    applySnap(transformRef.current, mode, false)
    if (mode !== 'rotate' && mode !== 'scale') return undefined

    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Shift') applySnap(transformRef.current, mode, event.type === 'keydown')
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('keyup', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('keyup', onKey)
    }
  }, [mode, transformRef])
}
