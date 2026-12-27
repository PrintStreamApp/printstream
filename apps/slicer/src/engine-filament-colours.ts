/** The filament colours of a project in the form `--filament-colour` accepts. */

/** The only spellings the engine reads; anything else fails the slice. */
const ENGINE_COLOUR_PATTERN = /^#(?:[0-9a-f]{6}|[0-9a-f]{8})$/i
const UNKNOWN_FILAMENT_COLOUR = '#FFFFFF'

/** One colour per filament slot, white where the project names none the engine can read. */
export function engineFilamentColours(projectSettings: Record<string, unknown> | null, filamentCount: number): string[] {
  const projectColours: unknown[] = Array.isArray(projectSettings?.filament_colour) ? projectSettings.filament_colour : []
  return Array.from({ length: filamentCount }, (_unused, index) => {
    const colour = projectColours[index]
    return typeof colour === 'string' && ENGINE_COLOUR_PATTERN.test(colour) ? colour : UNKNOWN_FILAMENT_COLOUR
  })
}
