/**
 * Lets a two-finger gesture zoom and pan the view when it starts on a model.
 *
 * A press on a model belongs to the model, so the camera never hears of that finger
 * (`pointerClaim.ts`) and a second one alone is no pinch. This controller sees every press before the
 * camera does. When a second finger lands it ends what the first one was doing to the model, tells
 * the camera about the first finger by pressing it again, and keeps both off the models from then on.
 *
 * Only for the selection modes. A painting or measuring press keeps its own rules for a second finger.
 */
import { isEditorPointerClick } from './editorPointerClick'

export interface TouchPinchOptions {
  canvas: Pick<HTMLElement, 'dispatchEvent'>
  /** Whether a press picks or moves models now, rather than using a tool. */
  isSelecting: () => boolean
  /** Whether the first finger holds a model or the prime tower, which keeps the camera still. */
  isContentHeld: () => boolean
  /** Whether the first finger drags a handle of the gizmo. It keeps doing that. */
  isGizmoDragged: () => boolean
  /** Note the selection before a press changes it; the returned function puts it back. */
  rememberSelection: () => () => void
  /** End the drag where it stands, without counting the press as a click. */
  endDrag: (firstFinger: PointerEvent) => void
  /** Keep a finger of the pinch from grabbing a handle that happens to be under it. */
  setGizmoEnabled: (isEnabled: boolean) => void
}

interface FirstFinger {
  start: { x: number; y: number }
  /** Its newest event, which says where it is. */
  latest: PointerEvent
  hasMoved: boolean
  restoreSelection: () => void
}

/** Return per-mount pinch state; the viewport calls it from its pointer listeners. */
export function createTouchPinch(options: TouchPinchOptions) {
  const fingers = new Set<number>()
  let first: FirstFinger | null = null
  let isRepressing = false
  let isPinching = false

  /** Give the camera the finger it never heard of, where that finger is now. */
  const pressForCamera = ({ latest }: FirstFinger) => {
    isRepressing = true
    try {
      options.canvas.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true, cancelable: true, pointerId: latest.pointerId, pointerType: 'touch', isPrimary: true,
        button: 0, buttons: 1, clientX: latest.clientX, clientY: latest.clientY
      }))
    } finally {
      isRepressing = false
    }
  }

  const beginPinch = (finger: FirstFinger) => {
    isPinching = true
    options.setGizmoEnabled(false)
    if (!options.isContentHeld()) return

    options.endDrag(finger.latest)
    // A drag was meant for the model it picked. A finger that stayed put was only half of the pinch.
    if (!finger.hasMoved) finger.restoreSelection()
    pressForCamera(finger)
  }

  return {
    /** Call first for every press, before the camera sees it. */
    onPress(event: PointerEvent) {
      if (event.pointerType !== 'touch' || isRepressing) return
      if (event.isPrimary) {
        fingers.clear()
        first = options.isSelecting()
          ? {
              start: { x: event.clientX, y: event.clientY },
              latest: event,
              hasMoved: false,
              restoreSelection: options.rememberSelection()
            }
          : null
      } else if (first && !isPinching && !options.isGizmoDragged()) {
        beginPinch(first)
      }
      fingers.add(event.pointerId)
    },

    /** Whether a press is the camera's alone, so that it neither picks nor grabs anything. */
    isForCamera(event: PointerEvent): boolean {
      return isRepressing || (event.pointerType === 'touch' && !event.isPrimary && first !== null)
    },

    /**
     * Follow a move, and say whether it may drag a model yet. A finger resting on the glass drifts,
     * and a pinch's first finger lands early, so neither may nudge the model it is on.
     */
    allowsDrag(event: PointerEvent): boolean {
      if (event.pointerType !== 'touch' || !first || first.latest.pointerId !== event.pointerId) return true
      first.latest = event
      first.hasMoved ||= !isEditorPointerClick(first.start, event)
      return first.hasMoved
    },

    /** Call for every finger that is lifted or cancelled. The last one ends the pinch. */
    onRelease(event: PointerEvent) {
      fingers.delete(event.pointerId)
      if (!isPinching || fingers.size > 0) return
      isPinching = false
      options.setGizmoEnabled(true)
    }
  }
}
