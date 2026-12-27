/**
 * Splits a plate's print time between its filaments, for the preview legend.
 *
 * Filament changes are the slicer's own figures (`changeSeconds`). The rest of the total is shared
 * out by how long each filament's moves take in the G-code, because the file does not record it.
 */
export interface FilamentTimeInput {
  /** 1-based project filament id. */
  id: number
  changeSeconds?: number | null
}

/**
 * Estimated seconds per filament id, adding up to `totalSeconds`. Empty when the G-code's moves give
 * nothing to share the time by.
 *
 * @param moveSeconds Move time by 0-based filament (`GcodeStats.filamentSeconds`).
 */
export function filamentPrintSeconds(
  filaments: ReadonlyArray<FilamentTimeInput>,
  moveSeconds: readonly number[],
  totalSeconds: number
): Map<number, number> {
  const movesFor = (filament: FilamentTimeInput) => moveSeconds[filament.id - 1] ?? 0
  const allMoves = filaments.reduce((sum, filament) => sum + movesFor(filament), 0)
  if (allMoves <= 0 || totalSeconds <= 0) return new Map()

  const recordedChanges = filaments.reduce((sum, filament) => sum + (filament.changeSeconds ?? 0), 0)
  // Changes that exceed the total contradict it, so only the moves can be trusted.
  const useChanges = recordedChanges < totalSeconds
  const printing = totalSeconds - (useChanges ? recordedChanges : 0)
  return new Map(filaments.map((filament) => [
    filament.id,
    (useChanges ? filament.changeSeconds ?? 0 : 0) + printing * movesFor(filament) / allMoves
  ]))
}
