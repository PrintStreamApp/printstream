/** How this device's mouse and touch move the 3D views. Read by the editor and the preview. */
import { useRef, type MutableRefObject } from 'react'
import { useLocalStorageState } from '../hooks/useLocalStorageState'
import { viewportReverseWheelKey, viewportRotationSpeedKey, viewportZoomsToPointerKey } from './storageKeys'

export const ROTATION_SPEEDS = ['slow', 'normal', 'fast'] as const
export type RotationSpeed = (typeof ROTATION_SPEEDS)[number]

export interface ViewportPointerPreferences {
  rotationSpeed: RotationSpeed
  /** Rolling the wheel forwards zooms out instead of in. */
  reversesWheel: boolean
  /** Zooming moves towards the pointer, not the middle of the view. */
  zoomsToPointer: boolean
}

export const DEFAULT_VIEWPORT_POINTER_PREFERENCES: ViewportPointerPreferences = {
  rotationSpeed: 'normal', reversesWheel: false, zoomsToPointer: true
}

const parseFlag = (raw: string): boolean => raw === 'true'
const parseRotationSpeed = (raw: string): RotationSpeed | null => ROTATION_SPEEDS.find((speed) => speed === raw) ?? null

/** The preferences, and a setter that changes only the ones it is given. */
export function useViewportPointerPreferences(): [
  ViewportPointerPreferences, (changes: Partial<ViewportPointerPreferences>) => void
] {
  const defaults = DEFAULT_VIEWPORT_POINTER_PREFERENCES
  const [rotationSpeed, setRotationSpeed] = useLocalStorageState<RotationSpeed>(viewportRotationSpeedKey, defaults.rotationSpeed, parseRotationSpeed, String)
  const [reversesWheel, setReversesWheel] = useLocalStorageState<boolean>(viewportReverseWheelKey, defaults.reversesWheel, parseFlag, String)
  const [zoomsToPointer, setZoomsToPointer] = useLocalStorageState<boolean>(viewportZoomsToPointerKey, defaults.zoomsToPointer, parseFlag, String)
  return [{ rotationSpeed, reversesWheel, zoomsToPointer }, (changes) => {
    if (changes.rotationSpeed !== undefined) setRotationSpeed(changes.rotationSpeed)
    if (changes.reversesWheel !== undefined) setReversesWheel(changes.reversesWheel)
    if (changes.zoomsToPointer !== undefined) setZoomsToPointer(changes.zoomsToPointer)
  }]
}

/** The same for canvas listeners, which outlive a render and read the latest value when a gesture starts. */
export function useViewportPointerPreferencesRef(): MutableRefObject<ViewportPointerPreferences> {
  const [preferences] = useViewportPointerPreferences()
  const ref = useRef(preferences)
  ref.current = preferences
  return ref
}
