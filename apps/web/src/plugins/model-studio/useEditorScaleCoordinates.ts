/**
 * Owns the Scale tool's choice between the bed's axes and the model's own.
 *
 * Follows BambuStudio, whose tools share one such choice: it starts with the bed's axes and goes
 * back to them when Move or Rotate is opened, or when Scale meets several objects or a part. It
 * stays when another single object is selected, and when the Scale tool is closed and opened again.
 * A part always scales along its own axes and several objects along the bed's, so the choice is
 * only offered for one whole object.
 */
import { useEffect, useRef, useState } from 'react'
import type { GizmoMode } from './editorGeometry'
import type { ScaleCoordinates } from './lib/editorObjectPose'

/** @param isWholeObject whether exactly one object is selected, and not just a part of it */
export function useEditorScaleCoordinates(mode: GizmoMode, hasSelection: boolean, isWholeObject: boolean) {
  const [chosen, setChosen] = useState<ScaleCoordinates>('world')
  const startsOver = mode === 'translate' || mode === 'rotate' || (mode === 'scale' && hasSelection && !isWholeObject)
  useEffect(() => { if (startsOver) setChosen('world') }, [startsOver])

  const scaleCoordinates = startsOver ? 'world' : chosen
  const scaleCoordinatesRef = useRef(scaleCoordinates)
  scaleCoordinatesRef.current = scaleCoordinates
  return {
    scaleCoordinates,
    scaleCoordinatesRef,
    /** What the panel offers: null where there is nothing to choose. */
    offeredCoordinates: isWholeObject ? scaleCoordinates : null,
    setScaleCoordinates: setChosen
  }
}
