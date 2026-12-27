/** How this device likes Auto-arrange and Fill bed to place models. Read by the 3D editor. */
import { useLocalStorageState } from '../hooks/useLocalStorageState'
import { arrangeSpacingKey, arrangeTurnsModelsKey } from './storageKeys'

/** The widest gap offered, as in BambuStudio's arrange options. */
export const MAX_ARRANGE_SPACING = 100

/** Read a stored or typed spacing in mm. Zero means automatic; anything unreadable is refused. */
export function parseArrangeSpacing(raw: string): number | null {
  const spacing = Number.parseFloat(raw)
  return Number.isFinite(spacing) ? Math.min(MAX_ARRANGE_SPACING, Math.max(0, spacing)) : null
}

/** The gap to keep between models in mm, where 0 leaves it to the editor. */
export function useArrangeSpacing(): [number, (value: number) => void] {
  const [value, setValue] = useLocalStorageState<number>(arrangeSpacingKey, 0, parseArrangeSpacing, String)
  return [value, setValue]
}

/** Whether a model that does not fit as it stands may be turned. Off unless chosen, as in BambuStudio. */
export function useArrangeTurnsModels(): [boolean, (value: boolean) => void] {
  const [value, setValue] = useLocalStorageState<boolean>(arrangeTurnsModelsKey, false, (raw) => raw === 'true', String)
  return [value, setValue]
}
